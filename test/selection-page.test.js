"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../server/api");
const templates = require("../server/templates");
const { readMarket } = require("../server/quotes");
global.window = {};
require("../src/shared/base");
require("../src/pages/selection-view");
require("../src/shared/stock-chart");
const view = window.QL.selectionView;
const strategy = (type) => templates.find((s) => s.type === type);
const result = { day: "2026-01-05" };
const stock = {
  market: "SZ",
  code: "000123",
  name: "A",
  rank: 1,
  score: 0,
  bar: { close: 12, pct: 0, amount: 3000 },
};

test("界面和 CSV 只展示策略声明的列，纯筛选不补序号", () => {
  for (const [type, expectRank, expectScore] of [
    ["macd", false, false],
    ["liquid", true, false],
    ["strength", false, true],
    ["trend", true, true],
  ]) {
    const s = strategy(type);
    const cols = view.columns(s);
    const text = view.csv(result, s, [stock], cols);
    const [heading] = text.split("\r\n");
    assert.equal(heading.includes("排名"), expectRank);
    assert.equal(heading.includes("评分"), expectScore);
    assert.ok(!heading.includes("序号"));
    assert.ok(text.includes('"000123"'));
    assert.equal(
      cols.some((c) => c.key === "rank"),
      expectRank
    );
    assert.equal(
      cols.some((c) => c.key === "score"),
      expectScore
    );
  }
});

test("升序、降序、还原和 CSV 均保留原名次、零值及缺失值", () => {
  const strategyInfo = strategy("trend");
  const cols = view.columns(strategyInfo);
  const score = cols.find((c) => c.key === "score");
  const rows = [
    stock,
    { ...stock, code: "000124", rank: 2, score: null },
    { ...stock, code: "000125", rank: 3, score: 10 },
  ];
  const sorted = (dir) => view.sorted(rows, { ...score, dir });
  assert.deepEqual(
    sorted(-1).map((r) => r.rank),
    [3, 1, 2]
  );
  assert.deepEqual(
    sorted(1).map((r) => r.rank),
    [1, 3, 2]
  );
  assert.deepEqual(
    view.sorted(rows, null).map((r) => r.rank),
    [1, 2, 3]
  );
  const lines = view.csv(result, { ...strategyInfo, name: "=ABC" }, sorted(-1), cols).split("\r\n");
  assert.match(lines[1], /"'=ABC".*"000125","3"/);
  assert.match(lines[2], /"0"$/);
  assert.match(lines[3], /""$/);
});

test("选股 API 限定可用的交易日、策略、参数和行情版本", async (t) => {
  const market = readMarket();
  if (!market.days.length) return t.skip("未安装行情");
  const q = (params) => api("/api/selections", new URLSearchParams(params));
  await assert.rejects(q({ type: "unknown" }), /选股策略不可用/);
  await assert.rejects(q({ type: "bottom", minScore: 101 }), /最低得分/);
  await assert.rejects(q({ type: "macd", date: "2100-01-01" }), /没有完整行情/);
  await assert.rejects(api("/api/stock", new URLSearchParams({ symbol: "SH600570", version: "old" })), {
    status: 409,
  });
});

test("01 文档恒生电子案例，选股与个股行情都截止到 2025-07-29", async (t) => {
  const market = readMarket();
  const date = "2025-07-29";
  if (!market.days.includes(date) || !market.stocks.some((s) => s.code === "600570"))
    return t.skip("本地数据不覆盖该案例");
  const snapshot = await api("/api/selections", new URLSearchParams({ date, type: "macd" }));
  const row = snapshot.rows.find((r) => r.code === "600570");
  assert.ok(row);
  assert.equal(row.bar.date, date);
  assert.equal(row.bar.close, 37.82);
  assert.equal(row.score, undefined);
  assert.equal(row.rank, undefined);
  assert.deepEqual(
    row.conditions.map((c) => c.actual),
    ["0.9188 ≤ 1.0643", "1.2018 > 1.0918"]
  );
  const detail = await api(
    "/api/stock",
    new URLSearchParams({ symbol: "SH600570", date, version: snapshot.version })
  );
  assert.ok(detail.bars.every((bar) => bar.date <= date));
  assert.equal(detail.bars.at(-1).date, date);
  assert.equal(detail.bars.at(-1).close, row.bar.close);
  assert.ok(detail.bars.every((b) => b.factor > 0));
  const forward = window.QL.stockSeries(detail.bars, "day", "forward");
  const raw = window.QL.stockSeries(detail.bars, "day", "raw");
  assert.equal(forward.at(-1).close, row.bar.close);
  assert.equal(raw.at(-1).dif.toFixed(4), "1.2018");
  assert.equal(forward[0].open, detail.bars[0].open * (detail.bars[0].factor / detail.bars.at(-1).factor));
});

test("先复权后合成周月 K，三种口径都保持原始量额", () => {
  const bars = [
    { date: "2025-07-28", open: 20, high: 24, low: 18, close: 22, factor: 1.5, volume: 110, amount: 2300 },
    { date: "2025-07-29", open: 11, high: 13, low: 10, close: 12, factor: 3, volume: 90, amount: 1080 },
  ];
  for (const period of ["week", "month"]) {
    for (const [mode, expected] of [
      ["forward", [10, 13, 9, 12]],
      ["backward", [20, 26, 18, 24]],
      ["raw", [20, 24, 10, 12]],
    ]) {
      const result = window.QL.stockSeries(bars, period, mode);
      assert.equal(result.length, 1);
      const { open, high, low, close, volume, amount } = result[0];
      assert.deepEqual([open, high, low, close], expected);
      assert.deepEqual([volume, amount], [200, 3380]);
    }
  }
  assert.equal(bars[0].open, 20);
});

test("复权同步重算均线和 MACD，缩短截止日不会用到之后的因子", () => {
  const bars = Array.from({ length: 32 }, (_, i) => ({
    date: new Date(Date.UTC(2025, 6, i + 1)).toISOString().slice(0, 10),
    open: 12,
    high: 14,
    low: 10,
    close: i < 30 ? 12 : 6,
    factor: i < 30 ? 1 : 2,
  }));
  const k = (mode, rows = bars) => window.QL.stockSeries(rows, "day", mode).at(-1);
  assert.equal(k("forward").ma5, 6);
  assert.equal(k("backward").ma5, 12);
  assert.equal(k("raw").ma5, 9.6);
  assert.equal(k("forward").macd, 0);
  assert.notEqual(k("raw").macd, 0);
  assert.equal(k("forward", bars.slice(0, 30)).close, 12);
});
