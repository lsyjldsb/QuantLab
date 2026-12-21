(() => {
  "use strict";
  const Q = window.QL,
    { esc, icon, num } = Q;
  const actions = {
    total: "总仓位上限",
    single: "单股仓位上限",
    sector: "行业仓位上限",
    daily: "每日买入上限",
    count: "持股数量上限",
    sectorCount: "同行业持股上限",
    pause: "暂停新建仓",
    noadd: "暂停加仓",
    block: "暂停所有买入",
    reduce: "按比例减仓",
    bands: "动态仓位",
  };
  const groups = {
    cap: ["仓位与名额", "gauge", ["total", "single", "sector", "daily", "count", "sectorCount"]],
    pause: ["暂停买入", "circle-x", ["pause", "noadd", "block"]],
    trim: ["主动减仓", "trending-down", ["total", "single", "sector", "reduce"]],
    bands: ["动态仓位", "layers", ["bands"]],
  };
  const trimLabels = {
    total: "总仓位降到",
    single: "每只股票降到",
    sector: "每个行业降到",
    reduce: "卖出当前持股的",
  };
  const effects = { cap: "只限制新增", trim: "超出时主动减仓", both: "随目标双向调仓" };
  const orders = {
    proportional: "按持仓市值等比例卖出",
    weak: "相对首次买入价涨幅最低的先卖",
    largest: "持仓市值最大的先卖",
  };
  const buyScopes = { new: "只新建仓", held: "只给持仓加仓", all: "允许新建仓和加仓" };
  const scopes = { all: "本地综合", sh: "沪市", sz: "深市", gem: "创业板", star: "科创板" };
  const metrics = {
    up: ["上涨家数", "家", "当天收盘价高于可比昨收价的股票数量。"],
    rising: ["上涨占比", "%", "上涨家数除以当日有可比昨收价的股票数量。"],
    aboveMA: ["站上均线的占比", "%", "当日收盘价高于指定均线的有效股票占比。"],
    lossPct: ["亏损持仓占比", "%", "按持股只数统计。收盘价低于本轮首次买入价计为亏损。"],
    lossCount: ["亏损持仓数量", "只", "收盘价低于本轮首次买入价的持仓只数。"],
    lossValue: ["亏损持仓市值", "元", "收盘价低于本轮首次买入价的股票市值之和。"],
    minProfit: ["持仓最低涨跌幅", "%", "按各股本轮首次成交价比较。亏损 5% 填 −5。"],
    maxProfit: ["持仓最高涨跌幅", "%", "按各股本轮首次成交价比较。亏损 5% 填 −5。"],
    stops: ["当日触发止损的股票数", "只", "同一天同一只股票多次触发只计一次。"],
    filledStops: ["当日止损首次成交的股票数", "只", "一笔止损计划分多次成交时，只看首次成交。按股票去重。"],
    position: ["账户总仓位", "%", "全部持仓市值占总资产的比例。"],
    cash: ["可用金额", "元", "已扣除待买计划预留的金额。"],
    return: ["账户收益率", "%", "相对初始本金计算。亏损 5% 填 −5。"],
  };
  const marketMetrics = ["up", "rising", "aboveMA"];
  const accountMetrics = ["position", "cash", "return"];
  const ops = { "<": "低于", "<=": "不高于", ">": "高于", ">=": "不低于", "=": "等于" };
  const isCount = (a) => ["count", "sectorCount"].includes(a);
  const isSector = (a) => ["sector", "sectorCount"].includes(a);
  const byStock = (a) => ["single", "pause", "noadd", "block"].includes(a);
  const category = (p) =>
    p.action === "bands"
      ? "bands"
      : groups.pause[2].includes(p.action)
        ? "pause"
        : p.effect === "trim" || p.action === "reduce"
          ? "trim"
          : "cap";
  const metricName = (p) =>
    p.metric === "aboveMA" ? `站上${p.maDays ?? "—"} 日均线的占比` : metrics[p.metric]?.[0];
  const unit = (p) => metrics[p.metric]?.[1] || "";
  const show = (v) => (v == null || v === "" ? "待填" : String(v));
  function overview(p) {
    const a = p.action,
      kind = category(p),
      market = marketMetrics.includes(p.metric);
    const who =
      p.trigger === "stock"
        ? "逐只股票"
        : p.trigger === "metric"
          ? market
            ? scopes[p.scope]
            : accountMetrics.includes(p.metric)
              ? "整个账户"
              : "持仓股票"
          : isSector(a)
            ? "各行业"
            : a === "single"
              ? "逐只股票"
              : "整个账户";
    const when =
      kind === "bands"
        ? metricName(p) + " · " + p.bands.length + " 档"
        : p.trigger === "metric"
          ? metricName(p) + ops[p.op] + " " + show(p.value) + unit(p)
          : p.trigger === "stock"
            ? p.conditions.map((c) => c.label).join(p.logic === "any" ? " 或 " : " 且 ") || "待添加条件"
            : "始终生效";
    const effect =
      kind === "bands"
        ? effects[p.effect] + (p.effect === "both" ? " · " + buyScopes[p.buyScope] : "")
        : kind === "pause"
          ? actions[a]
          : kind === "trim"
            ? trimLabels[a] + show(p.maxPct) + "%"
            : actions[a] + " " + (isCount(a) ? show(p.maxCount) + " 只" : show(p.maxPct) + "%");
    const release =
      kind === "bands"
        ? p.review === "change"
          ? "换档时复核"
          : "每日复核"
        : p.trigger === "always"
          ? "持续有效"
          : p.duration === "until"
            ? metricName(p) + ops[p.releaseOp] + " " + show(p.releaseValue) + unit(p) + " 后解除"
            : p.duration === "days"
              ? "持续 " + show(p.days) + " 个交易日"
              : "仅下一交易日";
    return [who, when, effect, release];
  }
  Q.riskInfo = { actions, overview };
  const sparseBands = () => [
    { from: 0, to: null, pct: null },
    { from: null, to: null, pct: null },
  ];
  const defaults = (kind = "cap") => ({
    action: groups[kind][2][0],
    effect: kind === "trim" ? "trim" : "cap",
    maxPct: null,
    maxCount: null,
    trigger: kind === "cap" ? "always" : "metric",
    metric: kind === "bands" ? "up" : "rising",
    scope: "all",
    maDays: 20,
    op: "<",
    value: null,
    logic: "all",
    conditions: [],
    duration: "day",
    days: 3,
    releaseOp: ">=",
    releaseValue: null,
    missing: "block",
    bands: sparseBands(),
    gap: "block",
    review: "daily",
    includeFirst: true,
    sellOrder: "proportional",
    buyScope: "all",
  });
  function prepare(source) {
    const p = { ...defaults(), ...structuredClone(source) };
    p.maxPct = p.maxPct === "" ? null : p.maxPct;
    if (source && !source.trigger && source.conditions?.length) {
      const c = source.conditions[0];
      if (source.conditions.length === 1 && ["cash", "position", "rising"].includes(c.context)) {
        Object.assign(p, { trigger: "metric", metric: c.context, op: c.op, value: c.value });
      } else p.trigger = "stock";
    }
    return p;
  }
  function compile(p) {
    const a = p.action,
      k = category(p),
      bands = k === "bands";
    const out = { action: a, effect: p.effect, trigger: p.trigger, missing: p.missing };
    if (k === "cap" || k === "trim") {
      if (isCount(a)) out.maxCount = p.maxCount;
      else out.maxPct = p.maxPct;
    }
    if (p.trigger === "metric") {
      Object.assign(out, { metric: p.metric, scope: p.scope, maDays: p.maDays });
      if (!bands) Object.assign(out, { op: p.op, value: p.value });
    }
    if (p.trigger === "stock") Object.assign(out, { conditions: p.conditions, logic: p.logic });
    if (bands)
      Object.assign(out, {
        bands: p.bands,
        review: p.effect === "cap" ? "daily" : p.review,
        includeFirst: p.includeFirst,
        gap: p.gap,
        buyScope: p.buyScope,
      });
    out.duration = p.trigger === "always" || bands ? "day" : p.duration;
    if (out.duration === "days") out.days = p.days;
    if (out.duration === "until")
      Object.assign(out, { releaseValue: p.releaseValue, releaseOp: p.releaseOp });
    if (p.effect !== "cap") out.sellOrder = ["reduce", "single"].includes(a) ? "proportional" : p.sellOrder;
    return out;
  }
  const numeric = (name, label, value, suffix = "", extra = "", placeholder = "请填写") =>
    `<label>${esc(label)}<span class="qr-number"><input type="number" name="${name}" step="any" value="${esc(value)}" aria-label="${esc(label)}" placeholder="${placeholder}" ${extra}><span>${suffix}</span></span></label>`;
  const option = (value, key, label) =>
    `<option value="${esc(key)}" ${value === key ? "selected" : ""}>${esc(label)}</option>`;
  const select = (name, label, items, current) =>
    `<label>${label}<select name="${name}" aria-label="${label}">${Object.entries(items)
      .map(([key, text]) => option(current, key, text))
      .join("")}</select></label>`;
  const iconButton = (key, label, glyph) =>
    `<button class="icon-btn" type="button" data-qr="${key}" aria-label="${label}" title="${label}">${icon(glyph, 15)}</button>`;
  const grid = (...items) => `<div class="qr-grid">${items.join("")}</div>`;
  const rowHint = (msg) => `<small class="qr-hint">${msg}</small>`;
  function choices(p, k) {
    const a = p.action,
      buttons = groups[k][2];
    const titles = Object.fromEntries(buttons.map((id) => [id, k === "trim" ? trimLabels[id] : actions[id]]));
    const comments = {
      total: "全部持股合计。",
      single: "每只股票分别计算。",
      daily: "当天所有建仓和加仓共用此额度。",
      sector: "每个行业分别计算。",
      count: "加仓不增加持股只数。",
      sectorCount: "按当日行业归属计算，同一股票只占一个名额。",
      pause: "不买入新股票，仍可给已持有股票加仓。",
      noadd: "已持有的股票不能加仓，仍可新建仓。",
      block: "同时禁止新建仓和加仓。",
      reduce: "仅在首次触发时减仓一次，解除后重新触发才会再次减仓。",
    };
    const title = isCount(a)
      ? numeric("maxCount", "最多持有", p.maxCount, "只", 'min="0"')
      : k === "pause"
        ? ""
        : numeric(
            "maxPct",
            a === "reduce"
              ? "卖出持股比例"
              : k === "trim"
                ? "目标占总资产"
                : a === "daily"
                  ? "每日最多占总资产"
                  : "最多占总资产",
            p.maxPct,
            "%",
            "min=0 max=100"
          );
    return `${grid(select("action", k === "pause" ? "暂停哪些操作" : k === "trim" ? "如何减仓" : "限制什么", titles, a), title)}
    ${!isCount(a) && k !== "pause" ? `<div class="qr-slider"><span>0%</span><input type="range" name="ratioSlide" aria-label="拖动修改比例" min="0" max="100" step="1" value="${esc(p.maxPct ?? 0)}"><span>100%</span></div>` : ""}
    ${isSector(a) && Q.stocks?.length && !Q.stocks.some((s) => s.latestSector) ? '<p class="qr-invalid">最近交易日没有行业归属数据。历史预演按当天归属检查，缺失时按下方设置处理。</p>' : ""}
    ${rowHint(comments[a] + (k === "pause" ? "已有卖出计划不受影响。" : k === "cap" ? "超出上限只限制买入，不主动卖出。" : a !== "reduce" ? "仅卖出超出目标的部分。" : ""))}`;
  }
  function sourceOf(c) {
    return c.sourceId && Q.library.conditions.find((saved) => saved.id === c.sourceId);
  }
  function stockConditions(p) {
    return `<div class="qr-stock"><div class="between"><div class="row">${p.conditions.length > 1 ? select("logic", "条件关系", { all: "全部满足", any: "任一满足" }, p.logic) : "<strong>个股条件</strong>"}</div><button data-qr="condition" class="btn sm">${icon("plus", 14)}添加条件</button></div>
    ${p.conditions
      .map((c, i) => {
        const source = sourceOf(c);
        return `<div class="qr-condition" data-index="${i}"><button data-qr="condition" title="${esc(c.expr || c.label)}">${esc(c.label)}${source ? rowHint("来自我的条件 · " + esc(source.name)) : ""}</button>
      ${source?.kind === "boolean" && source.expr !== c.expr ? '<button data-qr="adopt" class="qs-link">采用共用定义</button>' : ""}${iconButton("condition", "修改条件", "pencil")}${iconButton("delete-condition", "删除条件", "trash-2")}</div>`;
      })
      .join("")}
    ${rowHint("逐只检查，限制只对满足条件的股票生效。")}</div>`;
  }
  function trigger(p, k) {
    const bands = k === "bands";
    const methods = { always: "始终生效", metric: "按指标判断" };
    if (byStock(p.action)) methods.stock = "按个股条件判断";
    else if (p.trigger === "stock") methods.stock = "原个股条件需调整";
    const options = bands ? marketMetrics : Object.keys(metrics);
    const fields = [];
    if (!bands) fields.push(select("trigger", "什么时候限制", methods, p.trigger));
    if (p.trigger === "metric") {
      fields.push(
        select("metric", "检查指标", Object.fromEntries(options.map((m) => [m, metrics[m][0]])), p.metric)
      );
      if (marketMetrics.includes(p.metric)) fields.push(select("scope", "统计范围", scopes, p.scope));
      if (p.metric === "aboveMA") fields.push(numeric("maDays", "均线周期", p.maDays, "日", "min=1"));
    }
    return `${grid(...fields)}
      ${p.trigger === "stock" ? stockConditions(p) + (!byStock(p.action) ? '<small class="qr-invalid">原规则含个股条件。请改用单股限制，或改为按账户或市场指标判断。</small>' : "") : ""}
      ${p.trigger === "metric" ? `${!bands ? grid(select("op", "比较方式", ops, p.op), numeric("value", "触发值", p.value, unit(p))) : ""}${rowHint(metrics[p.metric][2])}` : ""}`;
  }
  function settings(p, k) {
    const bands = k === "bands";
    const fields = [];
    if (bands) fields.push(select("effect", "仓位变化时", effects, p.effect));
    if (p.effect !== "cap" && ["bands", "sector", "total"].includes(p.action))
      fields.push(select("sellOrder", "卖出顺序", orders, p.sellOrder));
    if (p.effect === "both") fields.push(select("buyScope", "仓位低于目标时", buyScopes, p.buyScope));
    let html = fields.length ? grid(...fields) : "";
    if (bands) {
      const note = {
        cap: "高于目标时不主动卖出。仓位上限提高后，仍需有买入信号才能买入。",
        trim: "超出目标时主动卖出差额。仓位低于目标时不主动补仓。",
        both: "超出目标时卖出差额，低于目标时按交易策略补足。组合中必须有买入规则。",
      };
      html += rowHint(note[p.effect]);
      if (p.effect !== "cap")
        html += grid(
          select("review", "何时调仓", { daily: "每天按最新目标复核", change: "只在换档时复核" }, p.review),
          p.review === "change"
            ? select(
                "includeFirst",
                "首次确认档位时",
                { yes: "立即执行", no: "先只限制新增，换档后再调仓" },
                p.includeFirst ? "yes" : "no"
              )
            : ""
        );
    } else if (p.trigger !== "always") {
      const durations = { day: "仅下一交易日", days: "持续多个交易日" };
      if (p.trigger === "metric") durations.until = "满足恢复条件后解除";
      html += grid(
        select("duration", "持续时间", durations, p.duration),
        p.duration === "days" ? numeric("days", "持续天数", p.days, "交易日", "min=1") : ""
      );
      if (p.duration === "days") html += rowHint("每次满足条件，从下一交易日起重新计算有效天数。");
      if (p.duration === "until")
        html += grid(
          select("releaseOp", "恢复时" + metricName(p), ops, p.releaseOp),
          numeric("releaseValue", "恢复值", p.releaseValue, unit(p))
        );
    }
    if (p.trigger !== "always" || isSector(p.action)) {
      html += grid(
        select("missing", "数据不足时", { block: "暂停受影响的买入", skip: "跳过本次判断" }, p.missing)
      );
      html += rowHint(
        (isSector(p.action) ? "行业归属缺失也按此设置处理。" : "") +
          "缺少数据不触发清仓。" +
          (p.trigger !== "always" ? "解除后只重新检查后续信号，不补买错过的股票。" : "")
      );
    }
    return html;
  }

  const format = (n) => (n == null ? "待填" : num(n, Number.isInteger(n) ? 0 : 2));
  function bandsEditor(p, manual, undo) {
    const row = (i, key, label, value, suffix = "", placeholder = "待填") =>
      `<span class="qr-number"><input type="number" name="${key}" step="any" min="0" value="${esc(value)}" aria-label="第${i + 1}档${label}" placeholder="${placeholder}"><span>${suffix}</span></span>`;
    return `<div class="between"><h3>分档设置</h3><div class="row"><button class="qs-link" data-qr="example">${undo ? "恢复原分档" : p.metric === "up" ? "填入四档示例" : "填入比例示例"}</button><button class="btn sm" data-qr="add-band" ${p.bands.length >= 32 ? "disabled" : ""}>${icon("plus", 14)}加一档</button></div></div>
      <div class="qr-bands">
      <div class="qr-band-head"><span>下限（含）</span><span>上限（不含）</span><span>总仓位</span></div>
      ${p.bands
        .map(
          (b, i) => `<div class="qr-band" data-index="${i}">
       ${manual ? row(i, "from", "下限", b.from, unit(p)) : `<span class="qr-bound">${format(b.from)} ${unit(p)}</span>`}
       ${!manual && i === p.bands.length - 1 ? `<span>${p.metric === "up" ? "无上限" : "含 100%"}</span>` : row(i, "to", "上限", b.to, unit(p), manual && i === p.bands.length - 1 ? "不限" : "待填")}
       ${row(i, "pct", "总仓位", b.pct, "%")}
       ${p.bands.length > 1 ? iconButton("delete-band", "移除第" + (i + 1) + "档", "trash-2") : ""}
      </div>`
        )
        .join("")}
      </div>
      <label class="qr-check"><input type="checkbox" name="manual" ${manual ? "checked" : ""}>分别填写上下限，允许留空档</label>
      ${manual ? grid(select("gap", "落在空档时", { block: "暂停新增买入", skip: "不应用这条限制" }, p.gap)) : ""}
      ${rowHint(manual ? "各档按下限升序排列，不得重叠。最后一档上限可留空。" : "填入上限后自动衔接下一档。恰好等于上限时，使用下一档。")}
      <small class="qr-invalid" role="alert"></small>`;
  }
  function validateBands(p) {
    const integer = p.metric === "up";
    for (const [i, b] of p.bands.entries()) {
      const name = "第 " + (i + 1) + " 档";
      if (b.from == null || (b.to == null && i !== p.bands.length - 1)) return name + "还缺少区间边界";
      if ([b.from, b.to].some((n) => n != null && (n < 0 || (integer ? !Number.isInteger(n) : n > 100))))
        return name + (integer ? "的上涨家数需填非负整数" : "的比例应在 0% 至 100% 之间");
      if (i && p.bands[i - 1].to > b.from) return name + "与上一档重叠";
      if (b.to != null && b.to <= b.from) return name + "的上限应大于下限";
      if (b.pct == null || b.pct < 0 || b.pct > 100) return name + "的总仓位应在 0% 至 100% 之间";
    }
    return "";
  }
  const sampleText = (t) => (t.market && t.sample != null ? Number(t.sample.toFixed(2)) : t.sample);
  function sampleFields(p, t) {
    const k = category(p),
      a = p.action;
    const label =
      a === "single" ? "单股市值" : a === "sector" ? "同业持仓市值" : a === "daily" ? "今日已买" : "持仓市值";
    const params = [];
    if (p.trigger === "metric") {
      params.push(numeric("sample", metricName(p), sampleText(t), unit(p), "", "空白代表未知"));
      if (["up", "rising"].includes(p.metric))
        params.push(
          '<button class="qs-link qr-latest" data-qr="latest">取最近交易日数据</button><small class="qr-source"></small>'
        );
    }
    if (isCount(a))
      params.push(numeric("occupied", isSector(a) ? "同业已有持仓" : "当前持股", t.occupied, "只", "min=0"));
    else if (k !== "pause") {
      if (a !== "reduce") params.push(numeric("assets", "总资产", t.assets, "元", "min=0"));
      params.push(numeric("held", label, t.held, "元", "min=0"));
    }
    return `<div class="qr-preview-top">${icon("flask-conical", 18)}<h3>单条试算</h3></div>
       ${params.join("")}<div class="qr-result" aria-live="polite"></div>
       ${rowHint("假设首次检查，无待成交计划。试算值不保存，实际执行还要结合其他规则和可用资金。")}`;
  }
  function simulate(p, t) {
    const k = category(p),
      a = p.action;
    const message = (text, tone = "") => `<div class="qr-status ${tone}">${esc(text)}</div>`;
    const capOnly = p.effect === "cap" || (k === "bands" && p.review === "change" && !p.includeFirst);
    const display = (label, value, suffix = " 元") =>
      `<div class="qr-calc"><span>${label}</span><b>${num(value, suffix === " 元" ? 2 : 0)}${suffix}</b></div>`;
    const missing = (what) =>
      message(
        what +
          " · " +
          (p[what === "空档" ? "gap" : "missing"] === "block" ? "暂停受影响的买入" : "跳过本次判断"),
        "warn"
      ) + rowHint("本次不因此卖出已有持仓。");
    let pct = p.maxPct,
      flag = "始终生效";
    if (p.trigger === "metric") {
      const x = t.sample;
      if (x == null) return missing("指标未知");
      if (["家", "只"].includes(unit(p)) && (!Number.isInteger(x) || x < 0))
        return message("请输入非负整数", "warn");
      if (["rising", "aboveMA", "lossPct", "position"].includes(p.metric) && (x < 0 || x > 100))
        return message("请输入 0% 至 100% 的比例", "warn");
      if (k === "bands") {
        if (validateBands(p)) return message("请先补全分档");
        const i = p.bands.findIndex((b) => x >= b.from && (b.to == null || x < b.to));
        if (i === -1) return missing("空档");
        pct = p.bands[i].pct;
        flag = `第 ${i + 1} 档 · 总仓位 ${pct}%`;
        if (capOnly && p.effect !== "cap") flag += " · 仅限制新增";
      } else {
        const y = p.value;
        if (y == null) return message("请先填写触发值");
        if (!{ "<": x < y, ">": x > y, "<=": x <= y, ">=": x >= y, "=": x === y }[p.op])
          return message("未触发 · 本条不限制");
        flag = "满足触发条件";
      }
    }
    if (p.trigger === "stock") flag = "假设该股满足条件";
    if (k === "pause") return message(flag) + rowHint(actions[a] + "。卖出不受影响。");
    if (isCount(a)) {
      if (!Number.isInteger(p.maxCount) || !Number.isInteger(t.occupied) || p.maxCount < 0 || t.occupied < 0)
        return message("请填写有效持股只数");
      return message(flag) + display("剩余持股名额", Math.max(0, p.maxCount - t.occupied), " 只");
    }
    if (pct == null || pct > 100 || pct < 0) return message("请先填写有效比例");
    if (t.held == null || t.held < 0 || (a !== "reduce" && !(t.assets > 0))) return message("请填写有效金额");
    if (a === "reduce") return message(flag) + display("要求卖出", (t.held * pct) / 100);
    const goal = Math.round(t.assets * pct) / 100;
    const calc =
      message(flag) +
      display(a === "daily" ? "当日预算" : p.effect === "cap" ? "市值上限" : "目标市值", goal) +
      display("可新增额度", Math.max(0, goal - t.held)) +
      display("要求卖出", capOnly ? 0 : Math.max(t.held - goal, 0));
    return (
      calc +
      (!capOnly && p.effect === "both" && goal > t.held
        ? rowHint("按买入规则分配新增额度。")
        : capOnly && goal < t.held
          ? rowHint("已超限，仅阻止新增。")
          : "")
    );
  }
  Q.riskEditor = ({ item, copy = false, onSave }) => {
    const editing = item && !copy;
    const info = {
      name: item?.name ?? "",
      description: Q.library.items.find((i) => i.id === item?.id)?.description || "",
    };
    if (copy) {
      let n = 1;
      do {
        info.name = item.name.slice(0, 30) + " · 副本" + (n > 1 ? " " + n : "");
        n++;
      } while (Q.strategies("risk").some((r) => r.name === info.name));
    }
    let p = prepare(item?.params),
      k = category(p);
    const drafts = { [k]: p };
    let manual = p.bands.some((b, i) => b.from !== (i ? p.bands[i - 1].to : 0)) || p.bands.at(-1).to != null;
    const trial = { assets: 100000, held: 80000, occupied: 1, sample: null };
    const d = Q.modal(
      (editing ? "编辑" : copy ? "复制" : "新建") + "风控规则",
      `<div class="qr-main">
    <div class="qr-content">
     <div class="qr-name qr-grid">
      <label>规则名称 *<input name="name" maxlength="40" placeholder="请输入名称" value="${esc(info.name)}"></label>
      <label>备注<input name="description" maxlength="300" value="${esc(info.description)}" placeholder="选填，便于查找"></label>
     </div>
     <div class="qr-types"></div>
     <div class="qr-fields"></div>
    </div>
    <aside class="qr-side"><div class="qr-preview"></div>
     <div class="qr-summary"></div>
    </aside>
   </div>
   <div class="qr-footer"><span class="qs-error" role="alert"></span>
   <div class="qe-actions"><button data-qr="cancel" class="btn">取消</button><button data-qr="try" class="btn">${icon("flask-conical", 16)}组合预演</button><button data-qr="save" class="btn primary">${icon("check", 16)}保存规则</button></div></div>`,
      { width: 1000 }
    );
    d.classList.add("qr-dialog");
    const $ = (s) => d.querySelector(s);
    const fields = $(".qr-fields"),
      preview = $(".qr-preview"),
      error = $(".qr-footer .qs-error");
    // Count thresholds and percentage thresholds use different units.
    // Keep them in separate drafts while the user compares the two.
    const bandDrafts = {};
    let priorBands;
    let sampleSource = "",
      request;
    function refresh() {
      const lines = overview(p);
      $(".qr-summary").innerHTML = `<h3>规则摘要</h3><p>${lines.map(esc).join(" · ")}</p>
      ${rowHint("每个交易日收盘检查，约束本次计划。" + (p.effect !== "cap" ? "主动卖出最早在下一交易日开盘执行。" : ""))}`;
      $(".qr-result").innerHTML = simulate(p, trial);
      if ($(".qr-source")) $(".qr-source").textContent = sampleSource;
      if (k === "bands") {
        const problem = validateBands(p);
        const started = p.bands.some((b) => b.pct != null || b.to != null);
        $('.qr-invalid[role="alert"]').textContent = started ? problem : "";
        fields.querySelectorAll(".qr-band").forEach((el, i) => {
          const b = p.bands[i],
            sample = trial.sample;
          const bound = el.querySelector(".qr-bound");
          if (bound) bound.textContent = format(b.from) + " " + unit(p);
          el.classList.toggle(
            "qr-match",
            !problem && sample != null && sample >= b.from && (b.to == null || sample < b.to)
          );
        });
      }
    }
    function setSample(x, label) {
      trial.sample = x;
      trial.market = true;
      sampleSource = label;
      const input = $('[name="sample"]');
      if (input) input.value = x == null ? "" : String(sampleText(trial));
      refresh();
    }
    async function latest() {
      request?.abort();
      const day = Q.days?.at(-1);
      if (!day) return setSample(null, "本地暂无行情，可手动输入");
      const controller = (request = new AbortController());
      try {
        sampleSource = "正在读取本地行情…";
        refresh();
        const params = {
          scope: p.scope,
          date: day,
          count: 1,
          version: Q.version,
          indexVersion: Q.indexVersion,
        };
        const data = await Q.marketBreadth(params, controller.signal);
        if (controller.signal.aborted) return;
        const row = data.rows.find((r) => r.date === day);
        if (!row?.total) return setSample(null, "当天无有效样本，可手动输入");
        const x = p.metric === "up" ? row.up : (row.up * 100) / row.total;
        setSample(
          x,
          `${Q.date(day)} · ${scopes[p.scope]}上涨 ${num(row.up, 0)} / ${num(row.total, 0)} 家${p.metric === "rising" ? "。按未舍入值判断。" : ""}`
        );
      } catch (e) {
        if (!controller.signal.aborted) setSample(null, "暂无本地统计，可手动输入");
      }
    }
    d.addEventListener("close", () => request?.abort());
    function render(reset = false) {
      error.textContent = "";
      if (reset) {
        request?.abort();
        sampleSource = "";
        trial.sample = null;
      }
      $(".qr-types").innerHTML = Object.entries(groups)
        .map(
          ([key, [label, glyph]]) =>
            `<button data-qr="type" data-type="${key}" aria-pressed="${k === key}">${icon(glyph, 17)}${label}</button>`
        )
        .join("");
      const more = settings(p, k);
      fields.innerHTML = `<section>${k === "bands" ? trigger(p, k) : choices(p, k)}</section>
      <section>${k === "bands" ? bandsEditor(p, manual, priorBands) : trigger(p, k)}</section>
      ${more ? `<section>${more}</section>` : ""}`;
      preview.innerHTML = sampleFields(p, trial);
      refresh();
      if (reset && $(".qr-latest")) latest();
    }

    function alignBands() {
      if (manual) return;
      p.bands.forEach((b, i) => (b.from = i ? p.bands[i - 1].to : 0));
      p.bands.at(-1).to = null;
    }
    function setAmount() {
      trial.held = { single: 5000, sector: 20000, daily: 0 }[p.action] ?? 80000;
    }
    d.oninput = (e) => {
      const el = e.target,
        key = el.name;
      if (!key) return;
      const value =
        el.type === "checkbox"
          ? el.checked
          : el.type === "number"
            ? el.value === ""
              ? null
              : Number(el.value)
            : el.value;
      error.textContent = "";
      if (el.closest(".qr-name")) {
        info[key] = value;
        return;
      }
      if (el.closest(".qr-preview")) {
        trial[key] = value;
        if (key === "sample") {
          request?.abort();
          trial.market = false;
          sampleSource = value == null ? "模拟缺少数据" : "手动输入";
        }
        refresh();
        return;
      }
      if (key === "ratioSlide") {
        p.maxPct = Number(value);
        $('[name="maxPct"]').value = value;
        refresh();
        return;
      }
      if (key === "maxPct") $('[name="ratioSlide"]').value = value ?? 0;
      if (key === "effect" && value === "cap") p.review = "daily";
      const band = el.closest(".qr-band");
      if (band) {
        p.bands[band.dataset.index][key] = value;
        alignBands();
        refresh();
        return;
      }
      if (key === "manual") {
        manual = value;
        alignBands();
        render();
        return;
      }
      if (key === "action") {
        const old = p.action;
        if (isCount(old) !== isCount(value) || old === "reduce" || value === "reduce") p.maxPct = null;
        if (p.trigger === "stock" && !byStock(value)) p.trigger = "metric";
      }
      if (key === "metric") {
        p.value = null;
        p.releaseValue = null;
        p.op = marketMetrics.includes(value) || value === "return" ? "<" : ">";
        p.releaseOp = p.op === "<" ? ">=" : "<=";
        if (k === "bands" && (p.metric === "up") !== (value === "up")) {
          bandDrafts[p.metric === "up" ? "count" : "pct"] = { bands: p.bands, manual, priorBands };
          const saved = bandDrafts[value === "up" ? "count" : "pct"];
          p.bands = saved?.bands ?? sparseBands();
          manual = saved?.manual ?? false;
          priorBands = saved?.priorBands;
        }
      }
      if (key === "op" && p.releaseValue == null)
        p.releaseOp = { "<": ">=", "<=": ">", ">": "<=", ">=": "<", "=": ">" }[value];
      if (key === "trigger" && value !== "metric" && p.duration === "until") p.duration = "day";
      p[key] = key === "includeFirst" ? value === "yes" : value;
      if (key === "action") setAmount();
      if (el.tagName === "SELECT") render(["trigger", "metric", "scope"].includes(key));
      else refresh();
    };
    d.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-qr]");
      if (!b) return;
      const cmd = b.dataset.qr;
      const i = Number(b.closest("[data-index]")?.dataset.index);
      if (cmd === "cancel") return d.close();
      if (cmd === "latest") return latest();
      if (cmd === "type") {
        if (k === b.dataset.type) return;
        k = b.dataset.type;
        p = drafts[k] ??= defaults(k);
        setAmount();
        render(true);
        return;
      }
      if (cmd === "condition") {
        return Q.conditionPicker({
          kind: "trade",
          existing: p.conditions[i],
          onUse: (c) => {
            if (Number.isInteger(i)) p.conditions[i] = c;
            else p.conditions.push(c);
            render();
          },
        });
      }
      if (cmd === "delete-condition") {
        p.conditions.splice(i, 1);
        render();
        return;
      }
      if (cmd === "adopt") {
        const source = sourceOf(p.conditions[i]);
        if (source?.kind === "boolean") {
          p.conditions[i] = {
            sourceId: source.id,
            label: source.name,
            expr: source.expr,
            template: source.template,
          };
          render();
        }
        return;
      }
      if (cmd === "delete-band") {
        p.bands.splice(i, 1);
        alignBands();
        render();
        return;
      }
      if (cmd === "example") {
        if (priorBands) {
          p.bands = priorBands.bands;
          manual = priorBands.manual;
          priorBands = undefined;
          render();
          return;
        }
        priorBands = { bands: p.bands, manual };
        manual = false;
        const points = p.metric === "up" ? [0, 600, 1500, 3000] : [0, 20, 40, 60];
        p.bands = points.map((from, i) => ({ from, to: points[i + 1] ?? null, pct: [0, 30, 60, 100][i] }));
        render();
        return;
      }
      if (cmd === "add-band") {
        p.bands.push({ from: p.bands.at(-1)?.to ?? null, to: null, pct: null });
        render();
        const incomplete = [...fields.querySelectorAll('.qr-band [name="to"]')].find((x) => !x.value);
        incomplete?.focus();
        return;
      }
      if (!["save", "try"].includes(cmd)) return;
      b.disabled = true;
      try {
        const obj = {
          kind: "risk",
          type: "guard",
          ...info,
          params: structuredClone(compile(p)),
          ...(editing ? { id: item.id } : {}),
        };
        if (k === "bands" && validateBands(p)) throw Error(validateBands(p));
        if (cmd === "try") {
          await Q.validateStrategy(obj);
          return Q.tradeTrial(null, obj);
        }
        if (!info.name.trim()) {
          $('[name="name"]').focus();
          throw Error("请填写规则名称");
        }
        await Q.changeLibrary("save", { item: obj, id: obj.id });
        d.close();
        onSave(!editing);
        Q.toast("风控规则已保存");
      } catch (err) {
        error.textContent = err.message;
      } finally {
        b.disabled = false;
      }
    });
    setAmount();
    render(true);
    $('[name="name"]').focus();
  };
})();
