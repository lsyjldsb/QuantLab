(() => {
  "use strict";
  const Q = window.QL,
    { esc, icon } = Q;
  const modes = {
    once: "当日满足",
    streak: "连续满足",
    window: "近几天满足几天",
    events: "近几天新出现几次",
  };
  const relations = { all: "全部满足", any: "任一满足" };
  const makeStep = () => ({ logic: "all", conditions: [], mode: "once", hold: "keep" });
  const options = (entries, value) =>
    Object.entries(entries)
      .map(
        ([key, text]) =>
          `<option value="${esc(key)}" ${String(value) === key ? "selected" : ""}>${esc(text)}</option>`
      )
      .join("");
  const field = (key, caption, value, items) =>
    `<select data-qts-key="${key}" aria-label="${esc(caption)}">${options(items, value)}</select>`;
  const input = (key, title, value, placeholder = "") =>
    `<input type="number" min="1" step="1" max="10000" inputmode="numeric" data-qts-key="${key}" aria-label="${esc(title)}" value="${esc(value)}" placeholder="${placeholder}" ${placeholder ? "" : "required"}>`;
  const iconButton = (cmd, title, glyph) =>
    `<button type="button" class="icon-btn" data-qts="${cmd}" title="${title}" aria-label="${title}">${icon(glyph, 15)}</button>`;
  const button = (cmd, label, glyph = "plus", style = "qts-link") =>
    `<button type="button" data-qts="${cmd}" class="${style}">${icon(glyph, 14)}${label}</button>`;
  const joinWord = (logic) => (logic === "any" ? "或" : "且");

  function timing(step, index, count) {
    const mode = step.mode || "once";
    const windowed = mode === "window" || mode === "events";
    const note = {
      once: "",
      streak: "未满足或缺少数据时，连续天数从零重新计算。",
      window: "包含当前交易日。只累计能确认满足的天数。",
      events: "仅从未满足变成满足时记一次。连续满足多日也只记一次。",
    };
    return `<div class="qts-timing">
      <div class="qts-fields">
        ${field("mode", "判断时长", mode, modes)}
        ${mode === "streak" ? `<label>连续 ${input("days", "连续天数", step.days)} 个交易日</label>` : ""}
        ${
          windowed
            ? `<label>近 ${input("days", "统计窗口天数", step.days)} 个交易日</label>
          <label>至少 ${input("hits", mode === "window" ? "满足天数" : "新信号次数", step.hits)} ${mode === "window" ? "天" : "次"}</label>`
            : ""
        }
        ${index < count - 1 ? field("hold", "本步完成后", step.hold || "keep", { keep: "完成后保留进度", continuous: "之后每天仍要满足" }) : ""}
        ${index > 0 ? `<label>本步限时 ${input("timeout", "完成时限", step.timeout, "不限")} 个交易日</label>` : ""}
      </div>
      ${note[mode] ? `<small>${note[mode]}</small>` : ""}
      ${index < count - 1 && step.hold === "continuous" ? "<small>本步失效或无法判断时，退回这一步并清除后续进度。</small>" : ""}
      <small class="qts-invalid" role="alert"></small>
    </div>`;
  }
  function sourceOf(c) {
    return c.sourceId && Q.library.conditions.find((item) => item.id === c.sourceId);
  }
  function conditionRow(c, subject) {
    const source = sourceOf(c);
    const different = source && source.kind === "boolean" && source.expr !== c.expr;
    const unavailable = subject === "account" && !["cash", "position", "rising"].includes(c.context);
    return `<div class="qts-value">
      <button type="button" class="qts-label" data-qts="edit" title="${esc(c.expr || c.label)}">
      ${esc(c.label)}
      ${unavailable ? '<small class="qts-invalid">检查账户时不能读取个股数据，请更换条件或检查对象。</small>' : source ? `<small>来自我的条件 · ${esc(source.name)}</small>` : ""}
      </button>
      ${different && !unavailable ? button("adopt", "采用共用定义", "refresh-cw") : ""}
      ${iconButton("edit", "修改条件", "pencil")}${iconButton("remove", "移除条件", "trash-2")}
    </div>`;
  }
  function rows(group, subject) {
    return group.conditions
      .map(
        (c, i) => `<div class="qts-row" data-qts-row="${i}">
      ${i ? `<span class="qts-join">${joinWord(group.logic)}</span>` : ""}
      ${
        c.conditions
          ? `<div class="qts-sub" data-qts-sub="${i}">
        <div class="qts-block-header"><strong>条件组</strong>
          ${field("logic", "组内关系", c.logic, relations)}
          ${button("add", "添加条件")}
          ${iconButton("remove", "移除条件组", "trash-2")}
        </div>
        ${rows(c, subject) || "<small>请添加组内条件。</small>"}
      </div>`
          : conditionRow(c, subject)
      }
    </div>`
      )
      .join("");
  }
  function renderStep(step, i, rule) {
    const multi = rule.steps.length > 1,
      number = i + 1;
    const intraday = rule.time === "intraday";
    const showTiming = multi || step.mode !== "once" || (!intraday && step.conditions.length > 0);
    return `<div data-qts-step="${i}" class="qts-block">
       <div class="qts-block-header">
         ${multi ? `<strong>第 ${number} 步</strong>` : ""}
         ${step.conditions.length > 1 ? field("logic", `第 ${number} 步条件关系`, step.logic, relations) : ""}
         ${intraday && step.conditions.length ? button("replace", "更换条件", "arrow-left-right", "btn sm") : button("add", "添加条件", "plus", "btn sm")}
         ${intraday ? "" : button("group", "添加条件组", "layers")}
         ${multi ? iconButton("delete-step", `移除第 ${number} 步`, "trash-2") : ""}
       </div>
       ${rows(step, rule.subject) || `<small>${intraday ? "请设置一个盘中触发条件。" : multi ? "请为这一步添加条件。" : "不加条件时，检查范围内的对象都满足。"}</small>`}
       ${showTiming ? timing(step, i, rule.steps.length) : ""}
     </div>`;
  }
  Q.tradeSteps = (host, rule, onChange = () => {}) => {
    if (!rule.steps?.length) rule.steps = [makeStep()];
    const steps = rule.steps;
    const root = document.createElement("div");
    root.className = "qts";
    host.replaceChildren(root);

    function renderTimeout() {
      const slot = root.querySelector(".qts-timeout");
      const first = steps.findIndex((s, i) => i > 0 && s.timeout > 0);
      if (first < 0) {
        slot.innerHTML = "";
        return;
      }
      const choices = { 0: "结束等待" };
      for (let n = 1; n <= first + 1; n++) choices[n] = "回到第 " + n + " 步";
      if (rule.timeoutReset > first + 1) rule.timeoutReset = 1;
      const restart = rule.timeoutReset ?? 1;
      const hint =
        restart === 0
          ? "超时后停止当前等待。"
          : restart === 1
            ? "超时后清除所有步骤的进度。"
            : `超时后只保留第 ${restart} 步之前的进度。`;
      slot.innerHTML = `<label>若超时 ${field("timeoutReset", "超时处理", restart, choices)}</label>
        <small>最后一天仍有效。${hint}</small>`;
    }
    function checkInputs() {
      root.querySelectorAll("[data-qts-step]").forEach((panel) => {
        const step = steps[panel.dataset.qtsStep];
        const invalid = panel.querySelector(".qts-timing .qts-invalid");
        if (!invalid) return;
        const error = Array.from(panel.querySelectorAll("input")).find((el) => !el.validity.valid);
        invalid.textContent = error
          ? error.getAttribute("aria-label") + "应填 1 至 10000 的整数。"
          : ["window", "events"].includes(step.mode) && step.hits > step.days
            ? "要求的天数或次数不能超过统计窗口。"
            : step.timeout && step.mode === "streak" && step.timeout < step.days
              ? "时限比连续天数短，无法完成这一步。"
              : "";
      });
    }
    function draw() {
      const multi = steps.length > 1;
      const intraday = rule.time === "intraday";
      const reset = rule.resetConditions || [];
      root.innerHTML = `<div class="qts-title">
        <h3>触发条件</h3><span>${intraday ? "盘中触价" : multi ? `按顺序判断 · ${steps.length} 步` : "同时判断"}</span>
        ${!multi && !intraday ? button("step", "按顺序判断", "list-ordered") : ""}
        </div>
        ${intraday ? intradayMessage() : multi ? "<small>上一步完成后，下一交易日才开始判断下一步。移除到只剩一步时，恢复同时判断。</small>" : ""}
        <div class="qts-list">${steps.map((step, i) => renderStep(step, i, rule)).join("")}</div>
        <div class="qts-timeout"></div>
        <div class="qts-actions">
         ${multi && !intraday ? button("step", "添加下一步", "plus", "btn sm") : ""}
         ${!intraday && (multi || reset.length || (steps[0].mode && steps[0].mode !== "once")) ? button("reset", "添加重置条件", "rotate-ccw") : ""}
        </div>
        ${
          reset.length
            ? `<div data-qts-reset class="qts-block">
        <strong>任一满足时重置</strong>
        <small>从第一步重新开始，重置当天不再判断。保留已发计划和本轮持仓次数。</small>
        ${rows({ logic: "any", conditions: reset }, rule.subject)}
        </div>`
            : ""
        }`;
      renderTimeout();
      checkInputs();
    }
    function intradayMessage() {
      if (rule.subject !== "holdings" || rule.target !== "self")
        return '<small class="qts-invalid">请检查全部持仓，仅操作触发的个股。</small>';
      const [step] = steps,
        c = step.conditions[0];
      const invalid =
        steps.length !== 1 ||
        step.conditions.length > 1 ||
        step.mode !== "once" ||
        rule.resetConditions?.length ||
        (c &&
          (!["profit", "avgProfit", "drawdown"].includes(c.context) ||
            ![">=", "<="].includes(c.op) ||
            (c.context === "drawdown" && c.op !== ">=")));
      return invalid
        ? '<small class="qts-invalid">请仅保留一个当日触价条件，移除其他步骤和重置条件。也可改回收盘判断。</small>'
        : "<small>按首次成交价或持仓均价判断涨跌幅，也可以设置从昨日持仓高点回落的幅度。</small>";
    }
    function update(focus) {
      draw();
      onChange();
      if (focus) root.querySelector(focus)?.focus();
    }
    function locate(el) {
      const i = Number(el.closest("[data-qts-step]")?.dataset.qtsStep);
      const step = steps[i];
      const index = Number(el.closest("[data-qts-row]")?.dataset.qtsRow);
      const sub = el.closest("[data-qts-sub]");
      const group = sub ? step.conditions[sub.dataset.qtsSub] : step;
      const list = el.closest("[data-qts-reset]") ? rule.resetConditions : group?.conditions;
      return { i, step, index, sub, group, list };
    }
    function pick(list, index, replace = false) {
      if (index === undefined && list.length >= 16) return Q.toast("每组最多添加 16 条条件");
      Q.conditionPicker({
        kind: "trade",
        subject: rule.subject,
        intraday: rule.time === "intraday",
        existing: replace ? undefined : list[index],
        onUse: (c) => {
          if (index === undefined) list.push(c);
          else list[index] = c;
          update();
        },
      });
    }
    root.onclick = (e) => {
      e.stopPropagation();
      const btn = e.target.closest("button[data-qts]");
      if (!btn) return;
      const { i, index, step, sub, list } = locate(btn);
      switch (btn.dataset.qts) {
        case "add":
          return pick(list);
        case "edit":
          return pick(list, index);
        case "replace":
          return pick(list, 0, true);
        case "adopt": {
          const source = sourceOf(list[index]);
          if (!source || source.kind !== "boolean") return;
          list[index] = {
            sourceId: source.id,
            label: source.name,
            expr: source.expr,
            template: source.template,
          };
          break;
        }
        case "remove":
          if (sub && btn.closest(".qts-block-header")) step.conditions.splice(index, 1);
          else list.splice(index, 1);
          break;
        case "group":
          if (list.length >= 16) return Q.toast("每组最多添加 16 条条件");
          list.push({ logic: step.logic === "any" ? "all" : "any", conditions: [] });
          return update(`[data-qts-step="${i}"] [data-qts-sub="${list.length - 1}"] [data-qts="add"]`);
        case "step":
          if (steps.length >= 16) return Q.toast("一条规则最多设置 16 步");
          steps.push(makeStep());
          return update(`[data-qts-step="${steps.length - 1}"] [data-qts="add"]`);
        case "delete-step":
          steps.splice(i, 1);
          delete steps[0].timeout;
          if (rule.timeoutReset > i + 1 || rule.timeoutReset > steps.length) rule.timeoutReset--;
          break;
        case "reset":
          return pick((rule.resetConditions ??= []));
      }
      update();
    };
    root.oninput = (e) => {
      e.stopPropagation();
      const el = e.target,
        key = el.dataset.qtsKey;
      if (!key) return;
      const { step, group } = locate(el);
      if (el.type === "number") {
        step[key] = Number.isFinite(el.valueAsNumber) ? el.valueAsNumber : null;
        if (key === "timeout") renderTimeout();
        checkInputs();
      } else if (key === "timeoutReset") {
        rule.timeoutReset = Number(el.value);
        renderTimeout();
      } else {
        group[key] = el.value;
        if (key === "mode") {
          if (el.value !== "once") step.days ??= el.value === "streak" ? 2 : 5;
          if (["window", "events"].includes(el.value)) step.hits ??= Math.min(2, step.days);
        }
        draw();
      }
      onChange();
    };
    root.onchange = (e) => e.stopPropagation();
    draw();
  };
})();
