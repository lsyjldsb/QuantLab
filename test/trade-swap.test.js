"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { planSwaps } = require("../server/trade-swap");
const { createLedger } = require("../server/trade-ledger");
const { compatible, validateTrade } = require("../server/trade-config");
const { runner } = require("../server/trade-preview");

const [A, B, C, D] = ["SH600001", "SH600002", "SZ000003", "SZ000004"];
const days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"];
const cfg = { enabled: true, minGap: 10, maxPairs: 1, order: "score", weakest: "score" };
const base = {
  maxStocks: 2,
  range: "all",
  held: "before",
  distribution: "equal",
  base: "assets",
  order: "score",
  budget: 100,
  portion: 100,
  shortage: "scale",
};
function fixture({ scores = [60, 75, 80], swap = {}, quotes = {}, positions, cash = 0, lotSize = 1 } = {}) {
  const stocks = [A, B, C, D].map((symbol, i) => ({
    name: "甲乙丙丁"[i],
    code: symbol.slice(2),
    market: symbol.slice(0, 2),
  }));
  const market = {
    days,
    stocks,
    bars(stock, day, n) {
      const key = stock.market + stock.code;
      return days
        .slice(0, days.indexOf(day) + 1)
        .map((date, i) => ({ date, open: 10, close: 10, high: 10, low: 10, ...quotes[key]?.[i] }))
        .slice(-n);
    },
  };
  const bySymbol = new Map(
    scores.map((score, i) => [
      [A, B, C, D][i],
      { score, name: stocks[i].name, amount: 100 * (i + 1), rank: i + 1 },
    ])
  );
  const opening = positions ?? [A, B].map((symbol) => ({ symbol, firstPrice: 10, shares: 1000, days: 2 }));
  const book = createLedger(market, { initial: 20000, cash, positions: opening, lotSize }, 1);
  book.mark(1);
  return {
    book,
    market,
    index: 1,
    today: { bySymbol },
    params: { defaults: { ...base }, swap: { ...cfg, ...swap } },
  };
}
test("先核对换入资格，暂停新建仓时不能为了换股卖出原股", () => {
  const env = fixture();
  const rows = planSwaps(env, [], ({ outgoing, incoming }) => {
    assert.equal(outgoing, A);
    assert.equal(incoming, C);
    return { allowed: 0, reason: "暂停新建仓" };
  });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => !r.allowed && r.reason.includes("暂停新建仓")));
  assert.equal(env.book.plans().length, 0);
  assert.equal(env.book.account().occupied, 2);
});
test("卖出一半保留原名额，原股卖完才能买入配对标的，隔日重新计算金额", () => {
  const env = fixture(),
    book = env.book;
  const result = planSwaps(env, []);
  assert.equal(result[0].symbol, A);
  assert.equal(result[1].symbol, C);
  assert.equal(result[1].conditional, true);
  assert.equal(book.account().occupied, 2);
  assert.equal(book.account().reserved, 0);
  const fills = book.advance(1, { pct: 50 });
  assert.equal(fills.length, 1);
  assert.equal(book.positions.get(A).shares, 500);
  assert.equal(book.positions.has(C), false);
  assert.equal(book.account().occupied, 2);
  assert.equal(book.account().cash, 5000);
  assert.match(book.closed.find((r) => r.symbol === C).reason, /名额/);
  book.mark(2);
  env.index++;
  const next = planSwaps(env, []);
  assert.equal(next[0].requested, 5000);
  const filled = book.advance(2);
  assert.deepEqual(
    filled.map((f) => f.symbol),
    [A, C]
  );
  assert.equal(filled[1].amount, 5000);
  assert.equal(book.account().cash, 5000);
  assert.equal(book.account().occupied, 2);
  assert.equal(book.plans().length, 0);
});
test("换出后无法买入，成交不回滚，保留实际到账现金", () => {
  const env = fixture({ quotes: { [A]: { 2: { open: 9.5 } }, [C]: { 2: { limitUp: 10 } } } });
  planSwaps(env, []);
  const fills = env.book.advance(1);
  assert.deepEqual(
    fills.map((f) => f.symbol),
    [A]
  );
  assert.equal(env.book.account().cash, 9500);
  assert.equal(env.book.account().reserved, 0);
  assert.equal(env.book.account().occupied, 1);
  assert.match(env.book.closed[0].reason, /涨停.*现金/);
});
test("开盘前撤销换入时一并撤销配对换出，提交后零成交则保留已成交的换出", () => {
  for (const cancel of [true, false]) {
    const env = fixture();
    planSwaps(env, []);
    const id = env.book.plans().find((p) => p.buy).id;
    const fills = env.book.advance(1, { overrides: { [id]: { pct: 0, cancel } } });
    assert.equal(fills.length, cancel ? 0 : 1);
    assert.equal(env.book.account().cash, cancel ? 0 : 10000);
    assert.equal(env.book.positions.has(A), cancel);
    assert.equal(env.book.positions.has(C), false);
    assert.equal(env.book.plans().length, 0);
  }
});
test("新股评分与持仓同日同口径，缺分不能当作零分，分差含边界", () => {
  const env = fixture();
  env.today.bySymbol.delete(A);
  const rows = planSwaps(env, []);
  assert.match(rows.find((r) => r.symbol === A).reason, /无法比较/);
  assert.equal(env.book.plans().length, 0);
  const exact = fixture({ scores: [60, 75, 70] });
  planSwaps(exact, []);
  assert.equal(exact.book.plans().length, 2);
});
test("多组配对依次占用名额，换入金额受限于审批额度和实际到账额", () => {
  const env = fixture({
    scores: [60, 75, 98, 95],
    swap: { maxPairs: 2 },
    quotes: { [A]: { 2: { open: 9 } } },
  });
  const accepted = [];
  planSwaps(env, [], ({ outgoing, incoming, pairs, amount }) => {
    assert.equal(pairs.length, accepted.length);
    accepted.push([outgoing, incoming]);
    return { allowed: incoming === C ? amount : 6000 };
  });
  assert.deepEqual(accepted, [
    [A, C],
    [B, D],
  ]);
  const fills = env.book.advance(1);
  assert.deepEqual(
    fills.map((f) => [f.symbol, f.amount]),
    [
      [A, 9000],
      [B, 10000],
      [C, 9000],
      [D, 6000],
    ]
  );
  assert.equal(env.book.account().available, 4000);
});
test("独立止损优先，分三笔成交仅首笔标识为首次成交", () => {
  const env = fixture();
  const rule = { id: "S", name: "跌破止损价", stopLoss: true, unfilled: "keep", validDays: 3 };
  env.book.place({ id: "sell", action: "sell", rule, shares: 1000, symbol: A }, 1);
  const rows = planSwaps(env, [], () => ({ allowed: 0 }));
  assert.equal(env.book.plans().length, 1);
  assert.match(rows[0].reason, /独立/);
  const fills = [];
  for (const pct of [40, 50, 100]) {
    fills.push(...env.book.advance(env.index, { pct }));
    env.book.mark(++env.index);
  }
  assert.equal(fills.length, 3);
  assert.ok(fills.every((f) => f.stopLoss));
  assert.equal(fills.filter((f) => f.stopLoss && f.first).length, 1);
  assert.equal(env.book.positions.has(A), false);
});
test("按 100 股取整复现 14 日两笔预算，15 日成交合计 15,240 元", () => {
  const env = fixture({
    cash: 100000,
    lotSize: 100,
    positions: [],
    quotes: { [A]: { 2: { open: 76.8 } }, [B]: { 2: { open: 25.2 } } },
  });
  for (const symbol of [A, B])
    env.book.place(
      {
        id: symbol,
        action: "buy",
        symbol,
        rule: { id: "r", time: "next", unfilled: "keep", validDays: 2 },
        amount: 10000,
      },
      1
    );
  const fills = env.book.advance(1);
  assert.deepEqual(
    fills.map((f) => [f.shares, f.amount]),
    [
      [100, 7680],
      [300, 7560],
    ]
  );
  assert.deepEqual(
    env.book.closed.map((c) => c.released),
    [2320, 2440]
  );
  assert.equal(env.book.account().cash, 84760);
  assert.equal(env.book.account().reserved, 0);
});
test("换股不能省略持股上限、评分和指定的排序指标", () => {
  const sell = {
    id: "s",
    enabled: true,
    action: "sell",
    name: "减仓",
    subject: "holdings",
    target: "self",
    frequency: "daily",
    time: "next",
    steps: [{ logic: "all", conditions: [], mode: "once" }],
    repeat: "daily",
    unfilled: "drop",
  };
  const p = { defaults: base, rules: [sell], swap: cfg };
  assert.doesNotThrow(() => validateTrade(p));
  assert.throws(() => validateTrade({ ...p, defaults: { ...base, maxStocks: null } }), /最多同时持有/);
  assert.throws(() => validateTrade({ ...p, swap: { ...cfg, minGap: -1 } }), /分差/);
  assert.throws(() => compatible(p, {}), /评分/);
  assert.throws(() => compatible({ ...p, swap: { ...cfg, order: "rank" } }, { scoring: true }), /排名/);
  assert.throws(
    () => validateTrade({ ...p, rules: [{ ...sell, stopLoss: true, target: "holdings" }] }),
    /止损统计/
  );
});
test("组合预演同日按 60、75、80 分对比，风控单股限额、暂停和独立止损均有效", () => {
  const quotes = Object.fromEntries(
    [
      [A, 60],
      [B, 75],
      [C, 80],
    ].map(([s, v]) => [s, days.map(() => ({ open: v, close: v, high: v, low: v }))])
  );
  const { market } = fixture({ quotes });
  const selector = {
    kind: "select",
    type: "formula",
    scoring: true,
    params: { scoring: "formula", scoreExpr: "C", conditions: [{ expr: "C>0", label: "有报价" }] },
  };
  const positions = [
    { symbol: A, shares: 100, firstPrice: 65 },
    { symbol: B, shares: 100, firstPrice: 75 },
  ];
  const guard = (params) => ({ kind: "risk", type: "guard", params: { trigger: "always", ...params } });
  const plan = (pause, stopLoss) => {
    const rules = [
      {
        id: "sale",
        action: "sell",
        name: "独立止损",
        enabled: true,
        subject: "holdings",
        target: "self",
        stopLoss: true,
        frequency: "daily",
        time: "next",
        repeat: "daily",
        unfilled: "drop",
        steps: [
          { mode: "once", logic: "all", conditions: [{ label: "收盘价", expr: stopLoss ? "C<61" : "C<0" }] },
        ],
      },
    ];
    const item = {
      kind: "trade",
      type: "rules",
      params: { rules, defaults: { ...base, maxStocks: 5 }, swap: cfg },
    };
    const risks = [guard({ action: "count", maxCount: 2 }), guard({ action: "single", maxPct: 20 })];
    if (pause) risks.push(guard({ action: "pause" }));
    return runner(market, { item, selector, risks, positions, day: days[1], cash: 0, initial: 13500 });
  };
  const active = plan(false, false);
  const pending = active().plans;
  assert.deepEqual(
    pending.map((o) => [o.symbol, o.remaining]),
    [
      [A, 100],
      [C, 2700],
    ]
  );
  assert.equal(active({ pct: 100 }).cash, 3300);
  const paused = plan(true, false)();
  assert.equal(paused.plans.length, 0);
  assert.equal(paused.rows.find((r) => r.pairId && r.symbol === C).limited, 2700);
  const exit = plan(true, true)();
  assert.equal(exit.plans.length, 1);
  assert.ok(exit.plans[0].stopLoss);
});
