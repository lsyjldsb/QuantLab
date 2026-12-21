(() => {
  "use strict";
  const Q = window.QL;
  const { icon, esc } = Q;
  const V = Q.selectionView;

  function notice(message, { busy = false, retry = false, symbol = "scan-search" } = {}) {
    return `<div class="screen-note" role="status" aria-busy="${busy}">${icon(busy ? "loader-circle" : symbol, 26)}
      <span>${esc(message)}</span>${retry ? '<button class="btn sm" data-retry>重试</button>' : ""}</div>`;
  }

  Q.pages.home = (root) => {
    const items = Q.strategies("select");
    const find = (selector) => root.querySelector(selector);
    const mobile = matchMedia("(max-width: 800px)");
    const lifetime = new AbortController();
    let strategy = items.find((s) => s.id === Q.state.select);
    let request, detailRequest, chart, snapshot, selected, cols, sort, ordered;
    let scroll = 0;

    function closeChart() {
      detailRequest?.abort();
      chart?.destroy();
      chart = null;
    }

    function choose(next) {
      if (!next || next.id === strategy?.id) return;
      Q.choose("select", next.id);
      strategy = next;
      sort = null;
      selected = null;
      load();
    }

    function openPicker() {
      const d = Q.modal("选择选股策略", "", { width: 650 });
      d.classList.add("strategy-picker");
      const input = V.picker(d.querySelector(".modal-body"), items, strategy?.id, (s) => {
        d.close();
        choose(s);
      });
      input.focus();
    }

    // 只在当前选股页使用。未指定历史日期时跟随最新完整交易日。
    function dayControl() {
      if (Q.state.screenDay && !Q.days.includes(Q.state.screenDay)) {
        Q.state.screenDay = null;
        Q.toast("原交易日已不在本地行情中，已切换至最新交易日");
      }
      Q.tradingDay(find(".screen-day"), Q.days, Q.state.screenDay ?? Q.days.at(-1), (day, step) => {
        Q.state.screenDay = day === Q.days.at(-1) ? null : day;
        if (!strategy) return dayControl();
        load(false, true);
        if (step) find('[data-step="' + step + '"]')?.focus({ preventScroll: true });
      });
    }

    function firstVisit() {
      const removed = Q.read("strategy.select", null) !== null;
      root.innerHTML = `<section class="card strategy-picker screen-first">
          <h2>${removed ? "上次使用的策略已删除，请重新选择" : "请选择选股策略"}</h2>
          <div class="screen-day"></div>
          <div class="first-choices"></div>
        </section>`;
      dayControl();
      V.picker(find(".first-choices"), items, "", choose);
    }

    function workspace() {
      root.innerHTML = `<div class="screen-grid">
        <section class="card candidates" aria-label="选股结果">
          <button class="pick-current" data-switch aria-haspopup="dialog" aria-label="选择选股策略，当前为${esc(strategy.name)}">
            <span class="strategy-symbol sym-${esc(strategy.type)}">${icon(V.glyph(strategy), 22)}</span>
            <span><small>选股策略</small><b title="${esc(strategy.name)}">${esc(strategy.name)}</b></span>
            ${icon("arrow-left-right", 18)}
          </button>
          <div class="screen-day"></div>
          <div class="between result-head">
            <div class="row"><h2>选股结果</h2><b class="result-count" hidden></b></div>
            <button class="icon-btn" title="导出全部入选股票 CSV" aria-label="导出选股结果 CSV" data-export disabled>${icon("download", 17)}</button>
          </div>
          <div class="pick-grid" aria-live="polite"></div>
          <div class="coverage"></div>
        </section>
        <div class="screen-detail"></div>
      </div>`;
      dayControl();
      find("[data-switch]").onclick = openPicker;
      find("[data-export]").onclick = () => {
        if (!ordered?.length) return;
        Q.download(
          "选股结果-" + strategy.name + "-" + snapshot.day + ".csv",
          V.csv(snapshot, strategy, ordered, cols)
        );
      };
    }

    function message(text, opts) {
      find(".pick-grid").innerHTML = notice(text, opts);
      if (snapshot && !snapshot.rows.length) {
        find(".screen-grid").classList.add("no-matches");
        const reason = document.createElement("small");
        reason.textContent = snapshot.warning || "";
        if (reason.textContent) find(".pick-grid .screen-note").append(reason);
      }
      find(".screen-detail").replaceChildren();
      find(".screen-grid").classList.remove("in-detail");
      const retry = find("[data-retry]");
      if (retry) retry.onclick = () => load(true);
    }

    function revealRow(tr) {
      const area = find(".pick-grid");
      const box = tr.getBoundingClientRect();
      const top = area.querySelector("th").getBoundingClientRect().bottom;
      const bottom = area.getBoundingClientRect().top + area.clientHeight;
      if (box.top < top) area.scrollTop -= Math.ceil(top - box.top);
      else if (box.bottom > bottom) area.scrollTop += Math.ceil(box.bottom - bottom);
    }

    function selectRow(tr) {
      if (!tr) return;
      const changed = tr.dataset.pick !== selected;
      if (changed) {
        const prev = find("tr[aria-selected=true]");
        if (prev) {
          prev.setAttribute("aria-selected", "false");
          prev.querySelector("button").tabIndex = -1;
        }
        tr.setAttribute("aria-selected", "true");
        selected = tr.dataset.pick;
      }
      const button = tr.querySelector("button");
      button.tabIndex = 0;
      if (mobile.matches) {
        scroll = find(".pick-grid").scrollTop;
        find(".screen-grid").classList.add("in-detail");
        window.scrollTo(0, 0);
      } else {
        button.focus({ preventScroll: true });
        revealRow(tr);
      }
      if (changed) display(ordered[tr.sectionRowIndex]);
    }

    function drawTable() {
      const area = find(".pick-grid");
      area.innerHTML = `<table class="pick-table"><thead><tr>${V.header(cols, sort)}</tr></thead>
        <tbody>${ordered.map((r) => V.rowHTML(r, cols, selected)).join("")}</tbody></table>`;
      area.scrollTop = 0;
      area.onkeydown = (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        const current = area.querySelector("tr[aria-selected=true]");
        if (!current) return;
        event.preventDefault();
        selectRow(event.key === "ArrowUp" ? current.previousElementSibling : current.nextElementSibling);
      };
      area.onclick = (event) => {
        const { sort: key, pick } = event.target.closest("[data-sort],[data-pick]")?.dataset ?? {};
        if (key) {
          const col = cols.find((c) => c.key === key);
          const first = ["name", "rank"].includes(key) ? 1 : -1;
          sort =
            sort?.key !== key ? { ...col, dir: first } : sort.dir === first ? { ...col, dir: -first } : null;
          ordered = V.sorted(snapshot.rows, sort);
          drawTable();
          find('[data-sort="' + key + '"]').focus({ preventScroll: true });
        } else if (pick) selectRow(event.target.closest("tr[data-pick]"));
      };
    }

    function display(row) {
      closeChart();
      const detail = find(".screen-detail");
      detail.innerHTML = `<button class="return-to-list row">${icon("arrow-left", 16)}返回选股结果</button>
        <section class="card quote-card">${V.stats(row)}<div class="pick-chart"></div></section>
        ${V.reasons(row, strategy, snapshot.rows.length)}`;
      find(".return-to-list").onclick = () => {
        find(".screen-grid").classList.remove("in-detail");
        find(".pick-grid").scrollTop = scroll;
        find("tr[aria-selected=true] button")?.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      };
      chartFor(row);
    }

    async function chartFor(row) {
      detailRequest = new AbortController();
      const { signal } = detailRequest;
      const host = find(".pick-chart");
      host.innerHTML = notice("正在加载日线", { busy: true });
      try {
        const history = await Q.stockHistory(V.symbol(row), snapshot, signal);
        if (signal.aborted) return;
        if (history.status === "empty") return load(true);
        if (
          !history.bars?.length ||
          history.symbol !== selected ||
          history.day !== snapshot.day ||
          history.version !== snapshot.version ||
          history.bars.at(-1).date !== snapshot.day
        )
          throw Error("个股行情与选股日期不一致");
        host.replaceChildren();
        chart = Q.stockChart(host, { ...row, bars: history.bars, indicator: strategy.indicator });
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 409) return load(true);
        host.innerHTML = notice(error.status ? error.message : "暂时无法加载这只股票的日线", {
          retry: true,
          symbol: "circle-alert",
        });
        host.querySelector("button").onclick = () => chartFor(row);
      }
    }

    function coverage() {
      const { total, evaluated, missing, excluded } = snapshot.coverage;
      const info = find(".coverage");
      info.innerHTML = `<button data-coverage>${icon("info", 14)}
        已计算 ${Q.num(evaluated, 0)} 只${missing ? " · 缺少数据 " + missing + " 只" : ""}${icon("chevron-right", 14)}</button>`;
      info.querySelector("button").onclick = () => {
        Q.modal(
          "选股范围",
          `<div class="scope-sheet">
          <p>${esc(strategy.scope)}</p>
          <dl>${[
            ["本地股票", total],
            ["按策略排除", excluded],
            ["缺少数据", missing],
            ["参与计算", evaluated],
            ["入选", ordered.length],
          ]
            .map(([name, v]) => `<div class="between"><dt>${name}</dt><dd>${Q.num(v, 0)} 只</dd></div>`)
            .join("")}</dl>
          ${snapshot.warning ? `<p>${esc(snapshot.warning)}</p>` : ""}
          <p>${esc(strategy.description)}${strategy.params.minScore || (strategy.params.scoring === "formula" && strategy.params.minScore === 0) ? " 最低得分 " + esc(strategy.params.minScore) + " 分。" : ""}</p></div>`,
          { width: 440 }
        );
      };
    }

    async function load(keep = false, dateChanged = false) {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      closeChart();
      const oldScroll = keep ? find(".pick-grid")?.scrollTop : 0;
      const viewing = keep && find(".screen-grid")?.classList.contains("in-detail");
      snapshot = null;
      ordered = [];
      if (!items.length) {
        root.innerHTML = `<section class="card">${notice("暂无可用选股策略")}</section>`;
        return;
      }
      if (!strategy) {
        if (Q.days.length) firstVisit();
        else {
          root.innerHTML = `<section class="card">${notice(Q.version == null ? "暂时无法读取本地行情" : "暂无可用行情", { retry: true, symbol: "database" })}</section>`;
          find("[data-retry]").onclick = check;
        }
        return;
      }
      workspace();
      message("正在选股", { busy: true });
      try {
        // 连续切换日期时只提交最后一次全市场计算。
        if (dateChanged) await new Promise((resolve) => setTimeout(resolve, 120));
        if (signal.aborted) return;
        const day = Q.state.screenDay;
        const result = await Q.selection(strategy, day, signal);
        if (signal.aborted) return;
        if (result.status === "empty") return message("暂无可用行情", { retry: true, symbol: "database" });
        if (
          (day && day !== result.day) ||
          result.type !== strategy.type ||
          !result.coverage ||
          !Array.isArray(result.rows)
        )
          throw Error("选股结果不完整，请重试");
        if (!result.coverage.evaluated) throw Error(result.warning || "没有可用于计算的行情");
        for (const key of [strategy.ranking && "rank", strategy.scoring && "score"].filter(Boolean)) {
          if (result.rows.length && result.rows.every((r) => r[key] == null))
            throw Error("策略未返回" + (key === "rank" ? "排名" : "评分") + "，请核对策略");
        }
        snapshot = result;
        const rows = result.rows;
        find(".result-count").hidden = false;
        find(".result-count").textContent = Q.num(rows.length, 0) + " 只";
        if (!Q.state.screenDay && result.day !== Q.days.at(-1)) {
          await check();
          if (signal.aborted) return;
          if (result.day !== Q.days.at(-1)) throw Error("行情日期已变化，请重试");
          dayControl();
        }
        coverage();
        if (!rows.length) {
          selected = null;
          return message("当日没有符合条件的股票");
        }
        find("[data-export]").disabled = false;
        cols = V.columns(strategy);
        ordered = V.sorted(rows, sort);
        const current = ordered.find((r) => V.symbol(r) === selected) || ordered[0];
        selected = V.symbol(current);
        drawTable();
        if (oldScroll) find(".pick-grid").scrollTop = oldScroll;
        if (dateChanged && !mobile.matches) revealRow(find("tr[aria-selected=true]"));
        if (viewing) find(".screen-grid").classList.add("in-detail");
        display(current);
      } catch (error) {
        if (!signal.aborted)
          message(error instanceof TypeError ? "本地选股服务暂不可用" : error.message, {
            retry: true,
            symbol: "circle-alert",
          });
      }
    }
    // 仅在数据版本变化时重新选股，不打断普通的看图和排序操作。
    let checking = false;
    async function check() {
      if (checking || document.hidden) return;
      checking = true;
      const { signal } = lifetime;
      try {
        const status = await Q.marketStatus(signal);
        if (status.version !== Q.version) {
          await Q.loadMarket(signal);
          if (!signal.aborted && snapshot?.version !== Q.version) load(true);
        } else if (Q.days.length === 0 && !strategy) load();
      } catch {
        if (!signal.aborted && !strategy) Q.toast("暂时无法读取本地行情");
      } finally {
        checking = false;
      }
    }
    const poll = setInterval(check, 45000);
    window.addEventListener("focus", check, { signal: lifetime.signal });
    load();
    check();
    return () => {
      lifetime.abort();
      clearInterval(poll);
      request?.abort();
      closeChart();
    };
  };
})();
