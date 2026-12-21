(() => {
  "use strict";
  const Q = window.QL,
    { esc, num, date, tone } = Q;
  const pct = (n) => Q.backtestPct(n);
  // 同一张图供复盘和对比复用。第 0 点是期初资产，实际日结从第 1 点开始。
  function returnPlot(host, series, days, initial, choose, comparison = false, startLabel = "期初 0%") {
    const gradient = comparison ? "btc-grad" : "btr-grad";
    const legend = host.querySelector(".btr-legend"),
      plot = host.querySelector(".btr-plot");
    const tip = host.querySelector(".btr-tip"),
      svg = host.querySelector("svg");
    const count = days.length;
    let active = count,
      hover = null,
      x,
      y,
      left,
      right,
      visible;
    legend.innerHTML = series
      .map(
        (
          s,
          i
        ) => `<label style="--series:${s.color}" class="${s.unavailable ? "btr-unavailable" : ""}" title="${esc(s.basis)}">
      <input type="checkbox" value="${i}" ${s.unavailable ? "disabled" : (s.checked ?? i < 3) ? "checked" : ""}>
      <span>${esc(s.name)}</span><b>${s.unavailable ? "缺少行情" : pct(s.values.at(-1))}</b></label>`
      )
      .join("");
    const valuesByDay = legend.querySelectorAll("b");
    function draw() {
      const width = plot.clientWidth,
        height = plot.clientHeight;
      if (width < 130) return;
      visible = [...legend.querySelectorAll(":checked")].map((el) => series[+el.value]);
      if (!visible.length) return;
      const values = visible.flatMap((s) => s.values).filter(Number.isFinite);
      const low = Math.min(0, ...values),
        high = Math.max(0, ...values);
      const scale = (high - low || 2) / 4,
        unit = 10 ** Math.floor(Math.log10(scale));
      const step = [1, 2, 2.5, 5, 10].find((n) => n * unit >= scale) * unit;
      const bottom = low === high ? -2 : Math.floor(low / step);
      const top = low === high ? 2 : Math.ceil(high / step);
      const ticks = Array.from({ length: top - bottom + 1 }, (_, i) => +(step * (bottom + i)).toPrecision(6));
      left = Math.max(46, ...ticks.map((n) => String(n).length * 7 + 20));
      right = width - 10;
      x = (i) => left + ((right - left) * i) / count;
      y = (v) => 14 + ((top - v / step) * (height - 50)) / (top - bottom);
      const grid = ticks
        .map(
          (n) =>
            `<path d="M${left} ${y(n)}H${right}" stroke="${n ? "#e5ebf5" : "#bdcadd"}" stroke-dasharray="${n ? "3 3" : "none"}"/><text x="${left - 9}" y="${y(n) + 4}" text-anchor="end">${n}%</text>`
        )
        .join("");
      const slots = Math.min(count, Math.max(1, Math.floor((right - left) / 145)));
      const labels = Array.from({ length: slots + 1 }, (_, k) => {
        const i = Math.round((k * count) / slots);
        return `<text x="${x(i)}" y="${height - 10}" text-anchor="${k === 0 ? "start" : k === slots ? "end" : "middle"}">${i ? date(days[i - 1].day) : startLabel}</text>`;
      }).join("");
      const lines = visible
        .slice()
        .reverse()
        .map((s) => {
          let path = "";
          s.values.forEach((n, i) => {
            if (Number.isFinite(n))
              path +=
                (Number.isFinite(s.values[i - 1]) ? "L" : "M") + x(i).toFixed(2) + " " + y(n).toFixed(2);
          });
          const main = s === series[0];
          return (
            (main && !comparison
              ? `<path d="${path}V${height - 36}H${left}Z" fill="url(#${gradient})"/>`
              : "") +
            `<path d="${path}" fill="none" stroke="${s.color}" stroke-width="${main ? 2.3 : 1.6}" stroke-linejoin="round"/>`
          );
        })
        .join("");
      svg.innerHTML = `<defs><linearGradient id="${gradient}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--primary)" stop-opacity=".12"/><stop offset="1" stop-color="var(--primary)" stop-opacity=".015"/></linearGradient></defs>${grid}${labels}${lines}<g></g>`;
      mark();
    }
    function mark() {
      if (!x) return;
      const idx = hover ?? active;
      if (!comparison)
        series.forEach((line, i) => {
          if (!line.unavailable) valuesByDay[i].textContent = pct(line.values[idx]);
        });
      const px = x(idx);
      svg.querySelector("g").innerHTML =
        `<path d="M${px} 10V${plot.clientHeight - 35}" stroke="#8da7cc" stroke-dasharray="4 3"/>` +
        visible
          .map((s) =>
            !Number.isFinite(s.values[idx])
              ? ""
              : `<circle cx="${px}" cy="${y(s.values[idx])}" r="4" stroke="white" stroke-width="1.6" fill="${s.color}"/>`
          )
          .join("");
      tip.hidden = hover === null;
      if (tip.hidden) return;
      const d = days[idx - 1];
      tip.innerHTML = `<strong>${idx ? date(d.day) : startLabel}</strong>
        ${visible.map((s) => `<div><span><i style="background:${s.color}"></i>${esc(s.name)}</span><b class="${tone(s.values[idx])}">${pct(s.values[idx])}</b></div>`).join("")}
        ${comparison ? visible.map((s) => `<div>${esc(s.name)}资产<b>${num(s.assets[idx])}</b></div>`).join("") : `<div>总资产<b>${num(idx ? d.assets : initial)}</b></div>`}
        ${idx && !comparison ? `<div>当日成交<b>${d.buys != null && d.sells != null ? `买 ${d.buys} 笔 · 卖 ${d.sells} 笔` : num(d.filled, 0) + " 笔"}</b></div>` : ""}`;
      tip.style.left =
        Math.max(0, px + tip.offsetWidth + 18 < plot.clientWidth ? px + 14 : px - tip.offsetWidth - 14) +
        "px";
    }
    legend.onchange = (e) => {
      if (!legend.querySelector(":checked")) {
        e.target.checked = true;
        Q.toast("请至少保留一条收益曲线");
        return;
      }
      draw();
    };
    const indexFor = (e) =>
      Math.min(
        count,
        Math.max(
          comparison ? 0 : 1,
          Math.round(((e.clientX - plot.getBoundingClientRect().left - left) * count) / (right - left))
        )
      );
    let touchStart;
    plot.onpointerdown = (e) => {
      if (e.pointerType === "touch") touchStart = { x: e.clientX, y: e.clientY };
    };
    function preview(e) {
      if (!x) return;
      // Allow vertical page scrolling without changing the selected day.
      if (e.pointerType === "touch" && touchStart) {
        const dx = Math.abs(e.clientX - touchStart.x),
          dy = Math.abs(e.clientY - touchStart.y);
        if (dx < 5 || dx <= dy) return;
        touchStart = null;
      }
      const idx = indexFor(e);
      if (hover === idx) return;
      hover = idx;
      if (!comparison && idx !== active) choose(idx - 1, true);
      else mark();
    }
    // A layout change can emit pointerenter under a stationary mouse.
    // Only a real move or tap should change the date or export cutoff.
    plot.onpointermove = preview;
    plot.onpointercancel = plot.onpointerleave = () => {
      hover = null;
      touchStart = null;
      mark();
    };
    plot.onclick = (e) => {
      if (x) choose(Math.max(1, indexFor(e)) - 1);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(plot);
    draw();
    return {
      select: (i) => {
        if (!comparison && hover !== i + 1) hover = null;
        active = i + 1;
        mark();
      },
      destroy: () => observer.disconnect(),
    };
  }

  Q.intervalPlot = returnPlot;
  Q.intervalSeries = ({ timeline, benchmarks = [] }) => {
    const colors = ["#eb555e", "#8962eb", "#07a692", "#e79523"];
    return [
      {
        name: "策略收益",
        basis: "以初始资金为基准",
        color: "#3064ef",
        values: [0, ...timeline.map((t) => t.returnPct)],
      },
      ...Q.marketPlot.benchmarks.map(({ code, name }, i) => {
        const b = benchmarks.find((s) => s.code === code);
        const valid = b?.values?.some(Number.isFinite);
        const basis = valid
          ? "以 " + date(b.baseDay) + " 收盘为基准"
          : "缺少基准日或区间内的指数行情，无法同口径比较";
        return { name, basis, color: colors[i], values: valid ? [0, ...b.values] : [], unavailable: !valid };
      }),
    ];
  };
})();
