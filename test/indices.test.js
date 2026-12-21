"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readIndices } = require("../server/indices");
const { mergeIndices } = require("../server/index-import");
const { importIndices } = require("../tools/import-indices");

function fixture(t) {
  const prefix = path.resolve(os.tmpdir(), "quantlab-indices-");
  const root = fs.mkdtempSync(prefix);
  const output = path.join(root, "indices.json");
  const source = path.join(root, "vipdoc", "sh", "lday", "sh000001.day");
  const original = process.env.QUANTLAB_INDICES_FILE;
  t.after(() => {
    if (original == null) delete process.env.QUANTLAB_INDICES_FILE;
    else process.env.QUANTLAB_INDICES_FILE = original;
    if (path.resolve(root).startsWith(prefix)) fs.rmSync(root, { recursive: true });
  });
  process.env.QUANTLAB_INDICES_FILE = output;
  fs.mkdirSync(path.dirname(source), { recursive: true });
  return { root, source, output };
}

const days = ["2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"];

function day(date, close, volume) {
  const b = Buffer.alloc(32);
  [date, 360001, 370002, 350003, close].forEach((v, i) => b.writeUInt32LE(v, i * 4));
  b.writeFloatLE(12345678, 20);
  b.writeUInt32LE(volume, 24);
  b.writeUInt32LE(0x80008000, 28);
  return b;
}

test("index bars keep TDX lots and yuan, respect the calendar and do not span missing days", (t) => {
  const { root, source, output } = fixture(t);
  fs.writeFileSync(
    source,
    Buffer.concat([
      day(20261210, 360004, 1000),
      day(20261214, 361567, 0),
      day(20261215, 362756, 442483357),
      day(20261216, 362214, 413067795),
    ])
  );
  importIndices(root, days, output);
  const market = readIndices();
  assert.equal(readIndices(), market);
  assert.equal(market.indices.length, 1);
  const index = market.indices[0];
  assert.equal(index.code, "SH000001");
  assert.equal(index.volumeUnit, "手");
  assert.deepEqual(
    index.bars.map((bar) => bar.date),
    [days[0], days[2], days[3]]
  );
  assert.equal(index.bars[0].prevClose, null);
  assert.equal(index.bars[1].prevClose, null);
  assert.equal(index.bars[1].volume, null);
  assert.deepEqual(index.bars[2], {
    date: "2026-12-15",
    open: 3600.01,
    high: 3700.02,
    low: 3500.03,
    close: 3627.56,
    prevClose: 3615.67,
    volume: 442483357,
    amount: 12345678,
  });
});

test("a failed import leaves the previous snapshot intact and a replacement invalidates it", (t) => {
  const { root, source, output } = fixture(t);
  fs.writeFileSync(source, day(20261215, 360004, 123));
  importIndices(path.join(root, "vipdoc"), days, output);
  const original = readIndices();
  fs.writeFileSync(source, Buffer.alloc(31));
  assert.throws(() => importIndices(root, days, output), /不完整/);
  assert.equal(readIndices(), original);
  fs.writeFileSync(source, day(20261215, 361005, 456));
  importIndices(root, days, output);
  const next = readIndices();
  assert.notEqual(next.version, original.version);
  assert.equal(next.indices[0].bars[0].close, 3610.05);
});

test("missing or unreadable index data stays separate from the stock snapshot", (t) => {
  const { output } = fixture(t);
  assert.deepEqual(readIndices(), { version: "empty", indices: [] });
  for (const invalid of ["{", "{}", '{"format":1}', '{"format":2}']) {
    fs.writeFileSync(output, invalid);
    assert.deepEqual(readIndices(), { version: "error", error: true, indices: [] });
  }
  fs.writeFileSync(
    output,
    JSON.stringify({
      format: 1,
      SH000001: [["2026-12-10", 20, 19, 10, 25]],
      SZ399001: [["2026-12-10", 20, 22, 18, 21, null, null, null]],
    })
  );
  const { indices } = readIndices();
  assert.deepEqual(
    indices.map((item) => item.code),
    ["SZ399001"]
  );
  assert.equal(indices[0].bars[0].volume, null);
});

test("local file imports preserve other indices and refresh prior closes across additions and corrections", (t) => {
  fixture(t);
  const baseline = Buffer.concat([
    day(20261210, 360004, 100),
    day(20261214, 360005, 200),
    day(20261215, 360006, 300),
  ]);
  const other = { name: "SZ399006.day", data: day(20261211, 360100, 444) };
  const files = ["Sh000001.DaY", "SH000688.day", "sz399001.day"].map((name) => ({ name, data: baseline }));
  assert.equal(mergeIndices([...files, other], days, "empty").imported.length, 4);
  const before = readIndices();
  assert.equal(before.indices[0].bars[1].prevClose, null);

  const correction = {
    name: "sh000001.day",
    data: Buffer.concat([day(20261211, 360101, 400), day(20261214, 360202, 500), day(20261216, 360303, 600)]),
  };
  const summary = mergeIndices([correction], days, before.version);
  assert.deepEqual(summary, { imported: [{ code: "SH000001", name: "上证指数", count: 2 }] });
  const after = readIndices();
  assert.notEqual(after.version, before.version);
  assert.deepEqual(after.indices.slice(1), before.indices.slice(1));
  const bars = after.indices[0].bars;
  assert.deepEqual(
    bars.map((b) => b.date),
    days
  );
  assert.deepEqual(
    bars.map((b) => b.volume),
    [100, 400, 500, 300]
  );
  assert.deepEqual(
    bars.map((b) => b.prevClose),
    [null, 3600.04, 3601.01, 3602.02]
  );
  assert.equal(before.indices[0].bars[1].prevClose, null);
  assert.throws(() => mergeIndices([other], days, before.version), { status: 409 });
  assert.equal(readIndices(), after);
});

test("invalid input cancels the entire batch before writing", (t) => {
  const { output } = fixture(t);
  const one = { name: "sz399001.day", data: day(20261210, 360000, 100) };
  const two = { name: "sh000001.day", data: day(20261211, 360002, 200) };
  mergeIndices([one], days, "empty");
  const { version } = readIndices();
  const previous = fs.readFileSync(output);
  const invalidAmount = day(20261210, 360000, 100);
  invalidAmount.writeFloatLE(NaN, 20);
  const invalid = [
    null,
    [],
    [null],
    [one, one, one, one, one],
    [one, { ...one, name: "SZ399001.DAY" }],
    ...["sz000001.day", "sh000001.day.txt", "../sh000001.day", "SH000001.day\n", undefined].map((name) => [
      { ...one, name },
    ]),
    ...[
      null,
      "data",
      Buffer.alloc(0),
      Buffer.alloc(31),
      day(20261301, 360007, 200),
      day(20261215, 371000, 222),
      day(20261216, 360007, 200),
      invalidAmount,
      Buffer.concat([two.data, one.data]),
      Buffer.concat([one.data, one.data]),
    ].map((data) => [two, { ...one, data }]),
  ];
  for (const files of invalid) assert.throws(() => mergeIndices(files, days, version), { status: 400 });
  for (const dates of [null, [], [...days].reverse(), ["2026-02-30"]])
    assert.throws(() => mergeIndices([two], dates, version), { status: 400 });
  assert.deepEqual(fs.readFileSync(output), previous);
});
