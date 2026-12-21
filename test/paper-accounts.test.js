"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const api = require("../server/api");
const store = require("../server/paper-store");
const { updateLibrary } = require("../server/library");

const days = ["07", "08", "09", "10"].map((x) => "2026-12-" + x);
const call = (route = "", body, params) => api("/api/paper" + route, new URLSearchParams(params), body);
const state = (id) => call("", undefined, { id });
const create = (config) => call("/start", { create: true, config });
const select = (id) => call("/select", { id });
const day = (id, date) => call("/day", undefined, { id, date });
function restart() {
  delete require.cache[require.resolve("../server/paper")];
}
async function done(id) {
  const deadline = Date.now() + 10000;
  let result = await state(id);
  while (result.job?.status === "running" && Date.now() < deadline) {
    await delay(8);
    result = await state(id);
  }
  assert.equal(result.job?.status, "done", result.job?.message);
  return result.account;
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ql-paper-account-"));
  const folder = path.join(root, "accounts");
  const env = {
    QUANTLAB_PAPER_DIR: folder,
    QUANTLAB_QUOTES_DIR: root,
    QUANTLAB_INDICES_FILE: path.join(root, "indices.json"),
    QUANTLAB_STRATEGIES_FILE: path.join(root, "strategies.json"),
  };
  const before = Object.keys(env).map((k) => [k, process.env[k]]);
  Object.assign(process.env, env);
  restart();
  t.after(async () => {
    try {
      for (const { id, running } of (await call()).accounts) {
        if (running) await call("/stop", { id, job: (await state(id)).job.id });
      }
    } finally {
      restart();
      for (const [k, v] of before) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
      assert.match(path.basename(root), /^ql-paper-account-/);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  const bytes = Buffer.alloc(days.length * 72);
  days.forEach((d, i) => {
    const start = i * 72;
    bytes.writeUInt16LE(i, start);
    for (const offset of [4, 8, 12, 16]) bytes.writeInt32LE(1000, start + offset);
    bytes.writeInt32LE(1200, start + 20);
    bytes.writeInt32LE(800, start + 24);
    bytes.writeDoubleLE(1e6, start + 32);
    bytes.writeDoubleLE(1e5, start + 40);
    bytes.writeDoubleLE(1, start + 48);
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
  return folder;
}

function settings(name, end = days[0], initial = 10000) {
  const selector = {
    kind: "select",
    name: "有行情",
    type: "formula",
    params: { conditions: [{ label: "有价格", expr: "C>0" }] },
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
  const rule = {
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
  };
  const item = { kind: "trade", type: "rules", name: "持有", params: { defaults, rules: [rule] } };
  return { name, day: days[0], end, initial, selector, item };
}

test("旧账户无损迁移，切换和改名不推进，复制设置从空仓开始", async (t) => {
  const folder = fixture(t);
  const created = await create(settings("旧账户", days[1]));
  const old = await done(created.account.id);
  const snapshot = await day(old.id, days[1]);
  assert.equal(snapshot.detail.positions[0].shares, 1000);
  const manifest = path.join(folder, "account.json");
  fs.writeFileSync(manifest, JSON.stringify(old));
  restart();
  assert.deepEqual((await call()).account, old);
  assert.equal(JSON.parse(fs.readFileSync(manifest)).format, 1);
  await assert.rejects(create(settings(" 旧账户 ")), /同名/);
  const config = { ...old.config, name: "复制账户", day: days[2], end: days[2], initial: 30000 };
  const copy = await done((await create(config)).account.id);
  assert.equal(JSON.parse(fs.readFileSync(manifest)).format, 2);
  const first = await day(copy.id, days[2]);
  assert.deepEqual(first.detail.positions, []);
  assert.deepEqual([first.detail.assets, first.detail.reserved], [30000, 30000]);
  assert.equal((await state(old.id)).accounts.length, 2);
  assert.equal((await call()).account.id, copy.id);
  const renamed = await call("/rename", {
    id: old.id,
    asOf: days[1],
    name: " 继续跟踪 ",
    note: " 备注 ",
    initial: 10,
  });
  assert.equal(renamed.account.config.name, "继续跟踪");
  assert.equal(renamed.account.config.note, "备注");
  assert.equal(renamed.account.config.initial, 10000);
  assert.deepEqual(await day(old.id, days[1]), snapshot);
  await assert.rejects(call("/rename", { id: old.id, asOf: days[1], name: "复制账户" }), /同名/);
  await assert.rejects(call("/rename", { id: old.id, asOf: days[0], name: "未生效" }), { status: 409 });
  await select(old.id);
  restart();
  assert.deepEqual((await call()).account, renamed.account);
  assert.deepEqual((await state(copy.id)).account, copy);
  const inactive = await call("/journal", undefined, { id: copy.id, date: days[2] });
  assert.deepEqual(inactive.fills, []);
  assert.equal((await call()).account.id, old.id);
});

test("两账户并行结算，切换、停止、复位和删除仅作用于指定账户", async (t) => {
  const folder = fixture(t);
  const a = await create(settings("甲", days[2]));
  const b = await create(settings("乙", days[1], 20000));
  const id = a.account.id,
    other = b.account.id;
  assert.deepEqual(
    b.accounts.map((r) => r.running),
    [true, true]
  );
  await select(id);
  assert.equal((await call("/stop", { id, job: b.job.id })).job.status, "running");
  await assert.rejects(call("/delete", { id: other, confirm: true }), { status: 409 });
  const stopped = await call("/stop", { id, job: a.job.id });
  assert.equal(stopped.job.status, "stopped");
  assert.equal((await done(other)).dates.length, 2);
  assert.equal((await call()).account.id, id);
  const before = await day(other, days[1]);
  assert.equal(before.detail.positions[0].shares, 2000);
  await call("/advance", { id, target: days[2] });
  await select(other);
  await done(id);
  assert.equal((await call()).account.id, other);
  assert.equal((await day(id, days[2])).detail.positions[0].shares, 1000);
  const reset = await call("/reset", { id, asOf: days[2], confirm: true });
  assert.deepEqual(reset.account.dates, []);
  assert.equal(reset.accounts.length, 2);
  assert.equal((await call()).account.id, other);
  assert.equal(store.active(id), null);
  assert.equal(fs.existsSync(path.join(folder, id)), false);
  await assert.rejects(call("/advance", { id, asOf: days[2], target: days[3] }), { status: 409 });
  await assert.rejects(day(id, days[1]), { status: 409 });
  const fresh = reset.account.id;
  await assert.rejects(call("/delete", { id: fresh }), /确认/);
  await call("/delete", { id: fresh, confirm: true });
  assert.deepEqual(await day(other, days[1]), before);
  assert.deepEqual(
    (await call()).accounts.map((r) => r.id),
    [other]
  );
  await assert.rejects(select(fresh), { status: 409 });
  const last = await call("/delete", { id: other, asOf: days[1], confirm: true });
  assert.equal(last.account, null);
  assert.deepEqual(last.accounts, []);
  assert.equal(last.job, null);
  restart();
  assert.equal((await call()).account, null);
});

test("策略更新和删除不影响账户已保存的组合，重算完成后只替换来源账户", async (t) => {
  fixture(t);
  const config = settings("甲");
  const saved = updateLibrary("save", { revision: 0, item: config.selector });
  config.selector = saved.items[0];
  const a = await done((await create(config)).account.id);
  const b = await done((await create(settings("乙"))).account.id);
  const changed = structuredClone(a.config.selector);
  changed.params.conditions[0].expr = "C<0";
  updateLibrary("save", { id: changed.id, revision: 1, item: changed });
  updateLibrary("delete", { id: changed.id, revision: 2 });
  restart();
  await call("/advance", { id: a.id, asOf: days[0], target: days[1] });
  assert.deepEqual((await done(a.id)).config, a.config);
  assert.equal((await day(a.id, days[1])).detail.selected, 1);
  const replaced = await call("/start", {
    id: a.id,
    asOf: days[1],
    confirm: true,
    config: settings("甲", days[3], 5000),
  });
  assert.equal(replaced.account.id, a.id);
  assert.equal(replaced.job.replace, true);
  const result = await done(a.id);
  assert.notEqual(result.id, a.id);
  assert.equal(result.config.initial, 5000);
  assert.equal((await day(result.id, days[3])).detail.positions[0].shares, 500);
  assert.deepEqual((await call()).account, b);
  assert.deepEqual(
    (await call()).accounts.map((r) => r.id),
    [result.id, b.id]
  );
  await assert.rejects(call("/delete", { id: a.id, asOf: days[1], confirm: true }), { status: 409 });
});

test("账户目录写入失败保留被删账户、其他账户和上次选择", async (t) => {
  const folder = fixture(t);
  const a = await done((await create(settings("甲"))).account.id);
  const b = await done((await create(settings("乙"))).account.id);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (src, dest) => {
    if (dest === path.join(folder, "account.json")) throw Error("disk full");
    return rename(src, dest);
  });
  await assert.rejects(call("/delete", { id: a.id, asOf: days[0], confirm: true }), { status: 500 });
  await assert.rejects(call("/rename", { id: b.id, asOf: days[0], name: "不应生效" }), { status: 500 });
  await assert.rejects(select(a.id), { status: 500 });
  mock.mock.restore();
  restart();
  assert.deepEqual((await call()).account, b);
  assert.deepEqual((await state(a.id)).account, a);
  assert.equal((await day(a.id, days[0])).detail.reserved, 10000);
});
