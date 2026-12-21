"use strict";

// Run after importing stock quotes. No trading client is needed at runtime.
// node tools/import-indices.js D:\path\to\vipdoc
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { parseArgs } = require("node:util");
const { INDEX_NAMES, indexFile } = require("../server/indices");

function validDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

function validateCalendar(days) {
  if (!Array.isArray(days) || !days.length) throw new Error("请先导入本地个股行情");
  for (const [i, day] of days.entries()) {
    if (!validDay(day) || (i > 0 && day <= days[i - 1]))
      throw new Error("本地交易日历无效，请先检查个股行情");
  }
}

function parseDayBars(file, data, days) {
  if (!Buffer.isBuffer(data) || !data.length || data.length % 32)
    throw new Error(`${file} 日线记录不完整，请重新选择文件`);
  const calendar = new Set(days);
  const rows = [];
  let previous = 0;
  for (let p = 0; p < data.length; p += 32) {
    const ymd = data.readUInt32LE(p);
    const text = String(ymd);
    const day = text.slice(0, 4) + "-" + text.slice(4, 6) + "-" + text.slice(6);
    if (!validDay(day)) throw new Error(`${file} 含有无效日期，请检查日线文件`);
    if (ymd <= previous) throw new Error(`${file} 日期重复或顺序异常`);
    previous = ymd;
    const [open, high, low, close] = [4, 8, 12, 16].map((n) => data.readInt32LE(p + n) / 100);
    if (!(low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close)))
      throw new Error(`${file} 在 ${day} 的指数点位无效`);
    // TDX index volume is already in lots. Bytes 28..31 hold breadth counts,
    // not high volume bits. The local stock universe is counted separately.
    const amount = data.readFloatLE(p + 20);
    const volume = data.readUInt32LE(p + 24);
    if (!Number.isFinite(amount) || amount < 0) throw new Error(`${file} 在 ${day} 的成交额无效`);
    if (calendar.has(day)) rows.push([day, open, high, low, close, null, volume || null, amount || null]);
  }
  return rows;
}

// Rebuild after merging so filling a gap also updates the next session.
function refreshPrevious(rows, days) {
  const byDate = new Map(rows.map((row) => [row[0], row]));
  let previous = null;
  for (const day of days) {
    const row = byDate.get(day);
    if (row) row[5] = previous;
    previous = row?.[4] ?? null;
  }
}

function writeSnapshot(snapshot, output, beforeCommit) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temp = output + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(snapshot).replaceAll("],[", "],\n[") + "\n", { flag: "wx" });
    beforeCommit?.();
    fs.renameSync(temp, output);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function importIndices(root, days, output) {
  validateCalendar(days);
  const vipdoc = path.basename(root).toLowerCase() === "vipdoc" ? root : path.join(root, "vipdoc");
  const snapshot = { format: 1 };
  for (const symbol of Object.keys(INDEX_NAMES)) {
    const code = symbol.toLowerCase();
    const file = path.join(vipdoc, code.slice(0, 2), "lday", code + ".day");
    if (!fs.existsSync(file)) continue;
    const rows = parseDayBars(path.basename(file), fs.readFileSync(file), days);
    refreshPrevious(rows, days);
    if (rows.length) snapshot[symbol] = rows;
  }
  if (Object.keys(snapshot).length === 1) throw new Error("未找到与本地交易日历匹配的指数日线");
  writeSnapshot(snapshot, output);
  return snapshot;
}

if (require.main === module) {
  const { positionals, values } = parseArgs({
    options: { output: { type: "string" }, calendar: { type: "string" } },
    allowPositionals: true,
  });
  if (positionals.length !== 1)
    throw new Error(
      "用法 node tools/import-indices.js 通达信目录 [--calendar index.json] [--output indices.json]"
    );
  const dir = process.env.QUANTLAB_QUOTES_DIR || path.join(__dirname, "..", "local", "quotes");
  const { days } = JSON.parse(fs.readFileSync(values.calendar || path.join(dir, "index.json")));
  const snapshot = importIndices(path.resolve(positionals[0]), days, values.output || indexFile());
  for (const [code, name] of Object.entries(INDEX_NAMES)) {
    console.log(code, name, `${snapshot[code]?.length || 0}/${days.length} 个交易日`);
  }
}

module.exports = { importIndices, validateCalendar, parseDayBars, refreshPrevious, writeSnapshot };
