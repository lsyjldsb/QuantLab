"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { intervalRunner } = require("../server/trade-preview");
const { settings } = require("../server/backtest");

// Every test begins with the same empty interval account. No holdings,
// pre-existing risk state or orders are injected into the engine.
function rule(action, props = {}) {
  return {
    id: action,
    name: action,
    action,
    subject: action === "buy" ? "candidates" : "holdings",
    enabled: true,
    target: "self",
    frequency: "daily",
    repeat: "daily",
    time: "next",
    unfilled: "drop",
    steps: [{ mode: "once", logic: "all", conditions: [] }],
    ...props,
  };
}
const guard = (name, action, props = {}) => ({
  kind: "risk",
  type: "guard",
  name,
  params: { trigger: "always", action, ...props },
});
const metric = (name, op, value) => ({ trigger: "metric", metric: name, op, value });
const onPosition = metric("position", ">=", 80);
const total = (maxPct, effect = "trim") => guard("总仓" + maxPct, "total", { ...onPosition, maxPct, effect });
const buy = rule("buy");
const defaults = {
  range: "all",
  order: "amount",
  held: "before",
  base: "assets",
  budget: 80,
  distribution: "equal",
  portion: 100,
  shortage: "scale",
};
function setup({ n = 2, bars = () => ({}), risks = [], allocation = {}, rules = [buy], expr = "C>0" } = {}) {
  const days = Array.from({ length: 9 }, (_, i) => "2026-03-" + String(i + 1).padStart(2, "0"));
  const stocks = Array.from({ length: n }, (_, i) => ({
    market: "SH",
    code: String(600000 + i),
    name: "股票" + i,
    board: "沪市主板",
    i,
  }));
  const market = {
    days,
    stocks,
    bars(stock, day, count = Infinity) {
      const end = days.indexOf(day) + 1;
      return days.slice(Math.max(0, end - count), end).map((date) => ({
        date,
        open: 10,
        close: 10,
        low: 10,
        high: 10,
        volume: 1000,
        amount: 100000 - stock.i,
        prevClose: 9,
        sector: "行业一",
        ...bars(stock.i, days.indexOf(date)),
      }));
    },
  };
  const input = {
    day: days[0],
    end: days.at(-1),
    initial: 100000,
    lotSize: 100,
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "候选", expr }] } },
    item: { kind: "trade", type: "rules", params: { defaults: { ...defaults, ...allocation }, rules } },
    risks,
  };
  const config = settings(market, input);
  return intervalRunner(market, { ...config, cash: config.initial });
}
test("04 多重风控按最严主动目标补足差额，同股独立减仓只抵扣一次", () => {
  const reduce = rule("reduce", { sellPct: 25, repeat: "once" });
  for (const [risks, independent, sale] of [
    [[total(50, "cap")], false, 0],
    [[total(60), total(50, "cap")], false, 20000],
    [[total(60), total(50)], false, 30000],
    [[total(60), total(50)], true, 30000],
    [[total(50), total(60)], true, 30000],
    [[guard("减半", "reduce", { ...onPosition, maxPct: 50 })], false, 40000],
  ]) {
    const step = setup({ risks, rules: independent ? [buy, reduce] : [buy] });
    assert.equal(step().reserved, 80000);
    const close = step();
    assert.equal(close.cash, 20000);
    assert.equal(close.summary.sell, sale);
    if (independent) {
      const report = close.riskReports.find((r) => r.name === "总仓50");
      assert.equal(
        close.rows.reduce((n, r) => n + (r.riskExtra ?? 0), 0),
        10000
      );
      assert.deepEqual([report.before, report.covered, report.sell], [80000, 20000, 10000]);
      assert.equal(report.effects.length, 2);
      assert.equal(
        report.effects.reduce((n, x) => n + x.before - x.after, 0),
        10000
      );
    }
    const next = step();
    assert.equal(next.cash, 20000 + sale);
    assert.equal(
      next.fills.reduce((n, f) => n + f.amount, 0),
      sale
    );
    assert.equal(next.assets, 100000);
  }
});

test("单股、行业和账户主动减仓只对尚未覆盖的部分发出委托", () => {
  const risks = [
    total(50),
    guard("行业", "sector", { ...onPosition, maxPct: 60, effect: "trim" }),
    guard("单股", "single", { ...onPosition, maxPct: 35, effect: "trim" }),
  ];
  for (const guards of [risks, risks.toReversed()]) {
    const step = setup({ risks: guards });
    step();
    const close = step();
    assert.equal(close.summary.sell, 30000);
    assert.deepEqual(
      close.riskReports.map((r) => r.sell),
      [10000, 10000, 10000]
    );
    assert.equal(step().cash, 50000);
  }
});

test("独立卖单允许延期，风控补卖不继承独立余单有效期或止损标记", () => {
  const reduce = rule("reduce", {
    sellPct: 25,
    stopLoss: true,
    unfilled: "keep",
    validDays: 3,
    repeat: "once",
  });
  const step = setup({ n: 1, rules: [buy, reduce], risks: [total(50)] });
  step();
  const close = step();
  assert.deepEqual(
    close.plans.map((p) => [p.remaining, !!p.stopLoss]),
    [
      [2000, true],
      [1000, false],
    ]
  );
  assert.equal(close.rows.find((r) => r.riskSource).riskExtra, 10000);
  const partial = step({ pct: 50 });
  assert.equal(partial.cash, 35000);
  assert.equal(partial.plans.length, 1);
  assert.equal(partial.plans[0].remaining, 1000);
  assert.equal(partial.plans[0].id, close.plans[0].id);
  assert.equal(step().cash, 45000);
});

test("04 动态档位以实际上涨家数判界，缺少样本不清仓，恢复后按目标下单", () => {
  const sequence = [599, 600, 1499, 1500, 2999, 3000, null, 599, 599];
  const risk = guard("四档", "bands", {
    trigger: "metric",
    metric: "up",
    scope: "all",
    effect: "both",
    buyScope: "all",
    review: "change",
    includeFirst: true,
    bands: [
      { from: 0, to: 600, pct: 0 },
      { from: 600, to: 1500, pct: 30 },
      { from: 1500, to: 3000, pct: 60 },
      { from: 3000, to: null, pct: 100 },
    ],
  });
  const step = setup({
    n: 3000,
    risks: [risk],
    expr: "C>5",
    allocation: { budget: 100 },
    bars(s, d) {
      const close = s === 0 ? 10 : 1;
      return { close, prevClose: sequence[d] === null ? null : close + (s < sequence[d] ? -0.1 : 0.1) };
    },
  });
  const days = sequence.map(() => step());
  const reports = days.map((day) => day.riskReports[0]);
  assert.deepEqual(
    reports.map((r) => r.value),
    sequence
  );
  assert.deepEqual(
    reports.map((r) => r.pct),
    [0, 30, 30, 60, 60, 100, null, 0, 0]
  );
  assert.deepEqual(
    reports.map((r) => r.band),
    [1, 2, 2, 3, 3, 4, null, 1, 1]
  );
  assert.deepEqual(
    reports.map((r) => r.executed),
    [true, true, false, true, false, true, false, true, false]
  );
  assert.deepEqual(
    days.map((day) => day.reserved),
    [0, 30000, 0, 30000, 0, 40000, 0, 0, 0]
  );
  assert.equal(reports[6].active, null);
  assert.equal(days[6].positions[0].shares, 10000);
  assert.equal(days[6].plans.length, 0);
  assert.equal(days[7].summary.sell, 100000);
  assert.equal(days.at(-1).cash, 100000);
});

test("04 亏损比例按持仓总数计算，七只亏和一只未知时按缺数据约定拦截新增", () => {
  for (const [losing, unknown, active] of [
    [7, 0, false],
    [8, 0, true],
    [7, 1, null],
  ]) {
    const step = setup({
      n: 11,
      allocation: { budget: 50 },
      expr: "C>1",
      risks: [guard("亏损超过七成", "pause", metric("lossPct", ">", 70))],
      bars(s, d) {
        if (d < 2 && s === 10) return { close: 1 };
        return { close: d >= 2 && s < losing ? 9 : 10, suspended: !!(d >= 2 && s === 9 && unknown) };
      },
    });
    assert.equal(step().plans.length, 10);
    assert.equal(step().positions.length, 10);
    const day = step(),
      report = day.riskReports[0];
    assert.deepEqual(
      [report.samples, report.matched, report.unknown.length, report.active],
      [10, losing, unknown, active]
    );
    assert.equal(day.plans.length, active === false ? 1 : 0);
    if (active !== false) assert.equal(report.effects[0].after, 0);
  }
});

test("04 当日暂停新建仓不阻断止损，同一止损三次实际成交只计首次成交", () => {
  const stop = rule("sell", { stopLoss: true, unfilled: "keep", validDays: 3 });
  const step = setup({
    n: 2,
    allocation: { range: "top", end: 1, budget: 50 },
    rules: [buy, stop],
    risks: ["stops", "filledStops"].map((m) => guard(m, "pause", metric(m, ">=", 1))),
  });
  step();
  const day = step();
  assert.deepEqual(
    day.riskReports.map((r) => r.value),
    [1, 0]
  );
  assert.deepEqual(
    day.plans.map((o) => o.action),
    ["sell"]
  );
  const fills = [40, 50, 100].map((pct) => step({ pct }));
  assert.deepEqual(
    fills.map((d) => d.riskReports[1].value),
    [1, 0, 0]
  );
  assert.deepEqual(
    fills.map((d) => d.fills.filter((f) => f.stopLoss).map((f) => [f.id, f.shares])),
    [2000, 1500, 1500].map((shares) => [[day.plans[0].id, shares]])
  );
});

test("收紧单股上限只释放超额预留，余单按原委托继续成交", () => {
  const step = setup({
    n: 1,
    allocation: { budget: 20 },
    rules: [rule("buy", { unfilled: "keep", validDays: 3 })],
    risks: [guard("单股", "single", { ...metric("position", ">=", 5), maxPct: 12 })],
  });
  const plan = step().plans[0];
  const partial = step({ pct: 40 });
  assert.equal(partial.fills[0].amount, 8000);
  assert.equal(partial.reserved, 4000);
  assert.equal(partial.available, 88000);
  assert.equal(partial.closed[0].released, 8000);
  const effect = partial.riskReports[0].effects[0];
  assert.deepEqual([effect.orderId, effect.before, effect.after], [plan.id, 12000, 4000]);
  const complete = step();
  assert.equal(complete.fills[0].amount, 4000);
  assert.equal(complete.fills[0].id, plan.id);
  assert.equal(complete.positions[0].addCount, 0);
  assert.equal(complete.cash, 88000);
});

test("同批竞争同业名额时按成交额顺序预占，开启递补才由其他行业补位", () => {
  const limit = guard("同业名额", "sectorCount", { maxCount: 1 });
  for (const refill of [false, true]) {
    const step = setup({
      n: 3,
      allocation: { range: "top", end: 2, refill },
      bars: (s) => ({ sector: s === 2 ? "行业二" : "行业一", amount: [600, 1000, 200][s] }),
      risks: [limit],
    });
    const day = step();
    assert.deepEqual(
      day.plans.map((p) => p.symbol),
      refill ? ["SH600001", "SH600002"] : ["SH600001"]
    );
    assert.equal(day.riskReports[0].effects[0].symbol, "SH600000");
  }
  assert.throws(() => setup({ allocation: { order: "none" }, risks: [limit] }), /指定优先顺序/);
});

test("上涨占比使用完整精度，显示精度不改变是否允许开仓", () => {
  const step = setup({
    n: 3,
    bars: (s) => ({ prevClose: s === 0 ? 9 : 11 }),
    risks: [guard("三分之一", "pause", { ...metric("rising", ">", 33.333333333), scope: "all" })],
  });
  const day = step();
  assert.equal(day.riskReports[0].active, true);
  assert.equal(day.reserved, 0);
});

test("每日重算主动减仓只扣除独立余单的剩余市值，已成交部分不重复抵扣", () => {
  const reduce = rule("reduce", { sellPct: 25, repeat: "once", unfilled: "keep", validDays: 4 });
  const trim = guard("目标五成", "total", { ...metric("position", ">", 50), maxPct: 50, effect: "trim" });
  const step = setup({ n: 1, rules: [buy, reduce], risks: [trim] });
  step();
  const first = step();
  const original = first.plans[0].id;
  const partial = step({ pct: 50 });
  // 8 万持仓计划主动减 2 万、补卖 1 万，各成交一半。现值 6.5 万，
  // 原卖单仍需卖 1 万。此时只可新增 5,000 元的补卖计划。
  assert.equal(partial.positions[0].marketValue, 65000);
  assert.equal(partial.positions[0].reservedShares, 1500);
  assert.equal(partial.plans.find((p) => p.id === original).remaining, 1000);
  assert.equal(partial.summary.sell, 5000);
  const report = partial.riskReports[0];
  assert.deepEqual([report.before, report.covered, report.sell], [65000, 10000, 5000]);
  const next = step();
  assert.equal(next.positions[0].marketValue, 50000);
  assert.equal(next.cash, 50000);
  assert.equal(next.plans.length, 0);
});

test("次日开盘高开压低批准的单股加仓金额，不采用收盘后的涨跌信息", () => {
  const add = rule("add", { add: { mode: "step", portion: 10, maxAdds: 1 } });
  const step = setup({
    n: 1,
    allocation: { budget: 100, portion: 10 },
    rules: [buy, add],
    bars: (s, d) => (d === 2 ? { open: 15, high: 16, low: 8, close: 8 } : {}),
    risks: [guard("单股两成", "single", { maxPct: 20 })],
  });
  step();
  const plan = step();
  assert.equal(plan.reserved, 10000);
  const next = step();
  assert.equal(next.fills[0].amount, 6000);
  assert.equal(next.closed[0].released, 4000);
});

test("动态档位提高遇暂停只释放额度，未知行情不解除锁定，恢复不追买旧信号", () => {
  const lock = guard("低于四成暂停", "block", {
    ...metric("rising", "<", 40),
    scope: "all",
    duration: "until",
    releaseOp: ">=",
    releaseValue: 80,
  });
  const band = guard("双向", "bands", {
    trigger: "metric",
    metric: "up",
    scope: "all",
    effect: "both",
    buyScope: "all",
    bands: [
      { from: 0, to: 1, pct: 30 },
      { from: 1, to: null, pct: 100 },
    ],
  });
  const step = setup({
    n: 3,
    risks: [lock, band],
    rules: [rule("buy", { frequency: "interval", every: 2 })],
    bars: (s, d) => ({ prevClose: d === 2 ? null : s < [0, 2, 0, 3, 3][d] ? 9 : 11 }),
  });
  const days = Array.from({ length: 5 }, () => step());
  assert.deepEqual(
    days.map((d) => d.riskReports[0].active),
    [true, true, true, false, false]
  );
  assert.deepEqual(
    days.map((d) => d.riskReports[1].pct),
    [30, 100, null, 100, 100]
  );
  assert.deepEqual(
    days.map((d) => d.reserved),
    [0, 0, 0, 0, 80000]
  );
});
