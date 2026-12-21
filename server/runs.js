"use strict";

const store = require("./paper-store");
const report = require("./paper-report");
const { conventions } = require("./backtest-export");

const originalEnd = (r) => r.originalEnd || r.config.end || r.dates.at(-1) || r.config.day;
const label = (item) => item?.name || item?.type || "";

// Account ids change on reset. Within a generation every published close
// is immutable, so polling the list only opens new terminal statements.
const latest = new Map();
function summary(record, date) {
  if (!date) return null;
  let saved = latest.get(record.id);
  if (saved?.date !== date) {
    const row = store.readDay(record, date, record.dates.length - 1);
    if (row.summary?.totalDays !== record.dates.length || row.summary.assets !== row.detail.assets)
      throw Error(date + " 日结汇总与资产不一致");
    saved = { date, summary: row.summary };
    latest.set(record.id, saved);
  }
  return { ...saved.summary };
}

function list() {
  const { accounts } = store.catalog();
  const ids = new Set(accounts.map((r) => r.id));
  for (const id of latest.keys()) if (!ids.has(id)) latest.delete(id);
  const { jobFor } = require("./paper");
  const rows = accounts.map((r) => {
    const { name, note, day, initial, selector, item, risks, fees, lotSize } = r.config;
    const checkedEnd = r.dates.at(-1) || null;
    const row = {
      id: r.id,
      name,
      note: note || "",
      day,
      end: originalEnd(r),
      originalEnd: originalEnd(r),
      checkedEnd,
      initial,
      lotSize,
      fees: fees || false,
      selector: label(selector),
      item: label(item),
      risks: require("./dip-profile").isDip(item?.params) ? ["内置大盘风控"] : (risks || []).map(label),
      summary: null,
      completedAt: store.modifiedAt(r),
      createdAt: r.createdAt,
      job: jobFor(r),
      target: r.target,
      version: r.version,
    };
    try {
      row.summary = summary(r, checkedEnd);
    } catch (e) {
      // A damaged statement should still be identifiable and must not
      // prevent the user from opening other tasks or stopping a live job.
      row.error = e.message;
      if (row.job?.status !== "running") row.job = { status: "failed", message: row.error };
    }
    return row;
  });
  rows.reverse().sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  return { rows };
}

async function result(id, cutoff) {
  const saved = id && store.active(id);
  if (!saved) throw Object.assign(Error("没有找到这条回测记录"), { status: 404 });
  const last = saved.dates.at(-1);
  if (!last) throw Object.assign(Error("这条任务还没有完整的交易日"), { status: 422 });
  const date = cutoff ?? last;
  const view = await report.performance(saved, date, true);
  const config = { ...saved.config, end: date, requestedEnd: date };
  // The interval and the account are two views of the same immutable
  // statements. Never carry a later batch receipt into a historical view.
  const account =
    date === last
      ? saved
      : {
          ...saved,
          config,
          version: view.version,
          dates: saved.dates.slice(0, view.timeline.length),
          batch: undefined,
          receipt: undefined,
          target: null,
        };
  const job = date === last ? require("./paper").jobFor(saved) : null;
  const interruption =
    !cutoff && saved.target && job && ["failed", "stopped"].includes(job.status)
      ? { day: job.processing || saved.target, reason: job.message || "计算已停止，保留最后一个完整交易日。" }
      : undefined;
  return {
    ...view,
    id,
    paper: true,
    name: config.name,
    note: config.note || "",
    originalEnd: originalEnd(saved),
    completedAt: store.modifiedAt(saved),
    createdAt: saved.createdAt,
    config,
    account,
    conventions: conventions(config),
    interruption,
  };
}

module.exports = { list, result };
