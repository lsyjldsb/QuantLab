"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { inflateRawSync } = require("node:zlib");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const jobs = require("../server/backtest-jobs");

const dates = ["2026-01-05", "2026-01-06", "2026-01-07"];
function fixture(t, special = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ql-history-"));
  const env = {
    QUANTLAB_BACKTESTS_DIR: path.join(dir, "records"),
    QUANTLAB_QUOTES_DIR: dir,
    QUANTLAB_INDICES_FILE: path.join(dir, "no-indices.json"),
    QUANTLAB_STRATEGIES_FILE: path.join(dir, "no-strategies.json"),
  };
  const before = new Map(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of before) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
    if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith("ql-history-"))
      fs.rmSync(dir, { recursive: true, force: true });
  });
  const bars = Buffer.alloc(dates.length * 72);
  dates.forEach((_, i) => {
    const p = i * 72;
    bars.writeUInt16LE(i, p);
    for (const k of [4, 8, 12, 16]) bars.writeInt32LE(i === 2 ? 990 : 1000, p + k);
    bars.writeInt32LE(1500, p + 20);
    bars.writeInt32LE(500, p + 24);
    bars.writeDoubleLE(12000, p + 32);
    bars.writeDoubleLE(1200, p + 40);
    bars.writeDoubleLE(1, p + 48);
    if (i === 2) {
      if (special) bars[p + 29] = 1;
      else bars.writeDoubleLE(1, p + 56);
    }
  });
  const hash = createHash("sha256").update(bars).digest("hex");
  fs.writeFileSync(path.join(dir, hash + ".bin"), bars);
  fs.writeFileSync(
    path.join(dir, "index.json"),
    JSON.stringify({
      format: 1,
      days: dates,
      names: ["核对样本"],
      stocks: [["600001", 0, 0, 2, 0, 0, 3]],
      files: [[hash, bars.length]],
    })
  );
  return env;
}
function configuration() {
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
  const rules = [
    {
      id: "buy",
      name: "建仓",
      enabled: true,
      action: "buy",
      subject: "candidates",
      target: "self",
      time: "next",
      frequency: "daily",
      repeat: "daily",
      unfilled: "drop",
      steps: [{ logic: "all", mode: "once", conditions: [] }],
    },
  ];
  return {
    day: dates[0],
    end: dates[2],
    initial: 10000,
    lotSize: 100,
    fees: { enabled: true, rate: 1, minimum: 5 },
    selector: {
      kind: "select",
      name: "价格筛选",
      type: "formula",
      params: { conditions: [{ label: "有收盘价", expr: "C > 0" }] },
    },
    item: { kind: "trade", name: '按规则,"建仓"', type: "rules", params: { defaults, rules } },
    risks: [
      {
        kind: "risk",
        name: "持仓上限",
        type: "guard",
        params: { trigger: "always", action: "single", maxPct: 100 },
      },
    ],
  };
}
const get = (route, params = {}, fn = jobs) => fn("/api/backtest/" + route, new URLSearchParams(params));
const post = (route, params) => jobs("/api/backtest" + (route ? "/" + route : ""), null, params);
async function run(config) {
  const { id } = post("", config);
  let status;
  do {
    await new Promise((r) => setTimeout(r, 15));
    status = get("status", { id });
  } while (status.status === "running");
  assert.equal(status.status, "done", status.message);
  return status.result;
}

function unpack(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const files = {};
  let i = zip.readUInt32LE(end + 16);
  const count = zip.readUInt16LE(end + 10);
  for (let j = 0; j < count; j++) {
    assert.equal(zip.readUInt32LE(i), 0x02014b50);
    const nameLength = zip.readUInt16LE(i + 28);
    const name = zip.toString("utf8", i + 46, i + 46 + nameLength);
    const header = zip.readUInt32LE(i + 42);
    assert.equal(zip.readUInt32LE(header), 0x04034b50);
    const p = header + 30 + nameLength;
    const inflated = inflateRawSync(zip.subarray(p, p + zip.readUInt32LE(i + 20)));
    assert.equal(inflated.length, zip.readUInt32LE(i + 24));
    if (name.endsWith(".csv")) assert.equal(inflated.toString("utf8", 0, 3), "\uFEFF");
    files[name] = inflated.toString();
    i += 46 + nameLength;
  }
  return files;
}

test("04 历史快照独立于后续策略、行情与进程缓存，按原金额和定义导出", { timeout: 15000 }, async (t) => {
  const env = fixture(t);
  const config = configuration();
  const original = await run(config);
  const { id } = original;
  assert.equal(original.summary.assets, 9995);
  assert.equal(original.summary.fees, 5);
  assert.equal(original.summary.dividends, 90);
  assert.equal(original.coverage.stocks, 1);
  assert.ok(original.conventions.some((s) => s.includes("除权")));
  const daily = get("day", { id, date: dates[2] });
  const trace = get("order", { id, orderId: original.fills[0].id });
  post("note", { id, note: "  =TOTAL(1)  " });
  assert.equal(get("history", { q: "total" }).rows[0].id, id);
  const zip = await get("export", { id });
  const files = unpack(zip);
  assert.equal(Object.keys(files).length, 10);
  assert.match(files["01_回测汇总.csv"], /"'=TOTAL\(1\)"/);
  assert.match(files["01_回测汇总.csv"], /按规则,""建仓""/);
  assert.match(files["02_每日资产.csv"], /"2026-01-07",9995,8910,1085/);
  assert.match(files["03_每日持仓.csv"], /SH600001/);
  assert.match(files["04_成交明细.csv"], /900,9000,5,9005/);
  assert.match(files["05_委托与未成交.csv"], /撤销/);
  assert.match(files["07_风控检查.csv"], /持仓上限/);
  assert.match(files["09_分红送转.csv"], /900,1,90/);
  const saved = JSON.parse(files["运行设置.json"]);
  assert.equal(saved.config.selector.params.conditions[0].expr, "C > 0");
  assert.equal(saved.config.fees.minimum, 5);
  config.item.params.rules[0].time = "close";
  config.selector.name = "更名";
  config.risks = [];
  const rerun = await run(config);
  assert.notEqual(rerun.id, id);
  const list = get("history").rows;
  assert.deepEqual(
    list.map((r) => r.id),
    [rerun.id, id]
  );
  assert.equal(get("history", { q: "价格筛选" }).rows.length, 1);
  fs.unlinkSync(path.join(env.QUANTLAB_QUOTES_DIR, "index.json"));
  delete require.cache[require.resolve("../server/backtest-jobs")];
  const restarted = require("../server/backtest-jobs");
  const restored = restarted.getJob(id);
  assert.equal(restored.result.note, "=TOTAL(1)");
  assert.equal(restored.result.config.item.params.rules[0].time, "next");
  assert.equal(restored.result.config.risks.length, 1);
  assert.deepEqual(restored.result.summary, original.summary);
  assert.deepEqual(restarted.readDay(restored, dates[2]), daily);
  const oldTrace = get("order", { id, orderId: original.fills[0].id }, restarted);
  assert.deepEqual(JSON.parse(JSON.stringify(oldTrace)), JSON.parse(JSON.stringify(trace)));
  assert.deepEqual(await get("export", { id }, restarted), zip);
  restarted("/api/backtest/delete", null, { id });
  assert.throws(() => restarted.getJob(id), { status: 404 });
  assert.equal(get("history", {}, restarted).rows[0].id, rerun.id);
});

test("中断只保存并导出已核对交易日，撤销和无效配置不产生记录", { timeout: 15000 }, async (t) => {
  const env = fixture(t, true);
  const config = configuration();
  const cancelled = post("", config);
  assert.equal(post("cancel", cancelled).status, "cancelled");
  assert.throws(() => post("", { ...config, day: "1999-01-01" }));
  assert.equal(get("history").rows.length, 0);
  const { id, interruption, summary } = await run(config);
  assert.equal(interruption.day, dates[2]);
  assert.equal(summary.totalDays, 2);
  assert.equal(get("history").rows[0].checkedEnd, dates[1]);
  const files = unpack(await get("export", { id }));
  assert.match(files["01_回测汇总.csv"], /中断/);
  assert.ok(!files["02_每日资产.csv"].includes(dates[2]));
  assert.throws(() => post("note", { id, note: "a".repeat(201) }), { status: 400 });
  assert.throws(() => post("delete", { id: "../" }), { status: 404 });
  assert.throws(() => get("day", { id, date: "../../" }), { status: 400 });
  assert.equal(fs.readdirSync(env.QUANTLAB_BACKTESTS_DIR).length, 1);
  assert.ok(fs.existsSync(path.join(env.QUANTLAB_QUOTES_DIR, "index.json")));
});
