(() => {
  "use strict";
  const Q = window.QL,
    { icon, esc } = Q;
  const shell = document.querySelector("#shell"),
    top = document.querySelector("#top"),
    side = document.querySelector("#side"),
    main = document.querySelector("#main");
  // 添加导航项时只需在此声明，并在页面文件中注册挂载和清理方法。
  const sections = [
    [
      "行情",
      [
        ["home", "策略选股", "scan-search"],
        ["market", "市场行情", "chart-candlestick"],
      ],
    ],
    [
      "策略与交易",
      [
        ["strategies", "策略与风控", "layers"],
        ["backtest", "回测与复盘", "chart-no-axes-combined"],
      ],
    ],
    ["管理", [["data", "数据中心", "database"]]],
  ];
  const settings = ["settings", "系统设置", "settings"];
  const routes = new Map([...sections.flatMap((s) => s[1]), settings].map((r) => [r[0], r]));
  Q.pageTitles = Object.fromEntries([...routes.values()].map(([id, title]) => [id, title]));
  const valid = (r) => routes.has(r) && typeof Q.pages[r] === "function";
  let unmount;
  const link = ([id, title, glyph]) =>
    `<a href="#${id}" class="nav-link" title="${title}" data-route="${id}">${icon(glyph, 19)}<span>${title}</span></a>`;
  function navigation() {
    side.innerHTML = `<a class="brand" href="#home"><img src="./src/assets/quantlab.svg" alt=""><span>QuantLab</span></a>
      <nav aria-label="主导航">${sections.map(([title, rows]) => `<div class="nav-group"><div class="nav-label">${title}</div>${rows.map(link).join("")}</div>`).join("")}</nav>
      <div class="side-foot">${link(settings)}<div class="side-info" title="本地服务已连接"><i class="online"></i><span>本地服务已连接</span></div></div>`;
    shell.classList.toggle("compact", Q.read("compact", false));
    side.onclick = () => shell.classList.remove("drawer");
    document.getElementById("scrim").onclick = side.onclick;
  }
  function header(route) {
    const title = routes.get(route)[1];
    const isMobile = matchMedia("(max-width:880px)").matches;
    document.title = title + " · QuantLab";
    top.innerHTML = `<div class="row top-left">
      <button class="icon-btn" id="collapse" aria-label="切换导航栏">${icon(isMobile ? "menu" : shell.classList.contains("compact") ? "panel-left-open" : "panel-left-close", 20)}</button>
      <i class="divider"></i><h1>${title}</h1></div><div class="page-tools"></div>`;
    top.querySelector("#collapse").onclick = () => {
      if (matchMedia("(max-width:880px)").matches) shell.classList.toggle("drawer");
      else {
        Q.write("compact", shell.classList.toggle("compact"));
        top.querySelector("#collapse").innerHTML = icon(
          shell.classList.contains("compact") ? "panel-left-open" : "panel-left-close",
          20
        );
      }
    };
  }
  function render() {
    if (location.hash === "#paper") history.replaceState(null, "", "#backtest");
    const current = location.hash.startsWith("#backtest/") ? "backtest" : location.hash.slice(1);
    const route = valid(current) ? current : "home";
    if (typeof unmount === "function") unmount();
    unmount = null;
    Q.route = route;
    for (const a of side.querySelectorAll("[data-route]")) {
      const active = a.dataset.route === route;
      a.classList.toggle("active", active);
      if (active) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    header(route);
    const panel = document.createElement("div");
    panel.className = "page stack page-" + route;
    main.replaceChildren(panel);
    unmount = Q.pages[route](panel);
  }
  Q.go = (route) => {
    if (!valid(route)) return;
    if (location.hash.slice(1) === route) render();
    else location.hash = route;
  };
  Q.render = render;
  async function init() {
    try {
      if (location.protocol === "file:") throw Error("请通过 start.cmd 启动本地服务");
      await Q.bootstrap();
      if (Q.read("landing", "home") === "paper") Q.write("landing", "backtest");
      navigation();
      const initial = location.hash.slice(1) || Q.read("landing", "home");
      if (!location.hash) history.replaceState(null, "", "#" + (valid(initial) ? initial : "home"));
      window.addEventListener("hashchange", () => {
        document.querySelectorAll("dialog[open]").forEach((d) => d.close());
        window.scrollTo(0, 0);
        render();
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") shell.classList.remove("drawer");
      });
      render();
    } catch (e) {
      console.error(e);
      main.innerHTML = `<section class="card pad stack"><h2>QuantLab · 服务未就绪</h2><small>${esc(e.message)}</small></section>`;
    }
  }
  init();
})();
