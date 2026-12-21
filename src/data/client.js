(() => {
  "use strict";
  const Q = window.QL;
  async function post(path, data, signal) {
    const response = await fetch("/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal,
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(Error(result.message || "本地服务暂不可用"), { status: response.status });
    return result;
  }
  Q.validateStrategy = (item) => post("strategy/validate", item);
  Q.tradeCheck = (body, signal) => post("strategy/trade-check", body, signal);
  Q.paper = {
    status: (id) => get("paper", id ? { id } : {}),
    rename: (account, name, note) => post("paper/rename", { ...account, name, note }),
    remove: (account) => post("paper/delete", { ...account, confirm: true }),
    create: (config, source = {}) =>
      post("paper/start", { create: true, config, ...source, version: Q.version }),
    day: (id, date, signal) => get("runs/day", { id, date }, signal),
    journal: (id, date, symbol, signal) =>
      get("runs/journal", { id, date, ...(symbol ? { symbol } : {}) }, signal),
    orders: (id, date, filters, signal) => get("runs/orders", { ...filters, id, date }, signal),
    order: (id, date, orderId, signal) => get("runs/order", { id, date, orderId }, signal),
    advance: (account, target) => post("paper/advance", { ...account, target, version: Q.version }),
    stop: (job) => post("paper/stop", { job }),
  };
  Q.runs = {
    list: (signal) => get("runs", {}, signal),
    result: (id, date, signal) => get("runs/result", { id, ...(date ? { date } : {}) }, signal),
    rename: (r, name, note) =>
      r.legacy
        ? post("runs/rename", { id: r.id, name, note })
        : Q.paper.rename({ id: r.id, asOf: r.checkedEnd }, name, note),
    remove: (r) =>
      r.legacy ? post("backtest/delete", { id: r.id }) : Q.paper.remove({ id: r.id, asOf: r.checkedEnd }),
  };
  Q.intervalDay = async (id, date) => (await Q.paper.day(id, date)).detail;
  Q.intervalCompare = (a, b) => get("runs/compare", { a, b });

  Q.inspectFormula = (data, signal) => post("strategy/inspect", data, signal);
  Q.inspectRule = (data, signal) => post("strategy/inspect-rule", data, signal);
  Q.changeLibrary = async (action, data) => {
    Q.library = await post("strategy/" + action, { ...data, revision: Q.library.revision });
    return Q.library;
  };
  async function get(path, params = {}, signal) {
    const r = await fetch("/api/" + path + "?" + new URLSearchParams(params), { signal });
    const data = await r.json();
    if (!r.ok) throw Object.assign(Error(data.message || "本地服务暂不可用"), { status: r.status });
    return data;
  }
  Q.marketStatus = (signal) => get("market/status", {}, signal);
  Q.refreshLibrary = async () => {
    const { library } = await get("strategies");
    if (!library.error && library.revision > Q.library.revision) Q.library = library;
  };
  Q.marketIndexBars = (params, signal) => get("market/indices", params, signal);
  Q.marketBreadth = (params, signal) => get("market/breadth", params, signal);
  Q.marketStocks = (params, signal) => get("market/members", params, signal);
  Q.importIndices = async (files) => {
    const params = new URLSearchParams({ version: Q.version, indexVersion: Q.indexVersion });
    const body = new FormData();
    for (const file of files) body.append("files", file);
    const response = await fetch("/api/market/import-indices?" + params, { method: "POST", body });
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.message || "导入失败"), { status: response.status });
    return data.imported;
  };
  Q.selection = (strategy, day, signal) =>
    !strategy.builtin
      ? post("selections", { type: strategy.type, params: strategy.params, date: day }, signal)
      : get(
          "selections",
          {
            type: strategy.type,
            ...(day ? { date: day } : {}),
            minScore: strategy.scoring ? (strategy.params.minScore ?? 0) : 0,
          },
          signal
        );
  Q.stockHistory = (symbol, snapshot, signal) =>
    get(
      "stock",
      {
        symbol,
        version: snapshot.version,
        date: snapshot.day,
      },
      signal
    );

  Q.loadMarket = async (signal) => {
    const market = await get("market", {}, signal);
    const { days, stocks, indices, version, indexVersion, marketDays } = market;
    Object.assign(Q, { days, stocks, indices, version, indexVersion, marketDays });
  };
  Q.bootstrap = async () => {
    const [catalog] = await Promise.all([
      get("strategies"),
      Q.loadMarket().catch(() => Object.assign(Q, { days: [], stocks: [], indices: [], version: null })),
    ]);
    Q.library = catalog.library;
    Q.formulaHelp = catalog.formulaHelp;
    const legacy = Q.read("custom", []);
    if (Array.isArray(legacy) && legacy.length && !Q.read("libraryMigrated", false)) {
      try {
        await Q.changeLibrary("legacy", { items: legacy });
        Q.write("libraryMigrated", true);
      } catch (e) {
        Q.toast("旧版策略已保留，导入失败。" + e.message);
      }
    }
    Q.templates = (kind) => catalog.templates.filter((s) => s.kind === kind);
    Q.strategies = (kind) => {
      const list = [...catalog.builtins, ...Q.library.items].filter((s) => s.kind === kind);
      return list.map((s) => {
        const t = Q.templates(kind).find((item) => item.type === s.type);
        const summary = Q.strategyInfo?.overview(s);
        const description =
          s.description || (kind === "select" ? summary?.[1] : summary?.join(" · ")) || t?.description || "";
        return { ...t, ...s, description, params: { ...t?.params, ...s.params } };
      });
    };
    Q.choose = (kind, id) => {
      Q.state[kind] = id;
      Q.write("strategy." + kind, id);
    };
    {
      const all = Q.strategies("select");
      const saved = Q.read("strategy.select", null);
      let chosen = all.find((s) => s.id === saved)?.id;
      if (!chosen && all.length === 1 && saved === null) chosen = all[0].id;
      Q.state.select = chosen ?? "";
    }
  };
})();
