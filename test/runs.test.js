"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { backtest } = require("../server/backtest");
const { compare } = require("../server/backtest-compare");
const { readMarket } = require("../server/quotes");
const { readIndices } = require("../server/indices");
const store = require("../server/paper-store");
const runs = require("../server/runs");

const days = ["11", "14", "15", "16"].map((n) => "2026-12-" + n);
const call = (route, body) => require("../server/paper")("/api/paper/" + route, null, body);
function restart() {
  for (const name of ["paper", "runs", "paper-report"])
    delete require.cache[require.resolve("../server/" + name)];
  return require("../server/runs");
}
async function done(id) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const r = runs.list().rows.find((row) => row.id === id);
    if (r.job.status !== "running" || Date.now() >= deadline) {
      assert.equal(r.job.status, "done", r.job.message);
      return r;
    }
    await delay(8);
  }
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ql-unified-"));
  const env = {
    QUANTLAB_PAPER_DIR: path.join(root, "paper"),
    QUANTLAB_BACKTESTS_DIR: path.join(root, "backtests"),
    QUANTLAB_QUOTES_DIR: root,
    QUANTLAB_INDICES_FILE: path.join(root, "indices.json"),
    QUANTLAB_STRATEGIES_FILE: path.join(root, "strategies.json"),
  };
  const before = Object.keys(env).map((k) => [k, process.env[k]]);
  Object.assign(process.env, env);
  t.after(() => {
    try {
      for (const { id, job } of runs.list().rows)
        if (job?.status === "running") call("stop", { id, job: job.id });
    } finally {
      for (const [k, v] of before)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
      assert.match(path.basename(root), /^ql-unified-/);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  });
  const bytes = Buffer.alloc(days.length * 72);
  days.forEach((day, i) => {
    const offset = i * 72;
    bytes.writeUInt16LE(i, offset);
    for (const field of [4, 8, 12, 16]) bytes.writeInt32LE(i === 3 ? 1100 : 1000, offset + field);
    bytes.writeInt32LE(1200, offset + 20);
    bytes.writeInt32LE(800, offset + 24);
    bytes.writeDoubleLE(1e6, offset + 32);
    bytes.writeDoubleLE(1e5, offset + 40);
    bytes.writeDoubleLE(1, offset + 48);
  });
  const digest = createHash("sha256").update(bytes).digest("hex");
  fs.writeFileSync(path.join(root, digest + ".bin"), bytes);
  fs.writeFileSync(
    path.join(root, "index.json"),
    JSON.stringify({
      format: 1,
      days,
      names: ["测试股"],
      stocks: [["600001", 0, 0, days.length - 1, 0, 0, days.length]],
      files: [[digest, bytes.length]],
    })
  );
  fs.writeFileSync(
    env.QUANTLAB_INDICES_FILE,
    JSON.stringify({
      format: 1,
      SH000001: days.map((date, i) => [date, 100 + i, 100 + i, 100 + i, 100 + i]),
    })
  );
  return env;
}

function config(name, end = days[1]) {
  return {
    name,
    note: "每天收盘",
    day: days[1],
    end,
    initial: 100000,
    selector: {
      kind: "select",
      type: "formula",
      name: "有行情",
      params: { conditions: [{ label: "价格", expr: "C>0" }] },
    },
    item: {
      kind: "trade",
      type: "rules",
      name: "次日买入",
      params: {
        defaults: {
          range: "all",
          order: "amount",
          held: "before",
          base: "assets",
          budget: 20,
          distribution: "equal",
          portion: 100,
          shortage: "scale",
        },
        rules: [
          {
            id: "buy",
            name: "买入",
            enabled: true,
            action: "buy",
            subject: "candidates",
            target: "self",
            time: "next",
            repeat: "daily",
            frequency: "daily",
            unfilled: "drop",
            steps: [{ logic: "all", mode: "once", conditions: [] }],
          },
        ],
      },
    },
    risks: [
      {
        kind: "risk",
        name: "仓位上限",
        type: "guard",
        params: { trigger: "always", action: "single", maxPct: 100 },
      },
    ],
  };
}

test("统一任务单日开始，接续只追加日结，回到原期末不显示后续成交", async (t) => {
  const env = fixture(t);
  assert.deepEqual(runs.list(), { rows: [] });
  const {
    account: { id },
  } = call("start", { create: true, unified: true, config: config("甲") });
  const initial = runs.list().rows[0];
  assert.equal(initial.job.status, "running");
  assert.equal(initial.summary, null);
  assert.equal(initial.checkedEnd, null);
  await assert.rejects(runs.result(id), { status: 422 });
  const first = await done(id);
  assert.deepEqual(
    [first.name, first.selector, first.item, first.risks],
    ["甲", "有行情", "次日买入", ["仓位上限"]]
  );
  assert.ok(Number.isFinite(Date.parse(first.createdAt)));
  assert.equal(first.end, days[1]);
  assert.equal(first.checkedEnd, days[1]);
  const read = t.mock.method(store, "readDay");
  runs.list();
  runs.list();
  assert.equal(read.mock.callCount(), 0);
  const one = await runs.result(id);
  assert.equal(one.timeline[0].reserved, 20000);
  assert.equal(one.timeline[0].available, 80000);
  assert.equal(one.orderCount, 1);
  assert.deepEqual(one.fills, []);
  const statement = path.join(env.QUANTLAB_PAPER_DIR, id, days[1] + ".day");
  const before = fs.readFileSync(statement);
  call("advance", { id, asOf: days[1], target: days[3] });
  const extended = await done(id);
  assert.equal(extended.checkedEnd, days[3]);
  assert.equal(extended.end, days[1]);
  assert.equal(extended.createdAt, first.createdAt);
  assert.ok(extended.completedAt >= first.completedAt);
  read.mock.resetCalls();
  const view = await runs.result(id);
  assert.deepEqual(
    read.mock.calls.map((c) => c.arguments[1]),
    days.slice(2)
  );
  assert.equal(view.originalEnd, days[1]);
  assert.equal(view.config.end, days[3]);
  assert.equal(view.account.config.end, days[1]);
  assert.equal(view.timeline[1].buys, 1);
  assert.equal(view.fills.length, 1);
  assert.equal(view.summary.assets, 102000);
  assert.deepEqual(view.benchmarks[0].values, [1, 2, 3]);
  assert.deepEqual(view.summary, extended.summary);
  for (const action of ["start", "reset"])
    assert.throws(() => call(action, { id, asOf: days[3], confirm: true, config: config("重算") }), {
      status: 409,
    });
  const expected = backtest(readMarket(), config("甲", days[3]), readIndices().indices);
  assert.deepEqual(compare(view, expected).differences, []);
  assert.ok(compare(view, expected).sameDates);
  assert.deepEqual(view.summary, expected.summary);
  const prefix = await runs.result(id, days[1]);
  assert.deepEqual(prefix.timeline, one.timeline);
  assert.deepEqual(prefix.summary, one.summary);
  assert.deepEqual(prefix.account.dates, [days[1]]);
  assert.equal(prefix.account.receipt, undefined);
  assert.deepEqual(prefix.fills, []);
  assert.equal(prefix.orderCount, 1);
  assert.deepEqual(prefix.benchmarks[0].values, [1]);
  assert.equal(prefix.coverage.end, days[1]);
  assert.equal(prefix.coverage.indices[0].end, days[1]);
  assert.equal(prefix.config.requestedEnd, days[1]);
  const api = require("../server/api");
  const get = (url, params) => api("/api/" + url, new URLSearchParams(params));
  assert.equal((await get("runs")).rows[0].originalEnd, days[1]);
  assert.deepEqual((await get("runs/result", { id, date: days[1] })).summary, prefix.summary);
  assert.equal((await get("runs/day", { id, date: days[1] })).detail.positions.length, 0);
  assert.equal((await get("runs/day", { id, date: days[2] })).detail.positions.length, 1);
  assert.equal((await get("paper/export", { id, date: days[1] })).readUInt32LE(0), 0x04034b50);
  assert.deepEqual(fs.readFileSync(statement), before);
  assert.equal(fs.existsSync(env.QUANTLAB_BACKTESTS_DIR), false);
  assert.equal(runs.list().rows.length, 1);
  assert.deepEqual(store.active(id).dates, days.slice(1));
  await assert.rejects(runs.result(id, days[0]), { status: 404 });
  await assert.rejects(runs.result(""), { status: 404 });
});

test("旧账户与统一任务在同一列表，重启后改名、比较和删除相互隔离", async (t) => {
  const env = fixture(t);
  const old = call("start", { create: true, config: config("旧账户", days[2]) }).account.id;
  await done(old);
  assert.equal(store.active(old).originalEnd, undefined);
  const copy = { ...config("乙", days[2]), initial: 50000, risks: [] };
  const id = call("start", { unified: true, config: copy }).account.id;
  await done(id);
  call("rename", { id, asOf: days[2], name: " 新名称 ", note: "备注" });
  const reloaded = restart();
  assert.equal(reloaded.list().rows.length, 2);
  const a = await reloaded.result(old),
    b = await reloaded.result(id);
  assert.equal(a.originalEnd, days[2]);
  assert.ok(Number.isFinite(Date.parse(a.completedAt)));
  assert.deepEqual([b.name, b.note], ["新名称", "备注"]);
  assert.deepEqual(b.config.risks, []);
  const diff = compare(a, b);
  assert.ok(diff.sameDates);
  assert.equal(diff.first.plan.day, days[1]);
  assert.equal(diff.first.fill.day, days[2]);
  fs.unlinkSync(env.QUANTLAB_INDICES_FILE);
  assert.deepEqual((await reloaded.result(old)).benchmarks, []);
  call("delete", { id, asOf: days[2], confirm: true });
  assert.deepEqual(
    reloaded.list().rows.map((row) => row.id),
    [old]
  );
  await assert.rejects(reloaded.result(id), { status: 404 });
  assert.equal((await reloaded.result(old)).summary.assets, a.summary.assets);
});

test("中断后重启能从完整日继续，重复推进同一日期不会多发委托", async (t) => {
  fixture(t);
  const {
    account: { id },
    job,
  } = call("start", { unified: true, config: config("跟踪", days[3]) });
  call("stop", { id, job: job.id });
  assert.equal(runs.list().rows[0].job.status, "stopped");
  call("advance", { id, target: days[1] });
  await done(id);
  const first = store.active(id);
  store.publish({ ...first, target: days[3], receipt: undefined });
  const reloaded = restart();
  assert.equal(reloaded.list().rows[0].job.status, "stopped");
  assert.ok((await reloaded.result(id)).interruption);
  const batch = { id, asOf: days[1], target: days[3] };
  const live = call("advance", batch);
  assert.equal(call("advance", batch).job.id, live.job.id);
  await done(id);
  assert.deepEqual(call("advance", batch).account.dates, days.slice(1));
  const result = await reloaded.result(id);
  assert.equal(result.originalEnd, days[3]);
  assert.equal(result.interruption, undefined);
  assert.equal(result.fills.length, 1);
  assert.equal(result.orderCount, 1);
});
