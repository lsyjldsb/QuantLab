(() => {
  "use strict";
  const Q = window.QL,
    { date, icon, esc } = Q;

  const presets = { 1: "仅起始日", 2: "近2日", 20: "近20日", 60: "近60日", year: "近一年", all: "全部" };
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
  function validDate(s) {
    if (!/^\d{4}-\d\d-\d\d$/.test(s)) return false;
    const value = new Date(s);
    return Number.isFinite(+value) && value.toISOString().slice(0, 10) === s;
  }
  function periodControls(host, initial, changed) {
    const days = Q.days;
    if (!days.length) {
      host.innerHTML = '<p class="bt-error">没有可用的交易日，请先更新行情。</p>';
      return () => null;
    }
    const last = days.length - 1;
    // 例：截至 12 月 15 日，近一年从上一年 12 月 16 日开始，包含起止日。
    const [y, m, d] = days[last].split("-").map(Number);
    const previousDay = Math.min(d, new Date(Date.UTC(y - 1, m, 0)).getUTCDate());
    const since = new Date(Date.UTC(y - 1, m - 1, previousDay + 1)).toISOString().slice(0, 10);
    const yearStart = days.findIndex((s) => s >= since);
    const earliest = (key) =>
      key === "all" ? 0 : key === "year" ? yearStart : Math.max(0, days.length - Number(key));
    let from = yearStart,
      to = last;
    if (days.includes(initial.day) && days.includes(initial.end) && initial.day <= initial.end) {
      from = days.indexOf(initial.day);
      to = days.indexOf(initial.end);
    }
    let wanted = [days[from], days[to]],
      problem = "";
    if (
      initial.requestedDay &&
      initial.requestedEnd &&
      days.find((s) => s >= initial.requestedDay) === days[from] &&
      days.findLast((s) => s <= initial.requestedEnd) === days[to]
    ) {
      wanted = [initial.requestedDay, initial.requestedEnd];
    }
    const $ = (sel) => host.querySelector(sel);
    const ranges = presets;
    function shortcut(key) {
      if (key === "1") return [from, from];

      return [earliest(key), last];
    }
    const labels = ["起始", "结束"];
    host.innerHTML = `
      <div class="bt-period-top between">
        <div class="row"><h2>回测区间</h2><span class="bt-count"></span></div>
        <div class="bt-periods" role="group" aria-label="快捷区间">${Object.entries(ranges)
          .map(([k, label]) => `<button data-period="${k}">${label}</button>`)
          .join("")}</div>
      </div>
      <div class="bt-period">
        <div class="bt-from"></div><div class="bt-to"></div>
        <div class="bt-timeline">
          <div class="bt-track">
            <div class="bt-window" data-drag="pan" title="拖动平移区间"></div>
            ${labels.map((label, i) => `<div role="slider" aria-label="调整${label}日期" data-drag="${i}" tabindex="0"></div>`).join("")}
          </div>
          <div class="bt-scale"><span>${date(days[0])}</span><span>${date(days[last])}</span></div>
        </div>
      </div>
      <div class="bt-date-note" role="status" hidden></div>`;
    const track = $(".bt-track"),
      thumbs = [...track.querySelectorAll('[role="slider"]')];
    const setFields = labels.map((label, i) => {
      const select = (value) => choose(i, value);
      return Q.tradingDay($(i ? ".bt-to" : ".bt-from"), days, days[i ? to : from], select, label, {
        showLatest: false,
        onRequest(value) {
          if (problem || value !== days[i ? to : from]) select(value);
          else setFields[i](value);
        },
      });
    });

    function showNotice(text) {
      const note = $(".bt-date-note");
      note.hidden = !text;
      note.textContent = text;
      note.classList.toggle("bt-error", !!problem);
    }
    function choose(i, value) {
      wanted[i] = value;
      // 首次只结算一天时，编辑起点一并移动目标。单独拖动端点仍可展开区间。
      if (i === 0 && from === to && validDate(value)) wanted[1] = days.find((s) => s >= value) ?? days[last];
      const [a, b] = wanted;
      const start = days.findIndex((s) => s >= a),
        end = days.findLastIndex((s) => s <= b);
      problem = !wanted.every(validDate)
        ? "请输入有效的年、月、日。"
        : wanted.some((s) => s < days[0] || s > days[last])
          ? `请选择 ${date(days[0])} 至 ${date(days[last])} 之间的日期。`
          : a > b
            ? `起始日期不能晚于${labels[1]}日期。`
            : start > end
              ? "所选区间没有交易日，请调整日期。"
              : "";
      if (problem) {
        showNotice(problem);
        $(".bt-count").textContent = "请调整日期";
        changed();
        return;
      }
      update(start, end, true);
    }

    function update(a, b, keepDates = false, notify = true) {
      const dirty =
        keepDates || problem || a !== from || b !== to || wanted[0] !== days[a] || wanted[1] !== days[b];
      problem = "";
      from = a;
      to = b;
      if (!keepDates) wanted = [days[a], days[b]];
      const shifted = wanted[0] !== days[a] || wanted[1] !== days[b];
      showNotice(
        shifted
          ? `输入 ${date(wanted[0])} 至 ${date(wanted[1])}，实际交易区间为 ${date(days[a])} 至 ${date(days[b])}。`
          : ""
      );
      $(".bt-count").textContent = `已选 ${b - a + 1} 个交易日`;
      [a, b].forEach((idx, i) => {
        setFields[i](days[idx]);
        track.style.setProperty(i ? "--to" : "--from", (last ? (idx / last) * 100 : 0) + "%");
        const t = thumbs[i];
        t.setAttribute("aria-valuemin", (i ? a : 0) + 1);
        t.setAttribute("aria-valuemax", (i ? last : b) + 1);
        t.setAttribute("aria-valuenow", idx + 1);
        t.setAttribute("aria-valuetext", date(days[idx]));
        t.title = date(days[idx]);
      });
      const active = Object.keys(ranges).find((key) => {
        const [start, end] = shortcut(key);
        return start === a && end === b && (key === "1" || key === "all" || a > 0);
      });
      for (const btn of host.querySelectorAll("[data-period]")) {
        const key = btn.dataset.period;
        btn.setAttribute("aria-pressed", key === active);
        btn.disabled = Number(key) > days.length;
      }
      if (dirty && notify) changed();
    }
    $(".bt-periods").onclick = (e) => {
      const key = e.target.dataset.period;
      if (key) update(...shortcut(key));
    };
    function move(i, value) {
      if (i === 0) update(clamp(value, 0, to), to);
      else update(from, clamp(value, from, last));
    }
    thumbs.forEach((thumb, i) => {
      thumb.onkeydown = (e) => {
        const at = i ? to : from;
        const value = {
          ArrowLeft: at - 1,
          ArrowDown: at - 1,
          ArrowRight: at + 1,
          ArrowUp: at + 1,
          Home: 0,
          End: last,
          PageUp: at + 20,
          PageDown: at - 20,
        }[e.key];
        if (value == null) return;
        e.preventDefault();
        move(i, value);
      };
    });
    track.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const { left, width } = track.getBoundingClientRect();
      const mode = e.target.dataset.drag;
      const a = from,
        b = to;
      const index = (x) => Math.round(((x - left) / width) * last);
      if (!mode) {
        const at = index(e.clientX);
        move(at < from ? 0 : 1, at);
        return;
      }
      track.setPointerCapture(e.pointerId);
      track.onpointermove = (event) => {
        if (e.pointerId !== event.pointerId) return;
        const delta = Math.round(((event.clientX - e.clientX) / width) * last);
        if (mode === "pan") {
          const shift = clamp(delta, -a, last - b);
          update(a + shift, b + shift);
        } else move(Number(mode), (mode === "0" ? a : b) + delta);
      };
      track.onlostpointercapture = () => {
        track.onpointermove = null;
      };
    };
    update(from, to, true, false);
    return () =>
      problem ? null : { day: days[from], end: days[to], requestedDay: wanted[0], requestedEnd: wanted[1] };
  }

  function summary(s) {
    const key = Q.strategyInfo.overview(s).filter(Boolean).join(" · ");
    const description = s.description && !key.includes(s.description) ? s.description : "";
    return { key, description };
  }
  function openPicker(kind, options, selected, apply, source) {
    const label = Q.strategyInfo.labels[kind];
    const multi = kind === "risk";
    const chosen = new Set(selected);
    const d = Q.modal(
      "选择" + label,
      `<div class="pick-find">${icon("search", 17)}<input type="search" aria-label="搜索${label}" placeholder="搜索名称、简介或规则参数"></div>
      <div class="bt-option-list"></div>
      ${multi ? `<div class="bt-option-foot row"><span></span><button data-reset>全部清空</button><button class="btn primary" data-apply>确定</button></div>` : ""}`,
      { width: 690 }
    );
    d.classList.add("bt-options");
    const $ = (s) => d.querySelector(s);
    const list = $(".bt-option-list");
    const entries = options.map((s, i) => {
      const { key, description } = summary(s);
      const rules =
        s.kind === "trade" && s.params.rules
          ? s.params.rules
              .filter((r) => r.enabled)
              .map((r) => r.name + " · " + Q.tradeInfo.ruleWords(r, s.params))
          : [];
      if (s.params.swap?.enabled) rules.push(Q.tradeInfo.swapWords(s.params.swap));
      if (s.params.action === "bands") rules.push(Q.bandDescription(s.params));
      return {
        s,
        i,
        key,
        description,
        rules,
        search: [s.name, description, key, ...rules, source(s)].join(" ").toLowerCase(),
      };
    });
    function render(focus) {
      const query = $("input").value.trim().toLowerCase();
      list.innerHTML =
        entries
          .filter((r) => r.search.includes(query))
          .map(
            ({ s, i, key, description, rules }) =>
              `<button class="bt-option" data-option="${i}" aria-pressed="${chosen.has(s)}">
          <span class="bt-option-text"><span class="bt-option-name"><strong>${esc(s.name)}</strong><small>${source(s)}</small></span>
          ${description ? `<span>${esc(description)}</span>` : ""}
          <span class="bt-option-key">${esc(key)}</span>
          ${rules.map((x) => `<span>${esc(x)}</span>`).join("")}</span>
          <span class="bt-mark ${multi ? "multi" : ""}">${icon("check", 14)}</span>
        </button>`
          )
          .join("") || `<p class="muted">没有匹配的${label}</p>`;
      if (focus != null) list.querySelector(`[data-option="${focus}"]`)?.focus({ preventScroll: true });
      if (multi) {
        $(".bt-option-foot span").textContent = `已选 ${chosen.size} 条风控规则`;
        $("[data-reset]").disabled = !chosen.size;
      }
    }
    $("input").oninput = () => render();
    list.onclick = (e) => {
      const b = e.target.closest("[data-option]");
      if (!b) return;
      const s = options[b.dataset.option];
      if (!multi) {
        if (!chosen.has(s)) apply([s]);
        d.close();
      } else {
        if (chosen.has(s)) chosen.delete(s);
        else {
          for (const other of chosen) if (s.id && s.id === other.id) chosen.delete(other);
          chosen.add(s);
        }
        render(b.dataset.option);
      }
    };
    if (multi) {
      $("[data-reset]").onclick = () => {
        chosen.clear();
        render();
      };
      $("[data-apply]").onclick = () => {
        const next = options.filter((s) => chosen.has(s));
        if (next.length !== selected.length || next.some((s) => !selected.includes(s))) apply(next);
        d.close();
      };
    }
    render();
    $("input").focus();
    return d;
  }

  Q.backtestSettings = (host, { onRun, onChange, initialConfig, defaultName, suggestName }) => {
    const initial = initialConfig || {};
    const { single } = Q.tradeInfo;
    const fixed = (s) => single.matches(s?.params);
    const presetLabel = "预设";
    const source = (s) =>
      s.historical ? "历史参数" : s.temporary ? presetLabel : s.builtin ? "内置" : "自定义";
    const options = {
      select: Q.backtestOptions("select"),
      trade: Q.backtestOptions("trade"),
      risk: Q.backtestOptions("risk"),
    };
    // A historical definition can still run after it has been changed or
    // removed in the library. Do not resolve old parameters by id alone.
    const find = (kind, s) => {
      if (!s) return;
      const current = options[kind].find(
        (x) =>
          x.id === s.id &&
          x.name === s.name &&
          x.type === s.type &&
          JSON.stringify(x.params) === JSON.stringify(s.params)
      );
      if (current) return current;
      const snapshot = { ...s, historical: true };
      options[kind].unshift(snapshot);
      return snapshot;
    };
    const choices = {
      select: find("select", initial.selector) ?? options.select[0],
      trade: find("trade", initial.item) ?? options.trade.find((s) => !fixed(s)) ?? options.trade[0],
      risk: (initial.risks || []).map((s) => find("risk", s)).filter(Boolean),
    };
    // Retain the user's ordinary choices while the single-stock profile is active.
    const effective = () =>
      fixed(choices.trade)
        ? {
            ...choices,
            select: options.select.find((s) => s.id === "builtin-bottom" && !s.historical),
            risk: [],
          }
        : choices;
    const labels = Q.strategyInfo.labels;
    const $ = (sel) => host.querySelector(sel);
    const field = (kind, symbol) => `<div class="run-choice" data-kind="${kind}">
       <button type="button" class="bt-choice" data-choice="${kind}" aria-haspopup="dialog">
        <span class="run-choice-label">${icon(symbol, 17)}${labels[kind]}<small>${kind === "risk" ? "选填 · 可多选" : "必选"}</small>${icon("chevron-right", 17)}</span>
        <span class="run-picked"></span><span class="run-desc"></span>
       </button>${kind === "risk" ? `<div class="bt-risks row"></div>` : ""}
      </div>`;
    let dialog;
    host.innerHTML = `<section class="card bt-settings" aria-label="回测设置">
      <h2>基础设置</h2>
      <div class="run-basics">
        <label>任务名称<input data-name maxlength="40" autocomplete="off" required value="${esc(defaultName)}" placeholder="给这次回测起个名字"></label>
        <label>初始资金（元）<span class="bt-money"><input inputmode="decimal" autocomplete="off" aria-label="初始资金（元）" value="${esc(initial.initial ?? 100000)}"><small></small></span></label>
        <label>备注 <small class="muted">选填</small><input data-note maxlength="200" autocomplete="off" value="${esc(initial.note)}" placeholder="记录本次想验证的条件"></label>
      </div>
      <div class="bt-warning bt-error" role="alert" hidden></div>
      <div class="bt-dates"></div>
      <h2 class="run-subheading">策略配置</h2>
      <div class="bt-fields">${field("select", "scan-search")}${field("trade", "arrow-left-right")}${field("risk", "shield-check")}</div>

      <p class="bt-assumptions" role="status" hidden></p>
      <h2 class="run-subheading">成交设置</h2><div class="bt-set-footer row">
        <label class="row" data-unit>买入单位<select aria-label="买入单位">
          <option value="100">100 股整数倍</option>
          <option value="1">按金额估算，允许小数股</option>
        </select></label>
        <div class="bt-times row"><span></span></div>
        <label class="row bt-commission"><input type="checkbox" role="switch" data-fees>计入手续费</label>
        <small data-fixed-fees hidden>100 股整数倍买入 · ${single.fees}</small>
        <button class="btr-link" data-method>成交说明</button>
        <div class="bt-fees row" hidden>
        <label class="row">佣金万分之<input data-rate aria-label="佣金万分之几" inputmode="decimal" value="${esc(initial.fees?.rate ?? 1)}"></label>
        <label class="row">每笔最低<input data-minimum aria-label="每笔最低佣金" inputmode="decimal" value="${esc(initial.fees?.minimum ?? 5)}">元</label>
        <small>买卖双向，只计佣金。买入预算含费用，同一委托同日只算一次最低佣金。</small>
          <span class="bt-error" role="alert" hidden></span>
        </div>
        <button class="btn primary bt-run">${icon("play", 16)}<span>运行回测</span></button>
      </div>
    </section>`;
    const period = periodControls($(".bt-dates"), initial, onChange);
    const cash = $(".bt-money input"),
      lot = $(".bt-set-footer select"),
      run = $(".bt-run");
    lot.value = initial.lotSize === 1 ? "1" : "100";
    const feeSwitch = $("[data-fees]"),
      rate = $("[data-rate]"),
      minimum = $("[data-minimum]");
    feeSwitch.checked = !!initial.fees?.enabled;
    function fees() {
      if (!feeSwitch.checked) return false;
      const r = rate.value.trim(),
        m = minimum.value.trim();
      if (
        !/^(?:\d+(?:\.\d{0,4})?|\.\d{1,4})$/.test(r) ||
        +r >= 10000 ||
        !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(m) ||
        +m > 1e12
      )
        return null;
      return { enabled: true, rate: +r, minimum: +m };
    }
    function updateFees() {
      $(".bt-fees").hidden = fixed(choices.trade) || !feeSwitch.checked;
      const note = $(".bt-fees .bt-error");
      note.hidden = fees() !== null;
      note.textContent = note.hidden
        ? ""
        : "佣金请填 0 至不足 10000，最多四位小数。最低佣金请填非负金额，最多两位小数。";
    }
    feeSwitch.onchange =
      rate.oninput =
      minimum.oninput =
        () => {
          updateFees();
          onChange();
        };
    $("[data-method]").onclick = () => {
      if (fixed(choices.trade)) {
        dialog = Q.modal(
          "成交说明 · 放量探底",
          `<div class="bt-snapshot">
          <section><h3>单股满仓</h3><p>期初空仓，首日开盘可使用前一交易日的收盘信号。仅买排名第一的股票，不符合开盘条件则放弃，不递补。按可用金额买入 100 股的整数倍，期末按收盘价估值。</p></section>
          <section><h3>${single.riskName}</h3><p>${single.risk}</p></section>
          <section><h3>成交与费用</h3><p>${single.fees}买入价向上取整到分，卖出价向下取整到分。分红按 80% 在除权日计入现金。</p></section>
          </div>`
        );
        return;
      }
      dialog = Q.modal(
        "成交说明",
        `<div class="bt-snapshot">
        <section><h3>成交与资金</h3><p>按未复权价格成交和估值。开盘先卖后买，今天买入的股数明天起可卖。整手模式买入和普通减仓向下取整至 100 股，清仓可卖余股。期末保留持仓，不强制卖出。</p></section>
        <section><h3>佣金</h3><p>开启后，买卖均按成交额乘以佣金率计费，每笔至少收取设定的最低金额。同一委托在同一天分笔成交只补差额，跨日重新计算。未成交不收费，不另计税费和滑点。</p></section>
        <section><h3>日线估算</h3><p>停牌或缺价不成交，触及涨停不买、跌停不卖。盘中开盘越过触发线按开盘价，否则按触发价。日内止盈止损先后未知时优先止损。收盘估算使用当天收盘价。</p></section>
        <section><h3>本地行情与权益</h3><p>使用当日可得的价格、名称、风险标记及策略需要的指标。历史名称和退市覆盖可能不完整，样本可能有偏差。持仓缺价沿用最近可核实的估值并注明日期。分红与送转按每 10 股的记录计算，缺少独立到账日，按除权日开盘前模拟到账，现金按税前计。无法还原的持仓权益会中断当日结算。</p></section>
      </div>`
      );
    };
    const amount = () => {
      const v = cash.value.trim();
      return /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(v) && Number(v) <= 1e12 ? Number(v) : 0;
    };
    function updateAmount() {
      const n = amount();
      $(".bt-money small").textContent = n
        ? (n / 1e4).toLocaleString("zh-CN", { maximumFractionDigits: 6 }) + " 万元"
        : "";
      const valid = n > 0;
      cash.setAttribute("aria-invalid", !valid);
      $(".bt-warning").hidden = valid;
      $(".bt-warning").textContent = valid ? "" : "初始资金须大于 0，最多保留两位小数，且不超过一万亿元。";
    }
    cash.oninput = () => {
      updateAmount();
      onChange();
    };
    lot.onchange = () => onChange();
    updateAmount();
    const choice = (k) => $(`[data-choice="${k}"]`);
    function paint() {
      const selected = effective();
      const locked = fixed(selected.trade);
      run.disabled = !Q.days.length || !selected.select || !selected.trade;
      $("[data-fixed-fees]").hidden = !locked;
      $("[data-unit]").hidden = $(".bt-commission").hidden = locked;
      updateFees();
      choice("select").querySelector("small").textContent = locked ? "随交易策略固定" : "必选";
      for (const k of ["select", "trade"]) {
        const s = selected[k],
          b = choice(k);
        b.disabled = !s || (locked && k === "select");
        b.setAttribute("aria-label", `${b.disabled ? "" : "选择"}${labels[k]}，${s?.name || "暂无可用策略"}`);
        b.querySelector(".run-picked").textContent = s?.name || "暂无" + labels[k];
        const note = b.querySelector(".run-desc");
        note.textContent = s ? s.description || summary(s).key : "可在策略与风控中创建";
        b.title = note.textContent;
      }

      const p = selected.trade?.params;
      const times = p?.rules?.filter((r) => r.enabled).map((r) => r.time) ?? [p?.time];
      const names = { next: "下一交易日开盘", close: "收盘估算", intraday: "盘中触价估算" };
      const timing = [...new Set(times.map((t) => names[t]).filter(Boolean))];
      const time = $(".bt-times span");
      time.hidden = !timing.length;
      time.textContent = "成交时间　" + timing.join("、");
      const notes = [];
      if (locked)
        notes.push(
          selected.select
            ? "使用放量探底原版规则，自动匹配选股、大盘风控与交易成本。首日开盘可使用前一交易日的信号。"
            : "缺少内置放量探底选股策略，无法运行。"
        );
      if ([selected.select, selected.trade, ...selected.risk].some((s) => s?.historical))
        notes.push("保留了历史记录中的策略参数。重新运行会使用当前本地行情，并另存一条记录。");
      if (times.includes("intraday")) notes.push("盘中按日线估算触发和成交，无法还原日内先后顺序。");
      if (times.includes("close")) notes.push("收盘信号按当日收盘价估算成交。");
      for (const risk of selected.risk) {
        if (!["sector", "sectorCount"].includes(risk.params.action)) continue;
        const action = risk.params.missing === "skip" ? "跳过本项判断" : "暂停受影响的新增买入";
        notes.push(
          "「" +
            risk.name +
            "」需要当日行业归属，" +
            (Q.stocks.some((s) => s.latestSector)
              ? "缺少数据时"
              : "本地快照缺少最新行业信息，历史归属缺失时将") +
            action +
            "。"
        );
      }
      $(".bt-assumptions").hidden = !notes.length;
      $(".bt-assumptions").textContent = notes.join(" ");
      const risk = choice("risk");
      risk.disabled = locked || !options.risk.length;
      risk.querySelector("small").textContent = locked ? "随交易策略固定" : "选填 · 可多选";
      risk.querySelector(".run-picked").textContent = locked
        ? single.riskName
        : selected.risk.length
          ? "已选 " + selected.risk.length + " 条规则"
          : "不启用风控";
      risk.querySelector(".run-desc").textContent = locked
        ? single.risk
        : selected.risk.length
          ? ""
          : "点击选择单股上限、暂停开仓等规则";
      $(".bt-risks").innerHTML =
        selected.risk
          .map(
            (s, i) =>
              `<button class="tag" data-remove="${i}" title="${esc(summary(s).key)}" aria-label="移除${esc(s.name)}"><span>${esc(s.name)}</span>${icon("x", 14)}</button>`
          )
          .join("") + (selected.risk.length > 1 ? "<button data-clear>全部清空</button>" : "");
    }

    paint();
    const commit = (kind, items) => {
      const previous = effective().select;
      choices[kind] = kind === "risk" ? items : items[0];
      const current = effective().select;
      if (current && previous !== current && suggestName && name.value === defaultName) {
        defaultName = suggestName(current.name);
        name.value = defaultName;
      }
      paint();
      onChange();
    };
    for (const k of Object.keys(options))
      choice(k).onclick = () => {
        dialog = openPicker(
          k,
          options[k],
          k === "risk" ? choices[k] : [choices[k]],
          (list) => commit(k, list),
          source
        );
      };
    $(".bt-risks").onclick = (e) => {
      const b = e.target.closest("button");
      if (b)
        commit(
          "risk",
          b.hasAttribute("data-clear") ? [] : choices.risk.filter((_, i) => i !== Number(b.dataset.remove))
        );
    };
    const name = $("[data-name]"),
      note = $("[data-note]");
    function value() {
      const range = period();
      const selected = effective();
      const locked = fixed(selected.trade);
      const costs = locked ? { enabled: true, rate: 3, minimum: 5 } : fees();
      return !range || !amount() || !selected.select || !selected.trade || costs === null
        ? null
        : {
            ...range,
            name: name.value.trim(),
            note: note.value.trim(),
            initial: amount(),
            lotSize: locked ? 100 : Number(lot.value),
            fees: costs,
            selector: selected.select,
            item: selected.trade,
            risks: [...selected.risk],
          };
    }
    run.onclick = () => {
      const config = value();
      if (!name.value.trim()) {
        name.focus();
        Q.toast("请填写任务名称");
        return;
      }
      if (config) onRun(config);
      else if (!amount()) cash.focus();
    };
    return {
      busy(state) {
        run.disabled = state || !effective().select || !choices.trade || !Q.days.length;
        run.querySelector("span").textContent = state ? "回测中" : "运行回测";
      },
      value,
      period,
      destroy() {
        dialog?.close();
        host.replaceChildren();
      },
    };
  };
})();
