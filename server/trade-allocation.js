"use strict";

// All input/output monetary values are in yuan. Keep reservations, budgets and
// allocations in integer cents until the plan is complete.
function requireThat(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function cents(value, label) {
  requireThat(Number.isFinite(value) && value >= 0, label + "应为非负数");
  const n = Math.round((value + value * Number.EPSILON) * 100);
  requireThat(Number.isSafeInteger(n), label + "超出可计算范围");
  return n;
}

function count(value, label, minimum = 1) {
  requireThat(Number.isSafeInteger(value) && value >= minimum, label + "应为不小于 " + minimum + " 的整数");
  return value;
}

function percent(value, label) {
  requireThat(Number.isFinite(value) && value > 0 && value <= 100, label + "须大于 0%，不超过 100%");
  return value / 100;
}

function choice(value, options, label) {
  requireThat(options.includes(value), "请选择" + label);
  return value;
}

// Largest remainder apportionment conserves cents. Equal remainders use the
// declared priority, then the security code (never an implicit page order).
function split(total, weights) {
  if (!weights.length) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  requireThat(Number.isFinite(sum) && sum > 0, "目标股票的资金权重合计必须大于零且为有限数值");
  const exact = weights.map((w) => total * (w / sum));
  const parts = exact.map(Math.floor);
  const left = total - parts.reduce((a, b) => a + b, 0);
  requireThat(left >= 0 && left <= weights.length, "金额或权重过大，请调整后重新计算");
  if (left) {
    const indices = exact.map((_, i) => i);
    indices.sort((a, b) => exact[b] - parts[b] - (exact[a] - parts[a]));
    for (let i = 0; i < left; i++) parts[indices[i]]++;
  }
  return parts;
}

const holding = (row) => row.marketValue > 0;
const names = { rank: "原始排名", score: "评分", amount: "成交额" };
const valid = (row, key) =>
  Number.isFinite(row[key]) &&
  (key !== "rank" || (Number.isSafeInteger(row.rank) && row.rank >= 1)) &&
  (key !== "amount" || row.amount >= 0);

function sortCandidates(rows, order) {
  const amount = (row) => (Number.isFinite(row.amount) ? row.amount : -1);
  rows.sort((a, b) => {
    if (names[order]) {
      const diff = Number(valid(b, order)) - Number(valid(a, order));
      if (diff) return diff;
      if (valid(a, order) && a[order] !== b[order])
        return order === "rank" ? a.rank - b.rank : b[order] - a[order];
      if (amount(a) !== amount(b)) return amount(b) - amount(a);
    }
    return a.symbol.localeCompare(b.symbol);
  });
}

// "Top N" and "positions M to N" cap the number selected. A rank threshold
// tests the original rank, so all ties on its boundary can qualify.
function chooseTargets(settings, rows, account) {
  const { range = "all", order = "none", held = "before", refill = false, maxStocks } = settings;
  choice(range, ["all", "top", "slice", "rank", "score"], "目标范围");
  choice(order, ["none", "rank", "amount", "score", "code"], "候选顺序");
  choice(held, ["before", "after", "include"], "已持有股票处理方式");
  const sliced = range === "top" || range === "slice";
  const start = range === "slice" ? count(settings.start, "起始位置") : 1;
  const end = sliced ? count(settings.end, "截止位置", start) : Infinity;
  if (range === "rank") count(settings.end, "排名上限");
  if (range === "score") requireThat(Number.isFinite(settings.minScore), "请填写最低评分");
  if (sliced || refill || settings.shortage === "priority")
    requireThat(order !== "none", "截取目标、递补或优先分配资金时，请先指定候选顺序");

  const needed = [...new Set([range, order].filter((key) => names[key]))];
  for (const key of needed) {
    requireThat(
      !rows.length || rows.some((r) => valid(r, key)),
      "选股结果没有" + names[key] + "，请改用其他筛选或排序方式"
    );
  }
  sortCandidates(rows, order);
  const pool = rows.filter((r) => {
    const missing = needed.find((key) => !valid(r, key));
    if (missing) r.reason = "缺少" + names[missing] + "，无法判断";
    else if (range === "rank" && r.rank > settings.end) r.reason = "原始排名超出指定范围";
    else if (range === "score" && r.score < settings.minScore)
      r.reason = "评分低于 " + settings.minScore + " 分";
    else if (held === "before" && holding(r)) r.reason = "已持有，取目标前排除";
    return !r.reason;
  });

  const occupied = Math.max(rows.filter(holding).length, count(account.occupied ?? 0, "已占用名额", 0));
  let free = maxStocks == null ? Infinity : Math.max(0, count(maxStocks, "最多持股数量") - occupied);
  if (free > 0 && order === "none" && pool.filter((r) => !holding(r)).length > free)
    requireThat(false, "持股名额不足，请先指定候选顺序，不能按列表顺序买入");

  // A blocked target keeps its allocation in cash unless it can be replaced.
  // Refill never overrides a rank threshold, score threshold or account limit.
  const blocked = [];
  let heldSkipped = 0;
  const targets = [];
  for (const [i, r] of pool.entries()) {
    if (i + 1 < start) {
      r.reason = "排在指定范围之前";
      continue;
    }
    if (held === "after" && holding(r)) {
      r.reason = "取目标后发现已持有，跳过";
      if (refill && i < end) heldSkipped++;
      continue;
    }
    const outside = i >= end;
    const noSlot = !holding(r) && free <= 0;
    // Only a candidate actually competing for a slot can consume a sector
    // quota. Evaluate in the allocator's priority order, including refills.
    const competing = (!outside && !noSlot) || blocked.length || (!noSlot && heldSkipped);
    if (competing && refill && !r.blocked && !holding(r) && settings.canRefill)
      r.blocked = settings.canRefill(r.symbol);
    if (outside || noSlot) {
      // Replacing a blocked entry releases its provisional stock slot.
      // Skipping a holding does not. Do not let the latter hide an available
      // replacement when both kinds of vacancy occur in the same batch.
      if (r.blocked || (!blocked.length && (noSlot || !heldSkipped))) {
        r.reason = r.blocked || (outside ? "超出目标数量" : "没有空余持股名额");
        continue;
      }
      const replaced = blocked.shift();
      if (replaced) {
        replaced.chosen = false;
        replaced.reason = replaced.blocked + "，已由 " + r.symbol + " 递补";
        free++;
      } else heldSkipped--;
      r.refilled = true;
    }
    if (!holding(r)) free--;
    r.chosen = true;
    targets.push(r);
    if (refill && r.blocked && !holding(r)) blocked.push(r);
  }
  return targets.filter((r) => r.chosen);
}

function budgets(settings, targets, account, available) {
  const { distribution = "equal", base = "assets", budget = 100 } = settings;
  choice(distribution, ["equal", "fixed", "each", "weighted", "target"], "分配方式");
  choice(base, ["assets", "cash", "initial"], "预算计算基准");
  const basis = distribution === "target" ? "assets" : base;
  const total =
    basis === "cash" ? available : cents(account[basis], basis === "assets" ? "总资产" : "初始本金");
  const pool = Math.round(total * percent(budget, "预算比例"));
  if (distribution === "fixed") {
    const part = Math.floor(pool / count(settings.parts, "固定份数"));
    return targets.map(() => part);
  }
  if (distribution === "each" || distribution === "target") return targets.map(() => pool);
  return split(
    pool,
    targets.map((r) => {
      if (distribution === "equal") return 1;
      requireThat(Number.isFinite(r.weight) && r.weight >= 0, r.symbol + " 缺少有效资金权重，权重须为非负数");
      return r.weight;
    })
  );
}

function allocate(settings, candidates, account) {
  const { shortage = "scale", portion = 100, distribution = "equal" } = settings;
  choice(shortage, ["scale", "priority", "skip"], "资金不足时的处理方式");
  const cash = cents(account.cash, "账户现金");
  const available = Math.max(0, cash - cents(account.reserved ?? 0, "余单占用"));
  const symbols = new Set();
  const rows = candidates.map((r) => {
    requireThat(typeof r.symbol === "string" && r.symbol && !symbols.has(r.symbol), "候选股票代码缺失或重复");
    symbols.add(r.symbol);
    if (r.marketValue != null) cents(r.marketValue, "持仓市值");
    return { ...r, chosen: false, refilled: false, requested: 0, allowed: 0, originalBudget: 0, reason: "" };
  });
  const targets = chooseTargets(settings, rows, account);
  const amounts = budgets(settings, targets, account, available);
  const ratio = distribution === "target" ? 1 : percent(portion, "本次买入占单股预算的比例");
  const buys = [];
  for (const [i, r] of targets.entries()) {
    r.originalBudget = amounts[i] / 100;
    const request =
      distribution === "target"
        ? amounts[i] - cents(r.marketValue ?? 0, "持仓市值")
        : Math.round(amounts[i] * ratio);
    r.requested = request / 100;
    if (r.blocked) r.reason = r.blocked + "，本次不调整";
    else if (request < 0) {
      r.allowed = r.requested;
      r.reason = "减至目标市值，未成交前不增加可用资金";
    } else if (!request) {
      r.reason = distribution === "target" ? "已达到目标市值" : "本次分配金额为零";
    } else buys.push({ row: r, request });
  }
  const need = buys.reduce((sum, b) => sum + b.request, 0);
  requireThat(Number.isSafeInteger(need), "买入总额超出可计算范围");
  const short = need > available;
  const scaled =
    short && shortage === "scale"
      ? split(
          available,
          buys.map((b) => b.request)
        )
      : null;
  let remaining = available;
  for (const [i, { row, request }] of buys.entries()) {
    let allowed = request;
    let reason = distribution === "target" ? "补至目标市值" : "按计划分配";
    if (short && shortage === "skip") {
      allowed = 0;
      reason = "资金不足，整批放弃。需 " + need / 100 + " 元，可用 " + available / 100 + " 元";
    } else if (available === 0) {
      allowed = 0;
      reason = "资金不足，扣除待买占用后可用金额为零";
    } else if (scaled) {
      allowed = scaled[i];
      reason = "资金不足，全部买入计划同比缩减";
    } else if (request > remaining) {
      allowed = remaining;
      reason = remaining ? "资金不足，仅分配按顺序剩余的现金" : "资金不足，前序目标已用完现金";
    }
    row.allowed = allowed / 100;
    row.reason = (row.refilled ? "递补入选，" : "") + reason;
    remaining -= allowed;
  }
  return { rows, available: available / 100, remaining: remaining / 100 };
}

function addBudget(settings, pos) {
  const { capCurrent, capCumulative, maxAdds } = settings;
  const mode = pos.reduced ? settings.mode || "step" : "step";
  choice(mode, ["step", "restore", "buyback", "forbid", "restart"], "减仓后补仓方式");
  if (mode === "forbid") return { requested: 0, allowed: 0, reason: "本轮已减仓，禁止再次买入" };
  const budget =
    mode === "buyback" && !capCurrent && !capCumulative ? 0 : cents(pos.originalBudget, "本轮原始预算");
  const current = mode === "restore" || capCurrent ? cents(pos.marketValue, "当前持仓市值") : 0;
  const reserved = cents(pos.reserved ?? 0, "该股待买占用");
  let request, reason;
  if (mode === "restore") {
    request = Math.max(0, budget - current);
    reason = request ? "恢复到原预算对应的市值" : "已达到目标市值";
  } else if (mode === "buyback") {
    requireThat(Number.isFinite(pos.price) && pos.price > 0, "买回股数需要有效价格");
    requireThat(Number.isFinite(pos.remainingSoldShares) && pos.remainingSoldShares >= 0, "需要尚未买回股数");
    request = cents(pos.remainingSoldShares * pos.price, "买回金额");
    reason = request ? "按实际减仓后尚未买回的股数计算" : "上次减仓股数已全部买回";
  } else {
    request = Math.round(budget * percent(settings.portion, "补仓比例"));
    reason = (mode === "restart" ? "新一批补仓，" : "") + "按原预算的 " + settings.portion + "% 补仓";
  }
  const result = (value, text) => ({ requested: request / 100, allowed: value / 100, reason: text });
  if (maxAdds != null) {
    const adds = mode === "restart" ? pos.batchAdds : pos.addCount;
    if (count(adds, "已成交加仓次数", 0) >= count(maxAdds, "加仓次数上限", 0))
      return result(0, (mode === "restart" ? "本批" : "本轮") + "加仓次数已达上限");
  }
  let room = Infinity;
  const limits = [];
  if (capCurrent) {
    room = budget - current;
    limits.push("当前持仓上限余 " + Math.max(0, room) / 100 + " 元");
  }
  if (capCumulative) {
    const left = budget - cents(pos.cumulative, "本轮累计买入金额");
    room = Math.min(room, left);
    limits.push("累计买入上限余 " + Math.max(0, left) / 100 + " 元");
  }
  if (mode === "restore" || mode === "buyback") room = Math.min(room, request);
  const allowed = Math.min(request, Math.max(0, room - reserved));
  if (allowed < request) {
    if (reserved) limits.push("待买占用 " + reserved / 100 + " 元");
    reason += "。" + limits.join("，") + "，可补 " + allowed / 100 + " 元";
  }
  return result(allowed, reason);
}

module.exports = { allocate, addBudget };
