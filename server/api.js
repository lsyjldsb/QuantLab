"use strict";
const { readMarket } = require("./quotes");
const { readIndices } = require("./indices");
const { series, members } = require("./breadth");
const run = require("./run-selection");
const templates = require("./templates");
const { builtins, readLibrary, checkItem, inspect, inspectRule, updateLibrary } = require("./library");
const { formulaHelp } = require("./formula");

function snapshot(market) {
  return {
    version: market.version,
    day: market.days.at(-1) ?? null,
    status: market.days.length && market.stocks.length ? "ready" : "empty",
  };
}

function fail(message, status = 400) {
  throw Object.assign(Error(message), { status });
}

// The market calendar normally follows the stock snapshot. An index-only
// installation can still display its own dates without changing screening.
function marketApi(pathname, params, market, info) {
  const source = readIndices();
  const { indices, version: indexVersion } = source;
  const days = market.days.length
    ? market.days
    : [...new Set(indices.flatMap((s) => s.bars.map((b) => b.date)))].sort();
  const status = { ...info, indexVersion };
  if (pathname === "/api/market/status") return status;
  if (pathname === "/api/market") {
    return {
      ...status,
      days: market.days,
      marketDays: days,
      stocks: market.stocks,
      indices: indices.map(({ code, name, bars }) => ({
        code,
        name,
        count: bars.length,
        firstDay: bars[0]?.date,
        lastDay: bars.at(-1)?.date,
      })),
    };
  }
  if (
    (params.has("version") && params.get("version") !== info.version) ||
    (params.has("indexVersion") && params.get("indexVersion") !== indexVersion)
  )
    fail("行情已更新，请重新读取", 409);
  const day = params.get("date") ?? days.at(-1);
  const end = days.indexOf(day);
  if (end < 0) fail("该日期没有本地行情");
  const scope = params.get("scope") ?? "all";
  if (pathname === "/api/market/members") {
    return { ...status, day, rows: members(market, day, scope, params.get("kind"), params.get("name")) };
  }
  const count = Number(params.get("count") ?? 80);
  if (!Number.isInteger(count) || count < 1 || count > 400) fail("可查看 1 至 400 个交易日");
  if (pathname === "/api/market/indices") {
    if (source.error) fail("指数行情读取失败", 503);
    // Include 19 preceding trading days for MA20 at the left edge.
    const start = days[Math.max(0, end - count - 18)];
    return {
      ...status,
      day,
      indices: indices.map(({ code, name, volumeUnit, bars }) => ({
        code,
        name,
        volumeUnit,
        bars: bars.filter((b) => b.date >= start && b.date <= day),
      })),
    };
  }
  if (pathname === "/api/market/breadth") {
    if (market.version === "error") fail("个股行情读取失败", 503);
    const dates = days.slice(Math.max(0, end - count), end + 1);
    return { ...status, day, scope, rows: market.days.length ? series(market, dates, scope) : [] };
  }
  fail("接口不存在", 404);
}

async function api(pathname, params, body) {
  // Use the immutable id, never the last selected account, when resolving
  // saved intervals. Legacy interval archives stay in their original format.
  if (pathname === "/api/runs") {
    const current = require("./runs").list();
    const previous = require("./legacy-runs").list();
    const rows = [...current.rows, ...previous.rows].sort((a, b) =>
      b.completedAt.localeCompare(a.completedAt)
    );
    return { rows, skipped: (previous.skipped || 0) + (current.skipped || 0) };
  }
  if (pathname.startsWith("/api/runs/")) {
    const store = require("./paper-store");
    const legacy = require("./legacy-runs");
    const result = (id, date) => {
      if (!id) fail("请先选择回测记录", 400);
      return store.active(id) ? require("./runs").result(id, date || undefined) : legacy.result(id);
    };
    const id = params.get("id"),
      date = params.get("date");
    if (pathname === "/api/runs/result") return result(id, date);
    if (pathname === "/api/runs/compare") {
      const [a, b] = await Promise.all([result(params.get("a")), result(params.get("b"))]);
      const comparison = require("./backtest-compare").compare(a, b);
      comparison.a.name = a.name;
      comparison.b.name = b.name;
      return comparison;
    }
    if (pathname === "/api/runs/rename" && body) return legacy.rename(body.id, body.name, body.note);
    if (["/api/runs/day", "/api/runs/journal", "/api/runs/orders", "/api/runs/order"].includes(pathname)) {
      if (!id) fail("请先选择回测记录", 400);
      const path = pathname.replace("/runs/", "/paper/");
      if (!store.active(id))
        return path === "/api/paper/day" ? legacy.day(id, date) : legacy.journal(path, params);
      pathname = path;
    }
  }
  if (pathname === "/api/paper/performance" || pathname === "/api/paper/export") {
    const id = params.get("id"),
      date = params.get("date");
    const record = id && require("./paper-store").active(id);
    if (!record && id && pathname === "/api/paper/export")
      return require("./legacy-runs").exportReport(id, date);
    if (!record || record.id !== id) fail("模拟账户已变化，请刷新后查看", 409);
    if (!record.dates.includes(date)) fail("请选择已结算的交易日", 404);
    const report = require("./paper-report");
    return pathname === "/api/paper/export"
      ? report.exportReport(record, date)
      : report.performance(record, date);
  }
  if (["/api/paper/journal", "/api/paper/orders", "/api/paper/order"].includes(pathname)) {
    return require("./paper-journal")(pathname, params, require("./paper-store").active(params.get("id")));
  }
  if (pathname === "/api/paper" || pathname.startsWith("/api/paper/"))
    return require("./paper")(pathname, params, body);
  if (pathname === "/api/backtest/compare") {
    const { getJob } = require("./backtest-jobs");
    const a = getJob(params.get("a")),
      b = getJob(params.get("b"));
    if (!a?.result || !b?.result) fail("请选择两条已完成的历史记录", 404);
    if (a.result.id === b.result.id) fail("请选择两条不同的回测记录");
    return require("./backtest-compare").compare(a.result, b.result);
  }
  if (pathname === "/api/backtest" || pathname.startsWith("/api/backtest/"))
    return require("./backtest-jobs")(pathname, params, body);
  if (pathname === "/api/health") return { name: "QuantLab", mode: "local", version: 2 };
  if (pathname === "/api/strategies") return { builtins, templates, formulaHelp, library: readLibrary() };
  if (body && pathname.startsWith("/api/strategy/")) {
    const action = pathname.slice("/api/strategy/".length);
    if (action === "trade-check") {
      if (body.item?.kind !== "trade" || body.item?.type !== "rules") fail("请先补充交易策略");
      checkItem(body.item);
      for (const list of [body.risks, body.compareRisks]) {
        if (list === undefined) continue;
        if (!Array.isArray(list)) fail("请选择风控规则");
        for (const risk of list) {
          if (risk?.kind !== "risk") fail("风控组合中含有无效的策略");
          checkItem(risk);
        }
      }
      const selector = body.selector;
      if (selector?.kind !== "select") fail("请选择选股策略");
      const meta = checkItem(selector);
      const market = readMarket();
      if (!market.days.includes(body.day)) fail("请选择行情覆盖的交易日");
      const query = { version: market.version, preview: { ...body, selector: { ...selector, ...meta } } };
      try {
        return await run(query);
      } catch (err) {
        fail(err.message, 422);
      }
    }
    if (action === "validate") return checkItem(body);
    if (action === "inspect") return inspect(body);
    if (action === "inspect-rule") return inspectRule(body);
    return updateLibrary(action, body);
  }
  if (pathname === "/api/market" || pathname.startsWith("/api/market/")) {
    let quotes;
    try {
      quotes = readMarket();
    } catch {
      quotes = { version: "error", days: [], stocks: [] };
    }
    return marketApi(pathname, params, quotes, snapshot(quotes));
  }
  const market = readMarket();
  const info = snapshot(market);
  if (pathname !== "/api/selections" && pathname !== "/api/stock") fail("接口不存在", 404);
  if (info.status === "empty") return info;
  const day = body?.date ?? params.get("date") ?? info.day;
  if (!market.days.includes(day)) fail("该日期没有完整行情");
  if (params.has("version") && params.get("version") !== String(info.version))
    fail("行情已更新，请刷新选股结果", 409);

  if (pathname === "/api/stock") {
    const key = params.get("symbol");
    const stock = market.stocks.find((s) => s.market + s.code === key);
    if (!stock) fail("未找到这只股票", 404);
    const bars = market
      .bars(stock, day)
      .filter(
        (b) =>
          !b.suspended &&
          b.date <= day &&
          [b.open, b.high, b.low, b.close].every((n) => Number.isFinite(n) && n > 0)
      )
      .map(({ date, open, high, low, close, volume, amount, factor, special }) => ({
        date,
        open,
        high,
        low,
        close,
        volume,
        amount,
        factor,
        special,
      }));
    if (bars.at(-1)?.date !== day) fail("缺少当日有效行情", 404);
    return { ...info, day, symbol: key, bars };
  }
  if (body) {
    const { type, params: config } = body;
    checkItem({ kind: "select", type, params: config });
    const result = await run({ version: info.version, day, type, params: config }).catch((error) =>
      fail(error.message, 422)
    );
    return { ...info, day, type, ...result };
  }
  const rule = builtins.find((s) => s.type === params.get("type"));
  if (!rule) fail("选股策略不可用，请重新选择");
  const minScore = Number(params.get("minScore") ?? 0);
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > (rule.scoreMax ?? 0))
    fail("最低得分超出策略范围，请核对策略参数");
  const query = { version: info.version, day, type: rule.type, minScore };
  const result = await run(query).catch((error) => fail(error.message, 422));
  return { ...info, ...query, ...result };
}

module.exports = api;
