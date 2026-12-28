import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { pipeline } from "node:stream";
import { subscribeWatch } from "./watch-stream.mjs";
import {
  challengeHeader, heartbeatMs, isBackendPath, keyHeader, keyType, maxAssetBytes,
  proof, proofHeader, watchPath,
} from "./protocol.mjs";
import {
  RUNTIME_CONFIG_PATH,
  extractDefaultWidgetsFromPayload,
  extractRightPanelsFromPayload,
  mergeDefaultWidgetLists,
  mergeRightPanelLists,
} from "./t3-composer-bridge.mjs";
import {
  MAX_PERF_REPORT_BYTES,
  PERF_REPORT_PATH,
  PERF_REPORTS_PATH,
  PerfReportStore,
} from "./perf-report.mjs";

const {
  ASSET_DIR, DRAIN_FORCE_CLOSE_MS, DRAIN_GRACE_MS, FRONTEND_HOST, FRONTEND_PORT, METRICS_PORT,
  PERF_REPORT_ORIGIN, PERF_REPORT_TOKEN, PERF_REPORT_RATE_LIMIT_MS, SIGNING_KEY_FILE, T3_INFINITY_CONFIG_FILE, T3_INFINITY_DEFAULT_WIDGETS, T3_INFINITY_RIGHT_PANELS,
  WEB_HOST, WEB_PORT,
} = process.env;
const rawWebPort = typeof WEB_PORT === "string" ? WEB_PORT.trim() : "";
let webPort = null;
if (rawWebPort !== "") {
  const parsedWebPort = /^\d+$/.test(rawWebPort) ? Number(rawWebPort) : Number.NaN;
  if (!Number.isInteger(parsedWebPort) || parsedWebPort < 1 || parsedWebPort > 65535) {
    throw new Error(`Invalid WEB_PORT value: ${JSON.stringify(rawWebPort)} (expected integer 1..65535)`);
  }
  webPort = parsedWebPort;
}
const expectedWebHost = typeof WEB_HOST === "string" ? WEB_HOST.trim().toLowerCase() : "";
const rawDrainGrace = typeof DRAIN_GRACE_MS === "string" ? DRAIN_GRACE_MS.trim() : "";
const parsedDrainGraceMs = rawDrainGrace === "" ? Number.NaN : Number(rawDrainGrace);
const drainGraceMs = Number.isFinite(parsedDrainGraceMs) && parsedDrainGraceMs >= 0
  ? Math.min(Math.round(parsedDrainGraceMs), 25_000)
  : 15_000;
const rawForceClose = typeof DRAIN_FORCE_CLOSE_MS === "string" ? DRAIN_FORCE_CLOSE_MS.trim() : "";
const parsedForceCloseMs = rawForceClose === "" ? Number.NaN : Number(rawForceClose);
const forceCloseMs = Number.isFinite(parsedForceCloseMs) && parsedForceCloseMs >= 0
  ? Math.min(Math.round(parsedForceCloseMs), 5_000)
  : 3_000;
const configFilePath = T3_INFINITY_CONFIG_FILE || "/etc/t3-infinity/config.json";
const VERSION_PATH = "/t3-infinity-version.json";
const assetDir = ASSET_DIR ?? "/assets";
const manifest = readFileSync(join(assetDir, "assets.json"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function readEmbeddedBuildVersion(dir) {
  try {
    const html = readFileSync(join(dir, "client", "index.html"), "utf8");
    const match = html.match(/<meta\s+name=["']t3-infinity-build-version["']\s+content=["']([A-Za-z0-9._-]+)["']/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
const buildVersion = readEmbeddedBuildVersion(assetDir) ?? sha256(manifest);
const assets = new Map(JSON.parse(manifest).map(([name, size, digest]) => ["/" + name, { name, size, digest }]));
const key = createPrivateKey({
  key: Buffer.from(readFileSync(SIGNING_KEY_FILE, "utf8"), "base64"),
  format: "der",
  type: "pkcs8",
});
if (key.asymmetricKeyType !== keyType) throw new Error("Expected an ML-DSA-44 signing key");
const publicKey = createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64url");
// Desktop checks each signed response against the instance from its watch.
// Pods that share a signing key must agree even when serving different builds.
const instance = sha256(publicKey);
const fingerprint = instance.slice(0, 24).match(/.{4}/g).join(" ");
const signature = (...fields) => sign(null, proof(...fields), key).toString("base64url");
const contentTypes = new Map(Object.entries({
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".zst": "application/zstd",
}));
const emptyDigest = sha256("");
const watches = new Set();
const watchLimit = 64;
const requests = new Map();
let draining = false;
const configuredPerfRateLimit = Number(PERF_REPORT_RATE_LIMIT_MS);
const perfReports = new PerfReportStore({
  rateLimitMs: Number.isFinite(configuredPerfRateLimit) && configuredPerfRateLimit >= 0
    ? Math.min(configuredPerfRateLimit, 60_000) : undefined,
});

function count(status) {
  requests.set(status, (requests.get(status) ?? 0) + 1);
}

function writeError(response, status, counted = true) {
  if (counted) count(status);
  response.writeHead(status, draining ? { Connection: "close" } : undefined).end();
}

function writeJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    ...(draining ? { Connection: "close" } : {}),
  });
  count(status);
  response.end(body);
}

function readJsonBody(request, response, onResult) {
  const declaredLength = Number(request.headers["content-length"] ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PERF_REPORT_BYTES) {
    writeError(response, 413);
    request.resume();
    return;
  }
  const chunks = [];
  let size = 0;
  let finished = false;
  const fail = (status) => {
    if (finished) return;
    finished = true;
    writeError(response, status);
    request.resume();
  };
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_PERF_REPORT_BYTES) {
      fail(413);
      return;
    }
    chunks.push(chunk);
  });
  request.on("end", () => {
    if (finished) return;
    finished = true;
    try {
      onResult(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch {
      writeError(response, 400);
    }
  });
  request.on("error", () => fail(400));
}

function handlePerfRequest(request, response) {
  const path = request.url?.split("?", 1)[0];
  if (path !== PERF_REPORT_PATH && path !== PERF_REPORTS_PATH) return false;
  const origin = PERF_REPORT_ORIGIN?.trim();
  if (!origin || origin !== request.headers.origin || !PERF_REPORT_TOKEN || PERF_REPORT_TOKEN.length < 16) {
    writeError(response, 404);
    return true;
  }

  const method = path === PERF_REPORT_PATH ? "POST" : "GET";
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  // Browsers declare the header names on preflight and send the bearer only
  // on the actual request. OPTIONS never grants access to the report store.
  if (request.method === "OPTIONS") {
    if (request.headers["access-control-request-method"] !== method) {
      writeError(response, 405);
      return true;
    }
    response.writeHead(204, {
      "Access-Control-Allow-Headers": "authorization, content-type",
      "Access-Control-Allow-Methods": method,
      "Cache-Control": "no-store",
    }).end();
    return true;
  }
  if (request.headers.authorization !== "Bearer " + PERF_REPORT_TOKEN) {
    writeError(response, 404);
    return true;
  }
  if (request.method !== method) { writeError(response, 405); return true; }
  if (method === "POST" && request.headers["content-type"] !== "application/json") {
    writeError(response, 415);
    return true;
  }

  // Reserve synchronously, including for malformed bodies and concurrent requests.
  if (!perfReports.reserve(request.socket.remoteAddress, Date.now(), method)) {
    writeJson(response, 429, { error: "rate_limited" });
    return true;
  }
  if (method === "GET") {
    writeJson(response, 200, { reports: perfReports.list() });
    return true;
  }
  readJsonBody(request, response, (payload) => {
    try {
      const { receivedAt } = perfReports.store(payload);
      writeJson(response, 202, { accepted: true, receivedAt });
    } catch { writeJson(response, 400, { error: "invalid_perf_report" }); }
  });
  return true;
}

function openWatch(request, response, challenge) {
  if (draining || watches.size >= watchLimit) {
    writeError(response, 503);
    return;
  }
  // A pipelined watch must not disable the preceding asset's idle timeout.
  function configureSocket(socket) {
    request.setTimeout(0);
    response.setTimeout(0);
    socket.setTimeout(0);
    socket.setKeepAlive(true, heartbeatMs);
  }
  if (response.socket) configureSocket(response.socket);
  else response.once("socket", configureSocket);
  response.writeHead(200, {
    [challengeHeader]: instance,
    [keyHeader]: publicKey,
    [proofHeader]: signature(challenge, instance),
    "Cache-Control": "no-cache, no-transform",
    "Content-Type": "text/event-stream; charset=utf-8",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders?.();
  count(200);
  subscribeWatch(watches, request, response);
}

const heartbeat = setInterval(() => {
  for (const watch of watches) watch.send(": ping\n\n");
}, heartbeatMs);
heartbeat.unref();

function loadRuntimeConfig() {
  let fileWidgets = [];
  let fileRightPanels = [];
  if (configFilePath) {
    try {
      const rawFile = readFileSync(configFilePath, "utf8");
      const parsedFile = JSON.parse(rawFile);
      fileWidgets = extractDefaultWidgetsFromPayload(parsedFile);
      fileRightPanels = extractRightPanelsFromPayload(parsedFile);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        console.warn(`t3-infinity: failed to load config file ${configFilePath}: ${error?.message ?? error}`);
      }
    }
  }

  let envWidgets = [];
  if (typeof T3_INFINITY_DEFAULT_WIDGETS === "string" && T3_INFINITY_DEFAULT_WIDGETS.trim()) {
    try {
      envWidgets = extractDefaultWidgetsFromPayload(JSON.parse(T3_INFINITY_DEFAULT_WIDGETS));
    } catch (error) {
      console.warn(`t3-infinity: failed to parse T3_INFINITY_DEFAULT_WIDGETS: ${error?.message ?? error}`);
    }
  }

  let envRightPanels = [];
  if (typeof T3_INFINITY_RIGHT_PANELS === "string" && T3_INFINITY_RIGHT_PANELS.trim()) {
    try {
      envRightPanels = extractRightPanelsFromPayload(JSON.parse(T3_INFINITY_RIGHT_PANELS));
    } catch (error) {
      console.warn(`t3-infinity: failed to parse T3_INFINITY_RIGHT_PANELS: ${error?.message ?? error}`);
    }
  }

  const defaultWidgets = mergeDefaultWidgetLists(fileWidgets, envWidgets);
  const rightPanels = mergeRightPanelLists(fileRightPanels, envRightPanels);
  return { defaultWidgets, rightPanels };
}

function sendRuntimeConfig(response, challenge, target) {
  const type = "application/json; charset=utf-8";
  const body = Buffer.from(JSON.stringify(loadRuntimeConfig()), "utf8");
  const digest = sha256(body);
  const headers = {
    [challengeHeader]: instance,
    [proofHeader]: signature(challenge, instance, target, 200, type, digest),
    "Cache-Control": "no-store",
    "Content-Type": type,
    "Content-Length": body.byteLength,
  };
  if (draining) headers.Connection = "close";
  response.writeHead(200, headers);
  count(200);
  response.end(body);
}

function sendVersion(response, challenge, target) {
  const type = "application/json; charset=utf-8";
  const body = Buffer.from(JSON.stringify({ version: buildVersion }), "utf8");
  const digest = sha256(body);
  const headers = {
    [challengeHeader]: instance,
    [proofHeader]: signature(challenge, instance, target, 200, type, digest),
    "Cache-Control": "no-store",
    "Content-Type": type,
    "Content-Length": body.byteLength,
  };
  if (draining) headers.Connection = "close";
  response.writeHead(200, headers);
  count(200);
  response.end(body);
}

function sendAsset(request, response, challenge, target, path) {
  const asset = assets.get(path === "/" ? "/index.html" : path) ??
    (request.headers.accept?.includes("text/html") && !path.startsWith("/assets/") && !extname(path)
      ? assets.get("/index.html") : undefined);
  const status = asset ? (asset.size > maxAssetBytes ? 502 : 200) : 404;
  const type = status === 200
    ? contentTypes.get(extname(asset.name)) ?? "application/octet-stream"
    : "";
  const headers = {
    [challengeHeader]: instance,
    [proofHeader]: signature(challenge, instance, target, status, type, status === 200 ? asset.digest : emptyDigest),
    "Cache-Control": "no-store, no-transform",
    "Content-Length": status === 200 ? asset.size : 0,
  };
  if (type) headers["Content-Type"] = type;
  if (draining) headers.Connection = "close";
  response.writeHead(status, headers);
  count(status);
  if (status !== 200) {
    response.end();
    return;
  }
  pipeline(createReadStream(join(assetDir, "client", asset.name)), response, (error) => {
    if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") count(500);
  });
}

const frontend = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (request, response) => {
  const challenge = request.headers[challengeHeader];
  const target = request.url;
  if (request.method !== "GET" || request.headers.host !== FRONTEND_HOST ||
      typeof challenge !== "string" || !/^[a-f0-9]{32}$/.test(challenge) ||
      !target?.startsWith("/") || target.startsWith("//")) {
    writeError(response, 404);
    return;
  }
  let path;
  try {
    path = decodeURIComponent(target.split("?", 1)[0]);
  } catch {
    writeError(response, 400, false);
    return;
  }
  if (path.includes("\\") || path.includes("\0") || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path) ||
      isBackendPath(path)) {
    writeError(response, 404);
    return;
  }
  if (target === watchPath) {
    openWatch(request, response, challenge);
    return;
  }
  if (path === RUNTIME_CONFIG_PATH) {
    sendRuntimeConfig(response, challenge, target);
    return;
  }
  if (path === VERSION_PATH) {
    sendVersion(response, challenge, target);
    return;
  }
  sendAsset(request, response, challenge, target, path);
});
frontend.maxConnections = 256;
// requestTimeout bounds receipt of the request. Bound stalled responses too.
frontend.setTimeout(60_000);

function isAllowedWebHost(hostHeader) {
  if (typeof hostHeader !== "string" || hostHeader.trim() === "") return false;
  if (!expectedWebHost) return true;
  const normalized = hostHeader.trim().toLowerCase();
  if (normalized === expectedWebHost) return true;
  if (!expectedWebHost.includes(":") && normalized.startsWith(expectedWebHost + ":")) {
    return /^\d+$/.test(normalized.slice(expectedWebHost.length + 1));
  }
  return false;
}

function sendWebRuntimeConfig(request, response) {
  const type = "application/json; charset=utf-8";
  const body = Buffer.from(JSON.stringify(loadRuntimeConfig()), "utf8");
  const headers = {
    "Cache-Control": "no-store",
    "Content-Type": type,
    "Content-Length": body.byteLength,
    "X-Content-Type-Options": "nosniff",
  };
  if (draining) headers.Connection = "close";
  response.writeHead(200, headers);
  count(200);
  response.end(request.method === "HEAD" ? undefined : body);
}

function sendWebVersion(request, response) {
  const type = "application/json; charset=utf-8";
  const body = Buffer.from(JSON.stringify({ version: buildVersion }), "utf8");
  const headers = {
    "Cache-Control": "no-store",
    "Content-Type": type,
    "Content-Length": body.byteLength,
    "X-Content-Type-Options": "nosniff",
  };
  if (draining) headers.Connection = "close";
  response.writeHead(200, headers);
  count(200);
  response.end(request.method === "HEAD" ? undefined : body);
}

function matchesIfNoneMatch(headerValue, etag) {
  if (typeof headerValue !== "string" || headerValue.trim() === "") return false;
  for (const part of headerValue.split(",")) {
    const token = part.trim();
    if (token === "*" || token === etag || token === `W/${etag}`) return true;
  }
  return false;
}

function sendWebAsset(request, response, path) {
  const asset = assets.get(path === "/" ? "/index.html" : path) ??
    (request.headers.accept?.includes("text/html") && !path.startsWith("/assets/") && !extname(path)
      ? assets.get("/index.html") : undefined);
  const status = asset ? (asset.size > maxAssetBytes ? 502 : 200) : 404;
  if (status !== 200) {
    writeError(response, status);
    return;
  }
  const type = contentTypes.get(extname(asset.name)) ?? "application/octet-stream";
  const isHtml = asset.name === "index.html" || type.startsWith("text/html");
  const etag = `"${asset.digest}"`;
  const headers = {
    "Cache-Control": "no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  };
  if (isHtml) {
    headers["Content-Security-Policy"] = "frame-ancestors 'none'";
    headers["X-Frame-Options"] = "DENY";
  }
  if (draining) headers.Connection = "close";
  if (matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
    response.writeHead(304, headers);
    count(304);
    response.end();
    return;
  }
  headers["Content-Type"] = type;
  headers["Content-Length"] = asset.size;
  response.writeHead(200, headers);
  count(200);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  pipeline(createReadStream(join(assetDir, "client", asset.name)), response, (error) => {
    if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") count(500);
  });
}

let web = null;
if (webPort !== null) {
  web = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (request, response) => {
    const target = request.url;
    if (!isAllowedWebHost(request.headers.host) || !target?.startsWith("/") || target.startsWith("//")) {
      writeError(response, 404);
      return;
    }
    // Only the authenticated submission endpoint is available on the web
    // listener. Reads stay on the private metrics listener, even for SPA URLs.
    const route = target.split("?", 1)[0];
    if (route === PERF_REPORT_PATH) return handlePerfRequest(request, response);
    if (route === PERF_REPORTS_PATH) return writeError(response, 404);
    if (request.method !== "GET" && request.method !== "HEAD") {
      writeError(response, 405);
      return;
    }
    let path;
    try {
      path = decodeURIComponent(target.split("?", 1)[0]);
    } catch {
      writeError(response, 400, false);
      return;
    }
    if (path.includes("\\") || path.includes("\0") || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path) ||
        isBackendPath(path)) {
      writeError(response, 404);
      return;
    }
    if (path === RUNTIME_CONFIG_PATH) {
      sendWebRuntimeConfig(request, response);
      return;
    }
    if (path === VERSION_PATH) {
      sendWebVersion(request, response);
      return;
    }
    sendWebAsset(request, response, path);
  });
  web.maxConnections = 256;
  web.keepAliveTimeout = 95_000;
  web.headersTimeout = Math.max(web.keepAliveTimeout + 1_000, 96_000);
  web.setTimeout(100_000);
}

const metrics = createServer((request, response) => {
  if (handlePerfRequest(request, response)) return;
  if (request.method === "GET" && request.url === "/healthz") {
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end("ok\n");
    return;
  }
  if (request.method === "GET" && request.url === "/readyz") {
    const status = draining ? 503 : 200;
    response.writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end(draining ? "draining\n" : "ok\n");
    return;
  }
  if (request.method !== "GET" || request.url !== "/metrics") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
  response.end([
    "# TYPE t3_sidebar_requests_total counter",
    ...[...requests].map(([status, value]) => `t3_sidebar_requests_total{status="${status}"} ${value}`),
    "# TYPE t3_sidebar_watch_connections gauge",
    `t3_sidebar_watch_connections ${watches.size}`,
    "",
  ].join("\n"));
});
metrics.listen(Number(METRICS_PORT ?? 9464), "0.0.0.0");
frontend.listen(Number(FRONTEND_PORT ?? 5173), "0.0.0.0", () => {
  console.log(`T3 Desktop frontend fingerprint: ${fingerprint}`);
});
if (web) {
  web.listen(webPort, "0.0.0.0", () => {
    console.log(`T3 Infinity web frontend listening on port ${webPort}${expectedWebHost ? ` (host: ${expectedWebHost})` : ""}`);
  });
}

function beginGracefulShutdown() {
  if (draining) return;
  draining = true;
  // Release long-lived watches before draining asset requests. Desktop controls
  // whether a successful reconnect reloads the window.
  for (const watch of watches) watch.close();
  const finishShutdown = () => {
    frontend.close();
    web?.close();
    metrics.close();
    frontend.closeIdleConnections?.();
    web?.closeIdleConnections?.();
    metrics.closeIdleConnections?.();
    const forceClose = setTimeout(() => {
      frontend.closeAllConnections?.();
      web?.closeAllConnections?.();
      metrics.closeAllConnections?.();
    }, forceCloseMs);
    forceClose.unref();
  };
  if (drainGraceMs <= 0) {
    finishShutdown();
    return;
  }
  const timer = setTimeout(finishShutdown, drainGraceMs);
  timer.unref();
}

process.on("SIGTERM", beginGracefulShutdown);
process.on("SIGINT", beginGracefulShutdown);
