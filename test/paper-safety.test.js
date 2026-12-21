"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { inflateRawSync, deflateRawSync } = require("node:zlib");
const { deserialize, serialize } = require("node:v8");
const { setTimeout: delay } = require("node:timers/promises");
const store = require("../server/paper-store");
const { intervalRunner } = require("../server/trade-preview");
const { statistics } = require("../server/backtest");

const days = ["10", "11", "14", "15", "16"].map((d) => "2026-12-" + d);
const [first, friday, monday, tuesday] = days;
const config = (end) => {
  const buy = {
    id: "entry",
    name: "建仓",
    enabled: true,
    action: "buy",
    subject: "candidates",
    target: "self",
    time: "next",
    repeat: "daily",
    frequency: "interval",
    every: 10,
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
  };
  const sell = {
    ...buy,
    id: "exit",
    name: "持仓满一天",
    action: "sell",
    subject: "holdings",
    frequency: "held",
    every: 1,
    unfilled: "keep",
    validDays: 3,
  };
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
    name: "跨周末日结",
    day: first,
    end,
    initial: 10000,
    lotSize: 100,
    item: { kind: "trade", type: "rules", params: { defaults, rules: [buy, sell] } },
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "有行情", expr: "C>0" }] } },
  };
};

function connect() {
  delete require.cache[require.resolve("../server/paper")];
  const route = require("../server/paper");
  return (action = "", body, params) => route("/api/paper" + action, new URLSearchParams(params), body);
}
async function wait(call, status = "done") {
  const deadline = Date.now() + 10000;
  let result = call();
  while (result.job?.status === "running" && Date.now() < deadline) {
    await delay(8);
    result = call();
  }
  assert.equal(result.job?.status, status, result.job?.message);
  return result;
}

function fixture(t, gap = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ql-paper-safety-"));
  const accounts = path.join(dir, "accounts");
  const tmp = {
    QUANTLAB_PAPER_DIR: accounts,
    QUANTLAB_QUOTES_DIR: dir,
    QUANTLAB_INDICES_FILE: path.join(dir, "none.json"),
  };
  const restore = Object.keys(tmp).map((k) => [k, process.env[k]]);
  const call = connect();
  Object.assign(process.env, tmp);
  t.after(() => {
    try {
      const { job } = call();
      if (job?.status === "running") call("/stop", { job: job.id });
    } finally {
      for (const [k, v] of restore) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
      assert.ok(path.basename(dir).startsWith("ql-paper-safety-"));
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  // Day 2 buys 1,000 shares at 10 and queues a sale. On day 3 a suspended
  // holding receives 100 bonus shares and a 100 yuan cash dividend. Its
  // deferred sale must follow the adjusted share count after every restart.
  function write(skip) {
    const rows = days.flatMap((day, i) => {
      if (skip && day === monday) return [];
      const r = Buffer.alloc(72);
      r.writeUInt16LE(i);
      for (const offset of [4, 8, 12, 16]) r.writeInt32LE(i < 2 ? 1000 : 900, offset);
      r.writeInt32LE(2000, 20);
      r.writeInt32LE(500, 24);
      r.writeDoubleLE(1e6, 32);
      r.writeDoubleLE(1e5, 40);
      r.writeDoubleLE(1, 48);
      if (day === monday) {
        r[30] = 1;
        r.writeDoubleLE(1, 56);
        r.writeDoubleLE(1, 64);
      }
      return [r];
    });
    const bytes = Buffer.concat(rows);
    const id = createHash("sha256").update(bytes).digest("hex");
    fs.writeFileSync(path.join(dir, id + ".bin"), bytes);
    fs.writeFileSync(
      path.join(dir, "index.json"),
      JSON.stringify({
        format: 1,
        days,
        names: ["测试股"],
        stocks: [["600001", 0, 0, days.length - 1, 0, 0, rows.length]],
        files: [[id, bytes.length]],
      })
    );
  }
  write(gap);
  return { call, accounts, fillGap: () => write(false) };
}
const read = (call, id, date) => call("/day", undefined, { id, date });

test("日结发布失败并重启后，预留股数与分红送转各调整一次，停牌顺延只计一次", async (t) => {
  const { call, accounts } = fixture(t);
  call("/start", { config: config(friday) });
  const {
    account: { id },
  } = await wait(call);
  const prior = read(call, id, friday);
  assert.equal(prior.detail.positions[0].sellable, 0);
  assert.equal(prior.detail.positions[0].reservedShares, 1000);
  const sale = prior.detail.plans[0].id;
  const next = { id, asOf: friday, target: monday };
  const original = fs.renameSync;
  let service = call;
  for (const dest of [monday + ".day", monday + ".state", "account.json"]) {
    service("/advance", next);
    let injected = 0;
    const mock = t.mock.method(fs, "renameSync", (src, file) => {
      if (file.startsWith(accounts + path.sep) && path.basename(file) === dest && !injected++) {
        throw Object.assign(Error("test disk full"), { code: "ENOSPC" });
      }
      return original(src, file);
    });
    const result = await wait(service, "failed");
    mock.mock.restore();
    assert.ok(injected);
    assert.match(result.job.message, /2026-12-14.*保存失败/);
    assert.equal(result.job.equityCount, 0);
    service = connect();
    assert.deepEqual(service().account.dates, [first, friday]);
    assert.deepEqual(read(service, id, friday), prior);
    assert.throws(() => read(service, id, monday), { status: 404 });
  }
  service("/advance", next);
  const { job } = await wait(service);
  assert.deepEqual([job.equityCount, job.dividends, job.unfilled, job.pending], [1, 100, 1, 1]);
  service = connect();
  assert.equal(service().job.dividends, 100);
  const { detail: d } = read(service, id, monday);
  assert.deepEqual([d.cash, d.reserved, d.marketValue, d.assets], [100, 0, 9900, 10000]);
  assert.deepEqual([d.positions[0].shares, d.positions[0].reservedShares], [1100, 1100]);
  assert.deepEqual(d.equity[0].orders, [{ id: sale, before: 1000, after: 1100 }]);
  assert.equal(service("/advance", next).job.id, job.id);
  service("/advance", { id, asOf: monday, target: tuesday });
  const done = await wait(service);
  assert.deepEqual([done.job.sells, done.job.pending, done.job.dividends], [1, 0, 0]);
  const closed = read(service, id, tuesday);
  assert.deepEqual(
    [closed.detail.fills[0].shares, closed.detail.cash, closed.summary.dividends],
    [1100, 10000, 100]
  );
});

test("行情日历列出但全市场无该日个股行时停在上一交易日，补齐后可推进", async (t) => {
  const { call, fillGap } = fixture(t, true);
  call("/start", { config: config(tuesday) });
  const { job, account } = await wait(call, "failed");
  assert.deepEqual(account.dates, [first, friday]);
  assert.match(job.message, /2026-12-14.*缺失/);
  fillGap();
  call("/advance", { id: account.id, asOf: friday, target: tuesday });
  const result = await wait(call);
  assert.deepEqual([result.job.completed, result.job.equityCount, result.job.pending], [2, 1, 0]);
});

test("停止多日推进只保留完整日结，旧停止请求不能中断下一批", async (t) => {
  const { call } = fixture(t);
  const save = store.saveDay;
  const mock = t.mock.method(store, "saveDay", (...args) => {
    const result = save(...args);
    if (result.dates.at(-1) === friday) queueMicrotask(() => call("/stop", { job: token }));
    return result;
  });
  const token = call("/start", { config: config(tuesday) }).job.id;
  const paused = await wait(call, "stopped");
  mock.mock.restore();
  assert.equal(paused.job.completed, 2);
  assert.deepEqual(paused.account.dates, [first, friday]);
  const { id } = paused.account;
  const service = connect();
  const next = service("/advance", { id, asOf: friday, target: tuesday });
  assert.notEqual(next.job.id, token);
  assert.equal(service("/stop", { job: token }).job.status, "running");
  const resumed = await wait(service);
  assert.equal(resumed.job.dividends, 100);
  assert.deepEqual(
    read(service, id, tuesday).detail.fills.map((f) => f.shares),
    [1100]
  );
});

test("存档金额与上次日结不一致时中止，不用受损状态继续买卖", async (t) => {
  const { call, accounts } = fixture(t);
  call("/start", { config: config(friday) });
  const {
    account: { id },
  } = await wait(call);
  const file = path.join(accounts, id, friday + ".state");
  const state = deserialize(inflateRawSync(fs.readFileSync(file)));
  state.trading.book.cash = 999;
  fs.writeFileSync(file, deflateRawSync(serialize(state)));
  call("/advance", { id, asOf: friday, target: tuesday });
  const result = await wait(call, "failed");
  assert.match(result.job.message, /未能对账/);
  assert.deepEqual(result.account.dates, [first, friday]);
  assert.equal(read(call, id, friday).detail.cash, 0);
});

// The deterministic partial-fill controls are confined to this unit test.
// A production paper account always uses the historical execution policy.
function splitFills(swap) {
  const stocks = (swap ? [60, 75, 80] : [10]).map((price, i) => ({
    code: "60000" + (i + 1),
    market: "SH",
    name: "股票" + (i + 1),
    board: "沪市主板",
    price,
  }));
  const market = {
    days,
    stocks,
    bars(stock, date, n = Infinity) {
      const p = stock.price;
      return days
        .slice(0, days.indexOf(date) + 1)
        .map((date, i) => ({
          date,
          open: p,
          high: p,
          low: p,
          close: p,
          amount: 10000,
          volume: i === 0 && stock.price === 80 ? 0 : (i + 1) * 100,
        }))
        .slice(-n);
    },
  };
  const initial = swap ? 120000 : 100000;
  const setup = config(tuesday);
  const {
    defaults,
    rules: [buy],
  } = setup.item.params;
  const add = {
    ...buy,
    id: "add",
    action: "add",
    name: "补两成",
    subject: "holdings",
    frequency: "daily",
    unfilled: "keep",
    validDays: 3,
    add: { mode: "step", portion: 20, maxAdds: 1, capCumulative: true },
  };
  const body = {
    day: first,
    cash: initial,
    initial,
    lotSize: 100,
    selector: {
      kind: "select",
      type: "formula",
      scoring: true,
      params: { scoring: "formula", scoreExpr: "C", conditions: [{ label: "有量", expr: "V>0" }] },
    },
    item: {
      kind: "trade",
      type: "rules",
      params: {
        defaults: { ...defaults, order: "score", maxStocks: 2, portion: swap ? 100 : 20 },
        rules: swap ? [buy] : [buy, add],
        ...(swap
          ? { swap: { enabled: true, order: "score", weakest: "score", minGap: 10, maxPairs: 1 } }
          : {}),
      },
    },
  };
  let step = intervalRunner(market, body);
  const stats = statistics(initial);
  return (pct = 100) => {
    const d = step({ pct });
    stats.record(d, days);
    const trading = deserialize(serialize(step.checkpoint()));
    store.verify(d, stats.summary(days.indexOf(d.day) + 1), { trading, account: stats.checkpoint() });
    step = intervalRunner(market, body, trading);
    return d;
  };
}

test("分批加仓中途恢复，保留预留并且只计一次加仓", () => {
  const settle = splitFills(false);
  settle();
  const plan = settle().plans[0];
  const partial = settle(40);
  assert.deepEqual(
    [partial.fills[0].amount, partial.reserved, partial.positions[0].addCount],
    [8000, 12000, 1]
  );
  const done = settle();
  assert.equal(done.fills[0].id, plan.id);
  assert.deepEqual([done.fills[0].amount, done.reserved, done.positions[0].addCount], [12000, 0, 1]);
});

test("配对换股重启后只卖一半，不能提前释放持仓名额或预留换入资金", () => {
  const settle = splitFills(true);
  settle();
  const signal = settle();
  assert.equal(signal.plans[1].conditional, true);
  const partial = settle(50);
  assert.deepEqual(
    partial.fills.map((f) => [f.action, f.remaining]),
    [["sell", 500]]
  );
  assert.deepEqual([partial.occupied, partial.reserved, partial.available], [2, 0, 30000]);
  assert.equal(partial.closed.find((o) => o.id === signal.plans[1].id).status, "cancelled");
  assert.ok(partial.positions.every((p) => p.symbol !== "SH600003"));
});
