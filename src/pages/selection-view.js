(() => {
  "use strict";
  const Q = window.QL;
  const { esc, icon, num, pct, tone, date } = Q;
  const symbol = (s) => s.market + s.code;
  const amount = (n) => (!Number.isFinite(n) ? "—" : n >= 1e8 ? num(n / 1e8) + "亿" : num(n / 1e4) + "万");
  const volume = (n) =>
    !Number.isFinite(n) ? "—" : n >= 1e6 ? num(n / 1e6) + " 万手" : num(n / 100, 0) + " 手";
  const withUnit = (v, unit) => (Number.isFinite(v) ? num(v) + unit : "—");
  const glyph = ({ type }) =>
    ({
      macd: "chart-spline",
      liquid: "chart-column",
      bottom: "chart-candlestick",
      strength: "gauge",
      trend: "trending-up",
    })[type] || "layers";
  const output = (s) =>
    s.ranking ? (s.scoring ? "排名 + 评分" : "仅排名") : s.scoring ? "仅评分" : "仅筛选";

  function picker(parent, items, active, choose) {
    parent.innerHTML = `<div class="pick-find">
        ${icon("search", 17)}<input type="search" aria-label="搜索选股策略" placeholder="搜索策略名称或备注" autocomplete="off">
      </div><div class="pick-options"></div>`;
    const input = parent.querySelector("input");
    const list = parent.querySelector(".pick-options");
    function draw() {
      const term = input.value.trim().toLowerCase();
      list.innerHTML =
        items
          .filter((s) => [s.name, s.description].join(" ").toLowerCase().includes(term))
          .map(
            (s) => `<button data-choice="${esc(s.id)}" aria-pressed="${active === s.id}">
          <span class="strategy-symbol sym-${esc(s.type)}">${icon(glyph(s), 21)}</span>
          <span class="pick-description"><span><b>${esc(s.name)}</b><small class="output-label">${output(s)}</small></span>
            <span>${esc(s.description)}</span>
            <small>${esc(s.scope)}${s.params.minScore || (s.params.scoring === "formula" && s.params.minScore === 0) ? " · 最低 " + esc(s.params.minScore) + " 分" : ""}</small>
          </span>
          ${active === s.id ? icon("circle-check", 19) : icon("chevron-right", 17)}
        </button>`
          )
          .join("") || '<div class="empty-block">没有匹配的选股策略</div>';
    }
    input.oninput = draw;
    input.onkeydown = (e) => {
      if (e.key === "Escape" && input.closest("dialog")) {
        e.preventDefault();
        input.closest("dialog").close();
      }
      if (e.key === "Enter" && !e.isComposing) list.querySelector("button")?.click();
    };
    list.onclick = (e) => {
      const id = e.target.closest("[data-choice]")?.dataset.choice;
      if (id) choose(items.find((s) => s.id === id));
    };
    draw();
    return input;
  }
  // 表格和导出共用列定义，避免把当前行号当成名次。
  function columns(s) {
    return [
      ...(s.ranking ? [{ key: "rank", label: "排名", read: (r) => r.rank }] : []),
      { key: "name", label: "股票", read: (r) => r.name },
      { key: "close", label: "收盘价", read: (r) => r.bar.close, format: num },
      {
        key: "pct",
        label: "涨跌幅",
        csv: "涨跌幅(%)",
        export: (r) => r.bar.pct?.toFixed(4),
        read: (r) => r.bar.pct,
        format: pct,
      },
      { key: "amount", label: "成交额", csv: "成交额(元)", read: (r) => r.bar.amount, format: amount },
      ...(s.scoring ? [{ key: "score", label: "评分", read: (r) => r.score, format: num }] : []),
      ...(s.columns || []).map((c) => ({
        ...c,
        read: (r) => r.metrics?.[c.key],
        format: (n) => (n == null ? "—" : num(n, c.precision ?? 2) + (c.unit || "")),
      })),
    ];
  }
  function sorted(rows, order) {
    if (!order) return rows;
    const { read, dir } = order;
    return rows.slice().sort((a, b) => {
      const x = read(a),
        y = read(b);
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return dir * (typeof x === "string" ? x.localeCompare(y, "zh-CN") : x - y);
    });
  }
  function header(cols, order) {
    return cols
      .map(({ key, label }) => {
        const dir = order?.key === key ? order.dir : 0;
        return `<th class="c-${esc(key)}" aria-sort="${!dir ? "none" : dir === 1 ? "ascending" : "descending"}">
        <button data-sort="${esc(key)}">${esc(label)}${icon(!dir ? "chevrons-up-down" : dir === 1 ? "arrow-up" : "arrow-down", 12)}</button>
        </th>`;
      })
      .join("");
  }
  function rowHTML(row, cols, current) {
    const key = symbol(row);
    return `<tr data-pick="${esc(key)}" aria-selected="${current === key}">
      ${cols
        .map((col) => {
          const { key, read, format } = col;
          const n = read(row);
          if (key === "name")
            return `<td class="c-name"><button tabindex="${current === symbol(row) ? 0 : -1}" title="${esc(row.name)}">
          <b>${esc(n || "—")}</b><small>${esc(row.code)}</small></button></td>`;
          const color = ["pct", "close"].includes(key) ? tone(row.bar.pct) : "";
          const text = n == null ? "—" : format ? format(n) : n;
          return `<td class="c-${esc(key)} ${color}" ${n == null ? 'title="缺少该项数据"' : ""}>${esc(text)}</td>`;
        })
        .join("")}</tr>`;
  }
  function csv(data, strategy, rows, cols) {
    const cell = (v) => {
      // 防止电子表格将自定义名称识别为公式。
      const safe = typeof v === "string" && /^\s*[=+@-]/.test(v) ? "'" + v : String(v ?? "");
      return '"' + safe.replaceAll('"', '""') + '"';
    };
    const lines = [
      ["日期", "策略", "市场", "代码", ...cols.map((c) => c.csv || c.label)],
      ...rows.map((r) => [
        data.day,
        strategy.name,
        r.market,
        r.code,
        ...cols.map((c) => (c.export ? c.export(r) : c.read(r))),
      ]),
    ];
    return "\uFEFF" + lines.map((line) => line.map(cell).join(",")).join("\r\n");
  }
  function stats(r) {
    const b = r.bar;
    const delta = b.prevClose == null ? null : b.close - b.prevClose;
    const amplitude =
      b.prevClose && b.high != null && b.low != null ? ((b.high - b.low) / b.prevClose) * 100 : null;
    const fields = [
      ["今开", num(b.open), b.open - b.prevClose],
      ["最高", num(b.high), b.high - b.prevClose],
      ["最低", num(b.low), b.low - b.prevClose],
      ["昨收", num(b.prevClose)],
      ["成交量", volume(b.volume)],
      ["成交额", amount(b.amount) + (b.amount == null ? "" : "元")],
      ["换手率", withUnit(b.turn, "%")],
      ["振幅", withUnit(amplitude, "%")],
    ];
    return `<div class="between quote-heading">
        <div><div class="row quote-title"><h2>${esc(r.name || "—")}</h2><b>${esc(r.code)}</b>
          <small>${esc(r.board || "—")} · ${r.sector ? esc(r.sector) : '<span title="本地行情未提供行业">行业 —</span>'}</small></div>
          <small>${date(b.date)} 收盘 · 不复权</small></div>
        <div class="quote-value ${tone(delta)}"><strong>${num(b.close)}</strong>
          <span>${delta > 0 ? "+" : ""}${num(delta)}</span><span>${pct(b.pct)}</span></div>
      </div>
      <div class="quote-fields">${fields
        .map(
          ([label, v, d]) => `<div>
        <small>${label}</small><b class="${d == null ? "" : tone(d)}" ${v === "—" ? 'title="本地行情未提供该字段"' : ""}>${v}</b>
      </div>`
        )
        .join("")}</div>`;
  }
  function reasons(r, s, total) {
    const facts = r.conditions || [];
    const factors = r.factors || [];
    const rank = s.ranking
      ? `<div><b>${r.rank == null ? "缺少排名" : "第 " + r.rank + " 名 / " + total + " 只"}</b> · ${esc(s.ranking)}${s.params?.ranking === "formula" ? " · 指标值 " + num(r.rankValue, 4) : ""}</div>`
      : "";
    const score = s.scoring
      ? `<div><b>${r.score == null ? "缺少评分" : num(r.score) + (s.scoreMax == null ? "" : " / " + s.scoreMax) + " 分"}</b> · ${esc(s.scoring)}</div>`
      : "";
    return `<section class="card why-card">
      <div class="between why-head"><div class="row"><h2>入选依据</h2><span class="tag" title="${esc(s.name)}">${esc(s.name)}</span></div>
        <small>${esc(s.pricing || (s.indicator === "MACD" ? "日线 · 不复权 · 12 / 26 / 9" : "日线 · 不复权"))}</small></div>
      ${r.summary ? `<p>${esc(r.summary)}</p>` : ""}
      ${rank || score ? `<div class="why-output">${rank}${score}</div>` : ""}
      ${
        facts.length
          ? `<table><thead><tr><th>${s.indicator === "MACD" && !s.params?.conditions?.length ? "交易日" : "条件"}</th><th>策略要求</th><th>实际值</th><th>判断</th></tr></thead>
        <tbody>${facts
          .map(
            ({ label, rule, actual, met = true }) => `<tr><td>${esc(label)}</td><td>${esc(rule)}</td>
        <td>${esc(actual)}</td><td class="${met ? "blue" : "muted"}">${met == null ? "未知" : met ? "满足" : "未满足"}</td></tr>`
          )
          .join("")}</tbody></table>`
          : ""
      }
      ${
        s.scoring && factors.length
          ? `<h3>评分明细</h3>
      <table><thead><tr><th>评分项</th><th>指标值</th><th>权重</th><th>贡献分</th></tr></thead><tbody>
        ${factors
          .map(
            (f) => `<tr><td>${esc(f.label)}</td><td>${esc(f.value)}</td>
          <td>${esc(f.weight)}%</td><td class="blue">${num(f.points)}</td></tr>`
          )
          .join("")}
      </tbody></table>`
          : ""
      }
    </section>`;
  }
  Q.selectionView = { symbol, glyph, output, picker, columns, sorted, header, rowHTML, csv, stats, reasons };
})();
