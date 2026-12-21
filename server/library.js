"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const templates = require("./templates");
const { compileFormula } = require("./formula");
const { validateSelection } = require("./selection-config");
const { readMarket } = require("./quotes");
const { conditionFact, groupResult } = require("./screen");

const builtins = templates
  .filter((t) => t.kind === "select")
  .map((t) => ({ ...t, id: "builtin-" + t.type, builtin: true }));
const filename = () =>
  process.env.QUANTLAB_STRATEGIES_FILE || path.join(__dirname, "..", "local", "strategies.json");

function readLibrary() {
  try {
    const data = JSON.parse(fs.readFileSync(filename(), "utf8"));
    if (
      data.format !== 1 ||
      !Array.isArray(data.items) ||
      !Array.isArray(data.conditions) ||
      !Number.isInteger(data.revision)
    )
      throw Error();
    if (
      data.revision < 0 ||
      data.items.some(
        (i) =>
          !i?.id || !i.params || typeof i.name !== "string" || !["select", "trade", "risk"].includes(i.kind)
      ) ||
      data.conditions.some((c) => !c?.id || typeof c.name !== "string" || typeof c.expr !== "string")
    )
      throw Error();
    return data;
  } catch (e) {
    if (e.code === "ENOENT") return { format: 1, revision: 0, items: [], conditions: [] };
    return {
      format: 1,
      revision: -1,
      items: [],
      conditions: [],
      error: "无法读取本地策略文件，原文件已保留。请检查 local/strategies.json",
    };
  }
}

function persist(library) {
  const file = filename(),
    temp = file + "." + randomUUID() + ".tmp";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify(library, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function requireThat(ok, message, status = 400) {
  if (!ok) throw Object.assign(Error(message), { status });
}
function validate(fn) {
  try {
    return fn();
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }
}
function title(value, max = 40) {
  requireThat(
    typeof value === "string" && value.trim() && value.trim().length <= max,
    "请填写不超过 " + max + " 字的名称"
  );
  return value.trim();
}
function formula(expr, purpose) {
  requireThat(typeof expr === "string" && expr.trim(), "请填写公式");
  const compiled = validate(() => compileFormula(expr));
  if (purpose === "condition")
    requireThat(compiled.kind === "boolean", "条件需返回真假。请添加比较，例如 MA(C,60) < C");
  if (["weight", "score", "ranking", "factor"].includes(purpose))
    requireThat(
      compiled.kind === "number",
      "这个公式只返回是或否，不能作为" +
        { weight: "资金权重", score: "评分", ranking: "排名", factor: "评分因子" }[purpose] +
        "。请改用数值指标。"
    );
  if (purpose === "weight") requireThat(!(compiled.constant <= 0), "固定资金权重须大于零");
  return compiled;
}

function stockSample(symbol, day) {
  const market = readMarket();
  const stock = market.stocks.find((s) => s.market + s.code === symbol);
  requireThat(stock, "请选择本地股票");
  requireThat(market.days.includes(day), "所选日期没有行情");
  const bars = market.bars(stock, day).filter((b) => !b.suspended);
  const last = bars.at(-1);
  requireThat(last?.date === day, "当日停牌或缺少有效行情");
  return { bars, name: last.name || stock.name, code: stock.code };
}

function inspect({ expr, purpose, symbol, day, measures = [] }) {
  const compiled = formula(expr, purpose);
  const { kind, lookback, fullHistory } = compiled;
  const result = { kind, lookback, fullHistory };
  if (!symbol) return result;
  const { bars, name, code } = stockSample(symbol, day);
  const fact = kind === "boolean" ? conditionFact({ formula: compiled }, bars) : null;
  const value = fact ? fact.met : compiled.evaluate(bars);
  requireThat(value != null, "缺少有效行情或无法计算，请检查指标周期和输入值");
  if (purpose === "weight") requireThat(value >= 0, "资金权重不能为负数");
  requireThat(Array.isArray(measures) && measures.length <= 4, "一次最多核对四个指标");
  return {
    ...result,
    day,
    name,
    code,
    value,
    actual: kind === "boolean" ? fact.actual : undefined,
    measures: measures.map((text) => ({ text, value: formula(text).evaluate(bars) })),
  };
}

function inspectRule({ item, symbol, day }) {
  checkItem(item);
  requireThat(["trade", "risk"].includes(item.kind), "选股请使用选股试跑");
  requireThat(item.type !== "rules", "多条交易规则请使用逐日核对");
  requireThat(item.type !== "guard", "请在组合预演中核对风控规则");
  const { bars, name, code } = stockSample(symbol, day);
  const p = item.params;
  const facts = (p.conditions || []).map((c) => {
    if (c.context)
      return {
        label: c.label,
        met: null,
        actual: ["rank", "selected"].includes(c.context)
          ? "需要选股结果"
          : c.context === "rising"
            ? "需要市场统计"
            : "需要账户或持仓数据",
      };
    return conditionFact({ label: c.label, rule: c.expr, formula: formula(c.expr, "condition") }, bars);
  });
  return { name, code, day, facts, met: groupResult(facts, p.logic) };
}

function checkItem(item) {
  requireThat(item && typeof item === "object", "请提供策略定义");
  const { type, kind, params } = item;
  requireThat(params && typeof params === "object" && !Array.isArray(params), "缺少策略参数");
  if (kind === "select") return validate(() => validateSelection(type, params));
  if (kind === "risk" && type === "guard")
    return validate(() => require("./risk-config").validateRisk(params));
  if (kind === "trade" && type === "rules")
    return validate(() => require("./trade-config").validateTrade(params));
  requireThat(["trade", "risk"].includes(kind), "策略类型无效");
  requireThat(
    templates.some((t) => t.kind === kind && t.type === type),
    "策略模板无效"
  );
  const optional = (v) => v == null || v === "";
  for (const key of ["limit", "days"])
    requireThat(
      optional(params[key]) || (Number.isSafeInteger(params[key]) && params[key] >= 1),
      "持股数量和持有天数应为正整数"
    );
  requireThat(
    optional(params.maxPct) || (Number.isFinite(params.maxPct) && params.maxPct >= 0 && params.maxPct <= 100),
    "仓位上限应在 0% 至 100% 之间"
  );
  const conditions = params.conditions || [];
  requireThat(!params.logic || ["all", "any"].includes(params.logic), "请选择有效的条件关系");
  if (kind === "trade") {
    requireThat(
      optional(params.sellPct) ||
        (Number.isFinite(params.sellPct) && params.sellPct > 0 && params.sellPct <= 100),
      "减仓比例应大于 0%，不超过 100%"
    );
    requireThat(!params.time || ["next", "close"].includes(params.time), "请选择成交时间");
    requireThat(
      !params.order || ["all", "rank", "amount"].includes(params.order),
      "请选择有效的股票选择方式"
    );
    requireThat(
      optional(params.budget) ||
        (Number.isFinite(params.budget) && params.budget > 0 && params.budget <= 100),
      "买入预算应大于 0%，不超过 100%"
    );
    requireThat(
      !params.distribution || ["equal", "weighted"].includes(params.distribution),
      "请选择资金分配方式"
    );
    if (params.distribution === "weighted") requireThat(params.weightExpr, "请选择资金权重指标");
    requireThat(!params.action || ["buy", "sell", "add", "reduce"].includes(params.action), "请选择交易动作");
  } else {
    requireThat(
      !params.action || ["total", "single", "pause", "noadd"].includes(params.action),
      "请选择限制动作"
    );
  }
  requireThat(Array.isArray(conditions) && conditions.length <= 16, "每条规则最多使用 16 个条件");
  for (const c of conditions) {
    requireThat(c && typeof c === "object", "条件格式无效");
    title(c.label, 80);
    if (c.context) {
      requireThat(
        ["profit", "days", "selected", "rank", "cash", "position", "rising"].includes(c.context) &&
          ["<", "<=", ">", ">=", "="].includes(c.op) &&
          Number.isFinite(c.value),
        "请核对条件数值"
      );
    } else formula(c.expr, "condition");
  }
  if (params.weightExpr) formula(params.weightExpr, "weight");
  return {};
}

function normalized(item, id) {
  const meta = checkItem(item);
  const { kind, type, params } = item;
  const name = title(item.name);
  const description = String(item.description || "").trim();
  requireThat(description.length <= 300, "备注最多 300 字");
  return { ...meta, kind, id, type, params, name, description, builtin: false };
}

function updateLibrary(action, body) {
  const data = readLibrary();
  requireThat(!data.error, data.error, 409);
  requireThat(data.revision === body.revision, "策略库已更新，请刷新页面后再操作", 409);
  const isCondition = action.endsWith("condition");
  const list = isCondition ? data.conditions : data.items;
  const id = body.id;
  const index = list.findIndex((s) => s.id === id);
  if (id) requireThat(index >= 0, "内置策略不能修改，或该记录已经删除");
  if (action === "delete" || action === "delete-condition") {
    requireThat(index >= 0, "未找到该记录");
    list.splice(index, 1);
  } else if (action === "save" || action === "save-condition") {
    const item = body.item;
    requireThat(item && typeof item === "object", "缺少策略定义");
    const name = title(item.name);
    const conflict = (isCondition ? list : [...builtins, ...list]).some(
      (s) =>
        s.id !== id &&
        (isCondition || s.kind === item.kind) &&
        s.name.trim().toLowerCase() === name.toLowerCase()
    );
    if (id && !isCondition) requireThat(item.kind === list[index].kind, "不能修改策略类别");
    requireThat(!conflict, "名称已存在，请换一个名称");
    const key = id || "custom-" + randomUUID();
    const saved = isCondition
      ? {
          id: key,
          name,
          expr: item.expr,
          unit: String(item.unit || "").slice(0, 12),
          template: item.template,
          ...inspect({ expr: item.expr }),
        }
      : normalized(item, key);
    if (index < 0) list.unshift(saved);
    else list[index] = saved;
  } else if (action === "legacy") {
    requireThat(Array.isArray(body.items), "旧版策略格式无效");
    for (const old of body.items) {
      requireThat(old && typeof old === "object", "旧版策略格式无效");
      if (!/^custom-[a-z0-9-]+$/i.test(old.id) || data.items.some((s) => s.id === old.id)) continue;
      const item = normalized(old, old.id);
      const original = item.name;
      let count = 1;
      while (
        [...builtins, ...data.items].some(
          (s) => s.kind === item.kind && s.name.toLowerCase() === item.name.toLowerCase()
        )
      )
        item.name = original.slice(0, 31) + " · " + ++count;
      data.items.push(item);
    }
  } else requireThat(false, "操作不支持", 404);
  data.revision++;
  persist(data);
  return data;
}

module.exports = { builtins, readLibrary, updateLibrary, checkItem, inspect, inspectRule };
