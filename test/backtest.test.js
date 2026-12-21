"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { backtest, settings, statistics, intervalMarket, benchmarks } = require("../server/backtest");
const { screen } = require("../server/screen");
const { readMarket } = require("../server/quotes");
const { builtins } = require("../server/library");
const jobs = require("../server/backtest-jobs");

function account(day, end) {
  const defaults = {
    range: "top",
    order: "amount",
    held: "before",
    refill: false,
    base: "assets",
    budget: 40,
    distribution: "equal",
    parts: 5,
    portion: 100,
    maxStocks: null,
    shortage: "scale",
    start: 1,
    end: 2,
    minScore: 60,
  };
  const buy = {
    id: "buy",
    enabled: true,
    name: "建仓",
    action: "buy",
    subject: "candidates",
    target: "self",
    time: "next",
    repeat: "daily",
    frequency: "daily",
    unfilled: "drop",
    steps: [{ logic: "all", mode: "once", conditions: [] }],
  };
  return {
    day,
    end,
    initial: 100000,
    lotSize: 100,
    item: { name: "成交额优先", kind: "trade", type: "rules", params: { defaults, rules: [buy] } },
    selector: { kind: "select", type: "formula", params: { conditions: [{ label: "有价格", expr: "C>0" }] } },
  };
}
function fixture() {
  const days = ["2026-02-02", "2026-02-03", "2026-02-04", "2026-02-05"];
  const stock = { market: "SH", code: "600001", name: "测试股", board: "沪市主板" };
  const series = days.map((date, i) => ({
    date,
    open: 10,
    close: 10 + i,
    high: 11 + i,
    low: 10,
    limitUp: 20,
    limitDown: 5,
    volume: 100,
    amount: 1000,
  }));
  const market = {
    days,
    stocks: [stock],
    bars(s, date, n = Infinity) {
      return series.filter((b) => b.date <= date).slice(-n);
    },
  };
  return { market, series, days };
}

test("单日只预留现金，首日无区间前委托或持仓，不把次日计划算作收益", () => {
  const { market, days } = fixture();
  const input = {
    ...account(days[1], days[1]),
    cash: 500,
    positions: [{ symbol: "SH600001", shares: 500, firstPrice: 1 }],
  };
  const result = backtest(market, input);
  const first = result.timeline[0];
  assert.equal(first.selected, 1);
  assert.equal(first.planned, 1);
  assert.equal(first.available, 60000);
  assert.equal(first.assets, 100000);
  assert.equal(first.cash, 100000);
  assert.equal(result.fills.length, 0);
  assert.equal(result.summary.holdingDays, 0);
  assert.equal(result.summary.totalDays, 1);
  assert.equal(result.summary.winRate, null);
  assert.equal(result.summary.returnPct, 0);
});

test("延长结束日和更换未来行情不改变此前每天的计划、持仓、资产与成交", () => {
  const { market, series, days } = fixture();
  function run(end) {
    const data = [];
    const result = backtest(market, account(days[0], end), [], (d) => data.push(structuredClone(d)));
    return { data, result };
  }
  const short = run(days[1]);
  series[2].open = 60;
  series[2].close = 75;
  const long = run(days[3]);
  assert.deepEqual(short.data, long.data.slice(0, 2));
  assert.deepEqual(short.result.timeline, long.result.timeline.slice(0, 2));
  assert.equal(short.data[1].positions[0].firstDay, days[1]);
  assert.equal(short.data[1].floating, 4000);
  assert.equal(short.result.summary.open, 1);
  assert.equal(short.result.summary.assets, 104000);
  assert.equal(short.result.summary.holdingDays, 1);
  assert.equal(short.data[1].fills[0].signalDay, days[0]);
});

test("不伪造排名或开仓余额，拒绝无效的佣金、资金、日期或规则", () => {
  const { market, days } = fixture();
  const input = account(days[0], days[1]);
  for (const initial of [0, -2, 0.001, "5000", NaN])
    assert.throws(() => settings(market, { ...input, initial }), /初始资金/);
  assert.throws(() => settings(market, { ...input, end: "2026-02-01" }), /交易日/);
  assert.throws(() => settings(market, { ...input, day: days[3] }), /起始日期/);
  assert.throws(() => settings(market, { ...input, fees: true }), /手续费/);
  for (const [rate, minimum] of [
    [-1, 5],
    [1, -1],
    [0.00001, 0],
    [10000, 5],
    ["1", 0],
    [0, 1.111],
  ]) {
    assert.throws(() => settings(market, { ...input, fees: { enabled: true, rate, minimum } }), /佣金/);
  }
  assert.throws(() => settings(market, { ...input, item: { kind: "trade", type: "rank" } }), /交易规则/);
  input.item.params.defaults.order = "rank";
  input.selector.ranking = "伪造原始排名";
  assert.throws(() => settings(market, input), /原始排名/);
});

test("已平仓胜率按完整轮次计算，部分减仓盈利和末笔亏损只合并一次", () => {
  const tracker = statistics(2000);
  const symbol = "SH600001",
    days = ["d1", "d2", "d3", "d4"];
  const trade = (action, amount, remaining) => ({ action, symbol, amount, remaining });
  function record(day, cash, fills, positions = []) {
    return tracker.record(
      {
        day,
        cash,
        fills,
        positions,
        plans: [],
        assets: cash + positions.reduce((n, p) => n + p.marketValue, 0),
      },
      days
    );
  }
  record(days[0], 1000, [trade("buy", 1000, 100)], [{ shares: 100, marketValue: 1000, averagePrice: 10 }]);
  const day = record(
    days[1],
    1700,
    [trade("reduce", 700, 50)],
    [{ shares: 50, marketValue: 400, averagePrice: 10 }]
  );
  assert.equal(day.floating, -100);
  assert.equal(day.realized, 200);
  assert.equal(day.pnl, day.floating + day.realized);
  assert.equal(tracker.summary(2).winRate, null);
  record(days[2], 2100, [trade("sell", 400, 0)]);
  record(days[3], 2100, [trade("buy", 500, 50), trade("sell", 500, 0)]);
  const s = tracker.summary(4);
  assert.equal(s.wins, 1);
  assert.equal(s.flat, 1);
  assert.equal(s.open, 0);
  assert.equal(s.closed, 2);
  assert.equal(s.winRate, 50);
});

test("基准按前一交易日收盘起算，缺起点或中间行情不向后借价", () => {
  const { days } = fixture();
  const index = {
    code: "SH000001",
    bars: [
      { date: days[0], close: 100 },
      { date: days[1], close: 102 },
      { date: days[3], close: 96 },
    ],
  };
  assert.deepEqual(benchmarks([index], days.slice(1), days[0])[0].values, [2, null, -4]);
  assert.deepEqual(benchmarks([index], days, undefined)[0].values, [null, null, null, null]);
});

test("可选指数缺价不阻断回测，已知交易日缺少个股行情不能静默跳过", () => {
  const { market, days } = fixture();
  const input = account(days[0], days[3]);
  const benchmark = { name: "测试指数", bars: days.map((date) => ({ date, close: 100 })) };
  assert.equal(
    backtest(market, input, [{ ...benchmark, bars: benchmark.bars.slice(2) }]).summary.totalDays,
    4
  );
  assert.throws(
    () => backtest({ ...market, days: days.filter((day) => day !== days[2]) }, input, [benchmark]),
    /个股日历缺失/
  );
});

test("持仓分红入账且缺价标注到具体日，停牌不把市值清零", () => {
  const { market, days, series } = fixture();
  series[2].dividend = 0.2;
  series[3].suspended = true;
  const details = [];
  const result = backtest(market, account(days[0], days[3]), [], (d) => details.push(d));
  assert.match(result.warnings[0], /测试股.*分红/);
  assert.match(details[2].warning, /分红/);
  assert.equal(result.summary.dividends, 80);
  assert.equal(result.timeline[2].cash, 60080);
  assert.match(details[3].warning, /最近估值/);
  assert.equal(result.timeline[3].marketValue, result.timeline[2].marketValue);
});

test("连续 MACD 与单日全量筛选完全一致，支持回看、缺样和停牌后恢复", () => {
  const days = Array.from({ length: 72 }, (_, i) =>
    new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)
  );
  const stocks = [{ market: "SZ", name: "样本", code: "000001", board: "深市主板" }];
  const bars = days.map((date, i) => ({
    date,
    close: 10 + Math.sin(i / 3),
    suspended: i === 41,
    amount: 1000,
  }));
  const source = {
    days,
    stocks,
    bars: (_, date, n = Infinity) => bars.filter((b) => b.date <= date).slice(-n),
    closes: (_, date) => bars.filter((b) => b.date <= date && !b.suspended).map((b) => b.close),
  };
  const market = intervalMarket(source);
  const cfg = { type: "macd", trackUnknown: true };
  let count = 0;
  for (const day of [...days.slice(23, 55), days[31], ...days.slice(57)]) {
    const observed = market.screenDay(cfg, day);
    assert.deepEqual(observed, screen(source, cfg, day));
    count += observed.rows.length;
  }
  assert.ok(count > 0);
});

const snapshot = readMarket();
test(
  "04 文档双日验收，后台任务可复盘且重复读取不重新成交",
  { skip: snapshot.version !== "36c1e5603c4a2097bffa" && "仅适用文档原始行情快照", timeout: 20000 },
  async (t) => {
    const fs = require("node:fs");
    const path = require("node:path");
    const base = path.resolve(require("node:os").tmpdir());
    const temp = fs.mkdtempSync(path.join(base, "ql-dual-"));
    const previous = process.env.QUANTLAB_BACKTESTS_DIR;
    process.env.QUANTLAB_BACKTESTS_DIR = temp;
    t.after(() => {
      if (previous == null) delete process.env.QUANTLAB_BACKTESTS_DIR;
      else process.env.QUANTLAB_BACKTESTS_DIR = previous;
      if (path.dirname(temp) === base && path.basename(temp).startsWith("ql-dual-"))
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const config = account("2026-12-14", "2026-12-15");
    config.selector = builtins.find((s) => s.type === "macd");
    const rules = config.item.params.rules;
    rules.push({
      ...rules[0],
      id: "sell",
      name: "死叉清仓",
      action: "sell",
      subject: "holdings",
      steps: [
        {
          mode: "once",
          logic: "all",
          conditions: [
            { label: "死叉", expr: "DIF:=EMA(C,12)-EMA(C,26);\nDEA:=EMA(DIF,9);\nXG:CROSS(DEA,DIF);" },
          ],
        },
      ],
    });
    const risk = (params) => ({ kind: "risk", type: "guard", params });
    config.risks = [
      risk({ trigger: "always", action: "single", maxPct: 10 }),
      risk({ trigger: "metric", action: "pause", metric: "rising", scope: "all", op: "<", value: 40 }),
    ];
    const { id } = jobs("/api/backtest", null, config);
    const status = () => jobs("/api/backtest/status", new URLSearchParams({ id }));
    const day = (date) => jobs("/api/backtest/day", new URLSearchParams({ id, date }));
    while (status().status === "running") await new Promise((r) => setTimeout(r, 50));
    assert.equal(status().status, "done", status().message);
    const result = status().result;
    assert.deepEqual(
      result.timeline.map((d) => d.selected),
      [101, 61]
    );
    assert.deepEqual(
      result.fills.map((f) => [f.symbol, f.shares, f.amount]),
      [
        ["SZ002594", 100, 7680],
        ["SH600406", 300, 7560],
      ]
    );
    assert.equal(result.summary.assets, 99998);
    assert.equal(result.summary.returnPct, -0.002);
    assert.equal(result.summary.winRate, null);
    assert.equal(result.summary.holdingDays, 1);
    assert.equal(day(config.day).available, 80000);
    const last = day(config.end);
    assert.deepEqual(last.summary, { requested: 39999.2, limited: 19999.6, allowed: 0, sell: 0 });
    assert.deepEqual(
      last.positions.map((p) => p.floating),
      [-14, 12]
    );
    assert.deepEqual(last, day(config.end));
    const orders = jobs("/api/backtest/orders", new URLSearchParams({ id, q: "比亚迪" }));
    assert.equal(orders.total, 1);
    assert.equal(orders.rows[0].released, 2320);
    const orderId = orders.rows[0].id;
    const trace = () => jobs("/api/backtest/order", new URLSearchParams({ id, orderId }));
    assert.deepEqual(
      trace().events.map((e) => e.kind),
      ["signal", "fill", "cancelled"]
    );
    assert.equal(trace().events[1].amount, 7680);
    assert.equal(trace().orderFilled + trace().released, trace().orderSize);
    assert.equal(last.cashFlow.released, 4760);
    assert.equal(last.cashFlow.spent, 15240);
    assert.deepEqual(day(config.end), last);
    assert.throws(() => day("2026-12-11"), /超出/);
    const api = require("../server/api");
    const other = jobs("/api/backtest", null, { ...config, risks: config.risks.slice(0, 1) });
    const second = () => jobs("/api/backtest/status", new URLSearchParams({ id: other.id }));
    while (second().status === "running") await new Promise((r) => setTimeout(r, 50));
    assert.equal(second().status, "done", second().message);
    assert.equal(second().reused, 2);
    const comparison = await api("/api/backtest/compare", new URLSearchParams({ a: id, b: other.id }));
    assert.deepEqual(comparison.differences, [{ day: config.end, changed: ["plan"] }]);
    assert.equal(comparison.first.plan.buy, 19999.6);
    assert.equal(comparison.first.plan.day, config.end);
    assert.equal(comparison.first.fill, undefined);
    assert.equal(comparison.first.assets, undefined);
    assert.equal(comparison.b.summary.assets, 99998);
    assert.equal(second().result.timeline[1].available, 64760.4);
    assert.deepEqual(day(config.end), last);
    const next = jobs("/api/backtest", null, config);
    assert.equal(jobs("/api/backtest/cancel", null, next).status, "cancelled");
    assert.deepEqual(last, day(config.end));
  }
);

test("对比定位佣金和持仓标的差异，区间不同不推断起点", () => {
  const { market, days } = fixture();
  const { compare, checks } = require("../server/backtest-compare");
  const input = account(days[0], days[2]);
  const a = backtest(market, input);
  const b = backtest(market, { ...input, fees: { enabled: true, rate: 1, minimum: 5 } });
  assert.deepEqual(compare(a, structuredClone(a)).differences, []);
  const both = compare(a, b);
  assert.equal(both.first.fill.day, days[1]);
  assert.equal(both.first.assets.day, days[1]);
  assert.equal(both.first.assets.cash, 995);
  assert.deepEqual(compare(a, backtest(market, { ...input, end: days[3] })).first, {});
  const marks = (symbol) =>
    checks({
      cash: 0,
      assets: 1000,
      rows: [],
      plans: [],
      fills: [],
      positions: [{ symbol, shares: 100, marketValue: 1000 }],
    });
  assert.notEqual(marks("A").assets, marks("B").assets);
});
