(() => {
  "use strict";
  const Q = window.QL;
  const pad = (n) => String(n).padStart(2, "0");

  // 交易日历由当前数据快照提供，周末、节假日和缺失的日期均不可选。
  function calendar(days, current, choose) {
    const available = new Set(days);
    const months = [...new Set(days.map((d) => d.slice(0, 7)))];
    const years = [...new Set(months.map((m) => m.slice(0, 4)))];
    let month = current.slice(0, 7);
    const dialog = Q.modal(
      "选择交易日",
      `<div class="trading-month">
      <button class="icon-btn" aria-label="上个月">${Q.icon("chevron-left")}</button>
      <select aria-label="年份">${years.map((y) => `<option value="${y}">${y}年</option>`).join("")}</select>
      <select aria-label="月份"></select>
      <button class="icon-btn" aria-label="下个月">${Q.icon("chevron-right")}</button>
      </div>
      <div class="trading-week">${[..."一二三四五六日"].map((d) => `<span>${d}</span>`).join("")}</div>
      <div class="trading-dates"></div>
      <div class="trading-limit">${Q.date(days[0])} 至 ${Q.date(days.at(-1))}</div>`,
      { width: 356 }
    );
    const [yearSelect, monthSelect] = dialog.querySelectorAll("select");
    const [back, forward] = dialog.querySelectorAll(".trading-month button");
    const grid = dialog.querySelector(".trading-dates");
    function show() {
      const [y, m] = month.split("-");
      yearSelect.value = y;
      monthSelect.innerHTML = months
        .filter((key) => key.startsWith(y))
        .map((key) => `<option value="${key}">${key.slice(5)}月</option>`)
        .join("");
      monthSelect.value = month;
      back.disabled = month === months[0];
      forward.disabled = month === months.at(-1);
      const offset = (new Date(Date.UTC(+y, +m - 1, 1)).getUTCDay() + 6) % 7;
      const count = new Date(Date.UTC(+y, +m, 0)).getUTCDate();
      grid.innerHTML = Array.from({ length: count }, (_, i) => {
        const day = month + "-" + pad(i + 1);
        return `<button data-date="${day}" aria-label="${Q.date(day)}" aria-pressed="${day === current}"
          ${!i ? 'style="grid-column-start:' + (offset + 1) + '"' : ""} ${available.has(day) ? "" : "disabled"}>${i + 1}</button>`;
      }).join("");
    }
    yearSelect.onchange = () => {
      const next = yearSelect.value + month.slice(4);
      const options = months.filter((key) => key.startsWith(yearSelect.value));
      month = options.find((key) => key >= next) ?? options.at(-1);
      show();
    };
    monthSelect.onchange = () => {
      month = monthSelect.value;
      show();
    };
    back.onclick = () => {
      month = months[months.indexOf(month) - 1];
      show();
    };
    forward.onclick = () => {
      month = months[months.indexOf(month) + 1];
      show();
    };
    grid.onclick = (e) => {
      const value = e.target.dataset.date;
      if (!available.has(value)) return;
      dialog.close();
      choose(value);
    };
    show();
  }

  Q.tradingDay = (host, days, current, onChange, label = "选股", { onRequest, showLatest = true } = {}) => {
    host.hidden = !days.length;
    if (!days.length) return;
    let i = days.indexOf(current);
    const latest = days.at(-1);
    host.innerHTML = `<span>${Q.esc(label)}日期</span>
      <div class="trading-control">
        <button data-step="-1" title="上一交易日" aria-label="上一交易日" ${i <= 0 ? "disabled" : ""}>${Q.icon("chevron-left", 17)}</button>
        <div class="trading-fields" role="group" aria-label="${Q.esc(label)}日期">
        ${["年", "月", "日"]
          .map(
            (unit, k) => `<input type="text" autocomplete="off" inputmode="numeric"
          aria-label="${Q.esc(label)}${unit}" maxlength="${k === 0 ? 4 : 2}"><span>${unit}</span>`
          )
          .join("")}
        </div>
        <button data-calendar aria-label="打开交易日历" title="打开交易日历" aria-haspopup="dialog">${Q.icon("calendar-days", 16)}</button>
        <button data-step="1" title="下一交易日" aria-label="下一交易日" ${current === latest ? "disabled" : ""}>${Q.icon("chevron-right", 17)}</button>
      </div>
      <button data-latest title="${Q.date(latest)}" ${showLatest ? "" : "hidden"} ${current === latest ? "disabled" : ""}>最新</button>`;
    const fields = host.querySelector(".trading-fields");
    const inputs = [...fields.querySelectorAll("input")];
    const reset = () => current.split("-").forEach((v, k) => (inputs[k].value = v));
    function choose(day, focus) {
      reset();
      if (!days.includes(day)) {
        Q.toast("该日无可用行情，请选择日历中可用的交易日");
        return;
      }
      if (day !== current || onRequest) onChange(day, focus);
    }
    // 区间输入由调用方按起点或终点判断非交易日。单日选择仍只接受已有行情。
    const request = onRequest ?? choose;
    function commit() {
      const [y, m, d] = inputs.map((input) => input.value);
      request(y + "-" + pad(m) + "-" + pad(d));
    }
    reset();
    for (const input of inputs) {
      input.onfocus = () => input.select();
      input.onmouseup = (e) => e.preventDefault();
      input.oninput = (event) => {
        if (event.isComposing) return;
        input.value = input.value.replace(/\D/g, "");
        if (input !== inputs[1] || event.inputType?.startsWith("delete")) return;
        // 0 和 1 还能接第二位，2 至 9 单独输入就能确定月份。
        if (/^(?:[2-9]|0[1-9]|1[0-2])$/.test(input.value)) {
          input.value = pad(input.value);
          inputs[2].focus();
        }
      };
      input.onkeydown = (e) => {
        if (e.key === "Escape") {
          reset();
          input.blur();
        }
        if (e.key === "Enter") {
          e.preventDefault();
          input.blur();
        }
      };
      input.onpaste = (e) => {
        const match = e.clipboardData
          .getData("text")
          .trim()
          .match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
        if (!match) return;
        e.preventDefault();
        if (onRequest) match.slice(1).forEach((v, k) => (inputs[k].value = pad(v)));
        request(match[1] + "-" + pad(match[2]) + "-" + pad(match[3]));
      };
    }
    fields.addEventListener("focusout", (event) => {
      if (!host.isConnected || fields.contains(event.relatedTarget)) return;
      commit();
    });
    for (const b of host.querySelectorAll("[data-step]")) {
      b.onclick = () => choose(days[i + Number(b.dataset.step)], b.dataset.step);
    }
    host.querySelector("[data-latest]").onclick = () => choose(latest);
    host.querySelector("[data-calendar]").onclick = () => calendar(days, current, choose);
    // 滑条、快捷区间等外部变更不必销毁正在交互的日期控件。
    return (day) => {
      const next = days.indexOf(day);
      if (next < 0) return;
      current = day;
      i = next;
      reset();
      host.querySelector('[data-step="-1"]').disabled = i === 0;
      host.querySelector('[data-step="1"]').disabled = day === latest;
      host.querySelector("[data-latest]").disabled = day === latest;
    };
  };
})();
