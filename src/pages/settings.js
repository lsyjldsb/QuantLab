(() => {
  "use strict";
  const Q = window.QL;
  const { heading } = Q.panels;
  const { esc } = Q;
  Q.pages.settings = (root) => {
    const routes = Q.pageTitles;
    const current = Q.read("landing", "home");
    root.innerHTML = `<section class="card pad ws-card">
      <h2>启动偏好</h2>
      <div class="between ws-landing">
        <label for="ws-landing">默认首页</label>
        <select id="ws-landing">${Object.entries(routes)
          .map(
            ([key, title]) => `<option value="${key}" ${current === key ? "selected" : ""}>${title}</option>`
          )
          .join("")}</select>
      </div>
    </section>
    <section class="card pad ws-card">
      ${heading("系统信息")}
      <dl class="ws-info">
        <div><dt>应用名称</dt><dd>QuantLab</dd></div>
        <div><dt>服务地址</dt><dd>${location.protocol === "file:" ? "本地文件" : esc(location.origin)}</dd></div>
      </dl>
    </section>`;
    root.querySelector("#ws-landing").onchange = (e) => {
      Q.write("landing", e.target.value);
      Q.toast("默认首页已设为“" + routes[e.target.value] + "”");
    };
  };
})();
