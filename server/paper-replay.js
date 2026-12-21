"use strict";
const { isDeepStrictEqual: same } = require("node:util");
const history = require("./backtest-history");
const { checks } = require("./backtest-compare");

function fail(message, status = 422) {
  throw Object.assign(Error(message), { status });
}

function stop(day, reason) {
  fail(day + " " + reason + "，无法接续。可用原设置从指定日空仓开始。");
}

function calendar(job, days) {
  const { timeline, interruption, config, summary } = job.result;
  if (interruption) stop(interruption.day, "原回测在此日中断");
  if (!timeline.length || timeline[0].day !== config.day || timeline.at(-1).day !== config.end)
    stop(config.day, "原回测未覆盖完整区间");
  if (summary.totalDays !== timeline.length) stop(config.end, "原回测的结算天数与记录不一致");
  const dates = days.filter((d) => d >= config.day && d <= config.end);
  for (let i = 0; i < Math.max(timeline.length, dates.length); i++) {
    const before = timeline[i]?.day,
      now = dates[i];
    if (!now || before < now) stop(before, "本地缺少原回测交易日的行情");
    if (!before || now < before) stop(now, "本地交易日历多出交易日");
    if (!job.days.has(before)) stop(before, "缺少原回测的逐日明细");
  }
}

// Only the name, note and (for an empty start) the date range are editable.
// Read the archived strategy definitions, never the current strategy library
// or any posted holdings, capital, rules or commission settings.
function sourceConfig(market, body) {
  if (body.create !== true || !["fresh", "replay"].includes(body.mode))
    fail("请选择复用回测设置的建账方式", 400);
  const job = history.open(body.fromBacktest);
  const { name, note, day = market.days.at(-1), end = day } = body.config || {};
  const config = { ...job.result.config, name, note };
  if (body.mode === "fresh") return { ...config, day, end, requestedDay: day, requestedEnd: end };
  calendar(job, market.days);
  return config;
}

const labels = {
  selected: "入选家数",
  candidates: "选股名单或评分",
  rows: "交易规则及条件进度",
  riskReports: "风控判断",
  summary: "获准计划金额",
  plans: "待执行委托",
  closed: "余单处理",
  fills: "成交明细",
  equity: "分红送转",
  positions: "持仓明细",
  cashFlow: "资金核对",
  cash: "现金余额",
  reserved: "待买预留",
  available: "可用金额",
  marketValue: "持仓市值",
  assets: "总资产",
  fees: "累计佣金",
  dividends: "累计分红",
  dailyPnl: "当日盈亏",
  floating: "浮动盈亏",
  realized: "已实现盈亏",
  pnl: "累计盈亏",
  returnPct: "收益率",
  nextDay: "下一交易日",
  warning: "行情或权益说明",
  checks: "计划、成交或资产核对",
  filled: "成交笔数",
  planned: "待执行笔数",
};
function compare(day, expected, actual, fallback) {
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const a = expected[key],
      b = actual[key];
    if (same(a, b)) continue;
    const value = Number.isFinite(a) && Number.isFinite(b) ? "（原回测 " + a + "，复算 " + b + "）" : "";
    stop(day, (labels[key] || fallback) + "不一致" + value);
  }
}

// Replay on the same daily engine as a normal paper account. The HTTP
// process publishes only after every date and the final totals agree.
function replay(id, market, config) {
  const job = history.open(id);
  calendar(job, market.days);
  const result = job.result;
  const { day, end } = config;
  const { name, note, ...settings } = config;
  if (!same(JSON.parse(JSON.stringify(settings)), result.config)) stop(day, "回测设置或计算口径已变化");
  // A newly appended session must not retroactively give an undated order a
  // date. The ledger will assign it on the first advance after the replay.
  const last = result.coverage?.end || (history.readDay(job, end).nextDay ? market.days.at(-1) : end);
  const source =
    last === end && end < market.days.at(-1)
      ? { ...market, days: market.days.slice(0, market.days.indexOf(end) + 1) }
      : market;
  let cursor = 0,
    fills = 0;
  function verify(json) {
    // Compare the same JSON representation that is written to disk, including
    // nulls for unavailable numbers and absent optional fields.
    const { detail, summary } = JSON.parse(json);
    const { day } = detail;
    const row = result.timeline[cursor++];
    if (row?.day !== day) stop(day, "交易日次序不一致");
    const expected = history.readDay(job, day);
    // Early 04 records had no display link to a rule on decision rows.
    // Require all the underlying decision data even for those records.
    for (const [i, r] of detail.rows.entries())
      if (expected.rows?.[i] && !Object.hasOwn(expected.rows[i], "ruleId")) delete r.ruleId;
    compare(day, expected, detail, "当日日结");
    const point = {
      ...detail,
      positions: detail.positions.length,
      filled: detail.fills.length,
      planned: detail.plans.length,
      checks: checks(detail),
    };
    compare(day, row, Object.fromEntries(Object.keys(row).map((k) => [k, point[k]])), "每日汇总");
    if (!same(detail.fills, result.fills.slice(fills, fills + detail.fills.length)))
      stop(day, "回测成交流水不一致");
    fills += detail.fills.length;
    if (day === end) {
      if (result.fills.length !== fills) stop(day, "回测成交笔数不一致");
      compare(day, result.summary, summary, "期末统计");
    }
  }
  return { source, verify };
}

module.exports = { sourceConfig, replay };
