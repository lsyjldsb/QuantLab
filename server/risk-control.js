"use strict";
const { observeRisks, round, who, fmt } = require("./risk-observe");
const isSale = (r) => r.action === "sell" || r.action === "reduce";
const quote = (env, s) => env.book.positions.get(s)?.price || env.today.bySymbol.get(s)?.price;
function sector(env, symbol) {
  if (!env.sectors.has(symbol)) {
    const bar = env.market.bars(env.stocks.get(symbol), env.day, 1).at(-1);
    env.sectors.set(symbol, bar?.date === env.day ? bar.sector?.trim() || null : null);
  }
  return env.sectors.get(symbol);
}
function effect(t, symbol) {
  const status = t.bySymbol ? t.bySymbol.get(symbol) : t;
  if (!status || status.active === null) return t.missing === "skip" ? "skip" : "unknown";
  return status.active ? "active" : "skip";
}
function exposure(env, orders, atOpen = false) {
  const values = new Map();
  const daily = [
    env.fills
      .filter((f) => ["buy", "add"].includes(f.action) && f.day === env.day)
      .reduce((s, f) => s + f.amount, 0),
    0,
  ];
  const occupied = new Set(values.keys());
  const sectors = new Map();
  let total = 0;
  const sectorsEnabled = env.guards.some((t) => ["sector", "sectorCount"].includes(t.p.action));
  function change(symbol, amount) {
    const current = values.get(symbol) ?? 0,
      next = round(current + amount);
    total = round(total + amount);
    if (sectorsEnabled) {
      const name = sector(env, symbol);
      const g = sectors.get(name) || { count: 0, value: 0 };
      g.count += Number(next > 0) - Number(current > 0);
      g.value = round(g.value + amount);
      sectors.set(name, g);
    }
    if (next > 0) {
      values.set(symbol, next);
      occupied.add(symbol);
    } else {
      values.delete(symbol);
      occupied.delete(symbol);
    }
  }
  for (const [s, p] of env.book.positions) {
    let value = p.marketValue;
    if (atOpen) {
      const day = env.market.days[env.index + 1];
      const bar = env.market.bars(env.stocks.get(s), day, 1).at(-1);
      if (bar?.date === day && !bar.suspended && bar.open > 0) value = round(p.shares * bar.open);
    }
    change(s, value);
  }
  function add(s, n, time) {
    change(s, n);
    const k = time === "next" ? 1 : 0;
    daily[k] = round(daily[k] + n);
  }
  for (const o of orders) if (o.buy && !o.conditional) add(o.symbol, o.remaining, o.time);
  return {
    values,
    occupied,
    sectors,
    daily,
    add,
    remove(s) {
      change(s, -(values.get(s) || 0));
    },
    get total() {
      return total;
    },
  };
}
// Keep each guard's contribution separate. A target can be projected twice
// during a rebalance, but this must not duplicate the day's audit entries.
function recordEffect(env, tick, symbol, action, before, after, reason, orderId) {
  const seen = (tick.recorded ??= new Set());
  const key = [symbol, action, before, after, orderId, reason].join("|");
  if (seen.has(key)) return;
  seen.add(key);
  const name =
    env.book.positions.get(symbol)?.name ??
    env.today.bySymbol.get(symbol)?.name ??
    env.stocks.get(symbol)?.name;
  tick.report.effects.push({ symbol, name, action, before, after, reason, orderId });
}
// All percentage ceilings are measured against the same closing assets.
// Refusals are recorded after caps, independently of the order of checkboxes.
function permit(env, used, symbol, amount, time, record = false, openingAssets = null) {
  const caps = [],
    blocks = [];
  const existing = used.occupied.has(symbol);
  let limited = amount;
  for (const tick of env.guards) {
    const { p, report, name } = tick,
      a = p.action;
    const tag = "「" + name + "」";
    const applies = effect(tick, symbol);
    if (applies === "skip" || (a === "pause" && existing) || (a === "noadd" && !existing)) continue;
    const stockInfo = tick.bySymbol?.get(symbol)?.detail;
    const detail = stockInfo ? "（" + stockInfo + "）" : "";
    const note = (amountAfter, reason) => {
      if (record)
        recordEffect(
          env,
          tick,
          symbol,
          record.action ?? (existing ? "add" : "buy"),
          record.eligibility ? null : amount,
          amountAfter,
          reason,
          record.id
        );
    };
    if (applies === "unknown") {
      const reason = tag + "数据不足，暂停本次买入" + detail;
      blocks.push(reason);
      note(0, reason);
      continue;
    }
    const blockCount = blocks.length;
    let room = null,
      why = "";
    const limit = openingAssets == null ? report.limit : round((openingAssets * tick.pct) / 100);
    switch (a) {
      case "block":
      case "pause":
      case "noadd":
        blocks.push(tag + { block: "暂停所有买入", pause: "暂停新建仓", noadd: "禁止加仓" }[a] + detail);
        break;
      case "reduce":
        if (tick.entered) blocks.push(tag + "本次优先减仓");
        break;
      case "total":
      case "bands":
        room = limit - used.total;
        why = "总仓位";
        break;
      case "daily":
        room = limit - used.daily[time === "next" ? 1 : 0];
        why = "当日买入";
        break;
      case "single":
        room = limit - (used.values.get(symbol) || 0);
        why = "单股";
        break;
      case "count":
        if (!existing && used.occupied.size >= p.maxCount)
          blocks.push(tag + "已占用 " + used.occupied.size + " / " + p.maxCount + " 个持股名额");
        break;
      case "sector":
      case "sectorCount": {
        if (a === "sectorCount" && existing) break;
        const industry = sector(env, symbol);
        const uncertain = used.sectors.get(null)?.count > 0;
        if (!industry || (uncertain && tick.missing !== "skip")) {
          const text = !industry ? "缺少当日行业归属" : "持仓或余单有未知行业";
          if (tick.missing !== "skip") blocks.push(tag + text + "，无法核对同业限制");
          if (record) {
            if (!report.detail.includes("缺少行业"))
              report.detail +=
                " · 缺少行业数据，" + (tick.missing === "skip" ? "未知项跳过" : "暂停受影响的买入");
            if (!industry) {
              const label = who(env, symbol);
              const unknown = (tick.unknownIndustries ??= new Set(report.unknown));
              if (!unknown.has(label)) {
                unknown.add(label);
                report.unknown.push(label);
              }
            }
          }
          break;
        }
        const g = used.sectors.get(industry) || { value: 0, count: 0 };
        if (a === "sector") {
          room = limit - g.value;
          why = industry + "行业";
        } else {
          const msg = industry + "已占用 " + g.count + " / " + p.maxCount + " 个名额";
          if (g.count >= p.maxCount) blocks.push(tag + msg);
          else caps.push(tag + msg + "，本次预留 1 个");
        }
        break;
      }
    }
    if (blocks.length > blockCount) note(0, blocks.at(-1));
    if (room != null) {
      room = Math.max(0, round(room));
      if (room < amount) {
        const reason = tag + why + "上限允许买入 " + fmt(room) + " 元" + detail;
        caps.push(reason);
        note(room, reason);
      }
      limited = Math.min(limited, room);
    }
  }
  return { limited, allowed: blocks.length ? 0 : limited, reason: [...caps, ...blocks].join(" · ") };
}
function beginRisk(env, groups) {
  env.sectors = new Map();
  env.guards = observeRisks(env, groups);
  env.maxStocks = undefined;
  for (const t of env.guards) {
    const a = t.p.action;
    if (t.active && a === "count") {
      env.maxStocks = Math.min(env.maxStocks ?? Infinity, t.p.maxCount);
      t.report.detail += " · 最多持有 " + t.p.maxCount + " 只";
    }
    if (t.active && ["sector", "sectorCount"].includes(a)) {
      const hasSector = [...env.book.positions.keys(), ...env.today.bySymbol.keys()].some((s) =>
        sector(env, s)
      );
      if (!hasSector)
        t.report.detail +=
          " · 当日持仓与入选股缺少行业归属，" +
          (t.missing === "skip" ? "跳过未知项" : "暂停受影响的新增买入");
      if (a === "sectorCount") t.report.detail += " · 同业最多 " + t.p.maxCount + " 只";
      const used = new Map();
      for (const s of env.book.positions.keys()) {
        const ind = sector(env, s);
        if (!ind) t.report.unknown.push(who(env, s));
        else used.set(ind, (used.get(ind) || 0) + 1);
      }
      for (const [k, v] of used) t.report.hits.push(k + "已持有 " + v + " 只");
      if (t.report.unknown.length) t.report.detail += " · 已有持仓缺少行业归属";
    }
  }
  // Re-assess remaining reservations before making new ones. Never revoke
  // amounts already filled, and do not turn a revoked plan into a fresh signal.
  const used = exposure(env, []);
  for (const o of env.pending.filter((o) => o.buy)) {
    const result = permit(env, used, o.symbol, o.remaining, o.time, o);
    if (result.allowed < o.remaining) {
      const reason = result.allowed
        ? "余单复核后缩减至 " + fmt(result.allowed) + " 元"
        : "余单复核未通过，撤销未成交部分";
      env.book.resize(o.id, result.allowed, reason + " · " + result.reason);
    }
    if (result.allowed) used.add(o.symbol, result.allowed, o.time);
  }
  for (const t of env.guards) {
    if (t.active && ["total", "bands"].includes(t.p.action)) {
      t.report.rooms = Math.max(0, round(t.report.limit - used.total));
      t.report.detail += " · 扣除持仓和余单后还可新增 " + fmt(t.report.rooms) + " 元";
    }
  }
  env.riskUsed = used;
}
// Spread a shared ceiling across a batch before the per-stock checks.
// A cap on one stock never sends its unused share to another stock.
function reviewBatch(env, used, rows, rule, a) {
  const open = rows.filter((r) => r.allowed > 0 && !used.occupied.has(r.symbol));
  const industryGroups = new Map();
  if (env.guards.some((t) => t.active && ["sector", "sectorCount"].includes(t.p.action))) {
    for (const r of rows) {
      const k = sector(env, r.symbol);
      if (!k || !r.allowed) continue;
      if (!industryGroups.has(k)) industryGroups.set(k, []);
      industryGroups.get(k).push(r);
    }
  }
  const slots = (t, n, subset) => {
    if (a.order === "none" && n > 0 && n < subset.length)
      throw Error("「" + t.name + "」的空余名额不足，请为「" + rule.name + "」设置优先顺序");
  };
  const distribute = (list, room, tick) => {
    if (a.shortage !== "scale" || list.length < 2) return;
    let total = Math.round(list.reduce((n, r) => n + r.allowed, 0) * 100);
    let remaining = Math.round(room * 100);
    if (remaining >= total || remaining <= 0) return;
    for (const r of list) {
      if (!r.allowed) continue;
      const original = Math.round(r.allowed * 100),
        grant = Math.round((remaining * original) / total);
      remaining -= grant;
      total -= original;
      r.allowed = r.limited = grant / 100;
      const why = "「" + tick.name + "」共享额度，按比例缩减至 " + fmt(r.allowed) + " 元";
      if (grant < original) {
        recordEffect(env, tick, r.symbol, r.action, original / 100, r.allowed, why);
        r.reason += " · " + why;
      }
    }
  };
  const active = env.guards.filter((t) => t.active);
  for (const t of active) {
    if (t.p.action === "count") slots(t, t.p.maxCount - used.occupied.size, open);
    if (t.p.action === "sectorCount")
      for (const [k, group] of industryGroups)
        slots(
          t,
          t.p.maxCount - (used.sectors.get(k)?.count || 0),
          group.filter((r) => !used.occupied.has(r.symbol))
        );
  }
  const caps = active
    .filter((t) => ["total", "bands", "daily"].includes(t.p.action))
    .map((t) => ({
      tick: t,
      room: t.report.limit - (t.p.action === "daily" ? used.daily[rule.time === "next" ? 1 : 0] : used.total),
    }))
    .sort((a, b) => a.room - b.room);
  if (caps.length) distribute(rows, caps[0].room, caps[0].tick);
  const tightest = active
    .filter((t) => t.p.action === "sector")
    .sort((a, b) => a.report.limit - b.report.limit)[0];
  if (tightest)
    for (const [k, group] of industryGroups)
      distribute(group, tightest.report.limit - (used.sectors.get(k)?.value || 0), tightest);
}
function reviewBuy(env, used, row, rule) {
  const result = permit(env, used, row.symbol, row.allowed, rule.time, row);
  row.allowed = result.allowed;
  row.limited = result.limited;
  if (result.reason) row.reason += " · " + result.reason;
  if (row.allowed > 0) used.add(row.symbol, row.allowed, rule.time);
}
// Carry yesterday's decisions through the opening auction. Only actual sales,
// cash, and opening quotations may narrow a previously approved budget.
function openingReview(env) {
  if (!env.guards?.length) return;
  let used,
    assets,
    seen = 0;
  return (plan, amount, fills) => {
    if (!used) {
      used = exposure(env, [], true);
      assets = round(used.total + env.book.account().cash);
      seen = fills.length;
    }
    while (seen < fills.length) {
      const fill = fills[seen++];
      if (!isSale(fill)) used.add(fill.symbol, fill.amount, "next");
    }
    return permit(env, used, plan.symbol, amount, "next", false, assets);
  };
}
function reviewPair(env, { incoming, outgoing, amount, pairs }) {
  const used = exposure(
    env,
    env.book.plans().filter((o) => !o.pairId)
  );
  for (const pair of pairs) {
    used.remove(pair.outgoing);
    used.add(pair.incoming, pair.amount, "next");
  }
  used.remove(outgoing);
  return permit(env, used, incoming, amount, "next", true);
}
function canRefill(env, time) {
  const quota = env.guards
    .filter((t) => t.active && t.p.action === "sectorCount")
    .sort((a, b) => a.p.maxCount - b.p.maxCount)[0];
  const slots = new Map();
  return (symbol) => {
    const result = permit(env, env.riskUsed, symbol, 0.01, time, { eligibility: true });
    if (!result.allowed) return result.reason;
    if (!quota) return null;
    const name = sector(env, symbol);
    if (!name) return null;
    const held = slots.get(name) ?? env.riskUsed.sectors.get(name)?.count ?? 0;
    if (held >= quota.p.maxCount) {
      const why = "「" + quota.name + "」" + name + "已占用 " + held + " / " + quota.p.maxCount + " 个名额";
      recordEffect(env, quota, symbol, "buy", null, 0, why);
      return why;
    }
    slots.set(name, held + 1);
    return null;
  };
}
function forcedSales(env, groups) {
  const positions = env.book.positions;
  if (!positions.size) return;
  // Start with the independent sell orders. Cover specific stocks first,
  // then sectors, then portfolio targets. Count each planned sale just once.
  const remaining = new Map([...positions].map(([s, p]) => [s, p.marketValue]));
  const existing = new Map(),
    buys = new Map();
  const deduct = (symbol, n) => remaining.set(symbol, Math.max(0, round(remaining.get(symbol) - n)));
  for (const o of env.book.plans()) if (!o.buy) deduct(o.symbol, o.remaining * quote(env, o.symbol));
  for (const g of groups)
    for (const row of g.rows)
      if (isSale(row) && row.allowed) {
        existing.set(row.symbol, { row, source: g.rule });
        deduct(row.symbol, row.shares ? row.shares * quote(env, row.symbol) : Math.abs(row.allowed));
      } else if (row.allowed) buys.set(row.symbol, row);
  const extra = new Map(),
    all = [...positions.keys()];
  const priority = { single: 0, reduce: 1, sector: 2, total: 3, bands: 3 };
  const controls = env.guards.filter(
    (t) =>
      t.report.active &&
      t.execute &&
      !t.unknown &&
      (t.p.action === "reduce"
        ? t.entered
        : ["trim", "both"].includes(t.p.effect) && Object.hasOwn(priority, t.p.action))
  );
  controls.sort(
    (a, b) => priority[a.p.action] - priority[b.p.action] || a.pct - b.pct || a.name.localeCompare(b.name)
  );
  function cut(t, symbols, limit) {
    const eligible = symbols.filter((s) => remaining.get(s) > 0);
    const total = round(eligible.reduce((n, s) => n + remaining.get(s), 0));
    const before = round(symbols.reduce((n, s) => n + (positions.get(s)?.marketValue ?? 0), 0));
    t.report.before = round((t.report.before ?? 0) + before);
    t.report.covered = round((t.report.covered ?? 0) + Math.max(0, round(before - total)));
    t.report.sell ??= 0;
    let need = round(total - limit);
    if (need <= 0) return;
    const required = need;
    const order = t.p.sellOrder;
    const rank = (s) => {
      const p = positions.get(s);
      return order === "weak" ? p.price / p.firstPrice : -p.marketValue;
    };
    if (order && order !== "proportional") eligible.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    let base = total;
    for (const s of eligible) {
      if (need <= 0) break;
      const mv = remaining.get(s);
      const n = Math.min(mv, need, !order || order === "proportional" ? round((need * mv) / base) : need);
      base = round(base - mv);
      if (!n) continue;
      deduct(s, n);
      need = round(need - n);
      recordEffect(
        env,
        t,
        s,
        remaining.get(s) === 0 ? "sell" : "reduce",
        mv,
        remaining.get(s),
        "待卖市值增加 " + fmt(n) + " 元，预计剩余持仓市值 " + fmt(remaining.get(s)) + " 元"
      );
      const e = extra.get(s) || { n: 0, controls: [] };
      e.n = round(e.n + n);
      e.controls.push(t);
      extra.set(s, e);
    }
    t.report.sell = round(t.report.sell + required - need);
  }
  for (const t of controls) {
    const { action } = t.p;
    if (action === "single")
      for (const s of all) {
        if (effect(t, s) === "active" && !t.bySymbol?.get(s)?.unknown) cut(t, [s], t.report.limit);
      }
    else if (action === "sector") {
      const industries = new Map();
      for (const s of all) {
        const ind = sector(env, s);
        if (!ind) continue;
        if (!industries.has(ind)) industries.set(ind, []);
        industries.get(ind).push(s);
      }
      for (const symbols of industries.values()) cut(t, symbols, t.report.limit);
    } else if (action === "reduce") {
      for (const s of all) {
        // A same-close reduction has already moved us toward the target.
        const base = (env.beforeClose ?? positions).get(s);
        if (base) cut(t, [s], round(base.marketValue * (1 - t.pct / 100)));
      }
    } else cut(t, all, t.report.limit);
    t.report.detail +=
      " · 已扣除同向卖出 " + fmt(t.report.covered || 0) + " 元，需另卖 " + fmt(t.report.sell || 0) + " 元";
  }
  for (const [s, e] of extra) {
    const p = positions.get(s),
      names = e.controls.map((t) => t.name).join("、");
    const left = remaining.get(s),
      { row, source } = existing.get(s) ?? {},
      buy = buys.get(s);
    if (buy) {
      const reason = "「" + names + "」要求减仓，取消反向买入";
      for (const tick of e.controls) recordEffect(env, tick, s, buy.action, buy.allowed, 0, reason);
      buy.allowed = 0;
      buy.riskSource = true;
      buy.reason += " · " + reason;
    }
    // Never let a risk supplement inherit an independent order's stop flag,
    // execution time or carry-over expiry. It must be recalculated each day.
    if (source && source.time === "next" && !source.stopLoss && source.unfilled !== "keep") {
      row.shares = !left
        ? p.shares
        : Math.min(p.shares, (row.shares || Math.abs(row.allowed) / p.price) + e.n / p.price);
      row.allowed = round(row.shares * p.price);
      row.reason += " · 「" + names + "」额外要求卖出 " + fmt(e.n) + " 元";
      row.riskSource = true;
      row.riskExtra = e.n;
      row.action = left ? "reduce" : "sell";
      continue;
    }
    const id = "risk-" + s;
    const reserved = row ? (row.shares ?? Math.abs(row.allowed) / p.price) : 0;
    const room = Math.max(0, p.availableShares - reserved);
    const shares = left ? Math.min(room, e.n / p.price) : room;
    if (!shares) continue;
    const action = shares >= p.shares ? "sell" : "reduce";
    groups.push({
      rule: { id, name: names, time: "next", action, unfilled: "drop" },
      rows: [
        {
          symbol: s,
          name: p.name,
          rule: names,
          key: id,
          action,
          shares,
          riskSource: true,
          riskExtra: e.n,
          trigger: true,
          requested: e.n,
          allowed: e.n,
          reason: "风控「" + names + "」要求额外卖出 " + fmt(e.n) + " 元，按下一交易日开盘执行",
        },
      ],
    });
  }
}
module.exports = {
  beginRisk,
  forcedSales,
  reviewBuy,
  reviewBatch,
  reviewPair,
  canRefill,
  exposure,
  openingReview,
};
