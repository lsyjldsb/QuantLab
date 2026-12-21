"use strict";
const { validateGroup } = require("./trade-config");
const { compare } = require("./trade-observe");

const names = {
  up: "上涨家数",
  rising: "上涨占比",
  aboveMA: "站上均线占比",
  lossPct: "亏损持仓占比",
  lossCount: "亏损持仓只数",
  lossValue: "亏损持仓市值",
  minProfit: "最低持仓涨幅",
  maxProfit: "最高持仓涨幅",
  stops: "触发止损只数",
  filledStops: "止损首次成交只数",
  position: "总仓位",
  cash: "可用金额",
  return: "账户收益率",
};
const marketMetrics = ["up", "rising", "aboveMA"];
const check = (ok, message) => {
  if (!ok) throw Object.assign(Error(message), { status: 400 });
};
const one = (v, values, label) => check(values.includes(v), "请检查" + label);
function pct(v, label) {
  check(Number.isFinite(v) && v >= 0 && v <= 100, label + "应在 0% 至 100% 之间");
}
function count(n, min, max, label) {
  check(Number.isInteger(n) && n >= min && n <= max, label + "应为 " + min + " 至 " + max + " 的整数");
}
function threshold(p, v, op) {
  check(Object.hasOwn(compare, op) && Number.isFinite(v), "请填写判断条件的比较方式和数值");
  if (["rising", "aboveMA", "lossPct", "position"].includes(p.metric)) pct(v, "判断比例");
  if (["up", "lossCount", "stops", "filledStops"].includes(p.metric)) count(v, 0, 100000, "判断数量");
  if (["lossValue", "cash"].includes(p.metric)) check(v >= 0, "判断金额不能为负数");
}
function validateBands(p) {
  check(Array.isArray(p.bands) && p.bands.length && p.bands.length <= 32, "请设置 1 至 32 个仓位区间");
  let end = 0,
    gap = false;
  for (const [i, b] of p.bands.entries()) {
    const label = "第 " + (i + 1) + " 档";
    check(
      Number.isFinite(b.from) && b.from >= 0 && (b.to === null || (Number.isFinite(b.to) && b.to > b.from)),
      label + "上限应大于下限"
    );
    check(b.from >= end, label + "与前一档重叠，请按从小到大排列");
    if (p.metric === "up")
      check(
        Number.isInteger(b.from) && (b.to === null || Number.isInteger(b.to)),
        label + "上涨家数请填整数"
      );
    else
      check(b.from <= 100 && (b.to === null || b.to <= 100), label + "比例边界不能大于 100%，末档可不设上限");
    pct(b.pct, label + "仓位");
    gap ||= b.from > end;
    end = b.to ?? Infinity;
  }
  if (gap || end !== Infinity) one(p.gap, ["skip", "block"], "档位空档的处理方式");
  one(p.review ?? "daily", ["daily", "change"], "复核方式");
  if (p.review === "change") check(typeof p.includeFirst === "boolean", "请指定首次匹配时是否执行");
}
function validateRisk(p) {
  const a = p.action;
  one(
    a,
    [
      "total",
      "single",
      "daily",
      "sector",
      "count",
      "sectorCount",
      "pause",
      "noadd",
      "block",
      "reduce",
      "bands",
    ],
    "限制动作"
  );
  if (["single", "total", "sector", "daily", "reduce"].includes(a)) pct(p.maxPct, "限制比例");
  if (a === "reduce") check(p.maxPct > 0, "主动减仓比例须大于 0%");
  if (["count", "sectorCount"].includes(a)) count(p.maxCount, 0, 10000, "持股名额");
  one(p.trigger, ["always", "metric", "stock"], "触发方式");
  one(p.missing ?? "block", ["block", "skip"], "缺少数据时的处理方式");
  if (a === "bands") {
    check(p.trigger === "metric" && marketMetrics.includes(p.metric), "动态仓位需要市场指标");
    validateBands(p);
  }
  if (["total", "single", "sector", "bands"].includes(a)) {
    one(p.effect ?? "cap", a === "bands" ? ["cap", "trim", "both"] : ["cap", "trim"], "超限处理方式");
    if (p.effect === "both") one(p.buyScope, ["new", "held", "all"], "补仓范围");
    if (["trim", "both"].includes(p.effect))
      one(p.sellOrder ?? "proportional", ["proportional", "weak", "largest"], "减仓顺序");
  }
  if (p.trigger === "stock") {
    one(a, ["single", "pause", "noadd", "block"], "逐股限制范围");
    check(p.conditions?.length, "请至少添加一条个股条件");
    validateGroup(p);
  }
  if (p.trigger === "metric") {
    check(Object.hasOwn(names, p.metric), "请选择判断指标");
    if (marketMetrics.includes(p.metric)) one(p.scope, ["all", "sh", "sz", "gem", "star"], "市场范围");
    if (p.metric === "aboveMA") count(p.maDays, 1, 1000, "均线天数");
    if (a !== "bands") threshold(p, p.value, p.op);
  }
  if (p.trigger !== "always" && a !== "bands") {
    one(p.duration ?? "day", ["day", "days", "until"], "生效期限");
    if (p.duration === "days") count(p.days, 1, 10000, "限制天数");
    if (p.duration === "until") {
      check(p.trigger === "metric", "单独配置恢复条件时请选择统计指标");
      threshold(p, p.releaseValue, p.releaseOp);
      const tests = [
        p.value,
        p.releaseValue,
        (p.value + p.releaseValue) / 2,
        Math.min(p.value, p.releaseValue) - 1,
        Math.max(p.value, p.releaseValue) + 1,
      ];
      check(
        !tests.some((v) => compare[p.op](v, p.value) && compare[p.releaseOp](v, p.releaseValue)),
        "触发与恢复条件不能同时满足"
      );
    }
  }
  return {};
}
function legacy(p) {
  const action = p.action || "total";
  if (!p.conditions?.length) return { ...p, action, trigger: "always" };
  const c = p.conditions[0];
  if (p.conditions.length === 1 && ["rising", "position", "cash"].includes(c.context))
    return { ...p, action, trigger: "metric", scope: "all", metric: c.context, value: c.value, op: c.op };
  return { ...p, action, trigger: "stock", logic: p.logic || "all" };
}
function prepareRisks(items = [], trade, selector) {
  check(Array.isArray(items), "风控规则格式无效");
  const ids = new Set();
  return items.map((item, i) => {
    check(
      item?.kind === "risk" && ["guard", "cap"].includes(item.type) && item.params,
      "请选择有效的风控规则"
    );
    const id = item.id || "draft-" + i,
      name = item.name?.trim() || "未命名风控 " + (i + 1);
    check(!ids.has(id), "重复选择了风控规则「" + name + "」");
    ids.add(id);
    const p = item.type === "guard" ? item.params : legacy(item.params);
    try {
      validateRisk(p);
      const enabled = trade.rules.filter((r) => r.enabled);
      if (["count", "sectorCount"].includes(p.action) && p.maxCount > 0) {
        const ambiguous = enabled.find(
          (r) => ["buy", "adjust"].includes(r.action) && (r.allocation || trade.defaults)?.order === "none"
        );
        check(!ambiguous, "限制名额时，请为交易规则「" + ambiguous?.name + "」指定优先顺序");
      }
      if (p.action === "bands" && p.effect === "both")
        check(
          enabled.some((r) => ["buy", "adjust"].includes(r.action)),
          "双向调仓需要启用建仓或目标调仓规则"
        );
      if (p.trigger === "metric" && ["stops", "filledStops"].includes(p.metric))
        check(
          enabled.some((r) => r.stopLoss),
          "交易策略还没有标记为止损的卖出规则"
        );
      if (p.trigger === "stock") {
        const visit = (cs) =>
          cs.forEach((c) => {
            if (c.conditions) return visit(c.conditions);
            if (c.context === "rank") check(selector.ranking, "该选股策略不提供原始排名");
            if (c.context === "score") check(selector.scoring, "该选股策略不提供评分");
          });
        visit(p.conditions);
      }
    } catch (e) {
      check(false, "风控「" + name + "」" + e.message);
    }
    return { id, name, p, states: new Map() };
  });
}
module.exports = { validateRisk, prepareRisks, names, marketMetrics };
