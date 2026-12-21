"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { deflateRawSync } = require("node:zlib");
const { serialize } = require("node:v8");
const { readMarket } = require("./quotes");
const { readIndices } = require("./indices");
const { paperRunner } = require("./backtest");
const store = require("./paper-store");

const pack = (bytes) => Uint8Array.from(deflateRawSync(bytes, { level: 2 }));
const { record, dates, version, indexVersion } = workerData;
const market = readMarket();
const indices = readIndices();
if (market.version !== version || indices.version !== indexVersion)
  throw Error("行情已更新，请刷新后重新推进");
const sessions = new Set(market.days);
const gap = indices.indices
  .flatMap((s) => s.bars.map((b) => b.date))
  .filter((d) => d >= record.config.day && d <= dates.at(-1) && !sessions.has(d))
  .sort()[0];

const previous = store.resume(record, market);
let proof = previous ? previous.proof : market.dailyDigests();
const replay =
  workerData.replayId && require("./paper-replay").replay(workerData.replayId, market, record.config);
const baseDay = market.days[market.days.indexOf(record.config.day) - 1] || null;
const runner = paperRunner(replay?.source || market, record.config, previous?.checkpoint, dates.at(-1));
const unfilled = new Set();
const totals = { buys: 0, sells: 0, fees: 0, dividends: 0, equityCount: 0, unfilled: 0, pending: 0 };
const cents = (n) => Math.round(n * 100);
function count(detail) {
  const filled = new Set();
  for (const fill of detail.fills) {
    filled.add(fill.id);
    totals[fill.buy ? "buys" : "sells"]++;
    totals.fees = (cents(totals.fees) + cents(fill.fee || 0)) / 100;
  }
  // Rounding a filled buy to a whole lot can release a small remainder.
  // Count only deferred or unsuccessful orders, once per order in this batch.
  for (const p of detail.plans) if (p.lastAttemptDay === detail.day) unfilled.add(p.id);
  for (const c of detail.closed) {
    if (!filled.has(c.id) && ["expired", "cancelled"].includes(c.status)) unfilled.add(c.id);
  }
  totals.unfilled = unfilled.size;
  totals.pending = detail.plans.length;
  totals.equityCount += detail.equity.length;
  totals.dividends = (cents(totals.dividends) + cents(detail.cashFlow.dividends || 0)) / 100;
}

// Wait for each commit before advancing the clock. A slow disk can never
// build up a queue of uncommitted days ahead of a cancellation request.
let cursor = 0;
function settle() {
  const day = dates[cursor++];
  if (gap && day > gap) throw Error(gap + " 有指数行情，但缺少个股日线。请补齐后继续。");
  if (!market.stocks.some((s) => market.bars(s, day, 1).at(-1)?.date === day))
    throw Error(day + " 个股日线整日缺失。请补齐后继续。");
  const { detail, summary, checkpoint } = runner.next();
  if (detail.day !== day || checkpoint.day !== day) throw Error("日结与交易日历不一致，已停止推进");
  store.verify(detail, summary, checkpoint);
  const json = JSON.stringify({ detail, summary, baseDay, version });
  if (replay) replay.verify(json);
  const data = pack(json);
  const state = pack(serialize(checkpoint));
  count(detail);
  // A pre-upgrade server can launch this worker before its next restart.
  if (cursor < dates.length) {
    if (workerData.waitForCommit) parentPort.once("message", settle);
    else setImmediate(settle);
  }
  parentPort.postMessage({ day, detail: data, checkpoint: state, version, proof, totals }, [
    data.buffer,
    state.buffer,
  ]);
  proof = undefined;
}
settle();
