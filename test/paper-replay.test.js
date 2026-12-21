"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { deflateRawSync } = require("node:zlib");
const { setTimeout: delay } = require("node:timers/promises");
const api = require("../server/api");
const { backtest } = require("../server/backtest");
const { orderChanges } = require("../server/backtest-orders");
const { readMarket } = require("../server/quotes");
const history = require("../server/backtest-history");

const dates = ["07", "08", "09", "10"].map((d) => "2026-12-" + d);
const request = (route = "", body, params) => api("/api/paper" + route, new URLSearchParams(params), body);
const day = async (id, date) => (await request("/day", undefined, { id, date })).detail;
const start = (fromBacktest, mode, config) => request("/start", { create: true, fromBacktest, mode, config });
async function wait(state, status = "done") {
  const until = Date.now() + 10000,
    id = state.job.accountId;
  while (state.job?.status === "running" && Date.now() < until) {
    await delay(10);
    state = await request("", undefined, { id });
  }
  assert.equal(state.job?.status, status, state.job?.message);
  return state;
}

function fixture(t) {
  const base = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, "ql-replay-"));
  const paths = {
    QUANTLAB_QUOTES_DIR: dir,
    QUANTLAB_INDICES_FILE: path.join(dir, "indices.json"),
    QUANTLAB_BACKTESTS_DIR: path.join(dir, "history"),
    QUANTLAB_PAPER_DIR: path.join(dir, "accounts"),
  };
  const prior = new Map(Object.keys(paths).map((key) => [key, process.env[key]]));
  Object.assign(process.env, paths);
  t.after(async () => {
    try {
      const state = await request();
      for (const { job } of state.replays || []) await request("/stop", { job: job.id });
    } finally {
      for (const [key, value] of prior)
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      assert.equal(path.dirname(dir), base);
      assert.ok(path.basename(dir).startsWith("ql-replay-"));
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  return (days = dates, { changed = false, special = false } = {}) => {
    const data = Buffer.alloc(72 * days.length);
    for (const [i, d] of days.entries()) {
      const pos = i * 72;
      data.writeUInt16LE(i, pos);
      const price = changed && d === dates[1] ? 1200 : d === dates[3] ? 1100 : 1000;
      for (const k of [4, 8, 12, 16]) data.writeInt32LE(price, pos + k);
      data.writeInt32LE(1500, pos + 20);
      data.writeInt32LE(500, pos + 24);
      if (special && d === dates[2]) data[pos + 29] = 1;
      data.writeDoubleLE(100000, pos + 32);
      data.writeDoubleLE(1000, pos + 40);
      data.writeDoubleLE(1, pos + 48);
    }
    const hash = createHash("sha256").update(data).digest("hex");
    fs.writeFileSync(path.join(dir, hash + ".bin"), data);
    fs.writeFileSync(
      path.join(dir, "index.json"),
      JSON.stringify({
        format: 1,
        days,
        names: ["样本"],
        stocks: [["600001", 0, 0, days.length - 1, 0, 0, days.length]],
        files: [[hash, data.length]],
      })
    );
  };
}

// Use the same archived day records as 04, including a strategy definition
// that exists only inside the original backtest.
function archive(end, mutate = () => {}) {
  const id = randomUUID(),
    writer = history.begin(id);
  const defaults = {
    range: "all",
    order: "code",
    held: "before",
    base: "assets",
    budget: 100,
    distribution: "equal",
    portion: 100,
    shortage: "scale",
  };
  const buy = {
    id: "b",
    enabled: true,
    name: "建仓",
    action: "buy",
    subject: "candidates",
    target: "self",
    time: "next",
    repeat: "daily",
    frequency: "daily",
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
  };
  const sell = {
    ...buy,
    id: "s",
    name: "持有两日卖出",
    action: "sell",
    subject: "holdings",
    frequency: "held",
    every: 2,
  };
  const source = readMarket();
  const config = {
    day: dates[0],
    end,
    initial: 10000,
    lotSize: 100,
    fees: { enabled: true, rate: 1, minimum: 5 },
    selector: {
      id: "custom-gone",
      name: "有报价",
      kind: "select",
      type: "formula",
      params: { conditions: [{ label: "有价格", expr: "C>0" }] },
    },
    item: { name: "次日开盘", kind: "trade", type: "rules", params: { defaults, rules: [buy, sell] } },
  };
  const result = backtest(source, config, [], (d) => {
    mutate(d);
    writer.append(d.day, deflateRawSync(JSON.stringify(d)), orderChanges(d));
  });
  writer.commit({
    ...result,
    id,
    version: source.version,
    coverage: { end: source.days.at(-1) },
    completedAt: new Date().toISOString(),
  });
  return id;
}

test("复算沿用原期末未定日的待买委托，追加行情后成交一次，原回测不变", async (t) => {
  const publish = fixture(t);
  const [a, b, , d] = dates;
  publish([a]);
  const original = archive(a, (detail) => {
    for (const row of detail.rows) delete row.ruleId;
  });
  const before = history.readDay(history.open(original), a);
  assert.equal(before.plans[0].plannedDay, null);
  publish();
  const launched = await start(original, "replay", {
    name: "接续",
    day: b,
    end: d,
    initial: 500,
    fees: false,
  });
  const { account } = await wait(launched);
  assert.deepEqual(account.dates, [a]);
  assert.equal(account.config.initial, 10000);
  assert.equal(account.config.fees.minimum, 5);
  assert.deepEqual((await day(account.id, a)).plans, before.plans);
  await wait(await request("/advance", { id: account.id, asOf: a, target: b }));
  const next = await day(account.id, b);
  assert.equal(next.fills.length, 1);
  assert.equal(next.fills[0].id, before.plans[0].id);
  assert.deepEqual([next.fills[0].shares, next.cash, next.fees], [900, 995, 5]);
  assert.deepEqual(history.readDay(history.open(original), a), before);
  history.remove(original);
  await wait(await request("/advance", { id: account.id, asOf: b, target: d }));
  assert.equal((await day(account.id, d)).assets, 10890);
});

test("复算逐日核对，首个不同交易日即停止且不替换原账户；空仓复用只复制原设置", async (t) => {
  const publish = fixture(t);
  publish();
  const original = archive(dates[2]);
  const { account } = await wait(
    await start(original, "fresh", { name: "另建", lotSize: 1, initial: 1, item: {}, fees: false })
  );
  assert.deepEqual(account.dates, [dates[3]]);
  assert.equal(account.config.initial, 10000);
  assert.equal(account.config.lotSize, 100);
  const first = await day(account.id, dates[3]);
  assert.equal(first.fills.length, 0);
  assert.equal(first.positions.length, 0);
  publish(dates, { changed: true });
  const failed = await wait(await start(original, "replay", { name: "接续" }), "failed");
  assert.match(failed.job.message, /2026-12-08.*不一致/);
  assert.equal(failed.job.completed, 1);
  assert.equal(failed.account, null);
  assert.deepEqual((await request()).account, account);
  assert.equal((await request()).accounts.length, 1);
  assert.deepEqual(await day(account.id, dates[3]), first);
  publish([dates[0], dates[2], dates[3]]);
  await assert.rejects(start(original, "replay", { name: "接续" }), /2026-12-08.*缺少/);
  publish();
  const ok = await wait(await start(original, "replay", { name: "接续" }));
  assert.equal(ok.accounts.length, 2);
  assert.equal((await day(ok.account.id, dates[2])).positions[0].days, 2);
  assert.equal((await day(ok.account.id, dates[2])).plans[0].action, "sell");
  assert.equal(history.list().rows.length, 1);
});

test("中断的回测只允许空仓复用，规则进度差异也不能带入账户", async (t) => {
  const publish = fixture(t);
  publish(dates, { special: true });
  const broken = archive(dates[3]);
  await assert.rejects(start(broken, "replay", { name: "接续" }), /2026-12-09.*中断/);
  publish();
  const mismatch = archive(dates[2], (d) => {
    if (d.day === dates[1]) d.rows[0].progress = { step: 4 };
  });
  const failed = await wait(await start(mismatch, "replay", { name: "接续" }), "failed");
  assert.match(failed.job.message, /2026-12-08.*交易规则/);
  assert.equal((await request()).accounts.length, 0);
  const result = await wait(await start(broken, "fresh", { name: "空仓", day: dates[1] }));
  assert.deepEqual(result.account.dates, [dates[1]]);
  assert.equal((await day(result.account.id, dates[1])).cash, 10000);
});
