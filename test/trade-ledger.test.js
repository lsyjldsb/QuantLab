"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLedger } = require("../server/trade-ledger");

const a = "SH600001",
  b = "SZ000002";
function quotes(changes = {}) {
  const days = Array.from({ length: 7 }, (_, i) => "2026-01-0" + (i + 1));
  const stocks = [a, b].map((s) => ({ market: s.slice(0, 2), code: s.slice(2), name: s }));
  return {
    days,
    stocks,
    bars(stock, day, n) {
      return days
        .slice(0, days.indexOf(day) + 1)
        .flatMap((date, i) => {
          const patch = changes[stock.name]?.[i];
          return patch === null
            ? []
            : [
                {
                  date,
                  open: 10,
                  close: 10,
                  high: 10.5,
                  low: 9.5,
                  limitUp: 11,
                  limitDown: 9,
                  suspended: false,
                  ...patch,
                },
              ];
        })
        .slice(-n);
    },
  };
}
const keep = { id: "r", name: "再次出现信号", time: "next", unfilled: "keep", validDays: 2, recheck: true };
const buy = {
  id: "B",
  rule: keep,
  symbol: a,
  action: "buy",
  amount: 20000,
  originalBudget: 50000,
  reason: "入选",
};
const holding = {
  symbol: a,
  shares: 1000,
  firstPrice: 10,
  averagePrice: 10,
  days: 2,
  originalBudget: 30000,
  addCount: 0,
};

test("现金预留和待建仓名额跨标的共享，部分成交重放不重复占用，撤销只释放余单", () => {
  const book = createLedger(quotes(), { initial: 100000, cash: 100000 }, 1);
  book.mark(1);
  book.place(buy, 1);
  book.place(buy, 1);
  book.place({ ...buy, id: "C", symbol: b, amount: 70000 }, 1);
  assert.deepEqual(book.account(), {
    cash: 100000,
    reserved: 90000,
    available: 10000,
    assets: 100000,
    initial: 100000,
    occupied: 2,
  });
  assert.throws(() => book.place({ ...buy, id: "D" }, 1), /资金不足/);
  assert.equal(book.plans()[0].when, "2026-01-03");
  assert.equal(book.plans()[0].rule, "再次出现信号");
  const result = book.advance(1, { pct: 40, overrides: { C: { pct: 0, cancel: true } } });
  assert.equal(result.length, 1);
  assert.equal(result[0].amount, 8000);
  assert.equal(result[0].first, true);
  assert.equal(book.account().cash, 92000);
  assert.equal(book.account().reserved, 12000);
  assert.equal(book.account().available, 80000);
  assert.equal(book.account().occupied, 1);
  assert.equal(book.plans()[0].filled, 8000);
  assert.equal(book.plans()[0].remaining, 12000);
  assert.equal(book.closed[0].released, 70000);
  assert.deepEqual(book.advance(1, { pct: 100 }), []);
  assert.equal(book.account().reserved, 12000);
  book.mark(2);
  assert.equal(book.positions.get(a).firstIndex, 2);
  assert.equal(book.positions.get(a).days, 1);
  assert.equal(book.positions.get(a).addCount, 0);
  const second = book.advance(2, { pct: 100 });
  assert.equal(second[0].first, false);
  assert.equal(second[0].amount, 12000);
  assert.equal(book.positions.get(a).shares, 2000);
  assert.equal(book.positions.get(a).addCount, 0);
  assert.equal(book.positions.get(a).originalBudget, 50000);
  assert.equal(book.plans().length, 0);
  assert.equal(book.account().available, 80000);
  assert.equal(book.account().reserved, 0);
});

test("初始持仓加仓分笔只计一次，待卖不释放资金和名额，清仓买回开启新周期", () => {
  const book = createLedger(quotes(), { initial: 100000, cash: 90000, positions: [holding] }, 1);
  book.mark(1);
  book.place({ ...buy, action: "add" }, 1);
  book.advance(1, { pct: 40 });
  const p = book.positions.get(a);
  assert.equal(p.addCount, 1);
  assert.equal(p.cumulative, 18000);
  assert.equal(p.cycle, 1);
  assert.equal(book.account().available, 70000);
  book.cancel("B");
  book.cancel("B");
  assert.equal(book.account().available, 82000);
  book.mark(2);
  book.place({ id: "S", symbol: a, rule: keep, action: "sell", shares: 1800 }, 2);
  assert.equal(book.account().cash, 82000);
  assert.equal(book.account().occupied, 1);
  book.advance(2, { pct: 50 });
  assert.equal(book.account().occupied, 1);
  assert.equal(book.account().cash, 91000);
  book.mark(3);
  book.advance(3, { pct: 100 });
  assert.equal(book.account().occupied, 0);
  assert.equal(book.account().cash, 100000);
  assert.equal(book.positions.has(a), false);
  book.mark(4);
  book.place({ ...buy, id: "B2" }, 4);
  book.advance(4);
  assert.equal(book.positions.get(a).cycle, 2);
  assert.equal(book.positions.get(a).addCount, 0);
});

test("停牌、缺少单股行情、涨停买不到或跌停卖不出均有原因，余单到期释放", () => {
  const market = quotes({
    [a]: { 2: { suspended: true }, 3: null },
    [b]: { 2: { open: 11 }, 3: { open: 9 } },
  });
  const book = createLedger(market, { initial: 100000, cash: 100000 }, 1);
  book.mark(1);
  book.place(buy, 1);
  book.place({ ...buy, id: "C", symbol: b }, 1);
  assert.deepEqual(book.advance(1), []);
  assert.match(book.plans()[0].reason, /停牌/);
  assert.match(book.plans()[1].reason, /涨停/);
  assert.equal(book.account().reserved, 40000);
  book.mark(2);
  const trades = book.advance(2);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].symbol, b);
  assert.equal(trades[0].price, 9);
  assert.equal(book.closed[0].released, 20000);
  assert.match(book.closed[0].reason, /无行情/);
  assert.equal(book.closed[0].status, "expired");
  assert.equal(book.account().available, 80000);
  const other = createLedger(market, { cash: 200, positions: [{ ...holding, symbol: b }] }, 2);
  other.mark(2);
  other.place({ id: "S", symbol: b, rule: { ...keep, unfilled: "drop" }, action: "sell", shares: 1000 }, 2);
  assert.deepEqual(other.advance(2), []);
  assert.match(other.closed[0].reason, /跌停/);
  assert.equal(other.positions.get(b).shares, 1000);
});

test("当日新买部分不可卖，旧持仓可卖出，尾盘余单仅按可卖股数执行", () => {
  const book = createLedger(quotes(), { cash: 50000, positions: [holding] }, 1);
  book.mark(1);
  book.place({ ...buy, action: "add", amount: 5000 }, 1);
  book.advance(1);
  book.mark(2);
  assert.equal(book.positions.get(a).shares, 1500);
  assert.equal(book.positions.get(a).sellable, 1000);
  book.place({ id: "S", symbol: a, action: "sell", shares: 1500, rule: { ...keep, time: "close" } }, 2);
  const trades = book.advance(2);
  assert.equal(trades[0].shares, 1000);
  assert.equal(trades[0].day, "2026-01-03");
  assert.equal(book.positions.get(a).shares, 500);
  assert.match(book.plans()[0].reason, /当日|当天/);
  book.mark(3);
  assert.equal(book.advance(3)[0].shares, 500);
  assert.equal(book.positions.size, 0);
});

test("按昨日高点判断盘中回落，开盘已越过触发价按开盘估算，不能读取稍后行情", () => {
  const market = quotes({
    [a]: {
      0: { high: 10.6 },
      1: { open: 9.5, low: 9.4, high: 10.9 },
      2: { open: 10.95, high: 11.1, close: 10.1 },
    },
  });
  const book = createLedger(market, { cash: 80000, positions: [holding] }, 1);
  book.mark(1);
  book.mark(1);
  assert.equal(book.positions.get(a).priorHigh, 10.6);
  assert.equal(book.positions.get(a).highestPrice, 10.9);
  const rule = { ...keep, time: "intraday", steps: [{ conditions: [{ context: "drawdown", op: ">=" }] }] };
  book.place({ id: "S", symbol: a, rule, action: "sell", shares: 1000, triggerPrice: 9.8 }, 1);
  const sell = book.advance(1)[0];
  assert.equal(sell.price, 9.5);
  assert.equal(sell.day, "2026-01-02");
  const next = createLedger(market, { cash: 80000, positions: [holding] }, 1);
  next.mark(1);
  next.place({ ...buy, action: "add" }, 1);
  next.advance(1);
  assert.equal(next.positions.get(a).highestPrice, 10.95);
  next.mark(2);
  assert.equal(next.positions.get(a).priorHigh, 10.9);
  assert.equal(next.positions.get(a).highestPrice, 11.1);
  const unknown = createLedger(market, { cash: 100, positions: [{ ...holding, days: 8 }] }, 1);
  unknown.mark(1);
  assert.equal(unknown.positions.get(a).priorHigh, null);
  assert.equal(unknown.positions.get(a).highestPrice, null);
});

test("按实际开盘价复核补仓股数和市值，释放多余计划款，不透支", () => {
  function run(mode, open, amount) {
    const market = quotes({ [a]: { 2: { open, limitUp: 13 } } });
    const book = createLedger(
      market,
      {
        cash: 5000,
        positions: [{ ...holding, originalBudget: 10500, reduced: true, remainingSoldShares: 300 }],
      },
      1
    );
    book.mark(1);
    book.place({ ...buy, action: "add", rule: { ...keep, add: { mode } }, amount }, 1);
    book.advance(1);
    return book;
  }
  const low = run("buyback", 8, 3000);
  assert.equal(low.positions.get(a).shares, 1300);
  assert.equal(low.positions.get(a).remainingSoldShares, 0);
  assert.equal(low.closed[0].released, 600);
  assert.equal(low.account().available, 2600);
  const high = run("buyback", 12, 3000);
  assert.equal(high.positions.get(a).remainingSoldShares, 50);
  assert.equal(high.account().available, 2000);
  const target = run("restore", 10.3, 500);
  assert.equal(target.positions.get(a).marketValue, 10500);
  assert.equal(target.closed[0].released, 300);
  const full = run("restore", 10.6, 500);
  assert.equal(full.positions.get(a).addCount, 0);
  assert.equal(full.account().available, 5000);
});

test("最后一天无下个开盘时只留下待执行计划", () => {
  const market = quotes();
  const end = market.days.length - 1;
  const book = createLedger(market, { cash: 30000 }, end);
  book.mark(end);
  book.place(buy, end);
  assert.deepEqual(book.advance(end), []);
  assert.equal(book.plans()[0].when, "下一交易日");
  assert.equal(book.account().reserved, 20000);
  assert.equal(book.positions.size, 0);
});
