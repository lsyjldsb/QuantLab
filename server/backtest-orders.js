"use strict";

// Keep only searchable facts and the dates that changed an order in memory.
// All explanations still come from the immutable daily records, not a replay.
function orderChanges(detail) {
  const changed = new Map();
  function collect(r, kind) {
    const { id, symbol, name, rule, action, buy, plannedDay, signalDay, pairId, counterpart, orderSize } = r;
    const row = changed.get(id) || {
      id,
      symbol,
      name,
      rule,
      action,
      buy,
      plannedDay,
      signalDay,
      pairId,
      counterpart,
      orderSize,
      released: 0,
    };
    row.orderRemaining = r.orderRemaining;
    row.orderFilled = r.orderFilled;
    row.orderCommitted = r.orderCommitted;
    // A fill can include its immediately released balance. Only the close
    // event is authoritative, otherwise the same release would be counted twice.
    if (kind === "closed") {
      row.released += r.released || 0;
      row.closedAs = r.status;
    }
    changed.set(id, row);
  }
  for (const r of detail.fills) collect(r, "fill");
  for (const r of detail.closed) collect(r, "closed");
  for (const r of detail.plans) collect(r, "plan");
  return [...changed.values()];
}

function indexOrders() {
  const orders = new Map(),
    pairs = new Map();
  function add(day, changes) {
    for (const row of changes) {
      const old = orders.get(row.id);
      const days = old?.changedDays || [];
      days.push(day);
      const released = Number(((old?.released || 0) + row.released).toFixed(row.buy ? 2 : 10));
      const status =
        row.orderRemaining > 0
          ? row.orderFilled > 0
            ? "partial"
            : "pending"
          : row.orderFilled > 0
            ? row.closedAs === "cancelled" || row.closedAs === "expired"
              ? "partClosed"
              : "filled"
            : row.closedAs === "expired"
              ? "expired"
              : "cancelled";
      orders.set(row.id, { ...row, released, status, lastDay: day, changedDays: days });
      if (row.pairId) pairs.set(row.signalDay + "/" + row.pairId + "/" + row.symbol, row.id);
    }
  }
  function summary(row) {
    const { changedDays, ...fields } = row;
    if (row.pairId) fields.related = pairs.get(row.signalDay + "/" + row.pairId + "/" + row.counterpart);
    return fields;
  }
  function list(params) {
    const status = params.get("status"),
      action = params.get("action");
    const q = (params.get("q") || "").trim().toLowerCase();
    const page = Math.max(1, Number.parseInt(params.get("page"), 10) || 1),
      size = 30;
    const rows = [];
    let total = 0;
    // Choose the direction before filtering and slicing pages so that the
    // latest signals can be reached without going to the final page.
    const source = params.get("newest") === "1" ? Array.from(orders.values()).reverse() : orders.values();
    for (const row of source) {
      if (status === "pair" ? !row.pairId : status && status !== row.status) continue;
      if (action && action !== row.action) continue;
      if (q && ![row.symbol, row.name, row.rule, row.counterpart].join(" ").toLowerCase().includes(q))
        continue;
      if (total >= (page - 1) * size && rows.length < size) rows.push(summary(row));
      total++;
    }
    return { total, page, size, rows };
  }
  function trace(id, read) {
    const row = orders.get(id);
    if (!row) throw Object.assign(Error("没有找到本次委托"), { status: 404 });
    const events = [];
    for (const day of row.changedDays) {
      const daily = read(day);
      const pending = daily.plans.find((r) => r.id === id);
      const fills = daily.fills.filter((r) => r.id === id);
      const closed = daily.closed.filter((r) => r.id === id);
      if (day === row.signalDay) {
        const request = daily.rows.find((r) => r.orderId === id);
        const first = pending || closed[0] || fills[0];
        events.push({
          day,
          kind: "signal",
          time: first.time,
          reason: request?.reason || first.planReason || first.sourceReason || first.reason,
          requested: request?.requested,
          allowed: request?.allowed,
          conditional: first.conditional,
        });
      }
      for (const event of daily.equity || []) {
        const change = event.orders?.find((o) => o.id === id);
        if (change && change.before !== change.after)
          events.push({ day, kind: "equity", reason: event.reason, remaining: change.after });
      }
      for (const f of fills)
        events.push({
          day,
          kind: "fill",
          time: f.time,
          shares: f.shares,
          price: f.price,
          amount: f.amount,
          fee: f.fee,
          gross: f.gross,
          reason: f.reason,
          first: f.first,
          available: f.available,
        });
      if (pending?.lastAttemptDay === day && pending.lastAttemptReason) {
        const deferred = {
          reason: pending.lastAttemptReason,
          remaining: pending.orderRemaining,
          when: pending.when,
        };
        // A partial fill is one execution attempt. Keep its remaining
        // reservation and next date with that fill, not a second attempt.
        if (fills.length) events.at(-1).deferred = deferred;
        else events.push({ day, kind: "defer", ...deferred });
      }
      for (const c of closed)
        events.push({
          day,
          kind: c.status,
          reason: c.reason,
          released: c.released,
          remaining: c.orderRemaining,
        });
    }
    return { ...summary(row), events };
  }
  return {
    add,
    list,
    trace,
    status: (id) => orders.get(id)?.status,
    get size() {
      return orders.size;
    },
  };
}
module.exports = { orderChanges, indexOrders };
