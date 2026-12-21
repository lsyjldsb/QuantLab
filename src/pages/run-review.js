(() => {
  "use strict";
  const Q = window.QL;
  const { date, esc, num } = Q;

  // The full timeline is immutable. Only daily drill-downs are read as the
  // cursor moves. Keep a few recent ones for stepping and scrubbing backwards.
  Q.runReview = (host, result, { onDay, initialDay } = {}) => {
    const { timeline, account, config, originalEnd } = result;
    if (!timeline.length) {
      host.innerHTML = '<p class="btr-message">尚无已完成的交易日</p>';
      return () => host.replaceChildren();
    }
    const dates = timeline.map((t) => t.day);
    const last = dates.length - 1;
    const firstIndex = dates.indexOf(initialDay);
    const priorEnd = dates.indexOf(originalEnd);
    const root = document.createElement("section");
    root.className = "page-paper rr";
    root.innerHTML = `<section class="card rr-chart">
      <div class="btr-graph">
        <div class="between"><h3>累计收益率</h3>
          <small>移动或点按曲线查看持仓</small>
        </div>
        <div class="btr-legend"></div>
        <div class="btr-plot" role="slider" tabindex="0" aria-label="在收益曲线上切换交易日" aria-valuemin="1" aria-valuemax="${dates.length}">
          <svg width="100%" height="100%" aria-hidden="true"></svg><div class="btr-tip" hidden></div>
        </div>
      </div>
      <div class="rr-toolbar">
        <div class="paper-day row"></div>
        <div class="rr-range">
          <button type="button" class="paper-link" data-first>回到起始</button>
          <input type="range" min="0" max="${last}" step="1" aria-label="切换复盘日期" ${last ? "" : "disabled"}>
          ${priorEnd >= 0 && priorEnd < last ? `<button type="button" class="paper-link" data-original title="${date(originalEnd)}">原期末</button>` : ""}
          <button type="button" class="paper-link" data-last>回到最新</button>
        </div>
        <small class="rr-count"></small>
      </div>
    </section>
    <div class="rr-day"><div class="rr-content"></div><div class="rr-loading" role="status" hidden></div></div>`;
    host.replaceChildren(root);
    const $ = (s) => root.querySelector(s);
    const graph = $(".btr-plot"),
      range = $(".rr-range input"),
      dayPanel = $(".rr-content"),
      loading = $(".rr-loading");
    const cache = new Map();
    const filters = {};
    let position = -1,
      tab = "positions",
      query,
      timer,
      releaseDay,
      gone = false;
    const plot = Q.intervalPlot($(".btr-graph"), Q.intervalSeries(result), timeline, config.initial, select);
    const setDate = Q.tradingDay(
      $(".paper-day"),
      dates,
      dates[last],
      (day) => select(dates.indexOf(day)),
      "查看",
      { showLatest: false }
    );

    function sync(index) {
      const day = dates[index],
        label = date(day);
      position = index;
      setDate(day);
      range.value = index;
      range.setAttribute("aria-valuetext", label);
      range.style.setProperty("--at", (last ? (index / last) * 100 : 100) + "%");
      graph.setAttribute("aria-valuenow", String(index + 1));
      graph.setAttribute("aria-valuetext", label);
      $("[data-first]").disabled = !index;
      $("[data-last]").disabled = index === last;
      if ($("[data-original]")) $("[data-original]").disabled = index === priorEnd;
      $(".rr-count").textContent = `第 ${num(index + 1, 0)} / ${num(dates.length, 0)} 个交易日`;
      plot.select(index);
    }

    function jump(day, section) {
      const i = dates.indexOf(day);
      if (i < 0 || i > position || gone) return;
      const next = { decisions: "rules", closed: "plans" }[section] || section || "positions";
      select(i, false, next);
    }

    function show(record, section) {
      const { detail, summary } = record;
      if (section) tab = section;
      dayPanel.innerHTML = Q.runOverview(detail, summary);
      dayPanel.dataset.day = detail.day;
      const closeInfo = Q.runInfo(detail, dayPanel);
      const closeTable = Q.paperTables($(".paper-details"), {
        detail,
        config,
        account,
        filters,
        tab,
        onTab: (key) => (tab = key),
        onDay: jump,
      });
      releaseDay = () => {
        closeTable();
        closeInfo?.();
      };
      const plan = $("[data-open-tab]");
      if (plan)
        plan.onclick = () => {
          const trigger = $('[data-paper-tab="' + plan.dataset.openTab + '"]');
          trigger?.click();
          trigger?.focus({ preventScroll: true });
          trigger?.scrollIntoView({ block: "nearest" });
        };
      if (section) {
        const target = $('[data-paper-tab][aria-pressed="true"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "nearest" });
      }
    }

    // While a statement is in flight, the actual balances from this day's
    // timeline can already be shown. Never keep another day's holdings visible.
    function preview(t) {
      const ready = [
        "cash",
        "pnl",
        "returnPct",
        "available",
        "assets",
        "marketValue",
        "dailyPnl",
        "floating",
        "realized",
      ].every((key) => Number.isFinite(t[key]));
      dayPanel.setAttribute("aria-busy", "true");
      dayPanel.dataset.day = t.day;
      dayPanel.classList.toggle("rr-missing", !ready);
      dayPanel.inert = true;
      if (ready) dayPanel.innerHTML = `<section class="card paper-assets">${Q.runMetrics(t)}</section>`;
      else dayPanel.replaceChildren();
      loading.hidden = false;
      loading.textContent = "正在读取 " + date(t.day) + " 的持仓和交易…";
    }
    function complete() {
      dayPanel.removeAttribute("aria-busy");
      dayPanel.classList.remove("rr-missing");
      dayPanel.inert = false;
      loading.hidden = true;
    }
    async function load(index, section, signal) {
      const day = dates[index];
      try {
        const data = cache.get(day) || (await Q.paper.day(account.id, day, signal));
        if (signal.aborted) return;
        if (data.detail?.day !== day || data.detail.assets !== timeline[index].assets)
          throw Error("当日日结与收益曲线不一致，请重新打开任务");
        // Bound memory even when the strategy selects the full market.
        cache.delete(day);
        cache.set(day, data);
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        complete();
        show(data, section);
      } catch (error) {
        if (signal.aborted) return;
        complete();
        dayPanel.innerHTML = `<p class="card btr-message" role="alert">${date(day)}　${esc(error.message)}
          <button type="button" class="btr-link" data-retry>重新读取</button></p>`;
        $("[data-retry]").onclick = () => {
          cache.delete(day);
          select(index, false, section, true);
        };
      }
    }
    function select(index, moving = false, section, force = false) {
      if (gone || !timeline[index] || (index === position && !section && !force)) return;
      clearTimeout(timer);
      query?.abort();
      const { signal } = (query = new AbortController());
      releaseDay?.();
      releaseDay = null;
      sync(index);
      const day = dates[index];
      if (!cache.has(day)) {
        preview(timeline[index]);
      }
      // The export cutoff always follows the selected statement, even when
      // the table is still loading. A later response cannot change this date.
      onDay?.(day);
      if (moving && !cache.has(day)) timer = setTimeout(() => load(index, section, signal), 35);
      else load(index, section, signal);
    }
    function keys(e) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      if (e.target !== document.body && !root.contains(e.target)) return;
      if (
        e.target.closest("input,select,textarea,[contenteditable],.pp-stock") ||
        document.querySelector("dialog[open]")
      )
        return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        select(position + (e.key === "ArrowLeft" ? -1 : 1), e.repeat);
      } else if (e.target === graph && (e.key === "Home" || e.key === "End")) {
        e.preventDefault();
        select(e.key === "Home" ? 0 : last);
      }
    }
    document.addEventListener("keydown", keys);
    range.oninput = () => select(+range.value, true);
    $("[data-first]").onclick = () => select(0);
    $("[data-last]").onclick = () => select(last);
    if ($("[data-original]")) $("[data-original]").onclick = () => select(priorEnd);
    select(firstIndex < 0 ? last : firstIndex);
    return () => {
      gone = true;
      clearTimeout(timer);
      query?.abort();
      releaseDay?.();
      plot.destroy();
      document.removeEventListener("keydown", keys);
      root.remove();
    };
  };
})();
