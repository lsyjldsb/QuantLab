"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { builtins, readLibrary, updateLibrary, inspect } = require("../server/library");
const { groupResult, conditionFact } = require("../server/screen");
const { compileFormula } = require("../server/formula");

test("核对触发与选股共用均线判断，缺失的账户条件不当作未命中", () => {
  const bars = Array.from({ length: 61 }, (_, i) => ({ close: i === 60 ? 11 : 10 }));
  const hit = conditionFact({ formula: compileFormula("CROSS(C,MA(C,60))") }, bars);
  assert.equal(hit.met, true);
  assert.match(hit.actual, /前一交易日 10 = 10，当日 11 > 10/);
  const missing = { met: null },
    miss = { met: false };
  assert.equal(groupResult([hit, missing], "all"), null);
  assert.equal(groupResult([hit, missing], "any"), true);
  assert.equal(groupResult([miss, missing], "all"), false);
  assert.equal(groupResult([miss, missing], "any"), null);
  assert.equal(groupResult([], "all"), true);
});

function fixture(t) {
  const prefix = path.resolve(os.tmpdir(), "quantlab-strategies-");
  const root = fs.mkdtempSync(prefix);
  const file = path.join(root, "strategies.json");
  const previous = process.env.QUANTLAB_STRATEGIES_FILE;
  process.env.QUANTLAB_STRATEGIES_FILE = file;
  t.after(() => {
    if (previous === undefined) delete process.env.QUANTLAB_STRATEGIES_FILE;
    else process.env.QUANTLAB_STRATEGIES_FILE = previous;
    if (path.resolve(root).startsWith(prefix)) fs.rmSync(root, { recursive: true });
  });
  const bytes = () => fs.readFileSync(file, "utf8");
  const change = (action, body) => updateLibrary(action, { revision: readLibrary().revision, ...body });
  return { file, bytes, change };
}

const selection = (name, params = {}) => ({ kind: "select", name, type: "macd", params });
const trade = (name, params = {}) => ({
  kind: "trade",
  name,
  type: "equal",
  params: { limit: 5, days: 10, ...params },
});
const risk = (name, params = {}) => ({ kind: "risk", name, type: "cap", params: { maxPct: 70, ...params } });

test("本地文件按次保存，重新启动后能按原 ID 编辑、删除并保留其余策略", (t) => {
  const { file, change, bytes } = fixture(t);
  const initial = readLibrary();
  assert.equal(initial.revision, 0);
  assert.deepEqual(initial.items, []);
  assert.deepEqual(initial.conditions, []);
  assert.equal(fs.existsSync(file), false);

  const saved = change("save", {
    item: { ...selection("  金叉跟踪  "), description: "  收盘后  ", builtin: true, id: "builtin-macd" },
  });
  const [s] = saved.items;
  assert.match(s.id, /^custom-/);
  assert.equal(s.builtin, false);
  assert.equal(s.name, "金叉跟踪");
  assert.equal(s.description, "收盘后");
  assert.equal(saved.revision, 1);
  const state = change("save", { item: risk("限制总仓位") });
  assert.deepEqual(JSON.parse(bytes()), state);
  const reloaded = execFileSync(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify(require('./server/library').readLibrary()))"],
    {
      cwd: path.resolve(__dirname, ".."),
      encoding: "utf8",
      windowsHide: true,
    }
  );
  assert.deepEqual(JSON.parse(reloaded), state);
  const edited = change("save", { id: s.id, item: selection("改名后的金叉", { excludeRisk: true }) });
  assert.equal(edited.items.length, 2);
  const target = edited.items.find((x) => x.id === s.id);
  assert.equal(target.name, "改名后的金叉");
  assert.equal(target.params.excludeRisk, true);
  const left = change("delete", { id: s.id });
  assert.equal(left.revision, 4);
  assert.deepEqual(
    left.items.map((x) => x.name),
    ["限制总仓位"]
  );
  assert.deepEqual(readLibrary(), left);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
});

test("不能改写内置定义，同类名称忽略首尾空格和大小写，跨类别可同名", (t) => {
  const { change, bytes } = fixture(t);
  const [builtin] = builtins;
  const item = selection("MyMACD");
  const [custom] = change("save", { item }).items;
  change("save", { id: custom.id, item });
  change("save", { item: trade("MyMACD") });
  const before = bytes();
  for (const conflict of ["  MYmacd  ", builtin.name]) {
    assert.throws(() => change("save", { item: selection(conflict) }), /名称已存在/);
  }
  assert.throws(() => change("save", { id: custom.id, item: selection(builtin.name) }), /名称已存在/);
  assert.throws(() => change("save", { id: builtin.id, item }), /内置/);
  assert.throws(() => change("save", { id: custom.id, item: risk("跨类别编辑") }), /类别/);
  assert.throws(() => change("delete", { id: builtin.id }), /内置/);
  assert.throws(() => change("delete", { id: "custom-unknown" }), { status: 400 });
  assert.throws(() => change("save", { item: selection("  ") }), /名称/);
  assert.throws(() => change("save", { item: selection("长".repeat(41)) }), /名称/);
  assert.equal(bytes(), before);
});

test("两页读取同一版后，旧请求不能覆盖或删除新版策略、条件", (t) => {
  const { change, bytes } = fixture(t);
  const old = change("save", { item: trade("均分") });
  const id = old.items[0].id;
  const fresh = change("save", { revision: old.revision, id, item: trade("均分", { limit: 8 }) });
  const before = bytes();
  for (const [action, body] of [
    ["save", { id, item: trade("另一页修改") }],
    ["delete", { id }],
    ["save-condition", { item: { name: "冲高", expr: "C>O" } }],
    ["legacy", { items: [] }],
  ])
    assert.throws(() => change(action, { revision: old.revision, ...body }), { status: 409 });
  assert.equal(bytes(), before);
  assert.deepEqual(readLibrary(), fresh);
  assert.equal(change("delete", { id, revision: fresh.revision }).items.length, 0);
});

test("旧版策略按稳定 ID 批量迁移，重名自动区分，重复迁移保留后续修改", (t) => {
  const { change, bytes } = fixture(t);
  const macd = builtins.find((x) => x.type === "macd");
  const items = [
    { ...selection(macd.name), id: "custom-10-20-30-40" },
    { ...selection(macd.name), id: "custom-11-21-31-41" },
    { ...trade("分批"), id: "custom-12-22-32-42" },
    { ...risk("仓位上限"), id: "custom-13-23-33-43" },
    { ...selection("不可信的内置记录"), id: macd.id },
  ];
  const first = change("legacy", { items });
  assert.deepEqual(
    first.items.map((x) => x.id).sort(),
    items
      .slice(0, 4)
      .map((x) => x.id)
      .sort()
  );
  assert.equal(new Set([macd.name, ...first.items.map((x) => x.name)]).size, 5);
  assert.ok(first.items.every((x) => !x.builtin));
  const revised = change("save", { id: items[2].id, item: trade("修改后的分批", { days: 30 }) });
  assert.deepEqual(change("legacy", { items }).items, revised.items);
  const before = bytes();
  assert.throws(() => change("legacy", { items: [null] }), { status: 400 });
  assert.throws(
    () =>
      change("legacy", {
        items: [
          { ...risk("本次新增"), id: "custom-99" },
          { ...risk("仓位超限", { maxPct: 101 }), id: "custom-100" },
        ],
      }),
    { status: 400 }
  );
  assert.equal(bytes(), before);
});

test("文件损坏或格式不支持时拒绝写入，保留原有字节", (t) => {
  const { file, change, bytes } = fixture(t);
  const normal = { format: 1, revision: 1, items: [], conditions: [] };
  for (const raw of [
    '{"items":[',
    "null",
    "[]",
    JSON.stringify({ ...normal, format: 2 }),
    JSON.stringify({ ...normal, conditions: null }),
    JSON.stringify({ ...normal, items: {} }),
    JSON.stringify({ ...normal, revision: "1" }),
    JSON.stringify({ ...normal, revision: -1 }),
    JSON.stringify({ ...normal, items: [null] }),
    JSON.stringify({ ...normal, conditions: [{}] }),
  ]) {
    fs.writeFileSync(file, raw, "utf8");
    assert.ok(readLibrary().error);
    assert.throws(() => change("save", { item: selection("不能覆盖") }), { status: 409 });
    assert.throws(() => change("legacy", { items: [] }), { status: 409 });
    assert.equal(bytes(), raw);
  }
});

test("共用条件可在三类规则间复用，修改与删除源条件不改变已保存策略", (t) => {
  const { change, bytes } = fixture(t);
  const item = { name: "下穿六十日线", expr: "CROSS(MA(C,60),C)" };
  const [condition] = change("save-condition", { item }).conditions;
  assert.equal(condition.kind, "boolean");
  assert.equal(condition.lookback, 61);
  const params = { conditions: [{ sourceId: condition.id, label: condition.name, expr: condition.expr }] };
  const saved = [
    { ...selection("下穿筛选", params), type: "formula" },
    trade("下穿退出", params),
    risk("下穿限仓", params),
  ];
  for (const item of saved) change("save", { item });
  const originals = readLibrary().items;
  assert.equal(originals.length, 3);
  for (const strategy of originals) assert.deepEqual(strategy.params.conditions, params.conditions);
  const before = bytes();
  assert.throws(() => change("save-condition", { item: { ...item, name: "  " + item.name } }), /名称已存在/);
  assert.throws(
    () => change("save-condition", { id: condition.id, item: { ...item, expr: "REF(C,-1)" } }),
    /未来/
  );
  assert.equal(bytes(), before);
  const updated = change("save-condition", {
    id: condition.id,
    item: { ...item, expr: "CROSS(MA(C,30),C)" },
  });
  assert.equal(updated.conditions[0].lookback, 31);
  assert.deepEqual(updated.items, originals);
  const after = change("delete-condition", { id: condition.id });
  assert.deepEqual(after.conditions, []);
  assert.deepEqual(after.items, originals);
});

test("真假信号只用于条件，资金权重、评分因子与排名使用数值公式", (t) => {
  const { change, bytes } = fixture(t);
  const [value] = change("save-condition", {
    item: { name: "成交额均值", expr: "MA(AMOUNT,5)", unit: "元" },
  }).conditions;
  assert.equal(value.kind, "number");
  assert.equal(value.unit, "元");
  change("save", { item: trade("金额加权", { distribution: "weighted", weightExpr: value.expr }) });
  const before = bytes();
  for (const purpose of ["weight", "score", "factor", "ranking"]) {
    assert.throws(() => inspect({ purpose, expr: "C>O" }), /数值/);
    assert.equal(inspect({ purpose, expr: value.expr }).kind, "number");
  }
  assert.throws(() => inspect({ purpose: "condition", expr: value.expr }), /真假/);
  for (const weightExpr of ["C>O", "-1", "零:=2-2;零", ""]) {
    assert.throws(
      () => change("save", { item: trade("错误权重", { distribution: "weighted", weightExpr }) }),
      /资金权重/
    );
  }
  assert.throws(() => change("save", { item: trade("条件格式错误", { conditions: [null] }) }), {
    status: 400,
  });
  assert.throws(
    () => change("save", { item: selection("错误排名", { ranking: "formula", rankExpr: "C>O" }) }),
    /数值/
  );
  assert.throws(
    () =>
      change("save", {
        item: selection("依赖持仓", {
          conditions: [{ label: "持仓盈利", context: "profit", op: ">", value: 10, expr: "C>O" }],
        }),
      }),
    { status: 400 }
  );
  assert.equal(bytes(), before);
});

test("加权评分的各项均为数值，权重范围有效且总和为 100%", (t) => {
  const { change, bytes } = fixture(t);
  function submit(weights, expr = "AMOUNT") {
    const factors = [
      { label: "金额", expr, weight: weights[0] },
      { label: "手数", expr: "VOL", weight: weights[1] },
    ];
    return change("save", {
      item: selection("加权筛选", { scoring: "weighted", ranking: "score", factors }),
    });
  }
  assert.throws(() => submit([50, 50], "C>O"), /数值/);
  for (const weights of [[99, 0], [90, 50], [-1, 101], [100], ["20", 80]]) {
    assert.throws(() => submit(weights), /权重/);
  }
  const result = submit([30.5, 69.5]);
  assert.deepEqual(
    result.items[0].params.factors.map((f) => f.weight),
    [30.5, 69.5]
  );
  const before = bytes();
  for (const weights of [
    [25, 25, 25],
    [50, 25, 25, 25],
    [0, 0, -10, 110],
  ]) {
    assert.throws(
      () => change("save", { item: { ...selection("探底评分", { weights }), type: "bottom" } }),
      /权重/
    );
  }
  assert.equal(bytes(), before);
});
