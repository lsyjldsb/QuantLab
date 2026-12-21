(() => {
  "use strict";
  const Q = window.QL;

  function uniqueName(accounts, base = "我的回测") {
    const used = new Set(accounts.map((a) => a.name.trim().toLowerCase()));
    for (let i = 1; ; i++) {
      const suffix = i === 1 ? "" : " " + i;
      const name =
        base
          .trim()
          .slice(0, 40 - suffix.length)
          .trimEnd() + suffix;
      if (!used.has(name.toLowerCase())) return name;
    }
  }
  function changed(config) {
    const notes = [];
    for (const old of [config.selector, config.item, ...config.risks]) {
      const item = Q.backtestOptions(old.kind).find((s) => s.id === old.id);
      if (!item) notes.push("「" + old.name + "」已移除");
      else if (
        item.type !== old.type ||
        item.name !== old.name ||
        JSON.stringify(item.params) !== JSON.stringify(old.params)
      )
        notes.push("「" + old.name + "」已更新");
    }
    return notes.length ? notes.join("，") + "。此任务保留运行时的参数。" : "";
  }
  Q.paperAccounts = { uniqueName, changed };
})();
