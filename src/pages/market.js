(() => {
  "use strict";
  const Q = window.QL;
  const P = Q.marketPlot,
    V = Q.marketView;
  const { icon, date, num, pct, tone, esc } = Q;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  function template() {
    return `<div class="qlm-strip" aria-label="选择指数"></div>
      <div class="qlm-layout">
        <section class="card qlm-chart">
          <div class="qlm-head between">
            <div class="row"><h2 class="qlm-name"></h2><small class="qlm-date" aria-label="查看日期"></small></div>
            <div class="tabs qlm-periods" aria-label="显示交易日数"></div>
          </div>
          <div class="qlm-legend">
            <div class="qlm-quotes"></div>
            <div class="qlm-averages">${P.averages
              .map(
                (
                  n
                ) => `<button data-ma="${n}" aria-pressed="true" title="显示或隐藏 ${n} 日均线" style="--ma:${P.colors[n]}">
              <i></i>MA${n} <span>—</span></button>`
              )
              .join("")}</div>
          </div>
          <div class="qlm-plots" tabindex="0" role="group" aria-label="指数图表，左右方向键查看交易日，回车选定日期">
            <div class="qlm-pane qlm-price"></div>
            <div class="qlm-band"><h3>指数成交量</h3><b class="qlm-vol-number"></b></div>
            <div class="qlm-pane qlm-volume"></div>
            <div class="qlm-band qlm-toolbar">
              <h3>上涨家数</h3>
              <div class="tabs qlm-scope" aria-label="统计范围"></div>
              <span class="qlm-range muted"></span><div class="qlm-number"></div>
            </div>
            <div class="qlm-pane qlm-rising"></div>
            <div class="qlm-axis"></div>
            <div class="qlm-cursor" hidden><i></i><i></i></div>
            <div class="qlm-preview" hidden></div>
          </div>
        </section>
        <aside class="qlm-side">
          <section class="card qlm-sentiment"></section>
          <section class="card qlm-sectors">
            <div class="between"><h2>板块表现</h2><div class="tabs" aria-label="分组方式">
              ${V.tabs(
                [
                  ["board", "板块"],
                  ["sector", "行业"],
                ],
                "kind",
                "board"
              )}
            </div></div>
            <div class="qlm-columns"><span></span><button data-sort></button><span>上涨 / 可比</span></div>
            <div class="qlm-list"></div>
            <small class="muted qlm-source"></small>
          </section>
        </aside>
      </div>`;
  }

  Q.pages.market = (root) => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const controls = document.querySelector("#top .page-tools");
    const $ = (selector) => root.querySelector(selector);
    const state = (Q.state.market ??= {
      day: null,
      selected: 0,
      count: 80,
      follow: false,
      kind: "board",
      order: -1,
    });
    const enabled = new Set(P.averages);
    let days, dates, end, scope, area, panels, layout, observer, drag, hover, updateCards, groups;
    let indices,
      stats,
      checking = false;
    const requests = {};
    const index = () => indices[state.selected];
    const dayAt = () => dates[hover ?? dates.length - 1];

    function message(part) {
      const req = requests[part];
      if (req?.loading) return part === "stats" ? "正在统计个股行情…" : "正在读取指数行情…";
      if (req?.failed) return part === "stats" ? "个股统计读取失败" : "指数行情读取失败";
      if (part === "stats" && !stats.get(dayAt())?.covered)
        return scope === "all" ? "暂无个股行情" : "缺少" + area + "个股行情";
      return "";
    }

    function updateGroups() {
      groups = V.groups($(".qlm-sectors"), stats.get(dayAt()), state.kind, state.order, message("stats"));
    }

    function readouts() {
      const i = hover ?? dates.length - 1;
      const day = dates[i];
      const b = index().rows.get(day);
      const m = stats.get(day),
        prev = stats.get(days[end - dates.length + i]);
      updateCards(day, i);
      $(".qlm-date").textContent = date(day);
      const loading = message("index");
      $(".qlm-quotes").innerHTML = loading
        ? esc(loading) + (requests.index?.failed ? V.retry("index") : "")
        : !b
          ? "当日暂无指数日线"
          : [
              ["开", b.open],
              ["高", b.high],
              ["低", b.low],
              ["收", b.close],
            ]
              .map(
                ([label, v]) =>
                  `<span>${label} <b class="${tone(b.prevClose == null ? 0 : v - b.prevClose)}">${num(v)}</b></span>`
              )
              .join("") + `<b class="${tone(b.change)}">${pct(b.change)}</b>`;
      for (const button of root.querySelectorAll("[data-ma]")) {
        button.querySelector("span").textContent = num(b?.ma[button.dataset.ma]);
      }
      const vol = $(".qlm-vol-number");
      vol.className = "qlm-vol-number " + tone(b ? b.close - b.open : 0);
      vol.textContent = P.volume(b?.volume, index().volumeUnit);
      const msg = message("stats");
      $(".qlm-number").innerHTML = m?.total
        ? `<strong class="up">${V.int(m.up)} 家</strong>${V.delta(m.up, prev?.up, (v) => V.int(v) + " 家")}`
        : '<span class="muted">—</span>';
      $(".qlm-sentiment").innerHTML = V.metrics(m, prev, area, day, msg, requests.stats?.failed);
      updateGroups();
      const cursor = $(".qlm-cursor");
      cursor.hidden = hover == null || !layout;
      if (!cursor.hidden) {
        cursor.style.left = layout.x(i) + "px";
        const point = (el, pane, y) => {
          el.hidden = !Number.isFinite(y);
          if (!el.hidden) el.style.top = $(pane).offsetTop + y + "px";
        };
        point(cursor.firstChild, ".qlm-price", b ? layout.priceY?.(b.close) : null);
        point(cursor.lastChild, ".qlm-rising", m?.total ? layout.riseY?.(m.up) : null);
      }
    }

    function draw() {
      layout = P.draw(panels, {
        dates,
        index: index(),
        stats,
        enabled: [...enabled],
        scope,
        indexMessage: message("index"),
        statsMessage: message("stats"),
      });
      readouts();
    }

    function render() {
      $(".qlm-name").textContent = index().name + " · 日 K";
      $(".qlm-periods").innerHTML = V.tabs(
        [40, 80, 160].map((n) => [n, n + " 日"]),
        "count",
        state.count
      );
      $(".qlm-scope").innerHTML = V.tabs(
        [
          ["all", "本地综合"],
          ["follow", "跟随指数"],
        ],
        "scope",
        state.follow ? "follow" : "all"
      );
      $(".qlm-range").textContent = state.follow ? area : "";
      updateCards = V.cards($(".qlm-strip"), indices, dates, state.selected);
      draw();
    }

    function inspect(i) {
      if (hover === i) return;
      hover = i;
      readouts();
    }
    function calendar(step) {
      Q.tradingDay(controls, days, days[end], selectDay, "行情");
      if (step) controls.querySelector('[data-step="' + step + '"]')?.focus({ preventScroll: true });
    }
    function selectDay(day, step) {
      if (!day || day === days[end]) {
        inspect(null);
        return;
      }
      state.day = day === days.at(-1) ? null : day;
      end = days.indexOf(day);
      calendar(step);
      showWindow();
    }

    // Each region can fail or be retried separately. Never mix observations
    // from two versions, and keep late responses out of a newer date range.
    function request(part, force) {
      const prior = requests[part];
      const key = [Q.version, Q.indexVersion, part === "stats" ? scope : ""].join("/");
      const start = end - dates.length + 1;
      if (!force && prior?.key === key && prior.start <= start && prior.end >= end) return;
      prior?.controller.abort();
      const controller = new AbortController();
      const req = { key, start, end, loading: true, controller };
      requests[part] = req;
      const params = {
        date: days[end],
        count: dates.length,
        version: Q.version,
        indexVersion: Q.indexVersion,
      };
      const isIndex = part === "index";
      if (isIndex) indices = P.prepare([], []);
      else stats = new Map();
      const promise = isIndex
        ? Q.marketIndexBars(params, controller.signal)
        : Q.marketBreadth({ ...params, scope }, controller.signal);
      promise
        .then((response) => {
          if (controller.signal.aborted) return;
          if (response.version !== Q.version || response.indexVersion !== Q.indexVersion) return check(true);
          if (isIndex)
            indices = P.prepare(days.slice(Math.max(0, start - 19), req.end + 1), response.indices);
          else stats = new Map(response.rows.map((row) => [row.date, row]));
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          req.failed = true;
          if (error.status === 409) check(true);
        })
        .finally(() => {
          if (controller.signal.aborted) return;
          req.loading = false;
          render();
        });
    }

    function showWindow(retry) {
      hover = null;
      dates = days.slice(Math.max(0, end - state.count + 1), end + 1);
      const selected = P.benchmarks[state.selected];
      scope = state.follow ? selected.scope : "all";
      area = state.follow ? selected.label : "本地综合";
      request("index", retry === "index");
      request("stats", retry === "stats");
      render();
    }

    function zoom(count) {
      if (count === state.count) return;
      state.count = count;
      showWindow();
    }
    function bindPlots() {
      const pick = (e) => layout.at(e.clientX - panels.getBoundingClientRect().left);
      const interactive = (e) => e.target.closest("button");
      const preview = $(".qlm-preview");
      const cancelDrag = () => {
        drag = null;
        panels.classList.remove("is-moving");
        panels.style.removeProperty("--shift");
        preview.hidden = true;
      };
      panels.onpointerdown = (e) => {
        if (e.button || !layout || interactive(e) || !e.isPrimary) return;
        drag = { x: e.clientX, pointer: e.pointerId, day: end, step: layout.step };
        panels.setPointerCapture(e.pointerId);
      };
      panels.onpointermove = (e) => {
        if (!layout) return;
        if (!drag) {
          if (!interactive(e)) inspect(pick(e));
          return;
        }
        if (e.pointerId !== drag.pointer) return;
        const dx = e.clientX - drag.x;
        if (!drag.moved && Math.abs(dx) < 5) return;
        drag.moved = true;
        inspect(null);
        drag.day = clamp(end - Math.round(dx / drag.step), dates.length - 1, days.length - 1);
        panels.classList.add("is-moving");
        panels.style.setProperty("--shift", (end - drag.day) * drag.step + "px");
        preview.hidden = false;
        preview.textContent = "截至 " + date(days[drag.day]);
      };
      panels.onpointerup = (e) => {
        if (!drag || e.pointerId !== drag.pointer) return;
        const day = drag.moved ? days[drag.day] : dates[pick(e)];
        cancelDrag();
        selectDay(day);
      };
      panels.onlostpointercapture = panels.onpointercancel = cancelDrag;
      panels.onpointerleave = () => {
        if (!drag) inspect(null);
      };
      panels.onblur = () => {
        if (!drag) inspect(null);
      };
      panels.onkeydown = (e) => {
        if (interactive(e)) return;
        if (e.key === "Enter") return selectDay(dayAt());
        if (e.key === "Escape") return inspect(null);
        if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        const i = (hover ?? dates.length - 1) + (e.key === "ArrowLeft" ? -1 : 1);
        inspect(e.key === "Home" ? 0 : e.key === "End" ? dates.length - 1 : clamp(i, 0, dates.length - 1));
      };
      panels.addEventListener(
        "wheel",
        (e) => {
          if (!layout || drag || interactive(e) || !e.deltaY || e.ctrlKey) return;
          const n = clamp(
            Math.round(dates.length * (e.deltaY > 0 ? 1.25 : 0.8)),
            Math.min(10, end + 1),
            Math.min(400, end + 1)
          );
          if (n === dates.length) return;
          e.preventDefault();
          zoom(n);
        },
        { passive: false, signal }
      );
    }

    function click(e) {
      const button = e.target.closest("button");
      if (!button || button.disabled) return;
      const d = button.dataset;
      if (d.index) {
        state.selected = P.benchmarks.findIndex((item) => item.code === d.index);
        showWindow();
      } else if (d.scope) {
        state.follow = d.scope === "follow";
        showWindow();
      } else if (d.count) zoom(+d.count);
      else if (d.ma) {
        const n = +d.ma;
        if (enabled.has(n)) enabled.delete(n);
        else enabled.add(n);
        button.setAttribute("aria-pressed", enabled.has(n));
        draw();
      } else if (d.kind || "sort" in d) {
        if (d.kind) state.kind = d.kind;
        else state.order *= -1;
        updateGroups();
      } else if ("coverage" in d) {
        V.coverage(stats.get(dayAt()), area);
      } else if (d.group) {
        Q.marketMembers({
          day: dayAt(),
          version: Q.version,
          scope,
          kind: groups.kind,
          group: groups.sorted[+d.group],
          onRefresh: () => check(true),
        });
      } else if (d.retry === "all") check(true);
      else if (d.retry) showWindow(d.retry);
    }
    function reset() {
      observer?.disconnect();
      for (const req of Object.values(requests)) req.controller.abort();
      delete requests.stats;
      delete requests.index;
      drag = null;
    }
    function mount() {
      reset();
      days = Q.marketDays;
      controls.replaceChildren();
      controls.className = "page-tools screen-day qlm-day";
      if (!days?.length) {
        root.innerHTML = `<section class="card pad empty-block">${icon("chart-candlestick", 32)}
          ${!days || Q.indexVersion === "error" || Q.version === "error" ? "暂时无法读取本地行情" : "暂无本地行情"}
          <div class="row"><a class="blue" href="#data">数据中心</a>${V.retry("all")}</div></section>`;
        return;
      }
      if (!days.includes(state.day)) state.day = null;
      end = state.day ? days.indexOf(state.day) : days.length - 1;
      calendar();
      root.innerHTML = template();
      panels = $(".qlm-plots");
      for (const b of root.querySelectorAll("[data-ma]"))
        b.setAttribute("aria-pressed", enabled.has(+b.dataset.ma));
      bindPlots();
      showWindow();
      observer = new ResizeObserver(draw);
      observer.observe(panels);
    }
    async function check(force = false) {
      if (signal.aborted || checking || (!force && document.hidden)) return;
      checking = true;
      try {
        if (!force) {
          const status = await Q.marketStatus(signal);
          if (status.version === Q.version && status.indexVersion === Q.indexVersion) return;
        }
        await Q.loadMarket(signal);
        if (!signal.aborted) mount();
      } catch {
        if (signal.aborted) return;
        if (days?.length) Q.toast("暂时无法更新本地行情，请稍后重试");
        else mount();
      } finally {
        checking = false;
      }
    }
    root.addEventListener("click", click, { signal });
    mount();
    check();
    const poll = setInterval(check, 45000);
    window.addEventListener("focus", () => check(), { signal });
    return () => {
      clearInterval(poll);
      lifetime.abort();
      reset();
      controls.replaceChildren();
      controls.className = "page-tools";
    };
  };
})();
