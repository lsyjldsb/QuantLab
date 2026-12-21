"use strict";

// The local TDX subset has its own grammar. All tokens resolve to the closed
// set of fields and operations below, never to JS names or user callbacks.
const formulaHelp = [
  "日线字段　O / OPEN、H / HIGH、L / LOW、C / CLOSE。V / VOL 按手，AMOUNT 按元。",
  "写法　可用中文变量和 {注释}。用 := 赋值，以分号分隔，最后写一条表达式或 XG: 表达式。",
  "运算　+ − * /、= <> > >= < <=、AND、OR、NOT、IF(条件, 成立值, 否则值)、ABS、MAX、MIN。",
  "常用函数　MA、EMA、REF、CROSS、HHV、LLV、SUM、COUNT、EVERY、EXIST。周期为 1 至 2000 的固定整数，REF 可取 0。",
  "按有效日线向前计算，EMA 从首个有效值递推。上穿要求上日不高于、当日高于。缺值、除零或历史不足时可能无法判断。",
  "示例　均线:=MA(C,60); XG:CROSS(C,均线);",
];
const fields = new Map(
  Object.entries({
    OPEN: "open",
    O: "open",
    HIGH: "high",
    H: "high",
    LOW: "low",
    L: "low",
    CLOSE: "close",
    C: "close",
    V: "volume",
    VOL: "volume",
    VOLUME: "volume",
    AMOUNT: "amount",
  })
);
const future = new Set([
  "REFX",
  "REFXV",
  "BACKSET",
  "ZIG",
  "ZIGA",
  "TROUGH",
  "TROUGHBARS",
  "PEAK",
  "PEAKBARS",
  "DRAWLINE",
  "DCLOSE",
  "DOPEN",
  "DHIGH",
  "DLOW",
  "CURRBARSCOUNT",
  "ISLASTBAR",
  "BARSNEXT",
]);
const ranks = new Map(
  Object.entries({
    OR: 1,
    AND: 2,
    "=": 3,
    "<>": 3,
    ">": 3,
    "<": 3,
    ">=": 3,
    "<=": 3,
    "+": 4,
    "-": 4,
    "*": 5,
    "/": 5,
  })
);
const aliases = new Map(
  Object.entries({
    "==": "=",
    "!=": "<>",
    "&&": "AND",
    "||": "OR",
    "!": "NOT",
    "≥": ">=",
    "≤": "<=",
    "≠": "<>",
    "−": "-",
  })
);
const periods = new Set(["MA", "EMA", "REF", "HHV", "LLV", "SUM", "COUNT", "EVERY", "EXIST"]);
const arity = new Map(Object.entries({ CROSS: 2, MAX: 2, MIN: 2, ABS: 1, IF: 3 }));

function tokenize(text, fail) {
  // Full-width punctuation is common when typing in a Chinese input method.
  const src = text.replace(/[！％＆（）＊＋，－．／：；＜＝＞｛｜｝]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0)
  );
  const re =
    /\s+|\{[^{}]*\}|(?:\d+(?:\.\d*)?|\.\d+)|[\p{L}_][\p{L}\p{N}_]*|:=|>=|<=|<>|!=|==|&&|\|\||[=<>!(),:;+\-*/≥≤≠−]/uy;
  const tokens = [];
  for (let i = 0; i < src.length; ) {
    re.lastIndex = i;
    const token = re.exec(src)?.[0];
    if (!token) fail(i, src[i] === "{" ? "注释缺少右花括号或存在嵌套" : "无法识别字符 “" + src[i] + "”");
    const offset = i;
    i += token.length;
    if (/^[\s{]/.test(token)) continue;
    if (tokens.length >= 768) fail(offset, "公式过长，请拆分计算步骤");
    const symbol = aliases.get(token) ?? token.toUpperCase();
    if (future.has(symbol)) fail(offset, symbol + " 涉及未来数据，不能用于历史选股");
    tokens.push({ symbol, offset, id: /^[\p{L}_]/u.test(token) });
  }
  tokens.push({ symbol: "", offset: src.length });
  return tokens;
}

function parse(tokens, fail) {
  let cursor = 0;
  const here = () => tokens[cursor];
  const match = (s) => {
    if (here().symbol !== s) return false;
    cursor++;
    return true;
  };
  const expect = (s) => {
    if (!match(s)) fail(here().offset, "这里需要 “" + s + "”");
  };
  function expression(depth, min = 1) {
    const { symbol, offset, id } = here();
    if (depth > 40) fail(offset, "公式嵌套过深");
    let node;
    if (match("(")) {
      node = expression(depth + 1);
      expect(")");
    } else if (match("NOT") || match("+") || match("-")) {
      node = { op: symbol === "NOT" ? symbol : "u" + symbol, offset, args: [expression(depth + 1, 6)] };
    } else if (id && symbol !== "AND" && symbol !== "OR") {
      cursor++;
      if (match("(")) {
        const size = periods.has(symbol) ? 2 : arity.get(symbol);
        if (!size) fail(offset, "不支持函数 " + symbol);
        const args = [];
        if (!match(")")) {
          do {
            args.push(expression(depth + 1));
          } while (match(","));
          expect(")");
        }
        if (args.length !== size) fail(offset, symbol + " 需要 " + size + " 个参数");
        node = { op: symbol, offset, args };
      } else node = { op: "name", name: symbol, offset };
    } else if (/^[.0-9]/.test(symbol)) {
      cursor++;
      if (!Number.isFinite(Number(symbol))) fail(offset, "数字超出范围");
      node = { op: "literal", value: Number(symbol), offset };
    } else fail(offset, "这里需要指标、数值或条件");
    while ((ranks.get(here().symbol) || 0) >= min) {
      const op = tokens[cursor++];
      const right = expression(depth + 1, ranks.get(op.symbol) + 1);
      node = { op: op.symbol, offset: op.offset, args: [node, right] };
    }
    return node;
  }

  const declarations = new Map();
  let output;
  while (here().symbol) {
    const token = here();
    if (output) fail(token.offset, "只允许一个输出，请用 := 定义中间变量");
    const assign = token.id && tokens[cursor + 1].symbol === ":=";
    const label = token.id && tokens[cursor + 1].symbol === ":";
    if (assign || label) {
      if (declarations.has(token.symbol)) fail(token.offset, "变量重复定义 " + token.symbol);
      if (fields.has(token.symbol) || ranks.has(token.symbol) || token.symbol === "NOT")
        fail(token.offset, "不能用保留名称 " + token.symbol + " 定义变量");
      cursor += 2;
    }
    const expr = expression(0);
    if (assign || label) declarations.set(token.symbol, expr);
    if (!assign) output = expr;
    if (here().symbol) expect(";");
  }
  if (!output) fail(here().offset, "缺少输出，请在最后写出选股条件或指标值");
  return { declarations, output };
}

const unknown = NaN;
// Small rounding differences in rolling sums should not create crossings.
const equal = (a, b) => Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
const greater = (a, b) => a > b && !equal(a, b);
function scalar(op, a, b, c) {
  if (op === "IF") return Number.isNaN(a) ? unknown : a ? b : c;
  if (op === "AND" && (a === 0 || b === 0)) return 0;
  if (op === "OR" && (a === 1 || b === 1)) return 1;
  if (Number.isNaN(a) || Number.isNaN(b)) return unknown;
  switch (op) {
    case "AND":
      return 1;
    case "OR":
      return 0;
    case "NOT":
      return 1 - a;
    case "u+":
      return a;
    case "u-":
      return -a;
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? unknown : a / b;
    case "ABS":
      return Math.abs(a);
    case "MAX":
      return Math.max(a, b);
    case "MIN":
      return Math.min(a, b);
    case "=":
      return Number(equal(a, b));
    case "<>":
      return Number(!equal(a, b));
    case ">":
      return Number(greater(a, b));
    case "<":
      return Number(greater(b, a));
    case ">=":
      return Number(!greater(b, a));
    case "<=":
      return Number(!greater(a, b));
    default:
      throw Error("不支持的运算");
  }
}

function planFor(parsed, fail) {
  const plan = [],
    visiting = new Set(),
    compiled = new Map(),
    inputs = new Map();
  function resolve(node, depth = 0) {
    const { op, offset, name } = node;
    if (visiting.has(node)) fail(offset, "公式存在循环引用，请检查变量之间的依赖");
    if (depth > 72) fail(offset, "公式层级过多，请简化条件");
    if (compiled.has(node)) return compiled.get(node);
    visiting.add(node);
    if (op === "name") {
      const field = fields.get(name);
      if (!field) {
        const ref = parsed.declarations.get(name);
        if (!ref) fail(offset, "未定义变量或不支持的字段 " + name);
        const value = resolve(ref, depth + 1);
        visiting.delete(node);
        compiled.set(node, value);
        return value;
      }
      if (inputs.has(field)) {
        visiting.delete(node);
        return inputs.get(field);
      }
      node.field = field;
    }
    const args = (node.args ?? []).map((child) => resolve(child, depth + 1));
    let kind = "number",
      lag = 0,
      period = 0;
    function requireType(i, type) {
      if (args[i].kind !== type)
        fail(
          args[i].offset,
          type === "boolean"
            ? op + " 需要真假条件，数值指标请先设比较条件"
            : op + " 需要数值指标，不能直接使用真假条件"
        );
    }
    if (periods.has(op)) {
      const predicate = ["COUNT", "EVERY", "EXIST"].includes(op);
      if (op === "REF") kind = args[0].kind;
      else requireType(0, predicate ? "boolean" : "number");
      requireType(1, "number");
      const p = args.pop();
      period = p.value;
      const floor = op === "REF" ? 0 : 1;
      if (op === "REF" && period < 0) fail(p.offset, "REF 负数会引用未来数据");
      if (!Number.isInteger(period) || period < floor || period > 2000)
        fail(p.offset, op + " 的周期须为 " + floor + " 至 2000 的固定整数");
      if (op === "EVERY" || op === "EXIST") kind = "boolean";
      if (op !== "EMA") lag = op === "REF" ? period : period - 1;
    } else if (op === "IF") {
      requireType(0, "boolean");
      kind = args[1].kind;
      if (kind !== args[2].kind) fail(offset, "IF 的两个返回值都须为数值或都为真假条件");
    } else {
      const logical = op === "AND" || op === "OR" || op === "NOT";
      if (logical || op === "CROSS" || ranks.get(op) === 3) kind = "boolean";
      if (op === "CROSS") lag = 1;
      args.forEach((_, i) => requireType(i, logical ? "boolean" : "number"));
    }
    // Keep the EMA seed distinct from its warm-up period. For instance,
    // DIF and DEA both start at day one, but MA(C,20) starts at day 20.
    const seed = Math.max(1, ...args.map((a) => a.seed)) + lag;
    const lookback = Math.max(
      seed,
      ...args.map((a) => a.lookback + lag),
      op === "EMA" ? seed + period - 1 : 1
    );
    if (lookback > 4096) fail(offset, "累计回看周期超过 4096 根日线");
    const opNode = { op, args, kind, lag, period, seed, lookback, offset, need: 0 };
    if (op === "name") {
      opNode.field = node.field;
      inputs.set(node.field, opNode);
    }
    if (op === "literal") opNode.value = node.value;
    if (args.length && !periods.has(op) && op !== "CROSS" && args.every((x) => x.value !== undefined)) {
      const value = scalar(op, ...args.map((a) => a.value));
      if (!Number.isFinite(value)) fail(offset, "常量计算结果无效，请检查除数和数值范围");
      opNode.value = value;
      // Keep comparison operands for the result explanation.
      if (ranks.get(op) !== 3) {
        opNode.op = "literal";
        opNode.args = [];
      }
    }
    if (op === "/" && args[1].value === 0) fail(offset, "除数不能为零");
    visiting.delete(node);
    plan.push(opNode);
    compiled.set(node, opNode);
    return opNode;
  }
  // Validate unused declarations too, so unsupported syntax never goes unnoticed.
  for (const expr of parsed.declarations.values()) resolve(expr);
  const output = resolve(parsed.output);
  output.need = 1;
  let cost = 0;
  for (let i = plan.length - 1; i >= 0; i--) {
    const n = plan[i];
    if (!n.need) continue;
    // Only compute the suffix actually read by later operations. Variables
    // used in multiple expressions share one vector for each security.
    if (n.op === "EMA") n.need = Infinity;
    cost += Math.min(n.need, 2000);
    if (cost > 120000) fail(n.offset, "嵌套计算过多，请拆分指标");
    for (const arg of n.args) arg.need = Math.max(arg.need, n.need + n.lag);
  }
  return { output, steps: plan.filter((x) => x.need > 0) };
}

// Rolling windows take linear time even if the result feeds another window
// or a full-history EMA. Increasing/decreasing queues track minima/maxima.
function rolling(step, a, start, end, queue) {
  const { op, period, data } = step;
  const extrema = op === "HHV" || op === "LLV";
  let head = 0,
    tail = 0,
    sum = 0,
    missing = 0;
  for (let i = start - period + 1; i < end; i++) {
    const v = a[i];
    if (i >= start + 1) {
      if (Number.isNaN(a[i - period])) missing--;
      else if (!extrema) sum -= a[i - period];
      if (head < tail && queue[head] <= i - period) head++;
    }
    if (Number.isNaN(v)) missing++;
    else if (extrema) {
      while (head < tail && (op === "HHV" ? v >= a[queue[tail - 1]] : v <= a[queue[tail - 1]])) tail--;
      queue[tail++] = i;
    } else sum += v;
    if (i < start) continue;
    let value;
    if (op === "EVERY" && sum + missing < period) value = 0;
    else if (op === "EXIST" && sum > 0) value = 1;
    else if (missing) value = unknown;
    else if (extrema) value = a[queue[head]];
    else if (op === "MA") value = sum / period;
    else if (op === "EVERY") value = 1;
    else if (op === "EXIST") value = 0;
    else value = sum;
    data[i] = Number.isFinite(value) ? value : unknown;
  }
}

function compute(step, bars, len, queue) {
  const { op, field, period, data, args } = step;
  const start = Math.max(step.seed - 1, len - step.need);
  const a = args[0]?.data,
    b = args[1]?.data,
    c = args[2]?.data;
  switch (op) {
    case "literal":
      data.fill(step.value, start, len);
      break;
    case "name":
      for (let i = start; i < len; i++) {
        const value = bars[i]?.[field];
        if (!Number.isFinite(value) || value < 0) data[i] = unknown;
        else if (field === "volume") data[i] = value / 100;
        else if (field === "amount" || value > 0) data[i] = value;
        else data[i] = unknown;
      }
      break;
    case "REF":
      for (let i = start; i < len; i++) data[i] = a[i - period];
      break;
    case "CROSS":
      for (let i = start; i < len; i++)
        data[i] = Number.isNaN(a[i - 1] + b[i - 1] + a[i] + b[i])
          ? unknown
          : Number(!greater(a[i - 1], b[i - 1]) && greater(a[i], b[i]));
      break;
    case "EMA": {
      let v = a[start];
      data[start] = v;
      for (let i = start + 1; i < len; i++) {
        v += ((a[i] - v) * 2) / (period + 1);
        data[i] = Number.isFinite(v) ? v : unknown;
      }
      break;
    }
    default:
      if (periods.has(op)) return rolling(step, a, start, len, queue);
      for (let i = start; i < len; i++) {
        const v = scalar(op, a[i], b?.[i], c?.[i]);
        data[i] = Number.isFinite(v) ? v : unknown;
      }
  }
}

function compileFormula(text) {
  function fail(offset, message) {
    const lines = typeof text === "string" ? text.slice(0, offset).split(/\r\n?|\n/) : [""];
    const line = lines.length,
      column = Array.from(lines.at(-1)).length + 1;
    throw Object.assign(new Error("第 " + line + " 行第 " + column + " 列，" + message), {
      line,
      column,
      status: 400,
    });
  }
  if (typeof text !== "string" || !text.trim()) fail(0, "请填写公式");
  if (text.length > 4096) fail(4096, "公式过长，最多输入 4096 个字符");
  const parsed = parse(tokenize(text, fail), fail);
  const { steps, output } = planFor(parsed, fail);
  const { kind, lookback } = output;
  const fullHistory = steps.some((s) => s.op === "EMA");
  let queue = new Uint32Array(0);
  function evaluate(bars, detail) {
    if (!Array.isArray(bars) || bars.length < lookback) return null;
    const n = bars.length;
    if (queue.length < n) {
      const cap = Math.max(n, queue.length * 2);
      queue = new Uint32Array(cap);
      for (const step of steps) step.data = new Float64Array(cap);
    }
    for (const step of steps) compute(step, bars, n, queue);
    const value = output.data[n - 1];
    if (!Number.isFinite(value)) return null;
    if (detail && typeof detail === "object" && (output.op === "CROSS" || ranks.get(output.op) === 3)) {
      const [left, right] = output.args;
      detail.operator = output.op;
      detail.left = left.data[n - 1];
      detail.right = right.data[n - 1];
      if (output.op === "CROSS") {
        detail.priorLeft = left.data[n - 2];
        detail.priorRight = right.data[n - 2];
      }
    }
    return kind === "boolean" ? Boolean(value) : value;
  }
  // A field-free expression can be checked before any market data is loaded.
  const constant = steps.some((s) => s.op === "name") ? undefined : evaluate(Array(lookback));
  if (constant === null) fail(output.offset, "常量计算结果无效，请检查除数和数值范围");
  return { kind, lookback, fullHistory, constant, evaluate };
}

module.exports = { compileFormula, formulaHelp };
