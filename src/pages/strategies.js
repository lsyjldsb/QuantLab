(() => {
  "use strict";
  const Q = window.QL,
    { icon, esc } = Q;
  const { overview, missing, labels, actions } = Q.strategyInfo;
  const columns = {
    select: ["股票范围", "核心条件", "评分与排名"],
    trade: ["选择对象", "怎么分配", "加减仓与退出"],
    risk: ["检查对象", "触发条件", "限制与解除"],
  };
  const filters = {
    select: { simple: "仅筛选", score: "仅评分", rank: "仅排名", both: "评分和排名" },
    trade: { ...actions, pending: "待补充" },
    risk: Q.riskInfo?.actions || Q.strategyInfo.restrictions,
  };
  const glyphs = { select: "list-filter", trade: "chart-no-axes-combined", risk: "shield-check" };
  const glyph = (s) => (s.kind === "select" ? Q.selectionView.glyph(s) : glyphs[s.kind]);
  const feature = (s) =>
    s.kind === "select"
      ? s.ranking
        ? s.scoring
          ? "both"
          : "rank"
        : s.scoring
          ? "score"
          : "simple"
      : s.kind === "trade"
        ? s.params.rules
          ? "rules"
          : s.params.action || "pending"
        : s.params.action || "total";
  const badge = (s) =>
    `<span class="qs-source ${s.builtin ? "" : "own"}">${s.builtin ? "内置" : "自定义"}</span>`;
  const button = (id, glyph, label, compact = false, primary = false) =>
    `<button class="${compact ? "icon-btn" : "btn sm"} ${primary ? "primary" : ""}" title="${label}" aria-label="${label}" data-action="${id}">${icon(glyph, 16)}${compact ? "" : label}</button>`;
  const { single } = Q.tradeInfo;
  const buttons = (s, full = false) =>
    single.matches(s.params)
      ? `<div class="qs-ops">${full ? "" : button("detail", "book-open", "详情")}${button("delete", "trash-2", "删除", !full)}</div>`
      : `<div class="qs-ops">${s.kind === "risk" ? button("combine", "play", "预演", false, full) : s.type === "rules" ? button("check", "play", "核对", false, full) : s.kind === "select" ? button("trial", "play", "试跑", false, full) : ""}${!s.builtin ? button("edit", "pencil", "编辑", (s.type === "rules" || s.kind !== "trade") && !full) : ""}${button("copy", "copy", "复制", !full)}${s.builtin ? "" : button("delete", "trash-2", "删除", !full)}</div>`;
  const viewState = {};
  let lastKind = "select";
  Q.pages.strategies = (root) => {
    let kind = lastKind;
    const top = document.querySelector("#top .page-tools");
    top.innerHTML = `<button class="btn qs-library">${icon("book-open", 17)}我的条件</button><button class="btn primary qs-compose">${icon("flask-conical", 17)}组合预演</button>`;
    top.querySelector(".qs-library").onclick = () => Q.conditionPicker({ manager: true });
    top.querySelector(".qs-compose").onclick = () => Q.tradeTrial();
    const $ = (s) => root.querySelector(s);
    const list = () => Q.strategies(kind);
    const tabs = () =>
      Object.entries(labels)
        .map(
          ([id, label]) =>
            `<button data-kind="${id}" aria-pressed="${kind === id}">${icon(glyphs[id], 17)}${label}<span>${Q.strategies(id).length}</span></button>`
        )
        .join("");
    const state = () => (viewState[kind] ??= { search: "", source: "", filter: "", scroll: 0 });
    function openEditor(item, copy = false) {
      Q.strategyEditor({
        kind,
        item,
        copy,
        onSave: (created) => {
          if (created) {
            delete viewState[kind];
            render();
          } else renderRows();
        },
      });
    }
    function trial(item) {
      const d = Q.modal("选股试跑 · " + item.name, '<div class="qs-play"></div>', { width: 1150 });
      const session = Q.strategyTrial(d.querySelector(".qs-play"), { getStrategy: async () => item });
      d.addEventListener("close", () => session.destroy());
      session.run();
    }
    function remove(item) {
      const active = kind === "select" && Q.state.select === item.id;
      const d = Q.modal(
        "删除" + labels[kind],
        `<p>确定删除「${esc(item.name)}」吗？</p>
      <p class="qs-note">${active ? "策略选股页正在使用它，删除后需要重新选择策略。" : single.matches(item.params) ? "删除后不能从交易策略列表直接选择它。已有回测保留原始设置和记录。" : "暂无其他页面引用这条定义。"}</p>
      <div class="qe-actions"><button class="btn">取消</button><button class="btn primary">确认删除</button></div>`,
        { width: 435 }
      );
      d.querySelector(".btn").onclick = () => d.close();
      d.querySelector(".primary").onclick = async (e) => {
        e.currentTarget.disabled = true;
        try {
          await Q.changeLibrary("delete", { id: item.id });
          if (active) Q.choose(kind, "");
          d.close();
          renderRows();
          Q.toast("已删除" + labels[kind]);
        } catch (err) {
          d.querySelector(".primary").disabled = false;
          Q.toast(err.message);
        }
      };
    }
    function details(item) {
      const p = item.params;
      const extras =
        kind === "select"
          ? [
              ["股票范围", item.scope],
              ["计算口径", item.pricing || "日线 · 不复权 · MACD 12 / 26 / 9"],
              ["入选条件", overview(item)[1]],
              ["评分", item.scoring || "不评分"],
              ["最低得分", item.scoring && p.minScore != null ? p.minScore + " 分" : null],
              ["排名", item.ranking || "不排名"],
              ["评分公式", p.scoreExpr],
              ["排名公式", p.rankExpr],
              ...(p.factors || []).map((f) => [
                f.label,
                f.expr + " · " + f.weight + "% · " + (f.direction === "asc" ? "越低越好" : "越高越好"),
              ]),
            ]
          : [
              ...(kind === "risk" ? ["检查对象", "触发条件", "限制动作", "解除条件"] : columns[kind]).map(
                (c, i) => [c, overview(item)[i]]
              ),
              ["交易动作", actions[p.action]],
              ["资金权重", p.weightExpr],
              [
                "数据不足",
                item.type === "guard"
                  ? p.missing === "skip"
                    ? "仅提示，跳过本次判断"
                    : "暂停受影响的新增买入，保留独立卖出"
                  : null,
              ],
            ];
      const rows = extras
        .filter(([label]) => label !== "最低得分" || p.minScore || p.scoring === "formula")
        .concat((p.conditions || []).map((c) => [c.label, c.expr]));
      if (item.type === "guard" && p.action === "bands")
        for (const b of p.bands)
          rows.push([`${b.from} ≤ 指标${b.to == null ? "" : " < " + b.to}`, `总仓位 ${b.pct}%`]);
      if (p.rules)
        for (const r of p.rules)
          rows.push([r.name, (r.enabled ? "" : "已停用 · ") + Q.tradeInfo.ruleWords(r, p)]);
      if (p.swap?.enabled) rows.push(["满仓换股", Q.tradeInfo.swapWords(p.swap)]);
      if (single.matches(p))
        rows.push(
          ["交易成本", single.fees],
          ["使用方式", "固定规则，在回测中选择这条交易策略，系统自动匹配放量探底。"]
        );
      const todo = missing(item);
      const d = Q.modal(
        labels[kind] + "详情",
        `<div class="qs-detail">
      <div class="row"><span class="qs-glyph">${icon(glyph(item), 21)}</span><h2>${esc(item.name)}</h2>${badge(item)}</div>
      <p class="muted">${esc(item.description)}</p>
      ${todo.length ? `<p class="qs-warn">待补充　${esc(todo.join("、"))}</p>` : ""}
      <dl>${rows
        .filter(([, v]) => v != null)
        .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
        .join("")}</dl>${buttons(item, true)}</div>`,
        { width: 660 }
      );
      if (kind !== "select" && !p.rules && item.type !== "guard")
        d.querySelector(".qs-ops").insertAdjacentHTML(
          "afterbegin",
          button("probe", "flask-conical", "核对触发")
        );
      d.querySelector(".qs-ops").onclick = (e) => {
        const cmd = e.target.closest("[data-action]")?.dataset.action;
        if (!cmd) return;
        if (cmd === "probe") return Q.ruleProbe(item);
        d.close();
        handle(cmd, item);
      };
    }
    function handle(cmd, item) {
      if (cmd === "delete") remove(item);
      else if (cmd === "edit" || cmd === "copy") openEditor(item, cmd === "copy");
      else if (cmd === "trial") trial(item);
      else if (cmd === "check") Q.tradeTrial(item);
      else if (cmd === "combine") Q.tradeTrial(null, item);
      else details(item);
    }
    function renderRows() {
      const { source, filter, search } = state(),
        all = list();
      const rows = all.filter((s) => {
        if (source && source !== (s.builtin ? "builtin" : "custom")) return false;
        if (
          filter &&
          feature(s) !== filter &&
          !s.params.rules?.some((r) => r.action === filter) &&
          !(filter === "pending" && missing(s).length)
        )
          return false;
        const template = Q.templates(kind).find((t) => t.type === s.type);
        return [
          s.name,
          s.description,
          template?.name,
          ...overview(s),
          s.scoring,
          s.ranking,
          actions[s.params.action],
          ...(s.params.rules || []).flatMap((r) => [
            r.name,
            actions[r.action],
            Q.tradeInfo.ruleWords(r, s.params),
            r.allocation?.weightExpr,
            ...[...r.steps, ...(r.resetConditions || [])].flatMap(function expressions(c) {
              return c.conditions ? c.conditions.flatMap(expressions) : [c.label, c.expr];
            }),
          ]),
          s.params.defaults?.weightExpr,
          ...(s.params.conditions?.map((c) => c.expr) || []),
          s.params.scoreExpr,
          s.params.rankExpr,
          s.params.weightExpr,
          ...(s.params.factors?.map((c) => c.label) || []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase());
      });
      $(".qs-tabs").innerHTML = tabs();
      const body = $(".qs-table-body"),
        area = $(".qs-table");
      const previous = area.scrollTop || state().scroll;
      body.innerHTML = rows
        .map((s) => {
          const [who, what, result, release] = overview(s);
          const description = s.builtin
            ? s.description
            : Q.library.items.find((x) => x.id === s.id)?.description ||
              (s.params.rules ? s.params.rules.filter((r) => r.enabled).length + " 条规则已启用" : what);
          return `<div class="qs-line" role="row" data-id="${esc(s.id)}">
       <div class="qs-title" role="cell"><span class="qs-glyph ${esc(s.type)}">${icon(glyph(s), 20)}</span>
       <div><div class="qs-name"><button data-action="detail">${esc(s.name)}</button>${badge(s)}</div><p title="${esc(description)}">${esc(description)}</p></div></div>
       <div role="cell">${esc(who)}${
         kind === "select"
           ? `<small>${esc(
               s.scope
                 ?.split(" · ")
                 .slice(1)
                 .filter((t) => !t.startsWith("限定"))
                 .join(" · ")
             )}</small>`
           : s.params.action && kind === "trade"
             ? `<small>${esc(actions[s.params.action])}</small>`
             : ""
       }</div>
       <div role="cell">${esc(what)}</div>
       <div role="cell">${kind === "select" ? `<span class="qs-output ${feature(s)}">${Q.selectionView.output(s)}</span>${result !== "仅筛选" ? `<small>${esc(result)}</small>` : ""}` : esc(result) + (release ? `<small>${esc(release)}</small>` : "") + (missing(s).length ? '<small class="qs-warn">待补充</small>' : "")}</div>
       ${buttons(s)}</div>`;
        })
        .join("");
      $(".qs-table-head").hidden = !rows.length;
      $(".qs-bottom").hidden = !rows.length;
      $(".qs-bottom").textContent =
        "共 " + rows.length + " " + (kind === "risk" ? "条" : "套") + labels[kind];
      if (!rows.length) {
        body.innerHTML = `<div class="qs-blank">${icon(all.length ? "search" : glyphs[kind], 34)}<h3>${all.length ? "没有找到匹配的" + labels[kind] : "还没有" + labels[kind]}</h3>
       <button class="btn sm" data-action="${all.length ? "clear" : "new"}">${all.length ? "清空筛选" : "新建" + labels[kind]}</button></div>`;
      }
      area.scrollTop = previous;
    }
    function render() {
      root.innerHTML = `${Q.library.error ? `<div class="qs-warn">${esc(Q.library.error)}</div>` : ""}<section class="qs-panel card">
     <div class="qs-tabs"></div>
     <div class="qs-tools"><label>${icon("search", 16)}<input type="search" aria-label="搜索策略" placeholder="搜索名称、备注、条件" value="${esc(state().search)}"></label>
     <select aria-label="来源" name="source"><option value="">全部来源</option><option value="builtin">内置</option><option value="custom">自定义</option></select>
     <select aria-label="按特征筛选" name="filter"><option value="">全部特征</option>${Object.entries(
       filters[kind]
     )
       .map(([k, v]) => `<option value="${k}">${v}</option>`)
       .join("")}</select>
     <button class="btn primary" data-new>${icon("plus", 17)}新建${labels[kind]}</button></div>
     <div class="qs-table" role="table" aria-label="${labels[kind]}"><div class="qs-line qs-table-head" role="row">${["名称与简介", ...columns[kind], "操作"].map((t) => `<span role="columnheader">${t}</span>`).join("")}</div>
     <div class="qs-table-body"></div></div><div class="qs-bottom"></div></section>`;
      $(".qs-tabs").onclick = (e) => {
        const tab = e.target.closest("[data-kind]");
        if (!tab) return;
        kind = lastKind = tab.dataset.kind;
        render();
      };
      $(".qs-tools input").oninput = (e) => {
        state().search = e.target.value;
        state().scroll = $(".qs-table").scrollTop = 0;
        renderRows();
      };
      for (const el of root.querySelectorAll("select")) {
        el.value = state()[el.name];
        el.onchange = () => {
          state()[el.name] = el.value;
          state().scroll = $(".qs-table").scrollTop = 0;
          renderRows();
        };
      }
      $("[data-new]").onclick = () => openEditor();
      $(".qs-table").onscroll = (e) => (state().scroll = e.target.scrollTop);
      $(".qs-table-body").onclick = (e) => {
        const cmd = e.target.closest("[data-action]")?.dataset.action;
        if (cmd === "clear") {
          delete viewState[kind];
          return render();
        }
        if (cmd === "new") return openEditor();
        const id = e.target.closest("[data-id]")?.dataset.id;
        const item = list().find((i) => i.id === id);
        if (item) handle(cmd, item);
      };
      renderRows();
    }
    render();
  };
})();
