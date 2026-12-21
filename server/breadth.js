"use strict";

// Start with disjoint boards. The same day can then be viewed by exchange or
// across all local A shares without counting a board twice or rescanning quotes.
const scopes = {
  all: ["沪市主板", "深市主板", "创业板", "科创板"],
  sh: ["沪市主板", "科创板"],
  sz: ["深市主板", "创业板"],
  gem: ["创业板"],
  star: ["科创板"],
};
const snapshots = new WeakMap();

function validate(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function cacheFor(market, scope) {
  validate(Object.hasOwn(scopes, scope), "未知的市场范围");
  let cache = snapshots.get(market);
  if (!cache || cache.version !== market.version) {
    cache = {
      version: market.version,
      index: new Map(market.days.map((day, i) => [day, i])),
      days: new Map(),
    };
    snapshots.set(market, cache);
  }
  return cache;
}

const positive = (n) => Number.isFinite(n) && n > 0;
const traded = (bar) => !bar.suspended && positive(bar.volume);
const amountOf = (bar) => (Number.isFinite(bar.amount) && bar.amount >= 0 ? bar.amount : null);
// Use only classifications recorded on each historical day.
const sectorOf = (bar) => bar.sector?.trim() || null;

function cents(value) {
  if (!positive(value)) return 0;
  const n = value * 100;
  return Math.round(n + Number.EPSILON * n * 2);
}

function reference(bar, prev, prevDay) {
  if (positive(bar.prevClose)) return cents(bar.prevClose);
  // A missing trading day is a gap, not permission to use an older close.
  if (
    bar.special ||
    !prev ||
    prev.date !== prevDay ||
    !traded(prev) ||
    !positive(prev.close) ||
    !positive(prev.factor) ||
    !positive(bar.factor)
  )
    return 0;
  return cents((prev.close * prev.factor) / bar.factor);
}

function counts() {
  return {
    covered: 0,
    inactive: 0,
    traded: 0,
    noPrice: 0,
    noReference: 0,
    amount: 0,
    amountCount: 0,
    limitUp: 0,
    limitDown: 0,
    limitCount: 0,
    up: 0,
    flat: 0,
    down: 0,
    total: 0,
  };
}

function group(map, name) {
  let entry = map.get(name);
  if (!entry) {
    entry = { name, sum: 0, up: 0, total: 0 };
    map.set(name, entry);
  }
  return entry;
}

function record(board, bar, prev, prevDay) {
  const row = board.counts;
  row.covered++;
  if (!traded(bar)) {
    row.inactive++;
    return;
  }
  row.traded++;
  // Amount and limit coverage are independent of comparable price coverage.
  const amount = amountOf(bar);
  if (amount !== null) {
    row.amount += amount;
    row.amountCount++;
  }
  const close = cents(bar.close);
  if (!close) {
    row.noPrice++;
    return;
  }
  const upper = cents(bar.limitUp);
  const lower = cents(bar.limitDown);
  if (upper > lower && lower > 0) {
    row.limitCount++;
    if (close === upper) row.limitUp++;
    if (close === lower) row.limitDown++;
  }

  const ref = reference(bar, prev, prevDay);
  if (!ref) {
    row.noReference++;
    return;
  }
  if (close > ref) row.up++;
  else if (close === ref) row.flat++;
  else row.down++;
  row.total++;
  const change = ((close - ref) / ref) * 100;
  board.sum += change;
  const sector = sectorOf(bar);
  if (sector) {
    const s = group(board.sectors, sector);
    s.sum += change;
    if (close > ref) s.up++;
    s.total++;
  }
}

// Read one trailing slice per security, including the extra comparison day.
// Keep aggregates only. Publish a complete batch after every file read succeeds.
function loadRange(market, cache, first, last) {
  const start = market.days[first];
  const end = market.days[last];
  const batch = new Map();
  for (let i = first; i <= last; i++) {
    const date = market.days[i];
    batch.set(date, { prevDay: market.days[i - 1], boards: new Map(), results: new Map() });
  }
  for (const stock of market.stocks) {
    if (stock.firstDay > end || stock.lastDay < start) continue;
    const bars = market.bars(stock, end, last - first + 2);
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const day = batch.get(bar.date);
      if (!day) continue;
      let board = day.boards.get(stock.board);
      if (!board) {
        board = { counts: counts(), sum: 0, sectors: new Map() };
        day.boards.set(stock.board, board);
      }
      record(board, bar, bars[i - 1], day.prevDay);
    }
  }
  for (const [date, day] of batch) cache.days.set(date, day);
}

function aggregate(date, day, scope) {
  if (day.results.has(scope)) return day.results.get(scope);
  const summary = counts();
  const missingBoards = [];
  const boards = [];
  const industries = new Map();
  for (const name of scopes[scope]) {
    const board = day.boards.get(name);
    if (!board) {
      missingBoards.push(name);
      continue;
    }
    const { up, total } = board.counts;
    for (const key of Object.keys(summary)) summary[key] += board.counts[key];
    if (total) boards.push({ name, up, total, mean: board.sum / total });
    for (const sector of board.sectors.values()) {
      const merged = group(industries, sector.name);
      merged.sum += sector.sum;
      merged.up += sector.up;
      merged.total += sector.total;
    }
  }
  const sectors = Array.from(industries.values(), ({ name, up, total, sum }) => ({
    name,
    up,
    total,
    mean: sum / total,
  }));
  if (!summary.total) summary.up = summary.down = summary.flat = null;
  if (!summary.limitCount) summary.limitUp = summary.limitDown = null;
  if (!summary.amountCount) summary.amount = null;
  const result = { date, ...summary, boards, sectors, missingBoards };
  day.results.set(scope, result);
  return result;
}

function series(market, days, scope = "all") {
  const cache = cacheFor(market, scope);
  const pending = new Set();
  for (const date of days) {
    validate(cache.index.has(date), "该日期没有本地行情");
    if (!cache.days.has(date)) pending.add(cache.index.get(date));
  }
  const indices = [...pending].sort((a, b) => a - b);
  for (let i = 0; i < indices.length; i++) {
    const first = indices[i];
    while (indices[i + 1] === indices[i] + 1) i++;
    loadRange(market, cache, first, indices[i]);
  }
  return days.map((date) => aggregate(date, cache.days.get(date), scope));
}

function members(market, day, scope, kind, name) {
  const cache = cacheFor(market, scope);
  validate(cache.index.has(day), "该日期没有本地行情");
  validate(kind === "board" || kind === "sector", "请选择板块或行业");
  validate(typeof name === "string" && name.trim(), "请选择具体板块或行业");
  const prevDay = market.days[cache.index.get(day) - 1];
  const rows = [];
  for (const stock of market.stocks) {
    if (!scopes[scope].includes(stock.board) || (kind === "board" && stock.board !== name)) continue;
    const bars = market.bars(stock, day, 2);
    const bar = bars.at(-1);
    if (bar?.date !== day || !traded(bar)) continue;
    const sector = sectorOf(bar);
    if (kind === "sector" && sector !== name) continue;
    const close = cents(bar.close);
    const ref = reference(bar, bars.at(-2), prevDay);
    if (!close || !ref) continue;
    rows.push({
      market: stock.market,
      symbol: stock.market + stock.code,
      code: stock.code,
      name: bar.name ?? null,
      close: bar.close,
      change: ((close - ref) / ref) * 100,
      amount: amountOf(bar),
      board: stock.board,
      sector,
    });
  }
  return rows;
}

module.exports = { series, members, scopes };
