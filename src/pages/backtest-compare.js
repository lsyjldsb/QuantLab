(() => {
  "use strict";
  const Q = window.QL,
    { date, esc, num, icon, tone } = Q;
  const labels = { plan: "计划", fill: "成交", assets: "资产" };
  const action = { buy: "建仓", add: "加仓", sell: "清仓", reduce: "减仓", adjust: "调仓" };
  const time = { next: "开盘", intraday: "盘中估算", close: "收盘估算" };
  const signed = (n, d = 2) => (n == null ? "—" : (n > 0 ? "+" : "") + num(n, d));
  const safe = (v) => esc(v).replace(/\d{4}-\d{2}-\d{2}/g, date);
  const word = (r) => esc((r.name || "") + " " + r.symbol?.slice(-6));
  const qty = (v) => v.toLocaleString("zh-CN", { maximumFractionDigits: 4 });
  const ruleKey = (s) => [s.type, s.name, s.params];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const range = (r) => date(r.config.day) + " 至 " + date(r.timeline.at(-1).day);
  const timing = (r) =>
    [
      ...new Set(
        r.config.item.params.rules
          .filter((x) => x.enabled)
          .map((x) => (x.time === "close" ? "含当日收盘估算" : x.time === "next" ? "次日开盘" : time[x.time]))
      ),
    ].join("、");
  function conditions(a, b) {
    const pairs = [a, b];
    const { single } = Q.tradeInfo;
    const fixed = (r) => single.matches(r.config.item.params);
    const rows = [
      ["回测区间", range],
      ["初始资金", (r) => num(r.config.initial) + " 元"],
      ["选股策略", (r) => r.config.selector.name, (r) => ruleKey(r.config.selector)],
      ["交易策略", (r) => r.config.item.name, (r) => ruleKey(r.config.item)],
      [
        "风控规则",
        (r) => (fixed(r) ? single.riskName : r.config.risks.map((s) => s.name).join("、") || "未启用"),
        (r) => (fixed(r) ? single.risk : r.config.risks.map(ruleKey)),
      ],
      ["交易成本", (r) => (fixed(r) ? single.fees : Q.feeWords(r.config.fees))],
      ["成交方式", (r) => (r.config.lotSize === 100 ? "整手" : "按金额") + " · " + timing(r)],
      [
        "行情覆盖",
        (r) =>
          r.coverage
            ? date(r.coverage.day) + " 至 " + date(r.coverage.end) + " · " + num(r.coverage.stocks, 0) + " 只"
            : "无记录",
        (r) => [r.version, r.indexVersion, r.coverage],
      ],
    ];
    const differences = [],
      equal = [];
    function parameterHint(config, title) {
      const items =
        title === "选股策略"
          ? [config.selector]
          : title === "交易策略"
            ? [config.item]
            : title === "风控规则"
              ? config.risks
              : [];
      return items
        .map((item) => {
          const parts = Q.strategyInfo.overview(item).filter(Boolean);
          if (item.kind === "trade") {
            for (const rule of item.params.rules.filter((r) => r.enabled))
              parts.push(rule.name + " · " + Q.tradeInfo.ruleWords(rule, item.params));
            if (item.params.swap?.enabled) parts.push(Q.tradeInfo.swapWords(item.params.swap));
          }
          if (item.kind === "select") for (const c of item.params.conditions || []) parts.push(c.expr);
          if (item.params.action === "bands") parts.push(Q.bandDescription(item.params));
          return `<small>${esc(parts.join(" · "))}</small>`;
        })
        .join("");
    }
    for (const [title, show, key = show] of rows) {
      const changed = !same(key(a), key(b));
      const why =
        changed && show(a) === show(b) ? (title === "行情覆盖" ? "行情快照不同" : "同名，参数不同") : "";
      const row = `<div class="btc-condition"><b>${title}${why ? `<small>${why}</small>` : ""}</b>${pairs.map((r) => `<span>${esc(show(r))}${why ? parameterHint(r.config, title) : ""}</span>`).join("")}</div>`;
      (changed ? differences : equal).push(row);
    }
    return `<div class="btc-ids">${pairs
      .map(
        (
          r,
          i
        ) => `<button data-config="${i}"><b>${i ? "B" : "A"}</b><span><strong>${esc(r.name || r.note || r.config.item.name)}</strong>
     <small>${range(r)} · ${Q.runTime(r.completedAt)} 完成${r.interruption ? " · 已中断" : ""}</small></span>${icon("settings-2", 17)}</button>`
      )
      .join("")}</div>
     <div class="btc-conditions">
     ${differences.length ? differences.join("") : "<p>两次回测的设置和行情一致。</p>"}
     ${equal.length ? `<details><summary>查看相同条件（${equal.length} 项）</summary>${equal.join("")}</details>` : ""}</div>
     ${differences.length > 1 || a.version !== b.version ? '<p class="btc-alert">多项条件或行情快照不同，不能将结果差异归因于单条规则。</p>' : ""}`;
  }
  function metrics(a, b) {
    const rows = [
      ["净收益率", "returnPct", Q.backtestPct, " 个百分点"],
      ["期末资产", "assets", (n) => num(n)],
      ["净盈亏", "pnl", (n) => signed(n)],
      ["已平仓胜率", "winRate", (n) => (n == null ? "—" : num(n) + "%"), " 个百分点"],
      ["持股天数", "holdingDays", (n, r) => n + " / " + r.totalDays, " 天"],
      ["累计税费", "fees", (n) => num(n)],
    ];
    return `<table><thead><tr><th>指标</th><th>A</th><th>B</th><th>B − A</th></tr></thead><tbody>${rows
      .map(([label, k, format, suffix]) => {
        const x = a[k],
          y = b[k],
          change = x == null || y == null ? null : y - x;
        const digits =
          k === "holdingDays"
            ? 0
            : change && Math.abs(change) < 0.01
              ? Math.min(10, Math.ceil(-Math.log10(Math.abs(change))))
              : 2;
        return `<tr><th>${label}</th>${[a, b].map((s) => `<td class="${["returnPct", "pnl", "assets"].includes(k) ? tone(s.pnl) : ""}">${format(s[k], s)}</td>`).join("")}<td>${signed(change, digits)}${change == null ? "" : suffix || ""}</td></tr>`;
      })
      .join("")}</tbody></table>`;
  }
  function milestones(first) {
    const cards = Object.entries(labels).map(([key, label]) => {
      const f = first[key];
      const note = !f
        ? "区间内无差异"
        : key === "plan"
          ? [
              f.buy ? "获准买入 " + signed(f.buy) + " 元" : "",
              f.sell ? "计划卖出 " + signed(f.sell) + " 元" : "",
            ]
              .filter(Boolean)
              .join(" · ") || "查看股票、金额和执行时点"
          : key === "fill"
            ? "查看成交和未成交明细"
            : "现金 " + signed(f.cash) + " · 市值 " + signed(f.market) + " · 总资产 " + signed(f.assets);
      return `<button data-diff="${key}" ${f ? "" : "disabled"}><span>首次${label}差异</span>
         <strong>${f ? date(f.day) : "无"}</strong><small>${note}</small></button>`;
    });
    return `<div class="btc-first">${cards.join("")}</div>
       ${first.plan && !first.fill ? '<p class="btc-only">计划已不同，区间内尚未造成成交差异。</p>' : ""}`;
  }

  function evidence(d, key) {
    const rows = [];
    if (key === "plan") {
      for (const r of d.rows)
        if (r.requested || r.allowed || r.limited) {
          const values = [
            Math.abs(r.requested || 0),
            Math.abs(r.limited ?? r.allowed ?? 0),
            Math.abs(r.allowed || 0),
          ];
          rows.push({
            r,
            values,
            desc: `原计划 ${num(values[0])} → 限额后 ${num(values[1])} → 获准 <b>${num(values[2])}</b> 元`,
            reason: [r.rule, r.reason].filter(Boolean).join(" · "),
          });
        }
      const explained = new Set(d.rows.map((x) => x.orderId));
      for (const r of d.plans)
        if (r.signalDay !== d.day || !explained.has(r.id)) {
          rows.push({
            r,
            values: [r.when, r.remaining],
            desc: `待执行 ${qty(r.remaining)} ${r.buy ? "元" : "股"} · ${safe(r.when)}`,
            reason: r.reason,
          });
        }
    } else if (key === "fill") {
      for (const r of d.fills)
        rows.push({
          r,
          values: [r.price, r.shares, r.fee, r.amount],
          desc: `${qty(r.shares)} 股 × ${qty(r.price)} 元 · 税费 ${num(r.fee)} 元 · ${r.buy ? "支出" : "到账"} ${num(r.amount)} 元`,
          reason: r.planReason || r.reason,
        });
      for (const r of d.closed)
        if (r.status !== "filled")
          rows.push({
            r,
            values: [r.status, r.released],
            desc: `${r.status === "expired" ? "已到期" : r.status === "reduced" ? "缩减余单" : "已撤余单"} · 释放 ${qty(r.released || 0)} ${r.buy ? "元" : "股"}`,
            reason: r.reason,
          });
      for (const r of d.plans)
        if (r.lastAttemptDay === d.day)
          rows.push({
            r,
            values: [r.remaining],
            desc: "尚余 " + qty(r.remaining) + (r.buy ? " 元" : " 股"),
            reason: r.lastAttemptReason,
          });
    } else {
      for (const r of d.positions)
        rows.push({
          r,
          values: [r.shares, r.marketValue],
          desc: `${qty(r.shares)} 股 · 市值 ${num(r.marketValue)} 元 · 浮盈亏 ${signed(r.floating)} 元`,
        });
    }
    const map = new Map();
    for (const row of rows) {
      const { symbol, action, time } = row.r;
      const prefix = [symbol, action, time].join("/");
      let i = 0;
      while (map.has(prefix + i)) i++;
      map.set(prefix + i, row);
    }
    return map;
  }

  function daily(host, days, key) {
    const per = days.map((d) => evidence(d, key));
    const keys = Array.from(new Set(per.flatMap((map) => [...map.keys()])));
    const diff = (k) => !same(per[0].get(k)?.values, per[1].get(k)?.values);
    keys.sort((x, y) => Number(diff(y)) - Number(diff(x)));
    function cell(entry) {
      if (!entry) return '<span class="muted">无对应记录</span>';
      const { r, desc, reason } = entry;
      return `<strong>${word(r)} ${action[r.action] || ""}</strong> ${r.time ? `<small>${key === "plan" && r.time === "next" ? "次日开盘" : time[r.time] || ""}</small>` : ""}
        <p>${desc}</p>${reason ? `<small>${safe(reason)}</small>` : ""}`;
    }
    host.innerHTML = `<div class="btc-account">${days
      .map(
        (d, i) => `<div><b>${i ? "B" : "A"}　总资产 ${num(d.assets)}</b>
     <p>现金 ${num(d.cash)} · 持仓 ${num(d.marketValue)} · 预留 ${num(d.reserved)}</p>
     <p>可用 ${num(d.available)} · 税费累计 ${num(d.fees)}</p>
     ${key === "plan" ? `<p>获准买入 ${num(d.summary.allowed)} 元 · 计划卖出 ${num(d.summary.sell)} 元</p>` : ""}</div>`
      )
      .join("")}</div>
     <div class="btc-evidence"></div><button class="btr-link" data-more>继续查看</button>`;
    const list = host.querySelector(".btc-evidence"),
      more = host.querySelector("[data-more]");
    let at = 0;
    function next() {
      list.insertAdjacentHTML(
        "beforeend",
        keys
          .slice(at, at + 30)
          .map(
            (k) =>
              `<div class="btc-line ${diff(k) ? "different" : ""}">${per.map((m) => `<div>${cell(m.get(k))}</div>`).join("")}</div>`
          )
          .join("")
      );
      at += 30;
      more.hidden = at >= keys.length;
    }
    more.onclick = next;
    next();
    if (!keys.length) list.innerHTML = '<p class="btr-message">当日两组均无对应记录</p>';
  }

  Q.compareRuns = async (left, right) => {
    const dialog = Q.modal("回测对比", '<div class="btc">正在对齐两次回测…</div>', { width: 1140 });
    const root = dialog.querySelector(".btc"),
      $ = (s) => root.querySelector(s);
    try {
      const { a, b, first, differences, sameDates } = await Q.intervalCompare(left, right);
      if (!dialog.open) return;
      const pair = [a, b],
        rightDays = new Map(b.timeline.map((t) => [t.day, t]));
      const overlap = a.timeline.filter((t) => rightDays.has(t.day));
      const dates = overlap.map((t) => t.day);
      const partial = a.interruption || b.interruption;
      const warning = partial
        ? "有回测中断，只展示已核对区间的数据。"
        : sameDates
          ? ""
          : "交易区间或日期不一致。请按相同区间重跑后再分析首次差异。";
      root.innerHTML = `${conditions(a, b)}
       ${warning ? `<p class="btc-alert">${warning}${dates.length ? "下方可逐日查看重叠时段。" : "两次回测没有重叠交易日。"}</p>` : ""}
       <div class="btc-main"><div class="btc-metrics">${metrics(a.summary, b.summary)}</div>
       ${
         dates.length
           ? `<div class="btr-graph"><h3>累计收益率${sameDates ? "" : " · 重叠时段，各自按原本金计算"}</h3>
       <div class="btr-legend"></div><div class="btr-plot"><svg width="100%" height="100%"></svg><div class="btr-tip" hidden></div></div></div>`
           : ""
       }</div>
       ${sameDates ? milestones(first) : ""}
       ${
         dates.length
           ? `<div class="btc-date row"><h3>并排复盘</h3>
        <button class="btn sm" data-prev aria-label="上一交易日">${icon("chevron-left")}</button>
        <select aria-label="对比日期">${dates.map((day) => `<option value="${day}">${date(day)}</option>`).join("")}</select>
        <button class="btn sm" data-next aria-label="下一交易日">${icon("chevron-right")}</button>
        <div class="row">${Object.entries(labels)
          .map(([k, v]) => `<button class="btn sm" data-view="${k}">${v}</button>`)
          .join("")}</div>
        <small>金额单位为元，差额按 B − A 计算</small>
       </div><div class="btc-day"></div>`
           : ""
       }`;
      for (const btn of root.querySelectorAll("[data-config]"))
        btn.onclick = () => Q.intervalConfig(pair[+btn.dataset.config]);
      if (!dates.length) return;
      const data = [overlap, dates.map((day) => rightDays.get(day))];
      const before = pair.map((r) => r.timeline.findLast((t) => t.day < dates[0]));
      const chart = Q.intervalPlot(
        $(".btr-graph"),
        data.map((list, i) => ({
          name: i ? "方案 B" : "方案 A",
          color: i ? "#ed8a2e" : "#3165ed",
          basis: "按各自初始资金计算",
          values: [before[i]?.returnPct ?? 0, ...list.map((d) => d.returnPct)],
          assets: [before[i]?.assets ?? pair[i].config.initial, ...list.map((d) => d.assets)],
        })),
        overlap,
        a.config.initial,
        (i) => show(i, view, true),
        true,
        before.some(Boolean) ? "重叠前" : "期初 0%"
      );
      let index = 0,
        view = "plan",
        revision = 0,
        records;
      dialog.addEventListener(
        "close",
        () => {
          revision++;
          chart.destroy();
        },
        { once: true }
      );
      const select = $(".btc-date select"),
        body = $(".btc-day");
      async function show(i, key, scroll) {
        if (i < 0 || i >= dates.length) return;
        if (i !== index) records = null;
        index = i;
        view = key;
        select.selectedIndex = i;
        chart.select(i);
        $("[data-prev]").disabled = i === 0;
        $("[data-next]").disabled = i === dates.length - 1;
        for (const btn of root.querySelectorAll("[data-view]"))
          btn.classList.toggle("primary", btn.dataset.view === key);
        const token = ++revision;
        if (scroll) $(".btc-date").scrollIntoView({ block: "start" });
        try {
          if (!records) {
            body.textContent = "正在读取当天记录…";
            const loaded = await Promise.all(pair.map((r) => Q.intervalDay(r.id, dates[i])));
            if (token !== revision) return;
            records = loaded;
          }
          daily(body, records, key);
        } catch (e) {
          if (token === revision) body.textContent = e.message;
        }
      }
      select.onchange = () => show(select.selectedIndex, view);
      $("[data-prev]").onclick = () => show(index - 1, view);
      $("[data-next]").onclick = () => show(index + 1, view);
      for (const btn of root.querySelectorAll("[data-view]"))
        btn.onclick = () => show(index, btn.dataset.view);
      for (const btn of root.querySelectorAll("[data-diff]"))
        btn.onclick = () => show(dates.indexOf(first[btn.dataset.diff].day), btn.dataset.diff, true);
      const initial = differences[0];
      show(initial ? dates.indexOf(initial.day) : dates.length - 1, initial?.changed[0] || "assets");
    } catch (e) {
      root.textContent = e.message;
    }
  };
})();
