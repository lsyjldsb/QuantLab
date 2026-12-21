(() => {
  "use strict";
  const Q = window.QL,
    { esc, icon } = Q;
  const actions = { buy: "建仓", add: "加仓", reduce: "减仓", sell: "清仓", adjust: "调整仓位" };
  const subjects = {
    candidates: "当日入选股票",
    new: "今天新入选的股票",
    heldSelected: "已持有且入选",
    dropped: "确认落选的持仓",
    holdings: "全部持仓",
    account: "账户或市场",
  };
  const times = { next: "下一交易日开盘", close: "当日收盘估算", intraday: "盘中触价估算" };
  const frequencies = {
    daily: "每个交易日",
    weekly: "每周首个交易日",
    interval: "每隔一段时间",
    held: "持有满指定天数后",
  };
  const repetitions = {
    daily: "每天满足都执行",
    edge: "从不满足变为满足",
    once: "本轮只执行一次",
    interval: "间隔指定天数",
  };
  const ranges = {
    all: "全部合格股票",
    top: "前 N 只",
    slice: "第 M 到 N 只",
    rank: "原排名不超过 N 名（含并列）",
    score: "达到最低评分",
  };
  const orders = {
    none: "不指定顺序",
    amount: "成交额从大到小",
    rank: "原排名从前到后",
    score: "评分从高到低",
    code: "市场及代码升序",
  };
  const bases = { assets: "总资产", cash: "可用金额", initial: "初始本金" };
  const distributions = {
    equal: "目标股票平均分配",
    fixed: "固定分成 N 份",
    each: "每只固定比例",
    weighted: "按指标权重分配",
    target: "每只调至目标仓位",
  };
  const shortage = { scale: "按比例缩减", priority: "按优先顺序分配", skip: "整批放弃" };
  const swapOrders = { score: orders.score, amount: orders.amount, rank: orders.rank };
  const swapWeakest = {
    score: "评分最低",
    firstProfit: "相对首次买入价涨幅最低",
    averageProfit: "相对持仓均价涨幅最低",
  };
  function swapWords(swap) {
    return (
      "满仓换股，按" +
      swapOrders[swap.order] +
      "选出候选股，先换出" +
      swapWeakest[swap.weakest] +
      "的持仓，评分至少高 " +
      (swap.minGap ?? "待填") +
      " 分，每天最多换 " +
      (swap.maxPairs ?? "待填") +
      " 只"
    );
  }
  const addModes = {
    step: "继续按原预算加仓",
    restore: "恢复到原预算市值",
    buyback: "买回上次减掉的股数",
    forbid: "本轮不再买入",
    restart: "重开一批，重计次数",
  };
  const presets = [
    ["single", "单只买入", "target", "按成交额选 1 只，使用全部可用金额"],
    ["multi", "多股等额", "layers", "按成交额选前 5 只，均分总资产的 50%"],
    ["signal", "信号买卖", "chart-spline", "入选时买入，持仓出现 MACD 死叉时清仓"],
    ["batch", "分批建仓", "chart-column-increasing", "先买 20%，每次信号重新出现再补 20%"],
    ["weekly", "定期调仓", "calendar-days", "每周选 10 只，每只调至 8%，移出时清仓"],
    ["empty", "从空白开始", "plus", "自选买入范围、分配方式和交易规则"],
  ];
  const nextId = () => crypto.randomUUID();
  const defaultAlloc = () => ({
    range: "all",
    order: "amount",
    held: "before",
    refill: false,
    base: "assets",
    budget: 100,
    distribution: "equal",
    parts: 5,
    portion: 100,
    maxStocks: null,
    shortage: "scale",
    start: 1,
    end: 5,
    minScore: 60,
  });
  const makeRule = (action, name, opts = {}) => ({
    id: nextId(),
    enabled: true,
    name: name || actions[action],
    action,
    frequency: "daily",
    every: 5,
    subject:
      action === "buy" || action === "adjust" ? "candidates" : action === "add" ? "heldSelected" : "holdings",
    target: "self",
    time: "next",
    repeat: "daily",
    interval: 5,
    maxTimes: null,
    unfilled: "drop",
    validDays: 2,
    recheck: false,
    steps: [{ logic: "all", conditions: [], mode: "once" }],
    sellPct: 50,
    add: { mode: "step", portion: 20, maxAdds: 4, capCurrent: true, capCumulative: true },
    ...(action === "adjust"
      ? {
          allocation: {
            ...defaultAlloc(),
            range: "top",
            end: 10,
            held: "include",
            distribution: "target",
            budget: 8,
          },
          sellOutside: true,
        }
      : {}),
    ...opts,
  });
  const basicStep = (conditions) => [{ logic: "all", conditions, mode: "once" }];
  function preset(key) {
    const defaults = defaultAlloc(),
      rules = [];
    const buy = makeRule("buy", "买入入选股票");
    if (!["empty", "weekly"].includes(key)) rules.push(buy);
    if (key === "single") Object.assign(defaults, { range: "top", end: 1, maxStocks: 1, base: "cash" });
    if (key === "multi") Object.assign(defaults, { range: "top", end: 5, budget: 50 });
    if (key === "signal") {
      buy.repeat = "edge";
      rules.push(
        makeRule("sell", "MACD 死叉清仓", {
          steps: basicStep([
            {
              label: "MACD 死叉",
              expr: "DIF:=EMA(C,12)-EMA(C,26);\nDEA:=EMA(DIF,9);\nXG:CROSS(DEA,DIF);",
              template: { key: "macd", op: "below" },
            },
          ]),
        })
      );
    }
    if (key === "batch") {
      Object.assign(defaults, {
        range: "top",
        end: 5,
        distribution: "fixed",
        parts: 5,
        portion: 20,
        maxStocks: 5,
      });
      rules.push(makeRule("add", "信号重新出现时加仓", { repeat: "edge" }));
    }
    if (key === "weekly") rules.push(makeRule("adjust", "每周调整目标组合", { frequency: "weekly" }));
    return { defaults, rules };
  }
  function upgrade(p) {
    const config = preset("empty");
    const a = config.defaults;
    Object.assign(a, {
      range: p.order && p.order !== "all" ? "top" : "all",
      order: p.order && p.order !== "all" ? p.order : "none",
      end: p.limit || 5,
      maxStocks: !p.order ? p.limit || null : null,
      budget: p.budget ?? null,
      distribution: p.distribution || "equal",
      weightExpr: p.weightExpr,
      weightRef: p.weightRef,
    });
    const r = makeRule(p.action || "buy", actions[p.action] || "首次建仓", {
      time: p.time || "next",
      sellPct: p.sellPct || 50,
      steps: [{ logic: p.logic || "all", conditions: p.conditions || [], mode: "once" }],
    });
    if (r.action === "add" && p.budget) r.add.portion = p.budget;
    if (r.action !== "buy" && !a.budget) a.budget = 100;
    config.rules.push(r);
    if (p.days)
      config.rules.push(
        makeRule("sell", "到期卖出", {
          steps: basicStep([
            {
              context: "days",
              label: "持有满 " + p.days + " 个交易日",
              value: p.days,
              op: ">=",
              template: { key: "days", value: p.days, op: ">=" },
            },
          ]),
        })
      );
    return config;
  }
  function describeRange(a) {
    const who = {
      all: "全部合格股票",
      top: "前 " + a.end + " 只",
      slice: "第 " + a.start + " 至 " + a.end + " 只",
      rank: "原排名前 " + a.end + " 名（含并列）",
      score: "评分 ≥ " + a.minScore,
    }[a.range];
    return a.order === "none" || (a.range === "all" && !a.maxStocks) ? who : orders[a.order] + "，" + who;
  }
  function describeBudget(a) {
    const prefix = bases[a.base] + "的 " + (a.budget ?? "待填") + "%";
    if (a.distribution === "target") return "每只调至" + prefix;
    return (
      (a.distribution === "each"
        ? "每只投入" + prefix
        : prefix +
          { fixed: " 分 " + a.parts + " 份", equal: " 等分", weighted: " 按权重分配" }[a.distribution]) +
      (a.portion < 100 ? "，首次买 " + a.portion + "%" : "")
    );
  }
  const groupWords = (g) =>
    (g.conditions || [])
      .map((c) => (c.conditions ? "（" + groupWords(c) + "）" : c.label))
      .join(g.logic === "any" ? " 或 " : " 且 ");
  const stepWords = (s) => {
    const cond = groupWords(s);
    if (!cond) return "";
    if (s.mode === "streak") return "连续 " + s.days + " 天" + cond;
    if (["window", "events"].includes(s.mode))
      return (
        "近 " + s.days + " 天" + (s.mode === "events" ? "新出现" : "满足") + "至少 " + s.hits + " 次" + cond
      );
    return cond;
  };
  const single = {
    matches: (p) => p?.profile === "bottom-single-v1",
    riskName: "内置大盘风控",
    risk: "沪深 300 低于 10 日均线，且基础池中站上 20 日均线的股票占比低于 30% 并较前日下降时，暂停次日开仓。已有持仓照常卖出。",
    fees: "双向佣金万分之 3，每笔最低 5 元。另计过户费、卖出印花税，买卖各计 0.1% 滑点。",
  };
  function ruleWords(r, p) {
    if (single.matches(p)) return r.description;
    const trigger = r.steps.map(stepWords).filter(Boolean).join(" → ");
    const a = r.allocation || p.defaults;
    const how =
      r.action === "add"
        ? "补原预算的 " + r.add.portion + "%，减仓后" + addModes[r.add.mode]
        : r.action === "reduce"
          ? "卖出持股的 " + r.sellPct + "%"
          : r.action === "sell"
            ? "全部卖出"
            : describeRange(a) +
              "，" +
              describeBudget(a) +
              (r.action === "adjust" && r.sellOutside ? "，调出时清仓" : "");
    const repeat =
      r.repeat === "interval"
        ? "至少间隔 " + r.interval + " 天"
        : r.repeat !== "daily"
          ? repetitions[r.repeat]
          : "";
    return [
      (r.frequency === "held"
        ? "持有满 " + r.every + " 天后"
        : r.frequency === "interval"
          ? "每隔 " + r.every + " 天"
          : frequencies[r.frequency]) +
        "检查" +
        subjects[r.subject],
      trigger,
      r.target === "holdings" ? "针对全部持仓" : r.target === "portfolio" ? "针对目标组合" : "",
      how,
      r.stopLoss ? "计入止损统计" : "",
      repeat,
      r.maxTimes ? "最多 " + r.maxTimes + " 次" : "",
      times[r.time],
      r.unfilled === "keep" ? "余单有效 " + r.validDays + " 天" + (r.recheck ? "，延期复核" : "") : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function overview(p, detail = false) {
    if (single.matches(p))
      return [
        "放量探底第 1 名，不递补",
        "空仓时用可用资金整手买入，只持有一只",
        "上涨 5%、10% 分档减仓，支撑止损、均线及高点回落清仓",
      ];
    const rules = p.rules.filter((r) => r.enabled),
      buy = rules.find((r) => r.action === "buy" || r.action === "adjust"),
      exit = rules.filter((r) => ["reduce", "sell"].includes(r.action));
    const a = buy?.allocation || p.defaults;
    const other = exit.map((r) => r.steps.map(stepWords).filter(Boolean).join(" → ") || r.name);
    if (rules.some((r) => r.sellOutside && r.action === "adjust")) other.push("调出组合时清仓");
    if (rules.some((r) => r.action === "add")) other.push("按信号加仓");
    if (p.swap?.enabled) other.push(detail ? swapWords(p.swap) : "满仓换股");
    return [
      buy ? describeRange(a) : [...new Set(rules.map((r) => subjects[r.subject]))].join("、") || "未启用",
      buy ? describeBudget(a) : rules.map((r) => actions[r.action]).join("、"),
      other.join("、") || "未设置退出",
    ];
  }
  Q.tradeInfo = { overview, ruleWords, actions, swapWords, preset, single };
  const button = (key, text, glyph, cls = "btn sm") =>
    `<button type="button" class="${cls}" data-t="${key}">${glyph ? icon(glyph, 16) : ""}${text}</button>`;
  const select = (obj, key, title, items) =>
    `<label>${title}<select name="${key}">${Object.entries(items)
      .map(([v, text]) => `<option value="${v}" ${v === obj[key] ? "selected" : ""}>${esc(text)}</option>`)
      .join("")}</select></label>`;
  const field = (obj, key, title, unit = "", hint = "") =>
    `<label>${title}<span class="tr-input"><input name="${key}" type="number" value="${esc(obj[key])}" placeholder="${hint}" step="any">${unit ? `<span>${unit}</span>` : ""}</span></label>`;
  const line = (obj, key, title, example, limit = 40) =>
    `<label>${title}<input type="text" name="${key}" maxlength="${limit}" placeholder="${example}" value="${esc(obj[key])}"></label>`;
  const check = (obj, key, title) =>
    `<label class="tr-check"><input name="${key}" type="checkbox" ${obj[key] ? "checked" : ""}>${title}</label>`;
  const grid = (...cells) => `<div class="tr-grid">${cells.join("")}</div>`;
  const value = (el) =>
    el.type === "checkbox"
      ? el.checked
      : el.type === "number"
        ? el.value === ""
          ? null
          : Number(el.value)
        : el.value;
  function allocationHtml(a, advanced, target = false) {
    const limit = ["top", "rank", "slice"].includes(a.range);
    const options = Object.fromEntries(Object.entries(distributions).filter(([id]) => id !== "target"));
    return `<div class="tr-allocation">
   ${grid(select(a, "range", "买哪些", ranges), limit ? (a.range === "slice" ? field(a, "start", "从第", "只") : "") + field(a, "end", a.range === "top" ? "买前" : a.range === "rank" ? "排名上限" : "到第", a.range === "rank" ? "名" : "只") : a.range === "score" ? field(a, "minScore", "最低评分", "分") : "", select(a, "order", "优先顺序", orders))}
   ${
     target
       ? grid(field(a, "budget", "每只股票占总资产", "%"), select(a, "shortage", "可用金额不足", shortage))
       : grid(
           select(a, "distribution", "钱怎么分", options),
           a.distribution === "fixed" ? field(a, "parts", "资金分成", "份") : "",
           select(a, "base", "比例按什么算", bases),
           field(a, "budget", a.distribution === "each" ? "每只占比" : "本次总预算", "%")
         )
   }
   ${a.distribution === "weighted" ? `<div class="tr-weight">${button("weight", esc(a.weightRef?.label || "选择权重指标"), "sigma")}<small>每只按指标值占总和的比例分配。权重不得为负，合计须大于零。</small></div>` : ""}
   ${!target ? grid(field(a, "portion", "首次买入占单股预算", "%"), select(a, "shortage", "可用金额不足", shortage), field(a, "maxStocks", "最多同时持有", "只", "不限")) : ""}
   ${advanced ? grid(target ? field(a, "maxStocks", "最多同时持有", "只", "不限") : select(a, "held", "已有持仓怎么处理", { before: "先排除持仓，再选目标", after: "先选目标，再跳过持仓" }), a.range === "top" || a.range === "slice" ? check(a, "refill", "无法买入时按顺序递补") : "") : ""}
   <small class="tr-tie">${["rank", "score"].includes(a.order) ? "同值先看成交额，再按市场和代码升序。" : a.order === "amount" ? "同额按市场和代码升序。" : ""}${a.range === "top" ? "并列也不超过指定只数。" : ""}${!target ? (a.held === "after" ? "选中持仓后跳过。" : "先排除持仓。") : ""}${a.refill && ["top", "slice"].includes(a.range) ? "允许递补。" : "不递补，剩余资金保留为现金。"}</small></div>`;
  }
  function bindAllocation(host, a, advanced, target, change) {
    const refresh = () => {
      host.innerHTML = allocationHtml(a, advanced, target);
    };
    refresh();
    host.oninput = (e) => {
      const el = e.target;
      if (!el.name) return;
      a[el.name] = value(el);
      if (el.name === "range" && !["top", "slice"].includes(a.range)) a.refill = false;
      if (el.tagName === "SELECT" || el.type === "checkbox") refresh();
      change();
    };
    host.onclick = (e) => {
      if (e.target.closest("[data-t=weight]"))
        Q.conditionPicker({
          kind: "trade",
          purpose: "weight",
          onUse: (c) => {
            a.weightExpr = c.expr;
            a.weightRef = c;
            refresh();
            change();
          },
        });
    };
  }
  function editRule(p, source, done) {
    let r = structuredClone(source);
    const d = Q.modal(
      "设置交易规则",
      '<div class="tr tr-rule-body"></div><div class="tr tr-foot"><span class="qs-error" role="alert"></span><div class="qe-actions">' +
        button("cancel", "取消", null, "btn") +
        button("accept", "确认规则", "check", "btn primary") +
        "</div></div>",
      { width: 875 }
    );
    d.classList.add("tr-dialog");
    const $ = (s) => d.querySelector(s),
      body = $(".tr-rule-body");
    function draw() {
      const sale = ["reduce", "sell"].includes(r.action);
      const isBuy = ["buy", "adjust"].includes(r.action);
      const targets = {
        ...(r.subject !== "account" ? { self: "触发的个股" } : {}),
        ...(isBuy ? { portfolio: "按买入范围选出的目标" } : { holdings: "全部持仓" }),
      };
      if (!targets[r.target]) r.target = Object.keys(targets)[0];
      if (!sale || r.target !== "self") delete r.stopLoss;
      body.innerHTML = `<section class="tr-rule-top">
       ${grid(line(r, "name", "规则名称", "给规则起名", 60), select(r, "action", "交易动作", actions))}
       ${grid(select(r, "subject", "检查对象", subjects), select(r, "target", "对谁执行", targets), select(r, "frequency", "什么时候检查", frequencies), ["held", "interval"].includes(r.frequency) ? field(r, "every", r.frequency === "held" ? "持有满" : "间隔", "交易日") : "")}
       </section><section class="tr-step-host"></section>
       <section class="tr-specific"><h3>${actions[r.action]}设置</h3>
       ${
         isBuy
           ? `${r.action === "buy" ? check({ own: !!r.allocation }, "own", "单独设置这条规则的范围和资金，覆盖默认值") : check(r, "sellOutside", "对已确认调出目标组合的持仓清仓")}
        ${r.allocation ? '<div class="tr-custom"></div>' : `<p class="tr-note">沿用默认设置　${esc(describeRange(p.defaults) + " · " + describeBudget(p.defaults))}</p>`}`
           : r.action === "add"
             ? `<div class="tr-add">${grid(field(r.add, "portion", "每次占本轮单股预算", "%"), field(r.add, "maxAdds", "最多成功加仓", "次", "不限"), select(r.add, "mode", "发生减仓后", addModes))}
         ${grid(check(r.add, "capCurrent", "当前市值不超过原预算"), check(r.add, "capCumulative", "累计买入不超过原预算"))}
         <small class="tr-addhint"></small></div>`
             : r.action === "reduce"
               ? field(r, "sellPct", "卖出当前持股的比例", "%")
               : "<small>卖出目标股票的全部可卖股数。实际清仓后，本轮持仓才结束。</small>"
       }
       ${sale && r.target === "self" ? `<div class="tr-stopmark">${check(r, "stopLoss", "把这条规则计入止损统计")}<small>供风控统计触发或成交的股票只数。同一笔止损分批成交只计一次。</small></div>` : ""}
       </section>
       <section><h3>重复与成交</h3>${grid(select(r, "repeat", "重复方式", repetitions), r.repeat === "interval" ? field(r, "interval", "间隔", "交易日") : "", field(r, "maxTimes", "成功执行上限", "次", "不限"), select(r, "time", "何时执行", sale ? times : { next: times.next, close: times.close }))}
       ${grid(select(r, "unfilled", "未成交怎么办", { drop: "本次跳过", keep: "保留未成交部分" }), r.unfilled === "keep" ? field(r, "validDays", "从首次执行日起有效", "交易日") + check(r, "recheck", "延期前复核信号") : "")}
       ${r.frequency !== "daily" ? '<p class="tr-note">每天记录信号，只有到指定日期才生成计划。选择“从不满足变为满足”时，信号必须在检查当天刚出现。</p>' : ""}
       <small>${r.time === "next" ? "使用当日收盘信息，下一交易日开盘检查。" : r.time === "close" ? "用当日收盘价估算，实际下单时未必已知完整收盘信息。" : "仅支持持仓自身的一个涨跌幅或高点回落条件。开盘已越过触发价时按开盘价，否则以触发价估算。同日先后未知时止损优先。"} 已持有的股票按本轮持仓计次，新建仓按标的计次。</small></section>`;
      Q.tradeSteps($(".tr-step-host"), r, () => {});
      if ($(".tr-custom"))
        bindAllocation($(".tr-custom"), r.allocation, true, r.action === "adjust", () => {});
      addHint();
    }
    function addHint() {
      if (!$(".tr-addhint")) return;
      $(".tr-addhint").textContent = {
        step: "减掉的仓位不会自动加回，新信号仍按原预算计算。",
        restore: "按原预算与当前市值的差额补仓，已成交的买入仍占用累计额度。",
        buyback: "根据上次实际减掉的股数，扣除已经补回的部分。",
        forbid: "只要本轮实际减过仓，就不再加仓。",
        restart: "减仓首次成交后重新计本批加仓次数，累计买入与价格基准不变。",
      }[r.add.mode];
    }
    body.oninput = (e) => {
      const el = e.target,
        k = el.name;
      if (!k || el.closest(".tr-step-host,.tr-custom")) return;
      if (el.closest(".tr-add")) {
        r.add[k] = value(el);
        addHint();
        return;
      }
      if (k === "own") r.allocation = el.checked ? structuredClone(p.defaults) : undefined;
      else if (k === "action") {
        const old = r.action;
        const fresh = makeRule(el.value);
        if (r.name === actions[old]) r.name = actions[el.value];
        Object.assign(r, {
          action: fresh.action,
          subject: fresh.subject,
          target: fresh.target,
          allocation: fresh.allocation,
          sellOutside: fresh.sellOutside,
          time: "next",
        });
      } else r[k] = value(el);
      if (k === "time" && r.time === "intraday") {
        r.subject = "holdings";
        r.target = "self";
      }
      if (el.tagName === "SELECT" || k === "own") draw();
    };
    $(".tr-foot").onclick = async (e) => {
      const key = e.target.closest("[data-t]")?.dataset.t;
      if (!key) return;
      if (key === "cancel") return d.close();
      try {
        await Q.validateStrategy({
          kind: "trade",
          type: "rules",
          params: { defaults: p.defaults, rules: [r] },
        });
        done(r);
        d.close();
      } catch (err) {
        $(".tr-foot [role=alert]").textContent = err.message.replace(/^第 1 条/, "规则");
      }
    };
    draw();
  }
  function tidy(p) {
    const saved = structuredClone(p);
    if (!saved.swap?.enabled) delete saved.swap;
    for (const a of [saved.defaults, ...saved.rules.map((r) => r.allocation)].filter(Boolean)) {
      if (a.distribution !== "weighted") {
        delete a.weightRef;
        delete a.weightExpr;
      }
    }
    return saved;
  }
  Q.tradeEditor = ({ item, copy, onSave }) => {
    const old = item && item.type !== "rules",
      editing = item && !copy;
    const stored = Q.library.items.find((i) => i.id === item?.id);
    let p = item ? structuredClone(old ? upgrade(item.params) : item.params) : null;
    const info = { name: item?.name || "", description: stored?.description || "" };
    if (copy) {
      let n = 1;
      do {
        info.name = item.name.slice(0, 30) + " · 副本" + (n === 1 ? "" : " " + n);
        n++;
      } while (Q.strategies("trade").some((i) => i.name === info.name));
    }
    const d = Q.modal(
      (editing ? "编辑" : copy ? "复制" : "新建") + "交易策略",
      '<div class="tr tr-editor"></div>',
      { width: 1050 }
    );
    d.classList.add("tr-dialog");
    const root = d.querySelector(".tr-editor"),
      $ = (s) => root.querySelector(s);
    let advanced = !!item,
      drag = null,
      showUnused = false;
    const getItem = () => ({
      ...info,
      kind: "trade",
      type: "rules",
      params: tidy(p),
      ...(editing ? { id: item.id } : {}),
    });
    function choose() {
      root.innerHTML = `<div class="tr-chooser"><h3>从哪种交易方式开始？</h3><div class="tr-tiles">${presets.map(([key, name, glyph, note]) => `<button data-preset="${key}"><span>${icon(glyph, 22)}</span><strong>${name}</strong><small>${note}</small>${icon("chevron-right", 17)}</button>`).join("")}</div></div>`;
    }
    function render() {
      root.innerHTML = `<div class="tr-inner">
         <section class="tr-name">${grid(line(info, "name", "策略名称 *", "请输入名称"), line(info, "description", "备注", "选填，方便以后查找", 300))}</section>
         ${old ? '<p class="tr-note">正在编辑旧版策略。请确认选取顺序、预算和执行时间，保存后按新规则使用。</p>' : ""}
         <button class="qs-link tr-reveal" data-t="reveal" hidden>查看默认买入设置（当前没有规则沿用）</button>
         <section class="tr-defaults"><div class="between"><h3>默认买入设置</h3><div class="tabs"><button data-t="simple" class="${advanced ? "" : "active"}">常用</button><button data-t="advanced" class="${advanced ? "active" : ""}">详细设置</button></div></div>
          <div class="tr-config"></div></section>
         <section><div class="between"><h3>交易规则 <span class="tr-count"></span></h3>${button("new", "添加规则", "plus")}</div>
         <div class="tr-list"></div>
         <small>拖动左侧手柄调整同类规则的优先级。同一股票同时触发时，清仓优先于减仓，卖出优先于买入。</small></section>
         <section class="tr-swap">
           <div class="between"><h3>满仓换股</h3>${check({ swapEnabled: p.swap?.enabled }, "swapEnabled", "允许用评分更高的股票替换原持仓")}</div>
           <div class="tr-swap-settings"></div>
         </section>
         <div class="tr-note tr-summary"></div>
        </div>
        <div class="tr-foot"><span role="alert" class="qs-error"></span><div class="qe-actions">${button("cancel", "取消", null, "btn")}${button("trial", "逐日核对", "flask-conical", "btn")}${button("save", "保存交易策略", "check", "btn primary")}</div></div>`;
      bindAllocation($(".tr-config"), p.defaults, advanced, false, () => {
        const mirrored = $(".tr-swap-settings [name=maxStocks]");
        if (mirrored) mirrored.value = p.defaults.maxStocks ?? "";
        rows();
      });
      function drawSwap() {
        const host = $(".tr-swap-settings"),
          swap = p.swap;
        host.hidden = !swap?.enabled;
        if (host.hidden) {
          host.innerHTML = "";
          return;
        }
        host.innerHTML = `
         ${grid(field(p.defaults, "maxStocks", "最多同时持有", "只", "同默认设置"), field(swap, "maxPairs", "每天最多换出", "只"), field(swap, "minGap", "候选股评分至少高出", "分"))}
         ${grid(select(swap, "order", "优先换入", swapOrders), select(swap, "weakest", "优先换出", swapWeakest))}
         <small>持股数量达到上限时才换股。上限与默认买入设置同步，风控要求更低时取较小值。每天收盘比较当日入选股票与持仓，排序同值时按市场和代码升序。缺少同日评分或评分相同不换股。</small>
         <div class="tr-note">禁止换入时，保留原股，独立止损仍执行。下一交易日开盘卖完原股后才能换入，买入金额不超过卖出所得和风控额度。当次未成交的部分取消。</div>`;
      }
      $(".tr-swap").oninput = (e) => {
        const el = e.target;
        if (el.name === "swapEnabled") {
          p.swap ??= { maxPairs: 1, minGap: 10, order: "score", weakest: "score" };
          p.swap.enabled = el.checked;
          drawSwap();
        } else if (el.name === "maxStocks") {
          p.defaults.maxStocks = value(el);
          $(".tr-config [name=maxStocks]").value = el.value;
        } else p.swap[el.name] = value(el);
        rows();
      };
      drawSwap();
      $(".tr-name").oninput = (e) => {
        info[e.target.name] = e.target.value;
      };
      rows();
    }
    function rows() {
      const count = p.rules.filter((r) => r.enabled).length;
      const usesDefaults = p.rules.some((r) => (r.action === "buy" && !r.allocation) || r.action === "add");
      $(".tr-defaults").hidden = !showUnused && !!p.rules.length && !usesDefaults;
      $(".tr-reveal").hidden = !$(".tr-defaults").hidden;
      $(".tr-count").textContent = "已启用 " + count + " / " + p.rules.length;
      $(".tr-list").innerHTML =
        p.rules
          .map(
            (r, i) => `<div class="tr-row ${r.enabled ? "" : "tr-off"}" data-rule="${i}">
        <button class="tr-handle" draggable="true" title="拖动排序，也可按上下方向键" aria-label="调整第 ${i + 1} 条规则顺序">${icon("grip-vertical", 19)}</button>
        <button data-t="edit" class="tr-content"><span class="tr-act tr-${r.action}">${actions[r.action]}</span><strong>${esc(r.name)}</strong>${r.allocation ? "<small>单独设置</small>" : ""}<p>${esc(ruleWords(r, p))}</p></button>
        <div class="tr-ops">${button("toggle", r.enabled ? "已启用" : "已停用", null, "tr-toggle")}${button("edit", "编辑", "pencil", "qs-link")}<button class="icon-btn" data-t="copy" title="复制规则" aria-label="复制规则">${icon("copy", 16)}</button><button class="icon-btn" data-t="delete" title="删除规则" aria-label="删除规则">${icon("trash-2", 16)}</button></div></div>`
          )
          .join("") || '<button data-t="new" class="tr-first">＋ 添加第一条规则</button>';
      $(".tr-summary").textContent = overview(p, true).join("　·　");
    }
    const index = (el) => Number(el.closest("[data-rule]")?.dataset.rule);
    function move(i, j) {
      if (i === j || j < 0 || j >= p.rules.length) return;
      p.rules.splice(j, 0, p.rules.splice(i, 1)[0]);
      rows();
      root.querySelectorAll(".tr-handle")[j]?.focus();
    }
    root.onkeydown = (e) => {
      if (e.target.closest(".tr-handle") && ["ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        move(index(e.target), index(e.target) + (e.key === "ArrowUp" ? -1 : 1));
      }
    };
    root.ondragstart = (e) => {
      if (!e.target.closest(".tr-handle")) return;
      drag = index(e.target);
      e.dataTransfer.setData("text/plain", String(drag));
      e.dataTransfer.effectAllowed = "move";
    };
    root.ondragover = (e) => {
      if (drag == null) return;
      e.preventDefault();
      $(".tr-over")?.classList.remove("tr-over");
      e.target.closest("[data-rule]")?.classList.add("tr-over");
    };
    root.ondrop = (e) => {
      if (drag == null) return;
      e.preventDefault();
      const j = index(e.target);
      if (Number.isInteger(j)) move(drag, j);
      drag = null;
      $(".tr-over")?.classList.remove("tr-over");
    };
    root.ondragend = () => {
      drag = null;
      $(".tr-over")?.classList.remove("tr-over");
    };
    root.onclick = async (e) => {
      const b = e.target.closest("[data-preset],[data-t]");
      if (!b || b.closest(".tr-config")) return;
      if (b.dataset.preset) {
        p = preset(b.dataset.preset);
        render();
        $("[name=name]").focus();
        return;
      }
      const k = b.dataset.t,
        i = index(b),
        r = p.rules[i];
      if (k === "cancel") return d.close();
      if (k === "reveal") {
        showUnused = true;
        rows();
        return;
      }
      if (k === "simple" || k === "advanced") {
        advanced = k === "advanced";
        render();
        return;
      }
      if (k === "toggle") r.enabled = !r.enabled;
      if (k === "delete") p.rules.splice(i, 1);
      if (k === "copy")
        p.rules.splice(i + 1, 0, {
          ...structuredClone(r),
          id: nextId(),
          name: r.name.slice(0, 54) + " · 副本",
        });
      if (k === "edit" || k === "new")
        return editRule(p, r || makeRule("buy"), (rule) => {
          if (r) p.rules[i] = rule;
          else p.rules.push(rule);
          rows();
        });
      if (k === "save" || k === "trial") {
        b.disabled = true;
        try {
          const obj = getItem();
          if (k === "trial") {
            await Q.validateStrategy(obj);
            return Q.tradeTrial(obj);
          }
          if (!obj.name.trim()) throw Error("请填写策略名称");
          await Q.changeLibrary("save", { item: obj, id: obj.id });
          d.close();
          onSave(!editing);
          Q.toast("交易策略已保存");
        } catch (err) {
          $("[role=alert]").textContent = err.message;
        } finally {
          b.disabled = false;
        }
        return;
      }
      rows();
    };
    if (p) render();
    else choose();
  };
})();
