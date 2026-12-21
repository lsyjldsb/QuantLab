"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const RECORD = 72; // Format 1, see tools/import-quotes.py.
const empty = { days: [], stocks: [], version: "empty", bars: () => [], closes: () => [] };
let cached;

const signature = (s) => [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");

// Optional local/quotes/sectors.json uses inclusive calendar dates per code.
// A failed import or an unreadable file must not disable price history.
function sectorSignature(file) {
  try {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (stat?.isFile()) return signature(stat);
  } catch {
    return null;
  }
}

function validDate(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function readSectors(file, hash) {
  const histories = new Map();
  let source;
  try {
    const data = fs.readFileSync(file);
    hash.update("\0").update(data);
    source = JSON.parse(data);
  } catch {
    return histories;
  }
  if (
    source?.format !== 1 ||
    !source.stocks ||
    typeof source.stocks !== "object" ||
    Array.isArray(source.stocks)
  )
    return histories;
  for (const [code, periods] of Object.entries(source.stocks)) {
    if (
      !Array.isArray(periods) ||
      !periods.every(
        (entry) =>
          Array.isArray(entry) &&
          entry.length === 3 &&
          validDate(entry[0]) &&
          validDate(entry[1]) &&
          entry[0] <= entry[1] &&
          typeof entry[2] === "string" &&
          entry[2].trim()
      )
    )
      continue;
    histories.set(code, periods);
  }
  return histories;
}

function sectorOn(periods, day) {
  if (!periods) return null;
  let result = null;
  for (const [start, end, name] of periods) {
    if (day < start || day > end) continue;
    if (result !== null) return null; // Overlapping periods are ambiguous.
    result = name.trim();
  }
  return result;
}

function readMarket() {
  const dir = process.env.QUANTLAB_QUOTES_DIR || path.join(__dirname, "..", "local", "quotes");
  const file = path.join(dir, "index.json");
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) {
    cached = undefined;
    return empty;
  }
  const sectorFile = path.join(dir, "sectors.json");
  const sectorKey = sectorSignature(sectorFile);
  const key = [file, signature(stat), sectorKey].join(":");
  if (cached?.key !== key) {
    const data = fs.readFileSync(file);
    const hash = crypto.createHash("sha256").update(data);
    const sectors = sectorKey ? readSectors(sectorFile, hash) : new Map();
    const version = hash.digest("hex").slice(0, 20);
    const market = openSnapshot(dir, JSON.parse(data), version, sectors);
    cached = { key, market };
  }
  return cached.market;
}

const price = (cents) => (cents < 0 ? null : cents / 100);
const number = (n) => (Number.isFinite(n) ? n : null);

function openSnapshot(dir, manifest, version, sectors) {
  const { days, names, stocks: index } = manifest;
  if (manifest.format !== 1 || !days?.length || !index?.length) throw new Error("本地行情索引格式无效");
  const files = manifest.files.map(([hash, length]) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("行情文件标识无效");
    const file = path.join(dir, hash + ".bin");
    if (fs.statSync(file, { throwIfNoEntry: false })?.size !== length)
      throw new Error("本地行情文件缺失或不完整");
    return { file, length };
  });
  const byCode = new Map();
  const dayIndex = new Map(days.map((day, i) => [day, i]));
  const stocks = index.map((item) => {
    const [code, name, first, last, part, offset, count] = item;
    const market = code.startsWith("6") ? "SH" : "SZ";
    const board = code.startsWith("30")
      ? "创业板"
      : code.startsWith("688")
        ? "科创板"
        : market === "SH"
          ? "沪市主板"
          : "深市主板";
    if (
      !days[first] ||
      !days[last] ||
      count < 1 ||
      offset < 0 ||
      !files[part] ||
      offset + count * RECORD > files[part].length ||
      byCode.has(code)
    )
      throw new Error("本地行情证券索引无效");
    byCode.set(code, item);
    return {
      market,
      code,
      name: names[name] || null,
      board,
      sector: null,
      latestSector: last === days.length - 1 ? sectorOn(sectors.get(code), days[last]) : null,
      firstDay: days[first],
      lastDay: days[last],
    };
  });

  // A whole screening pass shares just one scratch buffer. Reuse file handles
  // within that synchronous pass, then release them even when a rule throws.
  const handles = new Map();
  let buf = Buffer.alloc(0);
  function release() {
    handles.forEach((fd) => fs.closeSync(fd));
    handles.clear();
  }
  function load(part, offset, length) {
    if (!handles.has(part)) {
      const fd = fs.openSync(files[part].file, "r");
      if (!handles.size) setImmediate(release);
      handles.set(part, fd);
    }
    const fd = handles.get(part);
    if (buf.length < length) buf = Buffer.allocUnsafe(Math.max(length, RECORD * days.length));
    let read = 0;
    while (read < length) {
      const n = fs.readSync(fd, buf, read, length - read, offset + read);
      if (!n) throw new Error("本地日线数据不完整");
      read += n;
    }
  }

  function range(stock, untilDay = days.at(-1), maxBars = Infinity) {
    const item = byCode.get(stock.code);
    if (!item || untilDay < days[item[2]] || maxBars <= 0) return [0, 0];
    if (maxBars !== Infinity && !Number.isSafeInteger(maxBars)) throw new Error("无效的日线条数");
    const [, , first, last, part, offset, count] = item;
    // At most one bar per market day. Even in a sparse history we can bound
    // the candidate records without reading the full file for a short window.
    const cutoff = untilDay >= days[last] ? last : dayIndex.get(untilDay);
    const cap = cutoff == null ? count : Math.min(count, cutoff - first + 1);
    const skip = cutoff == null ? 0 : Math.max(0, count - (last - cutoff) - maxBars);
    let end = (cap - skip) * RECORD;
    load(part, offset + skip * RECORD, end);
    while (end > 0 && days[buf.readUInt16LE(end - RECORD)] > untilDay) end -= RECORD;
    return [Math.max(0, end - maxBars * RECORD), end];
  }

  // Full-history indicators need the close series but no other columns.
  function closes(stock, untilDay) {
    const [, end] = range(stock, untilDay);
    const result = [];
    for (let p = 0; p < end; p += RECORD) {
      if (!buf[p + 30]) result.push(price(buf.readInt32LE(p + 16)));
    }
    return result;
  }

  function bars(stock, untilDay, maxBars) {
    const [start, end] = range(stock, untilDay, maxBars);
    const periods = sectors.get(stock.code);
    const result = new Array((end - start) / RECORD);
    for (let p = start, i = 0; p < end; p += RECORD, i++) {
      const date = days[buf.readUInt16LE(p)];
      result[i] = {
        date,
        sector: sectorOn(periods, date),
        name: names[buf.readUInt16LE(p + 2)] || null,
        open: price(buf.readInt32LE(p + 4)),
        high: price(buf.readInt32LE(p + 8)),
        low: price(buf.readInt32LE(p + 12)),
        close: price(buf.readInt32LE(p + 16)),
        limitUp: price(buf.readInt32LE(p + 20)),
        limitDown: price(buf.readInt32LE(p + 24)),
        risk: !!buf[p + 28],
        special: !!buf[p + 29],
        suspended: !!buf[p + 30],
        amount: number(buf.readDoubleLE(p + 32)),
        volume: number(buf.readDoubleLE(p + 40)),
        factor: number(buf.readDoubleLE(p + 48)),
        dividend: number(buf.readDoubleLE(p + 56)),
        bonus: number(buf.readDoubleLE(p + 64)),
      };
    }
    return result;
  }
  // Packing and name dictionary offsets can change when new days are
  // imported. Compare the effective inputs by date, including warm-up bars.
  function dailyDigests() {
    const hashes = days.map((d) => crypto.createHash("sha256").update(d));
    const labels = new Map();
    for (const s of stocks) {
      const [, end] = range(s);
      const periods = sectors.get(s.code);
      labels.clear();
      for (let p = 0; p < end; p += RECORD) {
        const day = buf.readUInt16LE(p);
        const label = buf.readUInt16LE(p + 2);
        if (!labels.has(label)) labels.set(label, Buffer.from(JSON.stringify([s.code, names[label]])));
        const hash = hashes[day];
        hash.update(labels.get(label));
        const sector = sectorOn(periods, days[day]);
        if (sector) hash.update(JSON.stringify(sector));
        hash.update(buf.subarray(p + 4, p + RECORD));
      }
    }
    return hashes.map((h) => h.digest("base64url"));
  }
  return { version, stocks, days, bars, closes, dailyDigests };
}

module.exports = { readMarket };
