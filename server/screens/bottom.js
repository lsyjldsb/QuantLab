"use strict";
const scorePercentiles = require("./percentiles");

// 放量探底的四项分位都以当日整个基础池为分母，筛选形态时保留未命中的分位输入。
const factors = [
  { label: "近 3 日回落", weight: 40, sign: -1 },
  { label: "近 60 日表现", weight: 30, sign: 1 },
  { label: "量价强度", weight: 20, sign: 1 },
  { label: "低波动", weight: 10, sign: -1 },
];
const pct = (v) => (100 * v).toFixed(2) + "%";
const positive = (v) => Number.isFinite(v) && v > 0;
const UNIT_ERROR = "成交量或成交额异常，请核对股、手及元的单位";

function eligible(code, name, last) {
  const label = name?.normalize("NFKC").replace(/\s/g, "").toUpperCase();
  return (
    /^(?:60[0135]|00[0123]|30\d)\d{3}$/.test(code) &&
    label &&
    label !== code &&
    !/ST|退|^(?:未知|未知名称|名称未知|未知股票|N\/A|UNKNOWN|NONE|NULL|NAN|-|--|<NA>)$/.test(label) &&
    !last.risk
  );
}

function barError(b) {
  if (!positive(b.factor)) return "复权因子异常";
  if (
    !positive(b.low) ||
    !positive(b.open) ||
    !positive(b.close) ||
    !positive(b.high) ||
    b.low > Math.min(b.open, b.close) ||
    b.high < Math.max(b.open, b.close)
  )
    return "日线价格异常";
  if (!positive(b.volume) || !positive(b.amount)) return "成交量或成交额异常";
  if (b.amount < (b.low - 0.01) * b.volume || b.amount > (b.high + 0.01) * b.volume) return UNIT_ERROR;
  return null;
}

function validLimits(b) {
  return positive(b.limitUp) && positive(b.limitDown) && b.limitUp > b.limitDown;
}

function checkPool(stock, bars, index, days) {
  const last = bars.at(-1);
  if (!eligible(stock.code, stock.name, last)) return { excluded: true };
  if (index < 199) return { missing: "市场历史不足 200 个交易日" };
  if (stock.firstDay > days[index - 199]) return { excluded: true };
  if (bars.length !== 200) return { missing: "不足 200 根日线" };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (b.suspended || b.special) return { excluded: true };
    if (b.date !== days[index - 199 + i]) return { missing: "200 日内日线不连续" };
    const missing = barError(b);
    if (missing) return { missing };
  }
  if (!validLimits(last)) return { missing: "缺少有效涨跌停价" };
  return null;
}

function inspect({ stock, bars, index, days }) {
  const invalid = checkPool(stock, bars, index, days);
  if (invalid) return invalid;
  return inspectWindow(bars, 199, true);
}

// 选股页和回测共用同一组指标。用报价的整数分和截至当日的因子，
// 避免刚好收复 60% 或刚好开在限价上的情况受到浮点分币误差影响。
const cents = (v) => Math.round(v * 100);
const adjustedClose = (bar, factor) => cents(bar.close) * (bar.factor / factor);

function inspectWindow(bars, end, detail = false) {
  const last = bars[end];
  const factor = last.factor;
  let amount = 0,
    volume = 0,
    pressure = 0,
    sum20 = 0,
    sum5 = 0,
    trueRange = 0,
    priorRange = 0,
    repair;
  for (let i = end - 19; i <= end; i++) amount += bars[i].amount;
  if (amount / 20 < 1e8) return { excluded: true };
  for (let i = end - 19; i <= end; i++) {
    const b = bars[i];
    const scale = b.factor / factor;
    const high = cents(b.high) * scale,
      low = cents(b.low) * scale,
      close = cents(b.close) * scale;
    repair = high === low ? 0.5 : (close - low) / (high - low);
    volume += b.volume;
    pressure += (2 * repair - 1) * b.volume;
    sum20 += close;
    if (i > end - 5) sum5 += close;
    if (i >= end - 14) {
      const previous = adjustedClose(bars[i - 1], factor);
      const tr = Math.max(high, previous) - Math.min(low, previous);
      if (i > end - 14) trueRange += tr;
      if (i < end) priorRange += tr;
    }
  }
  const c = cents(last.close);
  const above = c > sum20 / 20;
  const volatility = trueRange / 14 / c;
  const metrics = [
    c / adjustedClose(bars[end - 3], factor) - 1,
    c / adjustedClose(bars[end - 60], factor) - 1,
    pressure / volume,
    volatility,
  ];
  const ceiling = ((sum5 / 5) * 103) / 100;
  const dip = adjustedClose(bars[end - 1], factor) - priorRange / 14;
  const ratio = last.volume / ((volume - last.volume + bars[end - 20].volume) / 20);
  if (
    !(
      last.high > last.low &&
      last.close > last.limitDown &&
      last.close < last.limitUp &&
      volatility >= 0.018 &&
      volatility <= 0.08 &&
      cents(last.low) < dip &&
      repair >= 0.6 &&
      ratio >= 1.1 &&
      c < ceiling
    )
  ) {
    return { metrics, above };
  }
  let sum60 = 0;
  for (let i = end - 59; i <= end; i++) sum60 += adjustedClose(bars[i], factor);
  const ma60 = sum60 / 60;
  if (c <= ma60) return { metrics, above };
  if (!detail) {
    let support = Infinity;
    for (let i = end - 9; i <= end; i++) {
      support = Math.min(support, cents(bars[i].low) * (bars[i].factor / factor));
    }
    return {
      metrics,
      above,
      pick: {
        close: last.close,
        amount: last.amount,
        atr: trueRange / 1400,
        cap: Math.floor(c + (trueRange * 3) / 140) / 100,
        support: support / 100,
        stop: Math.min((support - 3) * 100, support * 98) / 10000,
      },
    };
  }
  const price = (v) => (v / 100).toFixed(4);
  return {
    metrics,
    pick: {
      summary: "股价在 60 日均线上方，盘中明显下探，收盘时收复了当天大部分跌幅，成交量同步放大。",
      conditions: [
        { label: "基础范围", rule: "主板或创业板，排除风险股", actual: "连续 200 日有效" },
        {
          label: "日均成交额",
          rule: "近 20 日至少 1 亿元",
          actual: (amount / 20 / 1e8).toFixed(2) + " 亿元",
        },
        {
          label: "当日振幅",
          rule: "最高价高于最低价",
          actual: last.high.toFixed(2) + " > " + last.low.toFixed(2),
        },
        {
          label: "收盘未封板",
          rule: "跌停价 < 收盘价 < 涨停价",
          actual: [last.limitDown, last.close, last.limitUp].map((x) => x.toFixed(2)).join(" < "),
        },
        { label: "相对波动", rule: "14 日平均真实波幅占比 1.8% 至 8%", actual: pct(volatility) },
        {
          label: "中期趋势",
          rule: "收盘价高于 60 日均线",
          actual: last.close.toFixed(2) + " > " + price(ma60),
        },
        {
          label: "盘中下探",
          rule: "最低价低于昨收减去昨日平均真实波幅",
          actual: last.low.toFixed(2) + " < " + price(dip),
        },
        { label: "收盘修复", rule: "收盘位于当日高低区间的 60% 以上", actual: pct(repair) },
        { label: "放量", rule: "至少为此前 20 日均量的 1.1 倍", actual: ratio.toFixed(3) + " 倍" },
        {
          label: "收盘位置",
          rule: "收盘价低于 5 日均线的 103%",
          actual: last.close.toFixed(2) + " < " + price(ceiling),
        },
      ],
      factors: [],
    },
  };
}

function scoreDescription(weights) {
  return factors.map((f, i) => f.label + " " + (weights?.[i] ?? f.weight) + "%").join("、");
}

function score(pool, weights) {
  const rules = weights ? factors.map((factor, i) => ({ ...factor, weight: weights[i] })) : factors;
  scorePercentiles(pool, rules, (raw, k) => (k === 2 ? raw.toFixed(4) : pct(raw)));
}

module.exports = {
  inspect,
  score,
  scoreDescription,
  eligible,
  barError,
  validLimits,
  inspectWindow,
  UNIT_ERROR,
};
