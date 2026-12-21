"use strict";
const macd = require("./macd");
const trend = require("./trend");
const bottom = require("./bottom");

const scope = "本地沪深股票 · 当日未停牌";
const macdScope = scope + " · 至少 27 根有效日线";
const trendScope = scope + " · 至少 20 根有效日线";
const bottomScope = "沪深主板及创业板 · 排除风险股 · 200 日基础池";
const bottomScore = bottom.scoreDescription();
const trendScoring = "近 20 日收盘价高于本次 20 日均价的天数，每天 5 分";
const trendRule = {
  inspect: trend,
  limit: 20,
  skipSuspended: true,
  scope: trendScope,
  scoring: trendScoring,
};
const macdRule = { inspect: macd, needsCloses: true, scope: macdScope, indicator: "MACD" };

// 计算函数和页面说明在同一处声明。每个规则可独立定义排名、评分和需要的历史长度。
module.exports = [
  {
    type: "macd",
    name: "MACD 金叉",
    ...macdRule,
    description: "前一交易日快线不高于慢线，当日收盘时快线上穿慢线。",
  },
  {
    type: "liquid",
    name: "MACD 金叉 · 成交额排名",
    ...macdRule,
    description: "筛出日线 MACD 金叉的股票，按当日成交额从高到低排名。",
    order: (row) => row.bar.amount,
    requireAmount: true,
    ranking: "按当日成交额从高到低，同额并列",
  },
  {
    ...bottom,
    limit: 200,
    order: (row) => row.score,
    breakTies: true,
    type: "bottom",
    name: "放量探底",
    scope: bottomScope,
    description: "股价在 60 日均线上方，放量下探后回升，按四项指标综合排名。",
    scoring: bottomScore,
    ranking: "按综合评分从高到低，同分按代码升序",
    pricing: "按复权价格计算形态",
  },
  {
    type: "strength",
    name: "均线多头 · 趋势强度",
    ...trendRule,
    description: "收盘价高于 5 日均线，5 日均线高于 20 日均线。按近 20 日表现打分。",
  },
  {
    type: "trend",
    name: "均线多头 · 强度排行",
    ...trendRule,
    description: "收盘价高于 5 日均线，5 日均线高于 20 日均线。按得分从高到低排名。",
    order: (row) => row.score,
    ranking: "按评分从高到低，同分并列",
  },
];
