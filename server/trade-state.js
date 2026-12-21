"use strict";
const { quoteFill } = require("./trade-fees");

// One snapshot belongs to a single account, rule, symbol and position cycle.
// The caller supplies closing observations in trading-day order. No global state,
// wall-clock time or market lookups are involved, so snapshots can be serialized.
function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}
function positiveInt(n, name) {
  check(Number.isSafeInteger(n) && n > 0 && n <= 10000, name + "应为 1 至 10000 的整数");
  return n;
}
function signal(previous, current) {
  if (current === false || previous === true) return false;
  if (current === true && previous === false) return true;
  return null;
}

function collect(step, prev, value, prior) {
  const mode = step.mode ?? "once";
  if (mode === "once") return { met: value };
  const n = positiveInt(step.days, "判断天数");
  if (mode === "streak") {
    const count = value === true ? Math.min(n, (prev?.count ?? 0) + 1) : 0;
    return { met: value == null ? null : count === n, count, progress: `连续满足 ${count} / ${n} 天` };
  }
  check(mode === "window" || mode === "events", "未知的条件统计方式");
  const hits = positiveInt(step.hits, "窗口内所需次数");
  check(hits <= n, "所需次数不能超过窗口天数");
  const samples = [...(prev?.samples ?? []), mode === "events" ? signal(prior, value) : value].slice(-n);
  const count = samples.filter((v) => v === true).length;
  const unknown = samples.filter((v) => v == null).length;
  return {
    met: count >= hits ? true : count + unknown < hits ? false : null,
    samples,
    count,
    progress: `近 ${n} 天${mode === "events" ? "新出现" : "满足"} ${count} / ${hits} 次`,
  };
}

// Prior raw observations may warm up a first rolling step. They cannot advance
// a sequence before the account's start date or manufacture a past order.
function initialState(steps, tick) {
  const state = {
    nextStep: 1,
    track: [],
    triggers: 0,
    lastTrigger: null,
    values: [],
    met: null,
    entered: null,
  };
  if (tick.history?.length) {
    const first = steps[0];
    for (const values of tick.history.slice(-(first.days ?? 1) - 1)) {
      const sample = collect(first, state.track[0], values[0] ?? null, state.values[0]);
      state.track[0] = sample;
      state.values = values;
      if (steps.length === 1) state.met = sample.met;
    }
  } else if (tick.previousValues) {
    state.values = tick.previousValues;
    if (steps.length === 1 && (!steps[0].mode || steps[0].mode === "once")) {
      state.met = tick.previousValues[0] ?? null;
    }
  }
  return state;
}

function repeatBlock(state, rule, tick) {
  const { repeat = "daily", interval, maxTimes } = rule;
  const count = tick.filledCount ?? state.triggers;
  if (tick.pending) return "上一笔计划仍有余单，暂不重复下单";
  if (maxTimes != null && count >= positiveInt(maxTimes, "最多次数")) return "已达本轮次数上限";
  if (repeat === "once" && count > 0) return "本轮持仓已执行过一次";
  if (repeat === "edge" && state.met !== false)
    return state.met == null ? "前一次状态未知，无法确认是新信号" : "条件持续满足，等待重新出现";
  if (repeat === "interval" && state.lastTrigger != null) {
    const wait = positiveInt(interval, "间隔天数") - (tick.index - state.lastTrigger);
    if (wait > 0) return `距下次可执行还需 ${wait} 个交易日`;
  }
  check(["daily", "once", "edge", "interval"].includes(repeat), "未知的重复执行方式");
  return "";
}

function observe(previous, rule, tick) {
  const steps = rule.steps;
  check(Array.isArray(steps) && steps.length, "请至少设置一个条件步骤");
  check(Number.isSafeInteger(tick.index), "缺少有效的交易日序号");
  if (previous && tick.index <= previous.index) {
    return {
      state: previous,
      replay: true,
      trigger: false,
      met: previous.met,
      step: previous.step,
      stepMet: previous.stepMet,
      nextStep: previous.nextStep,
      reason: "这一天已处理，保留原进度",
    };
  }
  const values = steps.map((_, i) => tick.values?.[i] ?? null);
  check(
    values.every((v) => v === null || typeof v === "boolean"),
    "条件判断应为满足、未满足或未知"
  );
  const prior = previous ?? initialState(steps, tick);
  const state = { ...prior, track: prior.track.slice(), index: tick.index, values };
  let i = state.nextStep - 1;
  check(i < steps.length, "条件步骤已改变，请重新开始");
  function result(met, stepMet, trigger, reason) {
    const step = Math.max(1, i + 1);
    Object.assign(state, { met, stepMet, step });
    return { state, met, priorMet: prior.met, stepMet, step, nextStep: state.nextStep, trigger, reason };
  }
  if (tick.reset) {
    i = 0;
    Object.assign(state, { nextStep: 1, track: [], entered: null });
    return result(null, null, false, "已重置至第 1 步，保留本轮执行次数");
  }
  if (i < 0) return result(false, null, false, "已超时，结束等待");

  let prefix = "";
  const gap = previous ? tick.index - previous.index - 1 : 0;
  if (gap > 0) {
    // A caller may skip unavailable dates. Missing observations cannot stand
    // for an uninterrupted streak, a fresh edge or sustained prior conditions.
    const broken = steps.findIndex((step, j) => j < i && step.hold === "continuous");
    if (broken >= 0) {
      i = broken;
      state.nextStep = i + 1;
      state.track.length = i + 1;
      state.entered = null;
    }
    const step = steps[i];
    if (step.mode === "window" || step.mode === "events") {
      const n = positiveInt(step.days, "窗口天数");
      const missing = Array(Math.min(n, gap)).fill(null);
      state.track[i] = { samples: [...(state.track[i]?.samples || []), ...missing].slice(-n) };
    } else state.track.length = i;
    state.met = null;
    prefix = "中间缺少交易日记录，";
  }
  const sample = (j) => collect(steps[j], state.track[j], values[j], gap ? null : prior.values[j]);
  for (let j = 0; j < i; j++) {
    if (steps[j].hold !== "continuous") continue;
    const value = (state.track[j] = sample(j));
    if (value.met === true) continue;
    i = j;
    state.track.length = i + 1;
    state.nextStep = i + 1;
    state.entered = null;
    return result(
      value.met,
      value.met,
      false,
      `第 ${i + 1} 步${value.met === null ? "缺少数据" : "不再满足"}，清除后续进度`
    );
  }
  // entered is the first eligible trading day, including day N in the deadline.
  if (
    state.entered != null &&
    steps[i].timeout != null &&
    tick.index - state.entered >= positiveInt(steps[i].timeout, "有效天数")
  ) {
    const target = rule.timeoutReset ?? 1;
    check(Number.isInteger(target) && target >= 0 && target <= i + 1, "超时后不能跳过未完成的步骤");
    state.nextStep = target;
    state.entered = target > 1 ? tick.index : null;
    if (!target) return result(false, null, false, `第 ${i + 1} 步已超时，结束等待`);
    prefix += `第 ${i + 1} 步超时，回到第 ${target} 步。`;
    i = target - 1;
    state.track.length = i;
  }
  const observation = (state.track[i] = sample(i));
  const { met, progress } = observation;
  const status = `${prefix}第 ${i + 1} 步${progress ? " · " + progress : ""}`;
  if (met !== true) {
    return result(
      met,
      met,
      false,
      status + (met === null ? "，数据不足，无法判断" : progress ? "" : "未满足")
    );
  }
  // Off-schedule observations can warm a rolling window but cannot advance
  // a sequence or create a new order.
  if (tick.scheduled === false) return result(i + 1 === steps.length, true, false, "未到检查时间");
  if (i + 1 < steps.length) {
    state.nextStep = i + 2;
    state.entered = tick.index + 1;
    return result(false, true, false, status + `已完成，等待第 ${i + 2} 步`);
  }
  state.entered = null;
  const blocked = repeatBlock(state, rule, tick);
  const matched = progress ? status : status + "满足";
  if (blocked) return result(true, true, false, matched + "，" + blocked);
  state.lastTrigger = tick.index;
  state.triggers++;
  return result(true, true, true, matched + "，生成计划");
}

// Per-symbol ledger. Cash includes outstanding reservations and changes only
// on fills. Buy order balances are in yuan. Sell order balances are in shares.
// Order IDs and fill IDs are durable replay keys, never generated here.
function rounded(n, scale) {
  check(Number.isFinite(n) && n >= 0, "金额、价格和股数应为非负数");
  return Number(n.toFixed(scale));
}
function money(n) {
  check(Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER / 100, "金额超出可计范围");
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
const qty = (n) => rounded(n, 10);
function revalue(s) {
  const pending = Object.values(s.orders).filter((o) => o.remaining > 0);
  s.reserved = money(pending.reduce((n, o) => n + (o.buy ? o.remaining : 0), 0));
  s.reservedShares = qty(pending.reduce((n, o) => n + (o.buy ? 0 : o.remaining), 0));
  s.available = money(s.cash - s.reserved);
  s.availableShares = qty(s.shares - s.reservedShares);
  s.marketValue = money(s.price * s.shares);
  return s;
}
function openLedger(event) {
  const shares = qty(event.shares ?? 0),
    price = qty(event.price ?? event.averagePrice ?? 1);
  const averagePrice = shares ? qty(event.averagePrice ?? price) : 0;
  const firstPrice = shares ? qty(event.firstPrice ?? averagePrice) : 0;
  const remainingSoldShares = qty(event.remainingSoldShares ?? 0);
  const addCount = event.addCount ?? 0,
    batchAdds = event.batchAdds ?? addCount;
  check(
    [addCount, batchAdds].every((n) => Number.isSafeInteger(n) && n >= 0),
    "加仓次数应为非负整数"
  );
  return revalue({
    cash: money(event.cash ?? 0),
    shares,
    price,
    averagePrice,
    cost: money(shares * averagePrice),
    firstPrice,
    firstIndex: event.firstIndex ?? null,
    highestPrice: shares ? qty(event.highestPrice ?? Math.max(price, firstPrice)) : 0,
    cumulative: money(event.cumulative ?? shares * averagePrice),
    originalBudget: money(event.originalBudget ?? 0),
    cycle: shares ? 1 : 0,
    addCount,
    batchAdds,
    batchIndex: 0,
    remainingSoldShares,
    reduced: event.reduced ?? remainingSoldShares > 0,
    orders: {},
  });
}
function release(order, status) {
  const round = order.buy ? money : qty;
  return { ...order, status, released: round(order.released + order.remaining), remaining: 0 };
}

function placeOrder(s, event, id) {
  const { action, expires = null } = event;
  const buy = ["buy", "add"].includes(action);
  check(buy || action === "reduce" || action === "sell", "未知的交易动作");
  const size = buy ? money(event.amount) : qty(event.shares ?? s.availableShares);
  check(size > 0, buy ? "买入计划金额应大于零" : "卖出计划股数应大于零");
  check(expires === null || Number.isSafeInteger(expires), "有效期应为交易日序号");
  if (buy) {
    check(!s.reservedShares, "已有待卖计划，暂不反向买入");
    check(size <= s.available, "可用资金不足，已扣除未成交计划的预留");
  } else {
    check(size <= s.availableShares, "计划卖出超过可卖数量");
    for (const pending of Object.values(s.orders)) {
      if (pending.buy && pending.remaining > 0) s.orders[pending.id] = release(pending, "cancelled");
    }
  }
  const originalBudget = money(event.originalBudget ?? (s.originalBudget || size));
  s.orders[id] = {
    id,
    action,
    buy,
    size,
    originalBudget,
    expires,
    restart: !!event.restart,
    filled: 0,
    remaining: size,
    released: 0,
    status: "pending",
    fillIds: [],
  };
}

function applyBuy(s, o, amount, shares, price, index) {
  if (!s.shares) {
    s.cycle++;
    s.firstPrice = price;
    s.firstIndex = index ?? null;
    s.originalBudget = o.originalBudget;
  }
  if (!o.filled) {
    o.opening = !s.shares && o.action === "buy";
    if (!o.opening) {
      s.addCount++;
      s.batchAdds++;
    }
  }
  s.averagePrice = qty((s.shares * s.averagePrice + amount) / (s.shares + shares));
  s.cost = money(s.cost + amount);
  s.cash = money(s.cash - amount);
  s.cumulative = money(s.cumulative + amount);
  s.shares = qty(s.shares + shares);
  s.remainingSoldShares = qty(Math.max(0, s.remainingSoldShares - shares));
}
function applySell(s, o, amount, shares) {
  // Carry cost in cents, separately from the ex-right reference price used
  // by signals. The last sale closes any rounding remainder in this cycle.
  const cost = Math.round(s.cost * 100);
  s.cost = shares === s.shares ? 0 : (cost - Math.round((cost * shares) / s.shares)) / 100;
  s.shares = qty(s.shares - shares);
  s.cash = money(s.cash + amount);
  if (!s.shares) {
    Object.assign(s, {
      firstIndex: null,
      firstPrice: 0,
      highestPrice: 0,
      averagePrice: 0,
      originalBudget: 0,
      cumulative: 0,
      addCount: 0,
      batchAdds: 0,
      batchIndex: 0,
      remainingSoldShares: 0,
      reduced: false,
    });
    return;
  }
  if (!o.filled) {
    s.remainingSoldShares = 0;
    if (o.restart) {
      s.batchAdds = 0;
      s.batchIndex++;
    }
  }
  s.reduced = true;
  s.remainingSoldShares = qty(s.remainingSoldShares + shares);
}
function applyFill(s, order, event) {
  const { fillId, index } = event;
  check(fillId != null && String(fillId).length, "请指定分笔成交编号");
  if (order.fillIds.includes(String(fillId))) return;
  check(order.remaining > 0, "计划已完成或撤销");
  if (order.expires != null && index > order.expires) {
    s.orders[order.id] = release(order, "expired");
    return;
  }
  const price = qty(event.price ?? s.price);
  check(price > 0, "成交价应大于零");
  const gross = money(event.gross ?? event.amount ?? event.shares * price);
  const shares = qty(event.shares ?? gross / price);
  check(gross > 0 && shares > 0, "成交金额和股数必须大于零");
  check(money(shares * price) === gross, "成交金额与股数、价格不一致");
  const { amount, commission } = quoteFill(event.fees, order, index, gross);
  if (!order.buy) check(amount >= -s.available, "卖出所得和可用现金不足以支付佣金");
  const size = order.buy ? amount : shares;
  check(size <= order.remaining, "成交超过计划的未成交部分");
  const o = (s.orders[order.id] = { ...order, fillIds: [...order.fillIds, String(fillId)] });
  if (commission) o.commission = commission;
  if (o.buy) applyBuy(s, o, amount, shares, price, index);
  else applySell(s, o, amount, shares);
  s.price = price;
  if (s.shares) s.highestPrice = Math.max(s.highestPrice, price);
  const round = o.buy ? money : qty;
  o.filled = round(o.filled + size);
  // A tighter cap may already have released part of the order. A fill
  // consumes only its live balance, never reinstating that released part.
  o.remaining = round(o.remaining - size);
  o.status = o.remaining ? "partial" : "filled";
}

// init -> plan -> fill(s) / cancel / expire. A terminal plan remains in
// orders so that re-reading a historical event can never reserve cash again.
function settle(previous, event) {
  check(event && typeof event.type === "string", "缺少交易事件");
  if (event.type === "init") return previous ?? openLedger(event);
  check(previous?.orders, "请先初始化账户状态");
  const s = { ...previous, orders: { ...previous.orders } };
  if (event.type === "mark") {
    s.price = qty(event.price);
    if (s.shares) s.highestPrice = Math.max(s.highestPrice, s.price, qty(event.high ?? s.price));
  } else if (event.type === "expire") {
    check(Number.isSafeInteger(event.index), "请选择检查过期的交易日");
    for (const order of Object.values(s.orders)) {
      if (event.id != null && order.id !== event.id) continue;
      if (order.remaining > 0 && order.expires != null && event.index > order.expires)
        s.orders[order.id] = release(order, "expired");
    }
  } else {
    const id = String(event.id ?? "");
    check(id.length && id !== "__proto__", "缺少有效的计划编号");
    const order = Object.hasOwn(s.orders, id) ? s.orders[id] : null;
    if (event.type === "plan") {
      if (order) return previous;
      placeOrder(s, event, id);
    } else {
      check(order, "未找到交易计划");
      if (event.type === "cancel") {
        if (!order.remaining) return previous;
        s.orders[id] = release(order, "cancelled");
      } else if (event.type === "resize") {
        const remaining = money(event.remaining);
        check(order.buy && remaining > 0 && remaining <= order.remaining, "仅可缩减待买余单");
        if (remaining === order.remaining) return previous;
        s.orders[id] = {
          ...order,
          remaining,
          released: money(order.released + (order.remaining - remaining)),
        };
      } else if (event.type === "fill") applyFill(s, order, event);
      else check(false, "未知交易事件");
    }
  }
  return revalue(s);
}

module.exports = { observe, settle };
