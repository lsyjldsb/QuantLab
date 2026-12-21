"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { backtest } = require("../server/backtest");

const condition = (label, expr) => ({ label, expr });
const step = (c, extra = {}) => ({ mode: "once", logic: "all", conditions: c ? [c] : [], ...extra });
const rule = (action, options = {}) => ({
  id: action,
  name: action,
  action,
  enabled: true,
  time: "next",
  target: "self",
  subject: action === "buy" ? "candidates" : action === "add" ? "heldSelected" : "holdings",
  frequency: "daily",
  repeat: "daily",
  steps: [step()],
  unfilled: "drop",
  ...(action === "add"
    ? { add: { mode: "step", portion: 20, maxAdds: 4, capCurrent: true, capCumulative: true } }
    : {}),
  ...options,
});

function simulate(records, rules, { start = 0, defaults = {}, expression = "AMOUNT > 0" } = {}) {
  const days = records.map((_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
  const bars = records
    .map((r, i) =>
      r == null
        ? null
        : {
            date: days[i],
            open: 10,
            close: 10,
            low: 5,
            high: 15,
            amount: 1,
            volume: 100,
            limitUp: 20,
            limitDown: 2,
            ...r,
          }
    )
    .filter(Boolean);
  const market = {
    days,
    stocks: [{ market: "SH", name: "测试股", code: "600010", board: "沪市主板" }],
    bars(stock, date, n = Infinity) {
      return bars.filter((b) => b.date <= date).slice(-n);
    },
  };
  const options = {
    day: days[start],
    end: days.at(-1),
    initial: 100000,
    lotSize: 100,
    selector: { kind: "select", type: "formula", params: { conditions: [condition("选股", expression)] } },
    item: {
      kind: "trade",
      type: "rules",
      params: {
        rules,
        defaults: {
          range: "all",
          order: "amount",
          held: "before",
          base: "assets",
          budget: 20,
          distribution: "equal",
          portion: 20,
          shortage: "scale",
          ...defaults,
        },
      },
    },
  };
  const daily = [];
  const result = backtest(market, options, [], (d) => daily.push(d));
  return { daily, result };
}
const decision = (d, rule) => d.rows.find((row) => row.rule === rule);

test("04 退出规则 · 当日零入选，持仓仍核对 MACD 死叉并在次日开盘清仓", () => {
  const prices = [...Array(29).fill(10), 11, 11, 7, 7];
  const records = prices.map((close, i) => ({ close, amount: i === 29 ? 1 : 0 }));
  const death = condition("MACD 死叉", "DIF:=EMA(C,12)-EMA(C,26); DEA:=EMA(DIF,9); XG:CROSS(DEA,DIF);");
  const { daily, result } = simulate(records, [rule("buy"), rule("sell", { steps: [step(death)] })], {
    start: 29,
  });
  assert.deepEqual(
    daily.map((d) => d.selected),
    [1, 0, 0, 0]
  );
  assert.equal(decision(daily[1], "sell").met, false);
  assert.equal(decision(daily[2], "sell").progress.label, "MACD 死叉");
  assert.equal(daily[2].plans[0].action, "sell");
  assert.equal(daily[3].fills[0].signalDay, daily[2].day);
  assert.equal(result.summary.closed, 1);
  assert.deepEqual(daily[3].positions, []);
});

test("04 顺序退出 · 复现03的 MA60 路径，等于均线或断档只重算最后一步", () => {
  for (const issue of ["正常", "缺失", "停牌", "等于"]) {
    // The first complete MA60 is 11.20. Rolling out 8.30, 13.90 and
    // 13.80 gives 11.25, 11.20 and 11.15 on the next three closes.
    const equal = issue === "等于";
    const history = [8.3, 13.9, equal ? 11.2 : 13.8, equal ? 13.76 : 11.16, ...Array(54).fill(11.16), 11.1];
    const records = history.map((close, i) => ({ close, amount: Number(i === 58) }));
    const prices = [11.1, 11.3, 10.9, equal ? 11.2 : 10.8, 10.7, 10.6, 10.5];
    records.push(
      ...prices.map((close, i) =>
        i === 3 && issue === "缺失" ? null : { close, amount: 0, suspended: i === 3 && issue === "停牌" }
      )
    );
    const sell = rule("sell", {
      steps: [
        step({ label: "首次价上涨至少10%", context: "profit", op: ">=", value: 10 }),
        step(condition("上穿 MA60", "CROSS(C,MA(C,60))")),
        step(condition("低于 MA60", "C<MA(C,60)"), { days: 2, mode: "streak" }),
      ],
    });
    const { daily, result } = simulate(records, [rule("buy"), sell], { start: 58 });
    const progress = (i) => decision(daily[i], "sell").progress;
    assert.equal(daily[1].fills[0].price, 10);
    assert.equal(progress(1).nextLabel, "上穿 MA60");
    assert.equal(progress(2).nextLabel, "低于 MA60");
    assert.deepEqual(progress(3).completed, ["首次价上涨至少10%", "上穿 MA60"]);
    assert.equal(progress(3).count, 1);
    assert.equal(progress(3).required, 2);
    const exit = issue === "正常" ? 5 : 7;
    if (exit === 7) {
      assert.equal(progress(4).stepMet, equal ? false : null);
      assert.equal(progress(4).count, 0);
      assert.match(progress(4).reset, /从零/);
      assert.equal(progress(5).count, 1);
    }
    assert.equal(progress(exit - 1).count, 2);
    assert.equal(result.fills[1].day, daily[exit].day);
    assert.equal(result.fills[1].time, "next");
    assert.equal(result.fills.length, 2);
    assert.equal(result.summary.holdingDays, exit - 1);
  }
});

test("04 重复信号 · 首买和再次入选各用本仓预算的 20%，未知不构成新信号", () => {
  const rules = [rule("buy", { repeat: "edge" }), rule("add", { repeat: "edge" })];
  for (const gap of [false, true]) {
    const records = [0, 1, 1, gap ? null : 0, 1, 1].map((amount) => (amount == null ? null : { amount }));
    const { daily, result } = simulate(records, rules, { start: 1 });
    assert.equal(daily[0].plans[0].remaining, 4000);
    assert.equal(daily[1].positions[0].originalBudget, 20000);
    assert.equal(daily[1].plans.length, 0);
    assert.equal(decision(daily[1], "add").progress.signal, "continuing");
    assert.equal(decision(daily[2], "add").met, gap ? null : false);
    assert.equal(decision(daily[3], "add").progress.signal, gap ? "unconfirmed" : "new");
    assert.deepEqual(
      result.fills.map((f) => f.amount),
      gap ? [4000] : [4000, 4000]
    );
    assert.equal(daily[4].positions[0].addCount, gap ? 0 : 1);
    assert.equal(daily[4].positions[0].firstDay, daily[1].day);
  }
});

test("04 重新入选 · 预热前一日，连续信号不追买，未确认落选不提前卖", () => {
  const records = [1, 1, 0, 1, 1, null, 0, 0].map((amount) => (amount == null ? null : { amount }));
  const { daily, result } = simulate(
    records,
    [rule("buy", { subject: "new" }), rule("sell", { subject: "dropped" })],
    { start: 1 }
  );
  assert.equal(daily[0].plans.length, 0);
  assert.equal(daily[4].selected, null);
  assert.equal(decision(daily[4], "sell").met, null);
  assert.equal(daily[4].plans.length, 0);
  assert.deepEqual(
    result.fills.map((f) => f.day),
    [daily[3].day, daily[6].day]
  );
});

test("04 次数限制 · 无法成交仍可重试，整轮结束后再买重置次数", () => {
  const records = [{}, { limitUp: 10 }, {}, { amount: 0 }, {}, {}, {}];
  const buy = rule("buy", { repeat: "once", maxTimes: 1 });
  const sell = rule("sell", { subject: "dropped" });
  const { daily, result } = simulate(records, [buy, sell]);
  assert.equal(daily[1].closed.length, 1);
  assert.equal(decision(daily[1], "buy").progress.filledCount, 0);
  assert.equal(decision(daily[2], "buy").progress.filledCount, 1);
  assert.deepEqual(
    result.fills.map((f) => f.action),
    ["buy", "sell", "buy"]
  );
  assert.equal(decision(daily[4], "buy").progress.filledCount, 0);
  assert.equal(daily[5].positions[0].cycle, 2);
  assert.equal(result.summary.open, 1);
  assert.equal(result.summary.closed, 1);
});

test("04 减仓后再补 · 重新分批可再补一次，累计金额与首次成交价保持", () => {
  const records = [{}, {}, {}, {}, {}, {}];
  const reduce = rule("reduce", {
    repeat: "once",
    sellPct: 50,
    steps: [step({ label: "持有满2天", context: "days", op: "=", value: 2 })],
  });
  for (const mode of ["step", "restart"]) {
    const add = rule("add", { repeat: "once", add: { mode, portion: 20, maxAdds: 1, capCumulative: true } });
    const { daily, result } = simulate(records, [rule("buy"), add, reduce]);
    assert.deepEqual(
      result.fills.map((f) => f.action),
      mode === "restart" ? ["buy", "add", "reduce", "add"] : ["buy", "add", "reduce"]
    );
    const p = daily.at(-1).positions[0];
    assert.equal(p.firstDay, daily[1].day);
    assert.equal(p.cumulative, mode === "restart" ? 12000 : 8000);
    assert.equal(p.addCount, mode === "restart" ? 2 : 1);
  }
});

test("04 规则进度 · 窗口新信号只认已知转变，重置原因和重新计数可核对", () => {
  const records = [0, 1, 0, 1, 0, 1, 0, 1].map((amount, i) => ({ close: i === 5 ? 9 : 10, amount }));
  const buy = rule("buy", {
    steps: [step(condition("收盘高于8元", "C>8"), { mode: "events", days: 4, hits: 2 })],
    resetConditions: [condition("低于10元", "C<10")],
  });
  const { daily } = simulate(records, [buy], { start: 3 });
  assert.equal(decision(daily[0], "buy").progress.count, 2);
  assert.equal(daily[0].plans.length, 1);
  const reset = decision(daily[2], "buy").progress;
  assert.match(reset.reset, /低于10元/);
  assert.equal(reset.count, 0);
  assert.equal(reset.filledCount, 1);
  assert.equal(decision(daily[4], "buy").progress.count, 1);
});

test("04 兼容性 · 资金不足时加仓按排名优先，需在回测前确认有原始排名", () => {
  assert.throws(
    () => simulate([{}], [rule("add")], { defaults: { shortage: "priority", order: "rank" } }),
    /原始排名/
  );
});

test("04 持有满指定天数才检查 · 之前的观察不提前完成多步规则", () => {
  const records = Array.from({ length: 7 }, () => ({}));
  const sell = rule("sell", {
    frequency: "held",
    every: 4,
    steps: [step(condition("已达到成本", "C>=10")), step(condition("收盘不低于开盘", "C>=O"))],
  });
  const { daily, result } = simulate(records, [rule("buy"), sell]);
  for (const day of daily.slice(1, 4)) {
    const row = decision(day, "sell");
    assert.equal(row.progress.nextStep, 1);
    assert.equal(row.progress.scheduled, false);
    assert.equal(row.trigger, false);
  }
  assert.equal(decision(daily[4], "sell").progress.nextStep, 2);
  assert.equal(decision(daily[5], "sell").trigger, true);
  assert.equal(result.fills[1].day, daily[6].day);
});

test("04 按周或间隔交易日检查 · 只在检查日完成步骤，日线样本仍逐日累计", () => {
  for (const [frequency, first, second] of [
    ["weekly", 3, 10],
    ["interval", 0, 4],
  ]) {
    // 2026-01-01 is a Thursday in this synthetic calendar.
    const records = Array.from({ length: 13 }, () => ({}));
    const buy = rule("buy", {
      frequency,
      every: 4,
      steps: [
        step(condition("价格有效", "C>0")),
        step(condition("收盘在9元以上", "C>9"), { mode: "streak", days: 3 }),
      ],
    });
    const { daily, result } = simulate(records, [buy], { start: 1 });
    assert.equal(decision(daily[first], "buy").progress.nextStep, 2);
    assert.equal(decision(daily[first + 3], "buy").progress.count, 3);
    assert.equal(decision(daily[first + 3], "buy").trigger, false);
    assert.equal(result.fills[0].signalDay, daily[second].day);
    assert.equal(result.fills[0].day, daily[second + 1].day);
  }
});

test("04 补仓重新分批 · 旧批次的连续观察日不提前满足新批次", () => {
  const records = Array.from({ length: 6 }, () => ({}));
  const add = rule("add", {
    steps: [step(condition("仍在9元以上", "C>9"), { mode: "streak", days: 2 })],
    add: { mode: "restart", portion: 20, maxAdds: 1 },
  });
  const reduce = rule("reduce", {
    sellPct: 50,
    steps: [step({ label: "持有满2天", context: "days", op: "=", value: 2 })],
  });
  const { daily } = simulate(records, [rule("buy"), add, reduce]);
  const progress = decision(daily[3], "add").progress;
  assert.match(progress.reset, /减仓已成交/);
  assert.equal(progress.count, 1);
  assert.equal(progress.filledCount, 0);
  assert.equal(daily[3].plans.length, 0);
  assert.equal(daily[4].plans[0].action, "add");
});
