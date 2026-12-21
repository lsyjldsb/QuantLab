"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runner, intervalRunner } = require("../server/trade-preview");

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
const rule = (action, time, extra = {}) => ({
  id: action + time,
  name: action + time,
  action,
  time,
  enabled: true,
  subject: action === "buy" ? "candidates" : "holdings",
  target: "self",
  frequency: "daily",
  repeat: "daily",
  unfilled: "drop",
  steps: [{ logic: "all", mode: "once", conditions: [] }],
  ...extra,
});
const risk = (action, options) => ({
  name: action,
  type: "guard",
  kind: "risk",
  params: { action, trigger: "always", ...options },
});
function touch(id, context, op, value, options = {}) {
  return rule("sell", "intraday", {
    id,
    steps: [{ logic: "all", mode: "once", conditions: [{ label: id, context, op, value }] }],
    ...options,
  });
}
function fixture(series, rules, risks = [], options = {}) {
  const days = series[0].map((_, i) => "2026-01-" + String(i + 1).padStart(2, "0"));
  const stocks = series.map((_, i) => ({
    market: "SH",
    code: String(600000 + i),
    name: "股票" + i,
    board: "沪市主板",
    i,
  }));
  const market = {
    days,
    stocks,
    last: days.at(-1),
    bars(stock, day, n = Infinity) {
      assert.ok(day <= this.last, "越界读取行情 " + day);
      return days
        .slice(0, days.indexOf(day) + 1)
        .map((date, i) => ({
          date,
          open: 10,
          close: 10,
          high: 10,
          low: 10,
          prevClose: 9,
          factor: 1,
          volume: 100,
          amount: 1000 - stock.i,
          ...series[stock.i][i],
        }))
        .slice(-n);
    },
  };
  const body = {
    day: days[0],
    cash: 100000,
    initial: 100000,
    lotSize: 100,
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "交易", expr: "C>0" }] } },
    item: { kind: "trade", type: "rules", params: { defaults, rules } },
    risks,
    ...options,
  };
  return { market, body, step: intervalRunner(market, body) };
}

test("单日空仓有次日计划，延长区间只在实际交易日成交；与组合预演逐日对账", () => {
  const quote = (open, close) => ({ open, close, high: Math.max(open, close), low: Math.min(open, close) });
  const { market, body, step } = fixture(
    [
      [{}, quote(76.8, 76.66), {}],
      [{}, quote(25.2, 25.24), {}],
    ],
    [rule("buy", "next")],
    [risk("single", { maxPct: 10 })]
  );
  const preview = runner(market, body);
  market.last = market.days[0];
  const first = step();
  assert.equal(first.selected, 2);
  assert.equal(first.fills.length, 0);
  assert.equal(first.reserved, 20000);
  assert.deepEqual(first.plans, preview().plans);
  market.last = market.days[1];
  const second = step();
  assert.deepEqual(
    second.fills.map((f) => [f.signalDay, f.day, f.shares, f.available, f.marketValue, f.assets]),
    [
      [first.day, second.day, 100, 82320, 7680, 100000],
      [first.day, second.day, 300, 84760, 15240, 100000],
    ]
  );
  assert.equal(second.cash, 84760);
  assert.equal(second.assets, 99998);
  assert.equal(second.assets, preview({}).assets);
  assert.equal(second.timeline.length, 1);
  assert.deepEqual(intervalRunner(market, body)(), first);
});

test("末日收盘仍可成交，不能预支次日价格或触发同轮持仓条件", () => {
  const { step } = fixture([[{ close: 12, high: 12 }]], [rule("buy", "close"), rule("sell", "next")]);
  const result = step();
  assert.equal(result.fills.length, 1);
  assert.equal(result.fills[0].price, 12);
  assert.equal(result.fills[0].time, "close");
  assert.equal(result.positions[0].sellable, 0);
  assert.equal(result.positions[0].shares, 3300);
  assert.equal(result.plans.length, 0);
  assert.equal(result.assets, 100000);
  assert.throws(step, /没有下一交易日/);
});

test("盘中先减仓，收盘只清剩余持股，并按实际成交时间分别记录", () => {
  const { step } = fixture(
    [[{}, { high: 12, close: 11.5 }]],
    [
      rule("buy", "close", { repeat: "once" }),
      touch("take", "profit", ">=", 10, { action: "reduce", sellPct: 33 }),
      rule("sell", "close"),
    ]
  );
  step();
  const day = step();
  assert.deepEqual(
    day.fills.map((f) => [f.time, f.price, f.shares, f.remaining]),
    [
      ["intraday", 11, 1300, 2700],
      ["close", 11.5, 2700, 0],
    ]
  );
  assert.equal(day.assets, 105350);
  assert.equal(day.positions.length, 0);
  assert.equal(day.fills[1].assets, day.assets);
});

test("同日双触价，明确的开盘跳空先处理，盘中先后未知才止损优先", () => {
  for (const [open, id, price] of [
    [11.5, "take", 11.5],
    [10, "stop", 9],
  ]) {
    const { step } = fixture(
      [[{}, { open, high: 12, low: 8.5 }]],
      [
        rule("buy", "close", { repeat: "once" }),
        touch("take", "profit", ">=", 10),
        touch("stop", "profit", "<=", -10, { stopLoss: true }),
      ],
      ["stops", "filledStops"].map((metric) =>
        risk("block", { trigger: "metric", metric, op: ">=", value: 1 })
      )
    );
    step();
    const day = step();
    assert.equal(day.fills.length, 1);
    assert.equal(day.fills[0].ruleId, id);
    assert.equal(day.fills[0].price, price);
    assert.equal(day.fills[0].triggerPrice, id === "stop" ? 9 : 11);
    assert.match(day.fills[0].planReason, open === 10 ? /日内先后未知/ : /开盘已触及/);
    assert.equal(day.riskReports[0].hits.length, 1);
    assert.equal(day.riskReports[1].hits.length, Number(id === "stop"));
  }
});

test("跟踪回落仅使用昨日高点；次日开盘新买的股数当日不可卖", () => {
  const trailing = touch("trailing", "drawdown", ">=", 10);
  const { step } = fixture(
    [[{}, { high: 13, close: 12 }, { open: 12, high: 14, low: 11 }]],
    [rule("buy", "close", { repeat: "once" }), trailing]
  );
  step();
  assert.equal(step().fills.length, 0);
  assert.equal(step().fills[0].price, 11.7);
  const run = fixture([[{}, {}]], [rule("buy", "next"), rule("sell", "close")]).step;
  run();
  const day = run();
  assert.equal(day.fills.length, 1);
  assert.equal(day.positions[0].sellable, 0);
  assert.match(day.closed[0].reason, /当日不可卖/);
});

test("收盘减仓和主动降仓只扣一次，次日卖出计划基于剩余目标", () => {
  const { step } = fixture(
    [[{}, {}]],
    [rule("buy", "close", { repeat: "once" }), rule("reduce", "close", { sellPct: 25 })],
    [risk("reduce", { trigger: "metric", metric: "position", op: ">=", value: 40, maxPct: 50 })]
  );
  step();
  const day = step();
  assert.equal(day.positions[0].shares, 3000);
  assert.equal(day.plans.length, 1);
  assert.equal(day.plans[0].remaining, 1000);
  assert.equal(day.plans[0].time, "next");
});

test("账户条件只判断一次，收盘刚买入的股票不加入原先的全持仓卖出计划", () => {
  const { step } = fixture(
    [[{}, {}]],
    [rule("buy", "close"), rule("sell", "next", { subject: "account", target: "holdings" })]
  );
  const first = step();
  assert.equal(first.positions.length, 1);
  assert.equal(first.plans.length, 0);
  const second = step();
  assert.equal(second.plans[0].remaining, 4000);
  assert.equal(second.positions[0].sellable, 4000);
});

test("停牌余单延后开盘，预留继续占用，恢复时只算一次买入", () => {
  const { step } = fixture(
    [[{}, { suspended: true }, { open: 20, high: 20, close: 20 }, {}]],
    [rule("buy", "next", { unfilled: "keep", validDays: 2, repeat: "once" })]
  );
  const first = step();
  const second = step();
  assert.equal(second.selected, null);
  assert.equal(second.reserved, 40000);
  assert.equal(second.fills.length, 0);
  const third = step();
  assert.equal(third.fills.length, 1);
  assert.equal(third.fills[0].signalDay, first.day);
  assert.equal(third.fills[0].remaining, 2000);
  assert.equal(third.reserved, 0);
  assert.equal(step().fills.length, 0);
});

test("按金额模式允许小数股，开盘成交资产不引用当日收盘价", () => {
  const { step } = fixture(
    [
      [{}, { open: 12, high: 15, close: 15 }],
      [{}, { open: 12, high: 15, close: 15 }],
    ],
    [rule("buy", "next")],
    [],
    { lotSize: 1, end: "2026-01-02" }
  );
  step();
  const day = step();
  assert.equal(day.fills[0].shares, 1666.6666666667);
  assert.equal(day.fills[0].assets, 100000);
  assert.equal(day.fills[1].assets, 100000);
  assert.equal(day.assets, 110000);
  assert.throws(step, /区间已结束/);
});

test("收盘止损首次成交可限制下一日计划，不回滚当日开盘买入", () => {
  const { step } = fixture(
    [
      [{}, {}, {}],
      [{}, {}, {}],
      [{}, {}, {}],
    ],
    [rule("buy", "next", { allocation: { ...defaults, end: 1 } }), rule("sell", "close", { stopLoss: true })],
    [risk("block", { trigger: "metric", metric: "filledStops", op: ">=", value: 1 })]
  );
  step();
  const second = step();
  assert.equal(second.fills.length, 1);
  assert.equal(second.riskReports[0].active, false);
  const third = step();
  assert.deepEqual(
    third.fills.map((f) => f.time),
    ["next", "close"]
  );
  assert.equal(third.riskReports[0].active, true);
  assert.match(third.riskReports[0].detail, /收盘成交后复核/);
  assert.ok(third.rows.some((r) => r.reason.includes("暂停所有买入")));
  assert.equal(third.plans.length, 0);
});
