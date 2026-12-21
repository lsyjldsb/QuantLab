"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { inflateRawSync } = require("node:zlib");
const { deserialize } = require("node:v8");

const root = () => process.env.QUANTLAB_PAPER_DIR || path.join(__dirname, "..", "local", "paper");
const manifest = () => path.join(root(), "account.json");
const validDay = (day) => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day);
function folder(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("无效的模拟账户");
  return path.join(root(), id);
}

function write(file, data) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, data, { flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

// Keep the active pointer and account generations in one atomic manifest.
// A format 1 account is already a valid member. Migration happens only on
// the next successful write and never moves the user's daily files.
function catalog() {
  let data;
  try {
    data = fs.readFileSync(manifest(), "utf8");
    const saved = JSON.parse(data);
    const index = saved.format === 1 ? { format: 2, selected: saved.id, accounts: [saved] } : saved;
    if (index.format !== 2 || !Array.isArray(index.accounts)) throw Error();
    const ids = new Set();
    for (const record of index.accounts) {
      if (
        record.format !== 1 ||
        typeof record.id !== "string" ||
        ids.has(record.id) ||
        !Array.isArray(record.dates) ||
        !record.dates.every(
          (d, i) => validDay(d) && (i ? d > record.dates[i - 1] : d === record.config.day)
        ) ||
        !validDay(record.config.day) ||
        (record.target != null && !validDay(record.target)) ||
        !fs.lstatSync(folder(record.id)).isDirectory()
      )
        throw Error();
      ids.add(record.id);
    }
    if (ids.size ? !ids.has(index.selected) : index.selected !== null) throw Error();
    return index;
  } catch (error) {
    if (data === undefined && error.code === "ENOENT") return { format: 2, selected: null, accounts: [] };
    throw Object.assign(Error("模拟账户记录无法读取，请检查本地模拟交易目录"), { status: 500 });
  }
}

function active(id) {
  const index = catalog();
  return index.accounts.find((r) => r.id === (id ?? index.selected)) ?? null;
}

function begin(config, { unified = false } = {}) {
  const id = randomUUID();
  try {
    fs.mkdirSync(folder(id), { recursive: true });
  } catch {
    throw Object.assign(Error("模拟账户目录创建失败，请检查本地磁盘空间和写入权限"), { status: 500 });
  }
  const record = { format: 1, id, config, dates: [], version: null, target: null };
  if (unified) {
    const now = new Date().toISOString();
    Object.assign(record, { unified: true, originalEnd: config.end, createdAt: now, updatedAt: now });
  }
  return record;
}

// Old accounts have no timestamps. Use only the last settled file for
// sorting, without migrating the account or walking its day directory.
function modifiedAt(record) {
  if (record.updatedAt) return record.updatedAt;
  const day = record.dates.at(-1);
  const dir = folder(record.id);
  const file = day && fs.statSync(path.join(dir, day + ".day"), { throwIfNoEntry: false });
  return (file || fs.statSync(dir)).mtime.toISOString();
}

// A new generation becomes visible only at this rename. Never overwrite the
// preceding close or publish a half-written pair of day and resume files.
function commit(index) {
  write(manifest(), JSON.stringify(index));
}
function select(id) {
  const index = catalog();
  if (!index.accounts.some((r) => r.id === id)) throw Error("该账户已不存在");
  if (index.selected !== id) commit({ ...index, selected: id });
}
function remove(id) {
  const index = catalog();
  const pos = index.accounts.findIndex((r) => r.id === id);
  if (pos < 0) throw Error("该账户已不存在");
  const [removed] = index.accounts.splice(pos, 1);
  if (index.selected === id) index.selected = index.accounts.at(-1)?.id ?? null;
  commit(index);
  discard(removed);
}
function publish(record, { replaceId, create = false, selectNew = true } = {}) {
  const index = catalog();
  const existing = index.accounts.findIndex((r) => r.id === record.id);
  if (create) {
    if (existing >= 0) throw Error("此账户已创建");
    index.accounts.push(record);
    if (selectNew || !index.selected) index.selected = record.id;
  } else {
    // Without a source id, publishing a brand-new generation replaces
    // the current account (the original single-account store contract).
    const source = replaceId ?? (existing >= 0 ? record.id : index.selected);
    const pos = index.accounts.findIndex((r) => r.id === source);
    if (source != null && pos < 0) throw Error("原账户已变化");
    if (existing >= 0 && pos !== existing) throw Error("账户编号冲突");
    if (pos < 0) index.accounts.push(record);
    else index.accounts[pos] = record;
    if (index.selected === source) index.selected = record.id;
  }
  commit(index);
}
function saveDay(
  record,
  { day, detail, checkpoint, version, proof },
  target,
  publishNow,
  receipt,
  publication
) {
  const dir = folder(record.id);
  const previous = record.dates.at(-1);
  if (!validDay(day) || (previous && day <= previous) || !/^[a-f0-9]{20}$/.test(version))
    throw Error("模拟交易日或行情版本异常");
  if (proof) write(path.join(dir, version + ".proof"), JSON.stringify(proof));
  write(path.join(dir, day + ".day"), detail);
  write(path.join(dir, day + ".state"), checkpoint);
  const next = {
    ...record,
    dates: [...record.dates, day],
    version,
    target: day === target ? null : target,
    receipt,
  };
  if (next.unified) next.updatedAt = new Date().toISOString();
  if (publishNow) publish(next, publication);
  if (previous) {
    try {
      fs.unlinkSync(path.join(dir, previous + ".state"));
    } catch {
      /* unreferenced */
    }
  }
  return next;
}
function readDay(record, date, index = record?.dates.indexOf(date)) {
  if (!validDay(date) || record?.dates[index] !== date)
    throw Object.assign(Error("该日期尚未结算"), { status: 404 });
  try {
    const data = fs.readFileSync(path.join(folder(record.id), date + ".day"));
    const row = JSON.parse(inflateRawSync(data));
    if (row.detail.day !== date) throw Error();
    return row;
  } catch {
    throw Object.assign(Error("该交易日记录不完整，请检查本地模拟交易目录"), { status: 500 });
  }
}
// The daily statement shown to users and the next-day working state must
// refer to the same assets, stock quantities and reservations. A swap buy
// waiting for its paired sale is a plan only, never a cash reservation.
function verify(detail, summary, checkpoint) {
  const { book } = checkpoint.trading;
  const cents = (n) => Math.round(n * 100);
  const held = new Map();
  let reserved = 0,
    value = 0;
  for (const p of detail.plans) {
    if (p.conditional) {
      if (!book.waiting.has(p.id)) throw Error("待换入委托与日结不一致");
      continue;
    }
    if (!book.pending.has(p.id) || book.ledgers.get(p.symbol)?.orders[p.id]?.remaining !== p.remaining)
      throw Error(p.symbol + " 的待执行数量与日结不一致");
    if (p.buy) reserved += cents(p.remaining);
    else held.set(p.symbol, (held.get(p.symbol) || 0) + p.remaining);
  }
  for (const p of detail.positions) {
    const position = book.positions.get(p.symbol);
    if (
      position?.shares !== p.shares ||
      position.cost !== p.cost ||
      position.reservedShares !== p.reservedShares ||
      p.reservedShares > p.shares ||
      Math.abs(p.reservedShares - (held.get(p.symbol) || 0)) > 1e-8
    )
      throw Error(p.symbol + " 的持仓或待卖股数与日结不一致");
    value += cents(p.marketValue);
    held.delete(p.symbol);
  }
  if (
    held.size ||
    book.positions.size !== detail.positions.length ||
    book.pending.size + book.waiting.size !== detail.plans.length ||
    book.cash !== detail.cash ||
    book.reserved !== detail.reserved ||
    reserved !== cents(detail.reserved) ||
    cents(detail.cash) - reserved !== cents(detail.available) ||
    value !== cents(book.marketValue) ||
    value + cents(detail.cash) !== cents(detail.assets) ||
    summary.assets !== detail.assets ||
    checkpoint.account.prior !== detail.assets
  )
    throw Error("资产、委托与当日结算未能对账");
}
function resume(record, market) {
  const last = record.dates.at(-1);
  if (!last) return null;
  const dir = folder(record.id);
  let checkpoint;
  try {
    checkpoint = deserialize(inflateRawSync(fs.readFileSync(path.join(dir, last + ".state"))));
    if (checkpoint.day !== last) throw Error();
  } catch {
    throw Error("上次日结的账户状态不完整，已保留原记录，请先检查模拟账户文件");
  }
  const { detail, summary } = readDay(record, last);
  if (summary.totalDays !== record.dates.length) throw Error("账户日期与已结算天数不一致，请先检查日结记录");
  verify(detail, summary, checkpoint);
  if (record.version === market.version) return { checkpoint };
  if (!/^[a-f0-9]{20}$/.test(record.version)) throw Error("无法确认历史行情版本");
  const old = JSON.parse(fs.readFileSync(path.join(dir, record.version + ".proof"), "utf8"));
  const proof = market.dailyDigests();
  const end = market.days.indexOf(last);
  if (end < 0) throw Error("行情缺少上次日结日期，已暂停推进");
  for (let i = 0; i <= end; i++) {
    if (old[i] !== proof[i])
      throw Error(market.days[i] + " 起历史行情或交易日历已变化。请恢复原行情，或确认新设置后复位重算。");
  }
  return { checkpoint, proof };
}

// Only files belonging to a superseded generation may be reclaimed.
function discard(record) {
  if (!record) return;
  try {
    const dir = folder(record.id);
    if (active(record.id) || !fs.lstatSync(dir).isDirectory()) return;
    for (const file of fs.readdirSync(dir))
      if (/^(\d{4}-\d{2}-\d{2}\.(day|state)|[a-f0-9]{20}\.proof)$/.test(file))
        fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  } catch {
    /* a successful reset is independent of old file cleanup */
  }
}

module.exports = {
  active,
  catalog,
  select,
  remove,
  begin,
  modifiedAt,
  publish,
  saveDay,
  readDay,
  verify,
  resume,
  discard,
};
