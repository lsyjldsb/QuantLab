"use strict";

const name = "满仓换股";
const compareCode = (a, b) => a.symbol.localeCompare(b.symbol);
const display = (n) => Number(n.toFixed(6));
const report = (reason, row = {}) => ({
  rule: name,
  action: "adjust",
  trigger: false,
  requested: 0,
  allowed: 0,
  reason,
  ...row,
});

// Scores only come from today's selection: even yesterday's score for the
// same security is not comparable when the selection universe has changed.
function planSwaps(env, groups, reviewPair) {
  const { book, params, today, index } = env;
  const cfg = params.swap;
  if (!cfg?.enabled) return [];
  const cap = Math.min(params.defaults.maxStocks, env.maxStocks ?? Infinity);
  const held = book.positions.size;
  if (!cap || held !== cap)
    return [
      report(
        "当前持有 " +
          held +
          " 只，持股上限 " +
          cap +
          " 只，" +
          (held < cap ? "有空余名额，无需换股" : "先处理持仓上限，不换股")
      ),
    ];
  if (today.incomplete) return [report("当日选股结果不完整，无法比较持仓与候选的评分")];

  const rows = [],
    out = [],
    incoming = [],
    pairs = [];
  const plans = book.plans();
  if (plans.some((p) => p.buy && !book.positions.has(p.symbol)))
    return [report("已有待建仓计划占用名额，先处理已有计划")];
  const busy = new Set(plans.map((p) => p.symbol));
  // Also preserve independent exits whose execution has been delayed.
  for (const g of groups)
    for (const row of g.rows)
      if (row.trigger && ["sell", "reduce"].includes(row.action) && row.requested) busy.add(row.symbol);
  for (const [symbol, p] of book.positions) {
    const score = today.bySymbol.get(symbol)?.score;
    const info = { symbol, name: p.name, score };
    if (busy.has(symbol)) {
      rows.push(report("已有独立买卖计划，换股不会替代这笔交易", info));
      continue;
    }
    if (p.missing || !Number.isFinite(score)) {
      rows.push(report("持仓没有同日、同一选股策略的有效评分，无法比较，不参与换股", info));
      continue;
    }
    const base = cfg.weakest === "averageProfit" ? p.averagePrice : p.firstPrice;
    const value = cfg.weakest === "score" ? score : (p.price / base - 1) * 100;
    out.push({ ...info, value, amount: p.marketValue, shares: p.shares });
  }
  if (!out.length) return rows;
  out.sort((a, b) => a.value - b.value || compareCode(a, b));
  for (const [symbol, item] of today.bySymbol) {
    if (book.positions.has(symbol) || busy.has(symbol)) continue;
    if (!Number.isFinite(item.score) || !Number.isFinite(item[cfg.order])) {
      rows.push(report("缺少当日评分或排序指标，无法比较，不参与换股", { symbol, name: item.name }));
      continue;
    }
    incoming.push({ ...item, symbol });
  }
  if (!incoming.length) {
    rows.push(report("没有可比较的未持有候选"));
    return rows;
  }
  const direction = cfg.order === "rank" ? 1 : -1;
  incoming.sort((a, b) => direction * (a[cfg.order] - b[cfg.order]) || compareCode(a, b));

  let attempts = 0;
  for (const next of incoming) {
    // An explicitly rejected pair still counts as one of today's attempts.
    // Do not silently substitute the next candidate for a blocked buy.
    if (attempts >= cfg.maxPairs || !out.length) break;
    const weak = out[0],
      gap = next.score - weak.score;
    const text =
      next.name + " " + display(next.score) + " 分，" + weak.name + " " + display(weak.score) + " 分";
    if (gap <= 0 || gap + 1e-10 < cfg.minGap) {
      rows.push(
        report(text + "，要求换入股评分更高且至少高 " + cfg.minGap + " 分", {
          symbol: next.symbol,
          name: next.name,
          score: next.score,
        })
      );
      if (cfg.order === "score") break;
      continue;
    }
    const { amount } = weak;
    const pair = { outgoing: weak.symbol, incoming: next.symbol, amount };
    const result = reviewPair ? reviewPair({ ...pair, pairs }) : { allowed: amount };
    if (!Number.isFinite(result.allowed)) throw Error("换仓前未能确认可买额度");
    const allowed = Math.max(0, Math.min(amount, result.allowed));
    const pairId = "P" + (index + 1) + "." + ++attempts;
    const reason = [text, "分差 " + display(gap), result.reason].filter(Boolean).join(" · ");
    const base = { pairId, rule: name, trigger: true, requested: amount };
    const sale = {
      ...base,
      symbol: weak.symbol,
      score: weak.score,
      name: weak.name,
      counterpart: next.symbol,
      action: "sell",
      allowed: allowed ? amount : 0,
      reason: reason + (allowed ? "，先卖出原股" : "，换入受限，取消配对卖出"),
    };
    const buy = {
      ...base,
      symbol: next.symbol,
      score: next.score,
      name: next.name,
      counterpart: weak.symbol,
      action: "buy",
      allowed,
      limited: result.limited ?? allowed,
      conditional: true,
      reason: reason + (allowed ? "，等原股全部卖出后再买，不超过卖出所得" : "，本次不换入"),
    };
    rows.push(sale, buy);
    out.shift();
    if (!allowed) continue;
    const { saleId, buyId } = book.placePair(
      { ...pair, amount: allowed, pairId, reason, maxStocks: cap },
      index
    );
    sale.orderId = saleId;
    buy.orderId = buyId;
    pairs.push({ ...pair, amount: allowed });
  }
  return rows;
}

module.exports = { planSwaps };
