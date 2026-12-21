"use strict";

module.exports = function trend({ bars }) {
  if (bars.length < 20) return { missing: "不足 20 根有效日线" };
  if (bars.some((b) => !Number.isFinite(b.close) || b.close <= 0)) return { missing: "收盘价异常" };
  // 未复权日线以分为最小单位，比较整数总和以免等于均线时因浮点误差误判为高于。
  const cents = bars.map((bar) => Math.round(bar.close * 100));
  const sum = (n) => cents.slice(-n).reduce((s, p) => s + p, 0);
  const short = sum(5),
    long = sum(20);
  if (cents.at(-1) * 5 <= short || short * 4 <= long) return null;
  const close = bars.at(-1).close,
    ma5 = short / 500,
    ma20 = long / 2000;
  const daysAbove = cents.filter((v) => v * 20 > long).length;
  const score = daysAbove * 5;
  return {
    pick: {
      summary: "收盘价站上 5 日均线，且 5 日均线高于 20 日均线。",
      conditions: [
        { label: "收盘价", rule: "高于 5 日均线", actual: close.toFixed(2) + " > " + ma5.toFixed(3) },
        { label: "5 日均线", rule: "高于 20 日均线", actual: ma5.toFixed(3) + " > " + ma20.toFixed(4) },
      ],
      score,
      factors: [
        { label: "收盘高于当前 20 日均价", value: daysAbove + " / 20 天", weight: 100, points: score },
      ],
    },
  };
};
