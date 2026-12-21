"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readMarket } = require("../server/quotes");
const { series, members } = require("../server/breadth");

const days = ["2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16"];
const [first, prev, day, next] = days;

function stock(code, board, history) {
  const market = code.startsWith("6") ? "SH" : "SZ";
  const data = history.map(([date, changes]) => ({
    date,
    name: "历史名称",
    close: 10,
    factor: 1,
    volume: 100,
    amount: 1000,
    ...changes,
  }));
  return { code, board, market, sector: "当前行业", name: "当前名称", data };
}

function fixture(stocks) {
  return {
    days,
    stocks,
    version: "v1",
    reads: 0,
    bars(source, end, n) {
      this.reads++;
      return source.data.filter((bar) => bar.date <= end).slice(-n);
    },
  };
}

test("按日计算可比前收，跨停牌或缺日不追溯更早收盘，独立统计成交额和收盘封板", () => {
  const m = fixture([
    stock("600001", "沪市主板", [[prev], [day, { close: 5, factor: 2, high: 6, limitUp: 6, limitDown: 4 }]]),
    stock("600002", "沪市主板", [[first], [day, { close: 11, limitUp: 11, limitDown: 9 }]]),
    stock("600003", "沪市主板", [
      [prev, { suspended: true }],
      [day, { close: 9, limitUp: 11, limitDown: 9 }],
    ]),
    stock("600004", "沪市主板", [[prev], [day, { special: true }]]),
    stock("600005", "沪市主板", [[prev], [day, { factor: 0 }]]),
    stock("600006", "沪市主板", [[prev], [day, { volume: 0 }]]),
    stock("600007", "沪市主板", [[prev], [day, { suspended: true }]]),
    stock("600008", "沪市主板", [[prev], [day, { close: null }]]),
    stock("600009", "沪市主板", [[prev], [day, { prevClose: 8, close: 9, amount: null }]]),
    stock("600010", "沪市主板", [
      [prev, { factor: 1.0005 }],
      [day, { close: 10 }],
    ]),
  ]);
  const [row] = series(m, [day]);
  assert.deepEqual([row.up, row.flat, row.down, row.total], [1, 1, 1, 3]);
  assert.equal(row.traded, 8);
  assert.equal(row.covered, 10);
  assert.equal(row.inactive, 2);
  assert.equal(row.noReference, 4);
  assert.equal(row.noPrice, 1);
  assert.deepEqual([row.limitUp, row.limitDown, row.limitCount], [1, 1, 3]);
  assert.deepEqual([row.amount, row.amountCount], [7000, 7]);
  assert.deepEqual(row.sectors, []);
  const rows = members(m, day, "all", "board", "沪市主板");
  assert.deepEqual(
    rows.map((r) => r.code),
    ["600001", "600009", "600010"]
  );
  assert.equal(rows[1].change, 12.5);
  assert.equal(rows[1].amount, null);
  assert.equal(rows[2].change, -100 / 1001);
  assert.ok(rows.every((r) => r.name === "历史名称"));
});

test("板块不重复合计，按当天行业合并，日线截止到查看日", () => {
  const m = fixture([
    stock("600001", "沪市主板", [[prev], [day, { close: 11, sector: "电力" }], [next, { sector: "汽车" }]]),
    stock("688001", "科创板", [[prev], [day, { close: 12, sector: "电力" }]]),
    stock("000001", "深市主板", [[prev], [day, { close: 9, sector: "电力" }]]),
    stock("300001", "创业板", [[prev], [day, { close: 8, sector: "汽车" }]]),
  ]);
  const [row] = series(m, [day], "all");
  assert.equal(row.total, 4);
  assert.equal(row.boards.length, 4);
  assert.deepEqual(row.missingBoards, []);
  assert.deepEqual(row.sectors, [
    { name: "电力", total: 3, up: 2, mean: 20 / 3 },
    { name: "汽车", total: 1, up: 0, mean: -20 },
  ]);
  for (const [scope, expected] of [
    ["sh", 2],
    ["sz", 2],
    ["gem", 1],
    ["star", 1],
  ]) {
    const [scoped] = series(m, [day], scope);
    assert.equal(scoped.total, expected);
    assert.equal(scoped.up + scoped.down, expected);
  }
  assert.deepEqual(
    members(m, day, "sh", "sector", "电力").map((r) => r.symbol),
    ["SH600001", "SH688001"]
  );
  assert.deepEqual(members(m, day, "sz", "board", "沪市主板"), []);
  assert.deepEqual(members(m, day, "all", "sector", "当前行业"), []);
});

test("无样本与有效零值不同，缺少板块不可替换为其他市场", () => {
  const m = fixture([stock("300001", "创业板", [[prev], [day, { close: 9.5, limitUp: 12, limitDown: 8 }]])]);
  const [none, row] = series(m, [prev, day], "gem");
  assert.deepEqual([none.total, none.up, none.down, none.flat, none.limitUp], [0, null, null, null, null]);
  assert.deepEqual([row.total, row.up, row.down, row.flat, row.limitUp], [1, 0, 1, 0, 0]);
  const [missing] = series(m, [day], "star");
  assert.deepEqual(missing.missingBoards, ["科创板"]);
  assert.deepEqual(missing.boards, []);
  assert.equal(missing.amount, null);
  assert.equal(missing.up, null);
  assert.equal(missing.limitDown, null);
  assert.throws(() => series(m, [day], "invalid"), { status: 400 });
  assert.throws(() => series(m, ["2026-12-12"]), { status: 400 });
  assert.throws(() => members(m, day, "all", "other", "创业板"), { status: 400 });
});

test("复用交易日汇总，切换范围不重扫股票，更新快照后不混入旧数据", () => {
  const m = fixture([stock("000001", "深市主板", [[first], [prev], [day], [next]])]);
  assert.deepEqual(
    series(m, [day, prev, day]).map((r) => r.date),
    [day, prev, day]
  );
  assert.equal(m.reads, 1);
  assert.equal(series(m, [day], "sz")[0].flat, 1);
  assert.equal(m.reads, 1);
  series(m, [prev, day, next]);
  assert.equal(m.reads, 2);
  m.version = "v2";
  m.stocks[0].data[2].close = 12;
  assert.equal(series(m, [day])[0].up, 1);
  assert.equal(m.reads, 3);
});

test("本地稀疏日线按截止日读取短窗口与全量截取一致", (t) => {
  const m = readMarket();
  if (!m.stocks.length) return t.skip("未安装本地行情");
  for (const source of m.stocks.filter((_, i) => i % 130 === 0)) {
    const all = m.bars(source);
    for (let i = 0; i < m.days.length; i += 137) {
      const until = m.days[i];
      const prior = all.filter((b) => b.date <= until);
      for (const n of [1, 2, 81]) assert.deepEqual(m.bars(source, until, n), prior.slice(-n));
      assert.deepEqual(
        m.closes(source, until),
        prior.filter((b) => !b.suspended).map((b) => b.close)
      );
    }
  }
});
