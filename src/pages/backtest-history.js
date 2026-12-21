(() => {
  "use strict";
  const Q = window.QL,
    { esc, icon, num, date, tone } = Q;
  Q.feeWords = (f) =>
    f?.enabled ? "双向佣金万分之 " + f.rate + "，每笔每天最低 " + num(f.minimum) + " 元" : "手续费关闭";

  Q.runTime = (value) =>
    new Date(value)
      .toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      })
      .replace(/(\d+)\/(\d+)\/(\d+)/, "$1年$2月$3日");
  Q.backtestPct = (n) =>
    n == null
      ? "—"
      : (n > 0 ? "+" : "") +
        num(n, n && Math.abs(n) < 0.01 ? Math.min(12, Math.ceil(-Math.log10(Math.abs(n)))) : 2) +
        "%";
  const status = (row) => {
    const j = row.job;
    if (j?.status === "running") return ["计算中 " + j.completed + "/" + j.total, "busy"];
    if (row.error || row.interruption || j?.status === "failed") return ["已中断", "warn"];
    if (j?.status === "stopped" || row.target) return ["已暂停", "warn"];
    if (!row.checkedEnd) return ["待计算", ""];
    if (row.checkedEnd < row.end) return ["待续算", "warn"];
    return [row.checkedEnd > row.end ? "已跟踪" : "已完成", "done"];
  };
  const emptyFilters = () => ({ q: "", selector: "", item: "", year: "", page: 0 });
  let filter = emptyFilters();
  const firstDay = (r) => r.day.slice(0, 4);
  const lastDay = (r) => (r.checkedEnd || r.end).slice(0, 4);
  const option = (v, suffix = "") => `<option value="${esc(v)}">${esc(v)}${suffix}</option>`;
  const clipped = (s) => `<span title="${esc(s)}">${esc(s)}</span>`;
  function rowHtml(r, chosen, full) {
    const [state, cls] = status(r);
    const run = cls === "busy",
      s = r.summary,
      end = r.checkedEnd || r.end;
    const checked = chosen.has(r.id);
    const risk = r.risks.join("、");
    return `<tr data-record="${esc(r.id)}" class="${checked ? "rl-checked" : ""}">
      <td><input type="checkbox" data-check aria-label="对比 ${esc(r.name)}" ${checked ? "checked" : ""} ${!s || run || (full && !checked) ? "disabled" : ""}></td>
      <td class="rl-title"><a href="#backtest/${esc(r.id)}" title="${esc(r.name)}">${esc(r.name)}</a><small title="${esc(r.note)}">${esc(r.note || Q.runTime(r.completedAt))}</small></td>
      <td class="rl-dates">${date(r.day)}<small>至 ${date(end)}</small></td>
      <td data-label="选股">${clipped(r.selector)}</td>
      <td data-label="交易">${clipped(r.item)}</td>
      <td data-label="风控">${risk ? clipped(r.risks.length + " 条 · " + risk) : '<span class="muted">不启用风控</span>'}</td>
      <td class="rl-amount" data-label="期末总资产">${s ? num(s.assets) : "—"}<small>本金 ${num(r.initial, r.initial % 1 ? 2 : 0)}</small></td>
      <td class="rl-profit ${tone(s?.pnl)}" data-label="收益率">${Q.backtestPct(s?.returnPct)}</td>
      <td class="rl-status"><span class="rl-badge ${cls}">${state}</span>${(r.target || r.interruption || end < r.end) && end !== (r.target || r.end) ? `<small>目标 ${date(r.target || r.end)}</small>` : ""}</td>
      <td class="rl-actions"><div class="row">
        <a class="btr-link" href="#backtest/${esc(r.id)}">详情</a>
        <button class="icon-btn" data-more aria-label="管理 ${esc(r.name)}" title="复制、修改、导出或删除">${icon("ellipsis", 18)}</button>
      </div></td>
    </tr>`;
  }
  function taskActions(row, refresh) {
    const blocked = row.job?.status === "running";
    const d = Q.modal(
      row.name,
      `<div class="rl-more">
      <a href="#backtest/new/${esc(row.id)}">${icon("copy", 17)}复制参数新建</a>
      <button data-rename ${blocked ? "disabled" : ""}>${icon("pencil", 17)}修改名称和备注</button>
      <button data-export ${row.summary ? "" : "disabled"}>${icon("download", 17)}导出报告</button>
      <button data-delete ${blocked ? "disabled" : ""}>${icon("trash-2", 17)}删除任务</button>
    </div>`,
      { width: 360 }
    );
    d.querySelector("[data-rename]").onclick = () => {
      d.close();
      edit(row, false, refresh);
    };
    d.querySelector("[data-delete]").onclick = () => {
      d.close();
      edit(row, true, refresh);
    };
    d.querySelector("[data-export]").onclick = async (e) => {
      e.currentTarget.disabled = true;
      try {
        const { account, originalEnd } = await Q.runs.result(row.id);
        if (!d.open) return;
        d.close();
        Q.paperExport(account, account.dates.at(-1), originalEnd);
      } catch (e) {
        Q.toast(e.message);
        d.querySelector("[data-export]").disabled = false;
      }
    };
  }
  function edit(row, remove, refresh) {
    const d = Q.modal(
      remove ? "删除任务" : "修改名称和备注",
      `<form class="rl-edit stack">
      ${
        remove
          ? `<strong>${esc(row.name)}</strong>
        <p>${row.checkedEnd ? date(row.day) + " 至 " + date(row.checkedEnd) + "，共 " + (row.summary?.totalDays ?? "—") + " 个交易日。" : "尚无完整日结。"}将永久删除这条任务及其持仓、成交和待执行委托。其他任务、策略和行情保留。</p>`
          : `<label>任务名称<input name="name" required value="${esc(row.name)}" maxlength="40"></label>
        <label>备注<textarea name="note" rows="3" maxlength="200">${esc(row.note)}</textarea></label>`
      }
      <div class="row"><button type="button" class="btn">取消</button>
      <button type="submit" class="btn primary ${remove ? "rl-danger" : ""}">${remove ? "确认删除" : "保存"}</button></div></form>`,
      { width: 465 }
    );
    const f = d.querySelector("form");
    f.querySelector("button").onclick = () => d.close();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const b = f.querySelector("[type=submit]");
      if (b.disabled) return;
      b.disabled = true;
      try {
        if (remove) await Q.runs.remove(row);
        else
          await Q.runs.rename(row, f.elements.namedItem("name").value.trim(), f.elements.note.value.trim());
        d.close();
        refresh();
      } catch (e) {
        b.disabled = false;
        Q.toast(e.message);
      }
    };
  }

  Q.taskList = (root, tools) => {
    const $ = (s) => root.querySelector(s);
    const chosen = new Set();
    const size = 15;
    let rows = [],
      timer,
      id = 0,
      closed = false;
    tools.innerHTML = `<a class="btn primary sm" href="#backtest/new" data-new>${icon("plus", 16)}新建回测</a>`;
    root.innerHTML = `<section class="card rl-list">
      <div class="between rl-head"><div class="row"><h2>回测记录</h2><span class="tag" data-total>…</span></div>
        <button class="btn sm" data-compare disabled>${icon("git-compare", 15)}<span>对比记录</span></button>
      </div>
      <div class="row rl-filter">
        <label>${icon("search", 17)}<input type="search" aria-label="搜索任务" placeholder="搜索名称、备注、策略或日期" data-key="q"></label>
        <select aria-label="选股策略" data-key="selector"></select>
        <select aria-label="交易策略" data-key="item"></select>
        <select aria-label="回测年份" data-key="year"></select>
        <button class="btr-link" data-clear>重置</button>
      </div>
      <div role="alert" class="bt-feedback" hidden></div>
      <div class="rl-content"><p class="rl-loading">正在读取回测记录…</p></div>
      <div class="rl-pager between" hidden><small></small><div class="row">
        <button class="icon-btn" aria-label="上一页" data-page="-1">${icon("chevron-left", 17)}</button><span></span>
        <button class="icon-btn" aria-label="下一页" data-page="1">${icon("chevron-right", 17)}</button></div></div>
    </section>`;
    function syncFilters() {
      const years = new Set();
      for (const r of rows) for (let y = +firstDay(r); y <= +lastDay(r); y++) years.add(String(y));
      for (const [k, label] of [
        ["selector", "全部选股策略"],
        ["item", "全部交易策略"],
        ["year", "全部年份"],
      ]) {
        const select = $(`[data-key="${k}"]`);
        const entries = k === "year" ? [...years].sort().reverse() : [...new Set(rows.map((r) => r[k]))];
        const html =
          `<option value="">${label}</option>` +
          entries.map((v) => option(v, k === "year" ? "年" : "")).join("");
        if (select.innerHTML !== html) select.innerHTML = html;
        if (!entries.includes(filter[k])) filter[k] = "";
        select.value = filter[k];
      }
      $('[data-key="q"]').value = filter.q;
    }
    function show() {
      const q = filter.q.toLowerCase().trim();
      const list = rows.filter(
        (r) =>
          (!filter.selector || r.selector === filter.selector) &&
          (!filter.item || r.item === filter.item) &&
          (!filter.year || (firstDay(r) <= filter.year && lastDay(r) >= filter.year)) &&
          (!q ||
            [
              r.name,
              r.note,
              r.selector,
              r.item,
              ...r.risks,
              r.day,
              r.end,
              r.checkedEnd,
              date(r.day),
              date(r.checkedEnd),
            ]
              .join(" ")
              .toLowerCase()
              .includes(q))
      );
      const pages = Math.max(1, Math.ceil(list.length / size));
      filter.page = Math.min(pages - 1, Math.max(0, filter.page));
      $("[data-total]").textContent = list.length + " 条";
      const content = $(".rl-content");
      const compare = $("[data-compare]");
      compare.disabled = chosen.size !== 2;
      compare.querySelector("span").textContent =
        "对比记录" + (chosen.size ? "（" + chosen.size + "/2）" : "");
      compare.title = "勾选两条已计算的记录进行对比";
      $(".rl-filter").hidden = !rows.length;
      compare.hidden = !rows.length;
      const pager = $(".rl-pager");
      pager.hidden = !list.length;
      pager.querySelector("small").textContent = "勾选两条记录可对比收益、成交和规则差异";
      pager.querySelector("span").textContent = filter.page + 1 + " / " + pages;
      $('[data-page="-1"]').disabled = !filter.page;
      $('[data-page="1"]').disabled = filter.page === pages - 1;
      content.innerHTML = list.length
        ? `<table><colgroup><col style="width:38px"><col style="width:15%"><col style="width:12%"><col style="width:10%"><col><col><col style="width:12%"><col style="width:9%"><col style="width:10%"><col style="width:90px"></colgroup>
      <thead><tr><th></th><th>任务名称 / 备注</th><th>回测区间</th><th>选股策略</th><th>交易策略</th><th>风控规则</th><th>期末总资产</th><th>收益率</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${list
        .slice(filter.page * size, (filter.page + 1) * size)
        .map((r) => rowHtml(r, chosen, chosen.size === 2))
        .join("")}</tbody></table>`
        : `<div class="rl-empty"><span>${icon(rows.length ? "search" : "chart-no-axes-combined", 32)}</span>
        <h2>${rows.length ? "没有匹配的任务" : "还没有回测记录"}</h2>
        ${rows.length ? '<button class="btr-link" data-clear>清除筛选</button>' : `<p>选择回测区间和策略，查看收益曲线与每天的持仓变化。</p><a class="btn primary" href="#backtest/new">${icon("plus", 16)}新建回测</a>`}</div>`;
    }
    root.onclick = (e) => {
      const el = e.target;
      if (el.closest("[data-clear]")) {
        filter = emptyFilters();
        chosen.clear();
        syncFilters();
        show();
        return;
      }
      const nav = el.closest("[data-page]");
      if (nav) {
        filter.page += Number(nav.dataset.page);
        show();
        return;
      }
      if (el.closest("[data-compare]") && chosen.size === 2) {
        Q.compareRuns(...chosen);
        return;
      }
      const tr = el.closest("[data-record]");
      if (!tr) return;
      const r = rows.find((x) => x.id === tr.dataset.record);
      if (el.closest("[data-more]")) return taskActions(r, refresh);
      if (el.matches("[data-check]")) {
        if (el.checked) chosen.add(r.id);
        else chosen.delete(r.id);
        show();
        $('[data-record="' + r.id + '"] [data-check]')?.focus({ preventScroll: true });
      } else if (!el.closest("a")) location.hash = "backtest/" + r.id;
    };
    $(".rl-filter").oninput = (e) => {
      if (!e.target.dataset.key) return;
      filter[e.target.dataset.key] = e.target.value;
      chosen.clear();
      filter.page = 0;
      show();
    };
    async function refresh() {
      if (closed) return;
      clearTimeout(timer);
      const current = ++id;
      try {
        const data = await Q.runs.list();
        if (closed || current !== id) return;
        rows = data.rows;
        for (const key of chosen)
          if (!rows.some((r) => r.id === key && r.job?.status !== "running")) chosen.delete(key);
        const alert = $("[role=alert]");
        alert.hidden = !data.skipped;
        alert.textContent = data.skipped + " 条历史记录无法读取，请检查本地回测目录。";
        syncFilters();
        show();
        if (rows.some((r) => r.job?.status === "running")) timer = setTimeout(refresh, 850);
      } catch (e) {
        if (closed || current !== id) return;
        const alert = $("[role=alert]");
        alert.hidden = false;
        alert.textContent = e.message;
        if (!rows.length)
          $(".rl-content").innerHTML = '<div class="rl-empty"><button class="btn">重新读取</button></div>';
        const retry = $(".rl-empty .btn");
        if (retry) retry.onclick = refresh;
      }
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  };
  Q.resetTaskFilters = () => {
    filter = emptyFilters();
  };
})();
