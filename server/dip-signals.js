"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { eligible, barError, validLimits, inspectWindow, score, UNIT_ERROR } = require("./screens/bottom");

function readCSI300() {
  const file = process.env.QUANTLAB_CSI300_FILE || path.join(__dirname, "..", "local", "sh000300.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    if (data?.format === 1 && data.code === "SH000300" && data.closes) return data.closes;
  } catch {
    // Never silently substitute a different index when this local file is absent.
  }
  throw Error("请先补齐沪深 300 收盘数据（local/sh000300.json）");
}

// Read each stock just once per block, not 200 overlapping bars for every day.
// A missing calendar row interrupts the 200-session sequence for this stock.
function pools(market, first, last) {
  const days = market.days;
  const slots = days.slice(first, last + 1).map(() => ({ pool: [], above: 0 }));
  const index = new Map(days.map((day, i) => [day, i]));
  for (const stock of market.stocks) {
    if (stock.firstDay > days[last - 199] || stock.lastDay < days[first]) continue;
    const bars = market.bars(stock, days[last], last - first + 200);
    let streak = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const t = index.get(b.date);
      if (t < first - 199 || t > last || t == null) continue;
      const invalid = !b.suspended && barError(b);
      if (invalid === UNIT_ERROR)
        slots[Math.max(t - first, 0)].error = b.date + " " + stock.code + " " + invalid;
      if (invalid || b.suspended || b.special) {
        streak = 0;
        continue;
      }
      streak = bars[i - 1]?.date === days[t - 1] ? streak + 1 : 1;
      if (streak < 200 || t < first) continue;
      const name = Object.hasOwn(b, "name") ? b.name : stock.name;
      if (!eligible(stock.code, name, b)) continue;
      const row = inspectWindow(bars, i);
      if (row.excluded) continue;
      const slot = slots[t - first];
      if (!validLimits(b)) slot.error = b.date + " " + stock.code + " 缺少有效涨跌停价";
      if (row.pick) Object.assign(row.pick, { code: stock.code, name });
      slot.pool.push(row);
      if (row.above) slot.above++;
    }
  }
  return slots;
}

function summarize({ pool, above }, date, prev, closes, days, t) {
  const breadth = above / pool.length;
  if (prev == null) return { breadth };
  const indexClose = closes[date];
  let sum = 0;
  for (let i = t - 9; i <= t; i++) sum += Math.round(closes[days[i]] * 100);
  const indexMA10 = sum / 1000;
  const paused = indexClose < indexMA10 && breadth < 0.3 && breadth < prev;
  const picks = pool.filter((r) => r.pick);
  if (picks.length) score(pool);
  const rows = picks
    .map(({ pick: { score, factors, ...quote } }) => ({
      ...quote,
      score: Number((score / 100).toFixed(10)),
    }))
    .sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
  return {
    date,
    pool: pool.length,
    count: rows.length,
    rows,
    top: rows[0] || null,
    breadth,
    previousBreadth: prev,
    indexClose,
    indexMA10,
    paused,
  };
}

function dipSignals(market, startDay, endDay, closes = readCSI300()) {
  const days = market.days,
    first = days.indexOf(startDay),
    last = days.indexOf(endDay);
  if (first < 0 || last < first) throw Error("放量探底的信号日期不在交易日历内");
  if (first < 200) throw Error(startDay + " 放量探底需至少 201 个交易日计算当日和昨日基础池");
  // Continuations can start on a different date. Bind each checkpoint only to
  // the CSI 300 closes known up to that session, independently of the range.
  const digests = new Map();
  const hash = createHash("sha256");
  let missing;
  for (let i = 0; i <= last; i++) {
    const day = days[i],
      v = closes[day];
    if (i >= first - 200 && (!Number.isFinite(v) || v <= 0)) missing ??= i;
    hash.update(day + "=" + v + "\n");
    digests.set(day, hash.copy().digest("base64url"));
  }
  // Bound work and memory even when a long backtest is cancelled mid-way.
  const signals = new Map();
  function signal(day) {
    if (signals.has(day)) return signals.get(day);
    const t = days.indexOf(day);
    if (t < first || t > last) throw Error("放量探底信号日期超出区间");
    if (missing <= t) throw Error(days[missing] + " 缺少沪深 300 收盘数据");
    const prior = signals.get(days[t - 1]);
    const from = prior ? t : t - 1;
    const batch = pools(market, from, Math.min(last, t + 63, (missing ?? Infinity) - 1));
    let prev = prior?.breadth;
    for (const [i, slot] of batch.entries()) {
      const date = days[from + i];
      if (slot.error || !slot.pool.length) {
        // Errors in later prefetched sessions must not invalidate this day.
        if (from + i > t) break;
        throw Error(slot.error || date + " 基础池为空，请核对行情覆盖及成交额单位");
      }
      const result = summarize(slot, date, prev, closes, days, from + i);
      if (prev != null) signals.set(date, result);
      prev = result.breadth;
    }
    return signals.get(day);
  }
  signal.digest = (day) => digests.get(day);
  return signal;
}

module.exports = { dipSignals };
