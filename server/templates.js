"use strict";

// 只把可展示的策略属性发给客户端。
const selectors = require("./screens").map(
  ({ type, name, scope, description, indicator = "VOL", pricing, ranking, scoring, scoreMax, columns }) => ({
    kind: "select",
    type,
    name,
    scope,
    description,
    indicator,
    pricing: pricing ?? (indicator === "MACD" ? "日线 · 不复权 · 12 / 26 / 9" : "日线 · 不复权"),
    ranking,
    scoring,
    columns,
    params: scoring ? { minScore: 0 } : {},
    scoreMax: scoring ? (scoreMax ?? 100) : null,
  })
);

module.exports = [
  ...selectors,
  {
    kind: "trade",
    type: "rank",
    name: "排名优先",
    params: { limit: "", days: "" },
    description: "按入选排名买入，持有指定交易日。",
  },
  {
    kind: "trade",
    type: "equal",
    name: "等额买入",
    params: { limit: "", days: "" },
    description: "按相同预算建仓，持有指定交易日。",
  },
  {
    kind: "risk",
    type: "cap",
    name: "总仓位上限",
    params: { maxPct: "" },
    description: "限制持仓市值占总资产的比例。",
  },
];
