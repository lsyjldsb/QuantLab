"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { screen } = require("../server/screen");

const dates = Array.from({ length: 210 }, (_, i) =>
  new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)
);

function candle(i, close = 10) {
  return {
    date: dates[i],
    open: close,
    high: close + 0.2,
    low: close - 0.2,
    close,
    amount: close * 20_000_000,
    volume: 20_000_000,
    limitDown: 9,
    limitUp: 11,
    factor: 1,
    risk: false,
    suspended: false,
    special: false,
  };
}

function fixture(series) {
  const stocks = Object.keys(series).map((code) => ({
    code,
    market: code.startsWith("6") ? "SH" : "SZ",
    name: "股票" + code,
    board: "主板",
    sector: null,
    firstDay: series[code][0]?.date,
  }));
  const n = Math.max(...Object.values(series).map((items) => items.length));
  return {
    stocks,
    days: dates.slice(0, n),
    bars({ code }, day, count) {
      return series[code].filter((b) => b.date <= day).slice(count ? -count : 0);
    },
  };
}

function cross(amount) {
  const bars = Array.from({ length: 35 }, (_, i) => candle(i));
  bars.push({ ...candle(35, 10.5), amount });
  return bars;
}

test("MACD 只在从下方或相等变为上穿时命中，历史结果不使用未来收盘", () => {
  const trace = cross(null);
  const before = screen(fixture({ 600570: trace }), { type: "macd" });
  trace.push(candle(36, 11));
  const market = fixture({ 600570: trace });
  const signal = screen(market, { type: "macd" }, dates[35]);
  assert.deepEqual(signal, { ...before, warning: "历史名称及风险状态可能不完整" });
  const [row] = signal.rows;
  assert.equal(row.code, "600570");
  assert.ok(!("rank" in row) && !("score" in row));
  assert.equal(row.conditions[0].actual, "0.0000 ≤ 0.0000");
  assert.equal(row.conditions[1].actual, "0.0399 > 0.0080");
  assert.equal(row.bar.prevClose, 10);
  assert.equal(row.bar.amount, null);
  assert.equal(row.bar.pct, 5);
  assert.equal(screen(market, { type: "macd" }).rows.length, 0);

  // 只读取历史收盘价的快速路径与逐日读取全部字段得到完全相同的结果。
  market.closes = (stock, day) => market.bars(stock, day).map((b) => b.close);
  assert.deepEqual(screen(market, { type: "macd" }, dates[35]), signal);
});

test("成交额排序只给排名，等额并列，无成交额仅影响该规则", () => {
  const m = fixture({ "000001": cross(100), 600570: cross(200), "000003": cross(200), 600123: cross(null) });
  const plain = screen(m, { type: "macd" });
  assert.deepEqual(
    plain.rows.map((r) => r.code),
    ["600123", "600570", "000001", "000003"]
  );
  const { rows, coverage, warning } = screen(m, { type: "liquid" });
  assert.deepEqual(
    rows.map((r) => [r.code, r.rank]),
    [
      ["600570", 1],
      ["000003", 1],
      ["000001", 3],
    ]
  );
  assert.ok(rows.every((r) => !("score" in r)));
  assert.deepEqual(coverage, { total: 4, evaluated: 3, missing: 1, excluded: 0 });
  assert.match(warning, /成交额/);
});

test("均线多头和仅评分模板共享入选条件，评分门槛在生成名次前生效", () => {
  const bars = (n) => Array.from({ length: 20 }, (_, i) => candle(i, i === 19 ? 12 : i >= 20 - n ? 11 : 10));
  const m = fixture({ 600570: bars(5), "000001": bars(6), "000002": bars(6) });
  const scores = screen(m, { type: "strength" }).rows;
  assert.deepEqual(
    scores.map((r) => r.score),
    [25, 30, 30]
  );
  assert.ok(scores.every((r) => !("rank" in r)));
  const ranked = screen(m, { type: "trend" }).rows;
  assert.deepEqual(
    ranked.map((r) => [r.score, r.rank]),
    [
      [30, 1],
      [30, 1],
      [25, 3],
    ]
  );
  assert.equal(ranked[0].factors[0].points, 30);
  assert.equal(screen(m, { type: "trend", minScore: 30 }).rows.length, 2);
  assert.equal(screen(m, { type: "trend", minScore: 31 }).rows.length, 0);
});

function dip(ratio = 1.2, factor = 1) {
  const bars = Array.from({ length: 200 }, (_, i) => candle(i));
  const volume = ratio * 20_000_000;
  bars[199] = {
    ...candle(199),
    open: 10 / factor,
    low: 9.4 / factor,
    high: 10.3 / factor,
    close: 10.1 / factor,
    volume,
    amount: (volume * 10) / factor,
    limitUp: 11 / factor,
    limitDown: 9 / factor,
    factor,
  };
  return bars;
}

test("收盘恰好等于 20 日均价的交易日不计入得分", () => {
  const bars = Array.from({ length: 20 }, (_, i) => candle(i, i < 10 ? 1 : i < 19 ? 1.02 : 1.22));
  const [r] = screen(fixture({ 600570: bars }), { type: "trend" }).rows;
  assert.equal(r.score, 5);
});

test("放量探底按整个基础池算分位，非候选也参与，同分按代码，复权前后结果可比", () => {
  const m = fixture({ 600570: dip(), "000001": dip(1.2, 2), "000002": dip(1) });
  const { rows, coverage } = screen(m, { type: "bottom" });
  assert.equal(coverage.evaluated, 3);
  assert.deepEqual(
    rows.map((r) => [r.code, r.rank, r.score]),
    [
      ["000001", 1, 70],
      ["600570", 2, 70],
    ]
  );
  assert.deepEqual(rows[0].factors, rows[1].factors);
  assert.equal(rows[0].bar.close, 5.05);
  assert.equal(rows[1].bar.close, 10.1);
  assert.equal(rows[1].factors[2].weight, 20);
  assert.match(rows[1].factors[2].value, /83.33%/);
  assert.equal(screen(m, { type: "bottom", minScore: 71 }).rows.length, 0);
});

test("放量探底的主动排除、数据中断和零命中三种情况分开统计", () => {
  const risk = dip(),
    suspended = dip(),
    broken = dip(),
    units = dip();
  risk.at(-1).risk = true;
  suspended[57].suspended = true;
  broken.splice(88, 1);
  units[97].volume /= 100;
  const m = fixture({
    "000001": dip(1),
    "000002": risk,
    "000003": suspended,
    600004: broken,
    688111: dip(),
    300005: units,
  });
  const { rows, coverage, warning } = screen(m, { type: "bottom" });
  assert.equal(rows.length, 0);
  assert.deepEqual(coverage, { total: 6, evaluated: 1, missing: 2, excluded: 3 });
  assert.match(warning, /不足 200 根日线/);
  assert.match(warning, /成交量或成交额异常/);
});

test("空行情、数据全缺、未知策略和无效阈值均给出明确错误", () => {
  const m = fixture({ 600570: [candle(0)] });
  assert.throws(() => screen({ days: [], stocks: [] }, { type: "trend" }), /可用行情/);
  assert.throws(() => screen(m, { type: "macd" }), /不足 27 根/);
  assert.throws(() => screen(m, { type: "bottom" }), /不足 200/);
  assert.throws(() => screen(m, { type: "trend", minScore: -1 }), /最低得分/);
  assert.throws(() => screen(m, { type: "toString" }), /选股规则/);
});
