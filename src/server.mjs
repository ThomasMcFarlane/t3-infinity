import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { pipeline } from "node:stream";
import { subscribeWatch } from "./watch-stream.mjs";
import { embeddedVersion, fetchBundleAsset, startBundlePolling } from "./bundle-store.mjs";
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

const {
  ASSET_DIR, DRAIN_FORCE_CLOSE_MS, DRAIN_GRACE_MS, FRONTEND_HOST, FRONTEND_PORT, METRICS_PORT,
  SIGNING_KEY_FILE, T3_INFINITY_CONFIG_FILE, T3_INFINITY_DEFAULT_WIDGETS, T3_INFINITY_RIGHT_PANELS,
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
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function localBundle() {
  const manifest = readFileSync(join(assetDir, "assets.json"));
  const entries = JSON.parse(manifest).map(([name, size, digest]) => ({ name, size, digest }));
  let buildVersion;
  if (process.env.BUNDLE_STORE_URL) {
    // Keep only the local fallback metadata. Remote releases replace it after verification.
    const assets = new Map(entries.map((asset) => ["/" + asset.name, asset]));
    for (const asset of assets.values()) {
      const file = join(assetDir, "client", asset.name);
      const bytes = readFileSync(file);
      if (bytes.byteLength !== asset.size || sha256(bytes) !== asset.digest) throw new Error("Invalid fallback");
    }
    buildVersion = embeddedVersion(readFileSync(join(assetDir, "client", "index.html"), "utf8")) ?? sha256(manifest);
    return { version: buildVersion, assets, buildVersion };
  }
  try {
    buildVersion = embeddedVersion(readFileSync(join(assetDir, "client", "index.html"), "utf8"));
  } catch {
    // Local installations without embedded metadata use the manifest digest.
  }
  buildVersion ??= sha256(manifest);
  return { version: buildVersion, assets: new Map(entries.map((asset) => ["/" + asset.name, asset])), buildVersion };
}
let bundle;
try {
  bundle = localBundle();
} catch (error) {
  if (!process.env.BUNDLE_STORE_URL) throw error;
}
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
const reloads = { ok: 0, error: 0, noop: 0, lastSuccess: 0 };
const stopPolling = process.env.BUNDLE_STORE_URL
  ? startBundlePolling((next) => { bundle = next; }, reloads)
  : null;
let draining = false;

function count(status) {
  requests.set(status, (requests.get(status) ?? 0) + 1);
}

function writeError(response, status, counted = true) {
  if (counted) count(status);
  response.writeHead(status, draining ? { Connection: "close" } : undefined).end();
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
  const body = Buffer.from(JSON.stringify({ version: bundle.buildVersion }), "utf8");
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

function lookupAsset(request, path) {
  const { assets } = bundle;
  return assets.get(path === "/" ? "/index.html" : path) ??
    (request.headers.accept?.includes("text/html") && !path.startsWith("/assets/") && !extname(path)
      ? assets.get("/index.html") : undefined);
}

function writeAsset(response, asset, bytes) {
  // Keep the exact bytes selected for this response even if the next poll succeeds.
  if (bytes) return response.end(bytes);
  if (asset.bytes) return response.end(asset.bytes);
  pipeline(createReadStream(join(assetDir, "client", asset.name)), response, (error) => {
    if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") count(500);
  });
}

async function sendAsset(request, response, challenge, target, path) {
  const selectedBundle = bundle;
  const asset = selectedBundle && lookupAsset(request, path);
  const status = !selectedBundle ? 503 : asset ? (asset.size > maxAssetBytes ? 502 : 200) : 404;
  let bytes;
  if (status === 200 && selectedBundle.remote) {
    try {
      bytes = await fetchBundleAsset(selectedBundle, asset);
    } catch {
      writeError(response, 502);
      return;
    }
  }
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
  writeAsset(response, asset, bytes);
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
  if (bundle && path === VERSION_PATH) {
    sendVersion(response, challenge, target);
    return;
  }
  void sendAsset(request, response, challenge, target, path);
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
  const body = Buffer.from(JSON.stringify({ version: bundle.buildVersion }), "utf8");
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

async function sendWebAsset(request, response, path) {
  const selectedBundle = bundle;
  const asset = lookupAsset(request, path);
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
  let bytes;
  if (selectedBundle.remote) {
    try {
      bytes = await fetchBundleAsset(selectedBundle, asset);
    } catch {
      writeError(response, 502);
      return;
    }
  }
  response.writeHead(200, headers);
  count(200);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  writeAsset(response, asset, bytes);
}

let web = null;
if (webPort !== null) {
  web = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (request, response) => {
    const target = request.url;
    if (request.method !== "GET" && request.method !== "HEAD") {
      writeError(response, 405);
      return;
    }
    if (!isAllowedWebHost(request.headers.host) || !target?.startsWith("/") || target.startsWith("//")) {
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
    if (path === RUNTIME_CONFIG_PATH) {
      sendWebRuntimeConfig(request, response);
      return;
    }
    if (!bundle) return writeError(response, 503);
    if (path === VERSION_PATH) {
      sendWebVersion(request, response);
      return;
    }
    void sendWebAsset(request, response, path);
  });
  web.maxConnections = 256;
  web.keepAliveTimeout = 95_000;
  web.headersTimeout = Math.max(web.keepAliveTimeout + 1_000, 96_000);
  web.setTimeout(100_000);
}

const metrics = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/healthz") {
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end("ok\n");
    return;
  }
  if (request.method === "GET" && request.url === "/readyz") {
    const status = draining || !bundle ? 503 : 200;
    response.writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end(draining ? "draining\n" : bundle ? "ok\n" : "waiting for bundle\n");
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
    "# TYPE t3_bundle_reload_total counter",
    ...["ok", "error", "noop"].map((result) => `t3_bundle_reload_total{result="${result}"} ${reloads[result]}`),
    "# TYPE t3_bundle_last_reload_timestamp_seconds gauge",
    `t3_bundle_last_reload_timestamp_seconds ${reloads.lastSuccess}`,
    "# TYPE t3_bundle_active_assets gauge",
    `t3_bundle_active_assets ${bundle?.assets.size ?? 0}`,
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
  stopPolling?.();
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
