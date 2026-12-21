"use strict";

const fs = require("node:fs");
const { readIndices, INDEX_NAMES, indexFile } = require("./indices");
const { validateCalendar, parseDayBars, refreshPrevious, writeSnapshot } = require("../tools/import-indices");

const symbols = Object.keys(INDEX_NAMES);
const byName = new Map(symbols.map((code) => [code.toLowerCase() + ".day", code]));

function parseFiles(files, days) {
  validateCalendar(days);
  if (!Array.isArray(files) || !files.length || files.length > symbols.length)
    throw new Error("一次请选择 1 至 4 个指数日线文件");
  const changes = new Map();
  for (const file of files) {
    const code = typeof file?.name === "string" && byName.get(file.name.toLowerCase());
    if (!code) throw new Error("仅支持这四个指数日线文件 " + [...byName.keys()].join("、"));
    if (changes.has(code)) throw new Error(`${INDEX_NAMES[code]} 的文件重复，请只选择一份`);
    const rows = parseDayBars(file.name, file.data, days);
    if (!rows.length) throw new Error(`${file.name} 没有与本地个股交易日历匹配的记录`);
    changes.set(code, rows);
  }
  return changes;
}

function encodeBar({ date, open, high, low, close, prevClose, volume, amount }) {
  return [date, open, high, low, close, prevClose, volume, amount];
}

function mergeIndices(files, days, expectedVersion) {
  function checkVersion() {
    const current = readIndices();
    if (current.version !== expectedVersion)
      throw Object.assign(new Error("指数行情已更新，请刷新页面后重新导入"), { status: 409 });
    return current;
  }

  if (typeof expectedVersion !== "string" || !expectedVersion)
    throw Object.assign(new Error("缺少指数行情版本，请刷新页面后重新导入"), { status: 400 });
  const current = checkVersion();
  let changes;
  try {
    changes = parseFiles(files, days);
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }

  const snapshot = { format: 1 };
  for (const code of symbols) {
    const existing = current.indices.find((item) => item.code === code);
    const rows = existing?.bars.map(encodeBar) || [];
    const updates = changes.get(code);
    if (!updates) {
      if (rows.length) snapshot[code] = rows;
      continue;
    }
    const byDate = new Map(rows.map((row) => [row[0], row]));
    for (const row of updates) byDate.set(row[0], row);
    const merged = [...byDate.values()].sort((a, b) => a[0].localeCompare(b[0]));
    refreshPrevious(merged, days);
    snapshot[code] = merged;
  }
  // Never discard a damaged snapshot when recovering from only some files.
  if (current.error) {
    checkVersion();
    fs.copyFileSync(indexFile(), indexFile() + "." + Date.now() + ".bak", fs.constants.COPYFILE_EXCL);
  }
  writeSnapshot(snapshot, indexFile(), checkVersion);
  return {
    imported: [...changes].map(([code, rows]) => ({ code, name: INDEX_NAMES[code], count: rows.length })),
  };
}

module.exports = { mergeIndices };
