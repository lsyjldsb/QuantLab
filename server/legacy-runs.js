"use strict";

// Interval-only records have immutable day statements but no ledger checkpoints.
// Reading or exporting them never creates a resumable account or loads quotes.
const { Worker, isMainThread, workerData, parentPort } = require("node:worker_threads");
const history = require("./backtest-history");
const jobs = require("./backtest-jobs");
const { statistics } = require("./backtest");
const queryJournal = require("./paper-journal");

function fail(message, status) {
  throw Object.assign(Error(message), { status });
}

function defaultName(selector, day) {
  const [year, month, date] = day.split("-");
  return selector.slice(0, 26) + " · " + year + "年" + month + "月" + date + "日";
}

function list() {
  const { rows, skipped } = history.list();
  return {
    rows: rows.map((row) => ({
      ...row,
      name: row.name || defaultName(row.selector, row.day),
      legacy: true,
      originalEnd: row.checkedEnd,
    })),
    skipped,
  };
}

function open(id) {
  if (!history.active(id)) fail("没有找到这条历史记录", 404);
  return jobs.getJob(id);
}

function labels({ name, note, config }) {
  return {
    name: name || defaultName(config.selector.name || config.selector.type, config.day),
    note: note || "",
  };
}

function result(id) {
  const { result: saved, day: originalEnd } = open(id);
  const { name, note } = labels(saved);
  const account = {
    id,
    legacy: true,
    originalEnd,
    dates: saved.timeline.map((row) => row.day),
    config: { ...saved.config, name, note },
    version: saved.version,
  };
  return { ...saved, name, note, legacy: true, originalEnd, account };
}

// Older snapshots contain the full-period summary, daily totals and ordered
// fills. Accumulate only the requested prefix; seeking backwards is then O(1).
// The cache has the same lifetime as the underlying backtest job.
const summaries = new WeakMap();
function statement(job, date) {
  const { timeline, fills, config } = job.result;
  let cache = summaries.get(job);
  if (!cache) {
    cache = {
      stats: statistics(config.initial),
      indices: new Map(timeline.map((t, i) => [t.day, i])),
      points: [],
      offset: 0,
    };
    summaries.set(job, cache);
  }
  const end = cache.indices.get(date);
  if (end == null) fail("请选择已结算的查看日期", 404);
  while (cache.points.length <= end) {
    const t = timeline[cache.points.length];
    const daily = fills.slice(cache.offset, cache.offset + t.filled);
    if (daily.length !== t.filled || daily.some((f) => f.day !== t.day))
      fail(t.day + " 的成交记录与每日汇总不一致", 422);
    cache.stats.recordFlows({ assets: t.assets, positionCount: t.positions, equity: t.equity, fills: daily });
    cache.offset += daily.length;
    cache.points.push(cache.stats.summary(cache.points.length + 1));
  }
  return cache.points[end];
}

function day(id, date) {
  const job = open(id);
  const summary = statement(job, date);
  const detail = history.readDay(job, date);
  if (detail.assets !== summary.assets) fail(date + " 的资产与每日汇总不一致", 422);
  return { detail, summary };
}

const source = {
  active: history.active,
  readDay: ({ job }, date) => ({ detail: history.readDay(job, date) }),
};
function journal(path, params) {
  const id = params.get("id");
  const job = open(id);
  const dates = job.result.timeline.map((t) => t.day);
  return queryJournal("/api/paper/" + path.split("/").at(-1), params, { id, job, dates }, source);
}

function generate(id, date) {
  const { buildArchive, conventions } = require("./backtest-export");
  const { extraSheets } = require("./paper-report");
  const job = history.open(id);
  const saved = job.result;
  const summary = statement(job, date);
  const timeline = saved.timeline.slice(0, summary.totalDays);
  const config = { ...saved.config, ...labels(saved), end: date, requestedEnd: date };
  const benchmarks = saved.benchmarks.map((b) => ({ ...b, values: b.values.slice(0, summary.totalDays) }));
  // Do not pass whole-period warnings, interruption dates, or quote coverage
  // through to the exported settings. The day sheets carry the original notes.
  const report = {
    id,
    paper: true,
    unified: true,
    config,
    note: config.note,
    completedAt: new Date().toISOString(),
    version: saved.version,
    indexVersion: saved.indexVersion,
    timeline,
    summary,
    benchmarks,
    coverage: { day: config.day, end: date, baseDay: benchmarks.find((b) => b.baseDay)?.baseDay || null },
    conventions: saved.conventions || conventions(config),
    warnings: ["逐日行情与权益提示见 11_数据说明.csv。"],
  };
  return buildArchive(report, (day) => history.readDay(job, day), extraSheets);
}

if (!isMainThread && workerData?.legacyReport) {
  const { id, date } = workerData.legacyReport;
  const output = generate(id, date);
  parentPort.postMessage(output, [output.buffer]);
}

async function exportReport(id, date) {
  const job = open(id);
  date ??= job.day;
  if (!job.days.has(date)) fail("请选择已结算的查看日期", 404);
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { legacyReport: { id, date } } });
    const failed = () => reject(Object.assign(Error("导出失败，请检查历史日结是否完整"), { status: 422 }));
    worker.once("message", (data) => resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength)));
    worker.once("error", failed);
    worker.once("exit", failed);
  });
}

module.exports = { list, result, rename: jobs.rename, day, journal, exportReport };
