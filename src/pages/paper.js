(() => {
  "use strict";
  const Q = window.QL;
  const { esc, icon, num, date, tone } = Q;

  const signed = (n) => (n > 0 ? "+" : "") + num(n);
  const rate = (n) => (n > 0 ? "+" : "") + num(n, n && Math.abs(n) < 0.01 ? 4 : 2) + "%";
  const money = (n) => `<span class="${tone(n)}">${signed(n)}</span>`;

  function breakdown(d) {
    const f = d.cashFlow;
    const cent = (n) => Math.round(n * 100);
    const sum = (rows, key) => rows.reduce((s, r) => s + cent(r[key] || 0), 0);
    const reserved = d.plans.filter((r) => r.buy && !r.conditional);
    const released = d.closed.filter((r) => r.buy && r.released > 0);
    const equity = d.equity || [];
    const checks = [
      [
        "买入支出",
        sum(
          d.fills.filter((r) => r.buy),
          "amount"
        ),
        f.spent,
      ],
      [
        "卖出到账",
        sum(
          d.fills.filter((r) => !r.buy),
          "amount"
        ),
        f.proceeds,
      ],
      ["分红", sum(equity, "cash"), f.dividends || 0],
      ["释放预留", sum(released, "released"), f.released],
      ["现金余额", cent(f.cash) + cent(f.proceeds) + cent(f.dividends || 0) - cent(f.spent), d.cash],
      ["预留变动", cent(f.reserved) + cent(f.allocated) - cent(f.spent) - cent(f.released), d.reserved],
      ["待买预留", sum(reserved, "remaining"), d.reserved],
      ["持仓市值", sum(d.positions, "marketValue"), d.marketValue],
      ["可用金额", cent(d.cash) - cent(d.reserved), d.available],
      ["总资产", cent(d.cash) + cent(d.marketValue), d.assets],
      ["累计盈亏", cent(d.realized) + cent(d.floating), d.pnl],
    ];
    const errors = checks.filter(([, calc, record]) => calc !== cent(record));
    const item = (r, label, amount) =>
      `<div class="between pr-item"><span>${esc(r.name)} · ${label}</span><b>${num(amount)} 元</b></div>`;
    const group = (title, rows) =>
      `<section><h3>${title}</h3>${rows.map(([k, v]) => `<div class="between"><span>${k}</span><b>${num(v)}</b></div>`).join("")}</section>`;
    return Q.modal(
      "资金核对 · " + date(d.day),
      `<div class="paper-ledger stack">
        <div class="pr-reconcile${errors.length ? " problem" : ""}">${errors.length ? errors.map(([title, calc, record]) => `${title}不一致，明细合计 ${num(calc / 100)} 元，日结 ${num(record)} 元`).join("<br>") : "现金、预留、持仓与账户盈亏核对一致"}</div>
        ${group("现金余额（元）", [
          ["期初现金", f.cash],
          ["＋ 卖出净到账", f.proceeds],
          ["＋ 分红", f.dividends || 0],
          ["− 买入支出", f.spent],
          ["期末现金", d.cash],
        ])}
        ${group("待买预留（元）", [
          ["期初预留", f.reserved],
          ["＋ 新增预留", f.allocated],
          ["− 买入支出", f.spent],
          ["− 未用金额释放", f.released],
          ["期末预留", d.reserved],
        ])}
        ${group("账户资产（元）", [
          ["现金余额 − 待买预留 ＝ 可用金额", d.available],
          ["持仓市值", d.marketValue],
          ["现金余额 ＋ 持仓市值 ＝ 总资产", d.assets],
        ])}
        ${equity.length ? `<details open><summary>当日分红送转 · ${equity.length} 笔</summary>${equity.map((r) => `<p>${esc(r.reason)}</p>`).join("")}</details>` : ""}
        ${d.fills.length ? `<details><summary>当日成交 · 税费合计 ${num(sum(d.fills, "fee") / 100)} 元</summary>${d.fills.map((r) => item(r, r.buy ? "买入支出" : "卖出净到账", r.amount)).join("")}</details>` : ""}
        ${reserved.length || released.length ? `<details><summary>查看待买预留与释放明细</summary>${reserved.map((r) => item(r, "仍在预留", r.remaining)).join("")}${released.map((r) => item(r, esc(r.reason), r.released)).join("")}</details>` : ""}
      <small class="muted">预留资金仍计入总资产。成交金额中的税费已计入支出或净到账，分红已计入现金。</small></div>`,
      { width: 510 }
    );
  }

  function emptyPlan(d) {
    const holding = d.positions.length ? "继续持有" : "空仓";
    const blocked = d.rows.filter(
      (r) => r.time === "next" && ["buy", "add"].includes(r.action) && r.requested > 0 && !r.allowed
    );
    if (blocked.length) {
      const pause = d.riskReports.find(
        (r) =>
          r.active &&
          r.action === "pause" &&
          r.effects?.some(
            (effect) => effect.after === 0 && blocked.some((row) => row.symbol === effect.symbol)
          )
      );
      if (pause) return holding + " · " + esc(pause.detail);
      return holding + " · " + blocked.length + " 笔买入计划未获准";
    }
    if (d.selected === 0) return holding + " · 当日没有股票入选";
    return holding + "，暂无待执行委托";
  }
  Q.runMetrics = (d) => {
    const percent = d.assets > 0 ? num((d.marketValue / d.assets) * 100) + "%" : "—";
    const metric = (label, value, hint, cls = "") =>
      `<div><span>${label}</span><strong class="${cls}">${value}</strong><small>${hint}</small></div>`;
    const dayBase = d.assets - d.dailyPnl;
    return `<div class="paper-metrics">
          ${metric("总资产（元）", num(d.assets), "累计收益率 " + `<span class="${tone(d.pnl)}">${rate(d.returnPct)}</span>`, d.pnl ? tone(d.pnl) : "")}
          ${metric("持仓市值", num(d.marketValue), "总仓位 " + percent)}
          ${metric("可用金额", num(d.available), "现金余额 " + num(d.cash))}
          ${metric("当日盈亏", signed(d.dailyPnl), "当日收益率 " + (dayBase > 0 ? rate((100 * d.dailyPnl) / dayBase) : "—"), tone(d.dailyPnl))}
          ${metric("总浮动盈亏", signed(d.floating), "已实现盈亏 " + money(d.realized), tone(d.floating))}
        </div>`;
  };
  function overview(d, s) {
    const buys = new Set(),
      sells = new Set();
    for (const p of d.plans) (p.buy || ["buy", "add"].includes(p.action) ? buys : sells).add(p.symbol);
    const planned = buys.size + sells.size;
    const plan = planned
      ? `<span>待买 <b>${buys.size}</b> 只</span><span>待卖 <b>${sells.size}</b> 只</span><span>已预留 ${num(d.reserved)} 元</span>`
      : `<span>${emptyPlan(d)}</span>`;
    return `<section class="card paper-assets">
        ${Q.runMetrics(d)}
        <div class="paper-sub">
          <span>累计盈亏 ${money(d.pnl)}</span><span>实际持股 ${s.holdingDays} / ${s.totalDays} 个交易日</span>
          <span>累计手续费 ${num(s.fees)}</span>
          ${d.warning ? `<button class="paper-link" data-warning>${icon("circle-alert", 14)}${d.positions.some((p) => p.missing) ? "持仓缺价，查看估值说明" : "当日数据说明"}</button>` : ""}
          <button class="paper-link" data-funds>${icon("coins", 15)}资金核对</button>
        </div>
        <button class="paper-plan" data-open-tab="${planned ? "plans" : "rules"}">
          <b>${icon("calendar-clock", 17)}下一交易日计划</b>
          <span class="paper-plan-count">${plan}</span>
          <span>${planned ? "查看计划" : "查看当日判断"}${icon("chevron-right", 15)}</span>
        </button>
      </section>
      <div class="paper-details"></div>`;
  }

  Q.runInfo = (detail, host) => {
    let dialog;
    host.querySelector("[data-funds]").onclick = () => (dialog = breakdown(detail));
    if (detail.warning)
      host.querySelector("[data-warning]").onclick = () => {
        dialog = Q.modal(
          "当日数据说明 · " + date(detail.day),
          '<p class="paper-hint">' + esc(detail.warning).replace(/\d{4}-\d{2}-\d{2}/g, date) + "</p>"
        );
      };
    return () => dialog?.close();
  };
  Q.runOverview = overview;
})();
