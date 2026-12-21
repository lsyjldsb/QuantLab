"use strict";

const { settle } = require("./trade-state");
const { buyingPower, quoteFill } = require("./trade-fees");
const { applyEquity } = require("./trade-equity");
const yuan = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const qty = (v) => Number(v.toFixed(10));
const positive = (v) => Number.isFinite(v) && v > 0;
function check(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 400 });
}

function execution(plan, bar) {
  if (!bar) return { error: "当日无行情" };
  if (bar.suspended) return { error: "当日停牌" };
  const open = plan.time === "next";
  let price = open ? bar.open : bar.close;
  let label = open ? "开盘" : "收盘估算";
  if (plan.time === "intraday") {
    const trigger = plan.triggerPrice;
    if (![bar.open, bar.high, bar.low, trigger].every(positive)) return { error: "缺少盘中触发价或日线数据" };
    const past = plan.below ? bar.open <= trigger : bar.open >= trigger;
    if (!past && (trigger < bar.low || trigger > bar.high)) return { error: "未触及盘中触发价" };
    price = past ? bar.open : trigger;
    label = past ? "开盘已越过触发价，按开盘估算" : "盘中触价估算";
  }
  if (!positive(price)) return { error: "缺少有效成交价格" };
  if (plan.buy && positive(bar.limitUp) && price >= bar.limitUp) return { error: "触及涨停，未买入" };
  if (!plan.buy && positive(bar.limitDown) && price <= bar.limitDown) return { error: "触及跌停，未卖出" };
  return { price, label };
}

// One account for a replay or a continuous simulation. Money is shared across securities.
// Reservations are part of cash, never extra buying power. By default quantities
// may be fractional. A preview can instead round buys down to lots of 100.
function createLedger(market, opening, startIndex, interval = false, saved, model) {
  const { days } = market;
  const lotSize = opening.lotSize ?? 1;
  check(lotSize === 1 || lotSize === 100, "买入单位仅支持按金额估算或每手 100 股");
  const stocks = new Map(market.stocks.map((stock) => [stock.market + stock.code, stock]));
  const ledgers = saved?.ledgers ?? new Map(),
    positions = saved?.positions ?? new Map(),
    locked = new Map(),
    pending = saved?.pending ?? new Map(),
    changed = new Set(),
    waiting = saved?.waiting ?? new Map(),
    closed = [];
  let cash = saved?.cash ?? yuan(opening.cash),
    marketValue = saved?.marketValue ?? 0,
    newReservations = 0,
    reserved = saved?.reserved ?? 0,
    initial = opening.initial;
  let lastMark = saved?.lastMark ?? startIndex - 1,
    lastAdvance = startIndex - 1;
  check(days[startIndex], "请选择有效起始日");
  check(Number.isFinite(opening.cash) && opening.cash >= 0, "请填写有效账户现金");
  check(opening.positions == null || Array.isArray(opening.positions), "初始持仓格式无效");
  check(initial == null || positive(initial), "请填写初始本金");
  // A plan issued on the last available session did not yet know its
  // execution date. Bind that date only on the resumed copy of the order.
  if (saved) {
    check(interval && !opening.positions, "只能从已结算的模拟账户继续");
    for (const plan of pending.values()) plan.plannedDay ??= days[plan.due] ?? null;
    for (const plan of waiting.values()) {
      plan.plannedDay ??= days[plan.due] ?? null;
      plan.when = plan.plannedDay ?? "下一交易日";
    }
  }

  function barFor(symbol, index) {
    const stock = stocks.get(symbol);
    check(stock, "本地行情没有这只股票 " + symbol);
    const last = market.bars(stock, days[index], 1).at(-1);
    return last?.date === days[index] ? last : null;
  }

  function store(symbol, s) {
    marketValue = yuan(marketValue - (ledgers.get(symbol)?.marketValue || 0) + s.marketValue);
    ledgers.set(symbol, s);
    if (s.shares > 0) positions.set(symbol, s);
    else positions.delete(symbol);
    return s;
  }
  let equityIndex = saved?.equityIndex ?? startIndex;
  function equity(index) {
    if (index <= equityIndex || !days[index]) return [];
    const events = applyEquity({ positions, pending, store, barFor, days, lotSize, model }, index);
    for (const event of events) cash = yuan(cash + event.cash);
    equityIndex = index;
    return events;
  }
  // Give each single-security ledger exactly its own reservation plus
  // account-wide unreserved cash. Only a fill changes the cash balance.
  function apply(symbol, event) {
    if (interval && event.type !== "mark") changed.add(symbol);
    const before = ledgers.get(symbol);
    const localCash = yuan(cash - reserved + before.reserved);
    const s = settle({ ...before, cash: localCash, available: yuan(cash - reserved) }, event);
    if (before.shares && s.shares && before.highestPrice == null) s.highestPrice = null;
    cash = yuan(cash + (s.cash - localCash));
    if (interval && s.reserved > before.reserved)
      newReservations = yuan(newReservations + (s.reserved - before.reserved));
    reserved = yuan(reserved + (s.reserved - before.reserved));
    return store(symbol, s);
  }

  function startingHigh(p, age) {
    if (p.highestPrice != null) return p.highestPrice;
    if (age === 1) return p.firstPrice;
    const first = startIndex - age + 1;
    if (first < 0) return null;
    // Initial holdings may predate the preview. Rebuild their high only
    // through yesterday, and only with a complete set of historical dates.
    const prior = market.bars(stocks.get(p.symbol), days[startIndex - 1], age - 1).slice(1 - age);
    if (prior.length !== age - 1) return null;
    let high = p.firstPrice;
    for (let k = 0; k < prior.length; k++) {
      const bar = prior[k];
      if (bar.date !== days[first + k]) return null;
      if (bar.suspended) continue;
      if (!positive(bar.high)) return null;
      high = Math.max(high, bar.high);
    }
    return high;
  }

  for (const p of opening.positions ?? []) {
    check(p && typeof p === "object", "初始持仓格式无效");
    const { symbol, shares, firstPrice } = p;
    check(!positions.has(symbol), "请合并同一股票的初始持仓");
    check(positive(shares) && positive(firstPrice), "请填写持股数量和首次成交价");
    check(p.days == null || (Number.isSafeInteger(p.days) && p.days >= 1), "持有天数应为正整数");
    const bar = barFor(symbol, startIndex);
    const price = p.averagePrice ?? firstPrice;
    const age = p.days ?? 2;
    const priorHigh = startingHigh(p, age);
    check(positive(price) && (priorHigh == null || positive(priorHigh)), "持仓均价、最高价应大于零");
    const s = settle(null, {
      ...p,
      type: "init",
      cash,
      price,
      firstIndex: startIndex - age + 1,
      highestPrice: priorHigh,
    });
    store(symbol, {
      ...s,
      symbol,
      name: bar?.name || stocks.get(symbol).name,
      priorHigh,
      highestPrice: priorHigh,
      days: age,
    });
    if (age === 1) locked.set(symbol, { index: startIndex, shares: s.shares });
  }
  if (initial == null) {
    initial = yuan(cash + Array.from(positions.values()).reduce((sum, p) => sum + p.marketValue, 0));
  }

  function markOpen(index) {
    for (const [symbol, p] of positions) {
      const bar = barFor(symbol, index);
      if (!bar || bar.suspended || !positive(bar.open)) continue;
      const next = apply(symbol, { type: "mark", price: bar.open });
      next.openIndex = index;
      next.highBeforeOpen = p.highestPrice;
      next.priorAverage = p.averagePrice;
      next.priceDay = days[index];
    }
  }

  // Prepare only time and eligibility before evaluating touches. The current
  // day's high and close must not enter the trailing threshold.
  function startDay(index) {
    for (const [symbol, p] of positions) {
      p.days = index - p.firstIndex + 1;
      p.priorHigh = p.openIndex === index ? p.highBeforeOpen : p.highestPrice;
      const lock = locked.get(symbol);
      p.sellable = qty(Math.max(0, p.shares - (lock?.index === index ? lock.shares : 0)));
    }
  }

  function mark(index) {
    if (index <= lastMark) return;
    check(days[index], "选择的交易日缺少行情");
    startDay(index);
    for (const [symbol, p] of positions) {
      const bar = barFor(symbol, index);
      const valid = bar && !bar.suspended && positive(bar.close);
      const next = valid
        ? apply(symbol, { type: "mark", price: bar.close, high: positive(bar.high) ? bar.high : bar.close })
        : p;
      next.missing = !valid;
      if (interval && valid) next.priceDay = days[index];
      if (bar?.name) next.name = bar.name;
    }
    lastMark = index;
  }

  function account() {
    const used = new Set(positions.keys());
    for (const plan of pending.values()) if (plan.buy) used.add(plan.symbol);
    return {
      cash,
      reserved,
      available: yuan(cash - reserved),
      initial,
      assets: yuan(cash + marketValue),
      occupied: used.size,
    };
  }

  // Keep the signal and first execution date immutable as the due date
  // moves. All order quantities use yuan for buys and shares for sales.
  function progress(plan, order, released = 0) {
    return {
      signalDay: plan.day,
      plannedDay: plan.plannedDay,
      orderSize: plan.orderSize ?? order.size,
      orderCommitted: order.size,
      orderReleased: order.released,
      orderFilled: order.filled,
      orderRemaining: order.remaining,
      orderStatus: order.status,
      released,
    };
  }
  function info(plan) {
    const order = ledgers.get(plan.symbol).orders[plan.id];
    return {
      ...plan,
      ...progress(plan, order),
      when: days[plan.due] ?? "下一交易日",
      remaining: order.remaining,
      filled: order.filled,
    };
  }
  function plans() {
    return [...Array.from(pending.values(), info), ...Array.from(waiting.values(), (p) => ({ ...p }))];
  }
  function abandonPair(id, reason) {
    const plan = waiting.get(id);
    if (!plan) return;
    waiting.delete(id);
    closed.push({
      ...plan,
      status: "cancelled",
      orderStatus: "cancelled",
      orderRemaining: 0,
      released: 0,
      reason,
    });
  }
  function cancel(id, reason = "已撤销余单") {
    if (waiting.has(id)) {
      const saleId = waiting.get(id).saleId;
      abandonPair(id, reason);
      cancel(saleId, "配对买入已撤销，取消换出");
      return;
    }
    const plan = pending.get(id);
    if (!plan) return;
    const snapshot = info(plan);
    const order = apply(plan.symbol, { type: "cancel", id }).orders[id];
    pending.delete(id);
    if (plan.pairId && plan.buy) reason += "，原股已经卖出，未用金额保留为现金";
    closed.push({ ...snapshot, ...progress(plan, order, snapshot.remaining), status: "cancelled", reason });
    if (plan.pairId && !plan.buy) abandonPair(plan.pairedBuyId, "原持仓尚未卖完，保留原名额，本次不换入");
  }

  // A tighter guard can narrow an existing approval. Keep the same ID,
  // fill history, first execution date and lifetime for the surviving part.
  function resize(id, remaining, reason) {
    const plan = pending.get(id);
    if (!plan) return;
    check(plan.buy && Number.isFinite(remaining) && remaining >= 0, "请提供有效的待买剩余金额");
    const snapshot = info(plan);
    remaining = yuan(remaining);
    if (remaining >= snapshot.remaining) return;
    if (!remaining) return cancel(id, reason);
    const order = apply(plan.symbol, { type: "resize", id, remaining }).orders[id];
    const released = yuan(snapshot.remaining - remaining);
    closed.push({ ...snapshot, ...progress(plan, order, released), status: "reduced", reason });
    plan.sourceReason ??= plan.reason;
    plan.reason = reason;
  }

  function place(request, index) {
    const { symbol, id, rule, amount, shares, originalBudget, triggerPrice, restart } = request;
    if (ledgers.has(symbol) && Object.hasOwn(ledgers.get(symbol).orders, id)) return;
    check(!pending.has(id), "计划编号重复");
    check(days[index] && index > lastAdvance, "该交易日已结算或不存在");
    const bar = barFor(symbol, index);
    const name = bar?.name || stocks.get(symbol).name;
    let p = ledgers.get(symbol);
    if (!p) p = store(symbol, { ...settle(null, { type: "init", cash }), symbol, name });
    let action = request.action;
    if (action === "adjust")
      action = positive(shares) ? (shares >= p.shares ? "sell" : "reduce") : p.shares ? "add" : "buy";
    const buy = action === "buy" || action === "add";
    const time = rule.time ?? "next";
    const due = index + (time === "next" && !(model && !buy && request.atOpen) ? 1 : 0);
    const keep = rule.unfilled === "keep";
    const life = keep ? rule.validDays : 1;
    check(Number.isInteger(life) && life > 0, "请设置余单有效天数");
    const expires = due + life - 1;
    const condition = rule.steps?.[0]?.conditions?.[0];
    const below = condition?.context === "drawdown" || condition?.op === "<=";
    const entry = {
      id,
      symbol,
      name,
      action,
      buy,
      day: days[index],
      plannedDay: days[due] ?? null,
      orderSize: request.orderSize,
      rule: rule.name,
      ruleId: rule.id,
      time,
      due,
      expires,
      keep,
      recheck: !!rule.recheck,
      reason: request.reason || "",
      ...(request.pairId ? { pairId: request.pairId, counterpart: request.counterpart } : {}),
      ...(request.pairedBuyId ? { pairedBuyId: request.pairedBuyId } : {}),
      ...(rule.stopLoss && !buy ? { stopLoss: true } : {}),
      triggerPrice,
      below,
      buyback:
        action === "add" &&
        rule.action !== "adjust" &&
        rule.action !== "buy" &&
        p.reduced &&
        rule.add?.mode === "buyback",
      valueLimit:
        action === "add" &&
        rule.action !== "adjust" &&
        rule.action !== "buy" &&
        (rule.add?.capCurrent || (p.reduced && rule.add?.mode === "restore"))
          ? p.originalBudget
          : null,
    };
    if (!buy && p.reserved > 0) {
      for (const old of pending.values())
        if (old.symbol === symbol && old.buy) cancel(old.id, "卖出优先，撤销待买计划");
    }
    apply(symbol, { type: "plan", id, action, amount, shares, originalBudget, expires, restart });
    pending.set(id, entry);
    return info(entry);
  }

  // A paired buy is only a conditional instruction. Until the old holding
  // is fully sold it must consume neither another slot nor any cash.
  function placePair({ pairId, outgoing, incoming, amount, reason, maxStocks }, index) {
    const saleId = index + "-" + pairId + "-sell",
      id = index + "-" + pairId + "-buy";
    const offer = positions.get(outgoing),
      stock = stocks.get(incoming);
    check(offer && stock && !positions.has(incoming), "换仓需要一只持有的股票和一只未持有的股票");
    check(positive(amount) && yuan(amount) > 0, "换仓买入计划金额应大于零");
    check(
      !plans().some((p) => p.symbol === outgoing || p.symbol === incoming),
      "该股票已有待执行计划，不能同时换仓"
    );
    const rule = { name: "满仓换股", id: "@swap", time: "next" };
    place(
      {
        id: saleId,
        symbol: outgoing,
        action: "sell",
        rule,
        shares: offer.shares,
        pairId,
        counterpart: incoming,
        pairedBuyId: id,
        reason: reason + "，先卖出全部持股",
      },
      index
    );
    waiting.set(id, {
      id,
      saleId,
      pairId,
      conditional: true,
      counterpart: outgoing,
      rule: rule.name,
      ruleId: rule.id,
      symbol: incoming,
      name: barFor(incoming, index)?.name || stock.name,
      action: "buy",
      buy: true,
      day: days[index],
      signalDay: days[index],
      plannedDay: days[index + 1] ?? null,
      orderSize: yuan(amount),
      orderCommitted: 0,
      orderReleased: 0,
      orderFilled: 0,
      orderRemaining: yuan(amount),
      orderStatus: "conditional",
      released: 0,
      time: "next",
      due: index + 1,
      expires: index + 1,
      when: days[index + 1] ?? "下一交易日",
      remaining: yuan(amount),
      filled: 0,
      maxStocks,
      reason: reason + "，等原股卖完再买入，不提前预留金额",
    });
    return { saleId, buyId: id };
  }

  function defer(plan, reason, cancelRest) {
    const { due, id } = plan;
    plan.lastAttemptReason = reason;
    if (cancelRest || !plan.keep) {
      cancel(id, reason + (cancelRest ? "，撤销余单" : "，按设置跳过余单"));
    } else if (due >= plan.expires) {
      const snapshot = info(plan);
      const order = apply(plan.symbol, { type: "expire", id, index: due + 1 }).orders[id];
      pending.delete(id);
      closed.push({
        ...snapshot,
        status: "expired",
        ...progress(plan, order, snapshot.remaining),
        reason: reason + "，有效期结束",
      });
    } else {
      plan.due++;
      if (plan.time === "intraday") plan.time = "close";
      plan.sourceReason ??= plan.reason;
      plan.reason = reason + "，余单顺延";
    }
  }

  function attempt(plan, options, fills, review) {
    const { id, symbol, due, buy, rule, ruleId, action, time } = plan;
    plan.lastAttemptDay = days[due];
    delete plan.lastAttemptReason;
    const override = Object.hasOwn(options.overrides ?? {}, id) ? options.overrides[id] : null;
    const cancelRest = override?.cancel ?? options.cancel ?? false;
    const pct = override?.pct ?? (override?.cancel ? 0 : (options.pct ?? (cancelRest ? 0 : 100)));
    check(Number.isFinite(pct) && pct >= 0 && pct <= 100, "成交比例应在 0% 至 100% 之间");
    if (!pct) return defer(plan, "未成交", cancelRest);
    const bar = barFor(symbol, due);
    const quote = execution(plan, bar);
    const { price, label, error } = model && !quote.error ? model.execution(plan, bar, quote) : quote;
    if (error) return defer(plan, error, cancelRest);
    const fees = model ? model.fees(opening.fees, days[due]) : opening.fees;
    const position = ledgers.get(symbol);
    const order = position.orders[id];
    const first = order.filled === 0;
    const heldToday = locked.get(symbol);
    const blocked = heldToday?.index === due ? heldToday.shares : 0;
    let gross,
      shares,
      restricted = false,
      reached = "";
    if (buy) {
      let budget = yuan((order.remaining * pct) / 100);
      if (time === "next" && review) {
        const checked = review(plan, budget, fills);
        if (checked.allowed < budget) {
          budget = checked.allowed;
          reached = "开盘复核 · " + checked.reason;
        }
      }
      if (!budget && reached) return cancel(id, reached + "，释放余款");
      gross = buyingPower(fees, order, due, budget);
      const unit = lotSize === 100 ? yuan(price * lotSize) : 0.01;
      const least = quoteFill(fees, order, due, unit).amount;
      const insufficient = (fees?.enabled ? "含佣金" : "") + (lotSize === 100 ? "不足 100 股" : "不足一分");
      if (gross < unit) {
        if (reached || order.remaining < least)
          return cancel(id, (reached ? reached + "，" : "") + "按成交价" + insufficient + "，释放未使用金额");
        return defer(plan, "本次模拟成交比例" + insufficient, cancelRest);
      }
      // A new opening quote can lower the required amount. A higher price
      // cannot authorize spending beyond this order's reserved cash.
      if (plan.buyback && gross >= yuan(position.remainingSoldShares * price)) {
        gross = yuan(position.remainingSoldShares * price);
        reached = "已按成交价买回上次减仓股数";
      }
      if (plan.valueLimit != null) {
        const room = Math.max(0, yuan(plan.valueLimit - yuan(position.shares * price)));
        if (gross >= room) {
          gross = room;
          reached = "按成交价复核，已达到持仓市值上限";
        }
      }
      if (!gross && reached) return cancel(id, reached + "，释放余款");
      shares = Math.min(qty(gross / price), plan.buyback ? position.remainingSoldShares : Infinity);
      if (lotSize === 100) {
        if (reached && shares % lotSize) reached += "，按整手向下取整";
        shares = Math.floor(shares / lotSize) * lotSize;
        if (!shares) return cancel(id, "按持仓限制复核后不足 100 股，释放未使用金额");
        gross = yuan(shares * price);
      }
      // A remaining order may execute on a later day, when the daily
      // minimum applies anew. Never reserve an unusable residual.
      if (!reached && yuan(order.remaining - quoteFill(fees, order, due, gross).amount) < least)
        reached = "剩余金额" + insufficient;
    } else {
      const desired = qty((order.remaining * pct) / 100);
      const sellable = qty(Math.max(0, position.shares - blocked));
      restricted = desired > sellable;
      shares = Math.min(desired, sellable);
      if (!shares && restricted) return defer(plan, "当天买入的股票当日不可卖", cancelRest);
      if (interval && lotSize === 100 && action === "reduce" && !model?.cumulativeLots) {
        shares = Math.floor(shares / lotSize) * lotSize;
        if (!shares) {
          if (order.remaining < lotSize) return cancel(id, "可减仓数量不足 100 股，不自动清仓");
          return defer(
            plan,
            restricted ? "当日可卖股数不足 100 股" : "本次模拟成交比例不足 100 股",
            cancelRest
          );
        }
        if (qty(order.remaining - shares) < lotSize) reached = "剩余减仓数量不足 100 股";
      }
      gross = yuan(shares * price);
    }
    if (!shares || !gross) return defer(plan, "本次折算不足一分", cancelRest);
    const { amount, fee } = quoteFill(fees, order, due, gross);
    if (!buy && amount < -yuan(cash - reserved))
      return defer(plan, "卖出所得和可用现金不足以支付佣金", cancelRest);
    const next = apply(symbol, { type: "fill", id, index: due, fillId: due, gross, shares, price, fees });
    if (time === "next" && next.shares) {
      next.openIndex = due;
      next.highBeforeOpen = position.openIndex === due ? position.highBeforeOpen : position.highestPrice;
      next.priorHigh = next.highBeforeOpen;
    }
    if (buy) locked.set(symbol, { index: due, shares: qty(blocked + shares) });
    if (next.shares) {
      next.days = due - next.firstIndex + 1;
      next.name = bar.name || next.name;
      if (interval) {
        next.sellable = qty(Math.max(0, next.shares - blocked - (buy ? shares : 0)));
        next.priceDay = days[due];
        next.missing = false;
      }
    }
    fills.push({
      id,
      symbol,
      name: next.name,
      day: days[due],
      rule,
      ruleId,
      action,
      buy,
      price,
      ...(model ? { referencePrice: quote.price } : {}),
      gross,
      fee,
      amount,
      shares,
      first,
      ...(interval
        ? {
            time,
            triggerPrice: plan.triggerPrice,
            planReason: plan.sourceReason ?? plan.reason,
          }
        : {}),
      ...(plan.stopLoss ? { stopLoss: true } : {}),
      ...(plan.pairId ? { pairId: plan.pairId, counterpart: plan.counterpart } : {}),
      reason: plan.pairId ? label + " · 换仓配对 " + plan.counterpart : label,
    });
    if (next.orders[id].remaining > 0 && reached)
      cancel(id, reached + (buy ? "，释放余款" : "，释放剩余股数"));
    else if (next.orders[id].remaining > 0)
      defer(plan, restricted ? "当天买入部分不可卖" : "部分成交", cancelRest);
    else pending.delete(id);
    const after = ledgers.get(symbol).orders[id];
    Object.assign(fills.at(-1), progress(plan, after, (buy ? yuan : qty)(after.released - order.released)));
    if (interval)
      Object.assign(fills.at(-1), {
        cash,
        available: yuan(cash - reserved),
        marketValue,
        stockValue: next.marketValue,
        assets: yuan(cash + marketValue),
        remaining: next.shares,
      });
  }

  function completePair(plan, index, options, fills, review) {
    const { id, saleId, pairId, counterpart, symbol, maxStocks } = plan;
    const sold = fills.find((f) => f.id === saleId);
    if (!sold || positions.has(counterpart)) return abandonPair(id, "原持仓尚未卖完，保留原名额，本次不换入");
    const { available, occupied } = account();
    if (occupied >= maxStocks || positions.has(symbol))
      return abandonPair(id, "原股已卖出，换入时没有可用名额，保留现金");
    const amount = Math.min(plan.remaining, available, sold.amount);
    if (amount <= 0) return abandonPair(id, "卖出后可用金额不足，未换入");
    waiting.delete(id);
    const rule = { name: plan.rule, id: plan.ruleId, time: "next" };
    place(
      {
        id,
        symbol,
        action: "buy",
        rule,
        amount,
        pairId,
        orderSize: plan.orderSize,
        counterpart,
        originalBudget: amount,
        reason: "已卖出 " + counterpart + "，到账 " + sold.amount + " 元，本次最多换入 " + amount + " 元",
      },
      index
    );
    attempt(pending.get(id), options, fills, review);
  }

  // Use the actual execution date, including for carried orders. A next-open
  // plan is never attempted as a side effect of settling the signal day.
  function settlePhase(index, time, options = {}, review) {
    const fills = [];
    if (!days[index]) return fills;
    if (time === "next") {
      for (const { id, due } of waiting.values())
        if (due <= index && (options.overrides?.[id]?.cancel || options.cancel))
          cancel(id, "开盘前撤销配对买入");
    }
    const queue = Array.from(pending.values())
      .filter((p) => p.time === time && p.due <= index)
      .sort((a, b) => Number(a.buy) - Number(b.buy));
    for (const p of queue) {
      if (index > p.expires) {
        defer(p, "错过有效期", true);
        continue;
      }
      p.due = index;
      attempt(p, options, fills, review);
    }
    if (time === "next") {
      for (const plan of waiting.values())
        if (plan.due <= index) completePair(plan, index - 1, options, fills, review);
    }
    return fills;
  }

  // The interactive preview advances from one decision to the next.
  function advance(index, options = {}, review) {
    if (index <= lastAdvance) return [];
    check(days[index], "无效交易日");
    const fills = settlePhase(index, "intraday", options);
    fills.push(...settlePhase(index, "close", options));
    equity(index + 1);
    fills.push(...settlePhase(index + 1, "next", options, review));
    lastAdvance = index;
    return fills;
  }
  // Only the forward-only interval clock calls this after copying a day.
  // Interactive replay retains completed IDs for its idempotence checks.
  function finishDay() {
    newReservations = 0;
    for (const symbol of changed) {
      const { orders } = ledgers.get(symbol);
      for (const id in orders) if (!orders[id].remaining) delete orders[id];
    }
    changed.clear();
    closed.length = 0;
  }
  return {
    positions,
    cycle: (symbol) => ledgers.get(symbol)?.cycle ?? 0,
    account,
    equity,
    startDay,
    markOpen,
    mark,
    plans,
    place,
    placePair,
    cancel,
    resize,
    settlePhase,
    advance,
    finishDay,
    // Locks are valid only on the purchase date. Terminal orders and the
    // day's reservation movements already belong to the historical detail.
    checkpoint() {
      return { ledgers, positions, pending, waiting, cash, marketValue, reserved, lastMark, equityIndex };
    },
    get newReservations() {
      return newReservations;
    },
    closed,
  };
}

module.exports = { createLedger };
