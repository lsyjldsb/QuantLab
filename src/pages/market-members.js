(() => {
  "use strict";
  const Q = window.QL;
  const pageSize = 50;
  const amount = (n) => {
    if (n == null) return "—";
    if (n >= 1e8) return Q.num(n / 1e8) + " 亿";
    return n >= 1e4 ? Q.num(n / 1e4) + " 万" : Q.num(n) + " 元";
  };

  function loadPanel(dialog, host, request, show, refresh) {
    const controller = new AbortController();
    dialog.addEventListener("close", () => controller.abort(), { once: true });
    async function load() {
      host.innerHTML = '<div class="empty-block" role="status">正在加载行情…</div>';
      try {
        const data = await request(controller.signal);
        if (dialog.open) show(data);
      } catch (error) {
        if (!dialog.open) return;
        const expired = error.status === 409;
        host.innerHTML = `<div class="empty-block" role="alert">
          ${expired ? "本地行情已更新，请刷新市场行情" : Q.esc(error.status ? error.message : "暂时无法加载行情")}
          <button class="btn sm">${expired ? "刷新行情" : "重试"}</button></div>`;
        host.querySelector("button").onclick = expired ? refresh : load;
      }
    }
    load();
  }

  function showStock(stock, snapshot, refresh) {
    const dialog = Q.modal(
      stock.name + " · " + stock.code,
      `<div class="qm-summary">
         <button type="button" class="btn sm">${Q.icon("arrow-left", 14)}返回列表</button>
         <span>${Q.date(snapshot.day)}</span>
         <strong class="${Q.tone(stock.change)}">${Q.num(stock.close)}　${Q.pct(stock.change)}</strong>
         <span>成交额　${amount(stock.amount)}</span>
       </div><div class="qm-history"></div>`,
      { width: 940 }
    );
    dialog.querySelector(".qm-summary button").onclick = () => dialog.close();
    const host = dialog.querySelector(".qm-history");
    const symbol = stock.market + stock.code;
    loadPanel(
      dialog,
      host,
      (signal) => Q.stockHistory(symbol, snapshot, signal),
      (history) => {
        if (history.version !== snapshot.version || history.day !== snapshot.day)
          throw Object.assign(Error(), { status: 409 });
        if (history.symbol !== symbol || history.bars?.at(-1)?.date !== snapshot.day) {
          host.innerHTML = '<div class="empty-block">缺少当日有效行情</div>';
          return;
        }
        const chart = Q.stockChart(host, { ...stock, bars: history.bars, indicator: "VOL" });
        dialog.addEventListener("close", () => chart.destroy(), { once: true });
      },
      () => {
        dialog.close();
        refresh();
      }
    );
  }

  function renderList(host, rows, openStock) {
    if (!rows.length) {
      host.innerHTML = '<div class="empty-block">当日没有可比股票</div>';
      return;
    }
    // 在全部股票中排序，仅渲染一页。个股图表单独打开，返回时保留页码和滚动位置。
    let field = "change",
      direction = -1,
      page = 0;
    const pages = Math.ceil(rows.length / pageSize);
    host.innerHTML = `
      <div class="qm-scroll">
        <table aria-label="个股明细">
          <thead><tr>
            <th scope="col">股票</th><th scope="col">收盘价</th>
            <th scope="col"><button data-sort="change">涨跌幅</button></th>
            <th scope="col"><button data-sort="amount">成交额</button></th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
      <div class="qm-pager between">
        <small role="status"></small>
        <div class="row" ${pages === 1 ? "hidden" : ""}>
          <button class="icon-btn" aria-label="上一页">${Q.icon("chevron-left")}</button>
          <select aria-label="个股列表页码">
            ${Array.from({ length: pages }, (_, i) => `<option value="${i}">${i + 1} / ${pages}</option>`).join("")}
          </select>
          <button class="icon-btn" aria-label="下一页">${Q.icon("chevron-right")}</button>
        </div>
      </div>`;
    const body = host.querySelector("tbody");
    const sorters = host.querySelectorAll("[data-sort]");
    const select = host.querySelector("select");
    const [prev, next] = host.querySelectorAll(".qm-pager button");
    function display(i) {
      page = i;
      const start = page * pageSize;
      const visible = rows.slice(start, start + pageSize);
      body.innerHTML = visible
        .map(
          (row, j) => `
        <tr data-row="${start + j}">
          <td><button type="button" aria-haspopup="dialog">${Q.esc(row.name)}<small>${Q.esc(row.code)}</small></button></td>
          <td>${Q.num(row.close)}</td>
          <td class="${Q.tone(row.change)}">${Q.pct(row.change)}</td>
          <td>${amount(row.amount)}</td>
        </tr>`
        )
        .join("");
      host.querySelector(".qm-scroll").scrollTop = 0;
      host.querySelector(".qm-pager small").textContent =
        `${start + 1}–${start + visible.length} / ${Q.num(rows.length, 0)} 只`;
      select.value = String(page);
      prev.disabled = page === 0;
      next.disabled = page === pages - 1;
    }
    function sort() {
      for (const button of sorters) {
        const active = button.dataset.sort === field;
        button.parentElement.setAttribute(
          "aria-sort",
          !active ? "none" : direction < 0 ? "descending" : "ascending"
        );
        const glyph = !active ? "arrow-down-up" : direction < 0 ? "arrow-down" : "arrow-up";
        button.querySelector("svg")?.remove();
        button.insertAdjacentHTML("beforeend", Q.icon(glyph, 13));
      }
      rows.sort((a, b) => {
        const x = a[field],
          y = b[field];
        if (x === y) return a.code.localeCompare(b.code);
        if (x == null || y == null) return x == null ? 1 : -1;
        return direction * (x - y);
      });
      display(0);
    }
    for (const button of sorters) {
      button.onclick = () => {
        direction = field === button.dataset.sort ? -direction : -1;
        field = button.dataset.sort;
        sort();
      };
    }
    select.onchange = () => display(Number(select.value));
    prev.onclick = () => display(page - 1);
    next.onclick = () => display(page + 1);
    body.onclick = (event) => {
      const tr = event.target.closest("[data-row]");
      if (tr) openStock(rows[Number(tr.dataset.row)]);
    };
    sort();
  }

  Q.marketMembers = ({ day, version, scope, kind, group, onRefresh }) => {
    const dialog = Q.modal(
      group.name + " · 个股明细",
      `<div class="qm-summary">
         <span>${Q.date(day)}</span>
         <span>平均涨跌幅 <b class="${Q.tone(group.mean)}">${Q.pct(group.mean)}</b></span>
         <span>上涨 <b class="up">${Q.num(group.up, 0)}</b> / ${Q.num(group.total, 0)} 只</span>
       </div><div class="qm-list"></div>`,
      { width: 720 }
    );
    dialog.classList.add("qm-members");
    const host = dialog.querySelector(".qm-list");
    const refresh = () => {
      dialog.close();
      onRefresh();
    };
    loadPanel(
      dialog,
      host,
      (signal) => Q.marketStocks({ date: day, version, scope, kind, name: group.name }, signal),
      ({ rows }) => renderList(host, rows, (row) => showStock(row, { day, version }, refresh)),
      refresh
    );
    return dialog;
  };
})();
