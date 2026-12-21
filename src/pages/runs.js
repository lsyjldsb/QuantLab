(() => {
  "use strict";
  const Q = window.QL;
  const { esc, icon, date, num, tone, paper, runs } = Q;
  const { uniqueName, changed } = Q.paperAccounts;
  const when = (s) => esc(s).replace(/\d{4}-\d{2}-\d{2}/g, date);
  const back = `<a href="#backtest" class="btn sm" data-list>${icon("arrow-left", 16)}返回列表</a>`;
  const detailLink = (id) => "#backtest/" + encodeURIComponent(id);
  const lastOf = (r) => r.account.dates.at(-1);
  function summary(r) {
    const s = r.summary,
      c = r.config;
    const stat = (label, value, text, cls = "") =>
      `<div><span>${label}</span><strong><span class="${cls}">${value}</span></strong><small>${text}</small></div>`;
    return `<div class="btr-core">
      ${stat("区间净收益率", Q.backtestPct(s.returnPct), "净盈亏 " + (s.pnl > 0 ? "+" : "") + num(s.pnl) + " 元", s.pnl ? tone(s.pnl) : "")}
      ${stat("期末总资产（元）", num(s.assets), "初始资金 " + num(c.initial) + " 元", s.pnl ? tone(s.pnl) : "")}
      ${stat("已平仓胜率", s.winRate == null ? "—" : num(s.winRate) + "%", "盈利 " + s.wins + " · 持平 " + s.flat + " · 亏损 " + s.losses + " · 未平仓 " + s.open)}
      ${stat("实际持股天数 / 交易日", s.holdingDays + " <em>/</em> " + s.totalDays, "按收盘持仓统计 · 空仓 " + (s.totalDays - s.holdingDays) + " 天")}
    </div>`;
  }

  function extend(row, onStart) {
    const start = row.checkedEnd;
    const days = Q.days.filter((d) => (start ? d > start : d >= row.day));
    if (!days.length) return Q.toast("已计算至最新交易日");
    const latest = days.at(-1);
    const pending = days.includes(row.target) ? row.target : null;
    const d = Q.modal(
      "继续跟踪",
      `<div class="rl-target stack">
      <div><h3>${esc(row.name)}</h3><p class="muted">${start ? "已计算至 " + date(start) : "从 " + date(row.day) + " 空仓开始"} · 行情至 ${date(latest)}</p></div>
      <div class="row rl-quick"><button class="btn sm" data-next>计算下一交易日</button>
      <button class="btn sm" data-latest>更新至最新</button></div>
      <div class="between"><b>更新至指定日期</b><div class="paper-day row"></div></div>
      <input type="range" aria-label="选择跟踪日期" min="0" max="${days.length - 1}" ${days.length === 1 ? "disabled" : ""}>
      <div class="paper-hint"></div>
      <div class="row"><button class="btn" data-cancel>取消</button><button class="btn primary" data-advance></button></div>
    </div>`,
      { width: 495 }
    );
    const $ = (s) => d.querySelector(s),
      slider = $("input[type=range]"),
      submit = $("[data-advance]");
    let target = pending || latest;
    const set = Q.tradingDay($(".paper-day"), days, target, select, "目标", {
      showLatest: false,
      onRequest(day) {
        const t = days.findLast((x) => x <= day);
        if (
          !t ||
          day > latest ||
          !Number.isFinite(Date.parse(day)) ||
          new Date(day).toISOString().slice(0, 10) !== day
        ) {
          submit.disabled = true;
          $(".paper-hint").textContent = "请选择可更新区间内的有效日期。";
          return;
        }
        if (day !== t) Q.toast("休市日已调整为 " + date(t));
        select(t);
      },
    });
    function select(day) {
      target = day;
      set(day);
      slider.value = days.indexOf(day);
      slider.setAttribute("aria-valuetext", date(day));
      $(".paper-hint").textContent =
        date(days[0]) +
        " 至 " +
        date(day) +
        "，共 " +
        (days.indexOf(day) + 1) +
        " 个交易日。沿用原设置，保留已有持仓和委托。";
      submit.disabled = false;
      submit.textContent = "确认更新";
      $("[data-next]").setAttribute("aria-pressed", day === days[0]);
      $("[data-latest]").setAttribute("aria-pressed", day === latest);
    }
    select(target);
    slider.oninput = () => select(days[slider.value]);
    $("[data-next]").onclick = () => select(days[0]);
    $("[data-latest]").onclick = () => select(latest);
    $("[data-cancel]").onclick = () => d.close();
    submit.onclick = async () => {
      d.querySelector(".rl-target").inert = true;
      submit.disabled = true;
      try {
        const state = await paper.advance({ id: row.id, asOf: start }, target);
        d.close();
        onStart(state);
      } catch (e) {
        d.querySelector(".rl-target").inert = false;
        submit.disabled = false;
        Q.toast(e.message);
      }
    };
  }

  function migrate(r, rows, onStart) {
    const d = Q.modal(
      "继续跟踪旧版回测",
      `<form class="rl-edit stack">
      <p>这条旧记录没有保存继续计算所需的委托和规则进度。先逐日核对 ${r.timeline.length} 个交易日，一致后另存为可跟踪任务。原回测保留。</p>
      <label>新任务名称<input required maxlength="40" value="${esc(uniqueName(rows, r.name.slice(0, 34) + " · 跟踪"))}"></label>
      <div class="row"><button class="btn" type="button">取消</button><button type="submit" class="btn primary">核对并另存</button></div>
    </form>`,
      { width: 490 }
    );
    const form = d.querySelector("form");
    form.querySelector("button").onclick = () => d.close();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (form.inert) return;
      form.inert = true;
      try {
        const state = await paper.create(
          { name: form.querySelector("input").value.trim(), note: r.note },
          { unified: true, fromBacktest: r.id, mode: "replay" }
        );
        d.close();
        onStart(state);
      } catch (e) {
        form.inert = false;
        Q.toast(e.message);
      }
    };
  }

  Q.pages.backtest = (root) => {
    const tools = document.querySelector("#top .page-tools");
    const [, part, key] = location.hash.slice(1).split("/");
    if (!part) return Q.taskList(root, tools);
    let gone = false,
      release,
      timer,
      count = 0;
    const signal = new AbortController();
    const $ = (s) => root.querySelector(s);
    const creating = part === "new";
    const original = key === "original";
    tools.innerHTML = back;
    const open = (id) => {
      if (gone) return;
      const hash = detailLink(id);
      if (location.hash === hash) Q.render();
      else location.hash = hash;
    };
    const error = (e) => {
      if (gone) return;
      const alert = $("[data-problem]");
      if (!alert) return;
      alert.hidden = false;
      alert.innerHTML = `<span>${when(e.message || e)}</span><button class="btn sm" data-refresh>刷新</button>`;
      alert.querySelector("button").onclick = Q.render;
    };
    function clear() {
      release?.();
      release = undefined;
      root.innerHTML = `<div class="bt-feedback between" role="alert" data-problem hidden></div>
        <div data-state hidden></div><div class="run-view stack"><p class="card rl-loading">正在读取任务…</p></div>`;
    }
    function goNew(rows, source) {
      if (!Q.days.length) throw Error("没有可用的个股行情，请在数据中心检查行情。");
      const initialConfig = source ? { ...source.config, note: source.note } : undefined;
      const host = $(".run-view");
      const base = source
        ? source.name.slice(0, 34) + " · 副本"
        : (Q.backtestOptions("select")[0]?.name || "策略") + " · 回测";
      host.innerHTML = `<div class="rl-new-title row"><h2>${source ? "复制参数新建" : "新建回测"}</h2><small>${source ? "仅复制设置，从起始日空仓计算。" : "行情更新至 " + date(Q.days.at(-1))}</small></div><div data-form></div>`;
      let busy = false;
      const form = Q.backtestSettings($("[data-form]"), {
        initialConfig,
        defaultName: uniqueName(rows, base),
        suggestName: source ? undefined : (label) => uniqueName(rows, label + " · 回测"),
        onChange: () => {
          $("[data-problem]").hidden = true;
        },
        onRun: async (value) => {
          if (gone || busy) return;
          busy = true;
          form.busy(true);
          host.inert = true;
          try {
            const state = await paper.create(value, { unified: true });
            Q.resetTaskFilters();
            open(state.account.id);
          } catch (e) {
            if (!gone) {
              host.inert = false;
              form.busy(false);
              busy = false;
              error(e);
              window.scrollTo(0, 0);
            }
          }
        },
      });
      release = form.destroy;
    }
    function progress(id, j) {
      const box = $("[data-state]");
      box.hidden = false;
      box.className = "bt-state";
      box.innerHTML = `<div role="status">${j.replay ? "逐日核对原回测" : "正在计算"} · ${date(j.processing)}　${j.completed} / ${j.total} 个交易日<progress value="${j.completed}" max="${j.total}"></progress></div>
      <button class="btn sm" data-stop>停止计算</button>`;
      box.querySelector("button").onclick = async (e) => {
        clearTimeout(timer);
        e.currentTarget.disabled = true;
        try {
          await paper.stop(j.id);
        } catch (ex) {
          error(ex);
        }
        poll(id);
      };
    }
    async function poll(id) {
      if (gone) return;
      const version = ++count;
      try {
        const state = await paper.status(id);
        if (gone || version !== count) return;
        if (state.job?.status === "running" && state.job.accountId === id) {
          progress(id, state.job);
          window.scrollTo(0, 0);
          timer = setTimeout(() => poll(id), 450);
          return;
        }
        if (state.account?.id === id) return open(id);
        $("[data-state]").hidden = true;
        if (state.job?.replay) {
          $(".run-view").innerHTML = '<div class="card rl-loading">原回测和已有任务均保留。</div>';
          return error(state.job.message || "已停止核对，未创建任务。");
        }
        throw Error("任务已变化，请返回列表查看。");
      } catch (e) {
        error(e);
      }
    }
    function start(state) {
      if (gone) return;
      const id = state.job?.accountId || state.account?.id;
      if (id !== part || original) {
        open(id);
        return;
      }
      if (state.job?.status !== "running") return open(id);
      progress(id, state.job);
      const track = $("[data-track]");
      if (track) track.disabled = true;
      poll(id);
    }
    function detail(r, row, rows) {
      const c = r.config;
      const last = lastOf(r);
      const canContinue = Q.days.at(-1) > row.checkedEnd && !row.interruption;
      const running = row.job?.status === "running";
      const extended = row.end < row.checkedEnd && r.account.dates.includes(row.end);
      const drift = changed(c);
      const title = esc(r.name);
      tools.innerHTML = `<div class="row rl-tools">${back}<button class="btn sm" data-report>${icon("download", 16)}导出报告</button>
        <button class="btn sm primary" data-track ${canContinue && !running ? "" : "disabled"}>${icon("calendar-clock", 16)}${canContinue || running ? "继续跟踪" : row.interruption ? "已中断" : "已是最新"}</button></div>`;
      const host = $(".run-view");
      host.innerHTML = `<section class="card rl-summary">
        <div class="between rl-titlebar">
          <div class="row"><h2>${title}</h2>${
            extended
              ? `<div class="rl-modes row">
            <a href="${detailLink(row.id)}" aria-selected="${!original}">全部记录</a>
            <a href="${detailLink(row.id)}/original" aria-selected="${original}">原区间</a></div>`
              : ""
          }
            <small>${date(c.day)} 至 ${date(last)}</small></div>
          <div class="row"><button class="btr-link" data-config>${icon("settings-2", 15)} 查看设置</button>
            <a class="btr-link" href="#backtest/new/${esc(r.id)}">${icon("copy", 15)} 复制参数新建</a></div>
        </div>
        <div class="row rl-tags"><span class="tag">选股 · ${esc(c.selector.name)}</span><span class="tag">交易 · ${esc(c.item.name)}</span>
        <span class="tag">${Q.tradeInfo.single.matches(c.item.params) ? Q.tradeInfo.single.riskName : c.risks.length ? "风控 · " + esc(c.risks.map((x) => x.name).join("、")) : "不启用风控"}</span>${r.note ? `<small>${esc(r.note)}</small>` : ""}</div>
        ${drift ? `<p class="rl-drift">${esc(drift)}</p>` : ""}
        ${summary(r)}
        </section><div data-review></div>`;
      let day = last;
      const report = tools.querySelector("[data-report]");
      report.onclick = () => Q.paperExport(r.account, day, r.originalEnd);
      tools.querySelector("[data-track]").onclick = () =>
        row.legacy ? migrate(r, rows, start) : extend(row, start);
      $("[data-config]").onclick = () => Q.intervalConfig(r);
      release = Q.runReview($("[data-review]"), r, {
        onDay: (d) => {
          day = d;
        },
      });
    }
    async function load() {
      clear();
      try {
        const [data, info] = await Promise.all([
          runs.list(signal.signal),
          Q.marketStatus(signal.signal).catch(() => null),
          Q.refreshLibrary().catch(() => null),
        ]);
        if (gone) return;
        if (info && info.version !== Q.version) await Q.loadMarket();
        if (gone) return;
        const rows = data.rows;
        const id = creating ? key : part;
        const row = rows.find((r) => r.id === id);
        if (creating) {
          let source;
          if (id) {
            if (!row) throw Error("原任务已移除，请返回列表。");
            if (row.checkedEnd) source = await runs.result(id, null, signal.signal);
            else {
              const { account } = await paper.status(id);
              if (account?.id !== id) throw Error("原任务已变化，请返回列表。");
              source = { name: row.name, note: row.note, config: account.config };
            }
          }
          if (!gone) goNew(rows, source);
          return;
        }
        if (!row) {
          const current = await paper.status(id);
          if (gone) return;
          if (current.account?.id === id) return Q.render();
          if (current.job?.accountId === id && current.job.replay) {
            $(".run-view").innerHTML = "";
            return poll(id);
          }
          throw Error("没有找到这条任务，请返回列表。");
        }
        if (row.error) throw Error(row.error);
        if (row.job?.status === "running") {
          progress(id, row.job);
          timer = setTimeout(() => poll(id), 450);
        } else if (row.target || row.interruption) {
          const msg = row.interruption?.reason || row.job?.message || "上次计算已停止";
          const box = $("[data-state]");
          box.hidden = false;
          box.className = "bt-feedback between";
          box.innerHTML = `<span>${when(msg)} · ${row.checkedEnd ? "已保留至 " + date(row.checkedEnd) : "尚无完整日结"}。</span>${row.target ? '<button class="btn sm" data-resume>继续计算</button>' : ""}`;
          if (row.target) box.querySelector("button").onclick = () => extend(row, start);
        }
        if (!row.checkedEnd) {
          $(".run-view").innerHTML =
            `<section class="card rl-loading">${esc(row.name)} · ${row.target ? "等待首个完整交易日" : "尚未计算"}</section>`;
          if (!row.target) {
            const button = document.createElement("button");
            button.className = "btn sm";
            button.textContent = "开始计算";
            button.onclick = () => extend(row, start);
            $(".run-view section").append(button);
          }
          return;
        }
        const r = await runs.result(id, original && row.end < row.checkedEnd ? row.end : null, signal.signal);
        if (!gone) detail(r, row, rows);
      } catch (e) {
        if (!gone) {
          $(".run-view").innerHTML = "";
          error(e);
        }
      }
    }
    load();
    return () => {
      gone = true;
      signal.abort();
      clearTimeout(timer);
      release?.();
    };
  };
})();
