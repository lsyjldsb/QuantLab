"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { intervalRunner } = require("../server/trade-preview");
const { createLedger } = require("../server/trade-ledger");

const [A, B, C] = ["SH600001", "SH600002", "SH600003"];
const days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-12"];
const defaults = {
  range: "all",
  order: "score",
  held: "before",
  base: "assets",
  budget: 100,
  distribution: "equal",
  portion: 100,
  maxStocks: 2,
  shortage: "scale",
};
const selector = {
  kind: "select",
  type: "formula",
  scoring: true,
  params: { scoring: "formula", scoreExpr: "C", conditions: [{ label: "有量", expr: "V>0" }] },
};
const buy = {
  id: "buy",
  name: "空仓建仓",
  action: "buy",
  enabled: true,
  subject: "candidates",
  target: "self",
  frequency: "daily",
  repeat: "daily",
  time: "next",
  unfilled: "drop",
  steps: [{ logic: "all", mode: "once", conditions: [{ label: "首次入选", expr: "V=1" }] }],
};
const add = {
  ...buy,
  id: "add",
  name: "按预算补两成",
  action: "add",
  subject: "holdings",
  unfilled: "keep",
  validDays: 3,
  steps: [{ logic: "all", mode: "once", conditions: [] }],
  add: { mode: "step", portion: 20, maxAdds: 1, capCumulative: true },
};
function quotes(prices, changes = {}) {
  const stocks = Object.keys(prices).map((symbol) => ({
    code: symbol.slice(2),
    market: "SH",
    name: symbol,
    board: "沪市主板",
  }));
  return {
    days,
    stocks,
    bars(stock, day, n = Infinity) {
      const close = prices[stock.name];
      return days
        .slice(0, days.indexOf(day) + 1)
        .map((date, i) => ({
          date,
          open: close,
          close,
          high: close,
          low: close,
          volume: i === 0 && stock.name === C ? 0 : (i + 1) * 100,
          amount: 10000,
          ...changes[stock.name]?.[i],
        }))
        .slice(-n);
    },
  };
}
function replay(market, initial, params, risks = []) {
  return intervalRunner(market, {
    day: days[0],
    initial,
    cash: initial,
    lotSize: 100,
    selector,
    item: { kind: "trade", type: "rules", params },
    risks,
  });
}
function withAdd(changes, risks = []) {
  const step = replay(
    quotes({ [A]: 10 }, changes),
    100000,
    {
      defaults: { ...defaults, portion: 20 },
      rules: [buy, add],
    },
    risks
  );
  const first = step();
  assert.equal(first.fills.length, 0);
  assert.equal(first.reserved, 20000);
  const second = step();
  assert.equal(second.positions[0].originalBudget, 100000);
  assert.equal(second.plans[0].action, "add");
  assert.equal(second.plans[0].orderSize, 20000);
  const partial = step({ pct: 40 });
  assert.deepEqual(
    [partial.cash, partial.available, partial.assets],
    [72000, 72000 - partial.reserved, 100000]
  );
  assert.equal(partial.positions[0].addCount, 1);
  assert.equal(partial.fills[0].first, true);
  assert.equal(partial.fills[0].amount, 8000);
  return { step, partial, order: second.plans[0] };
}

test("空仓起算，2 万加仓分笔 8,000 和 12,000，首笔才计次数，成交归属各自交易日", () => {
  const { step, partial, order } = withAdd();
  assert.equal(partial.reserved, 12000);
  assert.equal(partial.plans.length, 1);
  const saved = structuredClone(partial);
  const completed = step();
  assert.deepEqual(partial, saved);
  assert.deepEqual(
    [completed.cash, completed.reserved, completed.available, completed.assets],
    [60000, 0, 60000, 100000]
  );
  assert.equal(completed.plans.length, 0);
  assert.equal(completed.positions[0].addCount, 1);
  assert.equal(completed.positions[0].cumulative, 40000);
  assert.equal(completed.fills[0].first, false);
  assert.equal(completed.fills[0].amount, 12000);
  for (const entry of [order, partial.plans[0], partial.fills[0], completed.fills[0]]) {
    assert.equal(entry.id, order.id);
    assert.equal(entry.orderSize, 20000);
    assert.equal(entry.plannedDay, days[2]);
    assert.equal(entry.signalDay, days[1]);
    assert.equal(entry.orderFilled + entry.orderRemaining, 20000);
  }
  assert.deepEqual(
    [partial.fills[0].day, partial.plans[0].when, completed.fills[0].day],
    [days[2], days[3], days[3]]
  );
});

test("余单撤销或延期到期均只释放未成交的 12,000，保留实际持仓", () => {
  for (const cancel of [true, false]) {
    const { step, partial, order } = withAdd({
      [A]: { 3: { suspended: true }, 4: { open: 11, limitUp: 11 } },
    });
    assert.equal(partial.reserved, 12000);
    let done = step({ overrides: { [order.id]: { cancel } } });
    if (!cancel) {
      assert.equal(done.plans[0].lastAttemptDay, days[3]);
      assert.match(done.plans[0].lastAttemptReason, /停牌/);
      assert.equal(done.plans[0].plannedDay, days[2]);
      assert.equal(done.plans[0].when, days[4]);
      assert.equal(done.reserved, 12000);
      done = step();
    }
    assert.deepEqual([done.available, done.reserved, done.cash], [72000, 0, 72000]);
    assert.equal(done.positions[0].shares, 2800);
    assert.equal(done.positions[0].addCount, 1);
    assert.equal(done.plans.length, 0);
    const [closed] = done.closed;
    assert.equal(closed.id, order.id);
    assert.equal(closed.status, cancel ? "cancelled" : "expired");
    assert.deepEqual(
      [closed.orderSize, closed.orderFilled, closed.orderRemaining, closed.released],
      [20000, 8000, 0, 12000]
    );
    assert.deepEqual(step().closed, []);
  }
});

test("缩减已成交部分的余单保留原编号与首次成交状态，不能重复释放或恢复额度", () => {
  for (const cancel of [true, false]) {
    const market = quotes({ [A]: 10 });
    const book = createLedger(market, { cash: 100000 }, 0, true);
    book.place({ symbol: A, id: "P", rule: add, action: "buy", amount: 20000 }, 0);
    book.settlePhase(1, "next", { pct: 40 });
    book.resize("P", 7000, "单股上限收紧");
    book.resize("P", 7000);
    book.resize("P", 12000);
    assert.equal(book.closed.length, 1);
    assert.equal(book.closed[0].status, "reduced");
    assert.equal(book.closed[0].released, 5000);
    assert.equal(book.closed[0].orderRemaining, 7000);
    assert.equal(book.account().reserved, 7000);
    assert.equal(book.plans()[0].orderSize, 20000);
    const [done] = book.settlePhase(2, "next", { cancel });
    if (cancel) {
      assert.equal(done, undefined);
      assert.equal(book.closed[1].released, 7000);
    } else {
      assert.equal(done.first, false);
      assert.equal(done.released, 0);
      assert.equal(done.orderFilled, 15000);
      assert.equal(done.orderRemaining, 0);
    }
    assert.equal(book.account().available, cancel ? 92000 : 85000);
    assert.equal(book.account().reserved, 0);
  }
});

test("当日总仓位升至 28% 后触发单股 35% 上限，次日只成交缩减后的 7,000 元", () => {
  const risk = {
    kind: "risk",
    type: "guard",
    name: "单股上限",
    params: { trigger: "metric", metric: "position", op: ">", value: 25, action: "single", maxPct: 35 },
  };
  const { step, order, partial } = withAdd({}, [risk]);
  assert.equal(partial.plans[0].id, order.id);
  assert.deepEqual([partial.reserved, partial.cash, partial.available], [7000, 72000, 65000]);
  assert.equal(partial.closed[0].status, "reduced");
  assert.equal(partial.closed[0].released, 5000);
  const complete = step();
  assert.equal(complete.fills[0].id, order.id);
  assert.equal(complete.fills[0].orderSize, 20000);
  assert.equal(complete.fills[0].orderFilled, 15000);
  assert.equal(complete.fills[0].orderReleased, 5000);
  assert.equal(complete.fills[0].amount, 7000);
  assert.equal(complete.fills[0].released, 0);
  assert.equal(complete.positions[0].addCount, 1);
  assert.deepEqual([complete.reserved, complete.cash, complete.available], [0, 65000, 65000]);
});

test("同一股票两笔委托中一笔到期不提前作废同日另一笔", () => {
  const book = createLedger(quotes({ [A]: 10 }), { cash: 100000 }, 0, true);
  for (const id of ["A", "B"])
    book.place(
      { symbol: A, id, rule: { ...buy, unfilled: "keep", validDays: 1 }, action: "buy", amount: 10000 },
      0
    );
  const [fill] = book.settlePhase(1, "next", { overrides: { A: { pct: 0 } } });
  assert.equal(fill.id, "B");
  assert.equal(book.closed[0].id, "A");
  assert.equal(book.closed[0].status, "expired");
  assert.equal(book.account().cash, 90000);
});

function withSwap(changes, paused = false) {
  const risks = paused
    ? [
        {
          kind: "risk",
          type: "guard",
          name: "满仓暂停",
          params: { action: "pause", trigger: "metric", metric: "position", op: ">", value: 90 },
        },
      ]
    : [];
  const step = replay(
    quotes({ [A]: 60, [B]: 75, [C]: 80 }, changes),
    120000,
    {
      defaults,
      rules: [buy],
      swap: { enabled: true, order: "score", weakest: "score", minGap: 10, maxPairs: 1 },
    },
    risks
  );
  assert.equal(step().positions.length, 0);
  const signal = step();
  assert.deepEqual(signal.positions.map((p) => p.symbol).sort(), [A, B]);
  const pair = signal.rows.filter((r) => r.pairId);
  assert.deepEqual(
    pair.map((r) => [r.symbol, r.action, r.score]),
    [
      [A, "sell", 60],
      [C, "buy", 80],
    ]
  );
  assert.equal(signal.occupied, 2);
  assert.equal(signal.reserved, 0);
  if (!paused) {
    assert.equal(signal.plans[0].id, pair[0].orderId);
    assert.equal(signal.plans[1].id, pair[1].orderId);
    assert.equal(signal.plans[1].conditional, true);
    assert.equal(signal.plans[1].orderCommitted, 0);
  }
  return { step, signal, pair };
}

test("满仓的 60、75、80 分只考虑换出 60 分的持仓，禁止买入或开盘前撤销均不卖原股", () => {
  for (const paused of [true, false]) {
    const { step, signal, pair } = withSwap({}, paused);
    if (paused) {
      assert.equal(signal.plans.length, 0);
      assert.ok(pair.every((r) => r.allowed === 0));
    }
    const day = step(paused ? {} : { overrides: { [pair[1].orderId]: { cancel: true } } });
    assert.equal(day.fills.length, 0);
    assert.equal(day.cash, 0);
    assert.equal(day.occupied, 2);
    assert.deepEqual(day.positions.map((p) => p.symbol).sort(), [A, B]);
    if (!paused) assert.equal(day.closed.filter((o) => o.pairId === pair[0].pairId).length, 2);
  }
});

test("原持仓卖出一半不释放名额，再次换仓使用新的配对编号及尚余持仓市值", () => {
  const { step, pair } = withSwap();
  const day = step({ pct: 50 });
  assert.equal(day.fills.length, 1);
  assert.equal(day.fills[0].remaining, 500);
  assert.equal(day.fills[0].pairId, pair[0].pairId);
  assert.deepEqual(day.positions.map((p) => p.symbol).sort(), [A, B]);
  assert.equal(day.cash, 30000);
  assert.equal(day.occupied, 2);
  assert.equal(day.closed.find((o) => o.symbol === C).released, 0);
  assert.notEqual(day.plans[0].pairId, pair[0].pairId);
  assert.equal(day.plans.find((o) => o.symbol === C).orderSize, 30000);
});

test("换出后新股票涨停保留到账现金，其他情况按实际到账金额与整手上限换入", () => {
  for (const blocked of [true, false]) {
    const { step, pair } = withSwap({ [A]: { 2: { open: 56 } }, [C]: { 2: { limitUp: blocked ? 80 : 90 } } });
    const day = step();
    assert.equal(day.fills[0].id, pair[0].orderId);
    assert.equal(day.fills[0].amount, 56000);
    assert.equal(day.reserved, 0);
    if (blocked) {
      assert.equal(day.fills.length, 1);
      assert.equal(day.closed[0].id, pair[1].orderId);
      assert.match(day.closed[0].reason, /涨停.*保留为现金/);
      assert.equal(day.available, 56000);
      assert.equal(day.occupied, 1);
    } else {
      const incoming = day.fills[1];
      assert.equal(incoming.pairId, day.fills[0].pairId);
      assert.equal(incoming.id, pair[1].orderId);
      assert.equal(incoming.orderSize, 60000);
      assert.equal(incoming.orderCommitted, 56000);
      assert.equal(incoming.orderReleased, 0);
      assert.equal(incoming.amount, 56000);
      assert.equal(incoming.shares, 700);
      assert.equal(day.cash, 0);
      assert.equal(day.occupied, 2);
    }
  }
});
