"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { allocate, addBudget } = require("../server/trade-allocation");

const account = { assets: 100000, initial: 100000, cash: 100000, reserved: 0, occupied: 0 };
const pool = [
  { symbol: "C", rank: 2, amount: 30, score: 80 },
  { symbol: "A", rank: 1, amount: 20, score: 92 },
  { symbol: "B", rank: 2, amount: 50, score: 80 },
  { symbol: "D", rank: 4, amount: 50, score: 76 },
];
const top = { range: "top", end: 2, order: "rank", distribution: "equal", budget: 100 };
const chosen = (plan) => plan.rows.filter((r) => r.chosen).map((r) => r.symbol);
const amounts = (plan) => plan.rows.filter((r) => r.chosen).map((r) => r.allowed);

test("前两只与原始前两名区分边界并列，排序不改写选股结果", () => {
  const original = structuredClone(pool);
  assert.deepEqual(chosen(allocate(top, pool, account)), ["A", "B"]);
  const rank = allocate({ ...top, range: "rank" }, pool, account);
  assert.deepEqual(chosen(rank), ["A", "B", "C"]);
  assert.deepEqual(
    rank.rows.map((r) => r.rank),
    [1, 2, 2, 4]
  );
  assert.deepEqual(chosen(allocate({ ...top, range: "slice", start: 2, end: 3 }, pool, account)), ["B", "C"]);
  assert.deepEqual(
    chosen(allocate({ ...top, range: "score", minScore: 80, order: "score" }, pool, account)),
    ["A", "B", "C"]
  );
  assert.deepEqual(chosen(allocate({ ...top, order: "amount" }, pool, account)), ["B", "D"]);
  assert.deepEqual(chosen(allocate({ ...top, order: "amount" }, pool.slice().reverse(), account)), [
    "B",
    "D",
  ]);
  assert.deepEqual(pool, original);
});

test("无排名、无评分、无顺序不隐式使用列表位置或 0 分", () => {
  const rows = pool.map(({ symbol }) => ({ symbol }));
  assert.throws(
    () => allocate(top, rows, account),
    (e) => e.status === 400 && /排名/.test(e.message)
  );
  assert.throws(() => allocate({ range: "score", minScore: 0 }, rows, account), /没有评分/);
  assert.throws(() => allocate({ ...top, order: "none" }, rows, account), /顺序/);
  assert.throws(() => allocate({ shortage: "priority" }, rows, account), /顺序/);
  assert.throws(() => allocate({ refill: true }, rows, account), /顺序/);
  assert.throws(() => allocate({ maxStocks: 2 }, rows, account), /名额不足/);
  assert.deepEqual(allocate(top, [], account).rows, []);
  const mixed = allocate(
    { range: "score", minScore: -1 },
    [{ symbol: "F" }, { symbol: "E", score: 0 }],
    account
  );
  assert.deepEqual(chosen(mixed), ["E"]);
  assert.match(mixed.rows[1].reason, /缺少评分/);
});

test("先去掉已持仓再截取，与先截取再跳过可独立选择", () => {
  const rows = pool.map((r) => ({ ...r, marketValue: r.symbol === "A" ? 1000 : 0 }));
  assert.deepEqual(chosen(allocate({ ...top, held: "before" }, rows, account)), ["B", "C"]);
  assert.deepEqual(chosen(allocate({ ...top, held: "after" }, rows, account)), ["B"]);
  const filled = allocate({ ...top, held: "after", refill: true }, rows, account);
  assert.deepEqual(chosen(filled), ["B", "C"]);
  assert.equal(filled.rows[2].refilled, true);
});

test("名额不足先取目标再均分。余单占用名额，已有持仓不增加名额", () => {
  const rows = pool.map((r) => ({ ...r, marketValue: r.symbol === "A" ? 2000 : 0 }));
  const plan = allocate({ order: "rank", held: "include", maxStocks: 3 }, rows, { ...account, occupied: 2 });
  assert.deepEqual(chosen(plan), ["A", "B"]);
  assert.deepEqual(amounts(plan), [50000, 50000]);
  assert.match(plan.rows[2].reason, /没有空余持股名额/);
  assert.deepEqual(
    chosen(allocate({ ...top, held: "include", maxStocks: 2 }, rows, { ...account, occupied: 2 })),
    ["A"]
  );
});

test("不可买目标默认不递补，目标份额留在现金，开启递补不放宽原有条件", () => {
  const rows = pool.map((r) => ({ ...r, blocked: r.symbol === "B" ? "暂停买入" : "" }));
  const original = allocate(top, rows, account);
  assert.deepEqual(amounts(original), [50000, 0]);
  assert.equal(original.remaining, 50000);
  assert.match(original.rows[1].reason, /暂停买入/);
  const filled = allocate({ ...top, refill: true }, rows, account);
  assert.deepEqual(chosen(filled), ["A", "C"]);
  assert.deepEqual(amounts(filled), [50000, 50000]);
  assert.match(filled.rows[1].reason, /已由 C 递补/);
  assert.match(filled.rows[2].reason, /递补/);
  rows[1].marketValue = 5000;
  const limited = allocate({ ...top, held: "after", maxStocks: 2, refill: true }, rows, {
    ...account,
    occupied: 1,
  });
  assert.deepEqual(chosen(limited), ["C"]);
  const threshold = allocate({ ...top, range: "rank", refill: true, maxStocks: 2 }, rows, account);
  assert.equal(threshold.rows.find((r) => r.symbol === "D").chosen, false);
});

test("固定 5 份、实际目标均分、单股比例和分批建仓分别核算", () => {
  const byPart = allocate({ ...top, distribution: "fixed", parts: 5 }, pool, account);
  assert.deepEqual(amounts(byPart), [20000, 20000]);
  assert.equal(byPart.remaining, 60000);
  assert.deepEqual(amounts(allocate(top, pool, account)), [50000, 50000]);
  const split = allocate({ ...top, distribution: "fixed", parts: 5, portion: 20 }, pool, account);
  assert.equal(split.rows[0].originalBudget, 20000);
  assert.deepEqual(amounts(split), [4000, 4000]);
  assert.deepEqual(
    amounts(allocate({ ...top, distribution: "each", budget: 10 }, pool, account)),
    [10000, 10000]
  );
  const sample = { ...account, cash: 60000, initial: 80000, reserved: 10000 };
  assert.deepEqual(amounts(allocate({ ...top, base: "initial", budget: 40 }, pool, sample)), [16000, 16000]);
  const cash = allocate({ ...top, base: "cash", budget: 40 }, pool, sample);
  assert.deepEqual(amounts(cash), [10000, 10000]);
  assert.equal(cash.remaining, 30000);
});

test("二十只各计划一万元，优先、同比缩减和整批放弃逐笔解释", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ symbol: String(i + 1), rank: i + 1 }));
  const options = { order: "rank", distribution: "each", budget: 10 };
  const priority = allocate({ ...options, shortage: "priority" }, rows, account);
  assert.deepEqual(amounts(priority), Array(10).fill(10000).concat(Array(10).fill(0)));
  assert.equal(priority.remaining, 0);
  assert.match(priority.rows[10].reason, /资金不足/);
  const scale = allocate({ ...options, shortage: "scale" }, rows, account);
  assert.deepEqual(amounts(scale), Array(20).fill(5000));
  assert.ok(scale.rows.every((r) => r.requested === 10000 && r.reason.includes("同比")));
  const skip = allocate({ ...options, shortage: "skip" }, rows, account);
  assert.equal(skip.remaining, 100000);
  assert.ok(skip.rows.every((r) => !r.allowed && /200000.*100000/.test(r.reason)));
});

test("只读资金权重，不以评分代替。按分处理尾差和预留，合计不透支", () => {
  const opts = { ...top, distribution: "weighted", end: 3 };
  const rows = pool.map((r) => ({ ...r, weight: 1 }));
  const plan = allocate(opts, rows, { ...account, cash: 10000.01, reserved: 1234.56 });
  assert.deepEqual(amounts(plan), [2921.82, 2921.82, 2921.81]);
  assert.equal(plan.remaining, 0);
  rows[1].weight = 3;
  rows[2].weight = 0;
  assert.deepEqual(amounts(allocate(opts, rows, account)), [75000, 0, 25000]);
  assert.throws(() => allocate(opts, pool, account), /缺少有效资金权重/);
  assert.throws(
    () =>
      allocate(
        opts,
        rows.map((r) => ({ ...r, weight: 0 })),
        account
      ),
    /合计必须大于零/
  );
  rows[1].weight = -1;
  assert.throws(() => allocate(opts, rows, account), /非负/);
});

test("目标市值调仓只计算差额，不预支减仓所得。被拦持仓仍属于组合", () => {
  const opts = { ...top, distribution: "target", budget: 8, held: "include", end: 3, refill: true };
  const rows = pool.map((r) => ({
    ...r,
    marketValue: { A: 5000, B: 10000, C: 9000 }[r.symbol],
    blocked: r.symbol === "C" ? "停牌" : "",
  }));
  const plan = allocate(opts, rows, { ...account, occupied: 3, cash: 1500 });
  assert.deepEqual(chosen(plan), ["A", "B", "C"]);
  assert.deepEqual(
    plan.rows.map((r) => r.requested),
    [3000, -2000, -1000, 0]
  );
  assert.deepEqual(amounts(plan), [1500, -2000, 0]);
  assert.equal(plan.remaining, 0);
  const all = allocate({ ...opts, range: "all" }, rows, account);
  assert.deepEqual(amounts(all), [3000, -2000, 0, 8000]);
});

const pos = {
  originalBudget: 100000,
  marketValue: 30000,
  cumulative: 60000,
  reduced: true,
  price: 10,
  remainingSoldShares: 3000,
  addCount: 2,
  batchAdds: 0,
};
test("减仓后恢复原市值，持仓上限与累计上限分别生效，待买额度只扣一次", () => {
  const restore = { mode: "restore", portion: 20, capCurrent: true };
  assert.equal(addBudget(restore, pos).allowed, 70000);
  assert.equal(addBudget({ ...restore, capCurrent: false, capCumulative: true }, pos).allowed, 40000);
  const both = addBudget({ ...restore, capCumulative: true }, { ...pos, reserved: 12000 });
  assert.equal(both.requested, 70000);
  assert.equal(both.allowed, 28000);
  assert.equal(addBudget(restore, { ...pos, reserved: 12000 }).allowed, 58000);
  assert.equal(addBudget(restore, { ...pos, marketValue: 100500 }).allowed, 0);
  assert.equal(addBudget({ ...restore, mode: "forbid" }, pos).allowed, 0);
  assert.equal(addBudget({ ...restore, mode: "forbid" }, { ...pos, reduced: false }).allowed, 20000);
});

test("买回按尚未补回股数和当前价格核算。重新分批只重置次数，不释放累计额度", () => {
  assert.equal(addBudget({ mode: "buyback" }, pos).allowed, 30000);
  assert.equal(
    addBudget({ mode: "buyback" }, { ...pos, price: 11, remainingSoldShares: 1200 }).allowed,
    13200
  );
  assert.equal(addBudget({ mode: "buyback" }, { ...pos, remainingSoldShares: 0 }).allowed, 0);
  const step = { mode: "step", maxAdds: 2, portion: 20, capCumulative: true };
  assert.equal(addBudget(step, pos).allowed, 0);
  assert.equal(addBudget({ ...step, mode: "restart" }, pos).allowed, 20000);
  assert.equal(addBudget({ ...step, mode: "restart" }, { ...pos, cumulative: 95000 }).allowed, 5000);
  assert.equal(addBudget({ ...step, mode: "restart" }, { ...pos, batchAdds: 2 }).allowed, 0);
  const partial = { ...pos, originalBudget: 20000, cumulative: 8000, reserved: 12000, addCount: 1 };
  assert.equal(addBudget(step, partial).allowed, 0);
  assert.equal(addBudget(step, { ...partial, reserved: 0 }).allowed, 4000);
});
