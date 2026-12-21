"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const api = require("./api");
const { readMarket } = require("./quotes");
const { mergeIndices } = require("./index-import");
const root = path.resolve(__dirname, "..");
const host = "127.0.0.1";
const arg = process.argv.indexOf("--port");
const port = Number(arg < 0 ? process.env.QUANTLAB_PORT || 8765 : process.argv[arg + 1]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("端口范围为 1–65535");
const url = `http://${host}:${port}/`;
const types = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
};
// Only accept explicitly selected .day files from this local page. The server
// never interprets a user-supplied path as a file on the host.
async function importIndexFiles(req, params) {
  if (
    req.headers.origin !== "http://" + req.headers.host ||
    !req.headers["content-type"]?.startsWith("multipart/form-data;")
  )
    throw Object.assign(Error("请从本机数据中心选择文件"), { status: 403 });
  const size = Number(req.headers["content-length"]);
  if (!Number.isInteger(size) || size <= 0 || size > 4 * 1024 * 1024)
    throw Object.assign(Error("一次导入的文件总量不能超过 4 MB"), { status: 413 });
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = new Response(Buffer.concat(chunks), {
    headers: { "Content-Type": req.headers["content-type"] },
  });
  const form = await body.formData().catch(() => null);
  const inputs = form?.getAll("files");
  if (!inputs?.length || inputs.length > 4 || inputs.some((f) => typeof f === "string"))
    throw Object.assign(Error("请选择 1 至 4 个指数日线文件"), { status: 400 });
  const files = await Promise.all(
    inputs.map(async (file) => ({ name: file.name, data: Buffer.from(await file.arrayBuffer()) }))
  );
  const market = readMarket();
  if (market.version !== params.get("version"))
    throw Object.assign(Error("个股交易日历已更新，请刷新页面"), { status: 409 });
  return mergeIndices(files, market.days, params.get("indexVersion"));
}
async function localJson(req) {
  if (
    req.headers.origin !== "http://" + req.headers.host ||
    req.headers["content-type"]?.split(";")[0] !== "application/json"
  )
    throw Object.assign(Error("请在本机策略中心操作"), { status: 403 });
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 512 * 1024) throw Object.assign(Error("策略内容过长"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString());
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {}
  throw Object.assign(Error("策略内容格式不正确"), { status: 400 });
}
async function serve(req, res) {
  function send(status, data, type = "text/plain", gzip = false) {
    res.writeHead(status, {
      "Content-Type": type + "; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      ...(gzip ? { "Content-Encoding": "gzip" } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : data);
  }
  if (![host + ":" + port, "localhost:" + port].includes(req.headers.host)) return send(403, "Forbidden");
  const pathname = req.url.split("?")[0];
  const importing = req.method === "POST" && pathname === "/api/market/import-indices";
  const submitting =
    req.method === "POST" &&
    (pathname === "/api/selections" ||
      pathname.startsWith("/api/strategy/") ||
      /^\/api\/paper\/(start|advance|stop|reset|select|rename|delete)$/.test(pathname) ||
      pathname === "/api/backtest" ||
      pathname === "/api/runs/rename" ||
      pathname === "/api/backtest/cancel" ||
      pathname === "/api/backtest/note" ||
      pathname === "/api/backtest/delete");
  if (!submitting && !importing && !["GET", "HEAD"].includes(req.method))
    return send(405, "Method not allowed");
  if (pathname.startsWith("/api/")) {
    try {
      const params = new URLSearchParams(req.url.slice(pathname.length));
      if (pathname === "/api/backtest/export" || pathname === "/api/paper/export") {
        const archive = await api(pathname, params);
        const archiveName = pathname === "/api/paper/export" ? "QuantLab-paper.zip" : "QuantLab-backtest.zip";
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": archive.length,
          "Content-Disposition": 'attachment; filename="' + archiveName + '"',
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : archive);
        return;
      }
      const body = JSON.stringify(
        importing
          ? await importIndexFiles(req, params)
          : await api(pathname, params, submitting ? await localJson(req) : undefined)
      );
      if (res.destroyed) return;
      if (body.length > 1024 && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
        return send(200, zlib.gzipSync(body, { level: 3 }), "application/json", true);
      }
      return send(200, body, "application/json");
    } catch (error) {
      if (!error.status) console.error(error);
      const message = error.status ? error.message : "本地行情读取失败，请检查数据后重试";
      return send(error.status || 500, JSON.stringify({ message }), "application/json");
    }
  }
  const file = pathname === "/" ? "/index.html" : pathname;
  if (file !== "/index.html" && !/^\/src\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:js|css|svg|txt)$/i.test(file))
    return send(404, "Not found");
  fs.readFile(path.join(root, file), (err, data) =>
    err ? send(404, "Not found") : send(200, data, types[path.extname(file)])
  );
}
function openBrowser() {
  if (!process.argv.includes("--open") || process.argv.includes("--no-browser")) return;
  const binary =
    process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  spawn(binary, [url], { stdio: "ignore", detached: true, windowsHide: true })
    .on("error", () => console.log(url))
    .unref();
}
http
  .createServer(serve)
  .on("error", async (err) => {
    if (err.code === "EADDRINUSE") {
      try {
        const r = await fetch(url + "api/health", { signal: AbortSignal.timeout(1800) });
        const info = await r.json();
        if (info.name === "QuantLab" && info.mode === "local") {
          console.log("QuantLab 已启动 " + url);
          openBrowser();
          return;
        }
      } catch {}
      console.error("端口已被其他服务占用，请换一个端口，例如 start.cmd --port 8766");
    } else console.error(err.message);
    process.exitCode = 1;
  })
  .listen(port, host, () => {
    console.log("QuantLab · 本地服务  " + url + "\n按 Ctrl+C 停止服务");
    openBrowser();
  });
