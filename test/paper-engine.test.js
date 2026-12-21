"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { serialize, deserialize } = require("node:v8");
const { backtest, paperRunner, settings } = require("../server/backtest");
const { readMarket } = require("../server/quotes");
const { builtins } = require("../server/library");

const restore = (state) => deserialize(serialize(state));
const guard = (params) => ({ kind: "risk", type: "guard", params });
function rule(action, extra = {}) {
  return {
    id: action,
    enabled: true,
    name: action,
    action,
    subject: action === "buy" ? "candidates" : "holdings",
    target: "self",
    time: "next",
    repeat: "daily",
    frequency: "daily",
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
    ...extra,
  };
}
function setup(day, end) {
  const defaults = {
    range: "top",
    end: 2,
    order: "amount",
    held: "before",
    base: "assets",
    budget: 40,
    distribution: "equal",
    portion: 100,
    shortage: "scale",
  };
  return {
    day,
    end,
    initial: 100000,
    lotSize: 100,
    item: { name: "成交额优先", kind: "trade", type: "rules", params: { defaults, rules: [rule("buy")] } },
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "有价格", expr: "C>0" }] } },
  };
}
function fixture() {
  const days = ["07", "08", "09", "10", "11", "14", "15"].map((d) => "2026-12-" + d);
  const bars = days.map((date) => ({
    date,
    open: 10,
    low: 10,
    close: 10,
    high: 10,
    amount: 10000,
    volume: 100,
    limitUp: 20,
    limitDown: 5,
  }));
  const source = {
    stocks: [{ market: "SH", code: "600001", name: "测试股", board: "沪市主板" }],
    days,
    bars(stock, date, n = Infinity) {
      return bars.filter((b) => b.date <= date).slice(-n);
    },
  };
  return { source, bars, config: setup(days[0], days.at(-1)) };
}

// Compare every field, including IDs, reservations, order reasons and all
// cumulative metrics. Restore the same state twice to detect accidental reuse.
function verify(source, input) {
  const expected = [];
  const baseline = backtest(source, input, [], (day) => expected.push(day));
  const config = JSON.parse(JSON.stringify(settings(source, input)));
  config.end = config.day;
  let checkpoint = null;
  let latest;
  const daily = paperRunner(source, config);
  let batch = daily;
  for (const [i, detail] of expected.entries()) {
    const separate = paperRunner(source, config, checkpoint).next();
    if (i === 1 || i === 5) batch = paperRunner(source, config, checkpoint);
    latest = batch.next();
    assert.deepEqual(separate.detail, detail);
    assert.deepEqual(latest.detail, detail);
    assert.deepEqual(separate.summary, latest.summary);
    checkpoint = restore(separate.checkpoint);
    assert.equal(checkpoint.day, detail.day);
  }
  assert.deepEqual(latest.summary, baseline.summary);
  return expected;
}

const source = readMarket();
test(
  "05 文档账户 A 和 B 跨周末逐日、分段重启及连续计算与 04 一致",
  { skip: source.version !== "36c1e5603c4a2097bffa" && "仅适用文档原始行情快照" },
  () => {
    const config = setup("2026-12-14", "2026-12-15");
    config.selector = builtins.find((s) => s.type === "macd");
    config.item.params.rules.push(
      rule("sell", {
        steps: [
          {
            logic: "all",
            mode: "once",
            conditions: [
              { label: "死叉", expr: "DIF:=EMA(C,12)-EMA(C,26);\nDEA:=EMA(DIF,9);\nXG:CROSS(DEA,DIF);" },
            ],
          },
        ],
      })
    );
    config.risks = [
      guard({ trigger: "always", action: "single", maxPct: 10 }),
      guard({ trigger: "metric", action: "pause", metric: "rising", scope: "all", op: "<", value: 40 }),
    ];
    const [a14, a15] = verify(source, config);
    assert.deepEqual([a14.reserved, a14.available, a15.fills.length, a15.assets], [20000, 80000, 2, 99998]);
    assert.deepEqual(
      a15.positions.map((p) => [p.shares, p.sellable, p.floating]),
      [
        [100, 0, -14],
        [300, 0, 12],
      ]
    );
    const b = verify(source, { ...config, day: "2026-12-07" });
    assert.equal(b.length, 7);
    assert.deepEqual(
      b.slice(-3).map((d) => [d.day, d.positions.length, d.reserved, d.available, d.assets]),
      [
        ["2026-12-11", 3, 19942, 53228, 99710],
        ["2026-12-14", 4, 19850.6, 43843.4, 99253],
        ["2026-12-15", 6, 0, 48454, 98339],
      ]
    );
    assert.equal(b[5].cashFlow.released, 10466);
    const alternate = verify(source, { ...config, risks: config.risks.slice(0, 1) }).at(-1);
    assert.deepEqual([alternate.available, alternate.reserved, alternate.assets], [64760.4, 19999.6, 99998]);
  }
);

test("新增行情才执行待买，恢复时不重新结算历史日期、不修改历史计划", () => {
  const { source, config } = fixture();
  const [day, nextDay] = source.days;
  const runner = paperRunner({ ...source, days: [day] }, config);
  const first = runner.next();
  assert.equal(first.detail.plans[0].plannedDay, null);
  assert.throws(() => runner.next(), /没有下一交易日/);
  const full = paperRunner(source, config);
  full.next();
  const expected = full.next();
  const resumed = paperRunner(
    {
      ...source,
      bars(stock, date, n) {
        assert.notEqual(date, day, "不应从建账日重放");
        return source.bars(stock, date, n);
      },
    },
    config,
    first.checkpoint
  );
  const second = resumed.next();
  assert.equal(second.detail.fills[0].plannedDay, nextDay);
  assert.deepEqual(second.detail, expected.detail);
  assert.equal(first.detail.plans[0].plannedDay, null);
  assert.equal(first.checkpoint.trading.book.pending.size, 1);
  assert.throws(() => paperRunner(source, { ...config, initial: 12345 }, first.checkpoint), /账户设置/);
  assert.throws(
    () => paperRunner({ ...source, days: ["2026-12-04", ...source.days] }, config, first.checkpoint),
    /日历/
  );
});

test("定期建仓、跨日余单、分红、持股天数及累计佣金在恢复后延续", () => {
  const { source, bars, config } = fixture();
  config.initial = 10000;
  config.fees = { enabled: true, rate: 1, minimum: 5 };
  config.item.params.defaults.budget = 100;
  config.item.params.rules = [
    rule("buy", { frequency: "interval", every: 5, unfilled: "keep", validDays: 3 }),
    rule("sell", { frequency: "held", every: 2 }),
  ];
  bars[1].suspended = true;
  bars[3].dividend = 1;
  bars[4].open = 11;
  const days = verify(source, config);
  assert.equal(days[1].reserved, 10000);
  assert.equal(days[2].fills[0].shares, 900);
  assert.equal(days[3].positions[0].days, 2);
  assert.equal(days[3].equity[0].cash, 90);
  assert.deepEqual([days[4].cash, days[4].fees, days[4].dividends], [10980, 10, 90]);
  assert.equal(days[4].plans.length, 0);
  assert.equal(days[5].plans.length, 1);
  assert.equal(days[6].positions[0].cycle, 2);
});

test("连续条件与分步加仓、次数和开盘单股上限按上次进度复核", () => {
  const { source, config } = fixture();
  config.item.params.defaults.portion = 25;
  const step = {
    logic: "all",
    mode: "streak",
    days: 2,
    conditions: [{ label: "持仓至少一天", context: "days", op: ">=", value: 1 }],
  };
  config.item.params.rules.push(
    rule("add", {
      steps: [step, { ...step, mode: "once" }],
      repeat: "once",
      add: { mode: "step", portion: 25 },
    })
  );
  config.risks = [guard({ trigger: "always", action: "single", maxPct: 15 })];
  const days = verify(source, config);
  assert.deepEqual(
    days.map((d) => d.reserved),
    [10000, 0, 0, 5000, 0, 0, 0]
  );
  assert.equal(days.at(-1).positions[0].addCount, 1);
});

test("前日触发的开盘限额、持续风控和止损进度不因重启提前解除", () => {
  const { source, bars, config } = fixture();
  config.risks = [
    guard({ action: "single", trigger: "always", maxPct: 25 }),
    guard({
      action: "pause",
      trigger: "metric",
      metric: "position",
      op: ">",
      value: 20,
      duration: "days",
      days: 3,
    }),
  ];
  config.item.params.rules.push(rule("sell", { stopLoss: true }));
  bars[1].high = 12;
  const days = verify(source, config);
  assert.deepEqual(
    days[1].fills.map((f) => f.amount),
    [25000]
  );
  assert.equal(days[2].fills[0].stopLoss, true);
  assert.deepEqual(
    days.slice(1, 5).map((d) => d.riskReports[1].active),
    [true, true, true, false]
  );
  assert.equal(days[3].plans.length, 0);
  assert.equal(days[4].reserved, 25000);
});

test("后续日结和失败重试不改写已提交状态，不能提前重复分红", () => {
  const { source, bars, config } = fixture();
  const run = paperRunner(source, config);
  run.next();
  const second = run.next();
  const prior = restore(second.checkpoint);
  bars[2].special = true;
  assert.throws(() => run.next(), /权益/);
  bars[2].special = false;
  bars[2].dividend = 1;
  const resumed = paperRunner(source, config, second.checkpoint);
  const third = resumed.next();
  const fourth = resumed.next();
  assert.equal(third.detail.equity[0].cash, 400);
  assert.equal(fourth.summary.dividends, 400);
  assert.deepEqual(second.checkpoint, prior);
  assert.deepEqual(paperRunner(source, config, second.checkpoint).next().detail, third.detail);
});
