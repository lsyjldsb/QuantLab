"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { dipSignals } = require("../server/dip-signals");
const { screen } = require("../server/screen");

function fixture(count = 5) {
  const days = Array.from({ length: 268 }, (_, i) =>
    new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10)
  );
  const stocks = Array.from({ length: count }, (_, i) => ({
    code: String(i + 1).padStart(6, "0"),
    market: "SZ",
    name: "样本" + i,
    board: "深市主板",
    firstDay: days[0],
    lastDay: days.at(-1),
  }));
  const histories = stocks.map((s) =>
    days.map((date) => ({
      date,
      name: s.name,
      close: 10,
      open: 10,
      low: 9.8,
      high: 10.2,
      volume: 20e6,
      amount: 200e6,
      limitUp: 11,
      limitDown: 9,
      factor: 1,
    }))
  );
  const market = {
    days,
    stocks,
    bars(stock, day, count) {
      return histories[stocks.indexOf(stock)].filter((b) => b.date <= day).slice(-count);
    },
  };
  const index = Object.fromEntries(days.map((d) => [d, 3000]));
  // Exactly on both the 60% repair and 1.10 relative-volume boundaries.
  function recover(i, t = 200) {
    Object.assign(histories[i][t], { high: 10.5, low: 9.5, close: 10.1, volume: 22e6, amount: 220e6 });
  }
  const run = (start = 200, end = days.length - 1) => dipSignals(market, days[start], days[end], index);
  return { market, histories, days, index, recover, run };
}

test("放量探底按日批算和选股页名单、分数一致，非候选参与分位，同分只取代码最小者", () => {
  const { market, histories, days, recover, run } = fixture();
  recover(1);
  recover(0);
  recover(2);
  recover(3);
  histories[2][129].special = true;
  histories[3].splice(120, 1);
  const day = days[200],
    result = run()(day);
  const live = screen(market, { type: "bottom" }, day);
  assert.equal(result.pool, 3);
  assert.equal(result.count, 2);
  assert.equal(result.top, result.rows[0]);
  assert.deepEqual(
    result.rows.map((x) => [x.code, x.score]),
    live.rows.map((x) => [x.code, Number((x.score / 100).toFixed(10))])
  );
  assert.equal(result.top.code, "000001");
  assert.equal(result.top.amount, 220e6);
  assert.equal(result.top.atr, 620 / 1400);
  assert.equal(result.top.cap, 10.23);
  assert.equal(result.top.support, 9.5);
  assert.equal(result.top.stop, 9.31);
  assert.equal(result.breadth, 2 / 3);
  assert.equal(result.previousBreadth, 0);
  assert.equal(result.paused, false);
});

test("大盘暂停要求三项同时成立，使用昨日自己的基础池，暂停不删除候选", () => {
  const { histories, days, index, recover, run } = fixture();
  const day = days[200];
  histories[0][199].close = 10.1;
  histories[1][199].close = 10.1;
  histories[4][199].name = "*Ｓ Ｔ风险";
  recover(0);
  index[day] = 2990;
  const result = run()(day);
  assert.equal(result.previousBreadth, 0.5);
  assert.equal(result.breadth, 0.2);
  assert.equal(result.indexMA10, 2999);
  assert.equal(result.paused, true);
  assert.equal(result.top.code, "000001");
  index[day] = 3000;
  assert.equal(run()(day).paused, false);
  index[day] = 2990;
  histories[1][200].close = 10.15;
  assert.equal(run()(day).paused, false);
  histories[1][200].close = 10;
  histories[0][199].close = histories[1][199].close = 10;
  assert.equal(run()(day).paused, false);
});

test("放量探底分段、单日和跨块续算一致，沪深 300 续算校验不包含未来", () => {
  const { days, recover, index, run } = fixture();
  recover(0, 264);
  const signal = run(),
    day = days[264];
  assert.equal(signal(days[200]).top, null);
  const daily = run(264, 264);
  assert.deepEqual(signal(day), daily(day));
  assert.equal(signal(day).top.code, "000001");
  assert.equal(signal.digest(day), daily.digest(day));
  index[days[265]] = 3001;
  assert.equal(signal.digest(day), run(263).digest(day));
  assert.notEqual(signal.digest(days[265]), run(263).digest(days[265]));
  index[days[0]] = 2990;
  assert.notEqual(signal.digest(day), run(263).digest(day));
});

test("缺失与异常行情只在受影响日期报错，基础池为空不能当作无候选", () => {
  const { days, histories, index, run } = fixture();
  assert.throws(() => run(199), /201 个交易日/);
  delete index[days[203]];
  const signal = run();
  assert.equal(signal(days[200]).count, 0);
  assert.throws(() => signal(days[203]), /缺少沪深 300/);
  histories[0][202].volume /= 100;
  const invalid = run();
  assert.equal(invalid(days[201]).pool, 5);
  assert.throws(() => invalid(days[202]), /核对股、手及元/);
  histories.forEach((h) => (h[201].suspended = true));
  assert.throws(() => run()(days[201]), /基础池为空/);
});
