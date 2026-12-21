"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const api = require("../server/api");
const { readMarket } = require("../server/quotes");
const { readIndices } = require("../server/indices");
global.window = {};
require("../src/shared/base");
require("../src/shared/charts");
require("../src/pages/market-view");
const { marketPlot: plot, marketView: view } = window.QL;
const query = (name, params = {}) => api("/api/market" + name, new URLSearchParams(params));

test("02 文档的两个交易日与创业板统计可按原快照复算", async (t) => {
  if (readMarket().version !== "36c1e5603c4a2097bffa") return t.skip("已切换本地行情快照");
  const params = { date: "2026-12-15", count: 1 };
  const {
    rows: [prior, current],
  } = await query("/breadth", params);
  const gem = (await query("/breadth", { ...params, scope: "gem" })).rows.at(-1);
  function values(m) {
    return [
      m.up,
      m.flat,
      m.down,
      m.total,
      view.share(m).toFixed(2),
      m.limitUp,
      m.limitDown,
      (m.amount / 1e8).toFixed(2),
    ];
  }
  assert.deepEqual(values(prior), [3116, 144, 1341, 4601, "67.72", 51, 10, "12702.42"]);
  assert.deepEqual(values(current), [1671, 140, 2789, 4600, "36.33", 41, 32, "11532.34"]);
  assert.deepEqual(values(gem), [587, 28, 796, 1411, "41.60", 3, 1, "3136.59"]);
  assert.equal(current.amountCount, 4601);
});

test("市场情绪边界按原始占比判断，零家上涨和不可比有区别", () => {
  assert.equal(view.share({ total: 0, up: null }), null);
  assert.equal(view.share({ total: 100, up: 0 }), 0);
  assert.equal(view.mood(null), "");
  assert.equal(view.mood(34.99999), "偏弱");
  assert.equal(view.mood(35), "中性");
  assert.equal(view.mood(65), "中性");
  assert.equal(view.mood(65.00001), "偏强");
});

test("指数缺口不能移用前收或后一个交易日的读数，均线在有连续数据后恢复", () => {
  const dates = Array.from({ length: 26 }, (_, i) => "2026-01-" + String(i + 1).padStart(2, "0"));
  const bars = dates.map((date, i) => ({ date, close: 10 + i, prevClose: i === 0 ? null : 9 + i }));
  const [s, absent] = plot.prepare(dates, [{ code: "SH000001", bars: bars.filter((_, i) => i !== 5) }]);
  assert.equal(s.rows.get(dates[0]).change, null);
  assert.equal(s.rows.get(dates[4]).ma[5], 12);
  assert.equal(s.rows.has(dates[5]), false);
  assert.equal(s.rows.get(dates[6]).close, 16);
  assert.equal(s.rows.get(dates[9]).ma[5], undefined);
  assert.equal(s.rows.get(dates[10]).ma[5], 18);
  assert.equal(s.rows.get(dates[24]).ma[20], undefined);
  assert.equal(s.rows.get(dates[25]).ma[20], 25.5);
  assert.equal(absent.rows.size, 0);
  assert.equal(plot.spark(s, dates).points[5], null);
});

test("可见区间向前补齐均线和上一日统计，截止日之后不返回行情", async (t) => {
  const m = readMarket();
  if (m.days.length < 90) return t.skip("本地交易日不足");
  const end = m.days.length - 10,
    day = m.days[end];
  const params = { date: day, count: 40, version: m.version };
  const data = await query("/indices", params);
  for (const s of data.indices) {
    const raw = readIndices().indices.find((r) => r.code === s.code);
    assert.deepEqual(
      s.bars,
      raw.bars.filter((b) => b.date >= m.days[end - 58] && b.date <= day)
    );
  }
  const { rows } = await query("/breadth", params);
  assert.deepEqual(
    rows.map((b) => b.date),
    m.days.slice(end - 40, end + 1)
  );
  const row = rows.at(-1);
  assert.equal(row.up + row.down + row.flat, row.total);
  const g = row.boards[0];
  if (!g) return;
  const members = await query("/members", { ...params, kind: "board", name: g.name });
  assert.equal(members.rows.length, g.total);
  assert.equal(members.rows.filter((r) => r.change > 0).length, g.up);
  assert.ok(Math.abs(members.rows.reduce((n, r) => n + r.change, 0) / g.total - g.mean) < 1e-8);
});

test("数据版本变化、无效交易日和无效统计范围必须显式失败", async (t) => {
  await assert.rejects(query("/indices", { indexVersion: "other" }), { status: 409 });
  await assert.rejects(query("/members", { version: "other" }), { status: 409 });
  await assert.rejects(query("/breadth", { date: "2026-02-30" }), { status: 400 });
  if (!readMarket().days.length) return t.skip("本地空行情");
  await assert.rejects(query("/breadth", { scope: "invalid" }), { status: 400 });
  await assert.rejects(query("/indices", { count: 401 }), { status: 400 });
});

test("独立数据缺失时仅降级对应区域，缺全部数据时没有模拟记录", async (t) => {
  const prevQuotes = process.env.QUANTLAB_QUOTES_DIR;
  const prevIndices = process.env.QUANTLAB_INDICES_FILE;
  const restore = (name, v) => {
    if (v == null) delete process.env[name];
    else process.env[name] = v;
  };
  t.after(() => {
    restore("QUANTLAB_QUOTES_DIR", prevQuotes);
    restore("QUANTLAB_INDICES_FILE", prevIndices);
  });
  const missing = path.join(os.tmpdir(), "ql-absent-" + process.pid);
  process.env.QUANTLAB_INDICES_FILE = missing;
  if (readMarket().days.length) {
    assert.deepEqual((await query("/indices")).indices, []);
    assert.ok((await query("/breadth", { count: 1 })).rows.length > 0);
  }
  process.env.QUANTLAB_QUOTES_DIR = missing;
  assert.deepEqual((await query("")).marketDays, []);
  restore("QUANTLAB_INDICES_FILE", prevIndices);
  if (readIndices().indices.length) {
    const data = await query("");
    assert.equal(data.days.length, 0);
    assert.ok(data.marketDays.length > 0);
    assert.deepEqual((await query("/breadth")).rows, []);
    assert.ok((await query("/indices")).indices.length > 0);
  }
});
