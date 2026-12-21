"use strict";

const qty = (n) => Number(n.toFixed(10));
const money = (n) => Math.round((n + Number.EPSILON * n) * 100) / 100;
const positive = (n) => Number.isFinite(n) && n > 0;

// Snapshot format 1 carries gross cash and bonus shares per TEN shares on
// the ex-date. It has no separate payment date, tax rate or rights terms.
// Only yesterday's holders participate, before any opening trades.
function applyEquity({ positions, pending, store, barFor, days, lotSize, model }, index) {
  const day = days[index];
  const changes = [];
  for (const [symbol, position] of positions) {
    const bar = barFor(symbol, index);
    if (!bar) continue;
    const name = bar.name || position.name;
    function stop(reason) {
      throw Object.assign(Error(`${day} ${name} ${symbol} ${reason}，无法可靠还原持仓权益`), {
        equityStop: true,
        day,
        symbol,
      });
    }
    if (bar.special) stop("涉及配股等特殊公司行为，缺少处理资料");
    const dividend = bar.dividend ?? 0;
    const bonus = bar.bonus ?? 0;
    // A suspended stock need not have a row for yesterday. Compare with
    // its last observable bar, never the first quote after today.
    let previous;
    for (let i = index - 1; i >= Math.max(0, position.firstIndex) && !previous; i--)
      previous = barFor(symbol, i);
    const factors = positive(previous?.factor) && positive(bar.factor);
    const changed = factors && previous.factor !== bar.factor;
    if (dividend === 0 && bonus === 0 && !changed) continue;
    if (
      ![dividend, bonus].every((x) => Number.isFinite(x) && x >= 0) ||
      bar.dividend === null ||
      bar.bonus === null
    )
      stop("缺少有效的分红或送转信息");
    if (!dividend && !bonus) stop("复权因子已变化，但缺少对应的分红或送转信息");

    // Derive the conversion from the last unadjusted quote. The factor can
    // cross-check that conversion, but never supplies a second cash flow.
    const previousPrice = positive(previous?.close) ? previous.close : position.price;
    const multiplier = 1 + bonus / 10;
    const exPrice = (previousPrice - dividend / 10) / multiplier;
    const ratio = exPrice / previousPrice;
    if (!positive(previousPrice) || !positive(exPrice) || !positive(ratio)) stop("无法计算除权参考价");
    if (changed && Math.abs(previous.factor / bar.factor - ratio) > 1e-7) stop("分红送转与复权因子不一致");
    const beforeShares = position.shares;
    const cash = money((beforeShares * dividend * (model?.dividendShare ?? 1)) / 10);
    const bonusShares = (shares) => {
      const amount = qty((shares * bonus) / 10);
      return lotSize === 100 ? Math.floor(amount) : amount;
    };
    const added = bonusShares(beforeShares);
    const shares = qty(beforeShares + added);
    const adjusted = (v) => (v == null ? v : qty(v * ratio));
    const next = {
      ...position,
      shares,
      orders: { ...position.orders },
      remainingSoldShares: qty(position.remainingSoldShares + bonusShares(position.remainingSoldShares)),
      // Signal bases follow the ex-price. The historical cash cost (cost)
      // is unchanged, even when the credited shares include an odd lot.
      price: adjusted(position.price),
      firstPrice: adjusted(position.firstPrice),
      averagePrice: adjusted(position.averagePrice),
      highestPrice: adjusted(position.highestPrice),
      priorHigh: adjusted(position.priorHigh),
      highBeforeOpen: adjusted(position.highBeforeOpen),
      priorAverage: adjusted(position.priorAverage),
    };
    next.marketValue = money(next.price * shares);
    next.sellable = shares;
    const orders = [];
    let reserved = 0;
    for (const order of Object.values(next.orders)) {
      if (order.buy || !order.remaining) continue;
      // A prior partial sale remains a historical fill. Only the unfilled
      // quantity participates, and a full liquidation includes odd shares.
      const before = order.remaining;
      const after =
        added && model?.saleAfterBonus
          ? model.saleAfterBonus(order, shares, bonus)
          : added
            ? Math.min(qty(shares - reserved), qty((before / beforeShares) * shares))
            : before;
      reserved = qty(reserved + after);
      next.orders[order.id] = {
        ...order,
        size: qty(order.filled + order.released + after),
        remaining: after,
      };
      orders.push({ id: order.id, before, after });
    }
    next.reservedShares = reserved;
    next.availableShares = qty(shares - reserved);
    const parts = [];
    if (dividend)
      parts.push(
        `每 10 股分红 ${dividend} 元，${model?.dividendShare < 1 ? "税后" : "税前"}计入现金 ${cash.toFixed(2)} 元`
      );
    if (bonus) parts.push(`每 10 股送转 ${bonus} 股，增加 ${added} 股，现持 ${shares} 股`);
    if (added !== qty((beforeShares * bonus) / 10)) parts.push("送转不足 1 股的部分向下取整");
    if (bar.suspended) parts.push("停牌期间按除权参考价估值");
    for (const o of orders) if (o.after !== o.before) parts.push(`待卖 ${o.before} 股调整为 ${o.after} 股`);
    const reason = `${name} ${symbol} 按除权日开盘前到账估算，${parts.join("，")}`;
    const event = { day, symbol, name, beforeShares, shares, dividend, bonus, cash, added, reason, orders };
    changes.push({ event, next, adjusted });
  }

  // Validate the entire date first. An unsupported action on a second
  // holding must not leave the first one partially adjusted on retry.
  for (const { event, next, adjusted } of changes) {
    for (const { id } of event.orders) {
      const plan = pending.get(id);
      if (!plan) continue;
      plan.orderSize ??= positions.get(event.symbol).orders[id].size;
      if (plan.triggerPrice != null) plan.triggerPrice = adjusted(plan.triggerPrice);
    }
    store(event.symbol, next);
  }
  return changes.map(({ event }) => event);
}

module.exports = { applyEquity };
