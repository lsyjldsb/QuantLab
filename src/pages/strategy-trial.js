(() => {
  "use strict";
  const Q = window.QL;
  const { esc, icon, num } = Q;
  const V = Q.selectionView;
  const pageSize = 60;

  function coverage(result, strategy) {
    const { total, evaluated, excluded, missing } = result.coverage;
    return `<details class="qst-coverage">
      <summary>
        <span>本地股票 <b>${num(total, 0)}</b></span>
        <span>策略排除 <b>${num(excluded, 0)}</b></span>
        <span>已计算 <b>${num(evaluated, 0)}</b></span>
        <span class="${missing ? "qst-missing" : ""}">缺少数据 <b>${num(missing, 0)}</b></span>
        <span class="qst-more">统计说明 ${icon("chevron-down", 14)}</span>
      </summary>
      <p>${esc(strategy.scope || "本地股票")}。共 ${num(result.rows.length, 0)} 只入选。</p>
      ${result.warning ? `<p>${esc(result.warning)}</p>` : ""}
    </details>`;
  }

  Q.strategyTrial = (host, { getStrategy, day } = {}) => {
    const root = document.createElement("section");
    root.className = "qst-trial";
    host.replaceChildren(root);
    root.innerHTML = `
      <div class="qst-tools">
        <div class="screen-day qst-day"></div>
        <div class="row">
          <button type="button" class="btn qst-export" disabled>${icon("download", 15)}导出 CSV</button>
          <button type="button" class="btn primary qst-run">${icon("play", 15)}运行试跑</button>
        </div>
      </div>
      <div class="qst-banner" role="status" hidden></div>
      <div class="qst-body"></div>`;

    const $ = (selector) => root.querySelector(selector);
    const body = $(".qst-body"),
      runButton = $(".qst-run"),
      exportButton = $(".qst-export");
    let destroyed = false,
      controller,
      timer,
      result,
      strategy;
    let selected,
      ordered,
      cols,
      sort,
      page = 0;
    const activeDay = () => (Q.days?.includes(day) ? day : Q.days?.at(-1));
    const stale = $(".qst-banner");
    // The trial owns its date, selected stock and draft, separate from the home view.
    function datePicker(step) {
      day = activeDay();
      Q.tradingDay(
        $(".qst-day"),
        Q.days || [],
        day,
        (value, direction) => {
          day = value;
          datePicker(direction);
          pending();
          timer = setTimeout(run, 120);
        },
        "试跑"
      );
      if (step) root.querySelector(`[data-step="${step}"]`)?.focus({ preventScroll: true });
    }

    function notice(text, glyph = "circle-alert") {
      body.innerHTML = `<div class="qst-notice" role="status">${icon(glyph, 26)}<span>${esc(text)}</span></div>`;
    }

    function cancel() {
      controller?.abort();
      clearTimeout(timer);
      body.setAttribute("aria-busy", "false");
      runButton.disabled = false;
      exportButton.disabled = true;
    }
    function pending() {
      cancel();
      stale.hidden = true;
      result = null;
      body.setAttribute("aria-busy", "true");
      runButton.disabled = true;
      notice("正在试跑，请稍候…", "loader-circle");
    }

    function invalidate() {
      if (destroyed) return;
      cancel();
      if (!result) {
        notice("策略已修改，请重新试跑。", "scan-search");
        return;
      }
      stale.textContent = "策略已修改，以下仍是上次试跑结果。重新试跑后可导出。";
      stale.hidden = false;
    }

    function showReasons() {
      const row = ordered.find((r) => V.symbol(r) === selected);
      const detail = $(".qst-detail");
      detail.innerHTML = row
        ? `
        <div class="qst-stock">
          <button type="button" class="qst-return">${icon("arrow-left", 15)}名单</button>
          <b>${esc(row.name || "—")}</b><small>${esc(row.code)}</small>
          <span class="${Q.tone(row.bar.pct)}">${num(row.bar.close)}　${Q.pct(row.bar.pct)}</span>
        </div>
        ${V.reasons(row, strategy, result.rows.length)}`
        : "";
      detail.scrollTop = 0;
    }

    function selectRow(index, focus = true) {
      const row = ordered[index];
      if (!row) return;
      const previous = $(".qst-grid tr[aria-selected=true]");
      if (previous) {
        previous.setAttribute("aria-selected", "false");
        previous.querySelector("button").tabIndex = -1;
      }
      selected = V.symbol(row);
      if (page !== Math.floor(index / pageSize)) drawPage(index);
      const tr = $(".qst-grid tbody").rows[index % pageSize];
      tr.setAttribute("aria-selected", "true");
      const button = tr.querySelector("button");
      button.tabIndex = 0;
      if (focus) button.focus({ preventScroll: true });
      const grid = $(".qst-grid"),
        box = tr.getBoundingClientRect();
      const head = grid.querySelector("th").getBoundingClientRect();
      const bottom = grid.getBoundingClientRect().top + grid.clientHeight;
      if (box.top < head.bottom) grid.scrollTop += box.top - head.bottom;
      else if (box.bottom > bottom) grid.scrollTop += box.bottom - bottom;
      showReasons();
    }

    function drawPage(index = 0) {
      page = Math.floor(Math.max(0, index) / pageSize);
      const start = page * pageSize,
        end = Math.min(ordered.length, start + pageSize);
      const grid = $(".qst-grid"),
        pager = $(".qst-pager");
      pager.hidden = ordered.length <= pageSize;
      pager.querySelector("span").textContent = `${start + 1}–${end} / ${num(ordered.length, 0)} 只`;
      pager.querySelector("[data-turn='-1']").disabled = start === 0;
      pager.querySelector("[data-turn='1']").disabled = end === ordered.length;
      if (!ordered.length) {
        grid.innerHTML = '<div class="qst-notice">未找到匹配的股票</div>';
        $(".qst-detail").replaceChildren();
        return;
      }
      grid.innerHTML = `<table class="pick-table" aria-label="试跑入选名单">
        <thead><tr>${V.header(cols, sort)}</tr></thead>
        <tbody>${ordered
          .slice(start, end)
          .map((r) => V.rowHTML(r, cols, selected))
          .join("")}</tbody></table>`;
      grid.scrollTop = 0;
    }

    function filter(reset = false) {
      const term = $(".qst-filter").value.trim().toLowerCase();
      const matches = term
        ? result.rows.filter((r) => [r.name, r.code, V.symbol(r)].join(" ").toLowerCase().includes(term))
        : result.rows;
      ordered = V.sorted(matches, sort);
      const index = reset
        ? 0
        : Math.max(
            0,
            ordered.findIndex((r) => V.symbol(r) === selected)
          );
      drawPage(index);
      if (ordered.length) selectRow(index, false);
    }

    function display() {
      body.innerHTML =
        coverage(result, strategy) +
        (!result.rows.length
          ? `<div class="qst-notice" role="status">${icon("scan-search", 26)}当日没有符合条件的股票</div>`
          : `<div class="qst-panels">
          <section class="card qst-list">
            <div class="qst-list-head">
              <h3>入选名单 <span class="tag">${num(result.rows.length, 0)} 只</span></h3>
              <input class="qst-filter" type="search" placeholder="股票名称或代码" aria-label="查找入选股票">
            </div>
            <div class="qst-grid"></div>
            <div class="qst-pager" hidden>
              <span></span>
              <button type="button" class="icon-btn" data-turn="-1" aria-label="上一页">${icon("chevron-left", 16)}</button>
              <button type="button" class="icon-btn" data-turn="1" aria-label="下一页">${icon("chevron-right", 16)}</button>
            </div>
          </section>
          <article class="card qst-detail"></article>
        </div>`);
      if (!result.rows.length) return;
      cols = V.columns(strategy);
      sort = null;
      filter(true);
      exportButton.disabled = false;
      $(".qst-filter").oninput = () => filter(true);
      $(".qst-panels").onkeydown = (event) => {
        if (
          !event.target.closest("[data-pick], .qst-return") ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.isComposing
        )
          return;
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const current = ordered.findIndex((r) => V.symbol(r) === selected);
        const viewingDetails = !!event.target.closest(".qst-return");
        selectRow(current + (event.key === "ArrowUp" ? -1 : 1), !viewingDetails);
        if (viewingDetails) $(".qst-return").focus({ preventScroll: true });
      };
    }
    async function run() {
      if (destroyed) return;
      pending();
      controller = new AbortController();
      const { signal } = controller;
      const currentDay = day;
      try {
        if (!currentDay) {
          notice("暂无可用行情，请在数据中心检查本地数据。", "database");
          return;
        }
        const draft = await getStrategy();
        if (signal.aborted) return;
        if (!draft) throw Error("请先检查策略参数。");
        const rule = { ...draft, name: draft.name?.trim() || "未命名策略" };
        const data = await Q.selection(rule, currentDay, signal);
        if (signal.aborted) return;
        if (data.status === "empty") return notice("暂无可用行情。", "database");
        if (data.day !== currentDay || data.type !== rule.type || !data.coverage || !Array.isArray(data.rows))
          throw Error("试跑结果不完整，请重新试跑。");
        if (!data.coverage.evaluated) throw Error(data.warning || "没有可计算的股票。");
        for (const key of [rule.ranking && "rank", rule.scoring && "score"].filter(Boolean)) {
          if (data.rows.length && data.rows.every((r) => r[key] == null))
            throw Error("策略未返回" + (key === "rank" ? "排名" : "评分") + "，请检查策略。");
        }
        result = data;
        strategy = rule;
        display();
      } catch (err) {
        if (signal.aborted) return;
        result = null;
        notice(
          err instanceof TypeError
            ? "暂时无法完成试跑，请检查本地服务。"
            : err?.message || "请检查策略参数后重试。"
        );
      } finally {
        if (!signal.aborted) {
          runButton.disabled = false;
          body.setAttribute("aria-busy", "false");
        }
      }
    }

    root.onclick = (event) => {
      // Shared date and table controls may be nested in the editor's form.
      if (event.target.closest("button")) event.preventDefault();
      if (!result) return;
      const tr = event.target.closest("[data-pick]");
      if (tr) {
        selectRow(page * pageSize + tr.sectionRowIndex);
        if (!$(".qst-detail").getClientRects().length) {
          $(".qst-panels").classList.add("show-why");
          $(".qst-return").focus({ preventScroll: true });
        }
      }
      if (event.target.closest(".qst-return")) {
        $(".qst-panels").classList.remove("show-why");
        selectRow(ordered.findIndex((r) => V.symbol(r) === selected));
      }
      const d = event.target.closest("button")?.dataset;
      if (d?.turn) {
        const index = (page + Number(d.turn)) * pageSize;
        drawPage(index);
        selectRow(index);
      }
      if (d?.sort) {
        const key = d.sort,
          col = cols.find((c) => c.key === key);
        const first = ["name", "rank"].includes(key) ? 1 : -1;
        sort =
          sort?.key !== key ? { ...col, dir: first } : sort.dir === first ? { ...col, dir: -first } : null;
        filter();
        Array.from(root.querySelectorAll("[data-sort]"))
          .find((b) => b.dataset.sort === key)
          ?.focus({ preventScroll: true });
      }
    };
    runButton.onclick = run;
    exportButton.title = "导出本次试跑全部入选股票";
    exportButton.onclick = () => {
      if (!result || exportButton.disabled) return;
      const csv = V.csv(result, strategy, V.sorted(result.rows, sort), cols);
      Q.download("试跑-" + strategy.name.replace(/[\\/:*?"<>|]/g, "_") + "-" + result.day + ".csv", csv);
    };
    datePicker();
    notice(day ? "选择日期后运行试跑。" : "暂无可用行情。", day ? "scan-search" : "database");
    return {
      run,
      get hasResult() {return !!result;},
      invalidate,
      destroy() {
        destroyed = true;
        cancel();
        root.remove();
      },
    };
  };
})();
