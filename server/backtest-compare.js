"use strict";
const { createHash } = require("node:crypto");

// Fingerprint settled facts, not internal order IDs, user labels or the text
// of explanations. A changed reservation is a plan difference, not a trade.
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const ordered = (rows) => rows.map((row) => JSON.stringify(row)).sort();
const money = (n) => Math.round(n * 100) / 100;
const original = (r) => Math.abs(r.requested || 0);
const approved = (r) => Math.abs(r.allowed || 0);
function checks(d) {
  const intents = (d.rows || [])
    .filter((r) => original(r) || approved(r))
    .map((r) => [
      r.symbol,
      r.action,
      r.time,
      original(r),
      Math.abs(r.limited ?? r.allowed ?? 0),
      approved(r),
      r.shares,
      r.triggerPrice,
    ]);
  const pending = d.plans.map((p) => [
    p.symbol,
    p.action,
    p.time,
    p.signalDay,
    p.when,
    p.remaining,
    p.counterpart,
  ]);
  const fills = d.fills.map((f) => [f.symbol, f.action, f.time, f.price, f.shares, f.amount, f.fee || 0]);
  const unfilled = (d.closed || [])
    .filter((o) => o.status !== "filled" && (o.time !== "next" || o.signalDay < d.day))
    .map((o) => [o.symbol, o.action, o.time, o.status, o.released]);
  for (const p of d.plans)
    if (p.plannedDay && p.plannedDay <= d.day && p.when !== p.plannedDay)
      unfilled.push([p.symbol, p.action, p.time, "pending", p.remaining]);
  return {
    plan: digest([ordered(intents), ordered(pending)]),
    fill: digest([fills, ordered(unfilled)]),
    assets: digest([d.cash, d.assets, ordered(d.positions.map((p) => [p.symbol, p.shares, p.marketValue]))]),
    buy: d.summary?.allowed || 0,
    sell: d.summary?.sell || 0,
  };
}
function compact({
  id,
  completedAt,
  note,
  version,
  indexVersion,
  summary,
  config,
  coverage,
  timeline,
  interruption,
  conventions,
}) {
  return {
    id,
    completedAt,
    note,
    version,
    indexVersion,
    summary,
    config,
    coverage,
    interruption,
    conventions,
    timeline: timeline.map(({ day, assets, returnPct }) => ({ day, assets, returnPct })),
  };
}
function compare(a, b) {
  const sameDates =
    a.config.day === b.config.day &&
    a.config.end === b.config.end &&
    !a.interruption &&
    !b.interruption &&
    a.timeline.length === b.timeline.length &&
    a.timeline.every((t, i) => t.day === b.timeline[i].day);
  const first = {};
  const differences = [];
  if (sameDates)
    for (const [i, left] of a.timeline.entries()) {
      const right = b.timeline[i];
      const changed = ["plan", "fill", "assets"].filter((k) => left.checks[k] !== right.checks[k]);
      for (const k of changed)
        if (!first[k]) {
          first[k] = {
            day: left.day,
            buy: money(right.checks.buy - left.checks.buy),
            sell: money(right.checks.sell - left.checks.sell),
            cash: money(right.cash - left.cash),
            market: money(right.marketValue - left.marketValue),
            assets: money(right.assets - left.assets),
          };
        }
      if (changed.length) differences.push({ day: left.day, changed });
    }
  return { a: compact(a), b: compact(b), sameDates, first, differences };
}
module.exports = { checks, compare };
