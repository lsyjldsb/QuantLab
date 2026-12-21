"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { screen } = require("../server/screen");
const { validateSelection } = require("../server/selection-config");

const days = Array.from({ length: 200 }, (_, i) =>
  new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)
);
function market(specs, n = 35) {
  const dates = days.slice(0, n);
  const stocks = specs.map(([code, close, amount, patch]) => ({
    code,
    market: code.startsWith("6") ? "SH" : "SZ",
    name: "股票" + code,
    board: code.startsWith("6") ? "沪市主板" : "深市主板",
    firstDay: dates[0],
    history: dates.map((date, i) => ({
      date,
      open: 10,
      high: 10.2,
      low: 9.8,
      close: 10,
      amount: 200_000_000,
      volume: 20_000_000,
      factor: 1,
      ...(i === n - 1 ? { close, amount, ...patch } : {}),
    })),
  }));
  return {
    stocks,
    days: dates,
    bars({ history }, day, count = Infinity) {
      return history.filter((b) => b.date <= day).slice(-count);
    },
  };
}
const condition = (expr) => ({ label: "入选规则", expr });
const formula = (params = {}) => ({ type: "formula", params: { conditions: [condition("C>0")], ...params } });
const sample = () =>
  market([
    ["600002", 11, 1000],
    ["000001", 11, 2000],
    ["600003", 9, 1000],
  ]);

test("公式只筛选，不自动补评分或名次。限制板块、风险标记、停牌状态作用于选定交易日", () => {
  const m = market([
    ["600002", 11, 1000],
    ["000001", 10, 100],
    ["600003", 12, 1000, { name: "*ST 测试" }],
    ["600004", 10, 100, { suspended: true }],
    ["600005", 10, 50, { risk: true }],
  ]);
  const params = { boards: ["沪市主板"], excludeRisk: true, conditions: [condition("C>=O")] };
  const { rows, coverage } = screen(m, formula(params));
  assert.deepEqual(coverage, { total: 4, evaluated: 1, missing: 0, excluded: 3 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, "600002");
  assert.ok(!("score" in rows[0]) && !("rank" in rows[0]));
  assert.equal(screen(m, formula(params), days[20]).rows.length, 4);
  const meta = validateSelection("formula", params);
  assert.match(meta.scope, /沪市主板/);
  assert.equal(meta.scoring, null);
  assert.equal(meta.ranking, null);
});

test("先按模板判断，再应用整组附加条件。缺失值只有在无法确定入选时才算缺数", () => {
  const m = sample();
  const params = { logic: "any", conditions: [condition("AMOUNT>1500"), condition("C>MA(C,60)")] };
  const { rows, coverage } = screen(m, { type: "macd", params });
  assert.deepEqual(
    rows.map((r) => r.code),
    ["000001"]
  );
  assert.deepEqual(
    rows[0].conditions.slice(-2).map((c) => c.met),
    [true, null]
  );
  assert.equal(coverage.missing, 1);
  const all = screen(m, formula({ ...params, logic: "all" }));
  assert.deepEqual(all.rows, []);
  assert.equal(all.coverage.missing, 1);
  const group = screen(m, {
    type: "macd",
    params: { logic: "any", conditions: [condition("C<O"), condition("AMOUNT>1500")] },
  });
  assert.deepEqual(
    group.rows.map((r) => r.code),
    ["000001"]
  );
  assert.deepEqual(
    group.rows[0].conditions.slice(-2).map((c) => c.met),
    [false, true]
  );
});

test("只排名可按成交额、涨幅、公式，同值支持并列或按证券代码分先后", () => {
  const m = sample();
  const run = (opts) => screen(m, formula(opts)).rows;
  const rows = run({ ranking: "amount" });
  assert.deepEqual(
    rows.map((r) => [r.code, r.rank]),
    [
      ["000001", 1],
      ["600002", 2],
      ["600003", 2],
    ]
  );
  assert.ok(rows.every((r) => !("score" in r)));
  const byChange = run({ ranking: "change", direction: "asc", ties: "code" });
  assert.deepEqual(
    byChange.map((r) => [r.code, r.rank]),
    [
      ["600003", 1],
      ["000001", 2],
      ["600002", 3],
    ]
  );
  const byFormula = run({ ranking: "formula", rankExpr: "AMOUNT/C" });
  assert.deepEqual(
    byFormula.map((r) => r.code),
    ["000001", "600003", "600002"]
  );
  assert.equal(byFormula[0].rankValue, 2000 / 11);
});

test("公式评分保留负数原值，零分门槛有效，先过滤后生成名次", () => {
  const m = sample();
  const query = formula({ scoring: "formula", scoreExpr: "C-O" });
  const meta = validateSelection(query.type, query.params);
  assert.equal(meta.scoreMax, null);
  const { rows } = screen(m, query);
  assert.deepEqual(
    rows.map((r) => r.score),
    [1, -1, 1]
  );
  assert.ok(rows.every((r) => !("rank" in r)));
  assert.equal(rows[1].factors[0].points, -1);
  const both = screen(m, formula({ ...query.params, minScore: 0, ranking: "score", direction: "asc" }));
  assert.deepEqual(
    both.rows.map((r) => r.rank),
    [1, 1]
  );
});

test("自定义加权按入选池分位打分，同值同分、方向独立、门槛不改变原始分位", () => {
  const m = sample();
  const params = {
    conditions: [condition("C>O")],
    scoring: "weighted",
    factors: [
      { label: "价格", expr: "C", weight: 40, direction: "desc" },
      { label: "成交额", expr: "AMOUNT", weight: 60, direction: "asc" },
    ],
    ranking: "score",
  };
  const { rows } = screen(m, formula(params));
  assert.deepEqual(
    rows.map((r) => [r.code, r.score]),
    [
      ["600002", 90],
      ["000001", 60],
    ]
  );
  assert.deepEqual(
    rows[0].factors.map((f) => f.points),
    [30, 60]
  );
  assert.deepEqual(
    screen(m, formula({ ...params, minScore: 80 })).rows.map((r) => r.score),
    [90]
  );
  assert.equal(validateSelection("formula", params).scoreMax, 100);
});

test("缺少可选评分或排名时保留股票并提示，门槛用到的分数缺失时单列", () => {
  const m = sample();
  m.stocks[0].history.at(-1).amount = null;
  const params = { scoring: "formula", scoreExpr: "AMOUNT", ranking: "score" };
  const { rows, warning } = screen(m, formula(params));
  assert.equal(rows.at(-1).score, null);
  assert.equal(rows.at(-1).rank, null);
  assert.match(warning, /缺少评分/);
  const gated = screen(m, formula({ ...params, minScore: 1 }));
  assert.equal(gated.coverage.missing, 1);
  assert.equal(gated.rows.length, 2);
});

test("五套内置模板按默认值复制不改变结果，放量探底可改权重且不改原模板", () => {
  const dip = (volume) => ({ volume, low: 9.4, high: 10.3, limitUp: 11, limitDown: 9 });
  const m = market(
    [
      ["600002", 10.1, 240_000_000, dip(24_000_000)],
      ["000001", 10.1, 240_000_000, dip(24_000_000)],
      ["600003", 10.1, 200_000_000, dip(20_000_000)],
    ],
    200
  );
  for (const type of ["macd", "liquid", "bottom", "strength", "trend"]) {
    const original = screen(m, { type, minScore: 0 });
    assert.deepEqual(screen(m, { type, params: { minScore: 0 } }), original);
  }
  const params = { weights: [0, 0, 100, 0], conditions: [condition("C>10")] };
  const reweighted = screen(m, { type: "bottom", params });
  assert.deepEqual(
    reweighted.rows.map((r) => r.score),
    [83.33333333, 83.33333333]
  );
  assert.match(validateSelection("bottom", params).scoring, /量价强度 100%/);
  assert.deepEqual(
    screen(m, { type: "bottom" }).rows.map((r) => r.score),
    [70, 70]
  );
  const unscored = screen(m, { type: "bottom", params: { scoring: "none", ranking: "none" } });
  assert.ok(unscored.rows.every((r) => !("rank" in r) && !("score" in r) && !("factors" in r)));
});

test("公式只使用选定日及之前的有效行情，历史不足、停牌与首日价格分开处理", () => {
  const m = sample();
  m.stocks[0].history[33].suspended = true;
  m.stocks[0].history[32].close = 7;
  const query = formula({ conditions: [condition("REF(C,1)=7")] });
  const { rows } = screen(m, query);
  assert.deepEqual(
    rows.map((r) => r.code),
    ["600002"]
  );
  assert.equal(rows[0].bar.prevClose, 7);
  const initial = screen(m, formula(), days[0]).rows[0];
  assert.equal(initial.bar.prevClose, null);
  assert.equal(initial.bar.pct, null);
  assert.throws(() => screen(m, query, days[0]), /条件公式 1.*不足 2 根日线/);
  assert.equal(screen(m, formula({ conditions: [condition("CROSS(C,MA(C,5))")] }), days[32]).rows.length, 0);
});

test("比较和上穿条件给出实际数值，公式所需的历史天数与无行情的范围可查", () => {
  const m = sample();
  const query = formula({
    boards: ["沪市主板", "科创板"],
    conditions: [condition("C>MA(C,5)"), condition("CROSS(C,MA(C,5))")],
  });
  const { rows, warning } = screen(m, query);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].conditions[0].actual, "11 > 10.2");
  assert.equal(rows[0].conditions[1].actual, "前一交易日 10 = 10，当日 11 > 10.2");
  assert.match(warning, /未覆盖科创板/);
  assert.match(validateSelection(query.type, query.params).scope, /6 根/);
  assert.throws(() => screen(m, formula({ boards: ["科创板"] })), /未覆盖科创板/);
});

test("校验错误包含出错的条件和可读原因，拒绝未启用评分时按得分排名", () => {
  const invalid = (params, pattern) =>
    assert.throws(
      () => validateSelection("formula", formula(params).params),
      (err) => err.status === 400 && pattern.test(err.message)
    );
  invalid({ conditions: [] }, /至少/);
  invalid({ conditions: [condition("C>0"), condition("C")] }, /条件 2.*数值/);
  invalid({ conditions: [condition("MA(C,")] }, /条件 1/);
  invalid({ conditions: [{ ...condition("C>0"), context: "profit" }] }, /条件 1.*账户与持仓/);
  invalid({ conditions: [{ ...condition("C>0"), context: "selected" }] }, /条件 1.*尚未产生/);
  invalid({ boards: [] }, /股票范围/);
  invalid({ scoring: "template" }, /没有评分/);
  invalid({ scoring: "formula", scoreExpr: "C>O" }, /评分公式.*数值/);
  invalid({ scoring: "weighted", factors: [{ label: "得分", expr: "C", weight: 99 }] }, /合计/);
  invalid({ ranking: "score" }, /启用评分/);
  invalid({ ranking: "formula", rankExpr: "C>0" }, /排名公式.*数值/);
  assert.throws(() => validateSelection("bottom", { weights: [0, 0, 1, 0] }), /权重/);
});
