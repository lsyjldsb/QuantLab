"use strict";

const { Worker, isMainThread, parentPort } = require("node:worker_threads");

// 把全市场计算放到单独的工作线程，切换个股、重新选策略时页面仍可响应。
// 同一份行情、交易日和规则下的并发请求共用结果，缓存大小有上限。
if (isMainThread) {
  const inFlight = new Map();
  let worker;
  function start() {
    const current = new Worker(__filename);
    current.on("message", ({ key, result, error }) => {
      const job = inFlight.get(key);
      if (!job) return;
      inFlight.delete(key);
      if (!inFlight.size) current.unref();
      if (error) job.reject(Error(error));
      else job.resolve(result);
    });
    current.on("error", (error) => console.error(error));
    current.on("exit", () => {
      worker = null;
      for (const job of inFlight.values()) job.reject(Error("选股服务已中断，请重试"));
      inFlight.clear();
    });
    return current;
  }

  module.exports = (query) => {
    const key = JSON.stringify(query);
    if (inFlight.has(key)) return inFlight.get(key).promise;
    if (inFlight.size >= 12) throw Error("正在处理其他选股任务，请稍后重试");
    worker ??= start();
    worker.ref();
    const job = {};
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    inFlight.set(key, job);
    worker.postMessage({ key, query });
    return job.promise;
  };
} else {
  const { readMarket } = require("./quotes");
  const { screen } = require("./screen");
  const cache = new Map();
  parentPort.on("message", ({ key, query }) => {
    try {
      const market = readMarket();
      if (query.version !== market.version) throw Error("本地行情刚刚更新，请重试");
      let result = cache.get(key);
      if (!result) {
        result = query.preview
          ? require("./trade-preview").preview(market, query.preview)
          : screen(market, query, query.day);
        if (cache.size >= 8) cache.delete(cache.keys().next().value);
        cache.set(key, result);
      }
      parentPort.postMessage({ key, result });
    } catch (error) {
      parentPort.postMessage({ key, error: error.message });
    }
  });
}
