"use strict";

const templates = new Map(require("./screens").map((s) => [s.type, s]));
const { compileFormula } = require("./formula");
const boards = ["沪市主板", "深市主板", "创业板", "科创板"];

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function choice(value, allowed, title) {
  check(allowed.includes(value), "请选择有效的" + title);
  return value;
}

function compile(expr, title, kind) {
  check(typeof expr === "string" && expr.trim(), "请填写" + title);
  let formula;
  try {
    formula = compileFormula(expr);
  } catch (e) {
    check(false, title + "，" + e.message);
  }
  check(
    formula.kind === kind,
    title +
      (kind === "boolean" ? "返回了数值，请添加比较条件，使结果为真或假" : "只返回真或假，请使用数值公式")
  );
  return formula;
}

function validateWeights(weights, length) {
  check(Array.isArray(weights) && weights.length === length, "请填写全部评分权重");
  check(
    weights.every((n) => Number.isFinite(n) && n >= 0 && n <= 100),
    "权重应为 0 至 100 之间的数字"
  );
  check(Math.abs(weights.reduce((a, b) => a + b, 0) - 100) < 1e-8, "评分权重合计必须为 100%");
}

function compileItem(item, i, factor) {
  const title = (factor ? "评分项 " : "条件 ") + (i + 1);
  check(item && typeof item === "object" && !Array.isArray(item), title + " 格式无效");
  if (item.context) {
    const reason = ["selected", "rank"].includes(item.context)
      ? "选股时尚未产生本次入选结果或排名"
      : item.context === "rising"
        ? "市场家数需要使用大盘行情"
        : "选股时没有账户与持仓信息";
    check(false, title + "，" + reason + "，请改用个股行情条件");
  }
  const { label, expr } = item;
  check(
    typeof label === "string" && label.trim() && label.length <= 80,
    title + " 的名称应为 1 至 80 个字符"
  );
  const formula = compile(expr, title + "「" + label + "」", factor ? "number" : "boolean");
  // Repeated once per stock in the trial and screen. Keep long source code
  // in the strategy definition, not thousands of copies in the response.
  const rule = expr.length > 200 ? expr.slice(0, 197) + "…" : expr;
  const result = { label: label.trim(), rule, formula };
  if (factor) {
    result.weight = item.weight;
    result.direction = choice(item.direction ?? "desc", ["asc", "desc"], title + " 的优先方向");
  }
  return result;
}

function describe(base, cfg) {
  const { scoring, ranking, direction, ties, weights, factors } = cfg;
  const original = base?.scope ?? "本地沪深股票 · 当日未停牌";
  const restricted = cfg.boards && cfg.boards.length !== boards.length;
  const longest = Math.max(1, ...cfg.formulas.map((f) => f.lookback));
  const scope = [
    original,
    restricted && "限定 " + cfg.boards.join("、"),
    cfg.excludeRisk && base?.type !== "bottom" && "排除风险股",
    longest > 1 && "完整计算公式至少需 " + longest + " 根有效日线",
  ]
    .filter(Boolean)
    .join(" · ");
  let score = null;
  if (scoring === "template") score = base.scoreDescription?.(weights) ?? base.scoring;
  if (scoring === "weighted")
    score =
      "按入选池分位加权，" +
      factors
        .map(
          (f) =>
            f.label + " " + f.weight + "%" + (f.direction === "asc" ? "（越小得分越高）" : "（越大得分越高）")
        )
        .join("、");
  if (scoring === "formula") score = "按公式直接计分，保留原始量程";
  const field = { score: "得分", amount: "当日成交额", change: "当日涨跌幅", formula: "公式值" }[ranking];
  const sort =
    field &&
    "按" +
      field +
      (direction === "asc" ? "从低到高" : "从高到低") +
      (ties === "code" ? "，同值按代码升序" : "，同值并列");
  return {
    scope,
    scoring: score,
    scoreMax: scoring === "none" || scoring === "formula" ? null : 100,
    ranking: sort || null,
    indicator: base?.indicator ?? "VOL",
    pricing: base?.pricing
      ? base.pricing + (cfg.formulas.length ? " · 自定义公式不复权" : "")
      : base?.indicator === "MACD"
        ? "日线 · 不复权 · 12 / 26 / 9"
        : "日线 · 不复权",
  };
}

// The save endpoint and the worker validate the very same configuration. The
// compiled expressions are local to a run and are never sent over the wire.
function compileSelection(type, params = {}) {
  const base = templates.get(type);
  check(base || type === "formula", "未找到对应的选股规则");
  check(params && typeof params === "object" && !Array.isArray(params), "选股参数格式无效");
  if (params.boards !== undefined) {
    check(
      Array.isArray(params.boards) &&
        params.boards.length &&
        params.boards.every((b) => boards.includes(b)) &&
        new Set(params.boards).size === params.boards.length,
      "请选择有效的股票范围，至少保留一个板块"
    );
    if (type === "bottom")
      check(
        params.boards.some((b) => b !== "科创板"),
        "放量探底仅支持沪深主板及创业板"
      );
  }
  check(params.excludeRisk === undefined || typeof params.excludeRisk === "boolean", "请确认风险股过滤选项");
  const logic = choice(params.logic ?? "all", ["all", "any"], "条件关系");
  const items = params.conditions === undefined ? [] : params.conditions;
  check(Array.isArray(items) && items.length <= 16, "入选条件最多 16 条");
  check(base || items.length, "请至少添加一条入选条件");
  const conditions = items.map((item, i) => compileItem(item, i, false));
  const scoring = choice(
    params.scoring ?? (base?.scoring ? "template" : "none"),
    ["template", "formula", "weighted", "none"],
    "评分方式"
  );
  const ranking = choice(
    params.ranking ?? (type === "liquid" ? "amount" : base?.ranking ? "score" : "none"),
    ["score", "amount", "change", "formula", "none"],
    "排名方式"
  );
  const direction = choice(params.direction ?? "desc", ["asc", "desc"], "排名方向");
  const ties = choice(params.ties ?? (base?.breakTies ? "code" : "share"), ["share", "code"], "同值处理方式");
  check(scoring !== "template" || base?.scoring, "当前模板没有评分，请选择其他评分方式");
  check(ranking !== "score" || scoring !== "none", "按得分排名前需要启用评分");
  const min = params.minScore ?? null;
  if (scoring === "none") check(min == null || min === 0, "未启用评分，不能设置最低得分");
  else if (scoring === "formula") check(min == null || Number.isFinite(min), "最低得分应为有效数字");
  else
    check(
      min == null || (Number.isFinite(min) && min >= 0 && min <= 100),
      "最低得分应为 0 至 100 之间的数字"
    );

  const cfg = {
    type,
    base,
    boards: params.boards,
    excludeRisk: params.excludeRisk,
    logic,
    conditions,
    scoring,
    ranking,
    direction,
    ties,
    minScore: scoring === "formula" || min > 0 ? min : null,
    factors: [],
    formulas: conditions.map((c) => c.formula),
  };
  if (scoring === "weighted") {
    check(
      Array.isArray(params.factors) && params.factors.length > 0 && params.factors.length <= 10,
      "请添加 1 至 10 项评分指标"
    );
    cfg.factors = params.factors.map((item, i) => compileItem(item, i, true));
    validateWeights(
      cfg.factors.map((f) => f.weight),
      cfg.factors.length
    );
    cfg.factors = cfg.factors.filter((f) => f.weight > 0);
    cfg.formulas.push(...cfg.factors.map((f) => f.formula));
  } else if (scoring === "template" && type === "bottom" && params.weights !== undefined) {
    validateWeights(params.weights, 4);
    cfg.weights = params.weights;
  } else if (scoring === "formula") {
    cfg.scoreFormula = compile(params.scoreExpr, "评分公式", "number");
    cfg.formulas.push(cfg.scoreFormula);
  }
  if (ranking === "formula") {
    cfg.rankFormula = compile(params.rankExpr, "排名公式", "number");
    cfg.formulas.push(cfg.rankFormula);
  }
  cfg.window = cfg.formulas.some((f) => f.fullHistory)
    ? Infinity
    : Math.max(2, ...cfg.formulas.map((f) => f.lookback));
  return cfg;
}

function validateSelection(type, params) {
  const cfg = compileSelection(type, params);
  return describe(cfg.base, cfg);
}

module.exports = { compileSelection, validateSelection };
