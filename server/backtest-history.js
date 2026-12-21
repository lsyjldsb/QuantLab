"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { gzipSync, gunzipSync, inflateRawSync } = require("node:zlib");
const { indexOrders } = require("./backtest-orders");

const validId = (id) => typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
const root = () => process.env.QUANTLAB_BACKTESTS_DIR || path.join(__dirname, "..", "local", "backtests");
const files = ["summary.json", "snapshot.gz", "days.bin"];

function fail(message, status = 400) {
  throw Object.assign(Error(message), { status });
}
function active(id) {
  return validId(id) && !!fs.lstatSync(path.join(root(), id), { throwIfNoEntry: false })?.isDirectory();
}
function directory(id) {
  if (!active(id)) fail("没有找到这条历史记录", 404);
  return path.join(root(), id);
}

function summary(result) {
  const { id, completedAt, note, config, timeline, summary, version, indexVersion, interruption } = result;
  const { day, end, initial, selector, item, risks, lotSize, fees } = config;
  return {
    id,
    completedAt,
    note,
    day,
    end,
    checkedEnd: timeline.at(-1).day,
    initial,
    lotSize,
    fees: fees || false,
    selector: selector.name || selector.type,
    item: item.name || item.type,
    risks: risks.map((r) => r.name || r.type),
    summary,
    version,
    indexVersion,
    interruption,
  };
}

function clearFiles(dir) {
  // Never recursively delete user-supplied paths or files not created by the history store.
  for (const file of files) fs.rmSync(path.join(dir, file), { force: true });
  fs.rmdirSync(dir);
}

// A running job is invisible to the history browser. Each daily record already
// arrives compressed from the worker. Append it once, keeping just byte ranges
// in RAM. Publish the whole immutable snapshot with a single directory rename.
function begin(id) {
  if (!validId(id)) throw Error("回测编号无效");
  fs.mkdirSync(root(), { recursive: true });
  const temp = fs.mkdtempSync(path.join(root(), ".run-"));
  let fd,
    size = 0;
  const days = new Map(),
    changes = [];
  function close() {
    if (fd != null) {
      const n = fd;
      fd = null;
      fs.closeSync(n);
    }
  }
  function append(day, data, updates) {
    if (fd == null) fd = fs.openSync(path.join(temp, "days.bin"), "wx");
    let written = 0;
    while (written < data.length) {
      const n = fs.writeSync(fd, data, written, data.length - written);
      if (!n) throw Error("写入回测记录失败");
      written += n;
    }
    days.set(day, [size, written]);
    size += written;
    if (updates.length) changes.push([day, updates]);
  }
  function commit(result) {
    close();
    if (!days.size || days.size !== result.timeline.length) throw Error("回测记录不完整");
    const snapshot = { format: 1, result, days: [...days], size, changes };
    fs.writeFileSync(path.join(temp, "snapshot.gz"), gzipSync(JSON.stringify(snapshot), { level: 2 }));
    fs.writeFileSync(path.join(temp, "summary.json"), JSON.stringify(summary(result)));
    const dir = path.join(root(), id);
    fs.renameSync(temp, dir);
    return dir;
  }
  function discard() {
    close();
    clearFiles(temp);
  }
  return { days, append, commit, discard };
}

function metadata(dir, id) {
  const row = JSON.parse(fs.readFileSync(path.join(dir, "summary.json"), "utf8"));
  if (
    row.id !== id ||
    !row.summary ||
    typeof row.selector !== "string" ||
    typeof row.day !== "string" ||
    (row.name != null && typeof row.name !== "string") ||
    !Array.isArray(row.risks) ||
    !Number.isFinite(Date.parse(row.completedAt))
  )
    throw Error("摘要格式错误");
  return row;
}

function list(keyword) {
  const q = (keyword || "").trim().toLowerCase();
  const rows = [];
  let skipped = 0;
  if (!fs.existsSync(root())) return { rows, skipped };
  for (const entry of fs.readdirSync(root(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !validId(entry.name)) continue;
    try {
      const r = metadata(path.join(root(), entry.name), entry.name);
      if (
        !q ||
        [r.name, r.day, r.end, r.selector, r.item, ...r.risks, r.note, r.initial]
          .join(" ")
          .toLowerCase()
          .includes(q)
      )
        rows.push(r);
    } catch {
      skipped++;
    }
  }
  rows.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  return { rows, skipped };
}

function open(id) {
  const dir = directory(id);
  try {
    const { name, note } = metadata(dir, id);
    const data = JSON.parse(gunzipSync(fs.readFileSync(path.join(dir, "snapshot.gz"))));
    const { result, changes, size } = data;
    if (data.format !== 1 || result.id !== id || size !== fs.statSync(path.join(dir, "days.bin")).size)
      throw Error("快照格式错误");
    const days = new Map(data.days);
    if (!days.size || days.size !== result.timeline.length) throw Error("日期缺失");
    const orders = indexOrders();
    for (const [date, rows] of changes) orders.add(date, rows);
    return {
      dir,
      status: "done",
      result: { ...result, note, ...(name && { name }) },
      days,
      orders,
      total: days.size,
      day: result.timeline.at(-1).day,
    };
  } catch {
    fail("历史回测文件不完整或版本不兼容，请检查本地记录", 422);
  }
}

function readDay(job, day) {
  const range = job.days.get(day);
  if (!range) fail("日期超出本次回测区间");
  try {
    const [offset, size] = range;
    const data = Buffer.allocUnsafe(size);
    const fd = fs.openSync(path.join(job.dir, "days.bin"), "r");
    try {
      let read = 0;
      while (read < size) {
        const n = fs.readSync(fd, data, read, size - read, offset + read);
        if (!n) throw Error("日期数据缺失");
        read += n;
      }
    } finally {
      fs.closeSync(fd);
    }
    const detail = JSON.parse(inflateRawSync(data));
    if (detail.day !== day) throw Error("日期不匹配");
    return detail;
  } catch {
    fail("无法读取 " + day + " 的历史回测，记录可能损坏", 422);
  }
}

// Only these display labels are mutable. Keep the day index, strategy snapshot
// and all compressed statements intact, including for pre-name records.
function updateLabels(id, labels) {
  const dir = directory(id);
  const tmp = path.join(dir, randomUUID() + ".tmp");
  try {
    const row = metadata(dir, id);
    fs.writeFileSync(tmp, JSON.stringify({ ...row, ...labels }), { flag: "wx" });
    fs.renameSync(tmp, path.join(dir, "summary.json"));
    return { id, ...labels };
  } catch {
    fs.rmSync(tmp, { force: true });
    fail("名称或备注保存失败，请检查回测目录", 500);
  }
}

function cleanNote(value) {
  if (typeof value !== "string" || value.length > 200) fail("备注最多填写 200 个字符");
  return value.trim();
}
function setNote(id, value) {
  return updateLabels(id, { note: cleanNote(value) });
}
function rename(id, name, note) {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 40)
    fail("请填写 1 至 40 个字的任务名称");
  return updateLabels(id, { name: name.trim(), ...(note !== undefined && { note: cleanNote(note) }) });
}

function remove(id) {
  const dir = directory(id);
  try {
    metadata(dir, id);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (entries.some((f) => !files.includes(f.name) || !f.isFile())) throw Error("发现无关文件");
    clearFiles(dir);
    return { id };
  } catch {
    fail("无法删除这条历史记录，请检查回测目录内有无其他文件或占用", 409);
  }
}

module.exports = { begin, list, open, setNote, rename, remove, readDay, active };
