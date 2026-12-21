"use strict";
const { compileFormula } = require("./formula");
const { checkDip, isDip } = require("./dip-profile");
const check = (ok, msg) => {
  if (!ok) throw Object.assign(Error(msg), { status: 400 });
};
const one = (v, allowed, label) => check(allowed.includes(v), "请选择" + label);
const integer = (v, label, optional = false) => {
  if (optional && v == null) return;
  check(Number.isSafeInteger(v) && v > 0 && v <= 10000, label + "应为 1 至 10000 的整数");
};
const percent = (v, label) =>
  check(Number.isFinite(v) && v > 0 && v <= 100, label + "应大于 0%，不超过 100%");
function validateAllocation(a) {
  check(a && typeof a === "object", "请设置买入范围和预算");
  one(a.range, ["all", "top", "slice", "rank", "score"], "目标范围");
  one(a.order, ["none", "rank", "score", "amount", "code"], "优先顺序");
  one(a.held, ["before", "after", "include"], "处理已有持仓的方式");
  one(a.distribution, ["equal", "fixed", "each", "weighted", "target"], "资金分配方式");
  one(a.base, ["assets", "cash", "initial"], "比例基准");
  one(a.shortage, ["scale", "priority", "skip"], "资金不足时的处理方式");
  if (["slice", "top", "rank"].includes(a.range)) integer(a.end, "截止位置");
  if (a.range === "slice") {
    integer(a.start, "起始位置");
    check(a.end >= a.start, "结束位置不能早于起始位置");
  }
  if (a.range === "score") check(Number.isFinite(a.minScore), "请填写最低评分");
  if (["top", "slice"].includes(a.range) || a.shortage === "priority" || a.refill || a.maxStocks != null)
    check(a.order !== "none", "限制名额、递补或优先买入时，请指定优先顺序");
  if (a.distribution === "fixed") integer(a.parts, "资金份数");
  if (a.distribution === "weighted") {
    check(a.weightExpr, "请选择资金权重指标");
    const f = compileFormula(a.weightExpr);
    check(f.kind === "number" && !(f.constant <= 0), "资金权重需要数值指标，各项非负且合计大于零");
  }
  if (a.distribution === "target")
    check(a.base === "assets" && a.held === "include", "调仓按总资产计算，目标需包含已有持仓");
  integer(a.maxStocks, "最多持有股票数", true);
  percent(a.budget, "预算比例");
  percent(a.portion, "首次买入比例");
}
const contexts = [
  "profit",
  "avgProfit",
  "drawdown",
  "days",
  "selected",
  "rank",
  "score",
  "cash",
  "position",
  "rising",
  "adds",
];
function validateGroup(group, depth = 0) {
  one(group.logic, ["all", "any"], "条件关系");
  check(Array.isArray(group.conditions) && group.conditions.length <= 16, "每组最多 16 项条件");
  for (const c of group.conditions) {
    if (c.conditions) {
      check(!depth && c.conditions.length, "子组至少包含一个条件，暂支持一层子组");
      validateGroup(c, depth + 1);
      continue;
    }
    check(typeof c.label === "string" && c.label.trim() && c.label.length <= 80, "请填写条件名称");
    if (c.context) {
      one(c.context, contexts, "有效的条件");
      one(c.op, [">", "<", ">=", "<=", "="], "条件比较方式");
      check(Number.isFinite(c.value), "请填写条件数值");
    } else check(compileFormula(c.expr).kind === "boolean", "触发条件必须返回是或否");
  }
}
function validateRule(r, defaults) {
  check(typeof r.enabled === "boolean", "请指定规则是否启用");
  check(Array.isArray(r.steps) && r.steps.length > 0 && r.steps.length <= 16, "请设置 1 至 16 个步骤");
  check(typeof r.name === "string" && r.name.trim() && r.name.length <= 60, "请填写规则名称");
  one(r.action, ["buy", "add", "sell", "reduce", "adjust"], "交易动作");
  if (r.stopLoss != null)
    check(
      typeof r.stopLoss === "boolean" &&
        (!r.stopLoss || (["sell", "reduce"].includes(r.action) && r.target === "self")),
      "止损统计只适用于卖出触发股票的减仓或清仓规则"
    );
  one(r.subject, ["candidates", "new", "heldSelected", "dropped", "holdings", "account"], "检查对象");
  one(r.target, ["self", "portfolio", "holdings"], "执行对象");
  check(!(r.subject === "account" && r.target === "self"), "检查账户时需选择操作对象");
  check(
    r.target === "self" || r.target === (["buy", "adjust"].includes(r.action) ? "portfolio" : "holdings"),
    "执行对象与交易动作不匹配"
  );
  if (r.subject === "account") {
    const validateContext = (cs) =>
      cs.forEach((c) =>
        c.conditions
          ? validateContext(c.conditions)
          : check(
              ["cash", "position", "rising"].includes(c.context),
              "账户和市场只支持可用金额、总仓位及上涨占比"
            )
      );
    r.steps.forEach((s) => validateContext(s.conditions));
    validateContext(r.resetConditions || []);
    check(r.frequency !== "held", "账户没有持有天数，请修改检查时间");
  }
  if (r.action === "buy" || r.action === "adjust") {
    if (r.allocation) validateAllocation(r.allocation);
    const alloc = r.allocation || defaults;
    if (r.action === "buy")
      check(alloc.held !== "include" && alloc.distribution !== "target", "首次建仓需排除已有持仓");
    else check(alloc.distribution === "target", "调仓请设置每只股票的目标仓位");
  }
  if (r.action === "add") {
    one(r.add?.mode, ["step", "restore", "buyback", "forbid", "restart"], "减仓后的补仓方式");
    percent(r.add.portion, "每次加仓比例");
    integer(r.add.maxAdds, "最多加仓次数", true);
  }
  if (r.action === "reduce") percent(r.sellPct, "减仓比例");
  one(r.time, ["next", "close", "intraday"], "执行时间");
  one(r.frequency, ["daily", "weekly", "interval", "held"], "检查时间");
  if (["held", "interval"].includes(r.frequency)) integer(r.every, "检查间隔");
  one(r.repeat, ["daily", "edge", "once", "interval"], "重复方式");
  if (r.repeat === "interval") integer(r.interval, "再次触发间隔");
  integer(r.maxTimes, "执行次数上限", true);
  one(r.unfilled, ["drop", "keep"], "未成交处理");
  if (r.unfilled === "keep") integer(r.validDays, "计划有效天数");
  let earliest = r.steps.length;
  r.steps.forEach((s, i) => {
    validateGroup(s);
    check(s.conditions.length || r.steps.length === 1, "顺序判断时每一步都需要条件");
    one(s.mode, ["once", "streak", "window", "events"], "统计方式");
    if (s.mode !== "once") integer(s.days, "判断天数");
    if (["window", "events"].includes(s.mode)) {
      integer(s.hits, "满足次数");
      check(s.days >= s.hits, "满足次数不能超过窗口天数");
    }
    if (s.timeout != null) {
      integer(s.timeout, "有效天数");
      earliest = Math.min(earliest, i + 1);
    }
    if (s.hold) one(s.hold, ["keep", "continuous"], "进度保持方式");
  });
  if (r.timeoutReset != null)
    check(
      Number.isInteger(r.timeoutReset) && r.timeoutReset >= 0 && r.timeoutReset <= earliest,
      "请检查超时后回到的步骤"
    );
  if (r.resetConditions) validateGroup({ logic: "any", conditions: r.resetConditions });
  if (r.time === "intraday") {
    const c = r.steps[0].conditions[0];
    check(
      ["sell", "reduce"].includes(r.action) &&
        r.subject === "holdings" &&
        r.target === "self" &&
        r.steps.length === 1 &&
        r.steps[0].mode === "once" &&
        r.steps[0].conditions.length === 1 &&
        ["profit", "avgProfit", "drawdown"].includes(c.context) &&
        [">=", "<="].includes(c.op) &&
        !r.resetConditions?.length,
      "盘中估算仅支持对单只持仓的首次价、均价涨跌幅或从昨日持仓高点回落的一个不低于或不高于条件"
    );
    check(
      c.context === "drawdown" ? c.value >= 0 && c.value < 100 && c.op === ">=" : c.value > -100,
      "请检查盘中触发幅度。高点回落用不低于 0 至 100% 之间的正幅度"
    );
  }
}
function validateTrade(p) {
  if (p?.profile != null) {
    checkDip(p);
    return {};
  }
  check(p && Array.isArray(p.rules) && p.rules.length, "请至少添加一条交易规则");
  const ids = new Set();
  for (const [i, r] of p.rules.entries()) {
    try {
      check(
        typeof r.id === "string" && /^[a-z0-9-]{1,80}$/i.test(r.id) && !ids.has(r.id),
        "规则编号重复或无效"
      );
      ids.add(r.id);
      validateRule(r, p.defaults);
    } catch (e) {
      check(false, `第 ${i + 1} 条「${r.name || "未命名"}」　${e.message}`);
    }
  }
  validateAllocation(p.defaults);
  if (p.swap != null) {
    const swap = p.swap;
    check(typeof swap.enabled === "boolean", "请指定是否启用满仓换股");
    if (swap.enabled) {
      check(p.defaults.maxStocks != null, "启用满仓换股时，请在默认买入设置中填写最多同时持有几只股票");
      integer(swap.maxPairs, "每天最多换股数");
      check(swap.maxPairs <= p.defaults.maxStocks, "每天最多换股数不能超过持股上限");
      check(Number.isFinite(swap.minGap) && swap.minGap >= 0, "换股分差请填写不小于零的数值");
      one(swap.order, ["score", "amount", "rank"], "优先换入的顺序");
      one(swap.weakest, ["score", "firstProfit", "averageProfit"], "优先换出的顺序");
    }
  }
  return {};
}
function compatible(p, selector) {
  if (isDip(p)) return checkDip(p, selector);
  if (p.swap?.enabled) {
    check(selector.scoring, "满仓换股需要当日评分。请使用带评分的选股策略，或关闭满仓换股");
    if (p.swap.order === "rank")
      check(selector.ranking, "满仓换股需要原始排名。请调整换入顺序或使用带排名的选股策略");
  }
  for (const r of p.rules.filter((r) => r.enabled)) {
    const a = r.allocation || p.defaults;
    const contexts = [];
    const visit = (cs) => cs.forEach((c) => (c.conditions ? visit(c.conditions) : contexts.push(c.context)));
    r.steps.forEach((s) => visit(s.conditions));
    visit(r.resetConditions || []);
    const portfolio = ["buy", "adjust"].includes(r.action) || r.target === "portfolio";
    const sorts = portfolio || (r.action === "add" && a.shortage === "priority");
    if (
      !selector.ranking &&
      (contexts.includes("rank") || (sorts && a.order === "rank") || (portfolio && a.range === "rank"))
    )
      check(false, "「" + r.name + "」需要原始排名。请改用成交额排序，或选择带排名的选股策略");
    if (
      !selector.scoring &&
      (contexts.includes("score") || (sorts && a.order === "score") || (portfolio && a.range === "score"))
    )
      check(false, "「" + r.name + "」需要评分。请修改规则或选择带评分的选股策略");
  }
  check(
    p.rules.some((r) => r.enabled),
    "请先启用至少一条交易规则"
  );
}
module.exports = { validateTrade, compatible, validateGroup };
