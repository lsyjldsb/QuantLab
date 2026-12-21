"use strict";
const { setImmediate: yieldTurn } = require("node:timers/promises");
const { Worker, parentPort, workerData, isMainThread } = require("node:worker_threads");
const { benchmarks } = require("./backtest");
const { buildArchive, conventions } = require("./backtest-export");
const { checks } = require("./backtest-compare");
const { readIndices } = require("./indices");
const store = require("./paper-store");

function fail(message, status) {
  throw Object.assign(Error(message), { status });
}

function check(record) {
  if (!record?.id || !store.active(record.id)) fail("模拟账户已变化，请重新选择", 409);
}

// The account curve needs daily totals only. For a comparison also project
// the same fingerprints as an interval backtest, from the saved facts.
function point({ detail: d, summary, baseDay, version }, orders) {
  const {
    day,
    assets,
    marketValue,
    cash,
    reserved,
    available,
    dailyPnl,
    pnl,
    returnPct,
    floating,
    realized,
    fees,
    selected,
  } = d;
  const buys = d.fills.filter((f) => f.buy).length;
  const row = {
    day,
    assets,
    marketValue,
    cash,
    reserved,
    available,
    dailyPnl,
    pnl,
    returnPct,
    floating,
    realized,
    fees,
    selected,
    positions: d.positions.length,
    filled: d.fills.length,
    planned: d.plans.length,
    buys,
    sells: d.fills.length - buys,
  };
  const p = { row, summary, baseDay, version };
  if (orders) {
    Object.assign(row, {
      cashFlow: d.cashFlow,
      dividends: d.dividends || 0,
      equity: d.equity || [],
      checks: checks(d),
    });
    for (const group of [d.fills, d.closed || [], d.plans]) for (const order of group) orders.add(order.id);
    p.orderCount = orders.size;
    p.fills = d.fills;
    p.warning = d.warning;
  }
  return p;
}

// Days committed before the benchmark base was saved can still use the old
// calendar if it is available. Missing indices should not hide account results.
function oldBaseDay(first) {
  try {
    const { days } = require("./quotes").readMarket();
    return days[days.indexOf(first) - 1] || null;
  } catch {
    return null;
  }
}

// Two recent detailed projections cover pairwise comparisons. Extending
// either task only reads the newly published days. The lighter account view
// and export do not need to retain fill histories.
const projections = new Map();
let recent;
function pointsFor(id, full) {
  if (!full) {
    if (recent?.id !== id) recent = { id, points: [] };
    return recent;
  }
  const cache = projections.get(id) || { points: [], orders: new Set() };
  projections.delete(id);
  projections.set(id, cache);
  if (projections.size > 2) projections.delete(projections.keys().next().value);
  return cache;
}

async function snapshot(record, date, full = false) {
  check(record);
  const end = record.dates.indexOf(date);
  if (end < 0) fail("请选择已结算的交易日", 404);
  const { points, orders } = pointsFor(record.id, full);
  let until = performance.now() + 8;
  while (points.length <= end) {
    const day = record.dates[points.length];
    const settled = store.readDay(record, day, points.length);
    if (settled.summary?.totalDays !== points.length + 1 || settled.summary.assets !== settled.detail.assets)
      fail(day + " 日结汇总与资产不一致", 422);
    points.push(point(settled, orders));
    if (performance.now() >= until && points.length <= end) {
      await yieldTurn();
      check(record);
      until = performance.now() + 8;
    }
  }
  const dates = record.dates.slice(0, end + 1);
  const { summary, version, baseDay } = points[end];
  const base = baseDay === undefined ? oldBaseDay(dates[0]) : baseDay;
  const indices = readIndices();
  const prefix = points.slice(0, end + 1);
  const report = {
    timeline: prefix.map((p) => p.row),
    summary,
    benchmarks: benchmarks(indices.indices, dates, base),
    indexVersion: indices.version,
    version: version || record.version,
    coverage: { day: dates[0], end: date, baseDay: base },
  };
  if (full) {
    report.orderCount = points[end].orderCount;
    report.fills = prefix.flatMap((p) => p.fills);
    report.warnings = [];
    const first = prefix.find((p) => p.warning);
    if (first) report.warnings.push(first.row.day + " " + first.warning + "。详情见当日复盘。");
    const gaps = prefix.filter((p) => p.row.selected == null).length;
    if (gaps) report.warnings.push(gaps + " 个交易日的选股数据不完整，请查看当日复盘。");
    report.coverage.stocks = record.stockCount;
    report.coverage.indices = indices.indices.map(({ code, name, bars }) => {
      const known = bars.filter((b) => b.date <= date);
      return { code, name, day: known[0]?.date, end: known.at(-1)?.date };
    });
  }
  return report;
}

function extraSheets(sheet) {
  const balances = sheet(
    "10_资金核对",
    "交易日|期初现金|卖出净到账|分红入账|买入支出|期末现金|期初预留|新增预留|已用预留|释放预留|期末预留|可用金额|持仓市值|总资产|按分核对"
  );
  const problems = sheet("11_数据说明", "交易日|项目|说明");
  const cents = (n) => Math.round(n * 100);
  return (d) => {
    const f = d.cashFlow;
    const div = f.dividends || 0;
    const checks = [
      ["现金", cents(f.cash) + cents(f.proceeds) + cents(div) - cents(f.spent), d.cash],
      ["预留", cents(f.reserved) + cents(f.allocated) - cents(f.spent) - cents(f.released), d.reserved],
      ["可用金额", cents(d.cash) - cents(d.reserved), d.available],
      ["持仓市值", d.positions.reduce((n, p) => n + cents(p.marketValue), 0), d.marketValue],
      ["总资产", cents(d.marketValue) + cents(d.cash), d.assets],
      ["累计盈亏", cents(d.realized) + cents(d.floating), d.pnl],
    ];
    const errors = checks.filter(([, actual, saved]) => actual !== cents(saved)).map(([name]) => name);
    balances(
      d.day,
      f.cash,
      f.proceeds,
      div,
      f.spent,
      d.cash,
      f.reserved,
      f.allocated,
      f.spent,
      f.released,
      d.reserved,
      d.available,
      d.marketValue,
      d.assets,
      errors.length ? errors.join("、") + "不一致" : "一致"
    );
    if (d.warning) problems(d.day, "行情与权益", d.warning);
    if (d.selected == null) problems(d.day, "选股", "选股数据不完整");
    for (const r of d.riskReports) {
      if (r.active == null || r.unknown?.length) problems(d.day, "风控 · " + r.name, r.detail);
    }
  };
}

if (!isMainThread && workerData?.paperReport) {
  const { result, record } = workerData.paperReport;
  const output = buildArchive(result, (day) => store.readDay(record, day).detail, extraSheets);
  parentPort.postMessage(output, [output.buffer]);
}

async function exportReport(record, date) {
  const report = await snapshot(record, date);
  check(record);
  // No later date, pending batch, or future plan outcome reaches the worker.
  const config = { ...record.config, end: date, requestedEnd: date };
  const result = {
    ...report,
    config,
    paper: true,
    unified: record.unified === true,
    id: record.id,
    note: config.note,
    completedAt: new Date().toISOString(),
    conventions: conventions(config),
    warnings: ["逐日行情与权益提示见 11_数据说明.csv。"],
  };
  const prefix = { id: record.id, dates: report.timeline.map((t) => t.day) };
  const output = await new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { paperReport: { result, record: prefix } } });
    worker.once("message", (data) => resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength)));
    const failed = () => reject(Object.assign(Error("导出失败，请检查已结算的每日记录"), { status: 422 }));
    worker.once("error", failed);
    worker.once("exit", failed);
  });
  check(record);
  return output;
}
module.exports = { performance: snapshot, exportReport, extraSheets };
