"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { preview, runner } = require("../server/trade-preview");
const { checkItem } = require("../server/library");
const { matchBand } = require("../server/risk-observe");

function sample(n = 3, fn = () => ({})) {
  const days = Array.from({ length: 9 }, (_, i) => "2026-01-0" + (i + 1));
  const stocks = Array.from({ length: n }, (_, i) => ({
    market: "SH",
    code: String(600000 + i),
    name: "股票" + i,
    board: "沪市主板",
    i,
  }));
  return {
    days,
    stocks,
    bars(stock, day, count = Infinity) {
      return days
        .slice(0, days.indexOf(day) + 1)
        .map((date, i) => ({
          date,
          open: 10,
          high: 10,
          low: 10,
          close: 10,
          prevClose: 9,
          factor: 1,
          amount: 1000 - stock.i,
          sector: "行业甲",
          volume: 100,
          ...fn(stock.i, i),
        }))
        .slice(-count);
    },
  };
}
const rule = (action, other = {}) => ({
  id: action,
  name: action,
  action,
  subject: action === "buy" ? "candidates" : "holdings",
  enabled: true,
  target: "self",
  time: "next",
  frequency: "daily",
  unfilled: "drop",
  repeat: "daily",
  steps: [{ logic: "all", conditions: [], mode: "once" }],
  ...other,
});
const risk = (action, opt = {}) => ({
  name: action,
  kind: "risk",
  type: "guard",
  params: { action, trigger: "always", ...opt },
});
const caps = (maxPct = 10) => risk("single", { maxPct });
const pause = risk("pause", { trigger: "metric", scope: "all", metric: "rising", op: "<", value: 40 });
const bands = [
  { from: 0, to: 600, pct: 0 },
  { from: 600, to: 1500, pct: 30 },
  { from: 1500, to: 3000, pct: 60 },
  { from: 3000, to: null, pct: 100 },
];
const dynamic = (opts = {}) =>
  risk("bands", { trigger: "metric", metric: "up", scope: "all", bands, ...opts });
const hold = (i, shares = 1000, firstPrice = 10) => ({
  symbol: "SH" + String(600000 + i),
  shares,
  firstPrice,
  days: 2,
  originalBudget: 100000,
});
function request(risks, options = {}, rules = [rule("buy")]) {
  const defaults = {
    range: "top",
    order: "amount",
    end: 2,
    held: "before",
    base: "assets",
    budget: 40,
    distribution: "equal",
    portion: 100,
    shortage: "scale",
  };
  return {
    day: "2026-01-02",
    initial: 100000,
    cash: 100000,
    positions: [],
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "交易", expr: "C>0" }] } },
    item: { kind: "trade", type: "rules", params: { defaults, rules } },
    risks,
    ...options,
  };
}
test("动态仓位端点、换档和未知值不触发清仓", () => {
  const p = dynamic({ effect: "trim", review: "change", includeFirst: false }).params;
  const state = {};
  const results = [599, 600, 1499, 1500, 2999, 3000, null, 3001].map((v) => matchBand(p, state, v));
  assert.deepEqual(
    results.map((r) => r.pct),
    [0, 30, 30, 60, 60, 100, undefined, 100]
  );
  assert.deepEqual(
    results.map((r) => r.execute),
    [false, true, false, true, false, true, false, false]
  );
  const m = sample(2, () => ({ prevClose: null, factor: null }));
  const r = preview(m, request([dynamic({ effect: "trim" })], { positions: [hold(0)] }));
  assert.equal(r.riskReports[0].active, null);
  assert.equal(r.plans.length, 0);
});
test("无效分档、缺失条件与相互重叠的恢复阈值在保存前拦截", () => {
  assert.doesNotThrow(() => checkItem(dynamic()));
  assert.throws(
    () => checkItem(dynamic({ bands: [{ from: 0, to: 700, pct: 0 }, ...bands.slice(1)] })),
    /重叠/
  );
  assert.throws(() => checkItem(dynamic({ bands: bands.slice(1) })), /空档/);
  assert.throws(() => checkItem(caps(null)), /比例/);
  assert.throws(
    () =>
      checkItem(
        risk("noadd", { trigger: "stock", logic: "all", conditions: [{ label: "错误", expr: "MA(C,10)" }] })
      ),
    /是或否/
  );
  assert.throws(
    () =>
      checkItem({
        ...pause,
        params: { ...pause.params, duration: "until", releaseOp: ">", releaseValue: 30 },
      }),
    /同时/
  );
  assert.throws(
    () => preview(sample(), request([dynamic({ effect: "both", buyScope: "new" })], {}, [rule("sell")])),
    /需要启用/
  );
});
test("10 只持仓严格超过 70%，7 只确定亏损加 1 只未知不能判为盈或亏", () => {
  for (const [num, gap, expected] of [
    [7, false, false],
    [8, false, true],
    [7, true, null],
    [6, true, false],
    [8, true, true],
  ]) {
    const m = sample(11, (s, d) => ({ suspended: gap && s === 9 && d === 1 }));
    const positions = Array.from({ length: 10 }, (_, i) => hold(i, 100, i < num ? 11 : 9));
    const guard = risk("pause", { trigger: "metric", metric: "lossPct", op: ">", value: 70 });
    const out = preview(m, request([guard], { positions }));
    assert.equal(out.riskReports[0].active, expected);
    assert.equal(out.riskReports[0].hits.length, num);
    assert.equal(out.plans.length, expected === false ? 1 : 0);
  }
});
test("相同股票止损分三次成交，仅首次成交计入且独立退出不受暂停影响", () => {
  const m = sample(3);
  const exit = rule("sell", { stopLoss: true, unfilled: "keep", validDays: 3 });
  const triggers = ["stops", "filledStops"].map((metric) =>
    risk("block", { trigger: "metric", metric, op: ">=", value: 1 })
  );
  const run = runner(m, request(triggers, { positions: [hold(0)] }, [rule("buy"), exit]));
  const start = run();
  assert.equal(start.plans.length, 1);
  assert.equal(start.riskReports[0].hits.length, 1);
  assert.deepEqual(
    [40, 50, 100].map((pct) => run({ pct }).riskReports[1].value),
    [1, 0, 0]
  );
});
test("单股、每日买入、同业与总名额用共享的预留记录；缺行业不可冒充不同行业", () => {
  const req = request([caps(), risk("sectorCount", { maxCount: 2 })], { positions: [hold(0)], cash: 90000 });
  const out = preview(sample(3), req);
  assert.deepEqual(
    out.plans.map((o) => [o.symbol, o.remaining]),
    [["SH600001", 10000]]
  );
  assert.match(out.rows.find((r) => r.symbol === "SH600002").reason, /行业甲.*2 \/ 2/);
  const lost = preview(
    sample(3, () => ({ sector: null })),
    req
  );
  assert.equal(lost.summary.allowed, 0);
  assert.match(lost.riskReports[1].detail, /行业/);
  assert.equal(preview(sample(), request([risk("count", { maxCount: 0 })])).summary.allowed, 0);
  assert.equal(preview(sample(), request([risk("daily", { maxPct: 15 })])).summary.allowed, 15000);
  assert.equal(preview(sample(), request([risk("sector", { maxPct: 15 })])).summary.allowed, 15000);
});
test("组合仓位上限与主动减仓分开，同一范围的独立卖出只抵扣一次", () => {
  const m = sample(3),
    positions = [hold(0, 4000), hold(1, 4000)];
  const d = dynamic({ effect: "trim", bands: [{ from: 0, to: null, pct: 60 }] });
  for (const [effect, amount] of [
    ["cap", 20000],
    ["trim", 30000],
  ]) {
    const r = risk("total", { maxPct: 50, effect });
    const req = request([d, r], { cash: 20000, positions }, [rule("buy"), rule("reduce", { sellPct: 25 })]);
    const out = preview(m, req);
    assert.equal(out.summary.sell, amount);
    assert.equal(out.summary.allowed, 0);
    assert.equal(
      out.plans.reduce((s, p) => s + p.remaining * 10, 0),
      amount
    );
    const replay = preview(m, { ...req, steps: [{ pct: 100 }] });
    assert.equal(replay.cash, 20000 + amount);
  }
});
test("单股、行业、账户降仓按剩余差额处理，合计只卖所需金额", () => {
  const risks = [
    risk("total", { maxPct: 50, effect: "trim" }),
    risk("sector", { maxPct: 60, effect: "trim" }),
    risk("single", { maxPct: 40, effect: "trim" }),
  ];
  for (const config of [risks, [...risks].reverse()]) {
    const run = runner(
      sample(3),
      request(config, { positions: [hold(0, 6000), hold(1, 2000)], cash: 20000 })
    );
    const r = run();
    assert.equal(r.summary.sell, 30000);
    assert.equal(run({ pct: 100 }).cash, 50000);
  }
});
test("保留入选名单与中间额度，按已知当日信息控制次日，查看一条风控首次导致的差异", () => {
  const m = sample(5, (i, d) => ({ prevClose: d === 1 ? 9 : 11 }));
  const req = request([pause, caps()]);
  const start = preview(m, req);
  assert.deepEqual(start.summary, { requested: 40000, limited: 20000, allowed: 20000, sell: 0 });
  const next = { ...req, steps: [{ pct: 100 }] };
  const result = preview(m, next);
  assert.equal(result.fills.length, 2);
  assert.equal(result.cash, 80000);
  assert.equal(result.selected, 5);
  assert.deepEqual(result.summary, { requested: 40000, limited: 20000, allowed: 0, sell: 0 });
  assert.equal(preview(m, { ...next, compareRisks: [caps()] }).comparison.firstDay, m.days[2]);
  assert.deepEqual(preview({ ...m }, next), result);
});
test("市场限制需要明确恢复，缺数据不解除，恢复后不自动补入旧计划", () => {
  const m = sample(5, (s, d) => ({ prevClose: d === 1 || (d === 2 && s > 1) ? 11 : 9, suspended: d === 3 }));
  const lock = {
    ...pause,
    params: { ...pause.params, duration: "until", releaseOp: ">=", releaseValue: 70 },
  };
  const run = runner(m, request([lock]));
  const results = [run(), run({}), run({}), run({})];
  assert.deepEqual(
    results.map((x) => x.riskReports[0].active),
    [true, true, true, false]
  );
  assert.deepEqual(
    results.map((x) => x.plans.length),
    [0, 0, 0, 2]
  );
});
test("逐股公式可以拦截第一名并按顺序递补，空仓时亏损比例不触发", () => {
  const m = sample(3, (s, d) => ({ close: s === 0 && d ? 12 : 10 }));
  const guard = risk("pause", {
    trigger: "stock",
    logic: "all",
    conditions: [{ label: "高于均线", expr: "C>MA(C,2)" }],
  });
  const req = request([guard, risk("pause", { trigger: "metric", metric: "lossPct", op: ">", value: 0 })]);
  req.item.params.defaults.refill = true;
  const r = preview(m, req);
  assert.deepEqual(
    r.plans.map((p) => p.symbol),
    ["SH600001", "SH600002"]
  );
  assert.equal(r.riskReports[1].active, false);
  assert.match(r.riskReports[1].detail, /无持仓/);
});
test("双向调仓遵守交易策略的分配方式和目标范围，暂停优先", () => {
  const m = sample();
  const bidirectional = (buyScope) =>
    dynamic({ effect: "both", buyScope, bands: [{ from: 0, to: null, pct: 30 }] });
  const options = { cash: 90000, positions: [hold(0)] };
  const onlyHeld = runner(m, request([bidirectional("held")], options));
  assert.deepEqual(
    onlyHeld().plans.map((o) => [o.symbol, o.action, o.remaining]),
    [["SH600000", "add", 20000]]
  );
  assert.equal(onlyHeld({}).positions[0].marketValue, 30000);
  const all = preview(m, request([bidirectional("all")], options));
  assert.deepEqual(
    all.plans.map((o) => o.remaining),
    [10000, 10000]
  );
  assert.deepEqual(
    all.plans.map((o) => o.action),
    ["add", "buy"]
  );
  const blocked = preview(m, request([bidirectional("all"), risk("block")], options));
  assert.equal(blocked.plans.length, 0);
});
test("次日开盘上涨，只能压低加仓金额，不能挪用当日收盘条件", () => {
  const m = sample(1, (s, d) => (d === 2 ? { open: 15, close: 8 } : {})),
    add = rule("add", { add: { mode: "step", portion: 10 } });
  const step = runner(m, request([caps(20)], { positions: [hold(0)], cash: 90000 }, [add]));
  assert.equal(step().reserved, 10000);
  const actual = step({});
  assert.equal(actual.fills[0].amount, 6000);
  assert.equal(actual.closed[0].released, 4000);
});
test("当日收盘触发禁买，撤销旧余单，只释放未成交部分", () => {
  const m = sample(1, (s, d) => ({ prevClose: d === 1 ? 9 : 11 }));
  const unfilled = rule("buy", { unfilled: "keep", validDays: 3 });
  const guard = { ...pause, params: { ...pause.params, action: "block" } };
  const run = runner(m, request([guard], {}, [unfilled]));
  assert.equal(run().reserved, 40000);
  const next = run({ pct: 40 });
  assert.equal(next.cash, 84000);
  assert.equal(next.reserved, 0);
  assert.equal(next.closed[0].released, 24000);
});
test("等分共享额度与无优先级的稀缺名额", () => {
  const m = sample(),
    req = request([risk("total", { maxPct: 13 })]);
  assert.deepEqual(
    preview(m, req).plans.map((p) => p.remaining),
    [6500, 6500]
  );
  const limited = request([risk("sectorCount", { maxCount: 1 })]);
  Object.assign(limited.item.params.defaults, { order: "none", range: "all" });
  assert.throws(() => preview(m, limited), /优先顺序/);
});
test("恰好 40% 时严格低于不成立，站上均线占比与上涨占比相互独立", () => {
  const m = sample(5, (s, d) => ({ prevClose: s < 2 ? 9 : 11, close: d === 0 ? 9 : 10 }));
  const result = preview(
    m,
    request([pause, risk("pause", { ...pause.params, metric: "aboveMA", maDays: 2 })])
  );
  assert.deepEqual(
    result.riskReports.map((r) => r.value),
    [40, 100]
  );
  assert.equal(result.plans.length, 2);
});
