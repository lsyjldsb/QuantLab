(() => {
  "use strict";
  const Q = window.QL,
    { esc, num, date, icon } = Q;
  const statusNames = {
    pending: "待执行",
    partial: "部分成交，待续",
    filled: "全部成交",
    partClosed: "部分成交，已结束",
    cancelled: "已撤销",
    expired: "已到期",
  };
  const stepNames = {
    signal: "生成委托",
    equity: "送转调整",
    fill: "成交",
    reduced: "缩减余单",
    defer: "顺延",
    cancelled: "撤销",
    expired: "到期",
  };
  function status(r) {
    return `<span class="bto-status bto-${esc(r.status)}">${esc(statusNames[r.status])}</span>`;
  }
  function pager(
    host,
    result,
    {
      actionCol,
      byAction,
      stockCol,
      unit,
      table,
      dayLink,
      orderLink,
      select,
      columns: customColumns,
      filters,
    }
  ) {
    if (result.orderCount === 0) {
      host.innerHTML = '<p class="btr-message">区间内未生成委托，可在逐日复盘查看当日判断。</p>';
      return;
    }
    const options = [...Object.entries(statusNames), ["pair", "配对换股"]];
    host.innerHTML = `<div class="btr-filters bto-filters">
      <input type="search" aria-label="搜索委托" placeholder="搜索股票、代码或来源规则">
      ${select("全部状态", options, 0)}${select(byAction[0], byAction[1], 1)}
      <button class="btr-link" data-clear>重置</button>
    </div><div class="bto-table"></div><div class="row btr-pages" hidden>
      <small></small><button class="btn sm" aria-label="上一页">${icon("chevron-left", 15)}</button>
      <span></span><button class="btn sm" aria-label="下一页">${icon("chevron-right", 15)}</button>
    </div>`;
    const $ = (s) => host.querySelector(s);
    const input = $("input"),
      [state, direction] = host.querySelectorAll("select");
    if (filters) {
      input.value = filters.q || "";
      state.value = filters.status || "";
      direction.value = filters.action || "";
    }
    const content = $(".bto-table"),
      footer = $(".btr-pages"),
      [prev, next] = footer.querySelectorAll("button");
    let page = 1,
      controller,
      timer;
    const columns = customColumns || [
      stockCol(),
      actionCol,
      ["委托状态", (r) => status(r) + "　" + orderLink(r.id)],
      ["信号日", (r) => dayLink(r.signalDay)],
      ["首次计划执行日", (r) => (r.plannedDay ? date(r.plannedDay) : "下一交易日")],
      ["原始委托", (r) => unit(r, r.orderSize)],
      ["累计成交", (r) => unit(r, r.orderFilled)],
      ["仍待执行", (r) => unit(r, r.orderRemaining)],
      ["释放预留", (r) => unit(r, r.released)],
      ["来源规则", (r) => esc(r.rule), "btr-rule"],
    ];
    async function draw() {
      controller?.abort();
      const { signal } = (controller = new AbortController());
      content.innerHTML = '<p class="btr-message">正在读取委托…</p>';
      footer.hidden = true;
      try {
        const list = await result.getOrders(
          result.id,
          { q: input.value.trim(), status: state.value, action: direction.value, page },
          signal
        );
        if (signal.aborted) return;
        content.innerHTML = list.rows.length
          ? table(
              columns,
              list.rows.map((r) => ({ ...r, day: r.signalDay }))
            )
          : '<p class="btr-message">没有符合条件的委托</p>';
        footer.hidden = list.total <= list.size;
        const pages = Math.ceil(list.total / list.size);
        prev.disabled = page === 1;
        next.disabled = page >= pages;
        footer.querySelector("small").textContent = "共 " + num(list.total, 0) + " 笔";
        footer.querySelector("span").textContent = page + " / " + pages;
      } catch (e) {
        if (!signal.aborted)
          content.innerHTML = `<p class="btr-message" role="alert">${esc(e.message)} <button class="btr-link">重试</button></p>`;
        if (!signal.aborted) content.querySelector("button").onclick = draw;
      }
    }
    function reset() {
      clearTimeout(timer);
      page = 1;
      draw();
    }
    input.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(reset, 180);
    };
    state.onchange = direction.onchange = reset;
    $("[data-clear]").onclick = () => {
      input.value = state.value = direction.value = "";
      reset();
    };
    prev.onclick = () => {
      page--;
      draw();
    };
    next.onclick = () => {
      page++;
      draw();
    };
    draw();
    return () => {
      clearTimeout(timer);
      if (filters) Object.assign(filters, { q: input.value, status: state.value, action: direction.value });
      controller?.abort();
    };
  }

  function detail(result, id, { action, quantity, unit, when, dayLink }, jump) {
    const dialog = Q.modal("委托跟踪", '<div class="bto-trace"></div>', { width: 690 });
    const body = dialog.querySelector(".bto-trace");
    let controller;
    function event(r, e) {
      let title = stepNames[e.kind],
        value = "",
        note = "";
      if (e.kind === "signal") {
        value = unit(r, r.orderSize);
        const time = r.plannedDay ? date(r.plannedDay) : "下一交易日";
        note = "计划于" + time + (when[e.time] || "") + "执行";
        if (e.conditional) note += "，先等原股卖完，暂不预留资金";
        if (e.requested && e.allowed != null && Math.abs(e.requested) !== Math.abs(e.allowed))
          note +=
            "。原计划 " + num(Math.abs(e.requested)) + " 元，实际获准 " + num(Math.abs(e.allowed)) + " 元";
      } else if (e.kind === "fill") {
        title = when[e.time] + "成交";
        value = (r.buy ? "支出 " : "到账 ") + num(e.amount) + " 元";
        note =
          quantity(e.shares) +
          " 股 × " +
          quantity(e.price) +
          " 元，税费 " +
          num(e.fee || 0) +
          " 元，成交后可用 " +
          num(e.available) +
          " 元";
        if (r.action === "add")
          note += e.first ? "。这笔委托首次成交，加仓计一次" : "。同一笔委托续成交，不重复计次";
        if (e.deferred) {
          const { when: due, remaining, reason } = e.deferred;
          note +=
            "。" +
            reason +
            "，剩余 " +
            unit(r, remaining) +
            " 顺延至" +
            (/^\d{4}-/.test(due) ? date(due) : "下一交易日");
        }
      } else if (e.kind === "defer") {
        value = "剩余 " + unit(r, e.remaining);
        note = "下次尝试 " + (/^\d{4}-/.test(e.when) ? date(e.when) : "下一交易日");
      } else {
        if (e.released > 0) value = "释放 " + unit(r, e.released);
        if (e.kind === "reduced") note = "保留 " + unit(r, e.remaining) + "，原有效期不变";
        if (e.kind === "cancelled" && r.orderFilled > 0)
          title = r.buy && e.reason?.includes("剩余金额") ? "成交后释放余款" : "撤销余单";
      }
      const section =
        { signal: "decisions", fill: "fills", defer: "plans", equity: "positions" }[e.kind] || "closed";
      if (e.kind === "equity" && e.remaining != null) value = "待卖调整为 " + unit(r, e.remaining);
      return `<li><div>${dayLink(e.day, section)}<strong>${esc(title)}</strong><b>${esc(value)}</b></div>
          ${note ? `<p>${esc(note)}</p>` : ""}${e.reason && e.reason !== when[e.time] ? `<p>${esc(e.reason)}</p>` : ""}</li>`;
    }
    async function show(orderId) {
      controller?.abort();
      const { signal } = (controller = new AbortController());
      body.textContent = "正在读取委托记录…";
      try {
        const r = await result.getOrder(result.id, orderId, signal);
        if (signal.aborted || !dialog.open) return;
        body.innerHTML = `<div class="bto-heading"><strong>${esc(r.name)} · ${esc(r.symbol.slice(-6))}</strong>
          ${action(r)}${status(r)}</div><p>${esc(r.rule)}
          ${r.related ? `<button class="btr-link" data-related="${esc(r.related)}">查看配对${r.buy ? "换出" : "换入"} · ${esc(r.counterpart)}</button>` : ""}</p>
          <div class="bto-counters">${[
            ["原始委托", r.orderSize],
            ["累计成交", r.orderFilled],
            ["释放预留", r.released],
            ["仍待执行", r.orderRemaining],
          ]
            .map(([label, v]) => `<div>${label}<strong>${unit(r, v)}</strong></div>`)
            .join("")}</div>
          ${r.buy && r.pairId && r.orderCommitted !== r.orderSize ? `<p>配对换入实际占用 ${unit(r, r.orderCommitted)}，未占用的部分不计入释放预留。</p>` : ""}
          <ol>${r.events.map((e) => event(r, e)).join("")}</ol>
          ${r.orderRemaining > 0 ? `<p>截至 ${date(result.config.end)}，仍有 ${unit(r, r.orderRemaining)} 待执行，未计入成交。</p>` : ""}`;
        dialog.scrollTop = 0;
        dialog.querySelector(".modal-body").scrollTop = 0;
      } catch (e) {
        if (!signal.aborted) body.textContent = e.message;
      }
    }
    body.onclick = (e) => {
      const data = e.target.closest("button")?.dataset;
      if (data?.related) show(data.related);
      if (data?.jump) {
        dialog.close();
        jump(data.jump, data.to);
      }
    };
    dialog.addEventListener("close", () => controller?.abort(), { once: true });
    show(id);
    return dialog;
  }
  Q.orderJournal = { pager, detail, status, statusNames };
})();
