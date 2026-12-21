"use strict";

const { compileSelection } = require("./selection-config");
const scorePercentiles = require("./screens/percentiles");

function quote(stock, bars, pick) {
  const { date, open, high, low, close, volume, amount, turn, sector } = bars.at(-1);
  const prior = bars.at(-2)?.close;
  const prevClose = Number.isFinite(prior) && prior > 0 ? prior : null;
  return {
    market: stock.market,
    code: stock.code,
    name: stock.name,
    board: stock.board,
    sector: sector ?? stock.sector,
    bar: {
      date,
      open,
      high,
      low,
      close,
      prevClose,
      volume,
      amount,
      pct: prevClose == null ? null : ((close - prevClose) / prevClose) * 100,
      turn: turn ?? null,
    },
    ...pick,
  };
}

function orderRows(rows, cfg) {
  const byCode = (a, b) => a.code.localeCompare(b.code);
  const bySecurity = (a, b) => a.market.localeCompare(b.market) || byCode(a, b);
  if (cfg.ranking === "none") return rows.sort(bySecurity);
  const key = {
    score: (r) => r.score,
    amount: (r) => r.bar.amount,
    change: (r) => r.bar.pct,
    formula: (r) => r.rankValue,
  }[cfg.ranking];
  const sign = cfg.direction === "asc" ? 1 : -1;
  const fallback = cfg.ties === "code" ? byCode : bySecurity;
  rows.sort((a, b) => {
    const av = key(a),
      bv = key(b);
    if (av == null || bv == null) return Number(av == null) - Number(bv == null) || fallback(a, b);
    return sign * (av - bv) || fallback(a, b);
  });
  for (const [i, row] of rows.entries()) {
    const v = key(row);
    const tied = cfg.ties === "share" && i > 0 && key(rows[i - 1]) === v;
    row.rank = v == null ? null : tied ? rows[i - 1].rank : i + 1;
  }
}

// Formula inputs are unadjusted, non-suspended daily bars, cut off on the
// selected date. Retrieve longer histories only for a rule that needs them.
function history(market, stock, day, bars, size) {
  if (size === Infinity || bars.length < size) bars = market.bars(stock, day, size);
  if (bars.some((b) => b.suspended)) {
    if (size !== Infinity) bars = market.bars(stock, day);
    bars = bars.filter((b) => !b.suspended);
  }
  return bars.length > size ? bars.slice(-size) : bars;
}

function evaluate(formula, bars, detail) {
  if (bars.length < formula.lookback) return null;
  const value = formula.evaluate(bars, detail);
  return typeof value === "boolean" || Number.isFinite(value) ? value : null;
}

function compareValues(a, b) {
  const equal = Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
  if (equal) {
    const value = Number(a.toPrecision(8));
    return value + " = " + value;
  }
  let precision = 8;
  while (precision < 14 && a.toPrecision(precision) === b.toPrecision(precision)) precision++;
  const x = Number(a.toPrecision(precision)),
    y = Number(b.toPrecision(precision));
  return x + (a > b ? " > " : " < ") + y;
}

function conditionFact({ label, rule, formula }, bars) {
  const detail = {};
  const met = evaluate(formula, bars, detail);
  let actual;
  if (met == null)
    actual =
      bars.length < formula.lookback ? "不足 " + formula.lookback + " 根日线" : "缺少有效输入或计算异常";
  else if (detail.operator === "CROSS")
    actual =
      "前一交易日 " +
      compareValues(detail.priorLeft, detail.priorRight) +
      "，当日 " +
      compareValues(detail.left, detail.right);
  else if (detail.operator) actual = compareValues(detail.left, detail.right);
  else actual = met ? "条件成立" : "条件不成立";
  return { label, rule, met, actual };
}

// A false condition settles an all-group, a true one settles an any-group.
// Unknown is never implicitly treated as false.
function groupResult(facts, logic) {
  if (!facts.length) return true;
  const any = logic === "any";
  if (facts.some((f) => f.met === any)) return any;
  return facts.some((f) => f.met == null) ? null : !any;
}

function applyConditions(pick, cfg, bars, missing) {
  if (!cfg.conditions.length) return true;
  const facts = cfg.conditions.map((condition) => conditionFact(condition, bars));
  const any = cfg.logic === "any";
  const pass = groupResult(facts, cfg.logic);
  if (!pass) {
    if (pass === false) return false;
    const i = facts.findIndex((f) => f.met == null);
    missing("条件公式 " + (i + 1) + "「" + facts[i].label + "」" + facts[i].actual);
    return null;
  }
  pick.conditions.push(...facts);
  const prefix = cfg.base ? "附加条件" : "入选条件";
  const message = any ? "满足任意一项" : "全部满足";
  pick.summary += prefix + message + "。";
  return true;
}

function applyOutputs(result, cfg, bars) {
  const { pick } = result;
  if (cfg.scoring !== "template") {
    delete pick.score;
    delete pick.factors;
  }
  if (cfg.scoreFormula) {
    const value = evaluate(cfg.scoreFormula, bars);
    pick.score = value;
    if (value != null)
      pick.factors = [{ label: "公式得分", value: String(value), weight: 100, points: value }];
  } else if (cfg.scoring === "weighted") {
    result.metrics = cfg.factors.map((f) => evaluate(f.formula, bars));
  }
  if (cfg.rankFormula) pick.rankValue = evaluate(cfg.rankFormula, bars);
}

function scorePool(pool, cfg) {
  if (cfg.scoring === "template") cfg.base.score?.(pool, cfg.weights);
  if (cfg.scoring !== "weighted") return;
  // Custom percentiles use only admitted rows, before the score threshold.
  // Never let missing or disabled factors dilute the active weights.
  const factors = cfg.factors.map((f) => ({ ...f, sign: f.direction === "asc" ? -1 : 1 }));
  const complete = [];
  for (const { pick, metrics } of pool) {
    if (!pick) continue;
    if (metrics.every(Number.isFinite)) complete.push({ pick, metrics });
    else pick.score = null;
  }
  scorePercentiles(complete, factors, (v) => String(Number(v.toPrecision(9))));
}

// One shared pass serves both the strategy editor trial and the home page.
// Only admitted quotes and metrics needed for cross-stock scores survive it.
function screen(market, { type, minScore, params, trackUnknown = false }, day = market.days.at(-1)) {
  const cfg = compileSelection(type, params === undefined ? { minScore } : params);
  const base = cfg.base;
  const { days, stocks } = market;
  const index = days.indexOf(day);
  if (index < 0 || !stocks.length) throw new Error("没有该交易日的可用行情");
  const useCloses = base?.needsCloses && typeof market.closes === "function";
  const strategy = base && { ...base, requireAmount: type === "liquid" && cfg.ranking === "amount" };
  const pool = [];
  const coverage = { total: 0, evaluated: 0, missing: 0, excluded: 0 };
  const unavailable = new Set(cfg.boards);
  const reasons = new Map();
  const unknown = new Set();
  let symbol;
  function missing(reason, key = symbol) {
    if (trackUnknown) unknown.add(key);
    coverage.missing++;
    reasons.set(reason, (reasons.get(reason) || 0) + 1);
  }

  for (const source of stocks) {
    if (trackUnknown) symbol = source.market + source.code;
    if (source.firstDay > day || (cfg.boards && !cfg.boards.includes(source.board))) continue;
    coverage.total++;
    unavailable.delete(source.board);
    let bars = market.bars(source, day, base ? (useCloses ? 2 : base.limit) : cfg.window);
    const today = bars.at(-1);
    if (!today || today.date !== day) {
      missing("当日无日线");
      continue;
    }
    const stock = Object.hasOwn(today, "name") ? { ...source, name: today.name } : source;
    if (
      today.suspended ||
      (cfg.excludeRisk &&
        (today.risk || /ST|退/.test(stock.name?.normalize("NFKC").replace(/\s/g, "").toUpperCase())))
    ) {
      if (trackUnknown && today.suspended) unknown.add(symbol);
      coverage.excluded++;
      continue;
    }
    if (!base && !(Number.isFinite(today.close) && today.close > 0)) {
      missing("收盘价异常");
      continue;
    }

    let result;
    if (base) {
      if (base.skipSuspended) bars = history(market, stock, day, bars, base.limit);
      const macd = useCloses && base.indicator === "MACD" ? market.macd?.(source, index, today) : null;
      const closes = useCloses && !macd ? market.closes(source, day) : null;
      result = base.inspect({ bars, stock, index, days, strategy, closes, macd });
    } else {
      result = { pick: { summary: "", conditions: [] } };
    }
    if (result?.missing) {
      missing(result.missing);
      continue;
    }
    if (result?.excluded) {
      coverage.excluded++;
      continue;
    }
    if (result?.pick) {
      if (cfg.formulas.length) {
        if (base || (cfg.window !== Infinity && bars.some((b) => b.suspended)))
          bars = history(market, stock, day, bars, cfg.window);
        else if (cfg.window === Infinity) bars = bars.filter((b) => !b.suspended);
        const pass = applyConditions(result.pick, cfg, bars, missing);
        if (!pass) {
          if (pass === false) coverage.evaluated++;
          // Keep the original bottom template denominator even if additional
          // conditions exclude some of the pattern matches.
          if (base?.score && cfg.scoring === "template") pool.push({ metrics: result.metrics });
          continue;
        }
      }
      result.pick = quote(stock, bars, result.pick);
      applyOutputs(result, cfg, bars);
    }
    coverage.evaluated++;
    if (result?.pick || (result && base?.score && cfg.scoring === "template")) pool.push(result);
  }

  scorePool(pool, cfg);
  const rows = [];
  for (const { pick } of pool) {
    if (!pick) continue;
    if (cfg.minScore != null) {
      if (pick.score == null) {
        coverage.evaluated--;
        missing("缺少用于最低得分判断的评分", pick.market + pick.code);
        continue;
      }
      if (pick.score < cfg.minScore) continue;
      pick.conditions.push({
        label: "评分门槛",
        rule: "最低 " + cfg.minScore + " 分",
        actual: pick.score.toFixed(2) + " 分",
      });
    }
    rows.push(pick);
  }
  const notes = Array.from(reasons, ([reason, count]) => reason + " " + count + " 只");
  if (unavailable.size) notes.push("当日行情未覆盖" + [...unavailable].join("、"));
  if (!coverage.evaluated) {
    // A gap in the selection pool must not stop unrelated holding rules or
    // turn a missing list into an instruction to sell the entire portfolio.
    if (trackUnknown)
      return {
        rows: [],
        coverage,
        unknown: [...unknown],
        incomplete: true,
        warning: ["当日选股结果无法确认", ...notes].join("，"),
      };
    if (notes.length) throw new Error("无法完成选股，" + notes.join("，"));
    throw new Error("没有股票符合基础范围，请检查当日行情或股票范围");
  }
  orderRows(rows, cfg);
  for (const [field, title] of [
    ["score", "评分"],
    ["rank", "排名"],
  ]) {
    if ((field === "score" ? cfg.scoring : cfg.ranking) === "none") continue;
    const n = rows.filter((r) => r[field] == null).length;
    if (n) notes.push((n === rows.length ? "全部" : n + " 只") + "入选股票缺少" + title + "，请检查输入数据");
  }
  if (day !== days.at(-1)) notes.push("历史名称及风险状态可能不完整");
  return {
    rows,
    coverage,
    ...(trackUnknown ? { unknown: [...unknown] } : {}),
    ...(notes.length ? { warning: notes.join("，") } : {}),
  };
}

module.exports = { screen, conditionFact, groupResult };
