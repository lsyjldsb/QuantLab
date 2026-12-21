"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { observe, settle } = require("../server/trade-state");

const clone = (value) => JSON.parse(JSON.stringify(value));
const one = { steps: [{ mode: "once" }] };

function run(rule, series, start = 1) {
  let state;
  return series.map((v, k) => {
    const tick = { index: start + k, ...(Array.isArray(v) ? { values: v } : v) };
    const result = observe(state, rule, tick);
    state = clone(result.state);
    const replay = observe(state, rule, tick);
    assert.equal(replay.trigger, false);
    assert.deepEqual(replay.state, result.state);
    return result;
  });
}

test("盈利，上穿，连续两日低于均线，重放日线不提前或重复触发", () => {
  const rule = { steps: [{ mode: "once" }, { mode: "once" }, { mode: "streak", days: 2 }], repeat: "once" };
  function sellAtOpen(day4) {
    const days = [
      [11.1, 11.2],
      [11.3, 11.25],
      [10.9, 11.2],
      [day4, 11.15],
      [10.7, 11.05],
      [10.6, 11],
    ];
    const ticks = days.map(([close, ma], i) => {
      if (close == null) return [null, null, null];
      const prior = days[i - 1];
      return [close >= 11, prior?.[0] == null ? null : prior[0] <= prior[1] && close > ma, close < ma];
    });
    const result = run(rule, ticks);
    assert.deepEqual(
      result.slice(0, 4).map((d) => d.step),
      [1, 2, 3, 3]
    );
    assert.equal(result[2].state.track[2].count, 1);
    if (day4 >= 11.15 || day4 == null) assert.equal(result[3].state.track[2].count, 0);
    return result.filter((d) => d.trigger).map((d) => d.state.index + 1);
  }
  assert.deepEqual(sellAtOpen(10.8), [5]);
  assert.deepEqual(sellAtOpen(11.15), [7]);
  assert.deepEqual(sellAtOpen(null), [7]);
});

test("同日只前进一步，持续满足失效时只保留更早的有效进度", () => {
  const rule = { steps: [{}, { hold: "continuous" }, {}] };
  const list = run(rule, [
    [true, true, true],
    [false, true, true],
    [false, false, true],
    [false, true, true],
    [false, true, true],
  ]);
  assert.deepEqual(
    list.map((x) => x.nextStep),
    [2, 3, 2, 3, 3]
  );
  assert.deepEqual(
    list.map((x) => x.trigger),
    [false, false, false, false, true]
  );
  assert.equal(list.at(-1).state.triggers, 1);
  const gap = observe(list[1].state, rule, { index: 4, values: [true, true, true] });
  assert.equal(gap.trigger, false);
  assert.equal(gap.step, 2);
});

test("只在已知未满足转为满足时计算新信号，首日支持传入前日记录", () => {
  const series = [
    { previousValues: [false], values: [true] },
    [true],
    [false],
    [true],
    [true],
    [null],
    [true],
  ];
  const indexes = (repeat) =>
    run({ ...one, repeat }, series)
      .filter((r) => r.trigger)
      .map((r) => r.state.index);
  assert.deepEqual(indexes("edge"), [1, 4]);
  assert.deepEqual(indexes("daily"), [1, 2, 4, 5, 7]);
  assert.deepEqual(indexes("once"), [1]);
  assert.equal(observe(null, { ...one, repeat: "edge" }, { index: 10, values: [true] }).trigger, false);
  const before = observe(null, one, { index: 1, values: [false] });
  assert.equal(
    observe(before.state, { ...one, repeat: "edge" }, { index: 3, values: [true] }).trigger,
    false
  );
});

test("窗口区分满足天数与新信号次数，缺失值保留未知，补算历史不提前下单", () => {
  const window = { steps: [{ mode: "window", days: 3, hits: 2 }] };
  const events = { steps: [{ mode: "events", days: 3, hits: 2 }] };
  const series = [{ previousValues: [false], values: [true] }, [true], [true], [false], [true]];
  assert.deepEqual(
    run(window, series).map((r) => r.met),
    [false, true, true, true, true]
  );
  assert.deepEqual(
    run(events, series).map((r) => r.met),
    [false, false, false, false, false]
  );
  assert.deepEqual(
    run(events, [[false], [true], [false], [true], [false]]).map((r) => r.met),
    [false, false, false, true, false]
  );
  assert.deepEqual(
    run(window, [[true], [null], [true], [false], [false]]).map((r) => r.met),
    [false, null, true, null, false]
  );
  const warm = observe(null, events, { index: 50, history: [[false], [true], [false]], values: [true] });
  assert.equal(warm.trigger, true);
  assert.equal(warm.state.triggers, 1);
  assert.equal(observe(warm.state, events, { index: 52, values: [true] }).trigger, false);
  const seq = observe(
    null,
    { steps: [{ mode: "streak", days: 2 }, {}] },
    {
      index: 100,
      history: [
        [true, true],
        [true, true],
      ],
      values: [true, true],
    }
  );
  assert.equal(seq.nextStep, 2);
  assert.equal(seq.trigger, false);
});

test("超时日包含第 N 天，之后可结束等待、手动重置或回到指定步", () => {
  const rule = { steps: [{}, { timeout: 2 }], timeoutReset: 0 };
  const onTime = run(rule, [
    [true, true],
    [false, false],
    [false, true],
  ]);
  assert.equal(onTime[2].trigger, true);
  const delayed = run(rule, [
    [true, true],
    [true, false],
    [true, false],
    [true, true],
    [true, true],
    { reset: true },
    [true, true],
    [true, true],
  ]);
  assert.deepEqual(
    delayed.map((r) => r.nextStep),
    [2, 2, 2, 0, 0, 1, 2, 2]
  );
  assert.deepEqual(
    delayed.filter((r) => r.trigger).map((r) => r.state.index),
    [8]
  );
  const back = run({ steps: [{}, {}, { timeout: 1 }], timeoutReset: 2 }, [
    [true, false, false],
    [false, true, false],
    [false, false, false],
    [false, true, true],
    [false, false, true],
  ]);
  assert.equal(back[3].step, 2);
  assert.equal(back[3].trigger, false);
  assert.equal(back[4].trigger, true);
});

test("待执行、交易日间隔和成功次数分别核对，失效未成交不算成功", () => {
  const r = run({ ...one, repeat: "interval", interval: 2, maxTimes: 2 }, [
    [true],
    [true],
    { values: [true], pending: true },
    [true],
    [true],
    [true],
  ]);
  assert.deepEqual(
    r.filter((d) => d.trigger).map((d) => d.state.index),
    [1, 4]
  );
  const trials = run({ ...one, maxTimes: 1 }, [
    { values: [true], filledCount: 0 },
    { values: [true], filledCount: 0 },
    { values: [true], filledCount: 1 },
  ]);
  assert.deepEqual(
    trials.map((d) => d.trigger),
    [true, true, false]
  );
  assert.throws(
    () => observe(null, { steps: [{ mode: "events", days: 3, hits: 4 }] }, { index: 1, values: [true] }),
    /超过/
  );
});

const initial = settle(null, { type: "init", cash: 100000, shares: 500, price: 10, originalBudget: 30000 });
const plan = { type: "plan", action: "add", amount: 20000, id: "加一次", expires: 3 };
const fill1 = { type: "fill", id: plan.id, fillId: "A", amount: 8000, price: 10, index: 2 };
const fill2 = { ...fill1, fillId: "B", amount: 12000, index: 3 };
const pending = settle(initial, plan);
const partial = settle(pending, fill1);

test("两万加仓预留一次，8 千和 1.2 万成交只增加一次计数，重放无副作用", () => {
  assert.equal(initial.reserved, 0);
  assert.equal(initial.addCount, 0);
  assert.equal(pending.available, 80000);
  assert.equal(pending.reserved, 20000);
  assert.equal(pending.addCount, 0);
  assert.deepEqual(settle(clone(pending), plan), pending);
  assert.equal(partial.available, 80000);
  assert.equal(partial.reserved, 12000);
  assert.equal(partial.cash, 92000);
  assert.equal(partial.addCount, 1);
  assert.equal(partial.cumulative, 13000);
  assert.equal(partial.orders[plan.id].status, "partial");
  assert.deepEqual(settle(clone(partial), fill1), partial);
  const full = settle(clone(partial), fill2);
  assert.equal(full.available, 80000);
  assert.equal(full.cash, 80000);
  assert.equal(full.reserved, 0);
  assert.equal(full.addCount, 1);
  assert.equal(full.batchAdds, 1);
  assert.equal(full.cumulative, 25000);
  assert.equal(full.shares, 2500);
  assert.equal(full.orders[plan.id].filled, 20000);
  assert.equal(full.orders[plan.id].status, "filled");
  assert.deepEqual([plan, fill1, fill2].reduce(settle, clone(full)), full);
  assert.throws(() => settle(pending, { ...plan, id: "超额", amount: 81000 }), /可用资金/);
  assert.throws(() => settle(partial, { ...fill2, amount: 12000.01 }), /超过/);
});

test("取消或过期只释放余单，期满前最后一天仍可成交", () => {
  const cancel = { type: "cancel", id: plan.id };
  const cancelled = settle(partial, cancel);
  assert.equal(cancelled.orders[plan.id].released, 12000);
  assert.equal(cancelled.cash, 92000);
  assert.equal(cancelled.reserved, 0);
  assert.equal(cancelled.available, 92000);
  assert.equal(cancelled.addCount, 1);
  assert.equal(cancelled.cumulative, 13000);
  assert.deepEqual(settle(cancelled, cancel), cancelled);
  assert.deepEqual(settle(cancelled, fill1), cancelled);
  assert.throws(() => settle(cancelled, fill2), /完成或撤销/);
  assert.equal(settle(pending, cancel).addCount, 0);
  assert.deepEqual(settle(partial, { type: "expire", index: 3 }), partial);
  const expired = settle(partial, { type: "expire", index: 4 });
  assert.equal(expired.orders[plan.id].status, "expired");
  assert.equal(expired.available, 92000);
  assert.deepEqual(settle(partial, { ...fill2, index: 4 }), expired);
});

test("减仓实际成交才释放持仓和新批次，买回按实际减股扣减，首次价与本轮高点不重置", () => {
  const state = settle(null, {
    type: "init",
    cash: 40000,
    shares: 6000,
    price: 10,
    firstPrice: 9,
    firstIndex: 1,
    highestPrice: 12,
    originalBudget: 100000,
    addCount: 2,
  });
  const reduce = { type: "plan", id: "R", action: "reduce", shares: 3000, restart: true };
  const first = { type: "fill", id: "R", fillId: 1, shares: 2000, price: 10 };
  const second = { ...first, fillId: 2, shares: 1000 };
  const order = settle(state, reduce);
  assert.equal(order.reduced, false);
  assert.equal(order.shares, 6000);
  assert.equal(order.marketValue, 60000);
  assert.equal(order.availableShares, 3000);
  assert.equal(order.batchAdds, 2);
  assert.throws(() => settle(order, { ...reduce, id: "over", shares: 4000 }), /可卖数量/);
  assert.throws(() => settle(order, plan), /待卖/);
  const firstSale = settle(order, first);
  assert.equal(firstSale.batchAdds, 0);
  assert.equal(firstSale.reduced, true);
  assert.equal(firstSale.remainingSoldShares, 2000);
  const after = settle(firstSale, second);
  assert.equal(after.remainingSoldShares, 3000);
  assert.equal(after.addCount, 2);
  assert.equal(after.marketValue, 30000);
  assert.equal(after.cumulative, 60000);
  assert.equal(after.originalBudget, 100000);
  assert.equal(after.firstPrice, 9);
  assert.equal(after.firstIndex, 1);
  assert.equal(after.highestPrice, 12);
  const buyBack = [
    { ...plan, amount: 33000 },
    { ...fill1, price: 11, amount: 11000 },
  ].reduce(settle, after);
  assert.equal(buyBack.remainingSoldShares, 2000);
  assert.equal(buyBack.batchAdds, 1);
  assert.equal(buyBack.addCount, 3);
  assert.equal(buyBack.averagePrice, 10.25);
  const done = settle(buyBack, { ...fill2, price: 11, amount: 22000 });
  assert.equal(done.remainingSoldShares, 0);
  assert.equal(done.addCount, 3);
  assert.equal(done.cumulative, 93000);
  assert.equal(settle(done, { type: "mark", price: 10, high: 14 }).highestPrice, 14);
});

test("分笔建仓可使用小数股，全部卖出结束本轮，重新建仓从头记录", () => {
  const first = [
    { type: "init", cash: 10000 },
    { type: "plan", action: "buy", id: "B", amount: 3000, originalBudget: 5000 },
    { type: "fill", id: "B", fillId: "1", amount: 1000, price: 8, index: 1 },
    { type: "fill", id: "B", fillId: "2", amount: 2000, price: 12, index: 2 },
  ].reduce(settle, null);
  assert.equal(first.firstPrice, 8);
  assert.equal(first.firstIndex, 1);
  assert.equal(first.addCount, 0);
  assert.equal(first.shares, 291.6666666667);
  assert.equal(first.cycle, 1);
  assert.equal(first.originalBudget, 5000);
  const sold = [
    { type: "plan", id: "S", action: "sell" },
    { type: "fill", id: "S", fillId: "F", shares: first.shares, price: 12 },
  ].reduce(settle, first);
  assert.equal(sold.shares, 0);
  assert.equal(sold.cumulative, 0);
  assert.equal(sold.remainingSoldShares, 0);
  assert.equal(sold.cash, 10500);
  const again = [
    { type: "plan", id: "B2", action: "buy", amount: 50 },
    { type: "fill", id: "B2", fillId: "F2", price: 5, amount: 50, index: 12 },
  ].reduce(settle, sold);
  assert.equal(again.firstPrice, 5);
  assert.equal(again.firstIndex, 12);
  assert.equal(again.highestPrice, 5);
  assert.equal(again.cycle, 2);
  assert.equal(again.addCount, 0);
});
