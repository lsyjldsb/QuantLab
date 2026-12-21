(() => {
  "use strict";
  const Q = window.QL,
    { esc, icon, date, num } = Q;
  const checkpoint = "tradeTrial";
  const titles = {
    rows: "规则判断",
    riskReports: "风控检查",
    plans: "待执行",
    fills: "模拟成交",
    closed: "撤单与到期",
    positions: "持仓",
    timeline: "逐日记录",
  };
  const labels = { buy: "建仓", add: "加仓", reduce: "减仓", sell: "清仓", adjust: "调仓" };
  const note = "预演不计费用，临时持仓和成交不写入账户。";
  const size = 40;
  const dayLabel = (day) => (/^\d{4}-\d\d-\d\d$/.test(day) ? date(day) : esc(day || "—"));
  const number = (n, precision = 2) => (n == null ? "—" : num(n, precision));
  const shares = (n) => (n == null ? "—" : Number(n).toLocaleString("zh-CN", { maximumFractionDigits: 4 }));
  const action = (r) =>
    `<span class="qtck-action ${esc(r.action)}">${esc(labels[r.action] || r.action || "—")}</span>`;
  const symbol = (r) =>
    `<span class="qtck-stock">${esc(r.name || r.symbol || "—")}<small>${esc(r.symbol || "")}</small>${r.missing ? '<small class="qs-warn">无当日行情，沿用已有价格</small>' : ""}${r.pairId ? `<small class="qtck-swap">配对 ${esc(r.pairId)} · ${esc(r.counterpart)}</small>` : ""}</span>`;
  const metric = (title, text) => `<div><small>${title}</small><b>${text}</b></div>`;
  const field = (key, label, value, placeholder = "", required = false) =>
    `<label class="qtck-field">${label}${required ? " *" : ""}<input type="number" step="any" min="0" name="${key}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required ? "required" : ""}></label>`;
  const sign = (value) =>
    JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]])
          )
        : v
    );
  const signature = (item, selector, risks, lotSize) =>
    sign([
      Q.version,
      Q.indexVersion,
      item.type,
      item.params,
      selector.id,
      selector.type,
      selector.params,
      ...(risks.length || lotSize !== 1 ? [lotSize, risks.map((r) => [r.id, r.type, r.params])] : []),
    ]);
  const riskName = (r) => r.name || "未命名风控规则";
  const tradeName = (t) => t.name || "未命名交易策略";
  const explanation = (r) => Q.strategyInfo.overview(r).filter(Boolean).join(" · ");
  const withDraft = (kind, draft) => {
    const saved = Q.strategies(kind);
    return draft ? [draft, ...saved.filter((s) => s.id !== draft.id)] : saved;
  };
  const needsEdit = (item) => Q.strategyInfo.missing(item).length > 0;
  const defaults = () => ({ pct: 100, overrides: Object.create(null) });
  const unit = (r) =>
    ["buy", "add"].includes(r.action) ? (n) => number(n) + " 元" : (n) => shares(n) + " 股";
  function positionCard(pos = {}) {
    return `<section class="qtck-position">
      <div class="qtck-inputs">
        <label class="qtck-field">股票名称或代码 *<input name="symbol" list="qtck-symbols" value="${esc(pos.symbol)}" placeholder="输入名称或代码" autocomplete="off" required></label>
        ${field("shares", "持股数量（股）", pos.shares, "", true)}
        ${field("firstPrice", "首次买入价（元）", pos.firstPrice, "", true)}
        ${field("days", "持有天数（含起始日）", pos.days ?? 2, "默认 2 天")}
        <button data-check="remove" class="icon-btn" aria-label="移除持仓" title="移除持仓">${icon("trash-2", 16)}</button>
      </div>
      <details ${pos.originalBudget || pos.reduced ? "open" : ""}>
        <summary>成本、持仓高点与加减仓记录</summary>
        <div class="qtck-inputs">
          ${field("averagePrice", "持仓均价（元）", pos.averagePrice, "同首次买入价")}
          ${field("highestPrice", "此前持仓最高价（元）", pos.highestPrice, "同首次买入价")}
          ${field("originalBudget", "本轮单股预算（元）", pos.originalBudget, "核对加仓时填写")}
          ${field("cumulative", "本轮累计已买（元）", pos.cumulative, "默认均价 × 股数")}
          ${field("addCount", "已加仓次数", pos.addCount)}
          ${field("remainingSoldShares", "减仓后未买回（股）", pos.remainingSoldShares)}
          <label class="qtck-checkbox"><input type="checkbox" name="reduced" ${pos.reduced ? "checked" : ""}>本轮已实际减仓</label>
        </div>
      </details>
    </section>`;
  }
  function stockFor(text) {
    const key = text.trim().toUpperCase().split(/\s+/)[0];
    if (!key) return;
    return Q.stocks.find((s) => [s.code, s.market + s.code, s.name?.toUpperCase()].includes(key));
  }
  function readPositions(root) {
    const used = new Set();
    return Array.from(root.querySelectorAll(".qtck-position"), (card, i) => {
      const prefix = "第 " + (i + 1) + " 只持仓，";
      const stock = stockFor(card.querySelector("[name=symbol]").value);
      if (!stock) throw Error(prefix + "请输入本地行情中的股票代码或完整名称");
      const symbol = stock.market + stock.code;
      if (used.has(symbol)) throw Error("重复持仓 " + symbol + "，请合并为一条");
      used.add(symbol);
      const position = { symbol };
      for (const el of card.querySelectorAll("[type=number]")) {
        if (!el.value && !el.required && !el.validity.badInput) continue;
        const value = el.valueAsNumber;
        if (
          !Number.isFinite(value) ||
          value < 0 ||
          (!value &&
            ["shares", "firstPrice", "averagePrice", "highestPrice", "days", "originalBudget"].includes(
              el.name
            )) ||
          (["days", "addCount"].includes(el.name) && !Number.isInteger(value))
        )
          throw Error(prefix + "请核对" + el.parentElement.textContent.replace("*", "").trim());
        position[el.name] = value;
      }
      position.reduced = card.querySelector("[name=reduced]").checked || position.remainingSoldShares > 0;
      return position;
    });
  }

  Q.tradeTrial = (initialTrade = null, presetRisk = null) => {
    const selectors = Q.strategies("select");
    const combo = !initialTrade;
    const trades = withDraft("trade", initialTrade).filter(
      (t) =>
        t.type === "rules" && !Q.tradeInfo.single.matches(t.params) && t.params.rules?.some((r) => r.enabled)
    );
    const guards = withDraft("risk", presetRisk);
    const d = Q.modal(combo ? "组合预演" : "交易策略 · 逐日核对", '<div class="qtck"></div>', {
      width: 1120,
    });
    const root = d.querySelector(".qtck");
    const $ = (selector) => root.querySelector(selector);
    if (!Q.days?.length || !selectors.length) {
      root.innerHTML =
        '<p class="qtck-empty">' +
        (!selectors.length ? "请先创建选股策略。" : "缺少可用交易日，请先更新本地行情。") +
        "</p>";
      return;
    }
    if (!trades.length) {
      d.style.width = "510px";
      root.innerHTML = `<div class="qtck-first">${icon("layers", 30)}<h3>需要一套可用的交易策略</h3>
      <p>${Q.strategies("trade").some((s) => Q.tradeInfo.single.matches(s.params)) ? "放量探底的单仓策略使用固定规则，请在回测中查看逐日判断。也可以新建其他交易策略进行组合预演。" : Q.strategies("trade").length ? "已有交易策略缺少设置或还没启用规则。可以返回交易策略列表编辑，也可以新建一套。" : "先确定要买哪些股票、怎么分配资金。保存后会回到这里继续预演。"}</p>
      <button class="btn primary" data-check="create-trade">${icon("plus", 16)}新建交易策略</button></div>`;
      $("[data-check=create-trade]").onclick = () => {
        const before = new Set(Q.strategies("trade").map((s) => s.id));
        Q.tradeEditor({
          onSave: () => {
            document.querySelector(".qs-tabs [aria-pressed=true]")?.click();
            const created = Q.strategies("trade").find((t) => !before.has(t.id));
            if (!created?.params.rules.some((r) => r.enabled)) {
              Q.toast("请先启用交易规则");
              return;
            }
            d.close();
            Q.tradeTrial(null, presetRisk);
          },
        });
      };
      return;
    }
    const record = Q.read(checkpoint, null);
    let item = initialTrade || trades.find((t) => t.id === record?.tradeId) || trades[0];
    let risks = presetRisk ? [presetRisk] : [];
    let selector = selectors.find((s) => s.id === Q.state.select) || selectors[0];
    let day = Q.days[Math.max(0, Q.days.length - 5)],
      active = "rows",
      query = "",
      filter = "all",
      page = 0;
    let input,
      result,
      step = defaults(),
      controller;
    const status = () => '<div class="qtck-status" role="status" hidden></div>';
    function notify(text, error = true) {
      const el = $(".qtck-status");
      el.hidden = !text;
      el.textContent = text;
      el.classList.toggle("qtck-error", error);
      if (text) el.scrollIntoView({ block: "nearest" });
    }
    function setDate(value, dir) {
      day = value;
      Q.tradingDay($(".screen-day"), Q.days, day, setDate, "起始");
      $(".qtck-until").textContent =
        day === Q.days.at(-1) ? "已是最新交易日，仅核对当日信号" : "可推进至 " + date(Q.days.at(-1));
      if (dir) $('[data-step="' + dir + '"]')?.focus({ preventScroll: true });
    }
    function showSelector() {
      $("[data-check=selector]").innerHTML =
        `<b>${esc(selector.name)}</b><span class="tag">${Q.selectionView.output(selector)}</span>${icon("chevron-right", 16)}`;
      $(".qtck-selector-note").textContent = selector.description;
    }
    function showTrade() {
      const count = item.params.rules.filter((r) => r.enabled).length;
      $("[data-check=trade]").innerHTML =
        `<b>${esc(tradeName(item))}</b><span class="tag">${count} 条规则</span>${icon("chevron-right", 16)}`;
      $(".qtck-trade-note").textContent = explanation(item);
    }
    function tradePicker() {
      const dialog = Q.modal(
        "选择交易策略",
        `<div class="pick-find">${icon("search", 17)}<input type="search" aria-label="搜索交易策略" placeholder="搜索策略名称、备注或规则"></div><div class="pick-options"></div>`,
        { width: 680 }
      );
      dialog.classList.add("strategy-picker");
      const search = dialog.querySelector("input"),
        options = dialog.querySelector(".pick-options");
      const refresh = () => {
        const key = search.value.trim().toLowerCase();
        options.innerHTML =
          trades
            .map((t, i) => {
              const names = t.params.rules
                .filter((r) => r.enabled)
                .map((r) => r.name)
                .join("、");
              const scope = explanation(t);
              if (key && ![t.name, t.description, names, scope].join(" ").toLowerCase().includes(key))
                return "";
              return `<button data-choice="${i}" aria-pressed="${item === t}">
            <span class="strategy-symbol">${icon("chart-no-axes-combined", 21)}</span>
            <span class="pick-description"><span><b>${esc(tradeName(t))}</b></span><span>${esc(scope)}</span>
            <small>${esc(t.description && t.description !== scope ? t.description : names)}</small></span>
            ${icon(item === t ? "circle-check" : "chevron-right", 17)}</button>`;
            })
            .join("") || '<div class="empty-block">没有匹配的交易策略</div>';
      };
      options.onclick = (e) => {
        const id = e.target.closest("[data-choice]")?.dataset.choice;
        if (id == null) return;
        item = trades[Number(id)];
        showTrade();
        notify("");
        dialog.close();
      };
      search.oninput = refresh;
      search.onkeydown = (e) => {
        if (e.key === "Enter" && !e.isComposing) options.querySelector("button")?.click();
      };
      refresh();
      search.focus();
    }
    function riskOptions() {
      return `<section class="qtck-guards">
        <div class="between"><h3>风控规则 <small class="qtck-count"></small></h3>
          <div class="row">${guards.length > 4 ? '<input type="search" name="riskQuery" aria-label="搜索风控规则" placeholder="搜索名称、条件或动作">' : ""}
          <button data-check="clear-risks" class="blue">清空选择</button></div></div>
        ${
          guards.length
            ? `<div class="qtck-guard-list">${guards
                .map((r, i) => {
                  const pending = needsEdit(r);
                  return `<label><input type="checkbox" name="risk" value="${i}" ${risks.includes(r) ? "checked" : ""} ${pending ? "disabled" : ""}>
            <span><b>${esc(riskName(r))}${pending ? " · 待补充" : ""}</b><small>${esc(explanation(r))}</small></span>
          </label>`;
                })
                .join("")}</div>
        <p class="qtck-tip qtck-no-match" hidden>没有匹配的风控规则</p>`
            : '<p class="qtck-tip">尚未创建风控规则。可以直接预演，也可以稍后在「风控规则」中添加。</p>'
        }
      </section>`;
    }
    function updateGuards() {
      const boxes = Array.from(root.querySelectorAll("[name=risk]"));
      risks = boxes.filter((b) => b.checked).map((b) => guards[+b.value]);
      $(".qtck-count").textContent = guards.length
        ? "已选 " + risks.length + " / " + guards.length + " 条 · 可多选"
        : "选填";
      $("[data-check=clear-risks]").hidden = !risks.length;
      if (!boxes.length) return;
      const key = $("[name=riskQuery]")?.value.trim().toLowerCase() || "";
      for (const box of boxes)
        box.parentElement.hidden = !!key && !box.parentElement.textContent.toLowerCase().includes(key);
      $(".qtck-no-match").hidden = boxes.some((b) => !b.parentElement.hidden);
    }
    function amountHints() {
      for (const field of root.querySelectorAll(".qtck-pair input")) {
        const value = field.valueAsNumber;
        field.parentElement.querySelector("small").textContent =
          value >= 10000
            ? (value / 10000).toLocaleString("zh-CN", { maximumFractionDigits: 6 }) + " 万元"
            : "";
      }
    }
    function picker() {
      const dialog = Q.modal("选择选股策略", "", { width: 650 });
      dialog.classList.add("strategy-picker");
      Q.selectionView
        .picker(dialog.querySelector(".modal-body"), selectors, selector.id, (s) => {
          selector = s;
          showSelector();
          notify("");
          dialog.close();
        })
        .focus();
    }
    function resumable() {
      const previous = Q.read(checkpoint, null);
      const find = selectors.find((s) => s.id === previous?.selectorId);
      if (!find) return null;
      const t = trades.find((t) => t.id === previous.tradeId) ?? initialTrade ?? item;
      const prior = (previous.riskIds || []).map((id) => guards.find((r) => (r.id ?? null) === id));
      const lotSize = previous.lotSize ?? 1;
      if (
        prior.some((r) => !r) ||
        (initialTrade && initialTrade !== t) ||
        (presetRisk && !prior.includes(presetRisk))
      )
        return null;
      return previous.key === signature(t, find, prior, lotSize)
        ? { ...previous, item: t, selector: find, risks: prior, lotSize }
        : null;
    }
    function setup() {
      d.style.width = "940px";
      if (input) {
        day = input.day;
        selector = input.selector;
        item = input.item;
        risks = input.risks;
      }
      const saved = resumable();
      const lots = (input?.lotSize ?? (combo ? 100 : 1)) === 100;
      root.innerHTML = `<div class="qtck-settings">
        <div class="between"><div class="screen-day"></div><small class="qtck-until"></small></div>
        <div class="qtck-strategy"><div>
        <small>选股策略</small><button data-check="selector"></button><p class="qtck-scope qtck-selector-note"></p></div>
        <div><small>交易策略</small><button data-check="trade"></button><p class="qtck-scope qtck-trade-note"></p></div></div>
        ${riskOptions()}
        <div class="qtck-pair">${field("initial", "初始本金（元）", input?.initial ?? 100000, "", true)}${field("cash", "起始现金（元）", input?.cash ?? 100000, "", true)}
          <label class="qtck-field">买入单位<select name="lotSize"><option value="100" ${lots ? "selected" : ""}>100 股整数倍</option><option value="1" ${lots ? "" : "selected"}>按金额估算，允许小数股</option></select></label></div>
        <div class="between"><h3>起始持仓 <small>选填</small></h3><button class="btn sm" data-check="add">${icon("plus", 15)}添加持仓</button></div>
        <div class="qtck-holdings">${(input?.positions || []).map(positionCard).join("")}</div>
        <datalist id="qtck-symbols"></datalist>
        <p class="qtck-tip">起始现金只填买入股票后剩下的现金，持仓市值另计。${note}</p>
        ${saved ? `<div class="qtck-restore between"><span>上次核对至 ${date(saved.lastDay)} · ${esc(saved.selector.name)} × ${esc(tradeName(saved.item))} · ${saved.risks.length} 条风控</span><div class="row"><button data-check="forget">清除记录</button><button class="btn sm" data-check="restore">继续上次核对</button></div></div>` : ""}
        ${status()}
        <div class="qtck-bottom between"><small>仅在当前浏览器保留最近一次核对设置和操作。</small>
          <div class="row">${result ? '<button class="btn" data-check="back">返回结果</button>' : ""}<button class="btn primary" data-check="start">${icon("play", 15)}${result ? "从起点重新核对" : combo ? "开始预演" : "开始核对"}</button></div></div>
        </div>`;
      for (const label of root.querySelectorAll(".qtck-pair label"))
        label.append(document.createElement("small"));
      showSelector();
      showTrade();
      updateGuards();
      setDate(day);
      amountHints();
      d.scrollTop = 0;
    }
    function begin() {
      const initial = $("[name=initial]").valueAsNumber,
        cash = $("[name=cash]").valueAsNumber;
      if (!(initial > 0) || !(cash >= 0)) throw Error("请输入正数本金和非负的起始现金");
      const lotSize = Number($("[name=lotSize]").value);
      return {
        item,
        selector,
        day,
        initial,
        cash,
        lotSize,
        risks,
        positions: readPositions(root),
        steps: [],
      };
    }
    function save() {
      const { item, selector, day, initial, cash, positions, steps, risks, lotSize } = input;
      Q.write(checkpoint, {
        key: signature(item, selector, risks, lotSize),
        tradeId: item.id,
        riskIds: risks.map((r) => r.id ?? null),
        lotSize,
        selectorId: selector.id,
        lastDay: result.day,
        day,
        initial,
        cash,
        positions,
        steps,
      });
    }
    async function run(request) {
      if (controller) return;
      controller = new AbortController();
      const { signal } = controller;
      notify("正在按本地行情核对…", false);
      root.inert = true;
      try {
        const data = await Q.tradeCheck(request, signal);
        if (signal.aborted) return;
        if (!data?.day || !Array.isArray(data.rows)) throw Error("核对数据不完整，请重新核对");
        if (!input || request.steps.length === 0) {
          active = "rows";
          query = "";
          filter = "all";
        }
        input = request;
        result = data;
        selector = request.selector;
        item = request.item;
        risks = request.risks;
        step = defaults();
        page = 0;
        save();
        render();
      } catch (err) {
        if (!signal.aborted) notify(err.message || "无法完成核对，请检查设置");
      } finally {
        root.inert = false;
        controller = null;
      }
    }
    function orderControls(row) {
      if (!result.nextDay) return "无后续行情";
      if (step.cancel) return "撤销全部余单";
      const patch = step.overrides[row.id] || {};
      return `<div class="qtck-override"><input type="number" aria-label="${esc(row.name)}本次成交比例" data-part="${esc(row.id)}" min="0" max="100" value="${esc(patch.pct)}" placeholder="默认" ${patch.cancel ? "disabled" : ""}> % <label><input type="checkbox" data-cancel="${esc(row.id)}" ${patch.cancel ? "checked" : ""}>撤销</label></div>`;
    }
    const metrics = [
      ["requested", "原计划买入"],
      ["limited", "限额后可买"],
      ["allowed", "最终可买"],
      ["sell", "拟卖出"],
    ];
    function flow() {
      const summary = result.summary;
      if (!summary || (!risks.length && !combo)) return "";
      const paired = result.plans?.some((r) => r.conditional);
      return `<div class="qtck-flow">
        ${metrics.map(([key, label]) => `<div>${label}<b>${number(summary[key])}</b>元</div>`).join("")}
      </div>${paired ? "<small>配对买入需等原持仓清仓后再核算，不提前预留买入金额。</small>" : ""}`;
    }
    function compare() {
      const available = guards.filter((r) => !needsEdit(r));
      if (!available.length) return;
      const alt = Q.modal(
        "对比一条风控的影响",
        `<div class="qtck qtck-compare">
        <p>对比 ${date(input.day)}${input.day === result.day ? " 当日" : " 至 " + date(result.day)}的计划。沿用相同的行情、起始账户和成交设置，原预演保持不变。</p>
        <div class="qtck-compare-options">
          <label class="qtck-field">对比方案<select name="variant">
          ${available.map((r, i) => `<option value="${i}">${risks.includes(r) ? "移除" : "加入"}「${esc(riskName(r))}」</option>`).join("")}
          </select></label>
          <button class="btn primary" data-compare>${icon("git-compare", 16)}开始对比</button>
        </div>
        <p class="qtck-tip"></p><div class="qtck-report" role="status"></div>
      </div>`,
        { width: 680 }
      );
      const variant = alt.querySelector("select"),
        start = alt.querySelector("[data-compare]"),
        report = alt.querySelector(".qtck-report");
      const pick = () => {
        const selected = available[+variant.value];
        alt.querySelector(".qtck-tip").textContent = explanation(selected);
        report.textContent = "";
      };
      pick();
      variant.onchange = pick;
      const control = new AbortController();
      alt.addEventListener("close", () => control.abort(), { once: true });
      start.onclick = async () => {
        const r = available[+variant.value];
        const remove = risks.includes(r);
        const compareRisks = guards.filter((g) => (g === r ? !remove : risks.includes(g)));
        start.disabled = variant.disabled = true;
        report.textContent = "正在逐日核对两组计划…";
        try {
          const { comparison } = await Q.tradeCheck({ ...input, compareRisks }, control.signal);
          if (!comparison) throw Error("无法获取两组计划，请重新预演");
          const { primary, alternate, firstDay, rule, details } = comparison;
          const lines = Array.isArray(details) ? details : [details];
          report.innerHTML = `<h3>${firstDay ? "首次差异 · " + esc(date(firstDay)) : "截至 " + date(result.day) + "，两组计划相同"}</h3>
            <p>${remove ? "移除" : "加入"}「${esc(rule || riskName(r))}」${!firstDay ? "，以下为最后一日金额" : ""}</p>
            <table><thead><tr><th>金额（元）</th><th>当前组合</th><th>对比方案</th><th>变化</th></tr></thead>
            <tbody>${metrics
              .map(([key, label]) => {
                const v = primary[key],
                  next = alternate[key],
                  delta = Math.round(100 * (next - v)) / 100;
                return `<tr><td>${label}</td><td>${number(v)}</td><td>${number(next)}</td><td class="${delta ? "blue" : "muted"}">${delta > 0 ? "+" : ""}${number(delta)}</td></tr>`;
              })
              .join("")}</tbody></table>
            ${lines
              .filter(Boolean)
              .map((s) => `<p>${esc(s)}</p>`)
              .join("")}`;
        } catch (err) {
          if (!control.signal.aborted) report.textContent = err.message;
        } finally {
          start.disabled = variant.disabled = false;
        }
      };
    }
    function reports(list) {
      function symbols(label, stocks) {
        if (!stocks?.length) return "";
        return `<details><summary>${label}（${stocks.length}）</summary><p>${esc(stocks.join("、"))}</p></details>`;
      }
      return list
        .map((r) => {
          const state = r.active == null ? "unknown" : r.active ? "active" : "inactive";
          const stateName = { unknown: "无法判断", active: "已生效", inactive: "未触发" }[state];
          return `<article class="qtck-risk-card">
          <div class="row"><span class="qtck-state ${state}">${stateName}</span><strong>${esc(r.name)}</strong>
          ${r.limit != null ? `<span>限额 ${number(r.limit)} 元</span>` : ""}
          ${r.sell != null ? `<span>另需卖出 ${number(r.sell)} 元</span>` : ""}</div>
          <p>${esc(r.detail)}</p>
          ${symbols("匹配明细", r.hits)}${symbols("数据不足", r.unknown)}
        </article>`;
        })
        .join("");
    }
    function columns() {
      const rule = [
        "规则",
        (r) => (r.riskSource ? '<small class="qtck-risk-source">风控</small> ' : "") + esc(r.rule),
        "text",
      ];
      const stock = ["股票", symbol];
      const act = ["动作", action];
      const why = [
        "判断依据与处理结果",
        (r) => {
          const detail =
            active === "rows" && risks.length && (r.riskSource || r.requested !== r.allowed || r.pairId);
          return (
            esc(r.reason || "—") +
            (detail ? '<details class="qtck-basis"><summary>当日风控依据</summary></details>' : "")
          );
        },
        "text why",
      ];
      const amount = (name, key, precision) => [name, (r) => number(r[key], precision), "numeric"];
      const orderAmount = (name, key) => [
        name,
        (r) => (r[key] == null ? "—" : number(Math.abs(r[key]))),
        "numeric",
      ];
      const quantity = (name, key) => [name, (r) => shares(r[key]), "numeric"];
      const cols = {
        rows: [
          stock,
          rule,
          act,
          ...(selector.ranking ? [amount("原排名", "rank", 0)] : []),
          ...(selector.scoring ? [amount("评分", "score")] : []),
          orderAmount("计划金额（元）", "requested"),
          ...(risks.length ? [orderAmount("限额后（元）", "limited")] : []),
          orderAmount("拟执行（元）", "allowed"),
          why,
        ],
        plans: [
          stock,
          rule,
          act,
          ["计划日", (r) => dayLabel(r.day)],
          ["执行日", (r) => dayLabel(r.when)],
          ["已成交", (r) => unit(r)(r.filled), "numeric"],
          [
            "尚余",
            (r) =>
              unit(r)(r.remaining) +
              (r.conditional ? '<small class="qtck-conditional">等待换出 · 未预留</small>' : ""),
            "numeric",
          ],
          ["下一步处理", orderControls],
          ["原因", (r) => esc(r.reason || "—"), "text"],
        ],
        positions: [
          stock,
          quantity("股数", "shares"),
          amount("市值（元）", "marketValue"),
          amount("首次价", "firstPrice", 4),
          amount("持仓均价", "averagePrice", 4),
          amount("持有天数", "days", 0),
          amount("单股预算", "originalBudget"),
          amount("累计买入", "cumulative"),
          amount("加仓次数", "addCount", 0),
          quantity("未买回股数", "remainingSoldShares"),
        ],
        fills: [
          stock,
          rule,
          act,
          ["成交日", (r) => dayLabel(r.day)],
          amount("成交价", "price", 4),
          quantity("股数", "shares"),
          amount("成交金额（元）", "amount"),
          why,
        ],
        closed: [
          stock,
          rule,
          act,
          ["计划日", (r) => dayLabel(r.day)],
          ["状态", (r) => (r.status === "expired" ? "到期" : "撤销")],
          ["释放额度", (r) => unit(r)(r.released), "numeric"],
          why,
        ],
        timeline: [
          ["交易日", (r) => dayLabel(r.day)],
          amount("入选只数", "selected", 0),
          amount("计划笔数", "planned", 0),
          amount("成交笔数", "filled", 0),
          amount("总资产（元）", "assets"),
          amount("可用（元）", "available"),
          amount("预留（元）", "reserved"),
          [
            "",
            (r) =>
              r.day === result.day
                ? '<span class="tag">当前</span>'
                : `<button class="blue" data-check="rewind" data-day="${esc(r.day)}">回到这天</button>`,
          ],
        ],
      };
      return cols[active];
    }
    function table() {
      const cols = columns(),
        key = query.trim().toLowerCase();
      const all = result[active] || [];
      const list = all.filter((r) => {
        if (active === "rows" && filter !== "all") {
          if (filter === "trigger" && !r.trigger) return false;
          if (filter === "allowed" && !r.allowed) return false;
          if (filter === "skipped" && r.allowed) return false;
          if (filter === "paired" && !r.pairId) return false;
          if (filter === "changed" && !(r.riskSource || r.requested !== r.allowed)) return false;
        }
        return (
          !key ||
          [
            r.symbol,
            r.name,
            r.rule,
            r.reason,
            r.detail,
            r.hits,
            r.unknown,
            r.pairId,
            r.counterpart,
            labels[r.action],
            r.day,
          ]
            .join(" ")
            .toLowerCase()
            .includes(key)
        );
      });
      const empty = {
        rows: "当日没有需要判断的股票",
        riskReports: "当日没有风控检查结果",
        plans: "本日没有待执行的计划",
        fills: "本日没有模拟成交",
        closed: "本日没有撤单或到期的余单",
        positions: "当前空仓",
        timeline: "暂无逐日记录",
      };
      const offset = page * size;
      const showing = list.slice(offset, offset + size);
      const content =
        active === "riskReports"
          ? reports(showing)
          : showing
              .map(
                (r) =>
                  "<tr>" +
                  cols
                    .map(
                      ([title, read, style = ""]) =>
                        `<td data-label="${title}" class="${style}">${read(r)}</td>`
                    )
                    .join("") +
                  "</tr>"
              )
              .join("");
      $(".qtck-grid").innerHTML = content
        ? active === "riskReports"
          ? content
          : `<table><thead><tr>${cols.map(([name, , style = ""]) => `<th class="${style}">${name}</th>`).join("")}</tr></thead><tbody>${content}</tbody></table>`
        : `<p class="qtck-empty">${all.length ? "没有符合筛选的记录" : empty[active]}</p>`;
      $(".qtck-grid").scrollTo(0, 0);
      $(".qtck-pager").innerHTML =
        `<span>共 ${list.length} 条</span>${list.length > size ? `<button class="icon-btn" data-check="prev-page" aria-label="上一页" ${page ? "" : "disabled"}>${icon("chevron-left", 16)}</button>${page + 1} / ${Math.ceil(list.length / size)}<button class="icon-btn" data-check="next-page" aria-label="下一页" ${offset + size >= list.length ? "disabled" : ""}>${icon("chevron-right", 16)}</button>` : ""}`;
    }
    function panel() {
      const hints = {
        plans: "留空时按下方统一比例处理。可为单笔指定比例或撤销，比例按该笔剩余量计算。",
        timeline: "回到之前的日期会重新计算至当天，之后的模拟操作将被舍弃。",
      };
      $(".qtck-panel").innerHTML = `<div class="qtck-tabs">${Object.entries(titles)
        .filter(([id]) => id !== "riskReports" || risks.length)
        .map(
          ([id, title]) =>
            `<button data-check="tab" data-tab="${id}" aria-pressed="${active === id}">${title}<small>${result[id]?.length || 0}</small></button>`
        )
        .join("")}</div>
       <div class="qtck-tools"><input type="search" name="search" aria-label="搜索核对结果" value="${esc(query)}" placeholder="${active === "timeline" ? "搜索日期" : "股票、规则或原因"}">
       ${active === "rows" ? '<select name="filter" aria-label="按结果筛选"><option value="all">全部判断</option><option value="trigger">已触发</option><option value="allowed">可执行</option><option value="skipped">跳过或等待</option><option value="changed">金额有调整</option><option value="paired">换仓配对</option></select>' : ""}
       <div class="qtck-pager"></div></div>
       ${hints[active] ? `<p class="qtck-tip">${hints[active]}</p>` : ""}
       <div class="qtck-grid"></div>`;
      if (active === "rows") $("[name=filter]").value = filter;
      table();
    }
    function render() {
      d.style.width = risks.length ? "1200px" : "1120px";
      const {
        timeline = [],
        assets,
        cash,
        available,
        reserved,
        selected,
        nextDay,
        warning,
        plans = [],
      } = result;
      root.innerHTML = `<div class="qtck-result">
       <div class="between"><div class="qtck-current"><h3>${date(result.day)}</h3><span class="tag">第 ${timeline.length || input.steps.length + 1} 个交易日</span>
       <span>${esc(selector.name)}　·　${esc(tradeName(item))}　·　${risks.length ? risks.length + " 条风控" : "无风控"}</span></div>
       <div class="row">${guards.some((r) => !needsEdit(r)) ? `<button data-check="compare" class="btn sm">${icon("git-compare", 15)}对比风控</button>` : ""}
       <button data-check="setup" class="btn sm">${icon("sliders-horizontal", 15)}调整设置</button></div></div>
       <div class="qtck-metrics">${metric("总资产（元）", number(assets)) + metric("持仓市值（元）", number(assets - cash)) + metric("可用金额（元）", number(available)) + metric("待买预留（元）", number(reserved)) + metric("当日入选", selected == null ? "无法确认" : number(selected, 0) + " 只")}</div>
       ${flow()}
       ${warning ? `<p class="qtck-alert">${esc(warning)}</p>` : ""}
       <section class="qtck-panel"></section>
       ${status()}
       <div class="qtck-next">
         <div>${
           !nextDay
             ? "已到本地行情最后一个交易日。无法核对后续成交。"
             : plans.length
               ? `<label>统一模拟成交比例 <input type="number" min="0" max="100" name="pct" value="100"> %</label>
          <label><input type="checkbox" name="cancel"> 撤销全部余单</label>`
               : "暂无余单，可推进到下一个交易日。"
         }</div>
         <div class="row"><button class="btn" data-check="prev" ${input.steps.length ? "" : "disabled"}>${icon("chevron-left", 16)}上一日</button>
         <button class="btn primary" data-check="next" ${nextDay ? "" : "disabled"}>下一日${icon("chevron-right", 16)}</button></div>
       </div><small class="qtck-help">${nextDay && plans.length ? "推进至 " + date(nextDay) + "。填 0 表示暂不成交，余单按规则保留或取消。" : ""}${input.lotSize === 100 ? "买入按 100 股整数倍计算。" : "按金额估算，允许小数股。"}${note}</small>
       </div>`;
      panel();
      d.scrollTop = 0;
    }
    function advance() {
      if (!result.nextDay) return;
      const pct = step.cancel ? 0 : step.pct;
      const choices = step.cancel ? {} : step.overrides;
      const overrides = Object.create(null);
      for (const [id, v] of Object.entries(choices))
        overrides[id] = { cancel: !!v.cancel, pct: v.cancel ? 0 : (v.pct ?? pct) };
      if (
        [pct, ...Object.values(overrides).map((v) => v.pct)].some(
          (n) => !Number.isFinite(n) || n < 0 || n > 100
        )
      )
        throw Error("成交比例请填写 0 至 100 之间的数字");
      run({ ...input, steps: input.steps.concat({ pct, cancel: !!step.cancel, overrides }) });
    }
    root.addEventListener("click", (e) => {
      const button = e.target.closest("[data-check]");
      if (!button || controller) return;
      const cmd = button.dataset.check;
      try {
        if (cmd === "selector") picker();
        if (cmd === "trade") tradePicker();
        if (cmd === "compare") compare();
        if (cmd === "clear-risks") {
          for (const box of root.querySelectorAll("[name=risk]")) box.checked = false;
          updateGuards();
        }
        if (cmd === "add") {
          if (
            !$(".qtck-position") &&
            !$("[name=cash]").dataset.edited &&
            $("[name=initial]").value === $("[name=cash]").value
          )
            $("[name=cash]").value = "";
          amountHints();
          $(".qtck-holdings").insertAdjacentHTML("beforeend", positionCard());
          $(".qtck-holdings").lastElementChild.querySelector("[name=symbol]").focus();
        }
        if (cmd === "remove") {
          button.closest(".qtck-position").remove();
          if (!$(".qtck-position") && !$("[name=cash]").value)
            $("[name=cash]").value = $("[name=initial]").value;
          amountHints();
        }
        if (cmd === "start") run(begin());
        if (cmd === "forget") {
          Q.write(checkpoint, null);
          $(".qtck-restore").remove();
        }
        if (cmd === "restore") {
          const saved = resumable();
          if (!saved) throw Error("上次核对的策略或行情已经改变，请重新开始");
          const { item, selector, day, initial, cash, positions, steps, risks, lotSize } = saved;
          run({ item, selector, day, initial, cash, positions, steps, risks, lotSize });
        }
        if (cmd === "setup") setup();
        if (cmd === "back") {
          selector = input.selector;
          day = input.day;
          item = input.item;
          risks = input.risks;
          step = defaults();
          render();
        }
        if (cmd === "tab") {
          active = button.dataset.tab;
          query = "";
          filter = "all";
          page = 0;
          panel();
        }
        if (cmd === "prev-page" || cmd === "next-page") {
          page += cmd === "next-page" ? 1 : -1;
          table();
        }
        if (cmd === "prev" && input.steps.length) run({ ...input, steps: input.steps.slice(0, -1) });
        if (cmd === "rewind") {
          const n = result.timeline.findIndex((t) => t.day === button.dataset.day);
          if (n >= 0) run({ ...input, steps: input.steps.slice(0, n) });
        }
        if (cmd === "next") advance();
      } catch (error) {
        notify(error.message);
      }
    });
    root.addEventListener(
      "toggle",
      (e) => {
        const el = e.target;
        if (!el.matches("details.qtck-basis") || !el.open || el.childElementCount > 1) return;
        // These figures apply to the full combination. A stock's individual
        // decision and the limits that actually changed it are shown above.
        el.insertAdjacentHTML(
          "beforeend",
          `<div><small>以下为当日组合检查结果，个股受限原因见上方。</small>${(result.riskReports || []).map((r) => `<p><b>${esc(r.name)}</b>　${r.active == null ? "无法判断" : r.active ? "已生效" : "未触发"}<br>${esc(r.detail)}</p>`).join("")}</div>`
        );
      },
      true
    );
    root.addEventListener("input", (e) => {
      const field = e.target;
      if (field.name === "symbol") {
        const v = field.value.trim().toUpperCase();
        $("datalist").innerHTML = Q.stocks
          .filter((s) => (s.market + s.code + s.name).toUpperCase().includes(v))
          .slice(0, 20)
          .map((s) => `<option value="${esc(s.market + s.code)}">${esc(s.name)}</option>`)
          .join("");
      }
      if (field.name === "initial" && !$(".qtck-position") && !$("[name=cash]").dataset.edited)
        $("[name=cash]").value = field.value;
      if (field.name === "cash") field.dataset.edited = "1";
      if (field.name === "initial" || field.name === "cash") amountHints();
      if (field.name === "risk" || field.name === "riskQuery") updateGuards();
      if (field.name === "search") {
        query = field.value;
        page = 0;
        table();
      }
      if (field.name === "filter") {
        filter = field.value;
        page = 0;
        table();
      }
      if (field.name === "pct") step.pct = field.valueAsNumber;
      if (field.name === "cancel") {
        step.cancel = field.checked;
        $("[name=pct]").disabled = field.checked;
        if (active === "plans") table();
      }
      if (field.dataset.part) {
        const id = field.dataset.part;
        const patch = (step.overrides[id] ??= {});
        if (field.value === "" && !field.validity.badInput) delete patch.pct;
        else patch.pct = field.valueAsNumber;
      }
      if (field.dataset.cancel) {
        const patch = (step.overrides[field.dataset.cancel] ??= {});
        patch.cancel = field.checked;
        field.closest(".qtck-override").querySelector("[data-part]").disabled = field.checked;
      }
    });
    d.addEventListener("close", () => controller?.abort(), { once: true });
    setup();
  };
})();
