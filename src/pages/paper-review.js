(() => {
  "use strict";
  const Q = window.QL;
  const { esc, date, num } = Q;
  const select = (label, options) =>
    `<select aria-label="${esc(label)}"><option value="">${esc(label)}</option>${options.map(([key, value]) => `<option value="${esc(key)}">${esc(value)}</option>`).join("")}</select>`;
  const table = (columns, rows) => `<div class="pt-grid"><table>
    <thead><tr>${columns.map(([title]) => `<th>${title}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr class="pt-line" data-pr-order="${esc(r.id)}">${columns.map(([title, cell]) => `<td data-caption="${title}">${cell(r)}</td>`).join("")}</tr>`).join("")}</tbody>
  </table></div>`;
  Q.paperReview = ({ account, detail, config, onDay, filters: saved = {} }, helpers) => {
    const {
      grid,
      action,
      actions,
      shares,
      stock,
      price,
      units,
      pair,
      times,
      fields,
      signed,
      dayLink,
      orderLink,
      info,
      empty,
    } = helpers;
    const { id } = account,
      end = detail.day;
    const days = account.dates.filter((d) => d <= end);
    const result = {
      id,
      config: { end },
      getOrders: (id, filters, signal) => Q.paper.orders(id, end, { ...filters, newest: 1 }, signal),
      getOrder: (id, orderId, signal) => Q.paper.order(id, end, orderId, signal),
    };
    const journal = Q.orderJournal;
    let dialog;
    function trace(orderId) {
      dialog?.close();
      dialog = journal.detail(
        result,
        orderId,
        { action, quantity: shares, unit: units, when: times, dayLink },
        onDay
      );
    }
    function orders(host) {
      const columns = [
        ["股票", (r) => pair(stock(r), orderLink(r.id))],
        ["动作 / 规则", (r) => pair(action(r), esc(r.rule))],
        [
          "信号日 / 首次计划",
          (r) => pair(dayLink(r.signalDay), r.plannedDay ? date(r.plannedDay) : "下一交易日"),
        ],
        ["委托 / 累计成交", (r) => pair(units(r, r.orderSize), units(r, r.orderFilled))],
        ["待执行 / 已释放", (r) => pair(units(r, r.orderRemaining), units(r, r.released))],
        ["截至查看日", (r) => pair(journal.status(r), r.counterpart ? "配对 " + esc(r.counterpart) : "")],
      ];
      return journal.pager(host, result, {
        columns,
        select,
        table,
        byAction: ["全部动作", Object.entries(actions)],
        filters: (saved.orders ??= {}),
      });
    }
    function mount(host, position, cycle) {
      const { signal, abort } = request();
      let close;
      const open = (c) => {
        if (signal.aborted || !host.isConnected) return;
        close = Q.paperPosition(host, {
          position,
          detail,
          config,
          cycle: c,
          onOrder: trace,
          onDay,
          version: account.version,
        });
      };
      if (cycle) open(cycle);
      else {
        host.textContent = "正在读取本轮持仓…";
        Q.paper
          .journal(id, end, position.symbol, signal)
          .then((data) => {
            const c = data.cycles.find((r) => !r.end);
            if (!c) throw Error("没有找到本轮持仓的成交记录");
            open(c);
          })
          .catch((e) => {
            if (!signal.aborted) host.textContent = e.message;
          });
      }
      return () => {
        abort();
        close?.();
      };
    }
    function request() {
      const controller = new AbortController();
      return { signal: controller.signal, abort: () => controller.abort() };
    }

    function trades(host, rows) {
      return grid(
        host,
        rows,
        [
          ["成交日 / 信号日", (r) => pair(dayLink(r.day, "fills"), dayLink(r.signalDay))],
          ["动作 / 时点", (r) => pair(action(r), times[r.time])],
          ["成交价 / 股数", (r) => pair(price(r.price), shares(r.shares) + " 股")],
          ["支出或到账 / 税费", (r) => pair((r.buy ? "−" : "+") + num(r.amount), num(r.fee || 0))],
          ["成交后市值 / 可用", (r) => pair(num(r.marketValue), num(r.available))],
          [
            "总资产 / 余股",
            (r) =>
              pair(
                `<b class="${Q.tone(r.assets - config.initial)}">${num(r.assets)}</b>`,
                shares(r.remaining) + " 股"
              ),
          ],
          ["委托状态", (r) => pair(journal.status({ status: r.asOfStatus }), orderLink(r.id))],
        ],
        (r) =>
          fields([
            ["来源规则", esc(r.rule)],
            ["成交金额", num(r.gross)],
            ["该股市值", num(r.stockValue)],
            r.triggerPrice != null && ["触发价", price(r.triggerPrice)],
            ["信号日", dayLink(r.signalDay)],
          ]) + `<p>${info([r.planReason, r.reason].filter(Boolean).join(" · "))}</p>`,
        { search: false }
      );
    }
    function cycles(host, rows) {
      return grid(
        host,
        rows,
        [
          ["建仓 / 清仓", (r) => pair(dayLink(r.first, "fills"), r.end ? dayLink(r.end, "fills") : "持仓中")],
          ["持有天数 / 轮次", (r) => pair(r.days + " 天", "第 " + r.cycle + " 轮"), "days"],
          ["买入支出 / 净回款", (r) => pair(num(r.bought), num(r.sold))],
          ["分红 / 手续费", (r) => pair(num(r.dividends), num(r.fees))],
          ["已实现 / 浮动", (r) => pair(signed(r.realized), signed(r.floating))],
          ["本轮净盈亏", (r) => signed(r.pnl), "pnl"],
        ],
        null,
        {
          search: false,
          mount: (node, c) =>
            mount(node, c.end ? null : detail.positions.find((p) => p.symbol === c.symbol), c),
        }
      );
    }
    function equity(host, rows) {
      return grid(
        host,
        rows,
        [
          ["权益日", (r) => dayLink(r.day, "positions")],
          ["原持股数", (r) => shares(r.beforeShares)],
          ["新增股数", (r) => shares(r.added)],
          ["调整后股数", (r) => shares(r.shares)],
          ["现金分红", (r) => num(r.cash)],
          ["待卖调整", (r) => (r.orders?.length ? r.orders.length + " 笔" : "—")],
        ],
        (r) =>
          `<p>${info(r.reason)}</p>${(r.orders || []).map((o) => `<p>待卖 ${shares(o.before)} 股 → ${shares(o.after)} 股　${orderLink(o.id)}</p>`).join("")}`,
        { search: false }
      );
    }
    function history(host) {
      const { signal, abort } = request();
      let dispose;
      host.innerHTML = empty("正在读取历史流水…");
      Q.paper
        .journal(id, end, null, signal)
        .then((data) => {
          if (signal.aborted) return;
          const byDay = (a, b) => b.day.localeCompare(a.day);
          const records = {
            fills: ["成交流水", data.fills.sort(byDay), trades],
            cycles: ["持仓周期", data.cycles.sort((a, b) => b.first.localeCompare(a.first)), cycles],
            equity: ["分红送转", data.equity.sort(byDay), equity],
          };
          host.innerHTML = `<div class="pr-header">
          <div class="pr-switch" role="group" aria-label="历史记录类型">${Object.entries(records)
            .map(([key, [label]]) => `<button type="button" data-kind="${key}">${label}</button>`)
            .join("")}</div>
          <div class="pr-period"><div class="paper-day row"></div>至<div class="paper-day row"></div></div>
        </div><div class="pr-filters">
        <input type="search" aria-label="搜索历史股票" placeholder="股票名称或代码">
        ${select("全部动作", Object.entries(actions))}${select(
          "全部规则",
          [...new Set(data.fills.map((f) => f.rule).filter(Boolean))].map((r) => [r, r])
        )}
        ${select(
          "全部委托状态",
          Object.entries(journal.statusNames).filter(([k]) => ["filled", "partial", "partClosed"].includes(k))
        )}
        ${select("全部持仓状态", [
          ["open", "持仓中"],
          ["closed", "已清仓"],
        ])}
        <button class="btr-link" data-clear>重置</button><span></span></div><div class="pr-data"></div>`;
          const filters = host.querySelector(".pr-filters"),
            target = host.querySelector(".pr-data");
          const [act, rule, status, holding] = filters.querySelectorAll("select"),
            search = filters.querySelector("input");
          const buttons = host.querySelectorAll("[data-kind]");
          // Preserve the chosen tab and filters as the review day moves.
          // Never extend the visible query beyond the selected statement.
          const state = (saved.history ??= {});
          let kind = state.kind || "fills",
            from = state.from > end ? end : state.from || days[0],
            to = state.to && state.to <= end ? state.to : end;
          search.value = state.search || "";
          for (const [i, el] of [act, rule, status, holding].entries()) {
            const v = state.values?.[i];
            if (v && [...el.options].some((o) => o.value === v)) el.value = v;
          }
          const [start, finish] = Array.from(host.querySelectorAll(".paper-day"), (el, i) =>
            Q.tradingDay(
              el,
              days,
              i ? to : from,
              (d) => {
                if (i) {
                  to = d;
                  if (from > to) from = d;
                } else {
                  from = d;
                  if (to < from) to = d;
                }
                state.from = from;
                state.to = to === end ? null : to;
                render();
              },
              i ? "截至" : "起始",
              { showLatest: false }
            )
          );
          function render() {
            dispose?.();
            start(from);
            finish(to);
            for (const b of buttons) b.setAttribute("aria-pressed", b.dataset.kind === kind);
            for (const el of [act, rule, status]) el.hidden = kind !== "fills";
            holding.hidden = kind !== "cycles";
            const [label, all, show] = records[kind];
            const term = search.value.trim().toLowerCase();
            const list = all.filter((r) => {
              if (term && ![r.symbol, r.name].join(" ").toLowerCase().includes(term)) return false;
              if (kind === "cycles")
                return (
                  r.first <= to &&
                  (r.end || end) >= from &&
                  (!holding.value || holding.value === (r.end ? "closed" : "open"))
                );
              if (r.day < from || r.day > to) return false;
              return (
                kind !== "fills" ||
                ((!act.value || act.value === r.action) &&
                  (!rule.value || rule.value === r.rule) &&
                  (!status.value || status.value === r.asOfStatus))
              );
            });
            filters.querySelector("span").textContent =
              `${kind === "cycles" ? "区间内持有过 · " : ""}共 ${list.length} 条 · 截至 ${date(end)}`;
            if (list.length) dispose = show(target, list);
            else {
              dispose = null;
              target.innerHTML = empty(all.length ? "没有符合筛选条件的记录" : "截至查看日暂无" + label);
            }
          }
          for (const b of buttons)
            b.onclick = () => {
              kind = b.dataset.kind;
              state.kind = kind;
              render();
            };
          filters.oninput = () => {
            state.search = search.value;
            state.values = [act, rule, status, holding].map((el) => el.value);
            render();
          };
          filters.querySelector("[data-clear]").onclick = () => {
            search.value = act.value = rule.value = status.value = holding.value = "";
            from = days[0];
            to = end;
            Object.assign(state, { from: null, to: null, search: "", values: [] });
            render();
          };
          render();
        })
        .catch((e) => {
          if (!signal.aborted) host.innerHTML = empty(esc(e.message));
        });
      return () => {
        abort();
        dispose?.();
      };
    }
    return { orders, history, trace, mount, close: () => dialog?.close() };
  };
})();
