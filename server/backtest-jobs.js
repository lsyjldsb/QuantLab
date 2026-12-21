"use strict";
const { randomUUID } = require("node:crypto");
const { Worker, isMainThread, workerData, parentPort } = require("node:worker_threads");
const { deflateRawSync, inflateRawSync } = require("node:zlib");
const { serialize, deserialize } = require("node:v8");
const { readMarket } = require("./quotes");
const { readIndices } = require("./indices");
const { settings, backtest } = require("./backtest");
const { orderChanges, indexOrders } = require("./backtest-orders");
const history = require("./backtest-history");
const { readDay } = history;

// Keep only the latest screen in memory. The copied projection contains
// membership, scores and missing data, never portfolio or rule state.
const maxScreenBytes = 32 * 1024 * 1024;
let recentScreen;

// Keep the HTTP server responsive during long runs. The worker streams
// compressed, immutable days, never a live reference to the trading account.
if (!isMainThread && workerData?.backtest) {
  const { config, version, indexVersion, selections } = workerData;
  const market = { ...readMarket() },
    indices = readIndices();
  if (market.version !== version || indices.version !== indexVersion)
    throw Error("行情已更新，请刷新页面重试");
  let slots = maxScreenBytes,
    reused = 0;
  for (const data of selections.values()) slots -= data.byteLength;
  market.readSelection = (day) => {
    const data = selections.get(day);
    if (!data) return;
    if (day >= config.day && day <= config.end) reused++;
    return deserialize(inflateRawSync(data));
  };
  market.saveSelection = (day, selection) => {
    if (slots <= 0 || day < config.day || day > config.end) return;
    const bytes = deflateRawSync(serialize(selection), { level: 1 });
    slots -= bytes.length;
    if (slots < 0) return;
    const data = new Uint8Array(new SharedArrayBuffer(bytes.length));
    data.set(bytes);
    selections.set(day, data);
  };
  const result = backtest(market, config, indices.indices, (detail) => {
    const data = deflateRawSync(JSON.stringify(detail), { level: 1 });
    const packed = Uint8Array.from(data);
    parentPort.postMessage({ day: detail.day, data: packed, changes: orderChanges(detail) }, [packed.buffer]);
  });
  result.coverage = {
    day: market.days[0],
    end: market.days.at(-1),
    stocks: market.stocks.length,
    indices: indices.indices.map(({ code, name, bars }) => ({
      code,
      name,
      day: bars[0]?.date,
      end: bars.at(-1)?.date,
    })),
  };
  result.conventions = require("./backtest-export").conventions(config);
  parentPort.postMessage({ result, selections, reused });
}

const jobs = new Map();
function fail(message, status = 400) {
  throw Object.assign(Error(message), { status });
}
function prune() {
  // Discard only the RAM cache. Completed records are reopened on demand.
  const recent = [...jobs].filter(([, j]) => j.status === "done");
  const other = [...jobs].filter(([, j]) => j.status !== "done" && !j.worker);
  for (const [key] of [...recent.slice(0, -3), ...other.slice(0, -4)]) jobs.delete(key);
}

function lookup(id) {
  if (jobs.has(id)) return jobs.get(id);
  const job = history.open(id);
  jobs.set(id, job);
  prune();
  return job;
}
function getJob(id) {
  const job = lookup(id);
  if (job.status !== "done") fail("本次回测尚未完成", 409);
  return job;
}

function start(input) {
  const source = readMarket();
  const version = source.version,
    indexVersion = readIndices().version;
  if (
    (input.version && input.version !== version) ||
    (input.indexVersion && input.indexVersion !== indexVersion)
  )
    fail("本地行情已更新，请刷新后再开始回测", 409);
  let config;
  try {
    config = settings(source, input);
  } catch (e) {
    fail(e.message);
  }
  if ([...jobs.values()].filter((j) => j.worker).length >= 2)
    fail("本机已有两个回测在运行，请先完成或取消其中一个", 409);
  const id = randomUUID();
  const total = source.days.indexOf(config.end) - source.days.indexOf(config.day) + 1;
  const key = JSON.stringify([version, config.selector]);
  const selections =
    recentScreen?.key === key
      ? new Map([...recentScreen.selections].filter(([day]) => day >= config.day && day <= config.end))
      : new Map();
  let draft, worker;
  try {
    draft = history.begin(id);
    worker = new Worker(__filename, {
      workerData: { backtest: true, config, version, indexVersion, selections },
    });
  } catch {
    draft?.discard();
    fail("回测启动失败，请检查本地回测目录是否可写", 500);
  }
  const job = { worker, days: draft.days, orders: indexOrders(), status: "running", total };
  jobs.set(id, job);
  function finish(status, message) {
    if (!job.worker) return;
    job.worker = null;
    job.cancel = null;
    job.status = status;
    job.message = message;
    if (status !== "done") {
      job.days.clear();
      job.orders = null;
      try {
        draft.discard();
      } catch {
        job.message = "无法清理临时回测文件，请检查回测目录";
      }
    }
    prune();
  }
  job.cancel = () => {
    if (!job.worker) return;
    finish("cancelled");
    worker.terminate();
  };
  worker.on("message", ({ day, data, changes, result, selections, reused }) => {
    if (!job.worker) return;
    try {
      if (result) {
        const record = {
          ...result,
          id,
          version,
          indexVersion,
          orderCount: job.orders.size,
          completedAt: new Date().toISOString(),
          note: "",
        };
        job.dir = draft.commit(record);
        recentScreen = { key, selections };
        job.reused = reused;
        job.result = record;
        job.total = job.days.size;
        finish("done");
      } else {
        draft.append(day, data, changes);
        job.day = day;
        job.orders.add(day, changes);
      }
    } catch {
      finish("failed", "回测记录未能保存，请检查本地磁盘空间和写入权限");
      worker.terminate();
    }
  });
  worker.once("error", (e) => finish("failed", e.message || "回测进程异常，请核对设置后重试"));
  worker.once("exit", () => finish("failed", "本次回测意外中止，请缩短区间后重试"));
  return { id, total };
}

function updateCache(labels) {
  const job = jobs.get(labels.id);
  if (job?.result) job.result = { ...job.result, ...labels };
  return labels;
}

function rename(id, name, note) {
  return updateCache(history.rename(id, name, note));
}

function route(path, params, body) {
  if (path === "/api/backtest" && body) return start(body);
  if (path === "/api/backtest/history") return history.list(params.get("q"));
  const id = body?.id ?? params?.get("id");
  if (path === "/api/backtest/delete" && body) {
    const result = history.remove(id);
    jobs.delete(id);
    return result;
  }
  if (path === "/api/backtest/note" && body) return updateCache(history.setNote(id, body.note));
  const job = lookup(id);
  if (path === "/api/backtest/cancel" && body) {
    job.cancel?.();
    return { status: job.status };
  }
  if (path === "/api/backtest/status")
    return {
      status: job.status,
      completed: job.days.size,
      reused: job.reused,
      total: job.total,
      day: job.day,
      message: job.message,
      result: job.result,
    };
  if (job.status !== "done") fail("本次回测尚未完成", 409);
  if (path === "/api/backtest/export") return require("./backtest-export")(id);
  const read = (date) => readDay(job, date);
  if (path === "/api/backtest/day") return read(params.get("date"));
  if (path === "/api/backtest/orders") return job.orders.list(params);
  if (path === "/api/backtest/order") return job.orders.trace(params.get("orderId"), read);
  fail("接口不存在", 404);
}
module.exports = Object.assign(route, { getJob, readDay, rename });
