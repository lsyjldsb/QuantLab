"use strict";

function signal(bar, dif, dea, sign) {
  const [year, month, day] = bar.date.split("-");
  // 很接近时多展示几位，避免出现「0.0213 > 0.0213」。
  let precision = 4;
  while (dif !== dea && dif.toFixed(precision) === dea.toFixed(precision) && precision < 9) precision++;
  return {
    label: year + "年" + month + "月" + day + "日",
    rule: "DIF " + sign + " DEA",
    actual: dif.toFixed(precision) + " " + sign + " " + dea.toFixed(precision),
  };
}

// Both one-day screens and the interval cache use exactly the same recurrence.
function accumulate(prices, state) {
  let { fast = prices[0], slow = prices[0], dif = 0, dea = 0, count = 0 } = state || {};
  let prevDif,
    prevDea,
    invalid = state?.invalid ?? false;
  for (const price of prices) {
    if (!Number.isFinite(price) || price <= 0) invalid = true;
    prevDif = dif;
    prevDea = dea;
    fast += ((price - fast) * 2) / 13;
    slow += ((price - slow) * 2) / 27;
    dif = fast - slow;
    dea += ((dif - dea) * 2) / 10;
    count++;
  }
  return { fast, slow, dif, dea, prevDif, prevDea, count, invalid };
}

module.exports = function macd({ bars, days, index, strategy, closes, macd }) {
  const last = bars.at(-1);
  const previous = bars.at(-2);
  const state = macd ?? accumulate(closes ?? bars.filter((b) => !b.suspended).map((b) => b.close));
  if (state.count < 27) return { missing: "不足 27 根有效日线" };
  if (!previous || previous.date !== days[index - 1]) return { missing: "缺少前一交易日行情" };
  if (previous.suspended) return { excluded: true };
  if (strategy.requireAmount && (!Number.isFinite(last.amount) || last.amount < 0))
    return { missing: "缺少有效成交额" };

  if (state.invalid) return { missing: "收盘价异常" };
  const { dif, dea, prevDif, prevDea } = state;
  if (prevDif > prevDea || dif <= dea) return null;
  return {
    pick: {
      summary: "前一交易日快线不高于慢线，当日收盘时快线上穿慢线，形成金叉。",
      conditions: [signal(previous, prevDif, prevDea, "≤"), signal(last, dif, dea, ">")],
    },
  };
};
module.exports.accumulate = accumulate;
