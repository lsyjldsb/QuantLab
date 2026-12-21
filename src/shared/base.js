(() => {
  "use strict";
  const memory = new Map();
  const prefix = "quantlab.preview.1.";
  function read(key, fallback) {
    try {
      const item = memory.get(key) ?? localStorage.getItem(prefix + key);
      return item == null ? fallback : JSON.parse(item);
    } catch {
      return fallback;
    }
  }
  function write(key, value) {
    const item = JSON.stringify(value);
    memory.set(key, item);
    try {
      localStorage.setItem(prefix + key, item);
    } catch {
      /* session only */
    }
  }
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (s) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[s]
    );
  const num = (n, precision = 2) =>
    n == null || !Number.isFinite(Number(n))
      ? "—"
      : Number(n).toLocaleString("zh-CN", {
          minimumFractionDigits: precision,
          maximumFractionDigits: precision,
        });
  const pct = (n) => (n == null ? "—" : (n > 0 ? "+" : "") + num(n) + "%");
  const tone = (n) => (n > 0 ? "up" : n < 0 ? "down" : "muted");
  const date = (s) => (s ? s.slice(0, 4) + "年" + s.slice(5, 7) + "月" + s.slice(8, 10) + "日" : "—");
  const icon = (name, size = 18) =>
    `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${window.QLIcons[name] || window.QLIcons.activity}</svg>`;
  function toast(s) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = s;
    const active = [...document.querySelectorAll("dialog[open]")].at(-1);
    if (active) {
      el.classList.add("dialog-toast");
      active.append(el);
    } else document.getElementById("toasts").append(el);
    setTimeout(() => el.remove(), 3000);
  }
  function modal(title, html, { width = 620 } = {}) {
    const d = document.createElement("dialog");
    d.style.width = width + "px";
    d.setAttribute("aria-label", title);
    d.innerHTML = `<div class="modal-top between"><h2>${esc(title)}</h2><button class="icon-btn" type="button" aria-label="关闭">${icon("x", 20)}</button></div><div class="modal-body">${html}</div>`;
    document.body.append(d);
    d.querySelector(".modal-top button").onclick = () => d.close();
    d.addEventListener("click", (e) => {
      if (e.target !== d) return;
      const rect = d.getBoundingClientRect();
      if (e.clientX < rect.x || e.clientY < rect.y || e.clientX > rect.right || e.clientY > rect.bottom)
        d.close();
    });
    d.addEventListener("close", () => d.remove(), { once: true });
    d.showModal();
    return d;
  }
  function download(filename, content, type = "text/csv;charset=utf-8") {
    const u = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement("a");
    a.download = filename;
    a.href = u;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  }
  window.QL = { pages: {}, state: {}, read, write, esc, num, pct, tone, date, icon, toast, modal, download };
})();
