(() => {
  "use strict";
  const Q = window.QL;
  const { date, esc, icon } = Q;
  Q.paperExport = (account, viewDate, originalEnd) => {
    const { id, dates, config } = account;
    const latest = dates.at(-1);
    const name = config.name || account.name || "回测与复盘";
    const option = (day, label, selected = false) => `<label>
      <input type="radio" name="cutoff" value="${day}" ${selected ? "checked" : ""}>
      <span><b>${label}</b> ${date(day)}</span>
      <small>${dates.indexOf(day) + 1} 个交易日</small>
    </label>`;
    const dialog = Q.modal(
      "导出复盘报告",
      `<form class="pf-export stack">
      <div class="between"><strong>${esc(name)}</strong><small>起始日 ${date(dates[0])}</small></div>
      <div class="pf-options" role="radiogroup" aria-label="导出范围">
        ${option(viewDate, "截至查看日", true)}
        ${originalEnd !== viewDate && originalEnd !== latest && dates.includes(originalEnd) ? option(originalEnd, "截至原期末") : ""}
        ${latest !== viewDate ? option(latest, "截至最新计算日") : ""}
      </div>
      <p>下载 ZIP 压缩包，包含每日资产与持仓、成交与委托、规则与风控、分红送转、资金核对、数据说明和运行设置。</p>
      <p role="alert" hidden></p>
      <div class="row"><button type="button" class="btn" data-cancel>取消</button>
        <button type="submit" class="btn primary">${icon("download", 15)}<span>导出报告</span></button></div>
    </form>`,
      { width: 510 }
    );
    const form = dialog.querySelector(".pf-export");
    const submit = form.querySelector("[type=submit]");
    const error = form.querySelector("[role=alert]");
    const ctrl = new AbortController();
    dialog.addEventListener("close", () => ctrl.abort(), { once: true });
    form.querySelector("[data-cancel]").onclick = () => dialog.close();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      const day = form.elements.cutoff.value;
      const params = new URLSearchParams({ id, date: day });
      const toggle = (busy) => {
        submit.disabled = busy;
        submit.querySelector("span").textContent = busy ? "正在生成…" : "导出报告";
        for (const radio of form.querySelectorAll("input")) radio.disabled = busy;
      };
      error.hidden = true;
      toggle(true);
      try {
        const response = await fetch("/api/paper/export?" + params, { signal: ctrl.signal });
        if (!response.ok) throw Error((await response.json()).message);
        if (!response.headers.get("content-type")?.startsWith("application/zip"))
          throw Error("未能读取报告，请刷新后重试");
        const data = await response.blob();
        if (!dialog.open || ctrl.signal.aborted) return;
        const safeName = name.replace(/[\\/:*?"<>|\x00-\x1F]/g, "_");
        Q.download(`QuantLab_${safeName}_${dates[0]}_${day}.zip`, data, "application/zip");
        dialog.close();
      } catch (e) {
        if (ctrl.signal.aborted) return;
        error.hidden = false;
        error.textContent = e.message || "导出失败，请稍后重试";
        toggle(false);
      }
    };
    return dialog;
  };
})();
