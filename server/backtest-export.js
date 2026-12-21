"use strict";

const { gzipSync } = require("node:zlib");
const { isMainThread, parentPort, Worker, workerData } = require("node:worker_threads");
const history = require("./backtest-history");

// ZIP with UTF-8 names. Node emits a 10-byte gzip header, a raw DEFLATE
// stream, then the same CRC32 and uncompressed size required by ZIP.
function archive(stamp) {
  const entries = [],
    directory = [];
  const date = new Date(stamp);
  const dos = ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  let offset = 0;
  function add(filename, text) {
    const name = Buffer.from(filename);
    const gzip = gzipSync(text, { level: 3 });
    const data = gzip.subarray(10, -8);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(dos, 12);
    head.writeUInt32LE(gzip.readUInt32LE(gzip.length - 8), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(gzip.readUInt32LE(gzip.length - 4), 22);
    head.writeUInt16LE(name.length, 26);
    entries.push(head, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    head.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += head.length + name.length + data.length;
  }
  function finish() {
    const index = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(directory.length / 2, 8);
    end.writeUInt16LE(directory.length / 2, 10);
    end.writeUInt32LE(index.length, 12);
    end.writeUInt32LE(offset, 16);
    // A pooled Node buffer cannot be transferred from the worker.
    const result = new Uint8Array(offset + index.length + end.length);
    let at = 0;
    for (const part of [...entries, index, end]) {
      result.set(part, at);
      at += part.length;
    }
    return result;
  }
  return { add, finish };
}

function cell(value) {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  let text = String(value);
  // Names, notes and formulas can be supplied by the user. Keep them literal
  // when the exported CSV is opened directly in spreadsheet software.
  if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
function workbook(result) {
  const zip = archive(result.completedAt);
  const sheets = [];
  function sheet(name, header) {
    const lines = [];
    let bytes = 0,
      part = 0;
    const flush = () => {
      if (!lines.length && part) return;
      const file = name + (part ? "_" + (part + 1) : "") + ".csv";
      zip.add(file, "\uFEFF" + header.replaceAll("|", ",") + "\r\n" + lines.join(""));
      lines.length = bytes = 0;
      part++;
    };
    sheets.push(flush);
    return (...fields) => {
      const line = fields.map(cell).join(",") + "\r\n";
      bytes += Buffer.byteLength(line);
      lines.push(line);
      if (lines.length >= 60000 || bytes >= 8 * 1024 * 1024) flush();
    };
  }
  function finish() {
    for (const flush of sheets) flush();
    const {
      id,
      completedAt,
      note,
      config,
      version,
      indexVersion,
      coverage,
      conventions,
      warnings,
      interruption,
    } = result;
    const settings = {
      id,
      paper: result.paper,
      completedAt,
      note,
      config,
      version,
      indexVersion,
      coverage,
      conventions,
      warnings,
      interruption,
    };
    zip.add("运行设置.json", JSON.stringify(settings, null, 2));
    return zip.finish();
  }
  return { sheet, finish };
}

const actions = { buy: "建仓", add: "加仓", sell: "清仓", reduce: "减仓", adjust: "调整仓位" };
const times = { next: "开盘", close: "收盘估算", intraday: "盘中估算" };
const states = { expired: "到期", reduced: "缩减余单", cancelled: "撤销" };
const amount = (v) => (v == null ? "" : Math.abs(v));
const planId = (id) => (id == null ? "" : "单" + id);
const stocks = (list) => list?.join("、");

function conventions(config) {
  const dip = require("./dip-profile").isDip(config.item.params);
  return [
    dip
      ? "期初空仓，首日可用上个交易日的信号。只买第 1 名，不递补，清仓日不换股。期末按收盘价估值。"
      : "期初空仓、无委托。开盘先卖后买，期末按收盘价估值，未完成计划不计成交。",
    "持股天数按收盘持仓去重，胜率按已清仓的完整持仓周期计算。",
    "成交与估值用未复权价，当日新买股数不可当日卖出。停牌、买入触及涨停、卖出触及跌停时不成交。",
    ...(dip
      ? [
          "原版允许跌停开盘买入，涨停不买。按实际开盘价校验上限，买卖各计 0.1% 滑点，另计双向过户费和卖出印花税。",
          "按除权日开盘前计入送转和 80% 现金分红。启用内置大盘暂停规则，未启用连板过滤。",
        ]
      : [
          "分红和送转按每 10 股的权益折算，按除权日开盘前到账估算，不计红利税。无法核实持仓权益时只展示中断前的结果。",
        ]),
    "本地日线的历史名称、退市股票及历史行业归属可能覆盖不完整，选股范围与回测收益可能受到影响。",
    config.lotSize === 100 ? "买入及普通减仓按 100 股取整，清仓可卖余股。" : "按金额估算，允许小数股。",
    config.fees?.enabled
      ? "买卖双向佣金万分之 " +
        config.fees.rate +
        "，同一委托每日最低 " +
        config.fees.minimum +
        " 元。买入预算含费。"
      : "手续费关闭。",
    ...(config.item.params.rules.some((r) => r.enabled && r.time === "close") ? ["含当日收盘估算。"] : []),
    ...(config.item.params.rules.some((r) => r.enabled && r.time === "intraday")
      ? ["盘中成交根据日线估算，开盘已触价的优先，无法判明顺序时止损优先。"]
      : []),
    "同期指数按起始日前一交易日收盘价起算。缺少起点行情时不计算该指数收益。",
  ];
}

function writeSummary(sheet, result) {
  const { config, summary: s, timeline, conventions, coverage, warnings, interruption } = result;
  const { item, selector, risks, fees } = config;
  const row = sheet(
    result.unified ? "01_回测与复盘汇总" : result.paper ? "01_模拟账户汇总" : "01_回测汇总",
    "项目|数值"
  );
  if (result.paper) row(result.unified ? "任务名称" : "账户名称", config.name);
  row("备注", result.note);
  row(result.paper ? "导出时间（UTC）" : "完成时间（UTC）", result.completedAt);
  if (!result.paper) row("回测状态", interruption ? "中断，仅统计已核对区间" : "完成");
  if (interruption) row(interruption.day, interruption.reason);
  row("起始日期", config.day);
  if (!result.paper) row("设定结束日期", config.end);
  row("已核对至", timeline.at(-1).day);
  row("初始资金（元）", config.initial);
  row("期末总资产（元）", s.assets);
  row("区间净收益率（%）", s.returnPct);
  row("账户净盈亏（元）", s.pnl);
  row("累计费用（元）", s.fees ?? 0);
  row("累计分红入账（元）", s.dividends ?? 0);
  row("已平仓胜率（%）", s.winRate ?? "—");
  row("盈利轮数", s.wins);
  row("持平轮数", s.flat);
  row("亏损轮数", s.losses);
  row("未平仓轮数", s.open);
  row("持股天数", s.holdingDays);
  row("交易日数", s.totalDays);
  row("选股策略", selector.name || selector.type);
  row("交易策略", item.name || item.type);
  item.params.rules.forEach((r, i) =>
    row("交易规则 " + (i + 1), r.name + (r.enabled ? "（" + times[r.time] + "）" : "（停用）"))
  );
  if (!risks.length) row("额外风控", "未启用");
  risks.forEach((r, i) => row("风控规则 " + (i + 1), r.name || r.type));
  if (fees?.enabled) {
    row("佣金（万分之几）", fees.rate);
    row("每笔最低佣金（元）", fees.minimum);
  }
  if (result.paper) row("实际覆盖区间", coverage.day + " 至 " + coverage.end);
  else row("行情范围", coverage.day + " 至 " + coverage.end + "，" + coverage.stocks + " 只股票");
  row("行情标识", result.version);
  row("指数标识", result.indexVersion);
  for (const s of conventions) row("计算口径", s);
  for (const w of warnings) row("数据提示", w);
  row("完整定义与参数", "见运行设置.json");
}

function generate(id) {
  const job = history.open(id);
  return buildArchive(job.result, (day) => history.readDay(job, day));
}

// Both ledgers expose the same day statements. Each caller chooses the
// immutable date prefix and the storage source; export never reruns a strategy.
function buildArchive(result, readDay, extraSheets) {
  const { sheet, finish } = workbook(result);
  const { timeline, benchmarks } = result;
  const schedule = (day) => (result.paper && day > result.config.end ? "下一交易日" : day);
  writeSummary(sheet, result);
  const daily = sheet(
    "02_每日资产",
    [
      "交易日",
      "总资产",
      "持仓市值",
      "现金余额",
      "待买预留",
      "可用金额",
      "当日盈亏",
      "累计盈亏",
      "累计收益率（%）",
      "总浮动盈亏",
      "已实现盈亏",
      "累计费用",
      "买入支出",
      "卖出到账",
      "分红入账",
      "新增预留",
      "释放预留",
      "持股数（只）",
      "入选数（只）",
      "成交笔数",
      "日末待执行笔数",
      "原计划买入",
      "限额后买入",
      "获准买入",
      "拟卖出",
      "数据提示",
      ...benchmarks.map((b) => b.name + "累计收益率（%）"),
    ].join("|")
  );
  const positions = sheet(
    "03_每日持仓",
    "交易日|股票代码|股票名称|首次买入日|持有交易日|持股|可卖|待卖预留|成本价|估值价|估值日期|持仓市值|浮动盈亏|浮盈比例（%）|加仓次数|累计买入|本轮预算|是否沿用估值|调整后均价参考"
  );
  const trades = sheet(
    "04_成交明细",
    "成交日|信号日|首次计划执行日|委托编号|股票代码|股票名称|动作|时点|价格|股数|成交额|费用|买入支出或卖出到账|余股|成交后持仓市值|可用金额|总资产|来源规则|触发价|成交原因|计划原因|换股配对" +
      (result.paper ? "|委托单位|原委托|累计成交|成交后余单|释放预留" : "")
  );
  const plans = sheet(
    "05_委托与未成交",
    "记录日|信号日|首次计划执行日|委托编号|股票代码|股票名称|动作|规则|状态|买卖单位|原委托|累计成交|尚余|释放预留|下次执行日|时点|配对股票|处理原因|未成交原因"
  );
  const decisions = sheet(
    "06_交易判断",
    "交易日|股票代码|股票名称|动作|时点|规则|是否触发|原计划金额|限额后金额|获准金额|风控补卖|委托编号|判断与处理原因"
  );
  const reports = sheet(
    "07_风控检查",
    "交易日|规则|状态|当前档位|目标仓位（%）|金额上限|持仓市值|已安排卖出|补卖金额|命中|数据不足|判断依据"
  );
  const effects = sheet(
    "08_风控处理",
    "交易日|规则|股票代码|股票名称|动作|委托编号|处理前金额|处理后金额|原因"
  );
  const equity = sheet(
    "09_分红送转",
    "交易日|股票代码|股票名称|原持股|每10股现金分红（元）|分红入账|每10股送转（股）|新增股数|调整后持股|处理说明"
  );
  const recordExtra = extraSheets?.(sheet);
  for (const [i, t] of timeline.entries()) {
    const day = t.day,
      d = readDay(day);
    const c = d.cashFlow;
    recordExtra?.(d);
    daily(
      day,
      t.assets,
      t.marketValue,
      t.cash,
      t.reserved,
      t.available,
      t.dailyPnl,
      t.pnl,
      t.returnPct,
      t.floating,
      t.realized,
      t.fees ?? d.fees ?? 0,
      c.spent,
      c.proceeds,
      c.dividends ?? 0,
      c.allocated,
      c.released,
      t.positions,
      t.selected,
      t.filled,
      t.planned,
      d.summary.requested,
      d.summary.limited,
      d.summary.allowed,
      d.summary.sell,
      d.warning,
      ...benchmarks.map((b) => b.values[i])
    );
    for (const p of d.positions)
      positions(
        day,
        p.symbol,
        p.name,
        p.firstDay,
        p.days,
        p.shares,
        p.sellable,
        p.reservedShares,
        p.cost == null ? p.averagePrice : p.cost / p.shares,
        p.price,
        p.priceDay,
        p.marketValue,
        p.floating,
        p.profitPct,
        p.addCount,
        p.cumulative,
        p.originalBudget,
        p.missing ? "是" : "否",
        p.averagePrice
      );
    for (const f of d.fills)
      trades(
        day,
        f.signalDay,
        schedule(f.plannedDay),
        planId(f.id),
        f.symbol,
        f.name,
        actions[f.action],
        times[f.time],
        f.price,
        f.shares,
        f.gross ?? f.amount,
        f.fee ?? 0,
        f.amount,
        f.remaining,
        f.marketValue,
        f.available,
        f.assets,
        f.rule,
        f.triggerPrice,
        f.reason,
        f.planReason,
        f.counterpart,
        ...(result.paper
          ? [f.buy ? "元" : "股", f.orderSize, f.orderFilled, f.orderRemaining, f.released]
          : [])
      );
    const order = (p, status, next) =>
      plans(
        day,
        p.signalDay || p.day,
        schedule(p.plannedDay),
        planId(p.id),
        p.symbol,
        p.name,
        actions[p.action],
        p.rule,
        status,
        p.buy ? "元" : "股",
        p.orderSize,
        p.orderFilled,
        p.orderRemaining,
        p.released,
        schedule(next),
        times[p.time],
        p.counterpart,
        p.reason,
        p.lastAttemptReason
      );
    for (const p of d.plans)
      order(
        p,
        !result.paper && i === timeline.length - 1 ? "区间外待执行" : p.conditional ? "等待换出" : "待执行",
        p.when
      );
    for (const p of d.closed) order(p, states[p.status] || "已结束");
    for (const r of d.rows)
      decisions(
        day,
        r.symbol,
        r.name,
        actions[r.action],
        times[r.time],
        r.rule,
        r.trigger ? "是" : r.met === null ? "未知" : "否",
        amount(r.requested),
        amount(r.limited),
        amount(r.allowed),
        r.riskExtra,
        planId(r.orderId),
        r.reason
      );
    for (const r of d.riskReports) {
      reports(
        day,
        r.name,
        r.active == null ? "无法判断" : r.active ? "已生效" : "未触发",
        r.band,
        r.pct,
        r.limit,
        r.before,
        r.covered,
        r.sell,
        stocks(r.hits),
        stocks(r.unknown),
        r.detail
      );
      for (const e of r.effects ?? [])
        effects(
          day,
          r.name,
          e.symbol,
          e.name,
          actions[e.action],
          planId(e.orderId),
          e.before,
          e.after,
          e.reason
        );
    }
    for (const e of d.equity || [])
      equity(day, e.symbol, e.name, e.beforeShares, e.dividend, e.cash, e.bonus, e.added, e.shares, e.reason);
  }
  return finish();
}

// Reading and decompressing several years of daily decisions must not block
// the local HTTP event loop or require the original market/library files.
if (!isMainThread && workerData?.exportId) {
  const output = generate(workerData.exportId);
  parentPort.postMessage(output, [output.buffer]);
}
module.exports = function download(id) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { exportId: id } });
    const fail = (cause) =>
      reject(Object.assign(Error("导出失败，请检查历史记录是否完整", { cause }), { status: 422 }));
    worker.once("message", (data) => resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength)));
    worker.once("error", fail);
    worker.once("exit", fail);
  });
};
module.exports.buildArchive = buildArchive;
module.exports.conventions = conventions;
