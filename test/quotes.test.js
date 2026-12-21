"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { readMarket } = require("../server/quotes");
const { series, members } = require("../server/breadth");

test("an absent quote directory gives an empty market", (t) => {
  const original = process.env.QUANTLAB_QUOTES_DIR;
  t.after(() => {
    if (original == null) delete process.env.QUANTLAB_QUOTES_DIR;
    else process.env.QUANTLAB_QUOTES_DIR = original;
  });
  process.env.QUANTLAB_QUOTES_DIR = path.join(__dirname, "no-local-data");
  const market = readMarket();
  assert.equal(market.days.length, 0);
  assert.equal(market.stocks.length, 0);
  assert.deepEqual(market.bars({ code: "600570" }), []);
});

test("local quotes honor the cutoff and trailing window without modifying the snapshot", (t) => {
  const market = readMarket();
  if (!market.stocks.length) return t.skip("No local snapshot installed");
  assert.equal(readMarket(), market);
  const stock = market.stocks.find((s) => s.firstDay < s.lastDay);
  if (!stock) return t.skip("A multi-day stock is required");
  const bars = market.bars(stock);
  assert.equal(bars[0].date, stock.firstDay);
  assert.equal(bars.at(-1).date, stock.lastDay);
  assert.equal(bars.at(-1).name, stock.name);
  assert.ok(bars.every((bar, i) => !i || bar.date > bars[i - 1].date));
  assert.deepEqual(market.bars(stock, "1900-01-01"), []);
  assert.deepEqual(market.bars(stock, stock.lastDay, 1), bars.slice(-1));
  assert.deepEqual(market.bars(stock, bars.at(-2).date, 1), bars.slice(-2, -1));
  assert.deepEqual(market.bars(stock, bars.at(-2).date), bars.slice(0, -1));
  assert.deepEqual(
    market.closes(stock, bars.at(-2).date),
    bars
      .slice(0, -1)
      .filter((b) => !b.suspended)
      .map((b) => b.close)
  );
});

test("历史行业仅在有效区间归属，重叠日、空档和错误文件不影响行情", (t) => {
  // Keep all sector inputs in memory. Never write to the installed snapshot.
  const { statSync, readFileSync } = fs;
  const isSectorFile = (file) => typeof file === "string" && path.basename(file) === "sectors.json";
  let contents = null;
  let revision = 0;
  t.mock.method(fs, "statSync", (file, opts) => {
    if (!isSectorFile(file)) return statSync(file, opts);
    if (contents === null) return undefined;
    return { isFile: () => true, ino: 1, size: contents.length, mtimeNs: revision, ctimeNs: revision };
  });
  t.mock.method(fs, "readFileSync", (file, opts) =>
    isSectorFile(file) ? Buffer.from(contents) : readFileSync(file, opts)
  );
  const base = readMarket();
  if (base.days.length < 6) return t.skip("需要至少 6 日的本地行情");
  const window = base.days.slice(-6);
  const [first, second, third, gap, fifth, last] = window;
  const stock = base.stocks.find((item) => {
    const bars = base.bars(item, last, 6);
    return (
      bars.length === 6 &&
      bars.every(
        (b, i) =>
          b.date === window[i] && b.volume > 0 && b.factor > 0 && b.close > 0 && !b.suspended && !b.special
      )
    );
  });
  if (!stock) return t.skip("没有连续可比的股票");
  const periods = [
    [fifth, last, "行业乙"],
    [first, second, "行业甲"],
    [second, third, "行业丙"],
  ];
  function load(value) {
    contents =
      typeof value === "string" || value === null
        ? value
        : JSON.stringify({ format: 1, stocks: { [stock.code]: value } });
    revision++;
    return readMarket();
  }
  const labels = (market) => market.bars(stock, last, 6).map((b) => b.sector);
  const market = load(periods);
  assert.equal(readMarket(), market);
  assert.notEqual(market.version, base.version);
  assert.deepEqual(labels(market), ["行业甲", null, "行业丙", null, "行业乙", "行业乙"]);
  const metadata = market.stocks.find((s) => s.code === stock.code);
  assert.equal(metadata.sector, null);
  assert.equal(metadata.latestSector, "行业乙");
  assert.equal(market.bars(stock, second, 1)[0].sector, null);
  assert.deepEqual(members(market, gap, "all", "sector", "行业乙"), []);
  assert.deepEqual(
    members(market, third, "all", "sector", "行业丙").map((s) => s.code),
    [stock.code]
  );
  assert.equal(series(market, [last])[0].sectors[0].name, "行业乙");

  const updated = load([[first, last, "行业丁"]]);
  assert.notEqual(updated.version, market.version);
  assert.equal(series(updated, [last])[0].sectors[0].name, "行业丁");
  assert.equal(labels(market).at(-1), "行业乙");
  for (const invalid of [
    "{",
    '{"format":2}',
    [["2025-02-30", last, "行业甲"]],
    [[last, first, "行业甲"]],
    [[first, last, "  "]],
    null,
  ]) {
    const snapshot = load(invalid);
    assert.deepEqual(labels(snapshot), Array(6).fill(null));
    assert.deepEqual(snapshot.bars(stock, last, 6), base.bars(stock, last, 6));
  }
  assert.equal(readMarket().version, base.version);
});
