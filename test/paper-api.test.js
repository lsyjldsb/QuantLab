"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const api = require("../server/api");

const days = ["07", "08", "09", "10", "11", "14", "15"].map((s) => "2026-12-" + s);
const request = (route = "", data, params) => api("/api/paper" + route, new URLSearchParams(params), data);
const day = (id, date) => request("/day", undefined, { id, date });
const start = (config, current = {}) => request("/start", { config, ...current });
const advance = (id, asOf, target, version) => request("/advance", { id, asOf, target, version });
const reset = (id, asOf, confirm) => request("/reset", { id, asOf, confirm });
const latest = async () => (await api("/api/market/status", new URLSearchParams())).version;

function restart() {
  // A completed account must survive the loss of in-memory job data.
  delete require.cache[require.resolve("../server/paper")];
  delete require.cache[require.resolve("../server/paper-store")];
}
async function waitForJob(expected = "done") {
  const deadline = Date.now() + 10000;
  let result = await request();
  while (result.job.status === "running" && Date.now() < deadline) {
    await delay(10);
    result = await request();
  }
  assert.equal(result.job.status, expected, result.job.message);
  return result;
}

function fixture(t) {
  const base = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, "ql-paper-api-"));
  const quotes = path.join(dir, "quotes");
  const indices = path.join(dir, "indices.json");
  const locations = {
    QUANTLAB_PAPER_DIR: path.join(dir, "accounts"),
    QUANTLAB_QUOTES_DIR: quotes,
    QUANTLAB_INDICES_FILE: indices,
  };
  const previous = Object.keys(locations).map((key) => [key, process.env[key]]);
  Object.assign(process.env, locations);
  restart();
  t.after(async () => {
    // If a check fails mid-job, close it before restoring the user's paths.
    try {
      const { job } = await request();
      if (job?.status === "running") await request("/stop", { job: job.id });
    } finally {
      restart();
      for (const [key, value] of previous) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
      assert.equal(path.dirname(dir), base);
      assert.ok(path.basename(dir).startsWith("ql-paper-api-"));
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
    }
  });
  fs.mkdirSync(quotes);
  fs.writeFileSync(
    indices,
    JSON.stringify({
      format: 1,
      SH000001: days.map((d) => [d, 3000, 3000, 3000, 3000, 3000, 1000, 100000]),
    })
  );

  // The same 72-byte day records as a normal offline import. Repacking is
  // allowed to move the stock name inside the dictionary without changing it.
  return (dates, { firstPrice = 1000, repack = false } = {}) => {
    const index = Number(repack);
    const records = Buffer.alloc(72 * dates.length);
    for (const [i, date] of dates.entries()) {
      const offset = i * 72;
      const open = date <= days[2] ? 1000 : 1100;
      const close = i === 0 ? firstPrice : 1100;
      records.writeUInt16LE(i, offset);
      records.writeUInt16LE(index, offset + 2);
      const prices = [open, Math.max(open, close), Math.min(open, close), close, 2000, 500];
      prices.forEach((price, j) => records.writeInt32LE(price, offset + 4 + j * 4));
      records.writeDoubleLE(100000, offset + 32);
      records.writeDoubleLE(1000, offset + 40);
      records.writeDoubleLE(1, offset + 48);
    }
    const id = createHash("sha256").update(records).digest("hex");
    fs.writeFileSync(path.join(quotes, id + ".bin"), records);
    const manifest = {
      format: 1,
      days: dates,
      names: repack ? ["", "甲股"] : ["甲股"],
      stocks: [["600001", index, 0, dates.length - 1, 0, 0, dates.length]],
      files: [[id, records.length]],
    };
    fs.writeFileSync(path.join(quotes, "index.json"), JSON.stringify(manifest));
  };
}

function config(end = days[0], day = days[0]) {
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
  const buy = {
    id: "buy",
    name: "建仓",
    enabled: true,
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
    id: "sell",
    name: "持有两日后清仓",
    action: "sell",
    subject: "holdings",
    frequency: "held",
    every: 2,
  };
  return {
    name: "测试账户",
    day,
    end,
    initial: 10000,
    lotSize: 100,
    fees: { enabled: true, rate: 1, minimum: 5 },
    item: { kind: "trade", type: "rules", params: { defaults, rules: [buy, sell] } },
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "有价格", expr: "C>0" }] } },
  };
}

test("05 建账后跨重启分段推进，同一日期重复提交只交易一次，回看不前移账户", async (t) => {
  fixture(t)(days);
  assert.equal((await request()).account, null);
  await assert.rejects(start({ ...config(), name: "  " }), /账户名称/);
  await start(config());
  const { account } = await waitForJob();
  const { id } = account;
  const [a, b, c, d] = days;
  const first = await day(id, a);
  assert.equal(first.detail.reserved, 10000);
  assert.equal(first.detail.fills.length, 0);
  await assert.rejects(day(id, b), { status: 404 });
  restart();
  assert.deepEqual((await request()).account, account);
  const left = await advance(id, a, b);
  const right = await advance(id, a, b);
  assert.equal(left.job.id, right.job.id);
  const oneStep = await waitForJob();
  assert.deepEqual(oneStep.account.dates, [a, b]);
  assert.deepEqual((await advance(id, a, b)).account, oneStep.account);
  const second = await day(id, b);
  assert.deepEqual(
    second.detail.fills.map((f) => [f.shares, f.fee]),
    [[900, 5]]
  );
  assert.deepEqual([second.detail.assets, second.detail.available], [10895, 995]);
  await assert.rejects(advance(id, a, c), { status: 409 });
  await advance(id, b, d);
  const batch = await waitForJob();
  assert.equal(batch.job.completed, 2);
  assert.equal((await day(id, c)).detail.positions[0].days, 2);
  const sold = await day(id, d);
  assert.deepEqual([sold.summary.assets, sold.summary.fees, sold.summary.closed], [10890, 10, 1]);
  assert.deepEqual(await day(id, a), first);
  assert.deepEqual(await day(id, b), second);
  assert.deepEqual((await request()).account.dates, [a, b, c, d]);
});

test("05 停止复位重算保留旧结果，直接复位清除持仓并隔离迟到请求", async (t) => {
  fixture(t)(days);
  const asOf = days[1];
  await start(config(asOf));
  const { account } = await waitForJob();
  const { id } = account;
  const before = await day(id, asOf);
  assert.equal(before.detail.positions.length, 1);
  await assert.rejects(reset(id, asOf, false), /确认/);
  const replacement = { ...config(days.at(-1)), initial: 20000 };
  await assert.rejects(start(replacement, { id, asOf }), /确认/);
  const { job } = await start(replacement, { id, asOf, confirm: true });
  await assert.rejects(reset(id, asOf, true), { status: 409 });
  await request("/stop", { job: job.id });
  assert.deepEqual((await waitForJob("stopped")).account, account);
  restart();
  assert.deepEqual(await day(id, asOf), before);
  const result = await reset(id, asOf, true);
  assert.notEqual(result.account.id, id);
  assert.equal(result.account.config.initial, 10000);
  assert.deepEqual(result.account.dates, []);
  await assert.rejects(advance(id, asOf, days[2]), { status: 409 });
  await assert.rejects(day(id, asOf), { status: 409 });
  await start({ ...config(days[3], days[3]), initial: 30000 }, { id: result.account.id });
  const { account: fresh } = await waitForJob();
  const first = await day(fresh.id, days[3]);
  assert.deepEqual(first.detail.positions, []);
  assert.deepEqual([first.detail.assets, first.summary.fees, first.summary.totalDays], [30000, 0, 1]);
});

test("05 只追加行情和重排名称字典可续算，已用预热日被修改时暂停，恢复后可重试", async (t) => {
  const write = fixture(t);
  write(days.slice(0, 2));
  const oldVersion = await latest();
  await start(config(days[1], days[1]));
  const {
    account: { id },
  } = await waitForJob();
  const signal = await day(id, days[1]);
  assert.equal(signal.detail.plans[0].plannedDay, null);
  write(days.slice(0, 3), { repack: true });
  await assert.rejects(advance(id, days[1], days[2], oldVersion), { status: 409 });
  await advance(id, days[1], days[2], await latest());
  await waitForJob();
  assert.equal((await day(id, days[2])).detail.fills[0].plannedDay, days[2]);
  assert.deepEqual(await day(id, days[1]), signal);
  write(days, { firstPrice: 999 });
  await advance(id, days[2], days[3]);
  const blocked = await waitForJob("failed");
  assert.match(blocked.job.message, /2026-12-07/);
  assert.deepEqual(blocked.account.dates, days.slice(1, 3));
  assert.deepEqual(await day(id, days[1]), signal);
  write(days, { repack: true });
  restart();
  await advance(id, days[2], days.at(-1));
  assert.deepEqual((await waitForJob()).account.dates, days.slice(1));
});

test("05 日历缺口仅提交完整日期，失败的复位重算不会替换原账户", async (t) => {
  const write = fixture(t);
  write([days[0], days[1], days[3]]);
  await start(config(days[3]));
  const { account, job } = await waitForJob("failed");
  assert.match(job.message, /2026-12-09/);
  assert.deepEqual(account.dates, days.slice(0, 2));
  const args = { id: account.id, asOf: days[1], confirm: true };
  await start({ ...config(days[3]), initial: 20000 }, args);
  assert.deepEqual((await waitForJob("failed")).account, account);
  write(days);
  await advance(account.id, days[1], days[3]);
  assert.deepEqual((await waitForJob()).account.dates, days.slice(0, 4));
  assert.equal((await day(account.id, days[3])).summary.assets, 10890);
  await start({ ...config(days[3]), initial: 20000 }, { ...args, asOf: days[3] });
  const { account: replacement } = await waitForJob();
  assert.notEqual(replacement.id, account.id);
  assert.equal(replacement.config.initial, 20000);
  await assert.rejects(day(account.id, days[3]), { status: 409 });
});
