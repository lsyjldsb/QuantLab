(() => {
  "use strict";
  const Q = window.QL,
    { icon, esc } = Q;
  const labels = { select: "选股策略", trade: "交易策略", risk: "风控规则" };
  const actions = { buy: "首次买入", add: "加仓", reduce: "减仓", sell: "清仓", adjust: "调整仓位" };
  const restrictions = {
    total: "限制总仓位",
    single: "限制单股仓位",
    pause: "暂停新建仓",
    noadd: "禁止加仓",
  };
  const timing = { next: "下一交易日开盘", close: "当日尾盘估算" };
  const baseRule = {
    macd: "快线上穿慢线",
    liquid: "快线上穿慢线",
    bottom: "均线上方放量下探回升",
    strength: "收盘价 > MA5 > MA20",
    trend: "收盘价 > MA5 > MA20",
  };
  const rankNames = { score: "得分", amount: "成交额", change: "涨跌幅", formula: "公式值" };
  const choices = (name, label, items, v) =>
    `<label>${label}<select name="${name}">${Object.entries(items)
      .map(
        ([key, text]) => `<option value="${esc(key)}" ${v === key ? "selected" : ""}>${esc(text)}</option>`
      )
      .join("")}</select></label>`;
  const field = (name, label, v, placeholder = "", text = false, max = 40) =>
    `<label>${label}<input type="${text ? "text" : "number"}" ${text ? 'maxlength="' + max + '"' : 'step="any"'} name="${name}" value="${esc(v)}" placeholder="${esc(placeholder)}"></label>`;
  const action = (id, text, glyph, style = "btn sm") =>
    `<button type="button" class="${style}" data-do="${id}">${glyph ? icon(glyph, 15) : ""}${text}</button>`;
  const joinRules = (p) => (p.conditions || []).map((c) => c.label).join(p.logic === "any" ? " 或 " : " 且 ");
  function overview(s) {
    const p = s.params;
    if (s.kind === "risk" && s.type === "guard") return Q.riskInfo.overview(p);
    const conditions = joinRules(p);
    if (s.kind === "select") {
      const scoring = p.scoring ? p.scoring !== "none" : !!s.scoring,
        ranking = p.ranking ? p.ranking !== "none" : !!s.ranking;
      const rank = rankNames[p.ranking] || (s.type === "liquid" ? "成交额" : "得分");
      const rule = [baseRule[s.type], conditions].filter(Boolean).join("，再要求");
      return [
        p.boards?.join("、") || s.scope?.split(" · ")[0] || "本地沪深股票",
        rule || "待添加条件",
        [
          scoring
            ? (p.scoring === "formula" ? "公式评分" : p.scoring === "weighted" ? "加权评分" : "模板评分") +
              (p.minScore || (p.scoring === "formula" && p.minScore === 0) ? " ≥ " + p.minScore + " 分" : "")
            : "",
          ranking ? rank + (p.direction === "asc" ? "从低到高" : "从高到低") : "",
        ]
          .filter(Boolean)
          .join(" · ") || "仅筛选",
      ];
    }
    if (s.kind === "trade") {
      if (p.rules) return Q.tradeInfo.overview(p);
      const sale = ["sell", "reduce"].includes(p.action);
      const who =
        sale || p.action === "add"
          ? "持仓股票"
          : p.order === "all"
            ? "全部入选股票"
            : p.order
              ? (p.order === "rank" ? "排名" : "成交额") + "前 " + (p.limit || "待填") + " 只"
              : p.limit
                ? "最多持有 " + p.limit + " 只"
                : "待补充";
      const how = sale
        ? p.action === "sell"
          ? "全部卖出"
          : "卖出当前持股的 " + (p.sellPct ?? "—") + "%"
        : (p.budget ? "总资产的 " + p.budget + "%" : "预算待补充") +
          (p.distribution === "weighted" ? " · 按权重" : p.distribution === "equal" ? " · 等分" : "");
      return [
        who,
        how,
        [conditions, p.days ? "持有 " + p.days + " 个交易日后卖出" : "", timing[p.time]]
          .filter(Boolean)
          .join(" · ") || "未设置",
      ];
    }
    const cap = ["single", "total"].includes(p.action || "total");
    return [
      ["total", "pause"].includes(p.action || "total") ? "整个账户" : "单只股票",
      conditions || "始终生效",
      (restrictions[p.action] || restrictions.total) + (cap ? " ≤ " + (p.maxPct ?? "—") + "%" : ""),
      p.conditions?.length ? "条件不再满足时解除" : "持续生效",
    ];
  }
  function missing(s) {
    const p = s.params;
    if (s.kind === "risk" && s.type === "guard") return [];
    if (s.kind === "trade" && p.rules) return p.rules.some((r) => r.enabled) ? [] : ["启用规则"];
    if (s.kind === "select") return [];
    if (s.kind === "risk")
      return (!p.action || ["single", "total"].includes(p.action)) && p.maxPct == null ? ["仓位上限"] : [];
    const sale = ["sell", "reduce"].includes(p.action),
      parts = [];
    if (!p.action) parts.push("交易动作");
    if (!sale && p.action !== "add" && (!p.order || (p.order !== "all" && !p.limit)))
      parts.push("选取顺序和数量");
    if (!sale && (!p.distribution || !p.budget)) parts.push("资金分配");
    if (p.action === "reduce" && !p.sellPct) parts.push("减仓比例");
    if (!p.time) parts.push("成交时间");
    return parts;
  }
  Q.strategyInfo = { overview, missing, labels, actions, restrictions, baseRule };
  const factors = ["近 3 日回落", "近 60 日表现", "量价强度", "低波动"];
  const templateDefaults = (t) => ({
    scoring: t?.scoring ? "template" : "none",
    ranking: t?.type === "liquid" ? "amount" : t?.ranking ? "score" : "none",
    ties: t?.type === "bottom" ? "code" : "share",
    direction: "desc",
    minScore: null,
  });
  const formulaKeys = { score: "score", ranking: "rank" };
  Q.strategyEditor = ({ kind, item, copy = false, onSave }) => {
    if (kind === "risk") return Q.riskEditor({ item, copy, onSave });
    if (kind === "trade") return Q.tradeEditor({ item, copy, onSave });
    const select = kind === "select",
      isEdit = item && !copy;
    const templates = Q.templates(kind);
    const template = () => templates.find((s) => s.type === draft.type);
    const stored = item && !item.builtin ? Q.library.items.find((s) => s.id === item.id) : null;
    const draft = {
      kind,
      name: item ? (copy ? item.name.slice(0, 35) + " · 副本" : item.name) : "",
      description: stored?.description || "",
      type: item?.type || (select ? "formula" : "cap"),
    };
    if (copy) {
      let n = 2;
      while (Q.strategies(kind).some((s) => s.name === draft.name))
        draft.name = item.name.slice(0, 30) + " · 副本 " + n++;
    }
    const p = (draft.params = {
      logic: "all",
      conditions: [],
      ...(select ? templateDefaults(template()) : !item ? { action: "total" } : {}),
      ...structuredClone(item?.params || {}),
    });
    if (select) {
      p.factors ??= [];
      p.weights ??= [40, 30, 20, 10];
      if (!p.minScore && p.scoring !== "formula") p.minScore = null;
    } else for (const key of ["maxPct"]) if (p[key] === "") p[key] = null;
    let current = "setup",
      dirty = true;
    const tabs = select ? { setup: "基本设置与条件", score: "评分与排名", trial: "选股试跑" } : null;
    const d = Q.modal(
      (isEdit ? "编辑" : copy ? "复制" : "新建") + labels[kind],
      `<div class="qe"><div class="qe-bar" ${!select ? "hidden" : ""}>${Object.entries(tabs || {})
        .map(([id, title], i) => `<button data-tab="${id}"><b>${i + 1}</b>${title}</button>`)
        .join("")}</div>
   <div class="qe-main"><div class="qe-form"></div><aside class="qe-summary"></aside></div>
   <div class="qe-trial" hidden></div>
   <div class="qe-foot"><span role="alert" class="qs-error"></span><div class="qe-actions">${action("cancel", "取消", null, "btn")}<span class="qe-next"></span>${action("save", "保存" + (kind === "risk" ? "规则" : "策略"), null, "btn primary")}</div></div></div>`,
      { width: select ? 1110 : 950 }
    );
    d.classList.add("qe-dialog");
    const $ = (s) => d.querySelector(s),
      form = $(".qe-form");
    function clean() {
      const obj = structuredClone(draft),
        v = obj.params;
      if (select) {
        if (v.scoring !== "template" || obj.type !== "bottom") delete v.weights;
        if (v.scoring !== "weighted") delete v.factors;
        if (v.scoring !== "formula") {
          delete v.scoreExpr;
          delete v.scoreRef;
        }
        if (v.ranking !== "formula") {
          delete v.rankExpr;
          delete v.rankRef;
        }
        if (v.scoring === "none") v.minScore = null;
        if (obj.type === "bottom") v.excludeRisk = true;
      } else if (["noadd", "pause"].includes(v.action)) delete v.maxPct;
      return obj;
    }
    const trial = select
      ? Q.strategyTrial($(".qe-trial"), {
          getStrategy: async () => {
            dirty = false;
            const obj = clean();
            return {
              ...template(),
              ...obj,
              ...(await Q.validateStrategy(obj)),
              builtin: false,
              name: obj.name.trim() || "未命名策略",
            };
          },
        })
      : null;
    d.addEventListener("close", () => trial?.destroy());
    function summary() {
      const item = clean(),
        lines = overview(item),
        todo = missing(item);
      let text = select
        ? [
            "在 " +
              lines[0] +
              " 中筛选" +
              (p.excludeRisk || draft.type === "bottom" ? "，排除风险股" : "") +
              "。",
            lines[1] + "。",
            lines[2] +
              (p.ranking !== "none" ? (p.ties === "share" ? "，同值并列" : "，同值按代码升序") : "") +
              "。",
          ]
        : [
            lines[0] + " · " + lines[2],
            lines[1],
            p.conditions.length ? "条件不再满足时解除。" : "持续限制。",
          ];
      $(".qe-summary").innerHTML =
        `<div><div class="row">${icon("file-text", 16)}<strong>规则摘要</strong></div><h3>${esc(draft.name.trim() || "未命名" + labels[kind])}</h3>${text.map((t) => `<p>${esc(t)}</p>`).join("")}${todo.length ? `<p class="qs-warn">待补充　${esc(todo.join("、"))}</p>` : ""}${!select ? "<small>仅保存规则定义，不执行交易。</small>" : dirty && trial?.hasResult ? "<small>设置已变更，请重新试跑。</small>" : ""}</div>`;
    }
    function invalidate() {
      dirty = true;
      trial?.invalidate();
      $(".qe-foot [role=alert]").textContent = "";
      summary();
    }
    function conditionList() {
      return `<section><div class="between"><h3>${select ? (template() ? "附加入选条件" : "入选条件") : "触发条件"}</h3>
     <div class="row">${action("add-condition", "添加条件", "plus")}${action("formula", "输入通达信公式", "sigma", "qs-link")}</div></div>
     ${p.conditions.length > 1 ? choices("logic", "", { all: "以下条件全部满足", any: "以下条件任一满足" }, p.logic) : ""}
     ${
       p.conditions
         .map((c, i) => {
           const source = Q.library.conditions.find((x) => x.id === c.sourceId);
           const updated = source && source.expr !== c.expr && source.kind === "boolean";
           return `<div class="qe-rule"><span>${i + 1}</span><button data-do="condition-${i}"><strong>${esc(c.label)}</strong><small>${esc(c.expr || "按运行时数据判断")}</small></button>
          ${updated ? action("adopt-" + i, "采用共用定义", "", "qs-link") : ""}
          ${action("condition-" + i, "修改", "pencil", "qs-link")}${action("remove-" + i, "", "trash-2", "icon-btn")}</div>`;
         })
         .join("") ||
       `<p class="qe-hint">${select ? (template() ? "可在模板筛选的基础上增加条件。" : "选择常用指标，或输入返回是或否的选股公式。") : "未添加条件时，每个交易日都满足触发条件。"}</p>`
     }</section>`;
    }
    function setup() {
      const name = field(
        "name",
        kind === "risk" ? "规则名称 *" : "策略名称 *",
        draft.name,
        "请输入名称",
        true
      );
      const note = field("description", "备注", draft.description, "选填，描述这条规则", true, 300);
      let html = `<section class="qe-fields">${name + note}</section>`;
      if (select) {
        const boards = ["沪市主板", "深市主板", "创业板", "科创板"].filter(
          (b) => p.boards?.includes(b) || Q.stocks.some((s) => s.board === b)
        );
        html += `<section>${choices("type", "选股方式", { formula: "自定义条件 / 通达信公式", ...Object.fromEntries(templates.map((t) => [t.type, t.name])) }, draft.type)}
       ${template() ? `<p class="qs-note">${esc(baseRule[draft.type])}　·　${esc(template().scope)}<br>${esc(template().pricing || "日线 · 不复权 · MACD 12 / 26 / 9")}</p>` : ""}</section>
       <section><h3>股票范围</h3><div class="qe-scope">${boards.map((b) => `<label class="qe-tick"><input type="checkbox" name="boards" value="${b}" ${!p.boards || p.boards.includes(b) ? "checked" : ""}>${b}</label>`).join("")}
       <label class="qe-tick"><input type="checkbox" name="excludeRisk" ${draft.type === "bottom" ? "checked disabled" : p.excludeRisk ? "checked" : ""}>排除风险股</label></div>
       <small>仅列出本地覆盖的板块。跳过当日停牌股，公式使用不复权日线。</small></section>`;
      } else
        html += `<section class="qe-fields">${choices("action", "限制动作", restrictions, p.action || "total")}${["noadd", "pause"].includes(p.action) ? "" : field("maxPct", "占总资产的上限（%）", p.maxPct, "填写 0 至 100")}</section>`;
      return html + conditionList();
    }
    function metric(purpose, title) {
      const prefix = formulaKeys[purpose];
      return `<div class="qe-rule"><button data-do="metric-${purpose}">${esc(p[prefix + "Ref"]?.label || "选择" + title)}<small>${esc(p[prefix + "Expr"] || "常用指标、我的条件或数值公式")}</small></button>${action("metric-" + purpose, "选择指标", "sigma", "qs-link")}</div>`;
    }
    function scoring() {
      const modes = {
        none: "不评分",
        ...(template()?.scoring ? { template: "沿用模板评分" } : {}),
        weighted: "多指标加权评分（百分制）",
        formula: "公式直接评分（原始数值）",
      };
      const weighted = p.scoring === "weighted",
        bottom = p.scoring === "template" && draft.type === "bottom";
      const cols = weighted
        ? p.factors
            .map(
              (f, i) =>
                `<div class="qe-factor">${action("factor-" + i, esc(f.label), "pencil", "qs-link") + choices("direction-" + i, "", { desc: "越高越好", asc: "越低越好" }, f.direction) + field("weight-" + i, "权重（%）", f.weight) + action("drop-" + i, "", "trash-2", "icon-btn")}</div>`
            )
            .join("")
        : bottom
          ? `<div class="qe-fields">${factors.map((name, i) => field("weight-" + i, name + "（%）", p.weights[i])).join("")}</div>`
          : "";
      return `<section><h3>评分</h3><div class="qe-fields">${choices("scoring", "评分方式", modes, p.scoring)}${p.scoring === "none" ? "" : field("minScore", "最低得分", p.minScore, "不限")}</div>
     ${p.scoring === "formula" ? metric("score", "评分指标") : p.scoring === "template" && !bottom ? `<p class="qs-note">${esc(template().scoring)}</p>` : ""}
     ${weighted ? "<small>在通过筛选的股票中，按各指标的相对名次换算为百分制，再乘对应权重后求和。</small>" : ""}
     ${cols}${weighted || bottom ? `<div class="between"><span class="qe-total"></span>${weighted ? action("factor-new", "添加评分指标", "plus") : ""}</div>` : ""}</section>
     <section><h3>排名</h3><div class="qe-fields">${choices("ranking", "排名依据", { none: "不排名", ...(p.scoring === "none" ? {} : { score: "得分" }), amount: "当日成交额", change: "当日涨跌幅", formula: "数值公式" }, p.ranking)}
     ${p.ranking === "none" ? "" : choices("direction", "优先方向", { desc: "从高到低", asc: "从低到高" }, p.direction) + choices("ties", "相同数值", { share: "并列排名", code: "按代码升序" }, p.ties)}</div>
     ${p.ranking === "formula" ? metric("ranking", "排名指标") : ""}</section>`;
    }
    function total() {
      const el = $(".qe-total");
      if (!el) return;
      const sum = (p.scoring === "weighted" ? p.factors.map((f) => f.weight) : p.weights).reduce(
        (a, b) => a + b,
        0
      );
      el.classList.toggle("qs-error", Math.abs(sum - 100) > 1e-8);
      el.textContent = "权重合计 " + Number(sum.toFixed(4)) + "% / 100%";
    }
    function draw() {
      form.innerHTML = current === "score" ? scoring() : setup();
      summary();
      total();
      form.querySelectorAll(".icon-btn").forEach((el) => el.setAttribute("aria-label", "移除"));
    }
    function navigate(next, requestRun = false) {
      current = next;
      for (const btn of d.querySelectorAll("[data-tab]"))
        btn.classList.toggle("active", btn.dataset.tab === current);
      $(".qe-main").hidden = current === "trial";
      $(".qe-trial").hidden = current !== "trial";
      $(".qe-next").innerHTML = !select
        ? action("probe", "核对触发", "flask-conical", "btn")
        : current === "trial"
          ? action("score", "返回设置", null, "btn")
          : current === "setup"
            ? action("score", "评分与排名", "arrow-right", "btn") + action("trial", "试跑", "play", "btn")
            : action("trial", "选股试跑", "play", "btn");
      if (current === "trial") {
        if (requestRun || (dirty && !trial.hasResult)) trial.run();
      } else draw();
      d.querySelector(".modal-body").scrollTop = 0;
    }
    form.oninput = (e) => {
      const el = e.target,
        k = el.name;
      if (!k) return;
      const value =
        el.type === "number"
          ? el.value === ""
            ? null
            : Number(el.value)
          : el.type === "checkbox"
            ? el.checked
            : el.value;
      if (k === "name" || k === "description") draft[k] = value;
      else if (k === "type") {
        draft.type = value;
        Object.assign(p, templateDefaults(template()));
      } else if (k === "boards") {
        const all = [...form.querySelectorAll('[name="boards"]')];
        p.boards = all.filter((c) => c.checked).map((c) => c.value);
        if (p.boards.length === all.length) delete p.boards;
      } else if (k.startsWith("weight-")) {
        const i = Number(k.split("-")[1]);
        if (p.scoring === "weighted") p.factors[i].weight = value;
        else p.weights[i] = value;
      } else if (k.startsWith("direction-")) p.factors[Number(k.split("-")[1])].direction = value;
      else p[k] = value;
      if (k === "scoring") {
        p.minScore = null;
        if (value === "none" && p.ranking === "score") p.ranking = "none";
      }
      invalidate();
      total();
      if (["type", "scoring", "ranking", "action"].includes(k)) draw();
    };
    async function save(btn) {
      btn.disabled = true;
      try {
        const obj = clean();
        if (!obj.name.trim()) throw Error("请填写名称");
        if (kind === "risk" && missing(obj).length) throw Error("请填写仓位上限");
        await Q.changeLibrary("save", { id: isEdit ? item.id : undefined, item: obj });
        d.close();
        onSave(!isEdit);
        Q.toast(labels[kind] + "已保存");
      } catch (err) {
        $(".qe-foot [role=alert]").textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    }
    $(".qe").onclick = (e) => {
      const btn = e.target.closest("[data-do],[data-tab]");
      if (!btn) return;
      if (btn.dataset.tab) return navigate(btn.dataset.tab);
      const id = btn.dataset.do,
        [act, arg] = id.split("-"),
        i = Number(arg);
      if (id === "cancel") return d.close();
      if (id === "probe") return Q.ruleProbe(clean());
      if (id === "save") return save(btn);
      if (id === "score" || id === "trial") return navigate(id, id === "trial");
      const refresh = () => {
        invalidate();
        draw();
      };
      if (act === "remove") p.conditions.splice(i, 1);
      else if (act === "drop") p.factors.splice(i, 1);
      else if (act === "adopt") {
        const source = Q.library.conditions.find((c) => c.id === p.conditions[i].sourceId);
        p.conditions[i] = {
          sourceId: source.id,
          label: source.name,
          expr: source.expr,
          template: source.template,
        };
      } else if (act === "factor") {
        const prev = p.factors[i];
        return Q.conditionPicker({
          kind,
          purpose: "factor",
          existing: prev,
          onUse: (c) => {
            const factor = {
              ...c,
              weight: prev?.weight ?? (p.factors.length ? 0 : 100),
              direction: prev?.direction || "desc",
            };
            if (prev) p.factors[i] = factor;
            else p.factors.push(factor);
            refresh();
          },
        });
      } else if (act === "metric") {
        const prefix = formulaKeys[arg];
        return Q.conditionPicker({
          kind,
          purpose: arg,
          existing: p[prefix + "Ref"],
          onUse: (c) => {
            p[prefix + "Ref"] = c;
            p[prefix + "Expr"] = c.expr;
            refresh();
          },
        });
      } else if (["formula", "add-condition"].includes(id) || act === "condition") {
        return Q.conditionPicker({
          kind,
          existing: p.conditions[i],
          formula: id === "formula",
          onUse: (c) => {
            if (act === "condition") p.conditions[i] = c;
            else p.conditions.push(c);
            refresh();
          },
        });
      } else return;
      refresh();
    };
    navigate(current);
    form.querySelector('[name="name"]').focus();
  };
})();
