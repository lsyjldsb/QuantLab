"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { backtest, settings } = require("../server/backtest");
const { createLedger } = require("../server/trade-ledger");
const { settle } = require("../server/trade-state");
const { quoteFill, buyingPower } = require("../server/trade-fees");

const fees = { enabled: true, rate: 1, minimum: 5 };
const symbol = "SH600001";
const stock = { market: "SH", code: "600001", board: "沪市主板", name: "样本" };
const defaults = {
  range: "all",
  order: "code",
  held: "before",
  base: "assets",
  budget: 100,
  distribution: "equal",
  portion: 100,
  shortage: "scale",
};
function rule(action, time, id = action, conditions = []) {
  return {
    id,
    enabled: true,
    name: id,
    action,
    time,
    target: "self",
    subject: action === "buy" ? "candidates" : "holdings",
    frequency: "daily",
    repeat: "daily",
    unfilled: "drop",
    steps: [{ mode: "once", logic: "all", conditions }],
  };
}
function fixture(patches = [{}, {}, { open: 11, close: 11, high: 11 }]) {
  const series = patches.map((patch, i) => ({
    date: "2026-01-0" + (i + 1),
    open: 10,
    close: 10,
    high: 10,
    low: 10,
    volume: 100,
    amount: 1000,
    limitUp: 12,
    limitDown: 8,
    ...patch,
  }));
  const days = series.map((b) => b.date);
  const market = {
    days,
    stocks: [stock],
    bars: (_, day, n = Infinity) => series.filter((b) => b.date <= day).slice(-n),
  };
  const input = {
    day: days[0],
    end: days.at(-1),
    initial: 10000,
    fees,
    lotSize: 100,
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "低价", expr: "C<=10" }] } },
    item: {
      kind: "trade",
      type: "rules",
      params: { defaults, rules: [rule("buy", "next"), rule("sell", "next")] },
    },
  };
  return { market, input };
}

test("04 整手佣金算例，买入费用进入成本，卖出只计净回款，期末 10,890 元", () => {
  const { market, input } = fixture();
  const days = [];
  const { summary, fills } = backtest(market, input, [], (d) => days.push(d));
  assert.deepEqual(
    fills.map((f) => [f.action, f.shares, f.gross, f.fee, f.amount, f.cash, f.stockValue]),
    [
      ["buy", 900, 9000, 5, 9005, 995, 9000],
      ["sell", 900, 9900, 5, 9895, 10890, 0],
    ]
  );
  assert.equal(days[0].fees, 0);
  assert.equal(days[0].reserved, 10000);
  assert.equal(days[1].cashFlow.released, 995);
  assert.equal(days[1].cashFlow.spent, 9005);
  assert.equal(days[1].positions[0].cost, 9005);
  assert.equal(days[1].positions[0].firstPrice, 10);
  assert.equal(days[1].floating, -5);
  assert.equal(days[1].realized, 0);
  assert.equal(days[2].cashFlow.proceeds, 9895);
  assert.equal(days[2].realized, 890);
  assert.equal(summary.fees, 10);
  assert.equal(summary.pnl, 890);
  assert.equal(summary.assets, 10890);
  assert.equal(summary.returnPct, 8.9);
  assert.equal(summary.wins, 1);
  assert.equal(summary.winRate, 100);
  assert.deepEqual(backtest(market, input).fills, fills);
  const free = backtest(market, { ...input, fees: false });
  assert.equal(free.fills[0].shares, 1000);
  assert.equal(free.summary.fees, 0);
  assert.equal(free.summary.assets, 11000);
});

test("同委托同日分笔只补佣金差额，重放不收两次，跨日或新委托另算最低佣金", () => {
  const fill = (fillId, index, shares, id = "B") => ({
    type: "fill",
    id,
    fillId,
    index,
    shares,
    price: 10,
    fees,
  });
  const plan = { type: "plan", action: "buy", id: "B", amount: 90000 };
  let s = settle(settle(null, { type: "init", cash: 100000 }), plan);
  s = settle(s, fill(1, 1, 2000));
  assert.equal(s.cash, 79995);
  s = settle(s, fill(2, 1, 2000));
  assert.equal(s.cash, 59995);
  s = settle(s, fill(3, 1, 2000));
  assert.equal(s.cash, 39994);
  assert.deepEqual(settle(s, fill(3, 1, 2000)), s);
  s = settle(s, fill(4, 2, 1000));
  assert.equal(s.cash, 29989);
  assert.equal(s.reserved, 19989);
  s = settle(s, { type: "cancel", id: "B" });
  s = settle(s, { ...plan, action: "reduce", id: "R", shares: 4000 });
  s = settle(s, fill(1, 2, 2000, "R"));
  assert.equal(s.cost, 50007.86);
  assert.equal(s.cash, 49984);
  s = settle(s, fill(2, 2, 2000, "R"));
  assert.equal(s.cash, 69984);
  assert.equal(s.cost, 30004.72);
  s = settle(s, { ...plan, action: "sell", id: "S", shares: 3000 });
  s = settle(s, fill(1, 2, 3000, "S"));
  assert.equal(s.cash, 99979);
  assert.equal(s.cost, 0);
});

test("按金额估算用含佣金预算求最大成交额，精确到分，预算不足时释放且不收费", () => {
  const { market, input } = fixture();
  const decimal = backtest(market, { ...input, lotSize: 1 });
  assert.equal(decimal.fills[0].shares, 999.5);
  assert.equal(decimal.fills[0].amount, 10000);
  assert.equal(decimal.fills[0].cash, 0);
  const days = [];
  const tooSmall = backtest(market, { ...input, initial: 1004.99 }, [], (d) => days.push(d));
  assert.equal(tooSmall.fills.length, 0);
  assert.equal(tooSmall.summary.fees, 0);
  assert.equal(days[1].cashFlow.released, 1004.99);
  assert.match(days[1].closed[0].reason, /含佣金不足 100 股/);
  const order = { buy: true };
  for (const rate of [0, 0.0001, 1, 2.1357, 9999.9999]) {
    for (const budget of [0.01, 5.01, 1000, 50005, 1e12]) {
      const config = { enabled: true, rate, minimum: 0 };
      const gross = buyingPower(config, order, 1, budget);
      assert.ok(quoteFill(config, order, 1, gross).amount <= budget);
      assert.ok(quoteFill(config, order, 1, gross + 0.01).amount > budget);
    }
  }
  assert.equal(quoteFill({ ...fees, minimum: 0 }, order, 1, 50).fee, 0.01);
  for (const bad of [{ rate: NaN }, { rate: -1 }, { rate: 10000 }, { rate: 1.00001 }, { minimum: 0.001 }])
    assert.throws(() => settings(market, { ...input, fees: { ...fees, ...bad } }), /佣金/);
});

test("停牌、涨停买入、跌停卖出无佣金，余单释放可追踪", () => {
  for (const [bar, reason] of [
    [{ suspended: true }, /停牌/],
    [{ limitUp: 10 }, /涨停/],
    [{ open: null }, /缺少/],
  ]) {
    const { market, input } = fixture([{}, bar]);
    const days = [];
    const { summary } = backtest(market, input, [], (d) => days.push(d));
    assert.equal(summary.fees, 0);
    assert.equal(days[1].cashFlow.released, 10000);
    assert.match(days[1].closed[0].reason, reason);
  }
  const { market, input } = fixture([{}, {}, { limitDown: 10 }]);
  const days = [];
  const { summary } = backtest(market, input, [], (d) => days.push(d));
  assert.equal(summary.fees, 5);
  assert.equal(days[2].positions[0].shares, 900);
  assert.match(days[2].closed[0].reason, /跌停/);
});

test("当日加仓锁定新股，只对原有可卖股数计费；现金不足支付佣金时不透支", () => {
  const { market } = fixture();
  const book = createLedger(
    market,
    {
      cash: 3005,
      lotSize: 100,
      fees,
      positions: [{ symbol, shares: 1000, firstPrice: 10 }],
    },
    0,
    true
  );
  book.place({ id: "A", action: "add", rule: rule("add", "next"), symbol, amount: 3005 }, 0);
  assert.equal(book.settlePhase(1, "next")[0].shares, 300);
  book.mark(1);
  book.place({ id: "S", action: "sell", rule: rule("sell", "close"), symbol, shares: 1300 }, 1);
  const sold = book.settlePhase(1, "close")[0];
  assert.equal(sold.shares, 1000);
  assert.equal(sold.amount, 9995);
  assert.equal(sold.remaining, 300);
  assert.match(book.closed[0].reason, /当天买入/);
  const small = createLedger(
    market,
    {
      cash: 0,
      lotSize: 1,
      fees,
      positions: [{ symbol, shares: 0.1, firstPrice: 10 }],
    },
    0,
    true
  );
  small.place({ id: "S", action: "sell", rule: rule("sell", "close"), symbol, shares: 0.1 }, 0);
  assert.deepEqual(small.settlePhase(0, "close"), []);
  assert.match(small.closed[0].reason, /不足以支付佣金/);
  assert.equal(small.positions.get(symbol).shares, 0.1);
});

test("满仓换股只动用原股卖出净回款，原现金不能补足下一手的佣金", () => {
  const { market } = fixture();
  market.stocks.push({ ...stock, code: "600002" });
  const book = createLedger(
    market,
    { cash: 5000, lotSize: 100, fees, positions: [{ symbol, shares: 1000, firstPrice: 10 }] },
    0,
    true
  );
  book.placePair(
    { pairId: "pair", outgoing: symbol, incoming: "SH600002", amount: 10000, reason: "换股", maxStocks: 1 },
    0
  );
  const [sale, buy] = book.settlePhase(1, "next");
  assert.equal(sale.amount, 9995);
  assert.equal(buy.orderCommitted, 9995);
  assert.equal(buy.shares, 900);
  assert.equal(buy.amount, 9005);
  assert.equal(buy.released, 990);
  assert.equal(buy.available, 5990);
  assert.equal(buy.assets, 14990);
});

test("盘中双触发只对最终成交的一笔计费，先看开盘，先后未知时止损", () => {
  for (const [open, price, reason] of [
    [11.5, 11.5, /开盘已触及/],
    [10, 9, /日内先后未知/],
  ]) {
    const { market, input } = fixture([{}, { open, high: 12, low: 8.5, close: 11.5 }]);
    input.item.params.rules = [
      rule("buy", "close"),
      rule("sell", "intraday", "take", [{ label: "止盈", context: "profit", op: ">=", value: 10 }]),
      rule("sell", "intraday", "stop", [{ label: "止损", context: "profit", op: "<=", value: -10 }]),
    ];
    const { fills, summary } = backtest(market, input);
    assert.equal(fills.length, 2);
    assert.equal(fills[1].price, price);
    assert.match(fills[1].planReason, reason);
    assert.equal(summary.fees, 10);
    assert.equal(summary.assets, 995 + price * 900 - 5);
  }
});
