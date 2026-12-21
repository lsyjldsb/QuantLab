(() => {
  "use strict";
  function heading(title, note) {
    return `<div class="between ws-heading"><h2>${title}</h2>${note ? `<small class="muted">${note}</small>` : ""}</div>`;
  }

  function snapshot(title, subtitle, values) {
    return `<section class="card pad ws-card">
      ${heading(title, subtitle)}
      <div class="ws-metrics">${values
        .map(([label, value]) => `<div><span class="muted">${label}</span><strong>${value}</strong></div>`)
        .join("")}</div>
    </section>`;
  }

  function table(title, note, columns, rows, emptyText = "暂无数据") {
    return `<section class="card ws-card ws-table">
      ${heading(title, note)}
      <div class="table-wrap"><table>
        <thead><tr>${columns.map((name) => `<th>${name}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      ${rows.length ? "" : `<p class="ws-empty">${emptyText}</p>`}
    </section>`;
  }

  window.QL.panels = { heading, snapshot, table };
})();
