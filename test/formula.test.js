"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { compileFormula, formulaHelp } = require("../server/formula");

const candles = (values) =>
  values.map((close) => ({
    close,
    open: 10,
    high: close + 1,
    low: close - 1,
    volume: 25000,
    amount: 270000,
  }));
const run = (text, values = [10, 10, 12]) => compileFormula(text).evaluate(candles(values));

test("变量、注释、中文标点、字段和单位", () => {
  const f = compileFormula(
    "{ 本地日线 }\n周期：=2；均价:=ma(close，周期)；选股：C > 均价 AND V=250 AND AMOUNT=270000；"
  );
  assert.equal(f.lookback, 2);
  assert.equal(f.fullHistory, false);
  assert.equal(f.kind, "boolean");
  assert.equal(f.evaluate(candles([10, 12])), true);
  assert.equal(f.evaluate(candles([10, 10])), false);
  assert.equal(f.evaluate(candles([12])), null);
  assert.equal(run("O+H+L+C+VOL"), 296);
  assert.equal(run("HIGH-LOW+OPEN-CLOSE"), 0);
  assert.equal(run("IF(C>O,1,0)"), 1);
  assert.equal(run("NOT(C<=O) && (C>=10 OR O<>10)"), true);
  assert.equal(run("C>10 OR C<0 AND C>15"), true);
  assert.equal(run("ABS(-3)+MAX(C,11)*2-4/MIN(4,C)"), 26);
  assert.equal(run("NOT(C>O)"), false);
  assert.ok(Array.isArray(formulaHelp));
});

test("MA 上穿需要上一日及今日的完整均线，不把连续站上算作反复上穿", () => {
  const f = compileFormula("CROSS(C,MA(CLOSE,60))");
  const flat = Array(60).fill(10.1);
  assert.equal(f.lookback, 61);
  assert.equal(f.evaluate(candles(flat)), null);
  assert.equal(f.evaluate(candles([...flat, 10.1])), false);
  assert.equal(f.evaluate(candles([...flat, 10.2])), true);
  assert.equal(f.evaluate(candles([...flat, 10.2, 10.3])), false);
  assert.equal(f.evaluate(candles([...flat, 10.2])), true);
  assert.equal(run("CROSS(MA(C,2),C)", [10, 10, 9]), true);
  assert.equal(run("CROSS(C,10)", [10, 11]), true);
  assert.equal(run("REF(C,0)"), 12);
  assert.equal(run("REF(C,2)"), 10);
  assert.equal(run("昨日信号:=REF(C>O,1); 昨日信号 AND C>O", [10, 11, 12]), true);
});

test("顶层比较和上穿可核对两侧数值，数据不足时不返回虚构的比较值", () => {
  const bars = candles([10, 10, 12]);
  const cross = compileFormula("短线:=CROSS(C,MA(C,2)); XG:短线");
  const detail = {};
  assert.equal(cross.evaluate(bars, detail), true);
  assert.deepEqual(detail, { operator: "CROSS", left: 12, right: 11, priorLeft: 10, priorRight: 10 });
  const comparison = {};
  assert.equal(compileFormula("C<MA(C,2)").evaluate(bars, comparison), false);
  assert.deepEqual(comparison, { operator: "<", left: 12, right: 11 });
  const empty = {};
  assert.equal(cross.evaluate(bars.slice(0, 2), empty), null);
  assert.equal(compileFormula("C>0 AND V>0").evaluate(bars, empty), true);
  assert.equal(compileFormula("C/(C-C)>0").evaluate(bars, empty), null);
  assert.deepEqual(empty, {});
});

test("纯常量与依赖行情的权重可在保存前区分", () => {
  assert.equal(compileFormula("负值:=2-3;负值").constant, -1);
  assert.equal(compileFormula("REF(-1,2)").constant, -1);
  assert.equal(compileFormula("N:=5; MA(C,N)").constant, undefined);
  assert.equal(compileFormula("1>2").constant, false);
});

test("布尔、数值、短路和未知值彼此可区分", () => {
  const bars = candles([10, 11, 12]);
  bars[1].amount = null;
  const check = (text) => compileFormula(text).evaluate(bars);
  assert.equal(check("MA(AMOUNT,2)"), null);
  assert.equal(check("REF(AMOUNT,1)>1"), null);
  assert.equal(check("C>0 OR REF(AMOUNT,1)>1"), true);
  assert.equal(check("C<0 AND REF(AMOUNT,1)>1"), false);
  assert.equal(check("EVERY(AMOUNT<1,2)"), false);
  assert.equal(check("EXIST(AMOUNT>1,2)"), true);
  assert.equal(check("COUNT(AMOUNT>1,2)"), null);
  assert.equal(check("IF(C>0,0,REF(AMOUNT,1))"), 0);
  assert.equal(check("IF(REF(AMOUNT,1)>1,1,0)"), null);
  assert.equal(check("C/(C-C)"), null);
  assert.equal(check("IF(C=O,C>12,C>9)"), true);
  assert.equal(run("IF(C=O,0,C-O)", [10]), 0);
});

test("嵌套窗口使用正确回看长度，重复调用不沿用上一只股票的行情", () => {
  assert.equal(compileFormula("REF(MA(C,5),3)").lookback, 8);
  assert.equal(compileFormula("COUNT(CROSS(C,MA(C,20)),5)").lookback, 25);
  assert.equal(run("HHV(H,3)-LLV(L,3)", [9, 15, 10, 14]), 7);
  assert.equal(run("SUM(C,2)"), 22);
  assert.equal(run("COUNT(C>=10,3)"), 3);
  assert.equal(run("EXIST(C>O,3)"), true);
  assert.equal(run("EVERY(C>=O,3)"), true);
  assert.equal(run("EVERY(C>O,3)"), false);
  const f = compileFormula("快线:=MA(C,2);SUM(HHV(快线,3)-LLV(快线,3),4)");
  assert.equal(f.lookback, 7);
  for (const n of [7, 12, 100, 11, 9, 7]) {
    const values = Array.from({ length: n }, (_, i) => ((i * 47 + n * 3) % 13) + 2);
    const ma = values.slice(1).map((v, i) => (v + values[i]) / 2);
    const expected = ma
      .slice(2)
      .map((_, i) => {
        const window = ma.slice(i, i + 3);
        return Math.max(...window) - Math.min(...window);
      })
      .slice(-4)
      .reduce((a, b) => a + b, 0);
    assert.equal(f.evaluate(candles(values)), expected);
  }
});

test("MACD 从完整历史计算，金叉与内置策略相同", () => {
  const macd = require("../server/screens/macd");
  const f = compileFormula("DIF:=EMA(C,12)-EMA(C,26); DEA:=EMA(DIF,9); XG:CROSS(DIF,DEA);");
  assert.equal(f.fullHistory, true);
  assert.equal(f.lookback, 27);
  const bars = candles(Array.from({ length: 220 }, (_, i) => 10 + Math.sin(i / 5) * 2 + Math.cos(i / 8)));
  bars.forEach((b, i) => {
    b.date = String(i + 1);
  });
  const days = bars.map((b) => b.date);
  assert.equal(f.evaluate(bars.slice(0, 26)), null);
  for (let n = 27; n <= bars.length; n++) {
    const slice = bars.slice(0, n);
    const result = macd({ bars: slice, days, index: n - 1, strategy: {} });
    assert.equal(f.evaluate(slice), Boolean(result?.pick));
  }
  assert.equal(run("EMA(MA(C,2),2)", [9, 11, 13]), 10 + 4 / 3);
});

test("拒绝未来数据、循环、错误类型、过大周期、错误语法和未支持的调用", () => {
  for (const [text, pattern] of [
    ["", /请填写/],
    ["{未结束", /注释/],
    ["A:=C;", /输出/],
    ["A:=MA(C,5); A:=H; A>O", /重复/],
    ["A:=B; B:=A; XG:A>5", /循环/],
    ["A:=A; A", /循环/],
    ["XG:XG;", /循环/],
    ["REF(C,-1)", /未来/],
    ["N:=1-2;REF(C,N)", /未来/],
    ["REFX(C,1)", /未来/],
    ["X:=BACKSET(C>O,3); C>0", /未来/],
    ["MA(C,V)", /固定整数/],
    ["MA(C,0)", /固定整数/],
    ["MA(C,2.5)", /固定整数/],
    ["MA(C,99999999)", /固定整数/],
    ["C/0", /除/],
    ["C/((3-1)-2)", /除/],
    ["MA(C>O,2)", /数值/],
    ["C AND O", /真假/],
    ["IF(C>O,1,C>O)", /两个返回值/],
    ["MA(C)", /参数/],
    ["FOO(C)", /不支持函数/],
    ["ABC>0", /未定义/],
    ["XG:(((((", /需要/],
    ["XG:C>O;XG2:C>10;", /一个输出/],
    ["globalThis.value", /无法识别/],
    ["constructor()", /不支持/],
    ["(".repeat(70) + "C" + ")".repeat(70), /过深/],
    ["C".repeat(4097), /过长/],
  ])
    assert.throws(() => compileFormula(text), pattern, text);
  assert.throws(() => compileFormula("X:=C;\r\n  XG:UNKNOWN(C);"), { line: 2, column: 6, status: 400 });
});
