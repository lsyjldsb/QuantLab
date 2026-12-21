"use strict";

const { setImmediate: yieldTurn } = require("node:timers/promises");
const { indexOrders, orderChanges } = require("./backtest-orders");
const store = require("./paper-store");

function fail(message, status = 400) {
  throw Object.assign(Error(message), { status });
}

function current(record, source) {
  if (!source.active(record.id)) fail("账户已变化，请刷新后再查看", 409);
}

// Keep only events needed for a later trace, never entire candidate lists,
// condition evaluations or the full portfolio of every trading day.
function orderEvent(r) {
  const { id, time, sourceReason, reason, conditional, orderRemaining } = r;
  const event = { id, time, sourceReason, reason, conditional, orderRemaining };
  if (r.status) return { ...event, status: r.status, released: r.released };
  return { ...event, lastAttemptDay: r.lastAttemptDay, lastAttemptReason: r.lastAttemptReason, when: r.when };
}

function project(detail) {
  const { day, fills, equity, rows, plans, closed } = detail;
  const changes = orderChanges(detail);
  const filled = new Map(fills.filter((f) => f.orderStatus === "filled").map((f) => [f.id, f]));
  for (const change of changes) {
    // A quota reduction earlier on the same day is not a terminal event.
    // Its cash release still counts even if the smaller order fills in full.
    const fill = filled.get(change.id);
    if (fill && change.closedAs === "reduced" && change.orderRemaining > 0) {
      change.orderRemaining = 0;
      change.orderFilled = fill.orderFilled;
      change.orderCommitted = fill.orderCommitted;
    }
  }
  return {
    day,
    fills,
    equity: equity || [],
    changes,
    rows: rows
      .filter((r) => r.orderId)
      .map(({ orderId, requested, allowed, reason }) => ({ orderId, requested, allowed, reason })),
    plans: plans.map(orderEvent),
    closed: closed.map(orderEvent),
  };
}

// Keep the most recently visited task in each store. A legacy run and a
// resumable account must never share cached fills, even with identical IDs.
const recent = new WeakMap();
async function history(record, end, source) {
  current(record, source);
  let cache = recent.get(source);
  if (cache?.id !== record.id) {
    cache = { id: record.id, days: [], orders: indexOrders(), indexed: 0 };
    recent.set(source, cache);
  }
  // Simultaneous readers share the same immutable prefix. Yield between
  // batches so a long account cannot block date navigation or a stop request.
  let until = performance.now() + 8;
  while (cache.days.length <= end) {
    const date = record.dates[cache.days.length];
    const { detail } = source.readDay(record, date);
    cache.days.push(project(detail));
    cache.positions = detail.positions;
    if (performance.now() >= until && cache.days.length <= end) {
      await yieldTurn();
      current(record, source);
      until = performance.now() + 8;
    }
  }
  return cache;
}

// Moving back in time reconstructs *only* the order index from that prefix.
// Filtering a current list by its signal date would expose subsequent fills.
function orderIndex(cache, end) {
  if (cache.indexed > end + 1) {
    cache.orders = indexOrders();
    cache.indexed = 0;
  }
  while (cache.indexed <= end) {
    const row = cache.days[cache.indexed++];
    cache.orders.add(row.day, row.changes);
  }
  return cache.orders;
}

const money = (n) => Math.round(n * 100) / 100;
function journal(cache, record, end, symbol, source) {
  const index = orderIndex(cache, end);
  const positions =
    end === cache.days.length - 1
      ? cache.positions
      : source.readDay(record, record.dates[end]).detail.positions;
  const open = new Map(),
    counts = new Map();
  const fills = [],
    cycles = [],
    equity = [];
  for (let i = 0; i <= end; i++) {
    const daily = cache.days[i];
    // Equity changes precede all executions. A sale and re-entry on the
    // same day must attribute the cash only to the shares held overnight.
    for (const e of daily.equity) {
      if (symbol && e.symbol !== symbol) continue;
      const cycle = open.get(e.symbol)?.cycle;
      if (!cycle) fail("分红送转缺少对应的持仓记录", 500);
      cycle.equity.push(e);
      cycle.dividends = money(cycle.dividends + e.cash);
      equity.push(e);
    }
    for (const f of daily.fills) {
      if (symbol && f.symbol !== symbol) continue;
      const key = f.symbol;
      if (!open.has(key)) {
        if (!f.buy) fail("卖出记录缺少对应的建仓成交", 500);
        const cycle = (counts.get(key) || 0) + 1;
        counts.set(key, cycle);
        const row = {
          symbol: key,
          name: f.name,
          cycle,
          first: daily.day,
          end: null,
          days: end - i + 1,
          firstPrice: f.price,
          bought: 0,
          sold: 0,
          fees: 0,
          dividends: 0,
          addCount: 0,
          reduceCount: 0,
          cost: 0,
          shares: 0,
          marketValue: 0,
          floating: 0,
          trades: [],
          equity: [],
        };
        cycles.push(row);
        open.set(key, { cycle: row, orders: new Set(), start: i });
      }
      const { cycle: c, orders, start } = open.get(key);
      if (!orders.has(f.id)) {
        if (f.buy && orders.size) c.addCount++;
        if (f.action === "reduce") c.reduceCount++;
        orders.add(f.id);
      }
      c.name = f.name;
      c.trades.push(f);
      fills.push({ ...f, asOfStatus: index.status(f.id) });
      c.fees = money(c.fees + (f.fee || 0));
      if (f.buy) c.bought = money(c.bought + f.amount);
      else c.sold = money(c.sold + f.amount);
      if (!f.buy && f.remaining === 0) {
        c.end = daily.day;
        c.days = i - start + 1;
        open.delete(key);
      }
    }
  }
  // The ledger owns remaining cost, including its rounding on partial
  // disposals and share adjustments. Do not infer it from the first price.
  for (const p of positions) {
    if (symbol && p.symbol !== symbol) continue;
    const c = open.get(p.symbol)?.cycle;
    if (!c) fail("持仓与成交记录不一致，请核对账户日结", 500);
    c.name = p.name;
    c.shares = p.shares;
    c.marketValue = p.marketValue;
    c.cost = p.cost ?? money(p.shares * p.averagePrice);
    c.floating = money(c.marketValue - c.cost);
    open.delete(p.symbol);
  }
  if (open.size) fail("持仓记录不完整，请核对账户日结", 500);
  for (const c of cycles) {
    c.realized = money(c.sold + c.dividends - c.bought + c.cost);
    c.pnl = money(c.realized + c.floating);
  }
  return { fills, cycles, equity };
}

module.exports = async function query(path, params, record, source = store) {
  if (!record || params.get("id") !== record.id) fail("当前账户已变化，请刷新", 409);
  const end = record.dates.indexOf(params.get("date"));
  if (end < 0) fail("请选择已结算的查看日期", 404);
  const cache = await history(record, end, source);
  current(record, source);
  if (path === "/api/paper/journal") return journal(cache, record, end, params.get("symbol"), source);
  const orders = orderIndex(cache, end);
  if (path === "/api/paper/orders") return orders.list(params);
  if (path === "/api/paper/order")
    return orders.trace(params.get("orderId"), (day) => cache.days[record.dates.indexOf(day)]);
  fail("接口不存在", 404);
};
