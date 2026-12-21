(() => {
  "use strict";
  const Q = window.QL,
    { esc, date, num, icon, tone } = Q;
  const actions = { buy: "建仓", add: "加仓", reduce: "减仓", sell: "清仓", adjust: "调仓" };
  const times = { next: "开盘", close: "收盘估算", intraday: "盘中估算" };
  const buy = (r) => r.action === "buy" || r.action === "add";
  const action = (r) => `<span class="tag btr-${esc(r.action)}">${esc(actions[r.action] || r.action)}</span>`;
  const info = (s) => esc(s).replace(/\d{4}-\d{2}-\d{2}/g, date);
  const price = (n) => num(n, Math.round(n * 100) / 100 === n ? 2 : 4);
  const shares = (n) => (n == null ? "—" : n.toLocaleString("zh-CN", { maximumFractionDigits: 4 }));
  const units = (r, n) => (buy(r) ? num(n) + " 元" : shares(n) + " 股");
  const pair = (a, b) => `<span class="pt-top">${a}</span><small>${b}</small>`;
  const signed = (n, pct = false) =>
    n == null
      ? "—"
      : `<span class="${tone(n)}">${n > 0 ? "+" : ""}${num(n, pct && n && Math.abs(n) < 0.01 ? 4 : 2)}${pct ? "%" : ""}</span>`;
  const fields = (values) =>
    `<dl>${values
      .filter(Boolean)
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("")}</dl>`;
  const empty = (message, link = "") => `<div class="pt-empty">${message}${link}</div>`;
  const jump = (id, label) =>
    `<button type="button" class="btr-link" data-pt-jump="${id}">${label} ${icon("arrow-right", 14)}</button>`;
  const stock = (r) => {
    if (!r.symbol) return esc(r.name || "账户");
    const code = r.symbol.slice(-6);
    const color = [...code].reduce((n, s) => (n * 31 + s.charCodeAt(0)) % 7, 0);
    return `<span class="btr-stock btr-color-${color}">${esc(r.name)} <small>${esc(code)}</small></span>`;
  };
  const scheduled = (r) => (/^\d{4}-/.test(r.when) ? date(r.when) : "下一交易日");
  const dayLink = (d, tab = "rules") =>
    d
      ? `<button type="button" class="btr-link" data-jump="${esc(d)}" data-to="${esc(tab)}">${date(d)}</button>`
      : "—";
  const orderLink = (id) =>
    id ? `<button type="button" class="btr-link" data-order="${esc(id)}">委托跟踪</button>` : "";

  // 只呈现当前页。排序、搜索和展开详情都不改动账户日结或原始交易顺序。
  function grid(
    host,
    rows,
    columns,
    details,
    { filters = [], caption = "", filter, mount, search = true } = {}
  ) {
    const size = 30;
    let offset = 0,
      sort,
      direction,
      current,
      dispose,
      visible = [];
    host.innerHTML = `<div class="pt-tools">
      <strong>${caption}</strong>
      ${filters.length ? `<select aria-label="筛选判断"><option value="">全部判断</option>${filters.map(([label], i) => `<option value="${i}">${label}</option>`).join("")}</select>` : ""}
      ${search && (filters.length || rows.length > 10) ? '<input type="search" aria-label="搜索明细" placeholder="股票、代码或原因">' : ""}
    </div><div class="pt-grid"></div><div class="pt-pager" hidden>
      <span></span><button type="button" class="btn sm" aria-label="上一页">${icon("chevron-left", 14)}</button>
      <span></span><button type="button" class="btn sm" aria-label="下一页">${icon("chevron-right", 14)}</button></div>`;
    const area = host.querySelector(".pt-grid"),
      footer = host.querySelector(".pt-pager"),
      query = host.querySelector("input"),
      select = host.querySelector("select");
    const [prev, next] = footer.querySelectorAll("button"),
      [count, page] = footer.querySelectorAll("span");
    if (select && filter) select.value = String(filters.findIndex(([label]) => label === filter));
    function draw(focus) {
      dispose?.();
      dispose = null;
      current = null;
      const term = query?.value.trim().toLowerCase();
      const matches = select?.value && filters[+select.value][1];
      const list = rows.filter(
        (r) =>
          (!matches || matches(r)) &&
          (!term || [r.name, r.symbol, r.rule, r.reason, r.planReason].join(" ").toLowerCase().includes(term))
      );
      if (sort) list.sort((a, b) => direction * (a[sort] - b[sort]));
      visible = list.slice(offset, offset + size);
      footer.hidden = list.length <= size;
      count.textContent = `共 ${num(list.length, 0)} 条`;
      page.textContent = `${1 + offset / size} / ${Math.ceil(list.length / size)}`;
      prev.disabled = !offset;
      next.disabled = offset + size >= list.length;
      if (!list.length) {
        area.innerHTML = empty("没有符合筛选条件的记录");
        return;
      }
      area.innerHTML = `<table><thead><tr><th scope="col">股票</th>
        ${columns
          .map(([label, , key]) => {
            if (!key) return `<th scope="col">${label}</th>`;
            const active = sort === key;
            return `<th scope="col" aria-sort="${active ? (direction > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-pt-sort="${key}">${label} ${icon(active ? (direction > 0 ? "arrow-up" : "arrow-down") : "chevrons-up-down", 13)}</button></th>`;
          })
          .join("")}</tr></thead>
        <tbody>${visible
          .map(
            (r, i) => `<tr class="pt-line" data-pt-row="${i}">
          <td><button type="button" aria-expanded="false">${icon("chevron-right", 14)}${stock(r)}</button></td>
          ${columns.map(([label, content]) => `<td data-caption="${label}">${content(r)}</td>`).join("")}
        </tr>`
          )
          .join("")}</tbody></table>`;
      area.scrollTop = 0;
      if (focus) area.querySelector(focus)?.focus({ preventScroll: true });
    }
    function expand(row) {
      if (current) {
        dispose?.();
        dispose = null;
        current.nextElementSibling.remove();
        current.querySelector("button").setAttribute("aria-expanded", "false");
        const close = current === row;
        current = null;
        if (close) return;
      }
      current = row;
      row.querySelector("button").setAttribute("aria-expanded", "true");
      const item = visible[+row.dataset.ptRow];
      row.insertAdjacentHTML(
        "afterend",
        `<tr class="pt-detail${mount ? " pt-rich" : ""}"><td colspan="${columns.length + 1}">${mount ? '<div class="pr-position"></div>' : details(item)}</td></tr>`
      );
      if (mount) dispose = mount(row.nextElementSibling.querySelector(".pr-position"), item);
    }
    area.onclick = (e) => {
      if (e.target.closest("[data-jump],[data-order],[data-pt-jump]")) return;
      const key = e.target.closest("[data-pt-sort]")?.dataset.ptSort;
      if (key) {
        direction = sort === key ? -direction : -1;
        sort = key;
        offset = 0;
        draw(`[data-pt-sort="${key}"]`);
        return;
      }
      const line = e.target.closest(".pt-line");
      if (line) {
        line.querySelector("button").focus({ preventScroll: true });
        expand(line);
      }
    };
    area.onkeydown = (e) => {
      const line = e.target.closest(".pt-line");
      if (!line || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      const index = +line.dataset.ptRow + (e.key === "ArrowUp" ? -1 : 1);
      if ((index < 0 && !prev.disabled) || (index === size && !next.disabled)) {
        offset += index < 0 ? -size : size;
        draw();
      } else if (index < 0 || index >= visible.length) return;
      const row = area.querySelector(`[data-pt-row="${(index + size) % size}"]`);
      expand(row);
      row.querySelector("button").focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    };
    if (query)
      query.oninput = () => {
        offset = 0;
        draw();
      };
    if (select)
      select.onchange = () => {
        offset = 0;
        draw();
      };
    prev.onclick = () => {
      offset -= size;
      draw();
    };
    next.onclick = () => {
      offset += size;
      draw();
    };
    draw();
    return () => dispose?.();
  }

  function positions(host, d, review, config) {
    if (!d.positions.length) {
      if (d.fills.length) {
        host.classList.remove("pt-positions");
        host.innerHTML = `<div class="pt-summary">当日收盘未持有股票 · 当日成交 ${num(d.fills.length, 0)} 笔</div><div class="pt-fills"></div>`;
        return fills(host.querySelector(".pt-fills"), d, config);
      }
      host.innerHTML = empty(
        "当日收盘未持有股票",
        d.plans.length ? jump("plans", `查看 ${d.plans.length} 笔待执行计划`) : jump("rules", "查看当日判断")
      );
      return;
    }
    const next = (r) => {
      const plans = d.plans.filter((o) => o.symbol === r.symbol);
      if (!plans.length) return r.missing ? "缺少行情" : "继续持有";
      return plans
        .map((o) =>
          pair(
            action(o),
            o.lastAttemptReason
              ? buy(o)
                ? "补仓顺延"
                : "卖出受限"
              : buy(o)
                ? "等待补仓"
                : "等待" + times[o.time] + "卖出"
          )
        )
        .join("");
    };
    return grid(
      host,
      d.positions,
      [
        ["持股 / 当日可卖", (r) => pair(shares(r.shares), shares(r.sellable))],
        [
          "成本 / 收盘价",
          (r) =>
            pair(
              price(r.cost != null ? r.cost / r.shares : r.averagePrice),
              price(r.price) + (r.missing ? " · 沿用" : "")
            ),
        ],
        [
          "市值 / 仓位",
          (r) => pair(num(r.marketValue), d.assets > 0 ? num((100 * r.marketValue) / d.assets) + "%" : "—"),
          "marketValue",
        ],
        ["浮动盈亏 / 比例", (r) => pair(signed(r.floating), signed(r.profitPct, true)), "floating"],
        ["持有天数", (r) => num(r.days, 0) + " 天", "days"],
        ["下一步", next],
      ],
      null,
      { mount: review.mount }
    );
  }

  function fills(host, d, config) {
    if (!d.fills.length) {
      host.innerHTML = empty(
        "当日没有成交",
        d.closed.length || d.plans.length ? jump("plans", "查看交易计划") : jump("rules", "查看当日判断")
      );
      return;
    }
    grid(
      host,
      d.fills,
      [
        ["动作 / 时点", (r) => pair(action(r), times[r.time])],
        ["成交价 / 股数", (r) => pair(price(r.price), shares(r.shares) + " 股")],
        ["实际支出 / 到账", (r) => pair(num(r.amount), buy(r) ? "支出" : "净到账")],
        ["成交后持仓市值", (r) => num(r.marketValue)],
        ["可用金额", (r) => num(r.available)],
        ["总资产", (r) => `<b class="${tone(r.assets - config.initial)}">${num(r.assets)}</b>`],
      ],
      (r) =>
        fields([
          ["信号日", dayLink(r.signalDay)],
          ["委托", orderLink(r.id)],
          ["来源", esc(r.rule)],
          ["成交金额", num(r.gross)],
          ["税费", num(r.fee || 0)],
          ["余股", shares(r.remaining)],
          ["该股市值", num(r.stockValue)],
          r.triggerPrice != null && ["触发价", price(r.triggerPrice)],
          r.released > 0 && ["释放预留", units(r, r.released)],
        ]) + `<p>${info([r.planReason, r.reason].filter(Boolean).join(" · "))}</p>`
    );
  }
  function plans(host, d) {
    const blocked = d.rows.filter((r) => decision(r) === "未获准");
    const waiting = d.rows.filter((r) => decision(r) === "等待条件");
    const requests = new Map(d.rows.filter((r) => r.orderId).map((r) => [r.orderId, r]));
    const held = new Map(d.positions.map((r) => [r.symbol, r]));
    host.innerHTML = `<div class="pt-summary"><b>待执行 ${d.plans.length} 笔</b>
      <span>待买预留 ${num(d.reserved)} 元</span>
      ${waiting.length ? jump("watching", "观察中 " + waiting.length + " 条") : ""}
      ${blocked.length ? jump("blocked", "未获准 " + blocked.length + " 条") : ""}
      ${jump("orders", "全部委托")}</div>
      <div class="pt-orders"></div><div class="pt-closed"></div>`;
    const pending = host.querySelector(".pt-orders");
    if (d.plans.length)
      grid(
        pending,
        d.plans,
        [
          ["动作", action],
          ["信号日", (r) => dayLink(r.day)],
          [
            "下次执行",
            (r) => pair(scheduled(r), times[r.time] + (r.when === "下一交易日" ? " · 等待行情" : "")),
          ],
          [
            "待执行 / 预留",
            (r) =>
              pair(
                units(r, r.remaining),
                r.conditional ? "等待换出，未预留" : buy(r) ? "已预留" : "待卖占用"
              ),
          ],
          [
            "状态",
            (r) =>
              pair(r.conditional ? "等待换出" : r.lastAttemptReason ? "余单顺延" : "待执行", orderLink(r.id)),
          ],
          ["来源与原因", (r) => pair(esc(r.rule), info(r.reason))],
        ],
        (r) =>
          fields([
            buy(r) && requests.has(r.id) && ["原计划", units(r, Math.abs(requests.get(r.id).requested))],
            [buy(r) ? "获准预算" : "目标股数", units(r, r.orderSize)],
            ["累计成交", units(r, r.orderFilled)],
            !buy(r) && held.has(r.symbol) && ["当日可卖", units(r, held.get(r.symbol).sellable)],
            r.lastAttemptDay && ["上次尝试", dayLink(r.lastAttemptDay, "plans")],
            ["剩余有效期", r.expires == null ? "—" : r.expires - r.due + 1 + " 个交易日"],
            r.counterpart && ["配对股票", esc(r.counterpart)],
            ["未成交处理", r.keep ? (r.recheck ? "保留并复核" : "保留至到期") : "放弃余单"],
          ]) +
          (r.sourceReason ? `<p>${info(r.sourceReason)}</p>` : "") +
          `<p>${orderLink(r.id)}</p>`
      );
    else pending.innerHTML = empty("收盘后没有待执行计划", jump("rules", "查看当日判断"));
    if (d.closed.length)
      grid(
        host.querySelector(".pt-closed"),
        d.closed,
        [
          ["动作", action],
          ["信号日", (r) => dayLink(r.day)],
          [
            "处理结果",
            (r) =>
              r.status === "reduced"
                ? "缩减余单"
                : r.status === "expired"
                  ? "到期"
                  : r.orderFilled > 0
                    ? buy(r) && r.reason?.includes("剩余金额")
                      ? "成交后释放余款"
                      : "撤销余单"
                    : "未成交",
          ],
          ["释放预留", (r) => pair(units(r, r.released), orderLink(r.id))],
          ["原因", (r) => info(r.reason)],
        ],
        (r) =>
          fields([
            ["来源", esc(r.rule)],
            ["最初委托", units(r, r.orderSize)],
            ["累计成交", units(r, r.orderFilled)],
            ["尚待执行", units(r, r.orderRemaining)],
          ]),
        { caption: `当日释放、撤销与到期 · ${d.closed.length} 笔` }
      );
  }

  function decision(r) {
    if (r.allowed) return Math.abs(r.allowed) < Math.abs(r.requested) ? "部分获准" : "已获准";
    if (r.requested || r.blocked) return "未获准";
    const p = r.progress;
    if (p?.reset) return "进度重置";
    if (r.met === null || (p?.unknown > 0 && p.stepMet === null)) return "数据未知";
    if (r.trigger || r.met) return "已满足，未下单";
    if (p?.scheduled === false || p?.nextStep > 1 || p?.count > 0) return "等待条件";
    return r.symbol ? "未满足" : "无目标";
  }
  function rules(host, d, config, filter) {
    const s = d.summary;
    const targets = new Set(d.rows.filter((r) => buy(r) && r.requested > 0).map((r) => r.symbol));
    host.innerHTML = `<div class="pt-summary">
      <span>原始入选 <b>${d.selected == null ? "数据不足" : num(d.selected, 0) + " 只"}</b></span>
      <span>买入目标 <b>${targets.size} 只</b></span>
      <span>原计划 <b>${num(s.requested)}</b></span>
      <span>限额后 <b>${num(s.limited)}</b></span>
      <span>获准买入 <b>${num(s.allowed)}</b></span>
      <span>拟卖出 <b>${num(s.sell)}</b></span>
    </div>${
      d.riskReports
        .map(
          (r, i) => `<div class="pt-report">
      <b>${esc(r.name)}</b> <span class="tag ${r.active === false ? "" : "btr-reduce"}">${r.active == null ? "数据不足" : r.active ? "已生效" : "未触发"}</span>
      ${info(r.detail)}
      ${r.effects?.length ? `<details data-effects="${i}"><summary>影响明细（${r.effects.length}）</summary><div></div></details>` : ""}
    </div>`
        )
        .join("") || '<p class="pt-report">未启用额外风控</p>'
    }
    ${d.warning ? `<p class="pt-report">${info(d.warning)}</p>` : ""}
    ${d.candidates?.length ? `<details class="pt-report" data-candidates><summary>当日入选 ${d.candidates.length} 只</summary><div></div></details>` : d.selected === 0 ? '<p class="pt-report">当日没有股票入选，持仓仍按规则检查。</p>' : ""}
    <div class="pt-choices"></div>`;
    const candidates = host.querySelector("[data-candidates]");
    if (candidates)
      candidates.ontoggle = () => {
        if (!candidates.open) return;
        candidates.ontoggle = null;
        const cols = [
          ["收盘价", (r) => price(r.price), "price"],
          ["成交额", (r) => num(r.amount), "amount"],
        ];
        if (d.candidates.some((r) => r.rank != null)) cols.unshift(["排名", (r) => r.rank ?? "—"]);
        if (d.candidates.some((r) => r.score != null)) cols.push(["评分", (r) => num(r.score, 4), "score"]);
        cols.push(["入选依据", (r) => info(r.summary || "符合选股条件")]);
        grid(candidates.querySelector("div"), d.candidates, cols, (r) => {
          const decisions = d.rows.filter((o) => o.symbol === r.symbol);
          return decisions.length
            ? decisions
                .map(
                  (o) => `<p>${esc(o.rule)} · ${decision(o)}　${info(o.reason)} ${orderLink(o.orderId)}</p>`
                )
                .join("")
            : "未进入当日交易目标";
        });
      };
    for (const item of host.querySelectorAll("[data-effects]")) {
      item.ontoggle = () => {
        if (!item.open) return;
        item.ontoggle = null;
        const effects = d.riskReports[+item.dataset.effects].effects;
        grid(
          item.querySelector("div"),
          effects,
          [
            ["动作", action],
            ["限制项目", (r) => (buy(r) ? "买入金额" : "剩余持仓市值")],
            ["处理前 / 后", (r) => pair(num(r.before), num(r.after))],
            ["说明", (r) => info(r.reason)],
          ],
          (r) => `<p>${info(d.riskReports[+item.dataset.effects].detail)}</p>`
        );
      };
    }
    const priority = (r) =>
      r.requested || r.riskSource ? 2 : r.marketValue || r.progress?.nextStep > 1 ? 1 : 0;
    const rows = [...d.rows].sort((a, b) => priority(b) - priority(a));
    if (!rows.length) return;
    const filters = [
      ["仅持仓卖出", (r) => r.action === "reduce" || r.action === "sell"],
      ["仅建仓与加仓", buy],
      ["仅风控补卖", (r) => r.riskExtra > 0],
      ...[...new Set(rows.map(decision))].map((s) => [s, (r) => decision(r) === s]),
    ];
    grid(
      host.querySelector(".pt-choices"),
      rows,
      [
        ["动作 / 规则", (r) => pair(action(r), (r.riskExtra > 0 ? "风控补卖 · " : "") + esc(r.rule))],
        ["判断结果", (r) => pair(decision(r), orderLink(r.orderId))],
        ["原计划 / 获准", (r) => pair(num(Math.abs(r.requested)), num(Math.abs(r.allowed)))],
        ["判断依据", (r) => info(r.reason)],
      ],
      (r) => {
        const p = r.progress;
        return fields([
          ["执行时点", r.time === "next" ? "下一交易日开盘" : times[r.time] || "—"],
          r.limited != null && ["限额后", num(Math.abs(r.limited))],
          r.riskExtra > 0 && ["其中风控要求补卖", num(r.riskExtra) + " 元"],
          r.rank != null && ["原排名", num(r.rank, 0)],
          r.score != null && ["评分", num(r.score, 4)],
          p && ["条件进度", `第 ${p.step} / ${p.total} 步`],
          p?.nextLabel && !r.met && ["等待", esc(p.nextLabel)],
          p?.required != null && [
            p.mode === "streak" ? "连续天数" : "满足次数",
            `${p.count} / ${p.required}`,
          ],
        ]);
      },
      { filters, filter, caption: "交易规则判断" }
    );
  }

  Q.paperTables = (host, { detail, config, account, onDay, tab = "positions", onTab, filters }) => {
    const review = Q.paperReview(
      { account, detail, config, onDay, filters },
      {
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
      }
    );
    let dispose;
    const titles = [
      ["positions", "当日持仓", detail.positions.length],
      ["fills", "当日成交", detail.fills.length],
      ["plans", "交易计划", detail.plans.length],
      ["rules", "当日判断与风控"],
      ["orders", "委托跟踪"],
      ["history", "历史流水"],
    ];
    host.innerHTML = `<section class="pt-card card"><div class="pt-tabs" role="group" aria-label="复盘明细">
      ${titles.map(([key, label, count]) => `<button type="button" data-paper-tab="${key}">${label}${count == null ? "" : ` <small>${num(count, 0)}</small>`}</button>`).join("")}
      <span>金额单位为元</span></div><div class="pt-content"></div></section>`;
    const card = host.firstElementChild,
      body = card.querySelector(".pt-content");
    function show(key, filter) {
      dispose?.();
      for (const b of card.querySelectorAll("[data-paper-tab]"))
        b.setAttribute("aria-pressed", b.dataset.paperTab === key);
      body.className = "pt-content pt-" + key;
      body.replaceChildren();
      dispose =
        key === "positions"
          ? positions(body, detail, review, config)
          : { fills, plans, rules, orders: review.orders, history: review.history }[key](
              body,
              detail,
              config,
              filter
            );
    }
    show(titles.some(([key]) => key === tab) ? tab : "positions");
    card.onclick = (e) => {
      const link = e.target.closest("[data-order],[data-jump],[data-pr-order]")?.dataset;
      if (link?.jump) return onDay(link.jump, link.to);
      if (link) return review.trace(link.order || link.prOrder);
      const target = e.target.closest("[data-paper-tab],[data-pt-jump]");
      if (!target) return;
      const filter = { blocked: "未获准", watching: "等待条件" }[target.dataset.ptJump];
      const key = filter ? "rules" : target.dataset.paperTab || target.dataset.ptJump;
      show(key, filter);
      onTab?.(key);
    };
    return () => {
      dispose?.();
      review.close();
      card.remove();
    };
  };
})();
