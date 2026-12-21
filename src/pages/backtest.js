(() => {
  "use strict";
  const Q = window.QL,
    { esc, icon, date, num } = Q;

  // Reuse the strategy centre's signal template. These choices never write
  // into a user's library, and every run snapshots the exact selected rules.
  function presets() {
    const params = Q.tradeInfo.preset("signal");
    Object.assign(params.defaults, { range: "top", end: 2, budget: 40 });
    const [buy, sell] = params.rules;
    Object.assign(buy, { id: "amount-buy", name: "成交额前 2 只等额买入", repeat: "daily" });
    sell.id = "macd-sell";
    const batch = Q.tradeInfo.preset("batch");
    batch.rules[0].id = "batch-buy";
    batch.rules[1].id = "batch-add";
    const rotation = Q.tradeInfo.preset("multi");
    Object.assign(rotation.defaults, { end: 2, maxStocks: 2, order: "score", budget: 100 });
    Object.assign(rotation.rules[0], { id: "rotate-buy", name: "按评分取前两只" });
    rotation.swap = { enabled: true, order: "score", weakest: "score", minGap: 10, maxPairs: 1 };
    const guard = (id, name, params) => ({ id, name, kind: "risk", type: "guard", temporary: true, params });
    return {
      trade: [
        {
          id: "interval-pair",
          kind: "trade",
          type: "rules",
          name: "成交额前 2 只 · 死叉清仓",
          description:
            "排除已持有股票，按成交额取前两只，均分总资产的 40%。逐只检查持仓，出现 MACD 死叉时清仓。",
          params,
          temporary: true,
        },
        {
          id: "interval-batch",
          kind: "trade",
          type: "rules",
          temporary: true,
          name: "分批建仓 · 再次入选补仓",
          description:
            "总资产分 5 份。首次买入一份的 20%，落选后再次入选时再补 20%，最多补 4 次。未设置卖出条件。",
          params: batch,
        },
        {
          id: "interval-rotate",
          kind: "trade",
          type: "rules",
          temporary: true,
          name: "双股持仓 · 高 10 分换股",
          description:
            "需要带评分的选股策略。最多持有两只，满仓后用同日评分比较候选与持仓。每天最多换一只，原股卖完后再换入。",
          params: rotation,
        },
      ],
      risk: [
        guard("interval-single", "单股最多 10%", {
          trigger: "always",
          action: "single",
          effect: "cap",
          maxPct: 10,
        }),
        guard("interval-pause", "上涨占比低于 40% 暂停新建仓", {
          trigger: "metric",
          scope: "all",
          metric: "rising",
          op: "<",
          value: 40,
          action: "pause",
          duration: "day",
        }),
        {
          ...guard("interval-bands", "按上涨家数分四档控仓", {
            trigger: "metric",
            metric: "up",
            scope: "all",
            action: "bands",
            effect: "trim",
            review: "daily",
            sellOrder: "proportional",
            missing: "block",
            bands: [
              { from: 0, to: 600, pct: 0 },
              { from: 600, to: 1500, pct: 30 },
              { from: 1500, to: 3000, pct: 60 },
              { from: 3000, to: null, pct: 100 },
            ],
          }),
          description: "按本地综合上涨家数限制总仓位。超出上限按比例减仓，放宽后由交易策略决定买入。",
        },
      ],
    };
  }
  let fallback;
  Q.bandDescription = (p) =>
    p.bands
      .map((b) => (b.to == null ? "≥ " + b.from : b.from + " 至不足 " + b.to) + " → " + b.pct + "%")
      .join("　");
  Q.backtestOptions = (kind) => {
    fallback ??= presets();
    return [...Q.strategies(kind), ...(fallback[kind] || [])];
  };

  function showConfig({ config, timeline, coverage, conventions, interruption, paper = false }) {
    const { day, end, requestedDay, requestedEnd, initial, item, selector, risks, lotSize } = config;
    const { single } = Q.tradeInfo;
    const fixed = single.matches(item.params);
    function block(title, rows) {
      return `<section><h3>${esc(title)}</h3>${rows
        .map(([label, value]) => `<div><b>${esc(label)}</b><p>${esc(value)}</p></div>`)
        .join("")}</section>`;
    }
    const period = (a, b) => date(a) + " 至 " + date(b);
    const info = (s) => Q.strategyInfo.overview(s).filter(Boolean).join(" · ");
    const account = [
      ...(paper ? [["账户名称", config.name], ...(config.note ? [["备注", config.note]] : [])] : []),
      [paper ? "已结算区间" : "实际区间", period(day, end) + "　" + timeline.length + " 个交易日"],
      ["初始资金", num(initial) + " 元，期初空仓"],
      [
        "成交方式",
        (lotSize === 100 ? "按 100 股整数倍买入" : "按金额估算，允许小数股") +
          "，期末持仓按收盘价估值。" +
          (item.params.rules.some((r) => r.enabled && r.time === "close") ? "含当日收盘估算。" : ""),
      ],
      ["交易成本", fixed ? single.fees : Q.feeWords(config.fees)],
      ...(coverage
        ? [["个股行情", period(coverage.day, coverage.end) + " · " + num(coverage.stocks, 0) + " 只"]]
        : []),
      ...(interruption ? [["已核对至", date(timeline.at(-1).day) + "，后续因持仓权益无法确认而中断"]] : []),
      ...(conventions?.length ? [["计算口径", conventions.join("\n")]] : []),
    ];
    if (!paper && requestedDay && requestedEnd && (day !== requestedDay || end !== requestedEnd))
      account.unshift(["输入区间", period(requestedDay, requestedEnd)]);
    const rules = item.params.rules
      .filter((r) => r.enabled && !(fixed && r.id === "market"))
      .map((r) => [r.name, Q.tradeInfo.ruleWords(r, item.params)]);
    if (item.params.swap?.enabled) rules.push(["满仓换股", Q.tradeInfo.swapWords(item.params.swap)]);
    return Q.modal(
      paper ? "模拟账户与策略组合" : "本次回测设置",
      `<div class="bt-snapshot">
      ${block("账户与成交", account)}
      ${block("选股策略", [[selector.name, info(selector)], ...(selector.params.conditions || []).map((c) => [c.label, c.expr])])}
      ${block("交易策略 · " + item.name, [["资金与交易", info(item)], ...rules])}
      ${
        fixed
          ? block("风控规则", [[single.riskName, single.risk]])
          : risks.length
            ? block(
                "风控规则",
                risks.map((s) => [
                  s.name,
                  info(s) + (s.params.action === "bands" ? "\n" + Q.bandDescription(s.params) : ""),
                ])
              )
            : "<p>不启用风控</p>"
      }
    </div>`,
      { width: 740 }
    );
  }

  Q.intervalConfig = showConfig;
})();
