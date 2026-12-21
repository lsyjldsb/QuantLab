"use strict";
const { compileFormula } = require("./formula");
const { conditionFact, groupResult } = require("./screen");
const { series } = require("./breadth");
const { observe } = require("./trade-state");

const compare = {
  ">": (x, y) => x > y,
  ">=": (x, y) => x >= y,
  "<": (x, y) => x < y,
  "<=": (x, y) => x <= y,
  "=": (x, y) => x === y,
};
const fmt = (n) => Number(n.toFixed(6));
const asPercent = (price, base) => (price > 0 && base > 0 ? fmt((price / base - 1) * 100) : null);
function firstOfWeek(days, i) {
  if (!i) return true;
  const offset = (new Date(days[i]).getUTCDay() + 6) % 7;
  return Date.parse(days[i]) - Date.parse(days[i - 1]) > offset * 86400000;
}
function scheduled(r, env, pos) {
  if (r.frequency === "held") return pos?.days >= r.every;
  if (r.frequency === "weekly") return firstOfWeek(env.market.days, env.index);
  if (r.frequency === "interval") return (env.index - env.start) % r.every === 0;
  return true;
}
function contextValue(c, env) {
  const { account, pos, selected, row, bar } = env;
  switch (c.context) {
    case "cash":
      return account?.available;
    case "position":
      return account?.assets ? fmt((1 - account.cash / account.assets) * 100) : null;
    case "selected":
      return selected == null ? null : Number(selected);
    case "score":
      return row?.score;
    case "rank":
      return row?.rank;
    case "days":
      return pos?.days;
    case "adds":
      return pos?.addCount;
    case "profit":
      return asPercent(bar?.close, pos?.firstPrice);
    case "avgProfit":
      return asPercent(bar?.close, pos?.averagePrice);
    case "drawdown":
      return bar?.close && pos?.highestPrice ? fmt(100 * (1 - bar.close / pos.highestPrice)) : null;
    case "rising": {
      const stat = series(env.market, [env.day], "all")[0];
      return stat?.total ? (stat.up * 100) / stat.total : null;
    }
  }
  return null;
}
function condition(c, env) {
  if (c.conditions) return evaluateGroup(c, env);
  if (!c.context) {
    if (!env.bar) return { label: c.label, met: null, actual: "当日行情缺失或停牌" };
    return conditionFact({ label: c.label, formula: env.compile(c.expr) }, env.bars);
  }
  const value = contextValue(c, env);
  return {
    label: c.label,
    met: value == null ? null : compare[c.op](value, c.value),
    actual: value == null ? "缺少所需数据" : String(fmt(value)),
  };
}
function evaluateGroup(g, env) {
  const facts = g.conditions.map((c) => condition(c, env));
  return {
    met: groupResult(facts, g.logic),
    actual: facts
      .map((f) => (f.label ? f.label + "（" + f.actual + "）" : "(" + f.actual + ")"))
      .join(g.logic === "any" ? " 或 " : " 且 "),
  };
}
function touch(r, env) {
  const { pos, bar } = env,
    c = r.steps[0].conditions[0];
  const base =
    c.context === "profit"
      ? pos?.firstPrice
      : c.context === "avgProfit"
        ? (pos?.priorAverage ?? pos?.averagePrice)
        : pos?.priorHigh;
  if (!base || !bar?.high || !bar?.low || !bar?.open || pos.firstIndex >= env.index)
    return { met: null, actual: "需要昨日已持有及有效日线" };
  const down = c.context === "drawdown" || c.op === "<=";
  const threshold = fmt(base * (1 + ((c.context === "drawdown" ? -1 : 1) * c.value) / 100));
  const met = down ? bar.low <= threshold : bar.high >= threshold;
  const triggerPrice = down ? Math.min(bar.open, threshold) : Math.max(bar.open, threshold);
  return {
    met,
    triggerPrice: threshold,
    atOpen: triggerPrice === bar.open,
    estimatedPrice: triggerPrice,
    stop: down,
    actual: `${c.label}，触发价 ${threshold} 元，日内${down ? "最低" : "最高"} ${down ? bar.low : bar.high} 元${met ? "，估算价 " + triggerPrice + " 元" : ""}`,
  };
}
function subject(r, env) {
  if (r.subject === "account") return true;
  if (r.subject === "holdings") return !!env.pos;
  if (r.subject === "new")
    return env.selected === true
      ? env.previousSelected == null
        ? null
        : !env.previousSelected
      : env.selected;
  if (r.subject === "dropped") return env.selected == null ? null : !env.selected;
  return env.selected;
}
function selectionOf(snapshot, symbol) {
  if (!snapshot || snapshot.incomplete || snapshot.unknown.has(symbol)) return null;
  return snapshot.bySymbol.has(symbol);
}
function evaluation(r, env) {
  const inScope = subject(r, env);
  if (inScope !== true)
    return r.steps.map(() => ({
      met: inScope,
      actual:
        inScope == null
          ? "未能确认入选状态"
          : r.subject === "dropped"
            ? "当日仍入选，未落选"
            : r.subject === "new" && env.selected
              ? "上一交易日已入选，不是新入选"
              : "当日未入选",
    }));
  if (r.time === "intraday") return [touch(r, env)];
  return r.steps.map((s) => evaluateGroup(s, env));
}
function context(env, r, symbol, index, pos, account) {
  const day = env.market.days[index],
    snapshot = env.selection(index),
    row = snapshot?.bySymbol.get(symbol);
  const window = env.windows.get(r.id);
  const outside = !row && ["new", "candidates"].includes(r.subject) && !r.resetConditions?.length;
  let bars = [];
  if (symbol && window && !outside) {
    const stock = env.stocks.get(symbol);
    bars = env.market.bars(stock, day, window);
    if (bars.some((b) => b.suspended)) {
      // A moving average spans valid bars, not the most recent N calendar
      // records. A suspended current day still has no valid closing signal.
      if (window !== Infinity && window > 1) bars = env.market.bars(stock, day);
      bars = bars.filter((b) => !b.suspended).slice(-window);
    }
  }
  const bar = bars.at(-1)?.date === day ? bars.at(-1) : null;
  return {
    index,
    day,
    market: env.market,
    bars,
    bar,
    account,
    pos,
    row,
    compile: env.compile,
    selected: selectionOf(snapshot, symbol),
    previousSelected: r.subject === "new" ? selectionOf(env.selection(index - 1), symbol) : null,
  };
}
// Only market observations may warm up a new check. Prior account events cannot
// be inferred from today's holdings, so their values stay unknown.
function warming(env, r, symbol, pos) {
  if (r.time === "intraday") return [];
  const step = r.steps[0];
  let lookback = step.mode === "once" ? 0 : step.days - 1;
  if (r.repeat === "edge") lookback++;
  if (step.mode === "events") lookback++;
  const history = [];
  for (let i = Math.max(0, env.index - lookback); i < env.index; i++) {
    let prior;
    if (pos && pos.firstIndex <= i) prior = { firstPrice: pos.firstPrice, days: i - pos.firstIndex + 1 };
    const ctx = context(env, r, symbol, i, prior, null);
    const first = evaluation(r, ctx)[0].met;
    history.push([first]);
  }
  return history;
}

// Buy signals belong to the upcoming cycle while flat. A partial sale does
// not start a new cycle, but selling the last share must unlock re-entry.
function signalKey(book, r, symbol, pos) {
  if (!symbol) return r.id + "/account";
  const cycle = pos?.cycle ?? (r.action === "buy" ? book.cycle(symbol) + 1 : 0);
  const batch = r.action === "add" && r.add.mode === "restart" ? "/" + (pos?.batchIndex ?? 0) : "";
  return r.id + "/" + symbol + "/" + cycle + batch;
}

function label(group) {
  const joined = group.conditions.map((c) => (c.conditions ? "（" + label(c) + "）" : c.label));
  return joined.join(group.logic === "any" ? " 或 " : " 且 ");
}

// Expose only the evaluated step and its counters. Keeping the internal
// rolling buffers in every daily snapshot would be quadratic on long runs.
function progressOf(r, outcome, previous, reset, filledCount, isScheduled) {
  const { state, step, nextStep, met, priorMet, stepMet } = outcome;
  const current = r.steps[step - 1];
  const sample = state.track[step - 1];
  let resetReason;
  if (reset) resetReason = "满足重置条件 · " + reset.actual;
  else if (previous?.nextStep > nextStep || (previous?.nextStep && previous.nextStep > step))
    resetReason = outcome.reason;
  else if (current.mode === "streak" && !sample?.count && previous?.track[step - 1]?.count)
    resetReason = (stepMet === null ? "数据不足" : "未满足条件") + "，连续天数从零重新计算";
  const signal =
    met == null
      ? "unknown"
      : !met
        ? "miss"
        : r.subject === "new"
          ? "new"
          : priorMet == null
            ? "unconfirmed"
            : priorMet
              ? "continuing"
              : "new";
  const completed = nextStep ? r.steps.slice(0, met ? step : nextStep - 1).map(label) : [];
  const progress = {
    step,
    total: r.steps.length,
    nextStep,
    stepMet,
    mode: current.mode,
    label: label(current),
    nextLabel: nextStep && !met ? label(r.steps[nextStep - 1]) : null,
    completed,
    signal,
    filledCount,
    scheduled: !!isScheduled,
    reset: resetReason,
  };
  if (current.mode !== "once") {
    progress.days = current.days;
    progress.required = current.mode === "streak" ? current.days : current.hits;
    progress.count = sample?.count ?? sample?.samples?.filter((x) => x === true).length ?? 0;
    progress.unknown = sample?.samples?.filter((x) => x == null).length ?? Number(stepMet == null);
  }
  return progress;
}
function checkSignals(env, r) {
  const checks = [];
  const held = [...env.book.positions].filter(([, v]) => v.shares > 0).map(([key]) => key);
  const global = r.subject === "account";
  const symbols = global
    ? [""]
    : ["candidates", "new"].includes(r.subject)
      ? [...env.today.bySymbol.keys()]
      : held;
  const eligible = global ? null : new Set(symbols);
  const tracking = env.tracks.get(r.id) ?? new Map();
  env.tracks.set(r.id, tracking);
  // Stateless daily checks do not need to re-evaluate every stock ever
  // admitted on each later day. Fill counts remain in the account.
  const stateless = r.repeat === "daily" && r.steps.length === 1 && r.steps[0].mode === "once";
  if (stateless) tracking.clear();
  if (!stateless && ["candidates", "new"].includes(r.subject)) {
    // An absent symbol is not automatically a confirmed miss.
    for (const symbol of tracking.keys()) if (!eligible.has(symbol)) symbols.push(symbol);
  }
  for (const symbol of symbols) {
    const p = env.book.positions.get(symbol),
      pos = p?.shares ? p : null;
    const key = signalKey(env.book, r, symbol, pos);
    const record = tracking.get(symbol);
    const prev = record?.key === key ? record.state : null;
    const newBatch = !prev && record && r.action === "add" && r.add.mode === "restart" && pos?.batchIndex > 0;
    const ctx = context(env, r, symbol, env.index, pos, env.account);
    const facts = evaluation(r, ctx);
    const reset = r.resetConditions?.length
      ? evaluateGroup({ logic: "any", conditions: r.resetConditions }, ctx)
      : null;
    const active = global || !env.pendingBySymbol ? env.pending : env.pendingBySymbol.get(symbol);
    const pending = active?.some((o) => o.ruleId === r.id && (global || o.symbol === symbol));
    const isScheduled = scheduled(r, env, pos);
    const filledCount = env.counts.get(key) ?? 0;
    const outcome = observe(prev, r, {
      index: env.index,
      values: facts.map((f) => f.met),
      reset: reset?.met === true,
      scheduled: !!isScheduled,
      // A completed reduction starts a fresh add sequence. Prior samples
      // cannot satisfy its streak; retain just yesterday's edge evidence.
      previousValues: newBatch ? record.state.values : null,
      history: prev || newBatch ? null : warming(env, r, symbol, pos),
      filledCount,
      pending,
    });
    if (!stateless) tracking.set(symbol, { key, state: outcome.state });
    if (
      !global &&
      !eligible.has(symbol) &&
      !(ctx.selected == null && (prev?.nextStep > 1 || prev?.track[0]?.count))
    )
      continue;
    const fact = facts[outcome.step - 1];
    let reason = isScheduled ? outcome.reason.replace("，生成计划", "") : "未到检查时间";
    if (reset?.met) reason += " · " + reset.actual;
    else if (fact?.actual) reason += " · " + fact.actual;
    const progress =
      !stateless ||
      r.steps[0].conditions.length ||
      r.resetConditions?.length ||
      r.maxTimes != null ||
      !isScheduled ||
      outcome.met == null ||
      r.subject === "new" ||
      r.subject === "dropped"
        ? progressOf(r, outcome, prev, reset?.met ? reset : null, filledCount, isScheduled)
        : undefined;
    if (progress && newBatch) progress.reset ??= "减仓已成交，补仓进度和次数重新计算";
    checks.push({
      symbol,
      rule: r.name,
      ruleId: r.id,
      action: r.action,
      key,
      trigger: isScheduled && outcome.trigger,
      met: outcome.met,
      ...(progress ? { progress } : {}),
      triggerPrice: fact?.triggerPrice,
      ...(fact?.triggerPrice ? { atOpen: fact.atOpen, estimatedPrice: fact.estimatedPrice } : {}),
      stop: fact?.stop,
      reason,
    });
  }
  return checks;
}
function compileInputs(params) {
  const cache = new Map();
  const compile = (expr) => {
    if (!cache.has(expr)) cache.set(expr, compileFormula(expr));
    return cache.get(expr);
  };
  const windows = new Map();
  function history(cs) {
    return cs.reduce((n, c) => {
      if (c.conditions) return Math.max(n, history(c.conditions));
      if (c.expr) {
        const formula = compile(c.expr);
        return formula.fullHistory ? Infinity : Math.max(n, formula.lookback);
      }
      return ["profit", "avgProfit", "drawdown"].includes(c.context) ? Math.max(n, 1) : n;
    }, 0);
  }
  for (const r of params.rules.filter((r) => r.enabled)) {
    // Full history matters for EMA and gaps. Fetch it only for the rule
    // that uses it, not for every candidate in a different rule.
    windows.set(
      r.id,
      Math.max(history(r.resetConditions || []), ...r.steps.map((s) => history(s.conditions)))
    );
  }
  return { compile, windows };
}
module.exports = { checkSignals, compileInputs, selectionOf, scheduled, evaluateGroup, compare };
