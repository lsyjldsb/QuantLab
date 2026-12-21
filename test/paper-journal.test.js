"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { deflateRawSync } = require("node:zlib");
const store = require("../server/paper-store");
const query = require("../server/paper-journal");
const { backtest } = require("../server/backtest");
const { intervalRunner } = require("../server/trade-preview");

const days = ["07", "08", "09", "10", "11", "14"].map((s) => "2026-12-" + s);
const symbol = "SH600001";

function fixture(t) {
  const before = process.env.QUANTLAB_PAPER_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ql-journal-"));
  process.env.QUANTLAB_PAPER_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.QUANTLAB_PAPER_DIR;
    else process.env.QUANTLAB_PAPER_DIR = before;
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.match(path.basename(dir), /^ql-journal-/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let account = store.begin({ day: days[0] });
  function save(detail) {
    account = store.saveDay(
      account,
      {
        day: detail.day,
        version: "0".repeat(20),
        checkpoint: Buffer.alloc(0),
        detail: deflateRawSync(JSON.stringify({ detail })),
      },
      detail.day,
      true
    );
  }
  function get(index, route = "journal", options = {}) {
    return query(
      "/api/paper/" + route,
      new URLSearchParams({ id: account.id, date: days[index], ...options }),
      account
    );
  }
  return { save, get };
}

function prices(changes = {}) {
  const stocks = [{ code: "600001", market: "SH", name: "甲股", board: "沪市主板" }];
  const series = days.map((date, i) => ({
    date,
    open: 10,
    high: 10,
    low: 10,
    close: 10,
    amount: 10000,
    volume: 1000,
    limitUp: 11,
    limitDown: 9,
    ...changes[i],
  }));
  return { days, stocks, bars: (s, d, n = Infinity) => series.filter((b) => b.date <= d).slice(-n) };
}
function rule(action, extra = {}) {
  return {
    id: action,
    name: action,
    action,
    subject: action === "buy" ? "candidates" : "holdings",
    enabled: true,
    target: "self",
    repeat: "daily",
    frequency: "daily",
    time: "next",
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
    ...extra,
  };
}
function setup(...rules) {
  const defaults = {
    range: "all",
    order: "amount",
    held: "before",
    base: "assets",
    budget: 100,
    distribution: "equal",
    portion: 100,
    shortage: "scale",
  };
  return {
    day: days[0],
    end: days.at(-1),
    initial: 10000,
    lotSize: 100,
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "有价", expr: "C>0" }] } },
    item: { kind: "trade", type: "rules", params: { defaults, rules: [rule("buy"), ...rules] } },
  };
}

test("复盘只显示查看日以前的成交、分红和送转，重新建仓另算一轮", async (t) => {
  const { save, get } = fixture(t);
  const ex = {
    open: 4.9,
    close: 4.9,
    high: 4.9,
    low: 4.9,
    limitDown: 4.41,
    limitUp: 5.39,
    dividend: 2,
    bonus: 10,
  };
  const market = prices({ 2: ex });
  const expect = backtest(market, setup(rule("sell")), [], save);
  const latest = await get(5);
  assert.deepEqual(
    latest.fills.map((x) => x.id),
    expect.fills.map((x) => x.id)
  );
  const [first, second] = latest.cycles;
  assert.deepEqual(
    [
      first.first,
      first.end,
      first.days,
      first.firstPrice,
      first.bought,
      first.sold,
      first.dividends,
      first.realized,
      first.pnl,
      first.cost,
      first.equity.length,
      first.trades.length,
    ],
    [days[1], days[2], 2, 10, 10000, 9800, 200, 0, 0, 0, 1, 2]
  );
  assert.equal(second.cycle, 2);
  assert.equal(second.dividends, 0);
  const prior = await get(1);
  assert.equal(prior.fills.length, 1);
  assert.equal(prior.cycles.length, 1);
  assert.equal(prior.equity.length, 0);
  assert.equal(prior.cycles[0].end, null);
  assert.equal(prior.cycles[0].shares, 1000);
  assert.equal(prior.cycles[0].days, 1);
  assert.deepEqual(await get(5, "journal", { symbol: "SH999999" }), { fills: [], equity: [], cycles: [] });
  const orderId = first.trades[1].id;
  const trace = await get(2, "order", { orderId });
  assert.deepEqual(
    trace.events.map((e) => e.kind),
    ["signal", "equity", "fill"]
  );
  assert.equal(trace.events[1].remaining, 2000);
  const pending = await get(1, "order", { orderId });
  assert.equal(pending.status, "pending");
  assert.deepEqual(
    pending.events.map((e) => e.kind),
    ["signal"]
  );
  await assert.rejects(get(0, "order", { orderId }), { status: 404 });
  assert.deepEqual(await get(2, "order", { orderId }), trace);
  await assert.rejects(get(1, "journal", { id: "old" }), { status: 409 });
  await assert.rejects(get(1, "journal", { date: "" }), { status: 404 });
  const stale = get(2, "journal");
  store.publish(store.begin({ day: days[0] }));
  await assert.rejects(stale, { status: 409 });
  await assert.rejects(get(2, "journal"), { status: 409 });
});

test("加仓分笔只计一次，顺延和到期释放仅影响余款。委托查询与流水复用已读日结", async (t) => {
  const { save, get } = fixture(t);
  const cfg = setup(
    rule("add", {
      unfilled: "keep",
      validDays: 4,
      add: { mode: "step", portion: 20, maxAdds: 1, capCumulative: true },
    })
  );
  cfg.item.params.defaults.portion = 20;
  const step = intervalRunner(prices(), { ...cfg, cash: 100000, initial: 100000 });
  save(step());
  save(step());
  const partial = step({ pct: 40 });
  const orderId = partial.fills[0].id;
  save(partial);
  const original = store.readDay;
  let reads = 0;
  t.mock.method(store, "readDay", (...args) => {
    reads++;
    return original(...args);
  });
  const requests = await Promise.all([
    get(2),
    get(2, "orders", { status: "partial", action: "add" }),
    get(2, "order", { orderId }),
  ]);
  assert.equal(reads, 3);
  assert.equal(requests[1].total, 1);
  assert.equal(requests[2].orderRemaining, 12000);
  assert.equal(requests[0].fills.at(-1).asOfStatus, "partial");
  assert.equal(requests[2].events.at(-1).kind, "fill");
  assert.equal(requests[2].events.at(-1).deferred.remaining, 12000);
  assert.equal(requests[2].events.at(-1).deferred.when, days[3]);
  save(step({ pct: 20 }));
  save(step({ pct: 0 }));
  save(step({ pct: 0 }));
  const {
    cycles: [round],
  } = await get(5);
  assert.equal(round.trades.length, 3);
  assert.equal(round.addCount, 1);
  assert.equal(round.bought, 30000);
  const last = await get(5, "order", { orderId });
  assert.equal(last.status, "partClosed");
  assert.equal((await get(5)).fills.at(-1).asOfStatus, "partClosed");
  assert.equal(last.released, 10000);
  assert.equal(last.orderFilled, 10000);
  assert.equal(last.events.at(-2).kind, "defer");
  assert.equal(last.events.at(-2).remaining, 10000);
  assert.equal(last.events.at(-2).when, days[5]);
  assert.equal(last.events.at(-1).kind, "expired");
  assert.equal(reads, 6);
  assert.deepEqual(await get(2, "order", { orderId }), requests[2]);
  assert.equal(reads, 6);
  assert.equal((await get(2)).fills.at(-1).asOfStatus, "partial");
});

test("持仓减仓按余股成本核对已实现盈亏，手续费和分红只计一次", async (t) => {
  const { save, get } = fixture(t);
  const empty = { rows: [], plans: [], closed: [], equity: [] };
  const fill = (i, action, amount, remaining) => ({
    day: days[i],
    signalDay: days[i],
    id: "f" + i,
    name: "甲股",
    symbol,
    buy: action === "buy",
    action,
    price: 10,
    fee: 5,
    remaining,
    amount,
  });
  save({
    ...empty,
    day: days[0],
    fills: [fill(0, "buy", 10005, 1000)],
    positions: [{ symbol, shares: 1000, cost: 10005, marketValue: 10000 }],
  });
  save({
    ...empty,
    day: days[1],
    fills: [fill(1, "reduce", 5495, 500)],
    equity: [{ day: days[1], symbol, cash: 100 }],
    positions: [{ symbol, name: "甲股", shares: 500, cost: 5002.5, marketValue: 5500 }],
  });
  const [c] = (await get(1)).cycles;
  assert.deepEqual(
    [c.fees, c.dividends, c.reduceCount, c.cost, c.realized, c.floating, c.pnl],
    [10, 100, 1, 5002.5, 592.5, 497.5, 1090]
  );
  assert.equal((await get(0)).cycles[0].pnl, -5);
});

test("配对委托按信号日关联，换出失败不虚构换入，缩减后已成交不再显示为待执行", async (t) => {
  const { save, get } = fixture(t);
  const pair = (i, buy) => ({
    id: i + (buy ? "in" : "out"),
    day: days[i],
    signalDay: days[i],
    rule: "换股",
    pairId: "P1",
    buy,
    action: buy ? "buy" : "sell",
    symbol: buy ? "B" : "A",
    counterpart: buy ? "A" : "B",
    conditional: buy,
    orderSize: buy ? 10000 : 1000,
    orderRemaining: buy ? 10000 : 1000,
    orderFilled: 0,
    orderCommitted: buy ? 0 : 1000,
    reason: "换股",
  });
  const plans = (i) => [pair(i, true), pair(i, false)];
  const empty = { fills: [], closed: [], rows: [], equity: [], positions: [], plans: [] };
  save({ ...empty, day: days[0], plans: plans(0) });
  save({
    ...empty,
    day: days[1],
    plans: plans(1),
    closed: plans(0).map((o) => ({
      ...o,
      status: "cancelled",
      orderRemaining: 0,
      released: o.buy ? 0 : 1000,
      reason: o.buy ? "原持仓尚未卖完" : "停牌",
    })),
  });
  const result = await get(1, "orders", { status: "pair" });
  assert.equal((await get(1, "orders", { newest: "1" })).rows[0].signalDay, days[1]);
  assert.deepEqual(
    result.rows.map((x) => x.related),
    ["0out", "0in", "1out", "1in"]
  );
  const trace = await get(1, "order", { orderId: "0in" });
  assert.equal(trace.released, 0);
  assert.equal(trace.events.at(-1).reason, "原持仓尚未卖完");
  assert.equal((await get(0, "orders")).total, 2);
  const o = {
    id: "Z",
    day: days[2],
    signalDay: days[1],
    orderSize: 20000,
    orderFilled: 15000,
    orderRemaining: 0,
    orderStatus: "filled",
    orderCommitted: 15000,
    buy: true,
    action: "buy",
    symbol: "C",
  };
  save({
    ...empty,
    day: days[2],
    fills: [o],
    closed: [{ ...o, status: "reduced", released: 5000, orderRemaining: 7000, orderFilled: 8000 }],
  });
  const done = await get(2, "order", { orderId: "Z" });
  assert.equal(done.status, "filled");
  assert.equal(done.released, 5000);
  assert.equal(done.orderFilled, 15000);
});
