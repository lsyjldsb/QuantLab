"use strict";

const { checkItem } = require("./library");
const { compatible } = require("./trade-config");
const { prepareRisks } = require("./risk-config");
const { intervalRunner } = require("./trade-preview");
const { accumulate } = require("./screens/macd");
const { screen } = require("./screen");
const { checks } = require("./backtest-compare");
const { isDip } = require("./dip-profile");

const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const change = (current, base) => ((current - base) * 100) / base;
function ensure(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 400 });
}

// Never copy opening positions, manual preview fills, or a client-supplied cash
// balance into a new account. Ranking metadata comes from the compiled screen.
function settings(market, input) {
  const { day, end, initial, selector, item, risks = [], lotSize = 100, requestedDay, requestedEnd } = input;
  ensure(market.stocks.length && market.days.length, "请先在数据中心准备个股日线");
  ensure(market.days.includes(day) && market.days.includes(end), "起止日期必须是本地行情中的交易日");
  ensure(day <= end, "起始日期不能晚于结束日期");
  ensure(
    Number.isFinite(initial) && initial > 0 && initial <= 1e12 && initial === money(initial),
    "初始资金应大于零，最多保留两位小数，且不超过一万亿元"
  );
  ensure([1, 100].includes(lotSize), "请选择整手买入或按金额估算");
  ensure(!input.slippage, "本次回测不支持滑点");
  let fees = false;
  if (input.fees !== undefined && input.fees !== false) {
    ensure(typeof input.fees?.enabled === "boolean", "请确认手续费设置");
    if (input.fees.enabled) {
      const { rate, minimum } = input.fees;
      ensure(
        Number.isFinite(rate) && rate >= 0 && rate < 10000 && rate === Math.round(rate * 10000) / 10000,
        "佣金请填写万分之几，不能为负或达到 100%，最多四位小数"
      );
      ensure(
        Number.isFinite(minimum) && minimum >= 0 && minimum <= 1e12 && minimum === money(minimum),
        "最低佣金应为非负金额，最多两位小数"
      );
      fees = { enabled: true, rate, minimum };
    }
  }
  ensure(selector?.kind === "select", "请选择选股策略");
  ensure(item?.kind === "trade" && item.type === "rules", "请在策略中心将旧版交易策略另存为交易规则后再回测");
  ensure(Array.isArray(risks), "请选择有效的风控组合");
  const selection = { ...selector, ...checkItem(selector) };
  checkItem(item);
  compatible(item.params, selection);
  if (isDip(item.params)) {
    ensure(
      lotSize === 100 && fees?.rate === 3 && fees.minimum === 5,
      "原版单股满仓按百股买入，佣金万三、最低 5 元"
    );
    ensure(!risks.length, "原版单股满仓已包含大盘暂停规则，请勿叠加额外风控");
    ensure(market.days.indexOf(day) >= 201, "原版单股满仓需要起始日前至少 201 个交易日的行情");
  }
  prepareRisks(risks, item.params, selection);
  for (const date of [requestedDay, requestedEnd])
    ensure(
      date == null || (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)),
      "输入日期格式错误"
    );
  return { day, end, initial, lotSize, fees, selector: selection, item, risks, requestedDay, requestedEnd };
}

// Keep one day's short quotes for the screen, breadth and account. A gap,
// out-of-order warm-up or suspension makes us recompute the full MACD prefix.
function intervalMarket(source) {
  const recent = new Map(),
    states = new Map();
  let current;
  const market = {
    ...source,
    bars(stock, day, size) {
      if (day !== current || !(size === 1 || size === 2)) return source.bars(stock, day, size);
      if (!recent.has(stock.code)) recent.set(stock.code, source.bars(stock, day, 2));
      const pair = recent.get(stock.code);
      return size === 1 && pair.length > 1 ? [pair[1]] : pair;
    },
    macd(stock, index, today) {
      const previous = states.get(stock.code);
      const state =
        previous?.index === index - 1
          ? accumulate([today.close], previous.state)
          : accumulate(source.closes(stock, source.days[index]));
      if (!previous || previous.index < index) states.set(stock.code, { index, state });
      return state;
    },
    screenDay(selector, day) {
      if (!current || day > current) {
        recent.clear();
        current = day;
      }
      return screen(market, { ...selector, trackUnknown: true }, day);
    },
  };
  return market;
}

function benchmarks(indices, dates, baseDay) {
  return indices.map(({ code, name, bars }) => {
    const closes = new Map(bars.map((b) => [b.date, b.close]));
    const base = closes.get(baseDay);
    const values = dates.map((day) => {
      const value = closes.get(day);
      return base > 0 && value > 0 ? change(value, base) : null;
    });
    return { code, name, baseDay: base > 0 ? baseDay : null, values };
  });
}

// A cycle ends only when all shares are sold. Use the cash flows of every
// partial fill in the cycle, regardless of the last trade's direction of P&L.
function statistics(initial, saved) {
  const cycles = saved?.cycles ?? new Map();
  let prior = saved?.prior ?? initial;
  const stats = saved?.stats ?? { holdingDays: 0, wins: 0, losses: 0, flat: 0, fees: 0, dividends: 0 };
  // A saved timeline already has closing assets and the position count.
  // Reuse only these cash flows when reading an older statement as of a date.
  function recordFlows({ equity, fills, assets, positionCount }) {
    for (const { symbol, cash: payment } of equity || []) {
      stats.dividends = money(stats.dividends + payment);
      cycles.set(symbol, money((cycles.get(symbol) || 0) + payment));
    }
    for (const fill of fills) {
      stats.fees = money(stats.fees + (fill.fee || 0));
      const buy = ["buy", "add"].includes(fill.action);
      const net = money((cycles.get(fill.symbol) || 0) + (buy ? -fill.amount : fill.amount));
      if (!buy && !fill.remaining) {
        stats[net > 0 ? "wins" : net < 0 ? "losses" : "flat"]++;
        cycles.delete(fill.symbol);
      } else cycles.set(fill.symbol, net);
    }
    if (positionCount) stats.holdingDays++;
    prior = assets;
  }
  function record(detail, days) {
    const { positions, fills, day, assets, cash, available, reserved, selected } = detail;
    const dailyPnl = money(assets - prior);
    recordFlows({ equity: detail.equity, fills, assets, positionCount: positions.length });
    let floating = 0;
    for (const p of positions) {
      p.firstDay = days[p.firstIndex];
      const cost = p.cost ?? money(p.averagePrice * p.shares);
      p.floating = money(p.marketValue - cost);
      p.profitPct = cost > 0 ? change(p.marketValue, cost) : null;
      floating += p.floating;
    }
    floating = money(floating);
    const pnl = money(assets - initial);
    const performance = {
      fees: stats.fees,
      dividends: stats.dividends,
      marketValue: money(assets - cash),
      dailyPnl,
      pnl,
      floating,
      realized: money(pnl - floating),
      returnPct: change(assets, initial),
    };
    Object.assign(detail, performance);
    return {
      day,
      assets,
      cash,
      available,
      reserved,
      cashFlow: detail.cashFlow,
      equity: detail.equity || [],
      checks: checks(detail),
      ...performance,
      selected,
      positions: positions.length,
      filled: fills.length,
      planned: detail.plans.length,
    };
  }
  function summary(totalDays) {
    const closed = stats.wins + stats.flat + stats.losses;
    return {
      ...stats,
      totalDays,
      assets: prior,
      pnl: money(prior - initial),
      returnPct: change(prior, initial),
      closed,
      open: cycles.size,
      winRate: closed ? (stats.wins * 100) / closed : null,
    };
  }
  return { record, recordFlows, summary, checkpoint: () => ({ cycles, prior, stats }) };
}

function observations(market, detail, stocks) {
  const notes = [];
  for (const f of detail.fills) {
    const bar = market.bars(stocks.get(f.symbol), detail.day, 1).at(-1);
    const buy = f.action === "buy" || f.action === "add";
    if (!(bar?.[buy ? "limitUp" : "limitDown"] > 0))
      notes.push(f.name + " " + f.symbol + " 缺少" + (buy ? "涨停价" : "跌停价") + "，无法核对成交限制");
  }
  for (const p of detail.positions) {
    if (p.missing)
      notes.push(
        p.name +
          " " +
          p.symbol +
          " 缺少有效收盘价，沿用最近估值" +
          (p.priceDay ? "（" + p.priceDay + "）" : "")
      );
  }
  return notes;
}

// Both entry points settle and mark positions here. Persisting or displaying
// the result is deliberately separate from this one-way market clock.
function dailyEngine(source, config, saved) {
  const market = intervalMarket(source);
  const step = intervalRunner(market, { ...config, cash: config.initial }, saved?.trading);
  const stocks = new Map(market.stocks.map((s) => [s.market + s.code, s]));
  const account = statistics(config.initial, saved?.account);
  function next() {
    const detail = step();
    delete detail.timeline;
    const notes = observations(market, detail, stocks);
    if (notes.length) detail.warning = [detail.warning, ...notes].filter(Boolean).join("。");
    if (detail.equity.length)
      detail.warning = [detail.warning, ...detail.equity.map((e) => e.reason)].filter(Boolean).join("。");
    return { detail, notes, row: account.record(detail, market.days) };
  }
  return {
    next,
    summary: account.summary,
    checkpoint: () => ({ trading: step.checkpoint(), account: account.checkpoint() }),
  };
}

// Only a committed close can be used to resume a simulation. The original
// start index anchors interval schedules, windows, order IDs and holding ages.
function paperRunner(source, input, checkpoint = null, through = source.days.at(-1)) {
  const { days } = source;
  const config = settings(source, { ...input, end: through });
  const start = days.indexOf(config.day);
  const { day, initial, lotSize, fees, selector, item, risks } = config;
  const setup = JSON.stringify([day, initial, lotSize, fees, selector, item, risks]);
  if (checkpoint) {
    ensure(checkpoint.format === 1 && checkpoint.setup === setup, "模拟账户设置与日结记录不一致");
    ensure(
      checkpoint.start === start && days[checkpoint.trading.index] === checkpoint.day,
      "交易日历与模拟账户记录不一致，请核对历史行情"
    );
  }
  // Checkpoints contain maps and sets. A subsequent step, or another
  // attempt after a failed write, must never mutate a prior day's state.
  const engine = dailyEngine(source, config, structuredClone(checkpoint));
  return {
    next() {
      const { detail } = engine.next();
      const state = engine.checkpoint();
      return {
        detail,
        summary: engine.summary(state.trading.index - start + 1),
        checkpoint: { format: 1, setup, day: detail.day, start, ...structuredClone(state) },
      };
    },
  };
}

function backtest(source, input, indices = [], onDay = () => {}) {
  const config = settings(source, input);
  const { days } = source;
  const start = days.indexOf(config.day);
  const dates = days.slice(start, days.indexOf(config.end) + 1);
  const sessions = new Set(dates);
  const missing = indices.flatMap((index) =>
    index.bars
      .filter((b) => b.date >= config.day && b.date <= config.end && !sessions.has(b.date))
      .map((b) => b.date)
  );
  if (missing.length)
    throw Error("指数在 " + missing.sort()[0] + " 有交易，但个股日历缺失。请核对个股行情后再运行。");
  const engine = dailyEngine(source, config);
  const timeline = [],
    fills = [],
    warnings = [];
  let interruption,
    issues = 0,
    gaps = 0;
  for (const day of dates) {
    let session;
    try {
      session = engine.next();
    } catch (error) {
      if (!timeline.length || !error.equityStop) throw error;
      interruption = { day, reason: error.message };
      break;
    }
    const { detail, notes, row } = session;
    ensure(detail.day === day, "回测交易日顺序异常");
    if (notes.length) {
      if (!issues)
        warnings.push(day + " 起估值需核对，" + notes[0] + "。相关日期已在复盘标注，收益仅为估算。");
      issues++;
    }
    if (detail.selected == null) gaps++;
    timeline.push(row);
    for (const fill of detail.fills) fills.push(fill);
    onDay(detail);
  }
  if (gaps) warnings.push(gaps + " 个交易日的选股数据不完整，请查看当日复盘。");
  const events = timeline.flatMap((t) => t.equity);
  if (events.length)
    warnings.unshift(
      events[0].day +
        " 起已处理 " +
        events.length +
        " 次持仓权益变动。" +
        events[0].reason +
        "。详见逐日复盘。"
    );
  const comparison = benchmarks(indices, dates.slice(0, timeline.length), days[start - 1]);
  return {
    config,
    timeline,
    fills,
    summary: engine.summary(timeline.length),
    interruption,
    benchmarks: comparison,
    warnings,
  };
}

module.exports = { settings, backtest, statistics, intervalMarket, benchmarks, paperRunner };
