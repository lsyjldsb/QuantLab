"use strict";
const { screen } = require("./screen");
const { validateTrade, compatible } = require("./trade-config");
const { allocate, addBudget } = require("./trade-allocation");
const { checkSignals, compileInputs, selectionOf, scheduled } = require("./trade-observe");
const { createLedger } = require("./trade-ledger");
const { prepareRisks } = require("./risk-config");
const {
  beginRisk,
  forcedSales,
  reviewBuy,
  reviewBatch,
  reviewPair,
  canRefill,
  exposure,
  openingReview,
} = require("./risk-control");
const { planSwaps } = require("./trade-swap");

const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const isSell = (action) => action === "reduce" || action === "sell";
const held = (book) => [...book.positions].filter(([, p]) => p.shares > 0).map(([symbol]) => symbol);
function selectorFor(market, selector, rules) {
  const cache = new Map();
  // Only the first condition step uses pre-account market history. Keep
  // enough days for that window, an edge, and previous-day membership.
  const lookback =
    rules.reduce((n, rule) => {
      const first = rule.steps[0];
      return Math.max(n, first.mode === "once" ? 1 : first.days);
    }, 1) + 3;
  let latest = -1;
  return (index) => {
    if (index < 0) return null;
    if (cache.has(index)) return cache.get(index);
    if (index > latest) {
      latest = index;
      for (const key of cache.keys()) if (key < latest - lookback) cache.delete(key);
    }
    const day = market.days[index];
    const reused = market.readSelection?.(day);
    if (reused) {
      cache.set(index, reused);
      return reused;
    }
    const raw = market.screenDay
      ? market.screenDay(selector, day)
      : screen(market, { ...selector, trackUnknown: true }, day);
    const bySymbol = new Map();
    for (const r of raw.rows) {
      const symbol = r.market + r.code;
      bySymbol.set(symbol, {
        symbol,
        name: r.name,
        rank: r.rank,
        score: r.score,
        amount: r.bar.amount,
        price: r.bar.close,
        summary: r.summary,
      });
    }
    const result = {
      bySymbol,
      unknown: new Set(raw.unknown),
      incomplete: raw.incomplete,
      warning: raw.warning,
    };
    market.saveSelection?.(day, result);
    cache.set(index, result);
    return result;
  };
}
function candidate(env, symbol) {
  const row = env.today.bySymbol.get(symbol),
    p = env.book.positions.get(symbol);
  const stock = env.stocks.get(symbol);
  const name = row?.name || p?.name || stock?.name || "账户";
  const bar = stock && !row && !env.intraday && env.market.bars(stock, env.day, 1).at(-1);
  const amount = row?.amount ?? (bar?.date === env.day && !bar.suspended ? bar.amount : null);
  return { symbol, name, rank: row?.rank, score: row?.score, amount, marketValue: p?.marketValue || 0 };
}
function targetRows(env, r, a, checks, scope = "all") {
  const hits = checks.filter((c) => c.trigger);
  const byKey = new Map(hits.map((c) => [c.symbol, c]));
  const all = r.target === "portfolio";
  const candidates = all ? (hits.length ? [...env.today.bySymbol.keys()] : []) : [...byKey.keys()];
  const symbols = candidates.filter(
    (s) => scope === "all" || env.book.positions.has(s) === (scope === "held")
  );
  const excluded = [];
  const rows = [];
  for (const symbol of symbols) {
    const row = candidate(env, symbol);
    // A security sold at the close was still held when eligibility was
    // decided. Exclude it before taking the top N if the rule says so.
    const sold = r.action === "buy" && !row.marketValue && env.beforeClose?.has(symbol);
    if (sold && a.held === "before") {
      excluded.push({ ...row, reason: "判断时已持有，取目标前排除" });
      continue;
    }
    if (a.distribution === "weighted") {
      const bars = env.market.bars(env.stocks.get(symbol), env.day).filter((b) => !b.suspended);
      row.weight = env.compile(a.weightExpr).evaluate(bars);
    }
    const pending = env.pendingBySymbol.has(symbol);
    if (pending) row.blocked = "已有未成交计划";
    else if (sold) row.blocked = "判断时已持有，收盘清仓后不重复建仓";
    rows.push(row);
  }
  // Slot limits affect the denominator of an equal/weighted allocation.
  // A zero limit is left to the guard so it can explain the outright block.
  const cap =
    Number.isFinite(env.maxStocks) &&
    env.maxStocks > 0 &&
    a.order !== "none" &&
    env.maxStocks < (a.maxStocks ?? Infinity)
      ? env.maxStocks
      : null;
  const countGuard =
    cap && env.guards.find((t) => t.active && t.p.action === "count" && t.p.maxCount === cap);
  const seen = countGuard && new Set(countGuard.report.effects?.map((row) => row.symbol));
  const result = allocate(
    {
      ...a,
      maxStocks: cap ?? a.maxStocks,
      canRefill: a.refill && env.guards.length ? canRefill(env, r.time) : null,
    },
    rows,
    env.account
  );
  const totalWeight =
    a.distribution === "weighted"
      ? result.rows.reduce((sum, row) => sum + (row.chosen ? row.weight : 0), 0)
      : 0;
  result.rows.push(...excluded);
  const targets = new Set();
  const intents = result.rows.map((row) => {
    const check = all ? hits[0] : byKey.get(row.symbol);
    if (row.chosen) targets.add(row.symbol);
    const action =
      r.action === "adjust" ? (row.requested < 0 ? "reduce" : row.marketValue ? "add" : "buy") : "buy";
    const notes = [check.reason, row.reason];
    if (countGuard && row.reason === "没有空余持股名额") {
      const reason = "「" + countGuard.name + "」最多同时持有 " + cap + " 只，名额已用完";
      notes.push(reason);
      row.blocked = reason;
      const effects = (countGuard.report.effects ??= []);
      if (!seen.has(row.symbol))
        effects.push({ symbol: row.symbol, name: row.name, action: "buy", before: null, after: 0, reason });
    }
    if (row.weight != null) {
      const value = Number(row.weight.toPrecision(6));
      if (row.chosen && totalWeight > 0) {
        row.totalWeight = totalWeight;
        notes.push(
          "权重 " +
            value +
            " / " +
            Number(totalWeight.toPrecision(6)) +
            "，分得 " +
            row.originalBudget +
            " 元"
        );
      } else notes.push("权重值 " + value);
    }
    if (row.originalBudget && action === "buy" && a.portion !== 100)
      notes.push("单股预算 " + row.originalBudget + " 元，先买 " + a.portion + "%");
    return { ...check, ...row, action, reason: notes.join(" · ") };
  });
  if (
    r.action === "adjust" &&
    r.sellOutside &&
    (hits.length ||
      (!env.today.bySymbol.size &&
        r.subject === "candidates" &&
        r.steps.length === 1 &&
        !r.steps[0].conditions.length &&
        scheduled(r, env, null)))
  ) {
    for (const symbol of (env.beforeClose ?? env.book.positions).keys()) {
      if (targets.has(symbol) || checks.some((c) => c.symbol === symbol && c.met === true && !c.trigger))
        continue;
      const existing = intents.find((i) => i.symbol === symbol);
      const status = selectionOf(env.today, symbol);
      const incomplete =
        status == null ||
        existing?.reason.includes("无法判断") ||
        checks.some((c) => c.symbol === symbol && c.met == null);
      if (incomplete) {
        if (!existing)
          intents.push({
            ...candidate(env, symbol),
            rule: r.name,
            action: "sell",
            reason: "缺少判断数据，不能确定已调出组合",
            trigger: false,
          });
        continue;
      }
      const base = hits[0] || { rule: r.name, ruleId: r.id, key: r.id + "/portfolio", trigger: true };
      intents.push(sale(env, r, { ...base, symbol, reason: "已确认不在本次目标组合内" }, "sell"));
    }
  }
  return intents;
}
function sale(env, r, hit, action) {
  const pos = env.book.positions.get(hit.symbol),
    out = { ...hit, ...candidate(env, hit.symbol), action };
  if (!pos?.shares) return { ...out, reason: hit.reason + " · 没有可卖持仓" };
  const shares = action === "sell" ? pos.shares : (pos.shares * r.sellPct) / 100;
  const requested = round(shares * (hit.estimatedPrice || hit.triggerPrice || pos.price));
  return {
    ...out,
    requested,
    allowed: requested,
    shares,
    reason: hit.reason + " · " + (action === "sell" ? "全部卖出" : "卖出当前持股的 " + r.sellPct + "%"),
  };
}
function additional(env, r, hit) {
  const pos = env.book.positions.get(hit.symbol);
  const out = { ...hit, ...candidate(env, hit.symbol) };
  if (!pos?.shares) return { ...out, reason: hit.reason + " · 尚未持有，不能加仓" };
  if (!pos.originalBudget) return { ...out, reason: hit.reason + " · 缺少本轮单股预算" };
  const result = addBudget(r.add, pos);
  return { ...out, ...result, reason: hit.reason + " · " + result.reason };
}
function requests(env, r, checks) {
  const reports = checks.filter((c) => !c.trigger).map((c) => ({ ...c, ...candidate(env, c.symbol) }));
  const hits = checks.filter((c) => c.trigger);
  if (!checks.length)
    reports.push({
      rule: r.name,
      action: r.action,
      trigger: false,
      reason: env.today.incomplete ? "当日选股结果无法确认" : "没有符合检查范围的股票",
    });
  if (hits.length && r.target === "portfolio" && !env.today.bySymbol.size)
    reports.push({
      rule: r.name,
      action: r.action,
      trigger: false,
      reason: env.today.incomplete ? "当日选股结果无法确认" : "未选出目标股票",
    });
  const holdings = env.beforeClose ?? env.book.positions;
  if (hits.length && r.target === "holdings" && !holdings.size)
    reports.push({ rule: r.name, action: r.action, trigger: false, reason: "条件已满足，但账户没有持仓" });
  if (["buy", "adjust"].includes(r.action))
    return targetRows(env, r, r.allocation || env.params.defaults, checks).concat(reports);
  const targets =
    r.target === "holdings" && hits.length
      ? Array.from(holdings.keys(), (symbol) => ({ ...hits[0], symbol }))
      : hits;
  return targets
    .map((c) => (r.action === "add" ? additional(env, r, c) : sale(env, r, c, r.action)))
    .concat(reports);
}
function priority(row) {
  const stop = row.triggerPrice && row.stop ? -2 : 0;
  return stop + (row.action === "sell" ? 0 : row.action === "reduce" ? 1 : 2);
}
function skip(row, why) {
  row.allowed = 0;
  row.reason += " · " + why;
}
// Decide conflicts and reservations only after every rule observed the same snapshot.
function merge(env, groups, phase) {
  const { book, index } = env,
    winning = new Map();
  const all = groups.flatMap((g) => g.rows).filter((row) => row.allowed);
  for (const row of all) {
    const old = winning.get(row.symbol);
    if (phase === "intraday" && old && old.stop !== row.stop) {
      const atOpen = [old, row].find((r) => r.atOpen);
      const best = atOpen || (old.stop ? old : row);
      best.reason += atOpen ? " · 开盘已触及，先执行" : " · 日内先后未知，优先执行止损";
      winning.set(row.symbol, best);
      continue;
    }
    if (!old || priority(row) < priority(old)) winning.set(row.symbol, row);
  }
  for (const row of all) {
    const best = winning.get(row.symbol);
    if (best !== row) {
      skip(row, "与「" + best.rule + "」冲突，优先执行该规则");
      continue;
    }
    for (const o of env.pendingBySymbol.get(row.symbol) ?? []) {
      if (isSell(row.action) && (!isSell(o.action) || (row.action === "sell" && o.action === "reduce")))
        book.cancel(o.id, "「" + row.rule + "」卖出优先，撤销原计划剩余部分");
      else skip(row, "先处理已有余单");
    }
  }
  if (env.guards.length && (!phase || phase === "next")) forcedSales(env, groups);
  const restart = env.params.rules.some((r) => r.enabled && r.action === "add" && r.add.mode === "restart");
  const submit = (rule, row) => {
    const symbol = row.symbol,
      amount = Math.abs(row.allowed),
      pos = book.positions.get(symbol);
    const id = index + "-" + ++env.serial;
    const shares = row.shares ?? (isSell(row.action) ? Math.min(pos.shares, amount / pos.price) : undefined);
    book.place(
      {
        id,
        rule,
        symbol,
        action: row.action,
        amount: shares ? undefined : amount,
        shares,
        originalBudget: row.originalBudget || pos?.originalBudget,
        triggerPrice: row.triggerPrice,
        reason: row.reason,
        restart,
      },
      index
    );
    row.orderId = id;
    env.keys.set(id, row.key);
  };
  for (const g of groups)
    for (const row of g.rows) if (row.allowed && isSell(row.action)) submit(g.rule, row);
  const used = env.guards.length ? exposure(env, book.plans()) : null;
  for (const { rule, rows } of groups) {
    const a = rule.allocation || env.params.defaults;
    const buys = rows.filter((row) => row.allowed > 0 && !isSell(row.action));
    if (!buys.length) continue;
    const available = book.account();
    let free = a.maxStocks == null ? Infinity : Math.max(0, a.maxStocks - available.occupied);
    for (const row of buys) if (row.action === "buy" && free-- <= 0) skip(row, "其他规则已占用剩余名额");
    const sum = round(buys.reduce((s, r) => s + r.allowed, 0));
    if (sum > available.available) {
      // Reconcile add orders and allocations of later rules with already reserved cash.
      const order = a.order;
      if (a.shortage === "priority" && rule.action === "add") {
        if (
          order === "none" ||
          (["rank", "score", "amount"].includes(order) && buys.some((b) => b[order] == null))
        )
          throw Error("加仓资金不足，请明确选择可用的优先顺序");
        buys.sort(
          (x, y) =>
            (order === "rank" ? x.rank - y.rank : order === "code" ? 0 : y[order] - x[order]) ||
            x.symbol.localeCompare(y.symbol)
        );
      }
      let cents = Math.round(available.available * 100),
        need = Math.round(sum * 100);
      for (const row of buys) {
        const request = Math.round(row.allowed * 100);
        if (!request) continue;
        const grant =
          a.shortage === "skip"
            ? 0
            : a.shortage === "priority"
              ? Math.min(cents, request)
              : Math.round((cents * request) / need);
        if (grant < request)
          row.reason +=
            " · 资金不足，" + { scale: "同比缩减", skip: "整批放弃", priority: "按顺序分配" }[a.shortage];
        row.allowed = grant / 100;
        cents -= grant;
        need -= request;
      }
    }
    if (used) reviewBatch(env, used, buys, rule, a);
    for (const row of buys)
      if (row.allowed > 0) {
        if (used) reviewBuy(env, used, row, rule);
        if (row.allowed > 0) submit(rule, row);
      }
  }
}
// An upward band can contribute a target, never a security or a signal.
// Use the first eligible trade rule and keep the other independent plans.
function followTarget(env, groups) {
  const goals = env.guards.filter(
    (t) => t.active && t.execute && t.p.action === "bands" && t.p.effect === "both"
  );
  if (!goals.length) return;
  const goal = goals.sort((a, b) => a.pct - b.pct)[0];
  const room = round(goal.report.limit - env.riskUsed.total);
  if (room <= 0) return;
  const owner = groups.find(
    (g) => ["buy", "adjust"].includes(g.rule.action) && g.checks.some((c) => c.trigger)
  );
  if (!owner) {
    goal.report.detail += " · 尚无买入信号，保留现金";
    return;
  }
  const { rule, checks } = owner;
  const mode = goal.p.buyScope;
  const settings = rule.allocation || env.params.defaults;
  const target = { ...settings, held: mode === "new" ? "before" : "include" };
  const projected = targetRows(env, { ...rule, sellOutside: false }, target, checks, mode).filter(
    (r) => r.chosen && !isSell(r.action) && r.allowed > 0
  );
  const projectedSymbols = new Set(projected.map((r) => r.symbol));
  const original = new Map();
  for (const r of owner.rows) {
    if (isSell(r.action)) continue;
    original.set(r.symbol, r);
    if (r.allowed && !projectedSymbols.has(r.symbol)) skip(r, "「" + goal.name + "」不在本次调仓的买入范围");
  }
  const wanted = projected.reduce((n, r) => n + r.allowed, 0);
  if (wanted <= 0) {
    goal.report.detail += " · 没有符合补仓范围的交易目标";
    return;
  }
  for (const row of projected) {
    const match = original.get(row.symbol);
    if (!match) continue;
    Object.assign(match, row, {
      action: env.book.positions.has(row.symbol) ? "add" : "buy",
      riskSource: true,
      reason: row.reason + " · 「" + goal.name + "」随目标调仓",
    });
  }
  goal.report.detail += " · 按「" + rule.name + "」分配，最多还可新增 " + room + " 元";
}
function refresh(env) {
  env.pending = env.book.plans();
  env.pendingBySymbol = new Map();
  for (const order of env.pending) {
    if (!env.pendingBySymbol.has(order.symbol)) env.pendingBySymbol.set(order.symbol, []);
    env.pendingBySymbol.get(order.symbol).push(order);
  }
  env.account = env.book.account();
}
function recheck(env, groups) {
  for (const plan of env.pending.filter((o) => o.recheck)) {
    const group = groups.find((g) => g.rule.id === plan.ruleId);
    const stillActive = group.checks.some(
      (c) => c.met === true && (group.rule.target !== "self" || c.symbol === plan.symbol)
    );
    if (!stillActive) {
      env.book.cancel(plan.id, "「" + plan.rule + "」延期复核未通过，撤销未成交部分");
      group.checks.push({
        ...candidate(env, plan.symbol),
        rule: plan.rule,
        action: plan.action,
        orderId: plan.id,
        reason: "复核未通过，撤销未成交部分",
        trigger: false,
      });
    }
  }
}
function dayPlan(env, touches) {
  const interval = touches !== undefined;
  if (!interval) env.serial = 0;
  env.day = env.market.days[env.index];
  env.book.mark(env.index);
  env.today = env.selection(env.index);
  refresh(env);
  const groups = env.params.rules
    .filter((r) => r.enabled && (!interval || r.time !== "intraday"))
    .map((rule) => ({ rule, checks: checkSignals(env, rule) }));
  const observed = interval ? touches.concat(groups) : groups;
  recheck(env, observed);
  refresh(env);
  const hasClose =
    interval && (groups.some((g) => g.rule.time === "close") || env.pending.some((o) => o.time === "close"));
  const stopGuards = hasClose
    ? env.risks
        .filter((r) => r.p.trigger === "metric" && r.p.metric === "filledStops")
        .map((r) => ({ ...r, states: new Map([["", { ...r.states.get("") }]]) }))
    : [];
  beginRisk(env, observed);
  refresh(env);
  if (hasClose) settleClose(env, groups, stopGuards);
  else {
    for (const g of groups) g.rows = requests(env, g.rule, g.checks);
    followTarget(env, groups);
    merge(env, groups);
  }
  const swaps = planSwaps(env, groups, (pair) => reviewPair(env, pair));
  return (interval ? touches.concat(groups) : groups)
    .flatMap((g) => g.rows.map((r) => (interval ? { ...r, time: g.rule.time } : r)))
    .concat(swaps.map((r) => (interval ? { ...r, time: "next" } : r)))
    .map(({ key, ...row }) => ({ requested: 0, allowed: 0, ...row }));
}
function environment(market, body, interval = false, saved) {
  const { item, selector, day } = body;
  if (item.params?.profile) throw Error("原版单股满仓请在回测与复盘中查看逐日交易");
  validateTrade(item.params);
  compatible(item.params, selector);
  const start = market.days.indexOf(day);
  if (start < 0) throw Error("起始日期没有行情");
  const book = createLedger(market, body, start, interval, saved?.book);
  const stocks = new Map(market.stocks.map((s) => [s.market + s.code, s]));
  return {
    market,
    params: item.params,
    risks: prepareRisks(body.risks, item.params, selector),
    stocks,
    start,
    index: start,
    book,
    selection: selectorFor(
      market,
      selector,
      item.params.rules.filter((r) => r.enabled)
    ),
    counts: saved?.counts ?? new Map(),
    counted: saved?.counted ?? new Set(),
    keys: saved?.keys ?? new Map(),
    tracks: saved?.tracks ?? new Map(),
    ...compileInputs(item.params),
  };
}
function countFills(env, fills) {
  for (const f of fills) {
    const key = env.keys.get(f.id),
      event = key + "@" + f.id.split("-")[0];
    if (f.first && key && !env.counted.has(event)) {
      env.counts.set(key, (env.counts.get(key) || 0) + 1);
      env.counted.add(event);
    }
  }
}
function snapshot(env, rows, closedStart, timeline = []) {
  const { book, fills } = env;
  const summary = { requested: 0, limited: 0, allowed: 0, sell: 0 };
  for (const r of rows) {
    if (isSell(r.action)) {
      summary.sell += Math.abs(r.allowed || 0);
      continue;
    }
    if (r.action !== "buy" && r.action !== "add") continue;
    summary.requested += r.requested || 0;
    summary.limited += r.limited ?? r.allowed ?? 0;
    summary.allowed += r.allowed || 0;
  }
  for (const k in summary) summary[k] = round(summary[k]);
  const plans = book.plans(),
    account = book.account();
  const selected = env.today.incomplete ? null : env.today.bySymbol.size;
  const positions = held(book).map((symbol) => {
    const { orders, cash, reserved, available, ...p } = book.positions.get(symbol);
    return { ...p, symbol };
  });
  timeline.push({
    day: env.day,
    selected,
    planned: plans.length,
    filled: fills.length,
    ...account,
  });
  return {
    day: env.day,
    nextDay: env.market.days[env.index + 1] || null,
    selected,
    warning: env.today.warning,
    riskReports: env.guards.map((t) => t.report),
    summary,
    ...account,
    positions,
    plans,
    rows,
    fills,
    closed: book.closed.slice(closedStart),
    timeline: timeline.slice(),
  };
}
function runner(market, body) {
  const env = environment(market, body),
    { book } = env,
    timeline = [];
  return function step(command) {
    const closedStart = book.closed.length;
    let fills = [];
    if (command) {
      if (env.index + 1 >= market.days.length) throw Error("没有下一交易日行情");
      fills = book.advance(env.index, command, openingReview(env));
      countFills(env, fills);
      env.index++;
    }
    env.fills = fills;
    return snapshot(env, dayPlan(env), closedStart, timeline);
  };
}

// The historical clock executes each order only on its actual trading day.
// At no point does the last step need tomorrow's quotes.
function execute(env, index, phase, review) {
  const fills = env.book.settlePhase(index, phase, env.execution ?? {}, review);
  countFills(env, fills);
  env.fills.push(...fills);
}
function intraday(env, rules) {
  if (!rules.length) return [];
  env.book.startDay(env.index);
  refresh(env);
  // Only holdings with fixed, independent price triggers can use this phase.
  // No current-day selection or closing guard is available to these rules.
  const empty = { bySymbol: new Map(), unknown: new Set(), incomplete: true };
  const observation = { ...env, today: empty, selection: () => empty, guards: [], intraday: true };
  const groups = rules.map((rule) => {
    const checks = checkSignals(observation, rule);
    return { rule, checks, rows: requests(observation, rule, checks), intraday: true };
  });
  merge(observation, groups, "intraday");
  env.serial = observation.serial;
  execute(env, env.index, "intraday");
  return groups;
}
// A close fill can change the daily count only after the auction. Recompute
// just that metric from its original state, without ticking other guards or
// undoing earlier buys. Revised decisions apply to outstanding/future plans.
function reviewClosingStops(env, stopGuards) {
  if (!stopGuards.length || !env.fills.some((f) => f.time === "close" && f.first && f.stopLoss)) return;
  const updated = { ...env, risks: stopGuards };
  beginRisk(updated, []);
  for (const [i, guard] of stopGuards.entries()) {
    const index = env.risks.findIndex((r) => r.id === guard.id);
    env.risks[index] = guard;
    const tick = updated.guards[i];
    tick.report.detail += " · 计入收盘成交后复核，已成交部分不变";
    env.guards[index] = tick;
  }
  env.maxStocks = Math.min(
    ...env.guards.filter((t) => t.active && t.p.action === "count").map((t) => t.p.maxCount)
  );
  refresh(env);
}
function settleClose(env, groups, stopGuards) {
  const close = groups.filter((g) => g.rule.time === "close");
  const next = groups.filter((g) => g.rule.time === "next");
  const owner = groups.find(
    (g) => ["buy", "adjust"].includes(g.rule.action) && g.checks.some((c) => c.trigger)
  );
  // All checks and risk transitions above use one snapshot. Resolve only
  // close orders now, then size tomorrow's intents using the actual balances.
  env.beforeClose = new Map(env.book.positions);
  for (const g of close) g.rows = requests(env, g.rule, g.checks);
  if (owner && close.includes(owner)) followTarget(env, close);
  merge(env, close, "close");
  execute(env, env.index, "close");
  refresh(env);
  reviewClosingStops(env, stopGuards);
  if (env.guards.length) env.riskUsed = exposure(env, env.pending);
  for (const g of next) g.rows = requests(env, g.rule, g.checks);
  if (!owner || next.includes(owner)) followTarget(env, next);
  merge(env, next, "next");
  env.beforeClose = null;
  for (const g of next) if (!groups.includes(g)) groups.push(g);
}
// Verify the cash ledger and the reservation ledger independently. A released
// reservation changes available cash, never the account's total cash.
function reconcile(opening, result, allocated) {
  const dividends = result.equity.reduce((n, e) => round(n + e.cash), 0);
  let spent = 0,
    proceeds = 0,
    released = 0;
  for (const f of result.fills) {
    if (f.buy) spent = round(spent + f.amount);
    else proceeds = round(proceeds + f.amount);
  }
  for (const order of result.closed) if (order.buy) released = round(released + order.released);
  if (
    round(opening.cash + dividends + proceeds - spent) !== result.cash ||
    round(opening.reserved + allocated - spent - released) !== result.reserved ||
    round(result.cash - result.reserved) !== result.available
  )
    throw Error(result.day + " 资金与委托未能对账，已停止本次回测");
  return {
    cash: opening.cash,
    reserved: opening.reserved,
    allocated,
    spent,
    proceeds,
    released,
    ...(dividends ? { dividends } : {}),
  };
}
function intervalRunner(market, body, saved) {
  if (require("./dip-profile").isDip(body.item.params))
    return require("./dip-trading").dipRunner(market, body, saved, { snapshot, reconcile });
  const env = environment(market, body, true, saved);
  const intradayRules = env.params.rules.filter((r) => r.enabled && r.time === "intraday");
  const end = body.end == null ? market.days.length - 1 : market.days.indexOf(body.end);
  if (end < env.start) throw Error("结束日期无效或早于起始日期");
  if (saved) {
    // The next auction uses yesterday's decisions. Observing the guards
    // again would advance their release windows and could double a stop.
    env.index = saved.index;
    env.day = market.days[env.index];
    env.sectors = new Map();
    env.guards = env.risks.map((risk, i) => {
      const guard = saved.guards[i];
      if (guard?.id !== risk.id) throw Error("风控组合与模拟账户记录不一致");
      risk.states = guard.states;
      return { ...guard.decision, name: risk.name, p: risk.p };
    });
  }
  let index = saved ? env.index + 1 : env.start;
  // Deterministic fill scenarios are for ledger checks only. Historical
  // backtests always call step() without injecting preview controls.
  function step(command = {}) {
    if (index > end) throw Error("区间已结束，没有下一交易日行情");
    env.execution = command;
    const opening = env.book.account();
    const closedStart = env.book.closed.length;
    env.fills = [];
    env.serial = 0;
    // Opening review uses the preceding close's active risk decisions.
    const equity = index > env.start ? env.book.equity(index) : [];
    if (index > env.start) {
      env.book.markOpen(index);
      execute(env, index, "next", openingReview(env));
    }
    env.index = index++;
    env.day = market.days[env.index];
    const touches = intraday(env, intradayRules);
    const result = snapshot(env, dayPlan(env, touches), closedStart);
    result.equity = equity;
    result.candidates = Array.from(env.today.bySymbol.values());
    result.cashFlow = reconcile(opening, result, env.book.newReservations);
    // The external daily record owns terminal orders. Only pending plans
    // can still produce a first fill for an earlier signal.
    env.book.finishDay();
    const keys = new Map(),
      counted = new Set();
    for (const { id } of result.plans) {
      const key = env.keys.get(id);
      if (!key) continue;
      keys.set(id, key);
      const event = key + "@" + id.split("-")[0];
      if (env.counted.has(event)) counted.add(event);
    }
    env.keys = keys;
    env.counted = counted;
    return result;
  }
  step.checkpoint = () => {
    const { index, counts, counted, keys, tracks } = env;
    const guards = env.risks.map(({ id, states }, i) => {
      const { active, entered, missing, pct, bySymbol } = env.guards[i];
      return { id, states, decision: { active, entered, missing, pct, bySymbol } };
    });
    return { index, book: env.book.checkpoint(), counts, counted, keys, tracks, guards };
  };
  return step;
}
// The browser keeps only initial inputs and per-day decisions. After a restart
// these can be replayed without writing positions or orders to the strategy file.
let active;
function comparePlans(market, body, alternate) {
  const left = runner(market, body),
    right = runner(market, { ...body, risks: alternate });
  const key = (r) => JSON.stringify([r.id, r.params]);
  const a = body.risks || [];
  const diff = (x, y) => x.filter((r) => !y.some((t) => key(t) === key(r)));
  const change = [...diff(a, alternate), ...diff(alternate, a)];
  if (change.length !== 1) throw Error("对比时请只勾选或取消一条风控规则");
  const rule = change[0].name || "未命名风控";
  let primary, other;
  const amounts = (result) =>
    new Map(
      result.rows.filter((r) => r.allowed).map((r) => [r.symbol, [r.action, Math.abs(r.allowed), r.name]])
    );
  for (const command of [null, ...(body.steps || [])]) {
    primary = left(command);
    other = right(command);
    const base = amounts(primary),
      alt = amounts(other);
    const changes = [];
    for (const s of new Set([...base.keys(), ...alt.keys()])) {
      const x = base.get(s),
        y = alt.get(s);
      if (x?.[0] === y?.[0] && x?.[1] === y?.[1]) continue;
      const action = { buy: "建仓", add: "加仓", sell: "清仓", reduce: "减仓" };
      const format = (r) => (r ? action[r[0]] + " " + r[1] + " 元" : "不交易");
      changes.push((x || y)[2] + " " + format(x) + " → " + format(y));
    }
    if (changes.length || JSON.stringify(primary.summary) !== JSON.stringify(other.summary)) {
      return {
        rule,
        firstDay: primary.day,
        primary: primary.summary,
        alternate: other.summary,
        details: changes.length
          ? "共 " + changes.length + " 只变化。" + changes.slice(0, 3).join("，")
          : "限额发生变化，其他限制使最终成交计划保持一致",
      };
    }
  }
  return {
    rule,
    firstDay: null,
    primary: primary.summary,
    alternate: other.summary,
    details: "已核对 " + primary.timeline.length + " 个交易日，两组计划一致",
  };
}
function preview(market, body) {
  const { steps = [], compareRisks, ...input } = body;
  if (!Array.isArray(steps) || steps.some((s) => !s || typeof s !== "object")) throw Error("逐日记录无效");
  if (compareRisks !== undefined) return { comparison: comparePlans(market, body, compareRisks) };
  const key = JSON.stringify(input);
  const same =
    active &&
    active.market === market &&
    active.key === key &&
    active.commands.length <= steps.length &&
    active.commands.every((c, i) => c === JSON.stringify(steps[i]));
  try {
    if (!same) {
      const step = runner(market, input);
      active = { market, key, step, commands: [], result: step() };
    }
    for (let i = active.commands.length; i < steps.length; i++) {
      active.result = active.step(steps[i]);
      active.commands.push(JSON.stringify(steps[i]));
    }
    return active.result;
  } catch (err) {
    active = undefined;
    throw err;
  }
}
module.exports = { preview, runner, dayPlan, intervalRunner };
