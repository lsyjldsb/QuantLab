"use strict";

const { isDeepStrictEqual } = require("node:util");
const profile = "bottom-single-v1";
const isDip = (params) => params?.profile === profile;

// Keep the versioned recipe in the strategy snapshot. No strategy name or
// account ID affects execution. Cloning it into an ordinary rule editor would
// lose the signal-day support line, cumulative tiers and opening price cap.
function dipItem() {
  function rule(id, name, action, description) {
    return {
      id,
      name,
      description,
      action,
      enabled: true,
      time: "next",
      subject: action === "buy" ? "candidates" : "holdings",
      target: "self",
      frequency: "daily",
      repeat: "daily",
      unfilled: action === "buy" ? "drop" : "keep",
      ...(action === "buy" ? {} : { validDays: 10000 }),
      ...(id === "support" ? { stopLoss: true } : {}),
      steps: [{ mode: "once", logic: "all", conditions: [] }],
    };
  }
  return {
    name: "放量探底 · 单股满仓",
    description:
      "空仓只买放量探底第 1 名，次日开盘超限不追、不递补。涨 5% 和 10% 分档减仓，跌破支撑止损线或触发盈利保护就清仓。含大盘暂停规则和原版税费、滑点。",
    kind: "trade",
    type: "rules",
    params: {
      profile,
      defaults: {
        range: "top",
        end: 1,
        order: "rank",
        held: "after",
        maxStocks: 1,
        refill: false,
        distribution: "equal",
        base: "cash",
        budget: 100,
        portion: 100,
        shortage: "priority",
      },
      rules: [
        rule(
          "leader",
          "空仓买第 1 名",
          "buy",
          "前一收盘空仓才买。次日开盘不高于信号日收盘价加 0.30 倍 14 日平均真实波幅，按可用资金整手买入。减仓后不加仓，清仓当天不开新仓。"
        ),
        rule(
          "market",
          "大盘暂停开仓",
          "buy",
          "沪深 300 低于 10 日均线，且基础池中站上 20 日均线的股票占比低于 30% 并较前日下降，三项同时满足就暂停次日买入。"
        ),
        rule("risk-status", "风险警示清仓", "sell", "持股进入风险警示状态，在首个可卖开盘清仓。"),
        rule(
          "support",
          "跌破固定支撑止损线",
          "sell",
          "取信号日及此前共 10 日最低价，减去该价格的 2% 与 0.03 元中较大者。收盘低于这条线，下一可卖开盘清仓。"
        ),
        rule(
          "ma60",
          "回落至 60 日均线",
          "sell",
          "收盘较买入日实际开盘价涨满 5% 后，收盘曾站上 60 日均线，再回到均线或以下就清仓。等于均线可在当天同时满足。"
        ),
        rule(
          "trail",
          "从持仓高点回落 8%",
          "sell",
          "首次收盘涨满 5% 后，收盘较买入以来的盘中最高价回落至少 8% 就清仓。计入启动前和当天的最高价。"
        ),
        rule(
          "tiers",
          "涨 5% 和 10% 分档减仓",
          "reduce",
          "按买入日实际开盘价计算，收盘涨满 5% 或 10% 分别累计卖出原仓的 1/3 或 2/3，向下取整到百股。跨档只卖一笔，清仓优先。"
        ),
      ],
    },
  };
}
function checkDip(params, selector) {
  if (!isDeepStrictEqual(params, dipItem().params))
    throw Object.assign(Error("放量探底单股满仓的规则版本或参数不一致，请重新选择交易策略"), { status: 400 });
  if (selector && (selector.type !== "bottom" || !isDeepStrictEqual(selector.params, { minScore: 0 })))
    throw Object.assign(Error("请配合系统内置的放量探底选股策略使用"), { status: 400 });
}

module.exports = { dipItem, isDip, checkDip };
