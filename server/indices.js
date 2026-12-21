"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const INDEX_NAMES = {
  SH000001: "上证指数",
  SZ399001: "深证成指",
  SZ399006: "创业板指",
  SH000688: "科创50",
};
const empty = { version: "empty", indices: [] };
const failed = { version: "error", error: true, indices: [] };
let cached;

function indexFile() {
  return process.env.QUANTLAB_INDICES_FILE || path.join(__dirname, "..", "local", "indices.json");
}

// Format 1 stores index prices in points, volume in lots and amount in yuan.
function decode(raw) {
  const data = JSON.parse(raw);
  if (data?.format !== 1) return failed;
  const indices = [];
  for (const [code, name] of Object.entries(INDEX_NAMES)) {
    const rows = data[code];
    if (!Array.isArray(rows)) continue;
    const bars = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const [date, open, high, low, close, prevClose, volume, amount] = row;
      if (
        typeof date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        (bars.length && date <= bars.at(-1).date) ||
        ![open, high, low, close].every(Number.isFinite) ||
        !(low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close))
      )
        continue;
      bars.push({
        date,
        open,
        high,
        low,
        close,
        prevClose: Number.isFinite(prevClose) && prevClose > 0 ? prevClose : null,
        volume: Number.isFinite(volume) && volume > 0 ? volume : null,
        amount: Number.isFinite(amount) && amount > 0 ? amount : null,
      });
    }
    if (bars.length) indices.push({ code, name, volumeUnit: "手", bars });
  }
  if (!indices.length) return failed;
  const version = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 20);
  return { version, indices };
}

function readIndices() {
  // An absent or damaged optional snapshot must not block stock statistics.
  try {
    const file = indexFile();
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) {
      cached = undefined;
      return empty;
    }
    const key = [file, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    if (cached?.key !== key) cached = { key, snapshot: decode(fs.readFileSync(file)) };
    return cached.snapshot;
  } catch {
    cached = undefined;
    return failed;
  }
}

module.exports = { readIndices, INDEX_NAMES, indexFile };
