(() => {
  "use strict";
  const Q = window.QL;
  const { esc, icon, num, pct, date, tone } = Q;
  const int = (v) => num(v, 0);
  const amount = (v) =>
    v == null
      ? "—"
      : v >= 1e12
        ? num(v / 1e12, 4) + " 万亿元"
        : v >= 1e8
          ? num(v / 1e8) + " 亿元"
          : num(v / 1e4) + " 万元";
  const signed = (v) => (v > 0 ? "+" : "") + num(v);
  const share = (m) => (m?.total ? (m.up / m.total) * 100 : null);
  const mood = (value) => (value == null ? "" : value < 35 ? "偏弱" : value > 65 ? "偏强" : "中性");
  const delta = (v, p, format) => {
    if (v == null || p == null) return "";
    const d = v - p;
    return `<small class="muted">较前日 <span class="${tone(d)}">${!d ? "持平" : (d > 0 ? "增加 " : "减少 ") + format(Math.abs(d))}</span></small>`;
  };
  const help = (
    label,
    text
  ) => `<button class="qlm-hint" aria-label="${esc(label)}，${esc(text)}" type="button">
    ${icon("info", 14)}<span role="tooltip">${esc(text)}</span></button>`;
  const tabs = (items, key, selected) =>
    items
      .map(
        ([id, label]) =>
          `<button data-${key}="${id}" aria-pressed="${id === selected}" class="${id === selected ? "active" : ""}">${label}</button>`
      )
      .join("");
  const retry = (key) => `<button class="qlm-link" data-retry="${key}">重试</button>`;

  function cards(host, indices, dates, selected) {
    const sparks = indices.map((index) => Q.marketPlot.spark(index, dates));
    host.innerHTML = indices
      .map(
        (s, i) => `
      <button class="card bench" data-index="${s.code}" aria-pressed="${selected === i}" title="查看${s.name}行情">
        <span class="bench-head"><b>${s.name}</b><small>${s.code}</small></span>
        <span class="bench-fig"><strong>—</strong><span></span></span>${sparks[i].svg}
      </button>`
      )
      .join("");
    const buttons = [...host.children];
    return (day, at) => {
      indices.forEach((s, i) => {
        const bar = s.rows.get(day),
          b = buttons[i];
        const fig = b.querySelector(".bench-fig");
        b.className = "card bench " + tone(bar?.change);
        fig.firstElementChild.textContent = num(bar?.close);
        fig.lastElementChild.textContent = bar ? signed(bar.diff) + "　" + pct(bar.change) : "当日无数据";
        const circle = b.querySelector("circle");
        if (!circle) return;
        const point = sparks[i].points[at];
        circle.setAttribute("visibility", point ? "visible" : "hidden");
        if (point) {
          circle.setAttribute("cx", point[0]);
          circle.setAttribute("cy", point[1]);
        }
      });
    };
  }

  function metrics(m, prev, area, day, message, failed) {
    const rate = share(m),
      state = mood(rate);
    const missing = m?.missingBoards || [];
    const cover = !m?.covered || !missing.length ? "" : " · 未含" + missing.join("、");
    const scopeText = esc(area + cover);
    const heading = `<div class="between"><h2>市场情绪</h2><small class="muted">${date(day)}</small></div>
      ${
        m?.covered
          ? `<button class="qlm-coverage" data-coverage aria-label="统计范围和数据覆盖详情">
        ${scopeText} · 可比 ${int(m.total)} 只 ${icon("chevron-right", 13)}</button>`
          : `<small class="muted">${scopeText}</small>`
      }`;
    if (!m?.covered)
      return (
        heading +
        `<div class="empty-block">${esc(message || "暂无个股行情")}${failed ? retry("stats") : ""}</div>`
      );
    const hint = help("上涨占比", "上涨家数除以可比股票数。低于 35% 为偏弱，高于 65% 为偏强，其余为中性。");
    return (
      heading +
      `
      <div class="qlm-share row">
        <strong>${rate == null ? "—" : num(rate) + "%"}</strong>
        <span>上涨占比 ${hint}</span>
        ${state ? `<b class="${state === "偏弱" ? "down" : state === "偏强" ? "up" : "muted"}">${state}</b>` : ""}
      </div>
      <div class="qlm-change">${rate == null ? '<small class="muted">暂无可比数据</small>' : delta(rate, share(prev), (v) => num(v) + " 个百分点")}</div>
      <div class="qlm-distribution" aria-hidden="true">${
        m.total
          ? ["up", "flat", "down"]
              .map((field) => `<i class="${field}" style="width:${(100 * m[field]) / m.total}%"></i>`)
              .join("")
          : ""
      }</div>
      <div class="qlm-split between">
        <span>上涨 <b class="up">${int(m.up)}</b></span>
        <span>平盘 <b class="muted">${int(m.flat)}</b></span>
        <span>下跌 <b class="down">${int(m.down)}</b></span>
      </div>
      <div class="qlm-limits">
        <div>涨停 ${help("涨停", "收盘价等于当日涨停价才计入。有效限价覆盖 " + int(m.limitCount) + " 只。")} <b class="up">${int(m.limitUp)}</b></div>
        <div>跌停 ${help("跌停", "收盘价等于当日跌停价才计入。有效限价覆盖 " + int(m.limitCount) + " 只。")} <b class="down">${int(m.limitDown)}</b></div>
      </div>
      <div class="qlm-cash between"><span>市场成交额 ${help("市场成交额", "范围内有成交且成交额有效的股票合计，覆盖 " + int(m.amountCount) + " 只。")}</span>
        <b>${amount(m.amount)}</b></div>
      <div class="qlm-change">${delta(m.amount, prev?.amount, amount)}</div>`
    );
  }

  function coverage(m, area) {
    const items = [
      ["当日有行情记录", m.covered],
      ["停牌或无成交", m.inactive],
      ["收盘价无效", m.noPrice],
      ["缺少可靠可比前收", m.noReference],
      ["涨跌分布可比股票", m.total],
      ["有效涨跌停价", m.limitCount],
      ["有效成交额", m.amountCount],
    ];
    Q.modal(
      "统计范围与数据覆盖",
      `<div class="stack">
      <div class="between"><b>${esc(area)}</b><span class="muted">${date(m.date)}</span></div>
      ${m.missingBoards.length ? `<span class="muted">本地未覆盖${esc(m.missingBoards.join("、"))}。</span>` : ""}
      <div class="qlm-sample">${items.map(([name, v]) => `<div class="between"><span>${name}</span><b>${int(v)} 只</b></div>`).join("")}</div>
      <small class="muted">按收盘价与可比前收价比较涨跌。缺少可比前收时，按相邻交易日的复权因子换算，无法可靠换算的股票不计入涨跌分布。成交额、涨跌停分别按有效数据统计。</small>
    </div>`,
      { width: 450 }
    );
  }

  function groups(host, m, kind, order, message) {
    const sectors = host.querySelector("[data-kind=sector]");
    sectors.disabled = !m?.sectors.length;
    const current = sectors.disabled ? "board" : kind;
    for (const button of host.querySelectorAll("[data-kind]")) {
      button.classList.toggle("active", button.dataset.kind === current);
      button.setAttribute("aria-pressed", button.dataset.kind === current);
    }
    const list = (current === "sector" ? m?.sectors : m?.boards) ?? [];
    const sorted = [...list].sort(
      (a, b) => order * (a.mean - b.mean) || a.name.localeCompare(b.name, "zh-CN")
    );
    const head = host.querySelector(".qlm-columns");
    head.firstElementChild.textContent = current === "board" ? "板块" : "行业";
    const sort = head.querySelector("[data-sort]");
    sort.innerHTML = "平均涨跌幅 " + (order < 0 ? "↓" : "↑");
    sort.title = order < 0 ? "切换到跌幅优先" : "切换到涨幅优先";
    head.hidden = !list.length;
    host.querySelector(".qlm-list").innerHTML =
      sorted
        .map(
          (g, i) => `
      <button class="qlm-group" data-group="${i}" title="查看${esc(g.name)}的股票">
        <span>${esc(g.name)}</span>
        <b class="${tone(g.mean)}">${pct(g.mean)}</b>
        <span>${int(g.up)} / ${int(g.total)}</span>${icon("chevron-right", 14)}
      </button>`
        )
        .join("") || `<div class="empty-block">${esc(message || "暂无可比数据")}</div>`;
    const sectorCount = m?.sectors.reduce((sum, g) => sum + g.total, 0) || 0;
    host.querySelector(".qlm-source").textContent =
      sectors.disabled && m?.total
        ? "当日缺少行业分类，仅展示板块"
        : current === "sector" && sectorCount < m.total
          ? "行业分类覆盖 " + int(sectorCount) + " / " + int(m.total) + " 只可比股票"
          : "";
    return { kind: current, sorted };
  }

  Q.marketView = { int, delta, share, mood, help, tabs, retry, cards, metrics, coverage, groups };
})();
