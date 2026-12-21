"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { dipItem } = require("../server/dip-profile");
const { exitSignal, reduction } = require("../server/dip-trading");
const { builtins } = require("../server/library");
const { paperRunner, backtest, settings } = require("../server/backtest");
const { verify } = require("../server/paper-store");

function fixture(t) {
  const days = Array.from({ length: 206 }, (_, i) =>
    new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10)
  );
  const stocks = ["000001", "000002"].map((code) => ({
    code,
    market: "SZ",
    name: "样本" + code,
    firstDay: days[0],
    lastDay: days.at(-1),
  }));
  const rows = stocks.map((s) =>
    days.map((date) => ({
      date,
      name: s.name,
      open: 10,
      close: 10,
      high: 10.2,
      low: 9.8,
      factor: 1,
      limitUp: 11,
      limitDown: 9,
      amount: 2e8,
      volume: 2e7,
      dividend: 0,
      bonus: 0,
    }))
  );
  for (const bars of rows)
    Object.assign(bars[200], { high: 10.5, low: 9.5, close: 10.1, volume: 22e6, amount: 220e6 });
  const market = {
    days,
    stocks,
    bars: (s, d, n) => rows[stocks.indexOf(s)].filter((b) => b.date <= d).slice(-n),
  };
  const config = {
    day: days[201],
    end: days.at(-1),
    initial: 100000,
    item: dipItem(),
    selector: builtins.find((s) => s.type === "bottom"),
    fees: { enabled: true, rate: 3, minimum: 5 },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ql-csi300-"));
  const old = process.env.QUANTLAB_CSI300_FILE;
  const file = (process.env.QUANTLAB_CSI300_FILE = path.join(dir, "index.json"));
  const csi = { format: 1, code: "SH000300", closes: Object.fromEntries(days.map((d) => [d, 3000])) };
  fs.writeFileSync(file, JSON.stringify(csi));
  t.after(() => {
    if (old == null) delete process.env.QUANTLAB_CSI300_FILE;
    else process.env.QUANTLAB_CSI300_FILE = old;
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  return { days, market, config, rows, file, csi };
}

test("原版单仓仅接受原始选股、固定规则与原版费用", (t) => {
  const { market, config } = fixture(t);
  assert.throws(() => settings(market, { ...config, fees: false }), /佣金/);
  assert.throws(
    () => settings(market, { ...config, selector: builtins.find((s) => s.type === "macd") }),
    /放量探底/
  );
  assert.throws(() => settings(market, { ...config, risks: [{}] }), /大盘/);
  config.item.params.defaults.maxStocks = 2;
  assert.throws(() => settings(market, config), /规则版本/);
});
test("首日可用期初前一日信号，开盘等于上限可以买，超限不递补", (t) => {
  const { market, config, rows, days } = fixture(t);
  config.end = config.day;
  const b = rows[0][201];
  Object.assign(b, { open: 10.23, high: 10.3 });
  const order = backtest(market, config).fills[0];
  assert.deepEqual(
    [order.symbol, order.signalDay, order.shares, order.price, order.fee],
    ["SZ000001", days[200], 9700, 10.25, 30.82] // 2,983 分佣金和 99 分过户费
  );
  b.open = 10.24;
  assert.equal(backtest(market, config).fills.length, 0);
  b.open = 10;
  b.risk = true;
  assert.equal(backtest(market, config).fills.length, 0);
});

test("累计减仓不重复，收盘达到保护条件时清仓优先，止损线严格小于", () => {
  assert.deepEqual(
    [reduction(1000, 0, 1), reduction(700, 300, 1), reduction(700, 300, 2), reduction(100, 0, 2)],
    [300, 0, 300, 0]
  );
  const p = { shares: 1000, firstPrice: 10, highestPrice: 11 };
  const state = { stop: 9.5, sold: 0 };
  assert.equal(exitSignal(state, p, [{ close: 9.5 }]).id, undefined);
  assert.equal(exitSignal(state, p, [{ close: 9.49 }]).id, "support");
  assert.equal(exitSignal(state, p, [{ close: 11 }]).shares, 600);
  assert.equal(exitSignal(state, { ...p, highestPrice: 12.5 }, [{ close: 11.5 }]).id, "trail");
  assert.equal(exitSignal(state, p, Array(60).fill({ close: 10.5, factor: 1 })).id, "ma60");
});

test("触发两档只做一笔，卖出受阻顺延，清仓优先且不在当日换入，逐日续跑一致", (t) => {
  const { market, config, rows, days, csi, file } = fixture(t);
  const bars = rows[0];
  Object.assign(bars[201], { high: 11, close: 11 });
  Object.assign(bars[202], { open: 9, low: 9, close: 9.1, amount: 190e6 });
  Object.assign(rows[1][202], { high: 10.5, low: 9.5, close: 10.1, volume: 24e6, amount: 240e6 });
  const runner = paperRunner(market, config);
  const first = runner.next();
  assert.equal(first.detail.plans[0].remaining, 6600);
  const second = runner.next();
  assert.equal(second.detail.closed[0].action, "reduce");
  assert.equal(second.detail.plans[0].action, "sell");
  assert.equal(second.detail.fills.length, 0);
  const third = runner.next();
  assert.deepEqual(
    third.detail.fills.map((f) => [f.action, f.shares]),
    [["sell", 9900]]
  );
  verify(third.detail, third.summary, third.checkpoint);
  const resumed = paperRunner(market, config, second.checkpoint).next();
  assert.deepEqual(third.detail, resumed.detail);
  csi.closes[days[201]]--;
  fs.writeFileSync(file, JSON.stringify(csi));
  assert.throws(() => paperRunner(market, config, second.checkpoint), /历史行情已改变/);
});

test("除权日开盘前记税后分红及送股，未清仓市值按原始收盘估值", (t) => {
  const { market, config, rows, days } = fixture(t);
  const b = rows[0][202];
  Object.assign(b, {
    dividend: 1,
    bonus: 1,
    open: 9,
    high: 9.1,
    low: 8.9,
    close: 9,
    factor: 10 / 9,
    amount: 18e7,
    limitDown: 8.1,
    limitUp: 9.9,
  });
  const result = backtest(market, { ...config, end: days[202] });
  assert.equal(result.summary.dividends, 792);
  assert.equal(result.summary.open, 1);
  assert.equal(result.timeline.at(-1).marketValue, 10890 * 9);
  assert.equal(result.timeline.at(-1).dailyPnl, -198);
});
