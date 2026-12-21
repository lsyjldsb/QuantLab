(() => {
  "use strict";
  const Q = window.QL,
    { icon, esc } = Q;
  const modes = {
    condition: "条件",
    score: "评分指标",
    ranking: "排名指标",
    factor: "评分因子",
    weight: "资金权重",
    library: "自定义条件或指标",
  };
  const ops = { ">": "高于", "<": "低于", ">=": "不低于", "<=": "不高于", "=": "等于" };
  const compare = { cross: "上穿", below: "下穿", ...ops };
  const contexts = {
    profit: [
      "相对首次成交价的涨跌幅",
      "%",
      10,
      "按本轮首次买入价计算涨跌，持仓浮盈或浮亏均可判断。加减仓不改变起点。",
    ],
    avgProfit: ["相对持仓均价的涨跌幅", "%", 10, "以当前持仓均价为基准。亏损 5% 填 −5。"],
    drawdown: [
      "从持仓最高价回落",
      "%",
      8,
      "按持有期间的最高价计算。最高 10 元，回落到 9.20 元时回落幅度为 8%，填正数 8。",
    ],
    days: ["持有天数", "个交易日", 5, "从本轮首次实际买入开始。清仓后再买入，重新计算。"],
    adds: ["已加仓次数", "次", 1, "按本轮实际加仓计数。一笔计划分次成交也只记一次。"],
    position: ["账户总仓位", "%", 80, "全部持仓市值占当前账户总资产的比例。"],
    cash: ["可用金额", "元", 10000, "账户中本次可以用于买入的金额。"],
    rank: ["入选排名", "名", 5, "按选股策略的原始名次判断，数字越小越靠前。"],
    score: ["入选得分", "分", 70, "直接比较选股策略给出的分数，不改变评分量程。"],
    selected: ["当日入选", "", 1, "判断当日是否入选。缺少数据不能视为落选。"],
    rising: ["综合上涨占比", "%", 40, "按市场行情页的综合口径统计上涨占比。"],
  };
  const tradeOnly = new Set(["avgProfit", "drawdown", "adds", "score"]);
  const accountKeys = new Set(["position", "cash", "rising"]);
  const intradayKeys = new Set(["profit", "avgProfit", "drawdown"]);
  const rankOps = {
    "<=": "名次在前（含并列）",
    "<": "排在指定名次之前",
    "=": "正好排在",
    ">": "排在指定名次之后",
    ">=": "从指定名次起往后",
  };
  const opts = (entries, current) =>
    Object.entries(entries)
      .map(
        ([key, label]) =>
          `<option value="${esc(key)}" ${key === current ? "selected" : ""}>${esc(label)}</option>`
      )
      .join("");
  const templates = [
    ["ma", "收盘价与均线", "上穿、下穿或比较指定天数的均线", "价格"],
    ["macd", "MACD 金叉 / 死叉", "快线与慢线交叉，周期 12、26、9", "技术指标"],
    ["volume", "成交量放大", "今日成交量与前期日均成交量比较", "成交量"],
    ["pair", "均线交叉", "比较短期与长期均线", "技术指标"],
    ["price", "收盘价", "比较收盘价与指定价格", "价格"],
    ["amount", "成交额", "按当日成交额筛选", "成交量"],
    ["pct", "当日涨跌幅", "今日收盘价与前一根有效日线收盘价相比", "价格"],
    ...Object.entries(contexts).map(([key, [name, unit, , hint]]) => [key, name, hint, unit || "信号"]),
  ];
  const numeric = [
    ["avg", "移动平均价", "过去 N 个交易日的收盘均价", "元"],
    ["amt", "成交额", "当日成交金额", "元"],
    ["vol", "成交量", "当日成交手数", "手"],
    ["change", "区间涨跌幅", "与 N 个交易日前的收盘价相比", "%"],
  ];
  function makeRule({ key, n, m, op, value }) {
    let label,
      expr,
      help = "",
      measures = [],
      unit = "";
    function comparison(a, b) {
      measures = [a, b];
      if (["cross", "below"].includes(op)) {
        const up = op === "cross";
        help = `上一交易日左侧数值${up ? "不高于" : "不低于"}右侧，今天收盘时左侧${up ? "高于" : "低于"}右侧。`;
        return up ? `CROSS(${a},${b})` : `CROSS(${b},${a})`;
      }
      return `${a} ${op} ${b}`;
    }
    if (contexts[key]) {
      const [name, u] = contexts[key];
      const rankText = {
        "<=": "前 " + value + " 名（含并列）",
        "<": "第 " + value + " 名之前",
        "=": "第 " + value + " 名",
        ">": "第 " + value + " 名之后",
        ">=": "第 " + value + " 名及以后",
      };
      return {
        label:
          key === "selected"
            ? value
              ? "当日入选"
              : "当日未入选"
            : key === "rank"
              ? name + "在" + rankText[op]
              : name + ops[op] + " " + value + u,
        context: key,
        op,
        value,
      };
    }
    switch (key) {
      case "pct":
        expr = `(C/REF(C,1)-1)*100 ${op} ${value}`;
        label = "当日涨跌幅" + ops[op] + " " + value + "%";
        measures = ["C", "REF(C,1)"];
        help = "比较当前和上一根有效日线的收盘价。下跌 5% 填 −5。";
        break;
      case "ma":
      case "pair": {
        let one = key === "ma";
        label = (one ? "收盘价" : m + " 日均线") + compare[op] + n + " 日均线";
        expr = comparison(one ? "C" : `MA(C,${m})`, `MA(C,${n})`);
        if (one && help)
          help = `上一交易日收盘价${op === "cross" ? "不高于" : "不低于"}当日的 ${n} 日均线，今天收盘价${op === "cross" ? "高于" : "低于"}今天的 ${n} 日均线。`;
        break;
      }
      case "macd":
        label = "MACD " + (op === "cross" ? "金叉" : "死叉");
        expr = "DIF:=EMA(C,12)-EMA(C,26);\nDEA:=EMA(DIF,9);\nXG:" + comparison("DIF", "DEA") + ";";
        measures = ["EMA(C,12)-EMA(C,26)", "EMA(EMA(C,12)-EMA(C,26),9)"];
        help = help.replaceAll("左侧数值", "快线").replaceAll("右侧", "慢线").replaceAll("左侧", "快线");
        break;
      case "volume":
        label = `成交量达到此前 ${n} 日均量的 ${value} 倍`;
        measures = ["VOL", `REF(MA(VOL,${n}),1)`];
        expr = `VOL >= ${measures[1]}*${value}`;
        break;
      case "amount":
      case "price": {
        const amount = key === "amount";
        label = (amount ? "成交额" : "收盘价") + ops[op] + value + (amount ? " 万元" : " 元");
        measures = [amount ? "AMOUNT" : "C"];
        expr = `${measures[0]} ${op} ${value}${amount ? "*10000" : ""}`;
        break;
      }
      case "avg":
        expr = `MA(C,${n})`;
        label = n + " 日均线";
        unit = "元";
        break;
      case "amt":
        expr = "AMOUNT";
        label = "当日成交额";
        unit = "元";
        break;
      case "vol":
        expr = "VOL";
        label = "当日成交量";
        unit = "手";
        break;
      case "change":
        expr = `(C/REF(C,${n})-1)*100`;
        label = n + " 日涨跌幅";
        unit = "%";
        break;
    }
    return { label, expr, help, measures, unit };
  }
  // Include nested groups, reset conditions and allocation overrides. Each
  // strategy appears at most once even when it uses an indicator repeatedly.
  function refs(id) {
    const hasSource = (value) =>
      value && typeof value === "object" && (value.sourceId === id || Object.values(value).some(hasSource));
    return Q.library.items.filter((item) => hasSource(item.params));
  }
  const valueText = (x) =>
    x == null
      ? "无法判断"
      : typeof x === "boolean"
        ? x
          ? "满足"
          : "不满足"
        : Number(x.toFixed(5)).toLocaleString("zh-CN", { maximumFractionDigits: 5 });
  const typeText = (r) =>
    (r.kind === "boolean" ? "是 / 否" : "数值") +
    " · 至少 " +
    r.lookback +
    " 根有效日线" +
    (r.fullHistory ? " · 从首日递推" : "");
  let lastStock = "",
    lastDay = "";
  function probeControls(host, compute, clear) {
    const search = host.querySelector(".qc-probe-row input");
    search.value = lastStock || (Q.stocks.find((s) => s.code === "600570") || Q.stocks[0])?.code || "";
    search.oninput = () => {
      clear();
      host.querySelector("datalist").innerHTML = Q.stocks
        .filter((s) => (s.code + s.name).includes(search.value.trim()))
        .slice(0, 25)
        .map((s) => `<option value="${esc(s.code)}">${esc(s.name)}</option>`)
        .join("");
    };
    function date(day) {
      clear();
      lastDay = day;
      Q.tradingDay(host.querySelector(".screen-day"), Q.days, day, date, "核对");
    }
    date(Q.days.includes(lastDay) ? lastDay : Q.days.at(-1));
    host.querySelector("[data-probe]").onclick = compute;
    return () => {
      const query = search.value.trim();
      const stock = Q.stocks.find((s) => s.code === query.split(" ")[0] || s.name === query);
      if (!stock) throw Error("请输入完整的股票代码或名称");
      lastStock = stock.code;
      return { symbol: stock.market + stock.code, day: lastDay };
    };
  }
  const probePanel =
    () => `<section class="qc-probe"><div class="between"><strong>核对数值</strong><small class="muted">本地日线</small></div>
      ${Q.days.length ? `<div class="qc-probe-row"><input aria-label="个股名称或代码" list="probe-symbols" placeholder="股票代码或名称"><datalist id="probe-symbols"></datalist><div class="screen-day"></div><button class="btn sm" data-probe>计算</button></div>` : "没有可用行情"}
      <div class="qc-result" aria-live="polite"></div></section>`;
  Q.ruleProbe = (item) => {
    const info = Q.strategyInfo,
      p = item.params;
    const action = item.kind === "trade" ? info.actions[p.action] : info.overview(item)[2];
    const d = Q.modal(
      "核对触发条件",
      `<div class="qc"><div class="qs-detail">
    <h3>${esc(item.name || info.labels[item.kind])}</h3>
    <p class="qs-note">${p.logic === "any" ? "任一条件满足" : "全部条件满足"}时，${action ? esc(action) : "交易动作待补充"}。仅核对所选股票的条件，不下单。</p>
    ${probePanel()}<div class="qc-facts"></div></div></div>`,
      { width: 710 }
    );
    if (!Q.days.length) return;
    const out = d.querySelector(".qc-result"),
      lines = d.querySelector(".qc-facts");
    let seq = 0;
    async function run() {
      const id = ++seq;
      try {
        const result = await Q.inspectRule({ item, ...values() });
        if (id !== seq) return;
        const decision =
          result.met == null
            ? "缺少判断所需的数据"
            : result.met
              ? "满足条件 · " + (action || "待补充交易动作")
              : "未触发";
        out.classList.remove("qs-error");
        out.textContent = result.name + "　" + Q.date(result.day) + "　" + decision;
        lines.innerHTML = result.facts.length
          ? `<dl>${result.facts.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.actual)}　<strong>${esc(f.met == null ? "无法判断" : valueText(f.met))}</strong></dd>`).join("")}</dl>`
          : "<p>未设置条件，每个交易日都满足。</p>";
      } catch (e) {
        if (id === seq) {
          out.textContent = e.message;
          out.classList.add("qs-error");
          lines.textContent = "";
        }
      }
    }
    const values = probeControls(d, run, () => {
      seq++;
      out.textContent = "";
      lines.textContent = "";
    });
    run();
  };
  Q.conditionPicker = ({
    kind = "select",
    purpose = "condition",
    subject,
    intraday = false,
    existing,
    onUse,
    manager = false,
    formula = false,
  } = {}) => {
    if (manager) purpose = "library";
    const numericOnly = !["library", "condition"].includes(purpose);
    const accountOnly = kind === "trade" && subject === "account" && purpose === "condition";
    const allowed = intraday ? intradayKeys : accountOnly ? accountKeys : null;
    const d = Q.modal(
      manager ? "我的条件" : (existing ? "修改" : "添加") + modes[purpose],
      '<div class="qc"></div>',
      { width: 740 }
    );
    const host = d.querySelector(".qc");
    const $ = (q) => host.querySelector(q);
    let tab = manager ? "saved" : "templates",
      token = 0;
    function library() {
      token++;
      host.innerHTML = `<div class="between qc-menu"><div class="tabs">
     <button data-tab="templates">常用${numericOnly ? "指标" : "条件"}</button><button data-tab="saved">我的条件 <span>${Q.library.conditions.length}</span></button></div>
     <button class="btn sm" data-new>${icon("sigma", 15)} 自定义公式</button></div>
     <input type="search" aria-label="搜索条件" placeholder="搜索名称、指标或公式" class="qc-search">
     <div class="qc-options"></div>`;
      for (const b of host.querySelectorAll("[data-tab]")) {
        b.classList.toggle("active", b.dataset.tab === tab);
        b.onclick = () => {
          tab = b.dataset.tab;
          library();
        };
      }
      $("[data-new]").onclick = () => edit({});
      if (allowed) {
        $("[data-new]").hidden = true;
        $('[data-tab="saved"]').hidden = true;
        $(".qc-search").placeholder = intraday ? "搜索盘中触价条件" : "搜索账户和市场条件";
      }
      function render() {
        const query = $(".qc-search").value.trim().toLowerCase();
        const saved = tab === "saved";
        const rows = saved
          ? Q.library.conditions.map((c) => [
              c.id,
              c.name,
              c.expr,
              c.kind === "boolean" ? "条件" : c.unit || "数值",
              c,
            ])
          : manager
            ? [...templates.filter((t) => !contexts[t[0]]), ...numeric]
            : numericOnly
              ? numeric
              : templates.filter(([key]) =>
                  allowed ? allowed.has(key) : kind === "trade" || !tradeOnly.has(key)
                );
        $(".qc-options").innerHTML =
          rows
            .filter((row) => row.slice(1, 4).join(" ").toLowerCase().includes(query))
            .map(([key, name, hint, type, item]) => {
              const disabled = kind === "select" && contexts[key];
              if (disabled)
                hint = ["selected", "rank"].includes(key)
                  ? "选股结果尚未生成，不能作为入选条件"
                  : key === "rising"
                    ? "市场范围需在交易或风控中指定"
                    : "选股时没有账户持仓，无法使用" + name;
              if (item && numericOnly && item.kind === "boolean")
                hint = "只返回是或否，无法作为" + modes[purpose];
              const related = saved ? refs(key) : [];
              return `<div class="qc-option"><button data-key="${esc(key)}" ${disabled || (item && numericOnly && item.kind === "boolean") ? "disabled" : ""}><span class="qc-logo">${icon(saved ? "bookmark" : contexts[key] ? "layers" : "chart-spline", 17)}</span><span><strong>${esc(name)}</strong> <small>${esc(type)}</small><span class="qc-desc">${esc(hint)}</span>${related.length ? `<small>用于 ${esc(related.map((s) => s.name).join("、"))}</small>` : ""}</span>${icon("chevron-right", 16)}</button>${manager && saved ? `<button data-remove="${esc(key)}" class="icon-btn" aria-label="删除${esc(name)}">${icon("trash-2", 16)}</button>` : ""}</div>`;
            })
            .join("") ||
          `<div class="qs-blank">${query ? "没有匹配的条件" : "还没有保存条件。可从常用条件开始，或输入自定义公式。"}</div>`;
      }
      $(".qc-search").oninput = render;
      render();
      $(".qc-options").onclick = (e) => {
        const remove = e.target.closest("[data-remove]");
        if (remove) {
          const id = remove.dataset.remove,
            related = refs(id);
          const confirm = Q.modal(
            "删除条件",
            `<p>确定删除「${esc(Q.library.conditions.find((c) => c.id === id).name)}」吗？</p><p class="qs-note">${related.length ? "已在 " + esc(related.map((s) => s.name).join("、")) + " 中使用。这些策略会保留原条件。" : "暂无策略引用。"}</p><div class="qe-actions"><button class="btn">取消</button><button class="btn primary">确认删除</button></div>`,
            { width: 430 }
          );
          confirm.querySelector(".btn").onclick = () => confirm.close();
          confirm.querySelector(".primary").onclick = async () => {
            try {
              await Q.changeLibrary("delete-condition", { id });
              confirm.close();
              library();
            } catch (err) {
              Q.toast(err.message);
            }
          };
          return;
        }
        const key = e.target.closest("[data-key]")?.dataset.key;
        if (!key) return;
        if (tab === "saved") {
          const c = Q.library.conditions.find((c) => c.id === key);
          const compare = c.kind === "number" && purpose === "condition";
          edit(
            {
              label: c.name,
              expr: c.expr,
              sourceId: key,
              unit: c.unit,
              compare,
              template: compare ? undefined : c.template,
            },
            manager ? key : null
          );
        } else {
          const value = contexts[key]?.[2] ?? { amount: 10000, price: 10, volume: 2, pct: 5 }[key] ?? 1;
          edit({
            template: {
              key,
              value,
              n: key === "volume" ? 5 : key === "change" ? 1 : 60,
              m: 5,
              op:
                key === "selected"
                  ? "="
                  : ["ma", "pair", "macd"].includes(key)
                    ? "cross"
                    : key === "rank"
                      ? "<="
                      : key === "rising"
                        ? "<"
                        : ">=",
            },
          });
        }
      };
    }
    function edit(input, editingId = null) {
      const t = input.template
          ? { ...input.template }
          : input.context
            ? { key: input.context, op: input.op, value: input.value }
            : null,
        key = t?.key,
        ctx = contexts[key];
      const origin = Q.library.conditions.find((c) => c.id === input.sourceId);
      const comparisons = intraday
        ? key === "drawdown"
          ? { ">=": "不低于" }
          : { ">=": "不低于", "<=": "不高于" }
        : ops;
      const auto = t ? makeRule(t) : input;
      const number = (label, field, value) =>
        `<label>${esc(label)}<input type="number" step="any" value="${esc(value)}" data-param="${field}"></label>`;
      const dropdown = (list, op) =>
        `<label>判断方式<select data-param="op">${opts(list, op)}</select></label>`;
      const fields = {
        ma: dropdown(compare, t?.op) + number("均线天数", "n", t?.n),
        pair:
          number("第一条均线天数", "m", t?.m) +
          dropdown(compare, t?.op) +
          number("第二条均线天数", "n", t?.n),
        macd: dropdown({ cross: "金叉", below: "死叉" }, t?.op),
        volume: number("此前交易日数", "n", t?.n) + number("至少放大几倍", "value", t?.value),
        avg: number("均线天数", "n", t?.n),
        change: number("间隔交易日", "n", t?.n),
        pct: dropdown(ops, t?.op) + number("涨跌幅（%）", "value", t?.value),
        rank: dropdown(rankOps, t?.op) + number("名次", "value", t?.value),
        selected: `<label>选股结果<select data-param="value">${opts({ 1: "入选", 0: "未入选" }, String(t?.value))}</select></label>`,
      };
      const params =
        fields[key] ??
        (ctx || ["price", "amount"].includes(key)
          ? dropdown(comparisons, t?.op) +
            number(ctx ? "比较值（" + ctx[1] + "）" : key === "amount" ? "万元" : "元", "value", t?.value)
          : "");
      host.innerHTML = `<div class="qc-edit">
     <div class="between"><button class="qs-link" data-back>${icon("arrow-left", 15)} 返回条件库</button><small class="muted">${ctx ? "根据运行时状态判断" : "个股日线 · 不复权 · 收盘判断"}</small></div>
     ${t ? `<h3>${esc([...templates, ...numeric].find((a) => a[0] === key)[1])}</h3><div class="qe-fields">${params}</div>` : ""}
     <div class="qe-fields"><label>${numericOnly ? "指标" : "条件"}名称<input maxlength="40" name="label" value="${esc(input.label || auto.label)}" placeholder="输入一个方便查找的名称"></label>
     ${!ctx && purpose !== "condition" ? `<label>数值单位<input maxlength="12" name="unit" value="${esc(auto.unit)}" placeholder="例如 元、手、%"></label>` : ""}</div>
     ${
       ctx
         ? `<p class="qs-note">${esc(ctx[3])}${intraday ? (key === "drawdown" ? " 盘中触价按截至昨日的持仓最高价估算。" : " 例如止损 5% 可设置「不高于」并填 −5。") : ""}</p>`
         : `
     <div class="qc-explain"></div>
     <label>${t ? "计算公式" : "通达信公式"}<textarea class="qc-expr" rows="${t ? 2 : 4}" spellcheck="false" ${t ? "readonly" : ""} placeholder="${numericOnly ? "例如 MA(C,60)" : "例如 XG:CROSS(C,MA(C,60));"}">${esc(auto.expr)}</textarea></label>
     ${input.compare ? `<div class="qe-fields">${dropdown(ops, ">") + number("比较值" + esc(input.unit || ""), "value", 0)}</div>` : ""}
     <div class="between"><details><summary>支持的字段和函数</summary>${Q.formulaHelp.map((s) => `<p>${esc(s)}</p>`).join("")}</details><button class="qs-link" data-check>校验公式</button></div>
     <div class="qc-check" role="status"></div>
     ${probePanel()}`
     }
     <div class="qe-actions">${!ctx && !manager ? '<label class="qe-tick"><input type="checkbox" name="store"> 同时保存到我的条件</label>' : ""}<button class="btn" data-cancel>取消</button><button class="btn primary" data-use>${manager ? "保存到我的条件" : existing ? "确认修改" : "加入策略"}</button></div>
     </div>`;
      const name = $('[name="label"]'),
        expr = $(".qc-expr");
      let manual = !!input.label && input.label !== auto.label;
      name.oninput = () => (manual = true);
      $("[data-back]").onclick = () => {
        if (allowed) tab = "templates";
        library();
      };
      $("[data-cancel]").onclick = () => d.close();
      function data() {
        const rule = t ? makeRule(t) : {};
        let label = name.value.trim() || rule.label || expr?.value.trim().slice(0, 40);
        if (ctx) return { ...rule, label, template: t };
        let text = expr.value.trim();
        if (input.compare) {
          const amount = $('[data-param="value"]').value;
          if (!editingId && label === origin?.name)
            label += ops[$('[data-param="op"]').value] + amount + (input.unit || "");
          const raw = text.replace(/;\s*$/, ""),
            pos = raw.lastIndexOf(";") + 1;
          text =
            raw.slice(0, pos) +
            "(" +
            raw.slice(pos).replace(/^\s*[\w\u4e00-\u9fa5]+\s*:(?!=)/, "") +
            ") " +
            $('[data-param="op"]').value +
            " " +
            amount;
        }
        return {
          label,
          expr: text,
          unit: $('[name="unit"]')?.value || "",
          ...(t ? { template: t } : {}),
          ...(origin ? { sourceId: origin.id } : {}),
        };
      }
      function clear() {
        token++;
        if (!ctx) {
          $(".qc-result").textContent = "";
          $(".qc-check").textContent = "";
        }
      }
      function update() {
        clear();
        if (!t) return;
        const rule = makeRule(t);
        if (!manual) name.value = rule.label;
        if (expr) {
          expr.value = rule.expr;
          $(".qc-explain").textContent = rule.help;
        }
      }
      for (const f of host.querySelectorAll("[data-param]"))
        f.oninput = () => {
          if (t)
            t[f.dataset.param] = f.dataset.param === "op" ? f.value : f.value === "" ? "" : Number(f.value);
          update();
        };
      update();
      let values;
      async function check(probe = false) {
        const out = $(probe ? ".qc-result" : ".qc-check");
        const current = ++token;
        try {
          const item = data();
          const body = { expr: item.expr, purpose };
          if (probe) {
            Object.assign(body, values(), { measures: t ? makeRule(t).measures || [] : [] });
          }
          const result = await Q.inspectFormula(body);
          if (current !== token) return;
          out.classList.remove("qs-error");
          $(".qc-check").classList.remove("qs-error");
          $(".qc-check").textContent = "校验通过 · " + typeText(result);
          if (probe)
            out.innerHTML = `<strong>${esc(result.name)}　${Q.date(result.day)}　${esc(valueText(result.value))}${result.kind === "number" ? esc(item.unit) : ""}</strong>${result.measures.map(({ text, value }, i) => `<span>${esc(key === "macd" ? ["DIF", "DEA"][i] : text === "C" ? "收盘价" : text)}　${esc(valueText(value))}</span>`).join("")}${result.actual ? `<span>${esc(result.actual)}</span>` : ""}`;
          return item;
        } catch (err) {
          if (current !== token) return;
          out.textContent = err.message;
          out.classList.add("qs-error");
        } finally {
          if (probe && current === token && out.isConnected) out.scrollIntoView({ block: "nearest" });
        }
      }
      if (!ctx) {
        expr.oninput = clear;
        $("[data-check]").onclick = () => check();
        if (Q.days.length)
          values = probeControls(
            host,
            () => check(true),
            () => {
              token++;
              $(".qc-result").textContent = "";
            }
          );
        if (expr.value) check();
      }
      const use = $("[data-use]");
      use.onclick = async () => {
        use.disabled = true;
        try {
          if ([...host.querySelectorAll("[data-param]")].some((el) => !el.value))
            throw Error("请填写完整的条件参数");
          if (
            ["adds", "days", "rank"].includes(key) &&
            (!Number.isSafeInteger(t.value) || t.value < (key === "rank" ? 1 : 0))
          )
            throw Error(key === "rank" ? "名次应为正整数" : "次数和天数均应为非负整数");
          if (["drawdown", "rising"].includes(key) && (t.value < 0 || t.value > 100))
            throw Error("请填写 0 到 100 之间的百分数");
          if (intraday && (key === "drawdown" ? t.value >= 100 : t.value <= -100))
            throw Error("触发价必须大于零，请调整触发比例");
          const item = ctx ? data() : await check();
          if (!item) return;
          if (manager || $('[name="store"]')?.checked) {
            if (!name.value.trim()) throw Error("请为条件或指标取一个名称");
            await Q.changeLibrary("save-condition", {
              id: editingId,
              item: { name: item.label, expr: item.expr, unit: item.unit, template: item.template },
            });
            item.sourceId = editingId || Q.library.conditions[0].id;
            if (manager) {
              tab = "saved";
              library();
              Q.toast("条件已保存");
              return;
            }
          }
          onUse(item);
          d.close();
        } catch (err) {
          Q.toast(err.message);
        } finally {
          use.disabled = false;
        }
      };
    }
    if (allowed && !allowed.has(existing?.context)) library();
    else if (
      intraday &&
      (!["<=", ">="].includes(existing.op) || (existing.context === "drawdown" && existing.op !== ">="))
    )
      library();
    else if (existing || formula) edit(existing || {});
    else library();
  };
})();
