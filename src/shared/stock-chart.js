(() => {
  "use strict";
  const Q = window.QL;
  const up = "#e34049",
    down = "#059973",
    neutral = "#76859c";
  const blue = "#3468ec",
    gold = "#d9850b";
  const averages = [
    [5, gold],
    [10, blue],
    [20, "#9252df"],
  ];
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const volume = (n) => (n == null ? "—" : n >= 1e6 ? Q.num(n / 1e6) + " 万手" : Q.num(n / 100, 0) + " 手");
  const amount = (n) => (n == null ? "—" : n >= 1e8 ? Q.num(n / 1e8) + " 亿元" : Q.num(n / 1e4) + " 万元");
  const colorOf = (v) => (v > 0 ? up : v < 0 ? down : neutral);

  const modes = { forward: "前复权", backward: "后复权", raw: "不复权" };
  const priced = (b) => b && !b.suspended && Number.isFinite(b.close);
  const validFactor = (b) => Number.isFinite(b.factor) && b.factor > 0;

  // 仅使用截至所选日的日线。先按同一基准调整每日价格，再合成周、月线。
  // 基准与可视窗口无关，缩放和左右平移不能改变历史价格。
  function series(bars, period, basis) {
    const source = bars.filter(priced);
    const anchor = basis === "forward" ? source.at(-1)?.factor : source[0]?.factor;
    const items = [];
    for (const raw of source) {
      const k = basis === "raw" ? 1 : raw.factor / anchor;
      const bar =
        k === 1
          ? raw
          : {
              ...raw,
              open: raw.open * k,
              close: raw.close * k,
              high: raw.high * k,
              low: raw.low * k,
            };
      const key =
        period === "month"
          ? bar.date.slice(0, 7)
          : period === "week"
            ? Math.floor((Date.parse(bar.date) / 86400000 + 3) / 7)
            : bar.date;
      const prev = items.at(-1);
      if (prev && prev.key === key) {
        if (bar.tradeMarks?.length) prev.tradeMarks = [...(prev.tradeMarks || []), ...bar.tradeMarks];
        prev.date = bar.date;
        prev.high = Math.max(prev.high, bar.high);
        prev.low = Math.min(prev.low, bar.low);
        prev.close = bar.close;
        for (const field of ["volume", "amount"])
          prev[field] = prev[field] == null || bar[field] == null ? null : prev[field] + bar[field];
      } else {
        items.push({ ...bar, key, previous: prev?.close });
      }
    }
    // 始终用完整序列计算指标，拖动和缩放仅改变可视窗口。
    let fast = items[0]?.close,
      slow = fast,
      dea = 0;
    for (const [i, b] of items.entries()) {
      for (const [n] of averages)
        b["ma" + n] = i < n - 1 ? null : items.slice(i - n + 1, i + 1).reduce((v, r) => v + r.close, 0) / n;
      fast += ((b.close - fast) * 2) / 13;
      slow += ((b.close - slow) * 2) / 27;
      b.dif = fast - slow;
      dea += ((b.dif - dea) * 2) / 10;
      b.dea = dea;
      b.macd = (b.dif - dea) * 2;
    }
    return items;
  }

  // 两个画布共用同一组横坐标，十字线独立于静态曲线。
  function graphics(canvas, width) {
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.font = (width >= 670 ? "12" : "11") + 'px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    function label(x, y, text, align = "right", color = neutral) {
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(text, x, y);
    }
    function line(x1, y1, x2, y2, color = "#e0e7f1", dotted = true) {
      ctx.beginPath();
      ctx.lineWidth = 1;
      ctx.strokeStyle = color;
      if (dotted) ctx.setLineDash([3, 4]);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (dotted) ctx.setLineDash([]);
    }
    function stroke(rows, key, x, y, color) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      rows.forEach((r, i) => {
        if (r[key] != null) ctx.lineTo(x(i), y(r[key]));
      });
      ctx.stroke();
    }
    function column(cx, w, top, bottom, color) {
      ctx.fillStyle = color;
      ctx.fillRect(cx - w / 2, Math.min(top, bottom), w, Math.max(1.2, Math.abs(top - bottom)));
    }
    return { height, label, line, stroke, column };
  }

  // 在可见高低点两端留白，并将价格网格对齐到容易阅读的刻度。
  function priceAxis(min, max, height) {
    const target = clamp(Math.round(height / 46), 4, 8);
    const range = Math.max(max - min, 0.06);
    const approx = (range * 1.15) / target;
    const unit = 10 ** Math.floor(Math.log10(approx));
    const multiple = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * unit >= approx) ?? 10;
    const tick = Math.round(multiple * unit * 100) / 100;
    const padding = Math.max(0.02, range * 0.035);
    const lo = Math.max(0, Math.floor((min - padding) / tick) * tick);
    const hi = Math.ceil((max + padding) / tick) * tick;
    return { lo, hi, steps: Math.round((hi - lo) / tick) };
  }

  function plot(main, sub, rows, ma, macd) {
    const width = main.clientWidth;
    const price = graphics(main, width),
      indicator = graphics(sub, width);
    const latest = rows.at(-1);
    const left = 3,
      right = width - (width < 440 ? 51 : 59);
    const step = (right - left) / rows.length;
    const x = (i) => left + step * (i + 0.5);
    const bw = clamp(step * 0.61, 1, 22);
    const levels = rows
      .flatMap((b) => [b.low, b.high, ...(ma ? averages.map(([n]) => b["ma" + n]) : [])])
      .filter(Number.isFinite);
    const { lo, hi, steps } = priceAxis(Math.min(...levels), Math.max(...levels), price.height);
    const y = (v) => 10 + ((price.height - 20) * (hi - v)) / (hi - lo);

    const extremes = rows
      .flatMap((b) => (macd ? [b.dif, b.dea, b.macd] : [b.volume]))
      .filter(Number.isFinite);
    const high = Math.max(0, ...extremes),
      low = Math.min(0, ...extremes);
    const bottom = indicator.height - 24,
      span = high - low || 1;
    const sy = (v) => bottom - ((bottom - 9) * (v - low)) / span;

    const tickCount = Math.min(rows.length, clamp(Math.floor((right - left) / 110), 2, 7));
    const sameYear = rows[0].date.slice(0, 4) === latest.date.slice(0, 4);
    for (let j = 0; j < tickCount; j++) {
      const i = Math.round((j * (rows.length - 1)) / Math.max(1, tickCount - 1));
      const cx = x(i);
      price.line(cx, 10, cx, price.height - 10, "#e9eef6");
      indicator.line(cx, 9, cx, bottom, "#e9eef6");
      const date = Q.date(rows[i].date);
      const inset = sameYear ? 29 : 49;
      indicator.label(
        clamp(cx, inset, width - inset),
        bottom + 16,
        sameYear ? date.slice(5) : date,
        "center"
      );
    }

    const lastY = y(latest.close);
    for (let i = 0; i <= steps; i++) {
      const level = hi - ((hi - lo) * i) / steps;
      const py = y(level);
      price.line(left, py, right, py);
      if (Math.abs(py - lastY) > 16) price.label(width - 3, py, Q.num(level));
    }
    indicator.line(left, sy(0), right, sy(0), "#ccd8e8", false);
    indicator.label(width - 3, sy(0), "0");
    for (const v of macd ? [high, low] : [high, high / 2]) {
      if (Math.abs(sy(v) - sy(0)) < 16) continue;
      indicator.line(left, sy(v), right, sy(v));
      indicator.label(
        width - 3,
        sy(v),
        macd ? Q.num(v, span < 0.1 ? 3 : 2) : v >= 1e6 ? Q.num(v / 1e6, 1) + "万手" : Q.num(v / 100, 0) + "手"
      );
    }
    for (const [i, b] of rows.entries()) {
      const cx = x(i),
        color = colorOf(b.close - b.open);
      price.line(cx, y(b.high), cx, y(b.low), color, false);
      price.column(cx, bw, y(b.open), y(b.close), color);
      const value = macd ? b.macd : b.volume;
      if (value != null && value !== 0)
        indicator.column(cx, bw, sy(value), sy(0), macd ? colorOf(value) : color);
    }
    if (ma) for (const [n, color] of averages) price.stroke(rows, "ma" + n, x, y, color);
    // Trade markers refer to actual dates and fills. Adjusting the chart
    // changes their vertical position only, never the execution prices.
    for (const [i, b] of rows.entries()) {
      if (!b.tradeMarks?.length) continue;
      const cx = clamp(x(i), 7, right - 5);
      if (b.tradeMarks.some((m) => m.buy))
        price.label(cx, Math.min(price.height - 7, y(b.low) + 10), "▲", "center", up);
      if (b.tradeMarks.some((m) => !m.buy))
        price.label(
          cx,
          Math.max(7, y(b.high) - 10),
          "▼",
          "center",
          b.tradeMarks.some((m) => m.action === "sell") ? down : gold
        );
    }
    if (macd) {
      indicator.stroke(rows, "dif", x, sy, blue);
      indicator.stroke(rows, "dea", x, sy, gold);
    }
    const priceColor = colorOf(latest.close - (latest.previous ?? latest.open));
    price.line(left, lastY, right, lastY, priceColor + "99");
    const tagWidth = width - right - 2;
    price.column(width - tagWidth / 2, tagWidth, lastY - 9, lastY + 9, priceColor);
    price.label(width - tagWidth / 2, lastY, Q.num(latest.close), "center", "white");
    return { step, left, right, x, width, bottom };
  }

  Q.stockSeries = series;
  Q.stockChart = (host, { bars, name, code, indicator, firstMark }) => {
    const saved = Q.read("chart.basis", "forward");
    const adjustable = bars.every((b) => !priced(b) || validFactor(b));
    let basis = adjustable ? (Object.hasOwn(modes, saved) ? saved : "forward") : "raw";
    let period = "day",
      ma = true,
      macd = indicator === "MACD";
    let history = series(bars, period, basis);
    if (!history.length) {
      host.innerHTML = '<div class="empty-block">暂无可用个股行情</div>';
      return { destroy() {} };
    }
    const root = document.createElement("div");
    root.className = "qk-chart";
    host.replaceChildren(root);
    const button = (action, label, icon) =>
      `<button type="button" data-qk="${action}" title="${label}" aria-label="${label}">${icon ? Q.icon(icon, 15) : label}</button>`;
    root.innerHTML = `
      <div class="qk-toolbar">
        <div role="group" aria-label="K 线周期" class="qk-tabs">
          ${button("day", "日 K")}${button("week", "周 K")}${button("month", "月 K")}
        </div>
        <select class="qk-basis" aria-label="K 线复权方式" ${adjustable ? "" : "disabled"}>
          ${Object.entries(modes)
            .map(([id, label]) => `<option value="${id}" ${basis === id ? "selected" : ""}>${label}</option>`)
            .join("")}
        </select>
        <div class="qk-ma"></div>
        <div class="qk-actions">
          <button type="button" data-qk="ma" aria-label="均线">${Q.icon("chart-line", 15)}均线</button>
          ${button("expand", "放大图表", "maximize")}
        </div>
      </div>
      ${!adjustable ? '<small class="qk-warning">缺少有效复权因子，仅显示不复权行情</small>' : bars.some((b) => b.special) ? '<small class="qk-warning">历史包含特殊股本变动，复权价格可能不完整</small>' : ""}
      <div class="qk-area" tabindex="0" role="group" aria-label="${Q.esc(name)} K 线，左右键移动，方向键上下缩放">
        <canvas class="qk-price" aria-label="K 线"></canvas>
        <div class="qk-divider">
          <div role="group" aria-label="副图指标" class="qk-tabs">
            ${button("MACD", "MACD")}${button("VOL", "成交量")}
          </div>
          <div class="qk-values"></div>
        </div>
        <canvas class="qk-indicator" aria-label="副图"></canvas>
        <div class="qk-cursor" hidden><i></i><i></i><div class="qk-tip"></div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    const area = $(".qk-area"),
      main = $(".qk-price"),
      sub = $(".qk-indicator");
    const cursor = $(".qk-cursor"),
      tip = $(".qk-tip"),
      maLine = $(".qk-ma"),
      values = $(".qk-values");
    const averageButton = $('[data-qk="ma"]');
    let count,
      start,
      rows,
      layout,
      drag,
      expanded,
      spacer,
      frame,
      destroyed = false;
    function resetRange() {
      // Show the opening trade when possible, with four prior candles.
      const index = firstMark ? history.findIndex((b) => b.date >= firstMark) : -1;
      count = Math.min(history.length, index < 0 ? 60 : clamp(history.length - index + 4, 60, 350));
      start = history.length - count;
    }
    function legend(b) {
      maLine.hidden = !ma;
      if (ma)
        maLine.innerHTML = averages
          .map(([n, color]) => `<span style="color:${color}">MA${n}　${Q.num(b["ma" + n])}</span>`)
          .join("");
      values.innerHTML = macd
        ? `<span style="color:${blue}">DIF　${Q.num(b.dif, 4)}</span>
           <span style="color:${gold}">DEA　${Q.num(b.dea, 4)}</span>
           <span class="${Q.tone(b.macd)}">MACD　${b.macd > 0 ? "+" : ""}${Q.num(b.macd, 4)}</span>`
        : `<span>成交量　${volume(b.volume)}</span><span>成交额　${amount(b.amount)}</span>`;
    }
    function clear() {
      cursor.hidden = true;
      if (rows) legend(rows.at(-1));
    }
    function draw() {
      frame = null;
      if (destroyed || main.clientWidth < 140 || !main.clientHeight || !sub.clientHeight) return;
      rows = history.slice(start, start + count);
      layout = plot(main, sub, rows, ma, macd);
      clear();
    }
    function update() {
      for (const btn of root.querySelectorAll(".qk-tabs button")) {
        const key = btn.dataset.qk;
        btn.setAttribute("aria-pressed", String(key === period || key === (macd ? "MACD" : "VOL")));
      }
      averageButton.setAttribute("aria-pressed", String(ma));
      averageButton.title = ma ? "隐藏均线" : "显示均线";
      draw();
    }
    function inspect(e) {
      if (!layout || !(e.target === main || e.target === sub)) return clear();
      const rect = area.getBoundingClientRect();
      const px = e.clientX - rect.left,
        py = e.clientY - rect.top;
      if (px < layout.left || px > layout.right || py > sub.offsetTop + layout.bottom) return clear();
      const i = clamp(Math.floor((px - layout.left) / layout.step), 0, rows.length - 1);
      const b = rows[i];
      cursor.hidden = false;
      cursor.style.setProperty("--qk-x", layout.x(i) + "px");
      cursor.style.setProperty("--qk-y", py + "px");
      tip.classList.toggle("qk-tip-left", px > layout.right / 2);
      const base = b.previous;
      const info = [
        ["开", b.open],
        ["高", b.high],
        ["低", b.low],
        ["收", b.close],
      ];
      tip.innerHTML = `<b>${Q.esc(Q.date(b.date))}</b>
        ${info.map(([label, value]) => `<span>${label}<b class="${Q.tone(value - base)}">${Q.num(value)}</b></span>`).join("")}
        <span>涨跌幅<b class="${Q.tone(b.close - base)}">${base ? Q.pct((b.close / base - 1) * 100) : "—"}</b></span>
        <span>量<b>${volume(b.volume)}</b></span>
        ${(b.tradeMarks || [])
          .slice(0, 3)
          .map(
            (m) =>
              `<span>${Q.esc(m.label)}<b ${m.action === "reduce" ? `style="color:${gold}"` : `class="${m.buy ? "up" : "down"}"`}>${Q.num(m.price, 2)} 元</b></span>`
          )
          .join("")}
        ${b.tradeMarks?.length > 3 ? `<span>本段成交<b>${b.tradeMarks.length} 笔</b></span>` : ""}`;
      legend(b);
    }

    function pan(next) {
      const target = clamp(next, 0, history.length - count);
      if (target === start) return;
      start = target;
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function zoom(factor, anchor = 1) {
      const next = Math.min(history.length, clamp(Math.round(count * factor), 10, 350));
      if (next === count) return;
      start = clamp(start + Math.round(anchor * (count - next)), 0, history.length - next);
      count = next;
      draw();
    }
    area.onwheel = (e) => {
      if (!layout || !e.deltaY || e.ctrlKey || e.metaKey || (e.target !== main && e.target !== sub)) return;
      e.preventDefault();
      const px = e.clientX - area.getBoundingClientRect().left;
      zoom(e.deltaY > 0 ? 1.2 : 1 / 1.2, clamp((px - layout.left) / (layout.right - layout.left), 0, 1));
      inspect(e);
    };
    area.onpointerdown = (e) => {
      if (!layout || e.button !== 0 || (e.target !== main && e.target !== sub)) return;
      area.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, start, id: e.pointerId };
      area.classList.add("qk-dragging");
      clear();
    };
    area.onpointermove = (e) => {
      if (!drag) return inspect(e);
      if (drag.id === e.pointerId) pan(drag.start + Math.round((drag.x - e.clientX) / layout.step));
    };
    area.onlostpointercapture = () => {
      drag = null;
      area.classList.remove("qk-dragging");
    };
    area.onpointerleave = clear;
    area.onkeydown = (e) => {
      if (e.target !== area || e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key) {
        case "ArrowLeft":
          pan(start - 1);
          break;
        case "ArrowRight":
          pan(start + 1);
          break;
        case "ArrowUp":
          zoom(1 / 1.2);
          break;
        case "ArrowDown":
          zoom(1.2);
          break;
        case "Home":
          pan(0);
          break;
        case "End":
          pan(history.length - count);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    function expand() {
      // 移动原图而非重新建图，保留当前视窗，并避免页面因卡片收起而跳动。
      spacer = document.createElement("div");
      spacer.style.height = root.offsetHeight + "px";
      host.append(spacer);
      expanded = Q.modal(name + " · " + code, "", { width: 1280 });
      expanded.classList.add("qk-dialog");
      expanded.querySelector(".modal-body").append(root);
      expanded.addEventListener(
        "close",
        () => {
          expanded = null;
          if (destroyed) return;
          spacer.replaceWith(root);
          spacer = null;
          draw();
          $('[data-qk="expand"]').focus({ preventScroll: true });
        },
        { once: true }
      );
      draw();
    }
    const control = $(".qk-basis");
    const tips = {
      forward: "以所选交易日的实际价格为准，调整此前价格",
      backward: "以本地首个交易日的实际价格为准，调整此后价格",
      raw: "显示各交易日的实际价格",
    };
    control.title = tips[basis];
    control.onchange = () => {
      basis = control.value;
      control.title = tips[basis];
      Q.write("chart.basis", basis);
      history = series(bars, period, basis);
      update();
    };
    root.onclick = (e) => {
      const key = e.target.closest("[data-qk]")?.dataset.qk;
      if (!key) return;
      if (key === "expand") return expand();
      if (key === "ma") ma = !ma;
      else if (key === "MACD" || key === "VOL") macd = key === "MACD";
      else if (period !== key) {
        period = key;
        history = series(bars, period, basis);
        resetRange();
      }
      update();
    };
    resetRange();
    update();
    const observer = new ResizeObserver(draw);
    observer.observe(main);
    observer.observe(sub);
    return {
      destroy() {
        destroyed = true;
        observer.disconnect();
        cancelAnimationFrame(frame);
        expanded?.close();
        spacer?.remove();
        root.remove();
      },
    };
  };
})();
