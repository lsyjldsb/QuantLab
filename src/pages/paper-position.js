(() => {
  "use strict";
  const Q = window.QL;
  const { esc, date, num, tone } = Q;
  const action = { buy: "建仓", add: "加仓", reduce: "减仓", sell: "清仓", adjust: "调仓" };
  const timing = { next: "开盘", close: "收盘估算", intraday: "盘中估算" };
  const buying = (r) => r.buy ?? ["add", "buy"].includes(r.action);
  const text = (s) => esc(s).replace(/\d{4}-\d{2}-\d{2}/g, date);
  const qty = (n) => (n == null ? "—" : n.toLocaleString("zh-CN", { maximumFractionDigits: 4 }));
  const price = (n) => num(n, n != null && Math.round(n * 100) / 100 !== n ? 4 : 2);
  const pnl = (n) => `<b class="${tone(n)}">${n > 0 ? "+" : ""}${num(n)}</b>`;
  const badge = (r) => `<span class="tag btr-${esc(r.action)}">${esc(action[r.action] || "成交")}</span>`;
  const link = (key, value, label) =>
    value ? `<button type="button" data-pp-${key}="${esc(value)}">${label}</button>` : label;
  const fields = (entries) =>
    `<dl class="pp-values">${entries.map(([label, val]) => `<div><dt>${label}</dt><dd>${val}</dd></div>`).join("")}</dl>`;

  function amounts(p, c) {
    const facts = [
      ["买入支出", num(c.bought)],
      ["卖出净到账", num(c.sold)],
      ["剩余成本", num(c.cost)],
      ["已实现盈亏", pnl(c.realized)],
      ["浮动盈亏", pnl(c.floating)],
      ["累计税费", num(c.fees)],
      ["首次成交价", price(c.firstPrice)],
      ["分红到账", num(c.dividends)],
      ["加仓 / 减仓", times(c.addCount) + " / " + times(c.reduceCount)],
    ];
    if (p)
      facts.push(
        ["首次参考价", price(p.firstPrice)],
        ["持仓均价", price(p.averagePrice)],
        ["持仓最高价", price(p.highestPrice)]
      );
    if (p?.protection) {
      const state = p.protection;
      facts.push(
        ["固定止损线", price(state.stop)],
        ["60 日均线", price(state.ma60)],
        ["盈利保护", state.active ? "已启动" : "等待收盘涨满 5%"],
        ["高点回落 8% 参考线", price(p.highestPrice * 0.92)],
        ["已累计减仓", qty(state.sold) + " 股"],
        ["均线保护", state.above ? "已站上均线" : "尚未触发"]
      );
    }
    const reserved = p?.reservedShares ?? 0;
    return (
      fields(facts) +
      (p
        ? `<div class="pp-free">
        <b>当日可卖 ${qty(p.sellable)} 股</b> · 待卖占用 ${qty(reserved)} 股 · 还可安排 ${qty(Math.max(0, p.sellable - reserved))} 股
        ${p.shares > p.sellable ? `<div>当日新买 ${qty(p.shares - p.sellable)} 股，下一交易日起可卖。</div>` : ""}
        ${p.remainingSoldShares && !p.protection ? `<div>已减仓尚未买回 ${qty(p.remainingSoldShares)} 股。</div>` : ""}
      </div>`
        : "") +
      `<small>买卖金额已计税费，已实现盈亏含分红。${c.equity?.length && p ? "参考价、持仓均价与高点随除权调整。" : ""}</small>`
    );
  }
  function times(n) {
    return n == null ? "—" : n + " 次";
  }

  // The chart may be adjusted, but the trading ledger and signal bases always
  // remain in the units in which the rule ran.
  function triggerLines(r, rule, p, changedAtClose) {
    const intraday = r.time === "intraday";
    if (!rule || rule.target !== "self" || (intraday && r.triggerPrice == null)) return "";
    const step = rule.steps[(r.progress?.step ?? 1) - 1];
    if (!step) return "";
    const bases = {
      profit: ["首次参考价", p.firstPrice],
      avgProfit: [
        intraday ? "盘前持仓均价" : "持仓均价",
        intraday ? p.priorAverage : changedAtClose ? null : p.averagePrice,
      ],
      drawdown: [intraday ? "截至昨日高点" : "持仓最高价", intraday ? p.priorHigh : p.highestPrice],
    };
    const entries = step.conditions
      .flatMap((c) => c.conditions || [c])
      .map((c) => {
        const [label, base] = bases[c.context] || [];
        if (!(base > 0)) return "";
        const delta = c.context === "drawdown" ? -c.value : c.value;
        const boundary = intraday ? r.triggerPrice : base * (1 + delta / 100);
        if (!(boundary > 0)) return "";
        const compare =
          c.context === "drawdown"
            ? { ">": "<", "<": ">", ">=": "≤", "<=": "≥", "=": "=" }[c.op]
            : { ">=": "≥", "<=": "≤" }[c.op] || c.op;
        if (!compare) return "";
        return `<div class="pp-line">${label} ${price(base)} 元 · ${intraday ? "盘中价" : "收盘价"} ${esc(compare)} ${price(boundary)} 元</div>`;
      });
    return entries.join("");
  }
  function steps(r) {
    const p = r.progress;
    if (!p) return "";
    const parts = [];
    if (p.completed?.length) parts.push("已满足 " + p.completed.join(" → "));
    if (p.nextLabel && !r.met && (p.total > 1 || p.required != null)) parts.push("等待 " + p.nextLabel);
    if (p.required != null && p.nextStep === p.step && !r.met) {
      const remaining = p.required - p.count;
      if (p.mode === "streak")
        parts.push(
          p.count
            ? "已连续满足 " + p.count + " 天" + (remaining > 0 ? "，还需 " + remaining + " 天" : "")
            : "需连续满足 " + p.required + " 天，目前尚未开始累计"
        );
      else
        parts.push(
          "最近 " +
            p.days +
            " 个交易日" +
            (p.mode === "events" ? "新触发 " : "满足 ") +
            p.count +
            " / " +
            p.required +
            " 次"
        );
    }
    if (p.unknown) parts.push("其中 " + p.unknown + " 天数据不足");
    if (p.reset) parts.push(p.reset);
    return parts.map((s) => `<div>${text(s)}</div>`).join("");
  }
  function conditions(p, rows, reports, config, changedAtClose, order) {
    const rules = config?.item?.params?.rules || [];
    const items = rows.map((r) => {
      const matches = rules.filter(
        (x) => x.enabled && (r.ruleId ? x.id === r.ruleId : x.name === r.rule && x.time === r.time)
      );
      const rule = matches.length === 1 ? matches[0] : null;
      const step = r.progress;
      const phase = step?.total > 1 ? "第 " + step.step + " / " + step.total + " 步" : "";
      const settings =
        rule && Q.tradeInfo?.ruleWords ? text(Q.tradeInfo.ruleWords(rule, config.item.params)) : "";
      const explanation = `<div>${text(r.reason)}</div>`;
      const summarize =
        settings && step?.nextLabel && step.required != null && !r.met && step.scheduled && !step.unknown;
      return `<div class="pp-record">
        <div class="pp-event">${badge(r)}<b>${esc(r.rule)}</b><span>${phase}</span>${order(r.orderId)}</div>
        ${steps(r)}
        ${triggerLines(r, rule, p, changedAtClose)}
        ${summarize ? "" : explanation}
        ${settings ? `<details><summary>${summarize ? "判断依据与规则" : "规则设置"}</summary>${summarize ? explanation : ""}${settings}</details>` : ""}
      </div>`;
    });
    for (const report of reports) {
      const effects = (report.effects || []).filter((e) => e.symbol === p.symbol);
      if (!effects.length) continue;
      items.push(`<div class="pp-record"><b>风控 · ${esc(report.name)}</b>
        <div>${text(report.detail)}</div>${effects.map((e) => `<div>${text(e.reason)}</div>`).join("")}</div>`);
    }
    return items.join("") || '<div class="pp-none">当天没有针对该股的独立判断。</div>';
  }
  function next(plans, order) {
    if (!plans.length) return "";
    return `<div class="pp-orders">${plans
      .map((r) => {
        const known = /^\d{4}-/.test(r.when);
        const when = known ? date(r.when) : "下一交易日";
        const amount = buying(r) ? num(r.remaining) + " 元" : qty(r.remaining) + " 股";
        return `<div><div class="pp-event">${badge(r)}
        <b>${amount}</b>${when}${timing[r.time] || ""}${known ? "" : "，等待行情"} ${order(r.id)}</div>
        ${r.lastAttemptReason ? `<div>上次未完成 · ${text(r.lastAttemptReason)}</div>` : ""}
        ${r.conditional ? "等待换出成交，暂未预留买入资金。" : ""}
      </div>`;
      })
      .join("")}</div>`;
  }
  function events(trades, equity, order, day) {
    const rows = [
      ...equity.map((e) => ({
        day: e.day,
        content: `<div class="pp-event">${day(e.day, "positions")}<b>分红送转</b></div><div>${text(e.reason)}</div>`,
      })),
      ...trades.map((r) => ({
        day: r.day,
        content: `
        <div class="pp-event">${day(r.day)}${badge(r)}${timing[r.time] || ""}${order(r.id)}</div>
        <div>${qty(r.shares)} 股 × ${price(r.price)} 元 · 税费 ${num(r.fee || 0)} 元</div>
        <div>${buying(r) ? "实际支出" : "净到账"} <b>${num(r.amount)} 元</b> · 剩余 ${qty(r.remaining)} 股</div>
        <small>${text([r.rule, r.planReason || r.reason].filter(Boolean).join(" · "))}</small>`,
      })),
    ].sort((a, b) => b.day.localeCompare(a.day));
    return (
      rows.map((r) => `<div class="pp-record">${r.content}</div>`).join("") ||
      '<div class="pp-none">暂无本轮成交明细。</div>'
    );
  }

  Q.paperPosition = (host, { position, detail, config, cycle, onOrder, onDay, version }) => {
    const p = cycle?.end ? null : position;
    const symbol = cycle?.symbol || p?.symbol;
    const end = cycle?.end || detail?.day;
    const first = cycle?.first || p?.firstDay;
    if (!symbol || !end || !first || (!p && !cycle?.end)) {
      host.textContent = "缺少本轮持仓记录。";
      return () => host.replaceChildren();
    }
    const card = document.createElement("section");
    card.className = "pp-stock";
    const name = cycle?.name || p?.name || symbol;
    const subset = (rows) => rows?.filter((r) => r.symbol === symbol) || [];
    const inCycle = (r) => r.day >= first && r.day <= end;
    const trades = (cycle?.trades || subset(detail?.fills)).filter(inCycle);
    const equity = (cycle?.equity || subset(detail?.equity)).filter(inCycle);
    const chartDay = p?.missing && p.priceDay && p.priceDay < end ? p.priceDay : end;
    const plans = p ? subset(detail.plans) : [];
    const rows = p ? subset(detail.rows) : [];
    const order = (id) => (onOrder && id ? link("order", id, "委托跟踪") : "");
    const day = (d, tab = "fills") =>
      onDay
        ? `<button type="button" data-pp-day="${esc(d)}" data-pp-tab="${tab}">${date(d)}</button>`
        : date(d);
    const changedAtClose = trades.some((t) => t.day === end && t.time === "close");
    const panels = [
      ["本轮概况", () => next(plans, order) + amounts(p, cycle || p)],
      ...(p
        ? [["条件与风控", () => conditions(p, rows, detail.riskReports || [], config, changedAtClose, order)]]
        : []),
      ["成交与权益", () => events(trades, equity, order, day)],
    ];
    const note = [
      p?.missing ? "当日缺少有效收盘价，沿用" + (p.priceDay ? date(p.priceDay) : "最近") + "的估值。" : "",
      version && version !== Q.version
        ? "行情已经更新，图表使用当前本地行情，成交和持仓仍按原日结显示。"
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    card.innerHTML = `
      <div class="pp-head">
        <b>${esc(name)} · ${esc(symbol.slice(-6))}</b>
        <span>${cycle?.cycle ? "第 " + cycle.cycle + " 轮 · " : ""}${date(first)} 至 ${date(end)} · <span class="pp-duration">${cycle?.days ?? p?.days} 个交易日</span></span>
        <span>${p ? "本轮盈亏" : "已清仓 · 本轮净盈亏"} ${pnl(cycle?.pnl)} 元</span>
      </div>
      ${note ? `<div class="pp-note">${esc(note)}</div>` : ""}
      <div class="pp-split">
        <div class="pp-left">
          <div class="pp-price"><div class="pp-none">正在读取日线…</div></div>
          <div class="pp-legend"><span class="up">▲ 买入 / 加仓</span><span>▼ 减仓</span><span class="down">▼ 清仓</span>
          <span>切换复权不改变成交价</span></div>
        </div>
        <div class="pp-right">
          <div class="pp-switch" role="group" aria-label="持仓详情">
            ${panels.map(([name], i) => `<button type="button" data-panel="${i}">${name}</button>`).join("")}
          </div>
          <div class="pp-panel"></div>
        </div>
      </div>`;
    host.replaceChildren(card);
    const buttons = card.querySelectorAll("[data-panel]");
    const panel = card.querySelector(".pp-panel");
    function show(index) {
      for (const b of buttons) b.setAttribute("aria-pressed", b === buttons[index]);
      panel.innerHTML = panels[index][1]();
      panel.scrollTop = 0;
    }
    show(0);
    card.onclick = (e) => {
      const target = e.target.closest("button");
      if (!target) return;
      if (target.dataset.panel != null) show(Number(target.dataset.panel));
      if (target.dataset.ppOrder) onOrder(target.dataset.ppOrder);
      if (target.dataset.ppDay) onDay(target.dataset.ppDay, target.dataset.ppTab);
    };
    const chartHost = card.querySelector(".pp-price");
    const ctrl = new AbortController();
    let chart;
    async function prices() {
      const current = Q.version;
      try {
        const data = await Q.stockHistory(symbol, { day: chartDay, version: current }, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (
          data.day !== chartDay ||
          data.symbol !== symbol ||
          data.version !== current ||
          !data.bars?.length ||
          data.bars.some((b) => b.date > chartDay)
        )
          throw Error("缺少本轮对应日期的个股行情");
        const byDate = new Map(data.bars.map((b) => [b.date, { ...b }]));
        let missing = 0;
        for (const t of trades) {
          const bar = byDate.get(t.day);
          if (!bar) {
            missing++;
            continue;
          }
          (bar.tradeMarks ??= []).push({
            buy: buying(t),
            action: t.action,
            label: action[t.action],
            price: t.price,
          });
        }
        chart = Q.stockChart(chartHost, {
          bars: [...byDate.values()],
          name,
          code: symbol.slice(-6),
          indicator: "VOL",
          firstMark: first,
        });
        if (missing)
          card.querySelector(".pp-legend span:last-child").textContent =
            missing + " 笔缺少对应日线，请在成交与权益中查看。";
      } catch (error) {
        if (ctrl.signal.aborted) return;
        chartHost.innerHTML = `<div class="pp-none">${esc(error.message || "暂时无法读取日线")}<button type="button">重新加载</button></div>`;
        chartHost.querySelector("button").onclick = () => {
          chartHost.innerHTML = '<div class="pp-none">正在读取日线…</div>';
          prices();
        };
      }
    }
    prices();
    return () => {
      ctrl.abort();
      chart?.destroy();
      card.remove();
    };
  };
})();
