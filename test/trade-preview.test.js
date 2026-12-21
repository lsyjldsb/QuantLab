"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runner, preview } = require("../server/trade-preview");
const { checkItem } = require("../server/library");

const symbol = "SH600570";
function fixture(closes, other = closes.map(() => 12)) {
  const days = closes.map((_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const stocks = [
    { code: "600570", market: "SH", board: "沪市主板", name: "甲" },
    { code: "000001", market: "SZ", board: "深市主板", name: "乙" },
  ];
  const bars = (stock, date, count = Infinity) => {
    const end = days.indexOf(date) + 1;
    return (stock.market === "SH" ? closes : other)
      .slice(0, end)
      .map((close, i) => ({
        date: days[i],
        open: close,
        close,
        low: close,
        high: close,
        amount: stock.market === "SH" ? 200 : 100,
        volume: 1,
        suspended: close == null,
      }))
      .slice(-count);
  };
  return { days, stocks, bars };
}
const defaults = {
  range: "top",
  order: "amount",
  held: "before",
  refill: false,
  base: "assets",
  budget: 40,
  distribution: "equal",
  parts: 5,
  portion: 100,
  maxStocks: null,
  shortage: "scale",
  start: 1,
  end: 2,
  minScore: 60,
};
const step = (expr, config = {}) => ({
  mode: "once",
  logic: "all",
  conditions: expr ? [typeof expr === "string" ? { expr, label: expr } : expr] : [],
  ...config,
});
const rule = (action, options = {}) => ({
  id: action,
  enabled: true,
  name: action,
  action,
  subject: action === "buy" ? "candidates" : "holdings",
  target: "self",
  time: "next",
  repeat: "daily",
  frequency: "daily",
  unfilled: "drop",
  steps: [step()],
  ...options,
});
const account = (market, rules, options = {}) => ({
  item: { type: "rules", kind: "trade", params: { defaults, rules } },
  selector: { kind: "select", type: "formula", params: { conditions: [{ label: "收盘", expr: "C>0" }] } },
  day: market.days[1],
  initial: 100000,
  cash: 100000,
  positions: [],
  steps: [],
  ...options,
});
const pos = {
  symbol,
  firstPrice: 10,
  shares: 3000,
  days: 2,
  originalBudget: 100000,
  cumulative: 60000,
  reduced: true,
  remainingSoldShares: 3000,
};
const add = rule("add", {
  add: { mode: "step", portion: 20, capCurrent: true, capCumulative: true, maxAdds: 4 },
  unfilled: "keep",
  validDays: 3,
  repeat: "once",
});
const fill = { pct: 100 };
test("同一日期相同配置只冻结一次，余单续成交、撤销、重放与重启重算一致", () => {
  const market = fixture([10, 10, 10, 10, 10]),
    input = account(market, [add], { positions: [pos] });
  const first = preview(market, input);
  assert.equal(first.reserved, 20000);
  assert.equal(first.available, 80000);
  const partial = { ...input, steps: [{ pct: 40 }] };
  const second = preview(market, partial);
  assert.equal(second.cash, 92000);
  assert.equal(second.available, 80000);
  assert.equal(second.positions[0].addCount, 1);
  assert.equal(second.plans[0].remaining, 12000);
  assert.deepEqual(preview(market, partial), second);
  const complete = preview(market, { ...partial, steps: [...partial.steps, fill] });
  assert.equal(complete.positions[0].addCount, 1);
  assert.equal(complete.positions[0].cumulative, 80000);
  assert.equal(complete.reserved, 0);
  assert.equal(complete.available, 80000);
  assert.deepEqual(preview({ ...market }, partial), second);
  const cancel = preview(market, { ...input, steps: [...partial.steps, { pct: 0, cancel: true }] });
  assert.equal(cancel.available, 92000);
  assert.equal(cancel.closed[0].released, 12000);
});
test("原预算、累计额度与禁止补仓取不同上限", () => {
  const market = fixture([10, 10]);
  for (const [mode, capCumulative, expected] of [
    ["restore", false, 70000],
    ["restore", true, 40000],
    ["forbid", true, 0],
  ]) {
    const r = { ...add, add: { ...add.add, mode, capCumulative } };
    const out = preview(market, account(market, [r], { positions: [pos] }));
    assert.equal(out.reserved, expected);
  }
});
test("先盈利，次日上穿 60 日均线，连续两日低于后才清仓，缺一天时顺延两天", () => {
  for (const gap of [false, true]) {
    const market = fixture([...Array(60).fill(11.2), 11.1, 11.3, 10.9, gap ? null : 10.8, 10.7, 10.6, 10.5]);
    market.stocks = market.stocks.slice(0, 1);
    const r = rule("sell", {
      steps: [
        step({ label: "涨幅", context: "profit", op: ">=", value: 10 }),
        step("CROSS(C,MA(C,60))"),
        step("C<MA(C,60)", { mode: "streak", days: 2 }),
      ],
    });
    const input = account(market, [r], { day: market.days[60], positions: [pos] });
    const run = runner(market, input),
      due = gap ? 6 : 4;
    for (let i = 0; i <= due; i++) {
      const row = run(i ? fill : null);
      if (gap && i === 3) assert.match(row.warning, /无法确认/);
      if (i === due - 1)
        assert.deepEqual(preview({ ...market }, { ...input, steps: Array(i).fill(fill) }), row);
      assert.equal(row.plans.length, Number(i === due - 1));
      if (i === due) {
        assert.equal(row.fills.length, 1);
        assert.equal(row.positions.length, 0);
      }
    }
  }
});
test("首次只查当日可知的候选，不凭页面位置排名，等分预算保持账户起点", () => {
  const market = fixture([10, 10, 10]);
  const input = account(market, [rule("buy")]);
  const result = preview(market, input);
  assert.deepEqual(
    result.plans.map((p) => p.remaining),
    [20000, 20000]
  );
  assert.equal(result.available, 60000);
  assert.equal(result.positions.length, 0);
  assert.throws(
    () => preview(market, account(market, [rule("buy", { allocation: { ...defaults, order: "rank" } })])),
    /原始排名/
  );
});
test("入选、连续入选、确认落选与未知状态分开处理", () => {
  const market = fixture([9, 10, 10, 9, 10, 10, null, 10]);
  const r = rule("add", { ...add, subject: "heldSelected", repeat: "edge" });
  const input = account(market, [r], { positions: [pos] });
  input.selector.params.conditions[0].expr = "C>=10";
  const run = runner(market, input);
  const flags = Array.from({ length: 7 }, (_, i) => run(i ? fill : null).plans.length);
  assert.deepEqual(flags, [1, 0, 0, 1, 0, 0, 0]);
  const exit = rule("sell", { subject: "dropped" });
  const check = runner(
    market,
    account(market, [exit], { selector: input.selector, positions: [pos], day: market.days[6] })
  );
  assert.equal(check().plans.length, 0);
  const dropped = preview(
    market,
    account(market, [exit], { selector: input.selector, positions: [pos], day: market.days[3] })
  );
  assert.equal(dropped.plans[0].action, "sell");
});
test("清仓优先，同方向按规则顺序，卖出之前不释放资金", () => {
  const market = fixture([10, 10, 10]);
  const r1 = rule("reduce", { sellPct: 20 });
  const r2 = rule("reduce", { sellPct: 50, id: "half" });
  const input = account(market, [r1, r2, add], { positions: [pos] });
  const out = preview(market, input);
  assert.equal(out.plans.length, 1);
  assert.equal(out.plans[0].remaining, 600);
  assert.equal(out.cash, 100000);
  const out2 = preview(market, account(market, [r2, add, r1, rule("sell")], { positions: [pos] }));
  assert.equal(out2.plans.length, 1);
  assert.equal(out2.plans[0].remaining, 3000);
  assert.equal(out2.plans[0].action, "sell");
});
test("重叠配置拒绝无效权重、分组和盘中未来条件", () => {
  const market = fixture([10, 10]);
  const item = (r) => account(market, [r]).item;
  assert.throws(
    () =>
      checkItem(
        item(rule("buy", { allocation: { ...defaults, distribution: "weighted", weightExpr: "C>O" } }))
      ),
    /数值指标/
  );
  assert.throws(() => checkItem(item(rule("sell", { steps: [step(), step()] }))), /每一步/);
  assert.throws(
    () => checkItem(item(rule("sell", { time: "intraday", steps: [step("C>MA(C,60)")] }))),
    /盘中/
  );
});
test("按周调仓只买卖目标差额，选股结果缺失不卖，确认落选才清仓", () => {
  const adjust = rule("adjust", {
    subject: "candidates",
    frequency: "weekly",
    allocation: { ...defaults, distribution: "target", budget: 8, end: 1, held: "include" },
    sellOutside: true,
    add: { capCurrent: true },
  });
  for (const [value, expected] of [
    [10, "add"],
    [20, "reduce"],
    [null, null],
    [5, "sell"],
  ]) {
    const market = fixture([10, 10, 10, 10, value, 10]);
    const p = { ...pos, originalBudget: 5000, shares: 500 };
    const input = account(market, [adjust], {
      day: market.days[4],
      positions: [p],
      cash: 100000 - 500 * (value || 10),
    });
    input.selector.params.conditions[0].expr = "C>=10";
    const start = runner(market, input);
    const result = start();
    const plan = result.plans.find((x) => x.symbol === symbol);
    assert.equal(plan?.action ?? null, expected);
    if (expected === "add") assert.equal(plan.remaining, 3000);
    if (expected === "reduce") assert.equal(plan.remaining, 100);
    const next = start(fill);
    assert.equal(next.plans.length, 0);
    if (expected === "add") assert.equal(next.positions[0].shares, 800);
    if (!expected) assert.equal(next.positions.find((p) => p.symbol === symbol).shares, 500);
  }
});
test("账户触发只执行一组减仓，每只按自己的股数减仓", () => {
  const market = fixture([10, 10, 10]);
  const r = rule("reduce", {
    subject: "account",
    target: "holdings",
    sellPct: 30,
    steps: [step({ label: "可用金额", context: "cash", op: "<=", value: 100000 })],
  });
  const input = account(market, [r], { positions: [pos, { ...pos, symbol: "SZ000001", shares: 500 }] });
  const result = preview(market, input);
  assert.deepEqual(
    result.plans.map((o) => o.remaining),
    [900, 150]
  );
});
test("盘中触价后跳空先按开盘价，止损与止盈同日命中时先止损", () => {
  const market = fixture([10, 10, 10]);
  const bars = market.bars;
  market.bars = (...args) =>
    bars(...args).map((b) => (b.date === market.days[1] ? { ...b, open: 8.8, low: 8.5, high: 11.2 } : b));
  const trigger = (id, op, value) =>
    rule("sell", { id, time: "intraday", steps: [step({ label: id, context: "profit", op, value })] });
  const input = account(market, [trigger("win", ">=", 10), trigger("loss", "<=", -10)], {
    positions: [pos],
    steps: [fill],
  });
  const result = preview(market, input);
  assert.equal(result.fills[0].ruleId, "loss");
  assert.equal(result.fills[0].price, 8.8);
  assert.equal(result.positions.length, 0);
});
