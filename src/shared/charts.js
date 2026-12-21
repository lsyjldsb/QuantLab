(() => {
  "use strict";
  const Q = window.QL;
  const averages = [5, 10, 20];
  const colors = { 5: "#ee9428", 10: "#8d62ed", 20: "#3476ea" };
  const benchmarks = [
    ["SH000001", "上证指数", "sh", "沪市 A 股"],
    ["SZ399001", "深证成指", "sz", "深市 A 股"],
    ["SZ399006", "创业板指", "gem", "创业板"],
    ["SH000688", "科创50", "star", "科创板"],
  ].map(([code, name, scope, label]) => ({ code, name, scope, label }));

  // Use calendar dates, never parallel array offsets. A missing session
  // breaks the candle series and any moving average spanning that session.
  function prepare(days, sources) {
    return benchmarks.map((info) => {
      const source = sources.find((s) => s.code === info.code);
      const raw = new Map(source?.bars.map((bar) => [bar.date, bar]));
      const rows = new Map();
      days.forEach((day, i) => {
        const bar = raw.get(day);
        if (!bar) return;
        const diff = bar.prevClose > 0 ? bar.close - bar.prevClose : null;
        const change = diff == null ? null : (diff / bar.prevClose) * 100;
        const ma = {};
        for (const n of averages) {
          if (i + 1 < n) continue;
          let sum = 0;
          for (let j = i - n + 1; j <= i; j++) sum += raw.get(days[j])?.close ?? NaN;
          if (Number.isFinite(sum)) ma[n] = sum / n;
        }
        rows.set(day, { ...bar, diff, change, ma });
      });
      return { ...info, volumeUnit: source?.volumeUnit, rows };
    });
  }

  function volume(value, unit) {
    if (value == null || !unit) return "—";
    if (value >= 1e8) return Q.num(value / 1e8) + " 亿" + unit;
    if (value >= 1e4) return Q.num(value / 1e4) + " 万" + unit;
    return Q.num(value, 0) + " " + unit;
  }

  const round = (v) => Math.round(v * 10) / 10;
  function line(values, x, y) {
    let d = "",
      pen = "M";
    values.forEach((v, i) => {
      if (v == null) {
        pen = "M";
        return;
      }
      d += pen + round(x(i)) + " " + round(y(v));
      pen = "L";
    });
    return d;
  }

  function spark(index, dates) {
    const values = dates.map((day) => index.rows.get(day)?.close);
    const valid = values.filter(Number.isFinite);
    if (!valid.length) return { svg: "", points: [] };
    const lo = Math.min(...valid),
      span = Math.max(...valid) - lo;
    const x = (i) => (dates.length > 1 ? 5 + (i * 110) / (dates.length - 1) : 60);
    const y = (v) => (span ? 39 - ((v - lo) * 33) / span : 22);
    const d = line(values, x, y);
    const id = "fill-" + index.code;
    const fill =
      valid.length === dates.length
        ? `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".18"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
         <path d="${d}V47H5Z" fill="url(#${id})"/>`
        : "";
    return {
      svg: `<svg viewBox="0 0 120 48" aria-hidden="true">${fill}
        <path d="${d}" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linejoin="round"/>
        <circle r="3.5" fill="currentColor" stroke="white" stroke-width="1.2" visibility="hidden"/></svg>`,
      points: values.map((v, i) => (v == null ? null : [x(i), y(v)])),
    };
  }

  function draw(host, { dates, index, stats, enabled, scope, indexMessage, statsMessage }) {
    const width = host.clientWidth;
    if (width < 100 || !dates.length) return;
    const left = 6,
      right = width - (width > 450 ? 69 : 53);
    const step = (right - left) / dates.length;
    const x = (i) => left + (i + 0.5) * step;
    const body = Math.max(0.8, Math.min(24, step * 0.72));
    const byDay = dates.map((d) => index.rows.get(d));
    const metric = dates.map((d) => stats.get(d));
    const layout = {
      x,
      step,
      left,
      right,
      at(px) {
        return Math.min(dates.length - 1, Math.max(0, Math.floor((px - left) / step)));
      },
    };
    function pane(selector, empty, paint) {
      const el = host.querySelector(selector);
      const height = el.clientHeight;
      const content = paint(height);
      el.innerHTML = content
        ? `<svg width="${width}" height="${height}" aria-hidden="true">${content}</svg>`
        : `<span class="qlm-placeholder">${Q.esc(empty)}</span>`;
    }
    const guide = (y, label, reference = false) => `<g class="${reference ? "qlm-ref" : "qlm-grid"}">
      <path d="M${left} ${round(y)}H${right}" stroke-dasharray="${reference ? "5 4" : "3 3"}"/>
      <text x="${width - 3}" y="${round(y + 3.5)}" text-anchor="end">${label}</text></g>`;
    const boxes = (get) =>
      byDay
        .map((b, i) => {
          if (!b) return "";
          const values = get(b);
          if (!values) return "";
          const [a, z, wickHi, wickLo] = values;
          const u = round(x(i)),
            color = "var(--" + Q.tone(b.close - b.open) + ")";
          const wick =
            wickHi == null ? "" : `<path d="M${u} ${round(wickHi)}V${round(wickLo)}" stroke="${color}"/>`;
          return (
            wick +
            `<rect x="${round(u - body / 2)}" y="${round(Math.min(a, z))}" width="${round(body)}" height="${Math.max(1, round(Math.abs(a - z)))}" fill="${color}"/>`
          );
        })
        .join("");

    pane(".qlm-price", indexMessage || "暂无指数日线", (h) => {
      const prices = byDay.flatMap((b) =>
        b ? [b.low, b.high, ...enabled.map((n) => b.ma[n]).filter(Number.isFinite)] : []
      );
      if (!prices.length) return "";
      const min = Math.min(...prices),
        max = Math.max(...prices);
      const pad = (max - min || min * 0.02) * 0.07;
      const top = max + pad,
        span = max - min + pad * 2;
      const y = (n) => 10 + ((top - n) / span) * (h - 20);
      const guides = [0, 1, 2, 3, 4]
        .map((i) => {
          const val = top - (i * span) / 4;
          return guide(y(val), Q.num(val, width > 450 ? 2 : 0));
        })
        .join("");
      layout.priceY = y;
      return (
        guides +
        boxes((b) => [y(b.open), y(b.close), y(b.high), y(b.low)]) +
        enabled
          .map(
            (n) =>
              `<path d="${line(
                byDay.map((b) => b?.ma[n]),
                x,
                y
              )}" stroke="${colors[n]}" fill="none" stroke-width="1.45" stroke-linejoin="round"/>`
          )
          .join("")
      );
    });

    pane(".qlm-volume", indexMessage || "暂无指数成交量", (h) => {
      const volumes = byDay.map((b) => b?.volume).filter(Number.isFinite);
      if (!volumes.length || !index.volumeUnit) return "";
      const max = Math.max(1, ...volumes);
      const y = (n) => h - 6 - ((h - 16) * n) / max;
      return (
        [max, max / 2]
          .map((v) => guide(y(v), volume(v, index.volumeUnit).replace(index.volumeUnit, "").replace(" ", "")))
          .join("") + boxes((b) => (b.volume == null ? null : [y(b.volume), y(0)]))
      );
    });

    pane(".qlm-rising", statsMessage || "暂无可比数据", (h) => {
      const up = metric.map((v) => v?.up);
      const values = up.filter(Number.isFinite);
      if (!values.length) return "";
      const showLine = scope === "all" && metric.some((row) => row?.total >= 600);
      const peak = Math.max(...values, showLine ? 600 : 1);
      const unit = peak >= 1500 ? 500 : peak > 500 ? 200 : 50;
      const max = Math.ceil(peak / unit) * unit;
      const y = (v) => 12 + (1 - v / max) * (h - 23);
      layout.riseY = y;
      const d = line(up, x, y);
      const area =
        values.length === up.length
          ? `<defs><linearGradient id="rise-fill" x1="0" y1="0" x2="0" y2="1">
          <stop stop-color="var(--up)" stop-opacity=".14"/><stop offset="1" stop-color="var(--up)" stop-opacity=".01"/>
        </linearGradient></defs>
        <path d="${d}V${y(0)}H${x(0)}Z" fill="url(#rise-fill)"/>`
          : "";
      const lone = up
        .map((v, i) =>
          v != null && up[i - 1] == null && up[i + 1] == null
            ? `<circle cx="${x(i)}" cy="${y(v)}" r="2.6" fill="var(--up)"/>`
            : ""
        )
        .join("");
      return (
        [0, max / 2, max]
          .filter((v) => !showLine || Math.abs(v - 600) / max > 0.13)
          .map((v) => guide(y(v), Q.num(v, 0)))
          .join("") +
        area +
        (showLine ? guide(y(600), "600 家", true) : "") +
        `<path d="${d}" fill="none" stroke="var(--up)" stroke-width="1.65" stroke-linejoin="round"/>` +
        lone
      );
    });
    const n = Math.min(dates.length, Math.max(2, Math.floor((right - left) / 130)));
    const ticks = Array.from({ length: n }, (_, i) => {
      const k = n === 1 ? 0 : Math.round((i * (dates.length - 1)) / (n - 1));
      const anchor = n === 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle";
      return `<text x="${round(x(k))}" y="14" text-anchor="${anchor}">${Q.date(dates[k])}</text>`;
    }).join("");
    host.querySelector(".qlm-axis").innerHTML =
      `<svg width="${width}" height="20" aria-hidden="true">${ticks}</svg>`;
    return layout;
  }

  Q.marketPlot = { prepare, benchmarks, averages, colors, draw, spark, volume };
})();
