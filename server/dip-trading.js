"use strict";

// The original single-stock method has a signal-day price ceiling and
// cumulative sales against the *original* lot, not a fraction of the balance.
// Reuse the regular order book, cash reconciler, daily reporting and resume path.
const { createLedger } = require("./trade-ledger");
const { dipSignals } = require("./dip-signals");
const { checkDip } = require("./dip-profile");
const flagged = (b) => b?.risk || /ST|退/i.test((b?.name || "").normalize("NFKC").replace(/\s/g, ""));
const symbolOf = (code) => (code.startsWith("6") ? "SH" : "SZ") + code;
const withBonus = (n, b) => n + Math.floor((n * b) / 10 + 1e-9);
const reduction = (shares, sold, tier) =>
  Math.max(0, 100 * Math.floor(((shares + sold) * tier) / 300) - sold);
const percent = (value) => (value * 100).toFixed(2) + "%";

function execution(plan, bar, quote, leader) {
  if (!(bar.limitDown > 0 && bar.limitUp > bar.limitDown)) return { error: "缺少有效涨跌停价" };
  if (plan.buy) {
    if (!leader || symbolOf(leader.code) !== plan.symbol) throw Error("待买委托与前一交易日首名不一致");
    if (!bar.name || flagged(bar)) return { error: "名称未知或处于风险警示期，不买入" };
    if (bar.special || bar.dividend || bar.bonus) return { error: "公司行动日不买入" };
    if (bar.open > leader.cap) return { error: `开盘 ${bar.open} 元高于上限 ${leader.cap} 元，不递补` };
  }
  const cents = Math.round(quote.price * 100);
  const deviation = Math.ceil(cents / 1000);
  return { price: (cents + (plan.buy ? deviation : -deviation)) / 100, label: quote.label };
}

function exitSignal(state, position, bars) {
  const last = bars.at(-1);
  if (position.missing || !last || last.suspended) return { reason: "停牌或缺少收盘价，保留原计划" };
  const { close } = last;
  const { firstPrice: base, highestPrice: high } = position;
  const tier = close >= base * 1.1 - 1e-10 ? 2 : close >= base * 1.05 - 1e-10 ? 1 : 0;
  if (tier) state.active = true;
  const ma =
    bars.length === 60 && bars.every((b) => !b.suspended && b.close > 0 && b.factor > 0)
      ? bars.reduce((s, b) => s + b.close * b.factor, 0) / 60 / last.factor
      : null;
  state.ma60 = ma;
  if (state.active && ma !== null && close >= ma - 1e-10) state.above = true;
  if (close < state.stop - 1e-10)
    return { id: "support", reason: `收盘 ${close} 元低于固定止损线 ${state.stop.toFixed(4)} 元` };
  if (state.above && ma !== null && close <= ma + 1e-10)
    return { id: "ma60", reason: `盈利保护已启动，收盘 ${close} 元回到 60 日均线 ${ma.toFixed(4)} 元或以下` };
  if (state.active && close <= high * 0.92 + 1e-10)
    return {
      id: "trail",
      reason: `收盘 ${close} 元，较持仓最高价 ${high.toFixed(2)} 元回落 ${percent(1 - close / high)}`,
    };
  const shares = reduction(position.shares, state.sold, tier);
  if (shares)
    return {
      id: "tiers",
      tier,
      shares,
      reason: `收盘较买入开盘参考价 ${base.toFixed(4)} 元上涨 ${percent(close / base - 1)}，目标累计卖出原仓的 ${tier}/3，已卖 ${state.sold} 股，本次再卖 ${shares} 股`,
    };
  return {
    reason: `收盘 ${close} 元，止损线 ${state.stop.toFixed(4)} 元，${state.active ? "盈利保护已启动" : "收盘涨幅尚未达到 5%"}，继续持有`,
  };
}

function dipRunner(market, body, saved, { snapshot, reconcile }, getSignals = dipSignals) {
  const { days } = market;
  const { item, selector } = body;
  checkDip(item.params, selector);
  const rules = new Map(item.params.rules.map((r) => [r.id, r]));
  const start = days.indexOf(body.day),
    end = days.indexOf(body.end);
  let index = saved?.index ?? start - 1;
  const signal = getSignals(market, days[index], body.end);
  if (saved && saved.indexDigest !== signal.digest(days[index]))
    throw Error("沪深 300 历史行情已改变，请重新回测");
  const stocks = new Map(market.stocks.map((s) => [s.market + s.code, s]));
  let holding = saved?.holding || null,
    leader = saved?.leader || null;
  const model = {
    dividendShare: 0.8,
    cumulativeLots: true,
    execution: (p, b, q) => execution(p, b, q, leader),
    fees: (fees, date) => ({
      ...fees,
      transfer: date < "2022-04-29" ? 2 : 1,
      stamp: date < "2023-08-28" ? 100 : 50,
    }),
    saleAfterBonus: (order, shares, bonus) =>
      order.action === "sell"
        ? shares
        : reduction(shares, withBonus(holding.sold, bonus), holding.pendingTier),
  };
  // Start the book one session early to accept the previous close's signal.
  // It has no carried assets, historical orders or profit at this point.
  const book = createLedger(market, body, start - 1, true, saved?.book, model);
  function place(id, target, reason, options = {}) {
    const rule = rules.get(id);
    return book.place(
      {
        id: index + "-" + id + "-" + target.symbol,
        rule,
        action: rule.action,
        symbol: target.symbol,
        reason,
        ...options,
      },
      index
    );
  }
  function decision(id, target, reason, order, requested = 0) {
    const rule = rules.get(id);
    const value = order ? (order.buy ? order.remaining : -order.remaining * target.price) : 0;
    const allowed = Math.round(value * 100) / 100;
    return {
      symbol: target?.symbol || "",
      name: target?.name || "",
      marketValue: target?.marketValue,
      action: rule.action,
      rule: rule.name,
      ruleId: id,
      time: rule.time,
      trigger: !!order,
      met: !!order,
      requested: requested || allowed,
      limited: allowed,
      allowed,
      reason,
      orderId: order?.id,
      shares: order && !order.buy ? order.remaining : undefined,
    };
  }
  function considerBuy(s) {
    leader = s.top;
    if (!leader) return decision("leader", null, "本日没有入选股票");
    const target = { ...leader, symbol: symbolOf(leader.code) };
    if (book.positions.size) return decision("leader", target, "已有持仓，减仓回款保留至整笔清仓");
    const amount = book.account().available;
    if (s.paused)
      return decision("market", target, "三项大盘暂停条件同时满足，下一交易日不新开仓", null, amount);
    if (amount <= 0) return decision("leader", target, "无可用资金");
    const reason = `${s.date} 排名第 1，次日开盘不高于 ${leader.cap.toFixed(2)} 元，超限不递补`;
    return decision(
      "leader",
      target,
      reason,
      place("leader", target, reason, { amount, originalBudget: amount })
    );
  }
  function considerSale(p) {
    const bars = market.bars(stocks.get(p.symbol), days[index], 60);
    const outcome = exitSignal(holding, p, bars);
    const pending = book.plans()[0];
    if (pending) {
      if (pending.action === "sell" || !outcome.id || outcome.id === "tiers")
        return decision(pending.ruleId, p, "继续等待原卖单成交，" + pending.reason);
      book.cancel(pending.id, "清仓优先，撤销原减仓计划");
    }
    if (!outcome.id) return decision("support", p, outcome.reason);
    const { id, reason, tier, shares } = outcome;
    holding.pendingTier = tier || 0;
    return decision(id, p, reason, place(id, p, reason, { shares: shares ?? p.shares }));
  }
  function step() {
    if (index >= end) throw Error("已完成回测区间");
    const opening = book.account();
    if (index === start - 1) considerBuy(signal(days[index]));
    const day = days[++index];
    const equity = book.equity(index);
    for (const e of equity) {
      const p = book.positions.get(e.symbol);
      holding.stop *= p.firstPrice / holding.base;
      holding.base = p.firstPrice;
      holding.sold = withBonus(holding.sold, e.bonus);
    }
    book.markOpen(index);
    for (const p of book.positions.values()) {
      const bar = market.bars(stocks.get(p.symbol), day, 1).at(-1);
      const pending = book.plans()[0];
      if (bar?.date === day && flagged(bar) && pending?.action !== "sell") {
        if (pending) book.cancel(pending.id, "风险警示，撤销原减仓计划");
        place("risk-status", p, "已进入风险警示期，首个可卖开盘清仓", { shares: p.shares, atOpen: true });
      }
    }
    const fills = book.settlePhase(index, "next");
    for (const f of fills) {
      if (f.buy) {
        const p = book.positions.get(f.symbol);
        p.firstPrice = p.highestPrice = f.referencePrice;
        holding = {
          base: f.referencePrice,
          stop: leader.stop,
          active: false,
          above: false,
          sold: 0,
          pendingTier: 0,
        };
      } else if (f.remaining) {
        holding.sold += f.shares;
        holding.pendingTier = 0;
      } else holding = null;
    }
    book.mark(index);
    const s = signal(day);
    const rows = [considerBuy(s)];
    for (const p of book.positions.values()) rows.push(considerSale(p));
    const report = {
      name: "大盘暂停开仓",
      active: s.paused,
      detail: `沪深 300 收盘 ${s.indexClose.toFixed(2)}，10 日均线 ${s.indexMA10.toFixed(3)}。基础池 ${s.pool} 只，站上 20 日均线的占比从 ${percent(s.previousBreadth)} 变为 ${percent(s.breadth)}。${s.paused ? "三项同时满足，次日不新开仓。" : "允许次日开仓。"}`,
    };
    const candidates = s.rows.map((r, i) => ({
      symbol: symbolOf(r.code),
      name: r.name,
      score: r.score * 100,
      rank: i + 1,
      amount: r.amount,
      price: r.close,
      summary: `开盘上限 ${r.cap.toFixed(2)} 元，支撑价 ${r.support.toFixed(4)} 元，止损线 ${r.stop.toFixed(4)} 元`,
    }));
    const result = snapshot(
      {
        book,
        market,
        index,
        day,
        fills,
        today: { bySymbol: new Map(candidates.map((c) => [c.symbol, c])) },
        guards: [{ report }],
      },
      rows,
      0
    );
    if (holding) result.positions[0].protection = { ...holding };
    result.equity = equity;
    result.candidates = candidates;
    result.cashFlow = reconcile(opening, result, book.newReservations);
    book.finishDay();
    return result;
  }
  step.checkpoint = () => ({
    index,
    book: book.checkpoint(),
    holding,
    leader,
    indexDigest: signal.digest(days[index]),
  });
  return step;
}

module.exports = { dipRunner, exitSignal, execution, reduction };
