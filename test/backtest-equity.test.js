"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { backtest } = require("../server/backtest");
const { createLedger } = require("../server/trade-ledger");
const { runner } = require("../server/trade-preview");

const symbol = "SH600001";
const days = ["2026-02-02", "2026-02-03", "2026-02-04", "2026-02-05"];
const stock = { market: "SH", code: "600001", name: "权益股", board: "沪市主板" };
const quote = (price, extra) => ({
  open: price,
  close: price,
  high: price,
  low: price,
  volume: 10000,
  amount: 100000,
  limitUp: price * 1.1,
  limitDown: price * 0.9,
  factor: 1,
  ...extra,
});
const ex = quote(4.9, { factor: 10 / 4.9, dividend: 2, bonus: 10 });
function market(...series) {
  const bars = series.map((b, i) => ({ ...b, date: days[i] }));
  return {
    days: days.slice(0, bars.length),
    stocks: [stock],
    bars: (_, day, size = Infinity) => bars.filter((b) => b.date <= day).slice(-size),
  };
}
function rule(action, time = "next", conditions = []) {
  return {
    id: action,
    name: action,
    action,
    time,
    subject: action === "buy" ? "candidates" : "holdings",
    enabled: true,
    target: "self",
    repeat: "daily",
    frequency: "daily",
    unfilled: "drop",
    steps: [{ mode: "once", logic: "all", conditions }],
  };
}
function setup(data, ...rules) {
  const defaults = {
    range: "top",
    order: "amount",
    end: 1,
    held: "before",
    base: "assets",
    budget: 100,
    distribution: "equal",
    portion: 100,
    shortage: "scale",
  };
  return {
    initial: 10000,
    cash: 10000,
    lotSize: 100,
    day: data.days[0],
    end: data.days.at(-1),
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "股价", expr: "C>0" }] } },
    item: { kind: "trade", type: "rules", params: { defaults, rules: [rule("buy"), ...rules] } },
  };
}

test("除权日开盘先处理昨日持仓权益，再清仓。预演、回测、现金对账和整轮盈亏一致", () => {
  const data = market(quote(10), quote(10), ex);
  const input = setup(data, rule("sell"));
  const result = backtest(data, input);
  const last = result.timeline.at(-1);
  assert.deepEqual(
    result.fills.map((f) => f.shares),
    [1000, 2000]
  );
  assert.equal(last.equity[0].added, 1000);
  assert.deepEqual(
    last.equity[0].orders.map((o) => [o.before, o.after]),
    [[1000, 2000]]
  );
  assert.equal(last.cashFlow.dividends, 200);
  assert.equal(last.cashFlow.proceeds, 9800);
  assert.equal(last.cash, 10000);
  assert.equal(last.pnl, 0);
  assert.equal(result.summary.flat, 1);
  assert.equal(result.summary.dividends, 200);
  const preview = runner(data, input);
  preview();
  preview({});
  assert.equal(preview({}).cash, last.cash);
});

test("除权日刚买入的股票不享有历史权益，按此前持仓调整三类止损参考线", () => {
  for (const context of ["profit", "avgProfit", "drawdown"]) {
    const condition = {
      label: "止损",
      context,
      op: context === "drawdown" ? ">=" : "<=",
      value: context === "drawdown" ? 1 : -1,
    };
    const data = market(quote(10), quote(10, { dividend: 1 }), ex);
    const details = [];
    const result = backtest(data, setup(data, rule("sell", "intraday", [condition])), [], (d) =>
      details.push(d)
    );
    assert.equal(result.fills.length, 1);
    assert.equal(result.summary.dividends, 200);
    assert.equal(result.summary.assets, 10000);
    const [p] = details.at(-1).positions;
    assert.equal(p.cost, 10000);
    assert.equal(p.firstPrice, 4.9);
    assert.equal(p.averagePrice, 4.9);
    assert.equal(p.highestPrice, 4.9);
    assert.equal(p.sellable, 2000);
    assert.equal(p.floating, -200);
    assert.equal(details.at(-1).realized, 200);
  }
});

test("停牌除权仍按除权参考价估值，复牌时不重复计入分红和送转", () => {
  const data = market(
    quote(10),
    quote(10),
    { ...ex, suspended: true, open: 0 },
    quote(5, { factor: ex.factor })
  );
  const result = backtest(data, setup(data));
  assert.deepEqual(
    result.timeline.map((d) => d.assets),
    [10000, 10000, 10000, 10200]
  );
  assert.equal(result.timeline[2].marketValue, 9800);
  assert.equal(result.timeline[3].equity.length, 0);
  assert.equal(result.summary.dividends, 200);
});

test("前日清仓只成交一部分，送转只换算余单，整手和小数股分开处理，重读不入账", () => {
  const data = market(quote(10), quote(10), quote(8, { dividend: 1.25, bonus: 1.85 }));
  for (const lotSize of [100, 1]) {
    const initial = { cash: 0, lotSize, positions: [{ symbol, shares: 1000, firstPrice: 10 }] };
    const book = createLedger(data, initial, 0, true);
    const keep = { ...rule("sell"), unfilled: "keep", validDays: 3 };
    book.place({ id: "exit", symbol, action: "sell", shares: 1000, rule: keep }, 0);
    const [partial] = book.settlePhase(1, "next", { pct: 50 });
    assert.equal(partial.shares, 500);
    const [event] = book.equity(2);
    const remaining = lotSize === 100 ? 592 : 592.5;
    assert.equal(event.cash, 62.5);
    assert.equal(book.positions.get(symbol).shares, remaining);
    assert.equal(book.positions.get(symbol).reservedShares, remaining);
    assert.equal(book.plans()[0].remaining, remaining);
    assert.equal(book.plans()[0].orderSize, 1000);
    assert.deepEqual(book.equity(2), []);
    assert.equal(book.account().cash, 5062.5);
    const [final] = book.settlePhase(2, "next");
    assert.equal(final.shares, remaining);
    assert.equal(final.remaining, 0);
    assert.equal(final.orderFilled, 500 + remaining);
  }
});

test("特殊公司行为、缺少权益资料或因子冲突时，只保留中断前的交易日", () => {
  for (const event of [{ special: true }, { factor: 2 }, { dividend: 2, factor: 2 }, { bonus: -1 }]) {
    const data = market(quote(10), quote(10), quote(5, event), quote(8));
    const result = backtest(data, setup(data));
    assert.equal(result.interruption.day, days[2]);
    assert.match(result.interruption.reason, /权益股 SH600001/);
    assert.equal(result.timeline.length, 2);
    assert.equal(result.summary.totalDays, 2);
    assert.equal(result.summary.assets, 10000);
    assert.equal(result.summary.dividends, 0);
  }
});

test("缺行情不能掩盖复牌时无法核实的权益变化，也不能提前读取复牌行情", () => {
  const data = market(quote(10), quote(10), quote(10), quote(5, { factor: 2 }));
  const bars = data.bars;
  data.bars = (stock, day, n = Infinity) =>
    bars(stock, day)
      .filter((b) => b.date !== days[2])
      .slice(-n);
  const input = setup(data);
  const short = backtest(data, { ...input, end: days[2] });
  assert.equal(short.interruption, undefined);
  assert.equal(short.timeline[2].marketValue, 10000);
  const long = backtest(data, input);
  assert.equal(long.interruption.day, days[3]);
  assert.deepEqual(long.timeline, short.timeline);
});
