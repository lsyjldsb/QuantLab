"use strict";
const { Worker } = require("node:worker_threads");
const { randomUUID } = require("node:crypto");
const { settings } = require("./backtest");
const { readMarket } = require("./quotes");
const { readIndices } = require("./indices");
const store = require("./paper-store");

function fail(message, status = 400) {
  throw Object.assign(Error(message), { status });
}

function identity(body) {
  if (typeof body?.name !== "string" || !body.name.trim() || body.name.trim().length > 40)
    fail("请填写 1 至 40 个字的账户名称");
  const note = body.note ?? "";
  if (typeof note !== "string" || note.length > 200) fail("账户备注最多 200 个字");
  return { name: body.name.trim(), note: note.trim() };
}

function accountSettings(market, body) {
  const labels = identity(body);
  try {
    return { ...labels, ...settings(market, body) };
  } catch (e) {
    fail(e.message);
  }
}

// A worker is bound to its account generation, never to the account last
// selected in the browser. Replacement aliases are only for polling status.
const jobs = new Map();
const replaced = new Map();
let foregroundReplay;
const asOf = (record) => record?.dates.at(-1) || null;
function uniqueName(name, ownId) {
  const same = (s) => s?.toLowerCase() === name.toLowerCase();
  if (
    store.catalog().accounts.some((r) => r.id !== ownId && same(r.config.name)) ||
    [...jobs.values()].some((j) => j.task.accountId !== ownId && j.stop && same(j.name))
  )
    fail("已有同名任务，请换一个名称", 409);
}

function jobFor(record) {
  const task = jobs.get(record.id)?.task ?? record.receipt;
  if (task) return { ...task };
  // A target without a live worker or a receipt means the process stopped
  // between two atomic closes. The last complete day is still resumable.
  if (record.target)
    return {
      id: record.batch,
      accountId: record.id,
      status: "stopped",
      target: record.target,
      message: "上次计算中断，可从最后一个完整交易日继续。",
    };
  return null;
}

function status(id) {
  const index = store.catalog();
  let key = id ?? foregroundReplay ?? index.selected;
  while (replaced.has(key)) key = replaced.get(key);
  const waiting = jobs.get(key)?.task.replay;
  const account = waiting
    ? null
    : (index.accounts.find((r) => r.id === key) ??
      index.accounts.find((r) => r.id === index.selected) ??
      null);
  const job = waiting ? jobs.get(key).task : account ? jobFor(account) : null;
  const accounts = index.accounts.map((r) => ({
    id: r.id,
    name: r.config.name,
    note: r.config.note,
    asOf: asOf(r),
    day: r.config.day,
    initial: r.config.initial,
    selector: r.config.selector?.name,
    trade: r.config.item?.name,
    target: r.target,
    running: !!jobs.get(r.id)?.stop,
  }));
  const replays = [...jobs.values()]
    .filter((j) => j.task.replay && j.stop)
    .map(({ name, task }) => ({ id: task.accountId, name, job: task }));
  return { account, job, accounts, replays };
}

function replaceGeneration(oldId, id) {
  jobs.delete(oldId);
  replaced.set(oldId, id);
  if (replaced.size > 128) replaced.delete(replaced.keys().next().value);
}

function launch(current, record, market, dates, { replace = false, replayId } = {}) {
  const target = dates.at(-1);
  const indexVersion = readIndices().version;
  const id = randomUUID();
  const accountId = replace ? current.id : record.id;
  const fresh = current?.id !== record.id;
  record = { ...record, target, batch: id, receipt: undefined };
  let worker;
  try {
    worker = new Worker(require.resolve("./paper-worker"), {
      workerData: { record, dates, version: market.version, indexVersion, waitForCommit: true, replayId },
    });
    if (!replace && !replayId) {
      store.publish(record, current ? { replaceId: current.id } : { create: true });
      if (fresh && current) {
        replaceGeneration(current.id, record.id);
        store.discard(current);
      }
    }
  } catch {
    if (worker) {
      worker.once("error", () => {});
      worker.terminate();
    }
    if (fresh) store.discard(record);
    fail("无法启动计算，请检查本地任务目录和磁盘空间", 500);
  }
  if (fresh && !replace) foregroundReplay = replayId ? accountId : undefined;
  const task = {
    id,
    accountId,
    replay: !!replayId,
    status: "running",
    replace,
    target,
    completed: 0,
    total: dates.length,
    processing: dates[0],
    buys: 0,
    sells: 0,
    fees: 0,
    dividends: 0,
    equityCount: 0,
    unfilled: 0,
    pending: 0,
  };
  const entry = { task, name: record.config.name, stop: () => finish("stopped") };
  jobs.set(accountId, entry);
  function ownsAccount() {
    if (jobs.get(accountId) !== entry) return false;
    const live = store.active(accountId);
    if (replayId) return !live;
    const source = replace ? current : record;
    return live?.id === source.id && live.batch === source.batch && asOf(live) === asOf(source);
  }
  function finish(state, message) {
    if (task.status !== "running") return;
    task.status = state;
    task.message = message;
    entry.stop = null;
    if (foregroundReplay === accountId) foregroundReplay = undefined;
    if (state === "done") jobs.delete(accountId);
    if (state !== "done") {
      worker.terminate();
      if (replace || replayId) store.discard(record);
      else {
        try {
          if (ownsAccount()) store.publish({ ...record, receipt: task }, { replaceId: accountId });
        } catch {
          // A disk failure may prevent saving the notice. The previous
          // manifest already contains the target and last successful date.
        }
      }
      // Keep a few unpublished results available to in-flight pollers.
      const abandoned = [...jobs.values()].filter((j) => j.task.replay && !j.stop);
      for (const j of abandoned.slice(0, -16)) jobs.delete(j.task.accountId);
    }
  }
  worker.on("message", (row) => {
    if (task.status !== "running") return;
    try {
      if (dates[task.completed] !== row.day) throw Error("非法日结顺序");
      const last = row.day === target;
      if (!ownsAccount()) return finish("failed", "任务已由其他窗口更新，请刷新后再继续");
      const next = {
        ...task,
        ...row.totals,
        completed: task.completed + 1,
        processing: dates[task.completed + 1],
      };
      const receipt = last ? { ...next, accountId: record.id, status: "done" } : undefined;
      const publication = replayId
        ? { create: true, selectNew: foregroundReplay === accountId }
        : { replaceId: accountId };
      record = store.saveDay(record, row, target, !(replace || replayId) || last, receipt, publication);
      Object.assign(task, next);
      if (last) {
        finish("done");
        if (replace) {
          replaceGeneration(current.id, record.id);
          store.discard(current);
        }
      } else worker.postMessage("next");
    } catch {
      finish("failed", row.day + " 日结保存失败，请检查本地磁盘空间和写入权限");
    }
  });
  worker.once("error", (e) => {
    const reason = e.code ? "行情或日结文件无法读取，请检查本地数据" : e.message;
    finish("failed", /^\d{4}-\d{2}-\d{2}/.test(reason) ? reason : task.processing + " " + reason);
  });
  worker.once("exit", () => finish("failed", "计算意外中断，可从最后完整交易日继续"));
  return status(accountId);
}

function route(path, params, body) {
  if (path === "/api/paper" && !body) return status(params.get("id"));
  if (path === "/api/paper/day" && !body) {
    const current = store.active(params.get("id"));
    if (!current || params.get("id") !== current.id) fail("当前账户已变化，请刷新", 409);
    return store.readDay(current, params.get("date"));
  }
  if (!body) fail("接口不存在", 404);
  if (path === "/api/paper/stop") {
    const entry = [...jobs.values()].find((j) => j.task.id === body.job);
    if (entry && (!body.id || body.id === entry.task.accountId)) entry.stop?.();
    return status(body.id ?? entry?.task.accountId);
  }
  if (path === "/api/paper/select") {
    const entry = jobs.get(body.id);
    if (entry?.task.replay && entry.stop) foregroundReplay = body.id;
    else {
      if (!body.id || !store.active(body.id)) fail("账户已变化，请刷新后再选择", 409);
      try {
        store.select(body.id);
      } catch {
        fail("账户切换未能保存，请检查本地磁盘空间和写入权限", 500);
      }
      foregroundReplay = undefined;
    }
    return status(body.id);
  }
  const starting = path === "/api/paper/start";
  const creating = starting && (body.create === true || body.unified === true);
  const current = creating ? null : store.active(body.id);
  if (!creating && (body.id ?? null) !== (current?.id ?? null)) fail("账户已变化，请刷新后再操作", 409);
  const entry = jobs.get(current?.id);
  const advancing = path === "/api/paper/advance";
  if (advancing && current?.dates.includes(body.target)) return status(current.id);
  if (entry?.stop) {
    if (advancing && !entry.task.replace && body.target === entry.task.target) return status(current.id);
    fail("任务正在计算，请等待本次完成", 409);
  }
  if ((body.asOf ?? null) !== asOf(current)) fail("账户进度已变化，请刷新后再操作", 409);

  // An older tab can still post the former account reset/replacement
  // commands. A saved interval may only be extended, copied or deleted.
  if (current?.unified && (starting || path === "/api/paper/reset"))
    fail("已有回测不能复位。如需修改设置，请复制参数新建任务。", 409);

  if (path === "/api/paper/delete") {
    if (!current || body.confirm !== true) fail("请先确认删除此模拟账户");
    try {
      store.remove(current.id);
    } catch {
      fail("删除未能保存，请检查本地磁盘空间和写入权限", 500);
    }
    jobs.delete(current.id);
    return status();
  }
  if (path === "/api/paper/rename") {
    if (!current) fail("请先建立模拟账户");
    const labels = identity({
      name: body.name ?? current.config.name,
      note: body.note ?? current.config.note,
    });
    uniqueName(labels.name, current.id);
    try {
      const renamed = { ...current, config: { ...current.config, ...labels } };
      if (renamed.unified) renamed.updatedAt = new Date().toISOString();
      store.publish(renamed, { replaceId: current.id });
    } catch {
      fail("修改未能保存，请检查本地磁盘空间和写入权限", 500);
    }
    return status(current.id);
  }
  if (path === "/api/paper/reset") {
    if (!current || body.confirm !== true) fail("请先确认复位当前账户");
    const config = { ...current.config, end: current.config.day, requestedEnd: current.config.day };
    const reset = store.begin(config);
    try {
      store.publish(reset, { replaceId: current.id });
    } catch {
      store.discard(reset);
      fail("复位未能保存，原账户已保留。请检查本地磁盘空间和写入权限", 500);
    }
    replaceGeneration(current.id, reset.id);
    store.discard(current);
    return status(reset.id);
  }
  const market = readMarket();
  if (body.version && body.version !== market.version) fail("行情已更新，请刷新后再计算", 409);
  if (starting) {
    const replace = !!current?.dates.length;
    if (replace && body.confirm !== true) fail("请先确认复位并重新计算");
    const fromBacktest = body.fromBacktest != null || body.mode != null;
    const input = fromBacktest ? require("./paper-replay").sourceConfig(market, body) : body.config;
    const config = accountSettings(market, input);
    uniqueName(config.name, current?.id);
    const dates = market.days.slice(market.days.indexOf(config.day), market.days.indexOf(config.end) + 1);
    const record = store.begin(config, { unified: body.unified === true });
    if (record.unified) record.stockCount = market.stocks.length;
    if (fromBacktest) record.source = { id: body.fromBacktest, mode: body.mode };
    return launch(current, record, market, dates, {
      replace,
      replayId: body.mode === "replay" ? body.fromBacktest : undefined,
    });
  }
  if (advancing) {
    if (!current) fail("请先建立模拟账户");
    const start = asOf(current) || current.config.day;
    if (!market.days.includes(start)) fail("本地行情缺少账户日期，请核对数据后再继续");
    if (!market.days.includes(body.target) || body.target < start) fail("请选择可推进的交易日");
    const dates = market.days.slice(
      market.days.indexOf(start) + (current.dates.length ? 1 : 0),
      market.days.indexOf(body.target) + 1
    );
    return launch(current, current, market, dates);
  }
  fail("接口不存在", 404);
}
module.exports = route;
module.exports.jobFor = jobFor;
