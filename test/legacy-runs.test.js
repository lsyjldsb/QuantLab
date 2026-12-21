"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { deflateRawSync, inflateRawSync } = require("node:zlib");
const { backtest } = require("../server/backtest");
const { orderChanges } = require("../server/backtest-orders");
const jobs = require("../server/backtest-jobs");
const history = require("../server/backtest-history");
const legacy = require("../server/legacy-runs");

const days = ["04", "07", "08", "09", "10"].map((d) => "2026-12-" + d);
const [, first, bought, dividend, sold] = days;
const params = (id, date, extra) => new URLSearchParams({ id, date, ...extra });

function archive(t) {
  const base = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, "ql-legacy-"));
  const paths = {
    QUANTLAB_BACKTESTS_DIR: path.join(dir, "old"),
    QUANTLAB_PAPER_DIR: path.join(dir, "new"),
    QUANTLAB_QUOTES_DIR: path.join(dir, "missing"),
    QUANTLAB_INDICES_FILE: path.join(dir, "missing.json"),
  };
  const before = new Map(Object.keys(paths).map((key) => [key, process.env[key]]));
  Object.assign(process.env, paths);
  t.after(() => {
    for (const [key, value] of before)
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    assert.equal(path.dirname(dir), base);
    assert.ok(path.basename(dir).startsWith("ql-legacy-"));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const bars = days.map((date) => ({
    date,
    open: 10,
    high: 10,
    low: 10,
    close: 10,
    volume: 100,
    amount: 10000,
    limitUp: 15,
    limitDown: 5,
    dividend: date === dividend ? 1 : 0,
  }));
  const market = {
    stocks: [{ market: "SH", code: "600001", name: "核对样本", board: "沪市主板" }],
    days,
    bars: (_, day, size = Infinity) => bars.filter((b) => b.date <= day).slice(-size),
  };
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
    name: "建仓",
    enabled: true,
    action: "buy",
    subject: "candidates",
    target: "self",
    time: "next",
    repeat: "daily",
    frequency: "interval",
    every: 5,
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
  };
  const sell = {
    ...buy,
    id: "s",
    name: "清仓",
    action: "sell",
    subject: "holdings",
    frequency: "held",
    every: 2,
  };
  const config = {
    day: first,
    end: sold,
    requestedEnd: sold,
    initial: 10000,
    fees: { enabled: true, rate: 1, minimum: 5 },
    selector: {
      kind: "select",
      name: "原选股",
      type: "formula",
      params: { conditions: [{ label: "有价", expr: "C>0" }] },
    },
    item: { kind: "trade", name: "原交易", type: "rules", params: { defaults, rules: [buy, sell] } },
  };
  const id = randomUUID();
  const writer = history.begin(id);
  const indices = [{ code: "000001", name: "原上证", bars }];
  const result = backtest(market, config, indices, (d) => {
    writer.append(d.day, deflateRawSync(JSON.stringify(d)), orderChanges(d));
  });
  writer.commit({
    ...result,
    id,
    completedAt: "2026-12-12T00:00:00.000Z",
    note: "原备注",
    version: "旧行情",
    indexVersion: "旧指数",
    warnings: [sold + " 期末提示"],
  });
  return { id, record: path.join(paths.QUANTLAB_BACKTESTS_DIR, id), result, market };
}

function unpack(zip) {
  const files = {};
  let i = 0;
  while (zip.readUInt32LE(i) === 0x04034b50) {
    const size = zip.readUInt32LE(i + 18);
    const start = i + 30,
      data = start + zip.readUInt16LE(i + 26);
    const name = zip.toString("utf8", start, data);
    files[name] = inflateRawSync(zip.subarray(data, data + size)).toString();
    i = data + size;
  }
  return files;
}

test("旧回测的任务名称、备注可持久化，已打开的缓存同步更新，原始快照和日结不变", (t) => {
  const { id, record, result } = archive(t);
  const bytes = () => ["snapshot.gz", "days.bin"].map((file) => fs.readFileSync(path.join(record, file)));
  const original = bytes();
  const { rows, skipped } = legacy.list();
  assert.equal(skipped, 0);
  assert.equal(rows[0].legacy, true);
  assert.match(rows[0].name, /原选股.*2026年12月07日/);
  const saved = legacy.result(id);
  assert.equal(saved.legacy, true);
  assert.equal(saved.name, rows[0].name);
  assert.equal(saved.originalEnd, sold);
  assert.deepEqual(saved.account.dates, days.slice(1));
  assert.deepEqual(saved.summary, result.summary);
  assert.deepEqual(saved.timeline, JSON.parse(JSON.stringify(result.timeline)));
  assert.throws(() => legacy.rename(id, "  ", ""), { status: 400 });
  assert.throws(() => legacy.rename(id, "名".repeat(41), ""), { status: 400 });
  assert.throws(() => legacy.rename(id, "名称", "注".repeat(201)), { status: 400 });
  legacy.rename(id, "  名称  ", "  备注  ");
  assert.equal(jobs.getJob(id).result.name, "名称");
  assert.equal(history.open(id).result.name, "名称");
  assert.equal(history.list("名称").rows[0].id, id);
  assert.equal(legacy.result(id).account.config.note, "备注");
  jobs("/api/backtest/note", null, { id, note: "新备注" });
  assert.equal(legacy.result(id).name, "名称");
  assert.equal(legacy.list().rows[0].note, "新备注");
  assert.deepEqual(bytes(), original);
  assert.equal(fs.existsSync(process.env.QUANTLAB_PAPER_DIR), false);
  jobs("/api/backtest/delete", null, { id });
  assert.throws(() => legacy.result(id), { status: 404 });
  assert.equal(legacy.list().rows.length, 0);
});

test("旧回测按查看日累计现金分红、胜率和持股天数，向前切日期时流水和委托无未来结果", async (t) => {
  const { id, result, market } = archive(t);
  const journals = (name, date, extra) => legacy.journal("/api/runs/" + name, params(id, date, extra));
  for (const end of [sold, first, dividend, bought]) {
    const saved = legacy.day(id, end);
    assert.deepEqual(saved.summary, backtest(market, { ...result.config, end }).summary);
    assert.deepEqual(saved.detail, history.readDay(history.open(id), end));
  }
  assert.equal(legacy.day(id, sold).summary.wins, 1);
  assert.throws(() => legacy.day(id, days[0]), { status: 404 });
  const throughEnd = await journals("journal", sold);
  assert.equal(throughEnd.fills.length, 2);
  assert.equal(throughEnd.cycles[0].dividends, 90);
  assert.equal(throughEnd.cycles[0].realized, 80);
  assert.equal((await journals("journal", bought)).cycles[0].end, null);
  assert.equal((await journals("journal", first)).fills.length, 0);
  const orders = await journals("orders", first);
  assert.equal(orders.total, 1);
  assert.equal(orders.rows[0].status, "pending");
  const orderId = orders.rows[0].id;
  const trace = await journals("order", first, { orderId });
  assert.deepEqual(
    trace.events.map((e) => e.kind),
    ["signal"]
  );
  assert.ok((await journals("order", bought, { orderId })).events.some((e) => e.kind === "fill"));
  await assert.rejects(journals("order", first, { orderId: throughEnd.fills[1].id }), { status: 404 });
  assert.equal(fs.existsSync(process.env.QUANTLAB_PAPER_DIR), false);
});

test("旧回测导出采用原快照的基准和设置，仅包含查看日及以前的成交、余额和提示", async (t) => {
  const { id } = archive(t);
  legacy.rename(id, "归档", "核对");
  const files = unpack(await legacy.exportReport(id, first));
  const settings = JSON.parse(files["运行设置.json"]);
  assert.equal(settings.config.name, "归档");
  assert.equal(settings.config.end, first);
  assert.equal(settings.config.requestedEnd, first);
  assert.equal(settings.coverage.baseDay, days[0]);
  assert.match(files["02_每日资产.csv"], /原上证/);
  assert.doesNotMatch(files["04_成交明细.csv"], /SH600001/);
  assert.match(files["05_委托与未成交.csv"], /下一交易日/);
  assert.match(files["10_资金核对.csv"], /一致/);
  assert.ok(files["11_数据说明.csv"]);
  assert.doesNotMatch(Object.values(files).join(""), /2026-12-(08|09|10)|期末提示/);
  const full = unpack(await legacy.exportReport(id));
  assert.match(full["04_成交明细.csv"], /清仓/);
  assert.match(full["09_分红送转.csv"], /900,1,90/);
  await assert.rejects(legacy.exportReport(id, "1990-01-01"), { status: 404 });
  assert.equal(fs.existsSync(process.env.QUANTLAB_PAPER_DIR), false);
});

test("统一任务接口兼容旧日结，损坏的摘要单独跳过，不影响其余任务", async (t) => {
  const { id, record } = archive(t);
  const api = require("../server/api");
  const damaged = randomUUID();
  const folder = path.join(path.dirname(record), damaged);
  fs.mkdirSync(folder);
  const copy = JSON.parse(fs.readFileSync(path.join(record, "summary.json"), "utf8"));
  fs.writeFileSync(
    path.join(folder, "summary.json"),
    JSON.stringify({ ...copy, id: damaged, selector: null })
  );
  const list = await api("/api/runs", new URLSearchParams());
  assert.equal(list.skipped, 1);
  assert.deepEqual(
    list.rows.map((r) => r.id),
    [id]
  );
  const q = params(id, bought);
  await api("/api/runs/rename", q, { id, name: "已整理", note: "保留原日结" });
  const task = await api("/api/runs/result", q);
  assert.equal(task.name, "已整理");
  assert.equal(task.summary.totalDays, 4);
  assert.equal((await api("/api/runs/day", q)).summary.totalDays, 2);
  assert.equal((await api("/api/runs/journal", q)).fills.length, 1);
  assert.equal((await api("/api/runs/orders", q)).total, 1);
  assert.match(unpack(await api("/api/paper/export", q))["04_成交明细.csv"], /建仓/);
  assert.equal(fs.existsSync(process.env.QUANTLAB_PAPER_DIR), false);
});
