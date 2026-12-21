"use strict";
const { series, scopes } = require("./breadth");
const { compare, evaluateGroup, selectionOf } = require("./trade-observe");
const { names, marketMetrics } = require("./risk-config");
const scopeNames = { all: "本地综合", sh: "沪市", sz: "深市", gem: "创业板", star: "科创板" };
const words = { "<": "低于", "<=": "不高于", ">": "高于", ">=": "不低于", "=": "等于" };
function phrase(p, op, value) {
  const unit =
    { cash: "元", lossValue: "元", up: "家", lossCount: "只", stops: "只", filledStops: "只" }[p.metric] ||
    "%";
  return names[p.metric] + words[op] + value + unit;
}
const fmt = (n) => Number(n.toFixed(2)).toLocaleString("zh-CN");
const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
function who(env, symbol) {
  const name =
    env.book.positions.get(symbol)?.name ||
    env.today.bySymbol.get(symbol)?.name ||
    env.stocks.get(symbol)?.name;
  return [name, symbol].filter(Boolean).join(" ");
}
function aboveMA(env, p) {
  const key = p.scope + "/" + p.maDays;
  if (env.ma.has(key)) return env.ma.get(key);
  let total = 0,
    up = 0;
  for (const stock of env.market.stocks) {
    if (!scopes[p.scope].includes(stock.board)) continue;
    let bars = env.market.bars(stock, env.day, p.maDays);
    if (bars.at(-1)?.date !== env.day || bars.at(-1).suspended) continue;
    if (bars.some((b) => b.suspended))
      bars = env.market
        .bars(stock, env.day)
        .filter((b) => !b.suspended)
        .slice(-p.maDays);
    if (bars.length !== p.maDays || bars.some((b) => !(b.close > 0))) continue;
    if (bars.at(-1).close * p.maDays > bars.reduce((s, b) => s + b.close, 0) + 1e-8) up++;
    total++;
  }
  const item = { total, up };
  env.ma.set(key, item);
  return item;
}
function marketStat(env, p) {
  const above = p.metric === "aboveMA";
  const stat = above ? aboveMA(env, p) : series(env.market, [env.day], p.scope)[0];
  const title = scopeNames[p.scope] + (above ? "站上 " + p.maDays + " 日均线" : "上涨");
  if (!stat.total) return { value: null, matched: null, samples: 0, detail: title + "没有可比较的行情" };
  return {
    matched: stat.up,
    samples: stat.total,
    value: p.metric === "up" ? stat.up : (100 * stat.up) / stat.total,
    detail: `${title} ${fmt(stat.up)} / ${fmt(stat.total)} 家，占 ${fmt((100 * stat.up) / stat.total)}%`,
  };
}
function heldStat(env, metric) {
  const positions = [...env.book.positions.values()];
  if (!positions.length) return { empty: true, value: null, samples: 0, detail: "无持仓" };
  const hits = [],
    unknown = [],
    profits = [];
  let loss = 0;
  for (const pos of positions) {
    const label = who(env, pos.symbol);
    if (pos.missing || !pos.firstPrice) {
      unknown.push(label);
      continue;
    }
    const gain = (pos.price / pos.firstPrice - 1) * 100;
    profits.push(gain);
    if (gain < 0) {
      hits.push(label);
      loss += pos.marketValue;
    }
  }
  const pct = metric === "lossPct",
    total = positions.length;
  if (pct || metric === "lossCount") {
    const scale = (n) => (pct ? (100 * n) / total : n);
    const value = scale(hits.length),
      upper = scale(hits.length + unknown.length),
      unit = pct ? "%" : " 只";
    return {
      value,
      upper,
      matched: hits.length,
      samples: total,
      hits,
      unknown,
      detail: `按首次成交价亏损 ${hits.length} / ${total} 只，${unknown.length ? "另有 " + unknown.length + " 只未知，范围 " : ""}${fmt(value)}${unit}${upper !== value ? " 至 " + fmt(upper) + unit : ""}`,
    };
  }
  const value = unknown.length
    ? null
    : metric === "lossValue"
      ? round(loss)
      : Number((metric === "maxProfit" ? Math.max(...profits) : Math.min(...profits)).toFixed(8));
  return {
    value,
    hits,
    unknown,
    detail:
      names[metric] +
      (value == null ? "有持仓缺少行情" : " " + fmt(value) + (metric === "lossValue" ? " 元" : "%")),
  };
}
function measure(env, p, groups) {
  const m = p.metric,
    { account: a } = env;
  if (marketMetrics.includes(m)) return marketStat(env, p);
  if (["stops", "filledStops"].includes(m)) {
    const symbols = new Set(
      m === "stops"
        ? groups
            .filter((g) => g.rule.stopLoss)
            .flatMap((g) =>
              g.checks
                .filter((c) => c.trigger && (g.intraday || env.book.positions.has(c.symbol)))
                .map((c) => c.symbol)
            )
        : env.fills.filter((f) => f.stopLoss && f.first).map((f) => f.symbol)
    );
    return {
      value: symbols.size,
      hits: [...symbols].map((s) => who(env, s)),
      detail: names[m] + " " + symbols.size + " 只（每只只计一次）",
    };
  }
  if (["return", "position", "cash"].includes(m)) {
    const stale = [...env.book.positions.values()].some((pos) => pos.missing);
    const value =
      m === "cash"
        ? a.available
        : stale
          ? null
          : m === "return"
            ? a.initial > 0
              ? (round(a.assets - a.initial) * 100) / a.initial
              : null
            : a.assets
              ? (100 * (a.assets - a.cash)) / a.assets
              : null;
    return {
      value,
      detail:
        names[m] +
        (value == null ? "缺少有效估值或计算基准" : " " + fmt(value) + (m === "cash" ? " 元" : "%")),
    };
  }
  return heldStat(env, m);
}
// Unknown holdings yield a range of possible counts. Decide only if every
// possible completion of the sample has the same answer.
function matches(stat, op, threshold) {
  if (stat.empty) return false;
  if (stat.value == null) return null;
  const lo = stat.value,
    hi = stat.upper ?? stat.value;
  if (op === "=" && lo !== hi && lo <= threshold && threshold <= hi) return null;
  const result = compare[op](lo, threshold);
  return result === compare[op](hi, threshold) ? result : null;
}
function status(p, state, index, met, release) {
  const prior = !!state.active;
  const latched = p.duration === "until" && prior;
  const held = p.duration === "days" && index < state.until;
  if (p.duration === "days" && met === true) state.until = index + p.days;
  if (latched) state.active = release !== true;
  else if (met !== null || held) state.active = met === true || held;
  const active = met === null && !held && !latched ? null : !!state.active;
  return {
    active,
    entered: active === true && !prior,
    latched: active === true && met !== true,
    unknown: met === null,
  };
}
function matchBand(p, state, value) {
  const at = value == null ? -1 : p.bands.findIndex((b) => value >= b.from && (b.to == null || value < b.to));
  if (at < 0)
    return {
      active: null,
      execute: false,
      missing: value == null ? p.missing : p.gap,
      detail: value == null ? "缺少有效样本" : "落在分档空档",
    };
  const execute = p.review !== "change" || (state.band == null ? p.includeFirst : state.band !== at);
  state.band = at;
  const pct = p.bands[at].pct;
  return {
    active: true,
    execute,
    pct,
    detail: `第 ${at + 1} 档，总仓位 ${pct}%${execute ? "" : "，本次仅限制新增"}`,
  };
}
function evaluateStock(env, guard, tick, symbol) {
  const { p, states } = guard,
    stock = env.stocks.get(symbol);
  const bars = env.market.bars(stock, env.day).filter((b) => !b.suspended);
  const bar = bars.at(-1)?.date === env.day ? bars.at(-1) : null;
  const fact = evaluateGroup(p, {
    ...env,
    bars,
    bar,
    pos: env.book.positions.get(symbol),
    row: env.today.bySymbol.get(symbol),
    selected: selectionOf(env.today, symbol),
  });
  const state = states.get(symbol) || {};
  const result = status(p, state, env.index, fact.met, !fact.met);
  if (result.active) states.set(symbol, state);
  else states.delete(symbol);
  tick.bySymbol.set(symbol, { ...result, detail: fact.actual });
  if (fact.met == null) tick.report.unknown.push(who(env, symbol));
  if (result.active) tick.report.hits.push(who(env, symbol));
}
function observeRisks(env, groups) {
  env.ma = new Map();
  const ticks = [];
  for (const guard of env.risks) {
    const { name, p, states } = guard;
    const report = {
      name,
      action: p.action,
      metric: p.metric,
      active: false,
      detail: "",
      hits: [],
      unknown: [],
      effects: [],
    };
    const tick = { name, p, report, pct: p.maxPct, execute: true, missing: p.missing ?? "block" };
    ticks.push(tick);
    if (p.trigger === "stock") {
      tick.bySymbol = new Map();
      const symbols = new Set([
        ...env.today.bySymbol.keys(),
        ...env.book.positions.keys(),
        ...env.pending.map((r) => r.symbol),
        ...states.keys(),
      ]);
      for (const symbol of symbols) evaluateStock(env, guard, tick, symbol);
      report.active = report.hits.length ? true : report.unknown.length ? null : false;
      report.detail = `检查 ${symbols.size} 只，命中 ${report.hits.length} 只，未知 ${report.unknown.length} 只`;
    } else {
      const state = states.get("") || {};
      states.set("", state);
      if (p.trigger === "always") {
        Object.assign(tick, status(p, state, env.index, true, false));
        report.detail = "持续生效";
      } else {
        const stat = measure(env, p, groups);
        Object.assign(report, stat);
        if (p.action === "bands") {
          const previous = state.band;
          const match = matchBand(p, state, stat.value);
          Object.assign(tick, match);
          report.previousBand = previous == null ? null : previous + 1;
          report.band = match.active ? state.band + 1 : null;
          report.detail += " · " + match.detail;
        } else {
          const met = matches(stat, p.op, p.value);
          const restore =
            p.duration === "until" && !stat.empty ? matches(stat, p.releaseOp, p.releaseValue) : null;
          const prev = state.active;
          Object.assign(tick, status(p, state, env.index, met, restore));
          report.detail += " · " + phrase(p, p.op, p.value) + "时触发";
          if (p.duration === "until")
            report.detail += "，" + phrase(p, p.releaseOp, p.releaseValue) + "后解除";
          if (tick.latched)
            report.detail +=
              p.duration === "until"
                ? " · 尚未满足恢复条件"
                : " · 有效期内，含本日剩余 " + (state.until - env.index) + " 天";
          if (p.duration === "days" && tick.active) {
            report.daysLeft = state.until - env.index;
            if (!tick.latched) report.detail += " · 持续 " + report.daysLeft + " 个交易日";
          }
          if (prev && tick.active === false) report.detail += " · 已解除";
        }
      }
      report.active = tick.active;
      if (tick.unknown && tick.latched) report.detail += " · 数据不足，保留限制，暂不主动卖出";
    }
    if (report.active == null || (tick.bySymbol && report.unknown.length))
      report.detail += tick.missing === "skip" ? " · 未知项跳过" : " · 暂停未知项的新增买入";
    report.executed = report.active === true && !!tick.execute && !tick.unknown;
    report.pct = report.active === true ? tick.pct : null;
    if (report.active === true && ["block", "pause", "noadd"].includes(p.action))
      report.detail +=
        " · " + { block: "暂停所有买入", pause: "仅暂停新建仓", noadd: "仅暂停加仓" }[p.action];
    if (report.active === true && ["total", "single", "sector", "daily", "bands"].includes(p.action)) {
      report.limit = round((env.account.assets * tick.pct) / 100);
      report.detail +=
        " · " +
        { total: "总仓", single: "单股", sector: "各行业", daily: "每日买入", bands: "总仓" }[p.action] +
        "上限 " +
        fmt(report.limit) +
        " 元";
    }
  }
  return ticks;
}
module.exports = { observeRisks, measure, matchBand, status, matches, who, fmt, round };
