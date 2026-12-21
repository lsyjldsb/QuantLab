(() => {
  "use strict";
  const Q = window.QL;
  const { snapshot, table } = Q.panels;
  const { esc, date } = Q;

  Q.pages.data = (root) => {
    const { days, stocks, indices } = Q;
    const boards = [...new Set(stocks.map((s) => s.board))];
    const sectors = new Set(stocks.map((s) => s.latestSector).filter(Boolean));
    const range = days.length ? esc(date(days[0]) + " 至 " + date(days.at(-1))) : "";
    root.innerHTML =
      snapshot("本地数据覆盖", range, [
        ["股票数量", stocks.length + " 只"],
        ["行业数量", sectors.size + " 个"],
        ["指数数量", indices.length + " 个"],
        ["交易日数", days.length + " 天"],
      ]) +
      table(
        "股票覆盖",
        "",
        ["板块", "股票数量", "行业数量", "部分股票"],
        boards.map((name) => {
          const members = stocks.filter((s) => s.board === name);
          return [
            esc(name || "未分类"),
            members.length + " 只",
            new Set(members.map((s) => s.latestSector).filter(Boolean)).size + " 个",
            members
              .slice(0, 3)
              .map((s) => esc(s.name))
              .join("、"),
          ];
        }),
        "暂无股票数据"
      ) +
      table(
        "指数覆盖",
        days.length ? '<button class="btn sm" data-import>导入指数日线</button>' : "",
        ["指数", "代码", "日线条数", "起始日期", "结束日期"],
        indices.map((item) => [
          esc(item.name),
          esc(item.code),
          item.count,
          esc(date(item.firstDay)),
          esc(date(item.lastDay)),
        ]),
        "暂无指数数据"
      );
    const open = root.querySelector("[data-import]");
    if (open)
      open.onclick = () => {
        const dialog = Q.modal(
          "导入指数日线",
          `<div class="stack">
        ${Q.indexVersion === "error" ? "<b>当前指数文件无法读取，导入时会保留原文件备份，并用所选文件重建指数行情。</b>" : ""}
        <p>在通达信目录选择下列日线文件，可分批导入。</p>
        <div>沪市　vipdoc / sh / lday<br><small class="muted">上证指数 sh000001.day　科创50 sh000688.day</small></div>
        <div>深市　vipdoc / sz / lday<br><small class="muted">深证成指 sz399001.day　创业板指 sz399006.day</small></div>
        <input type="file" multiple accept=".day" aria-label="指数日线文件">
        <small class="muted">只更新个股交易日历内的指数记录。同一指数同一天的数据会被替换，其他记录保留。文件只在本机处理。</small>
        <div class="between"><span role="status"></span><button data-submit class="btn primary" disabled>导入</button></div>
      </div>`,
          { width: 510 }
        );
        const input = dialog.querySelector("input"),
          submit = dialog.querySelector("[data-submit]");
        const status = dialog.querySelector("[role=status]");
        input.onchange = () => {
          status.textContent = "";
          submit.disabled = !input.files.length;
        };
        submit.onclick = async () => {
          submit.disabled = input.disabled = true;
          status.textContent = "正在核对日线…";
          let imported;
          try {
            imported = await Q.importIndices(input.files);
            await Q.loadMarket();
            dialog.close();
            if (root.isConnected) Q.pages.data(root);
            Q.toast(imported.map((item) => item.name + " " + item.count + " 条").join("，") + "已导入");
          } catch (error) {
            status.textContent = imported
              ? "导入完成，请刷新页面查看"
              : error.status
                ? error.message
                : "导入失败，请检查本地服务";
            input.disabled = false;
            submit.disabled = !!imported;
          }
        };
      };
  };
})();
