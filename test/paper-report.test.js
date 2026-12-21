"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { deflateRawSync, inflateRawSync } = require("node:zlib");
const { settings, paperRunner, backtest } = require("../server/backtest");
const store = require("../server/paper-store");
const api = require("../server/api");

const days = ["04", "07", "08", "09"].map((n) => "2026-12-" + n);
const cfg = {
  day: days[1],
  end: days[3],
  requestedEnd: days[3],
  initial: 10000,
  lotSize: 100,
  fees: { enabled: true, minimum: 5, rate: 1 },
  selector: {
    name: "有价",
    kind: "select",
    type: "formula",
    params: { conditions: [{ label: "价格", expr: "C>0" }] },
  },
  item: {
    name: "次日交易",
    kind: "trade",
    type: "rules",
    params: {
      defaults: {
        range: "all",
        order: "amount",
        held: "before",
        base: "assets",
        budget: 100,
        distribution: "equal",
        portion: 100,
        shortage: "scale",
      },
      rules: ["buy", "sell"].map((action) => ({
        id: action,
        name: action,
        action,
        enabled: true,
        subject: action === "buy" ? "candidates" : "holdings",
        target: "self",
        repeat: "daily",
        frequency: "daily",
        time: "next",
        unfilled: "drop",
        steps: [{ logic: "all", mode: "once", conditions: [] }],
      })),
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
function fixture(t) {
  const root = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, "ql-paper-report-"));
  const env = {
    QUANTLAB_PAPER_DIR: path.join(dir, "paper"),
    QUANTLAB_INDICES_FILE: path.join(dir, "indices.json"),
  };
  const prior = Object.keys(env).map((k) => [k, process.env[k]]);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of prior)
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    assert.equal(path.dirname(dir), root);
    assert.match(path.basename(dir), /^ql-paper-report-/);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const bars = days.map((date, i) => {
    const p = i === 3 ? 11 : 10;
    return {
      date,
      open: p,
      high: p,
      low: p,
      close: p,
      amount: 10000,
      volume: 1000,
      limitUp: p + 1,
      limitDown: p - 1,
      dividend: i === 3 ? 1 : 0,
    };
  });
  const market = {
    days,
    stocks: [{ market: "SH", code: "600001", name: "测试股", board: "沪市主板" }],
    bars: (stock, d, n = Infinity) => bars.filter((b) => b.date <= d).slice(-n),
  };
  fs.writeFileSync(
    env.QUANTLAB_INDICES_FILE,
    JSON.stringify({
      format: 1,
      SH000001: days.map((d, i) => [d, 100 + i, 100 + i, 100 + i, 100 + i]),
      SZ399001: days.slice(1).map((d) => [d, 100, 100, 100, 100]),
    })
  );
  const config = { ...settings(market, cfg), name: "账户甲", note: "=SUM(1)" };
  const runner = paperRunner(market, config);
  let account = store.begin(config);
  for (const day of days.slice(1)) {
    const { detail, summary } = runner.next();
    const version = (day === days[3] ? "2" : "1").repeat(20);
    account = store.saveDay(
      account,
      {
        day,
        version,
        checkpoint: Buffer.alloc(0),
        detail: deflateRawSync(JSON.stringify({ detail, summary, baseDay: days[0], version })),
      },
      cfg.end,
      true
    );
  }
  const request = (route, date) => api("/api/paper/" + route, new URLSearchParams({ id: account.id, date }));
  return { request, account, market };
}
function unpack(bytes) {
  const files = {};
  let cursor = 0;
  while (bytes.readUInt32LE(cursor) === 0x04034b50) {
    const body = cursor + 30 + bytes.readUInt16LE(cursor + 26);
    const name = bytes.toString("utf8", cursor + 30, body);
    cursor = body + bytes.readUInt32LE(cursor + 18);
    files[name] = inflateRawSync(bytes.subarray(body, cursor)).toString("utf8");
  }
  return files;
}
test("账户表现跟随查看日，切回历史不泄漏后续盈亏、分红或胜率", async (t) => {
  const { request, account, market } = fixture(t);
  const latest = await request("performance", days[3]);
  assert.deepEqual(latest.summary, backtest(market, cfg).summary);
  assert.equal(latest.summary.wins, 1);
  assert.equal(latest.summary.dividends, 90);
  assert.deepEqual(latest.benchmarks[0].values, [1, 2, 3]);
  assert.deepEqual(latest.benchmarks[1].values, [null, null, null]);
  const prior = await request("performance", days[2]);
  assert.deepEqual(
    prior.timeline.map((r) => [r.buys, r.sells]),
    [
      [0, 0],
      [1, 0],
    ]
  );
  assert.deepEqual(prior.benchmarks[0].values, [1, 2]);
  assert.equal(prior.summary.winRate, null);
  assert.equal(prior.summary.dividends, 0);
  assert.equal(prior.summary.fees, 5);
  assert.equal(prior.version, "1".repeat(20));
  assert.deepEqual(store.active(account.id), JSON.parse(JSON.stringify(account)));
  await assert.rejects(request("performance", days[0]), { status: 404 });
  await assert.rejects(request("export", "2026-12-11"), { status: 404 });
});
test("模拟导出只读已确认的日结，持仓、预留、后续委托及设置按所选日期截断", async (t) => {
  const { request, account } = fixture(t);
  const full = unpack(await request("export", days[3]));
  assert.match(full["01_模拟账户汇总.csv"], /账户甲/);
  assert.match(full["01_模拟账户汇总.csv"], /"'=SUM\(1\)"/);
  assert.match(full["04_成交明细.csv"], /清仓/);
  assert.match(full["07_风控检查.csv"], /仓位上限/);
  assert.match(full["09_分红送转.csv"], /900,1,90/);
  assert.match(full["11_数据说明.csv"], /分红/);
  const prior = unpack(await request("export", days[2]));
  assert.equal(Object.keys(prior).length, 12);
  assert.ok(Object.values(prior).every((s) => !s.includes(days[3])));
  assert.match(prior["04_成交明细.csv"], /900,9000,5,9005/);
  assert.doesNotMatch(prior["04_成交明细.csv"], /清仓/);
  assert.match(prior["05_委托与未成交.csv"], /待执行/);
  assert.match(prior["10_资金核对.csv"], /10000,0,0,9005,995,10000,0,9005,995,0,995,9000,9995,"一致"/);
  const saved = JSON.parse(prior["运行设置.json"]);
  assert.equal(saved.config.name, "账户甲");
  assert.equal(saved.config.fees.minimum, 5);
  assert.equal(saved.config.end, days[2]);
  assert.equal(saved.coverage.end, days[2]);
  assert.equal(saved.version, "1".repeat(20));
  assert.equal(store.active(account.id).dates.at(-1), days[3]);
  store.remove(account.id);
  await assert.rejects(request("performance", days[2]), { status: 409 });
});
