"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { settings, backtest } = require("../server/backtest");
const { intervalRunner } = require("../server/trade-preview");
const { indexOrders, orderChanges } = require("../server/backtest-orders");

function setup(n = 8) {
  const days = ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
  const stocks = Array.from({ length: n }, (_, index) => ({
    market: "SH",
    code: "60000" + index,
    name: "股票" + index,
    board: "沪市主板",
  }));
  const market = {
    days,
    stocks,
    bars(stock, day, k = Infinity) {
      const i = Number(stock.code.slice(-1));
      return days
        .slice(0, days.indexOf(day) + 1)
        .slice(-k)
        .map((date) => ({
          date,
          open: 10,
          close: 10,
          high: 10,
          low: 10,
          volume: 100 * (i + 1),
          amount: 1000 * (i + 1),
          limitUp: 11,
          limitDown: 9,
        }));
    },
  };
  const defaults = {
    range: "all",
    order: "amount",
    held: "before",
    base: "assets",
    budget: 90,
    distribution: "equal",
    portion: 100,
    shortage: "scale",
  };
  const buy = {
    id: "buy",
    enabled: true,
    name: "按成交额买入",
    action: "buy",
    subject: "candidates",
    target: "self",
    time: "next",
    repeat: "daily",
    frequency: "daily",
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
  };
  const guard = {
    kind: "risk",
    name: "最多两只",
    type: "guard",
    params: { trigger: "always", action: "count", maxCount: 2 },
  };
  const input = {
    day: days[0],
    end: days.at(-1),
    initial: 100000,
    lotSize: 100,
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "有价格", expr: "C>0" }] } },
    item: { kind: "trade", type: "rules", params: { defaults, rules: [buy] } },
    risks: [guard],
  };
  return { days, market, defaults, buy, input };
}

test("先按持股名额排出交易目标，再均分预算。列表顺序不影响获批金额", () => {
  const { market, input, defaults } = setup();
  const days = [];
  backtest(market, input, [], (d) => days.push(d));
  assert.equal(days[0].selected, 8);
  assert.deepEqual(
    days[0].plans.map((o) => [o.symbol, o.remaining]),
    [
      ["SH600007", 45000],
      ["SH600006", 45000],
    ]
  );
  assert.equal(days[0].riskReports[0].effects.length, 6);
  assert.equal(days[1].cash, 10000);
  assert.equal(days[1].positions.length, 2);
  assert.equal(days[1].reserved, 0);
  defaults.order = "none";
  assert.throws(() => settings(market, input), /优先顺序/);
});

test("权重分配只统计入围目标，同时披露分子、分母及分配金额", () => {
  const { market, input, defaults } = setup();
  Object.assign(defaults, { distribution: "weighted", weightExpr: "V" });
  const days = [];
  backtest(market, input, [], (d) => days.push(d));
  const chosen = days[0].rows.filter((r) => r.chosen);
  // Formula V counts lots. The local snapshot stores individual shares.
  assert.deepEqual(
    chosen.map((o) => [o.weight, o.totalWeight, o.requested]),
    [
      [8, 15, 48000],
      [7, 15, 42000],
    ]
  );
  assert.match(chosen[0].reason, /8 \/ 15/);
});

function follow() {
  const { days, market, defaults, buy, input } = setup(1);
  Object.assign(defaults, { budget: 100, portion: 20 });
  input.risks = [];
  input.item.params.rules.push({
    ...buy,
    id: "add",
    action: "add",
    subject: "holdings",
    name: "按原预算补仓",
    unfilled: "keep",
    validDays: 3,
    add: { mode: "step", portion: 20, maxAdds: 1, capCumulative: true },
  });
  const next = intervalRunner(market, { ...input, cash: input.initial });
  const index = indexOrders(),
    history = new Map();
  const step = (options) => {
    const detail = next(options);
    history.set(detail.day, structuredClone(detail));
    index.add(detail.day, orderChanges(detail));
    return detail;
  };
  step();
  const id = step().plans[0].id;
  const trace = () => index.trace(id, (date) => history.get(date));
  return { days, step, index, id, trace };
}

test("同一加仓委托分笔成交，现金与预留分别核对，重复复盘不重算", () => {
  const { days, step, index, id, trace } = follow();
  const d = step({ pct: 40 });
  assert.equal(d.reserved, 12000);
  assert.deepEqual(d.cashFlow, {
    cash: 80000,
    reserved: 20000,
    allocated: 0,
    spent: 8000,
    proceeds: 0,
    released: 0,
  });
  assert.equal(
    index.list(new URLSearchParams({ status: "partial", action: "add", q: "补仓" })).rows[0].id,
    id
  );
  assert.equal(trace().events.length, 2);
  const last = step();
  assert.equal(last.positions[0].addCount, 1);
  assert.equal(last.cash, 60000);
  assert.equal(last.cashFlow.spent, 12000);
  const r = trace();
  assert.deepEqual(
    r.events.map((e) => [e.day, e.kind]),
    [
      [days[1], "signal"],
      [days[2], "fill"],
      [days[3], "fill"],
    ]
  );
  assert.equal(r.orderFilled, 20000);
  assert.equal(r.status, "filled");
  assert.equal(r.released, 0);
  assert.deepEqual(trace(), r);
  assert.equal(index.size, 2);
  assert.throws(() => index.trace("missing", () => null), /没有找到/);
});

test("未成交顺延后只撤销剩余款，释放不重复算作收入", () => {
  const { days, step, trace } = follow();
  step({ pct: 40 });
  const keep = step({ pct: 0 });
  assert.equal(keep.cashFlow.released, 0);
  const cancelled = step({ cancel: true });
  assert.equal(cancelled.cashFlow.released, 12000);
  assert.equal(cancelled.cash, 72000);
  assert.equal(cancelled.available, 72000);
  const r = trace();
  assert.equal(r.released, 12000);
  assert.equal(r.status, "partClosed");
  assert.equal(r.events.at(-1).day, days.at(-1));
  assert.equal(r.events.find((e) => e.kind === "defer" && e.day === days[3]).remaining, 12000);
});

test("配对按信号日关联，同股同日的独立卖单不混入换股", () => {
  const index = indexOrders();
  for (const day of ["2026-04-20", "2026-04-21"]) {
    const rows = ["a", "b", "c"].map((id, i) => ({
      signalDay: day,
      id: id + day,
      symbol: i === 1 ? "B" : "A",
      counterpart: i === 1 ? "A" : "B",
      pairId: i === 2 ? null : "P1",
      rule: "换股",
      released: 0,
      orderRemaining: 100,
      orderFilled: 0,
    }));
    index.add(day, rows);
  }
  const pairs = index.list(new URLSearchParams({ status: "pair" }));
  assert.equal(pairs.total, 4);
  assert.deepEqual(
    pairs.rows.map((r) => r.related),
    ["b2026-04-20", "a2026-04-20", "b2026-04-21", "a2026-04-21"]
  );
});
