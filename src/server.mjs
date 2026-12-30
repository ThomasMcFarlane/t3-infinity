import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { closeSync, createReadStream, openSync, readFileSync, readSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { getDefaultHighWaterMark, pipeline } from "node:stream";
import { subscribeWatch } from "./watch-stream.mjs";
import { embeddedVersion, fetchBundleAsset, startBundlePolling, validateManifest } from "./bundle-store.mjs";
import {
  challengeHeader, heartbeatMs, isBackendPath, keyHeader, keyType, maxAssetBytes,
  proof, proofHeader, watchPath,
} from "./protocol.mjs";
import { WatchHub } from "./watch-hub.mjs";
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
import { parsePerfReportUrl } from "./perf-schema.mjs";
import {
  RendererTelemetryStore,
  TELEMETRY_ENDPOINT,
  createRendererTelemetryHandler,
} from "./renderer-telemetry-server.mjs";
import {
  RUNTIME_LIMITS_PROXY_ENDPOINT,
  RUNTIME_VERSIONS_PROXY_ENDPOINT,
  createRuntimeLimitsProxyHandler,
  createRuntimeVersionsProxyHandler,
  deriveRuntimeLimitsUrl,
  deriveRuntimeVersionsUrl,
  normalizeBrokerBaseUrl,
  parseUpstreamUrls,
} from "./runtime-versions-proxy.mjs";

const {
  ASSET_DIR, DRAIN_FORCE_CLOSE_MS, DRAIN_GRACE_MS, FRONTEND_HOST, FRONTEND_PORT, METRICS_PORT,
  PERF_REPORT_ORIGIN, PERF_REPORT_TOKEN, PERF_REPORT_RATE_LIMIT_MS,
  SIGNING_KEY_FILE, T3_INFINITY_CONFIG_FILE, T3_INFINITY_DEFAULT_WIDGETS, T3_INFINITY_RIGHT_PANELS,
  T3_INFINITY_PERF_REPORT_URL, T3_INFINITY_TELEMETRY_URL, T3_INFINITY_RUNTIME_VERSIONS_URL,
  T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM, T3_INFINITY_RUNTIME_VERSIONS_TOKEN,
  T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM_TOKEN, T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS,
  T3_INFINITY_RUNTIME_VERSIONS_STALE_MS, T3_INFINITY_RUNTIME_VERSIONS_CACHE_TTL_MS,
  T3_INFINITY_RUNTIME_VERSIONS_REFRESH_INTERVAL_MS, T3_INFINITY_RESOURCE_BROKER_URL,
  T3_INFINITY_RESOURCE_BROKER_TOKEN_PATH, T3_INFINITY_RESOURCE_BROKER_TOKEN_FILE,
  T3_INFINITY_RUNTIME_LIMITS_TOKEN, T3_INFINITY_ALLOWED_ORIGINS,
  TELEMETRY_ORIGIN,
} = process.env;
function parseOptionalPositiveMs(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}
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
const RUNTIME_VERSIONS_SAME_ORIGIN_PATH = "/t3-infinity-runtime-versions.json";
const assetDir = ASSET_DIR ?? "/assets";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function localBundle() {
  const manifest = readFileSync(join(assetDir, "assets.json"));
  const entries = JSON.parse(manifest).map(([name, size, digest]) => ({ name, size, digest }));
  let buildVersion;
  if (process.env.BUNDLE_STORE_URL) {
    // Keep only the local fallback metadata. Remote releases replace it after verification.
    const assets = validateManifest({ buildVersion: sha256(manifest), assets: entries });
    const buffer = Buffer.allocUnsafeSlow(getDefaultHighWaterMark(false));
    for (const asset of assets.values()) {
      const digest = createHash("sha256");
      const fd = openSync(join(assetDir, "client", asset.name), "r");
      let size = 0;
      try {
        let n;
        while ((n = readSync(fd, buffer))) {
          size += n;
          if (size > asset.size) throw new Error("Invalid fallback size");
          digest.update(buffer.subarray(0, n));
        }
      } finally {
        closeSync(fd);
      }
      if (size !== asset.size || digest.digest("hex") !== asset.digest) throw new Error("Invalid fallback");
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
const watches = new WatchHub();
const watchLimit = 64;
const requests = new Map();
const reloads = { ok: 0, error: 0, noop: 0, lastSuccess: 0 };
const stopPolling = process.env.BUNDLE_STORE_URL
  ? startBundlePolling((next) => { bundle = next; }, reloads)
  : null;
let draining = false;
const configuredPerfRateLimit = Number(PERF_REPORT_RATE_LIMIT_MS);
const perfReports = new PerfReportStore({
  rateLimitMs: Number.isFinite(configuredPerfRateLimit) && configuredPerfRateLimit >= 0
    ? Math.min(configuredPerfRateLimit, 60_000) : undefined,
});
const rendererTelemetry = new RendererTelemetryStore();
const handleRendererTelemetryRequest = createRendererTelemetryHandler(rendererTelemetry, {
  countStatus: count,
  isDraining: () => draining,
  allowedOrigins: [TELEMETRY_ORIGIN, PERF_REPORT_ORIGIN].filter(Boolean),
});
const runtimeVersionsAuthToken = typeof T3_INFINITY_RUNTIME_VERSIONS_TOKEN === "string"
  ? T3_INFINITY_RUNTIME_VERSIONS_TOKEN.trim()
  : "";
const runtimeLimitsAuthToken = typeof T3_INFINITY_RUNTIME_LIMITS_TOKEN === "string"
  ? T3_INFINITY_RUNTIME_LIMITS_TOKEN.trim()
  : "";
const resourceBrokerTokenPath = (
  (typeof T3_INFINITY_RESOURCE_BROKER_TOKEN_PATH === "string" && T3_INFINITY_RESOURCE_BROKER_TOKEN_PATH.trim())
  || (typeof T3_INFINITY_RESOURCE_BROKER_TOKEN_FILE === "string" && T3_INFINITY_RESOURCE_BROKER_TOKEN_FILE.trim())
  || ""
);
const runtimeLimitsEnabled = Boolean(normalizeBrokerBaseUrl(T3_INFINITY_RESOURCE_BROKER_URL ?? ""));
const explicitAllowedOrigins = typeof T3_INFINITY_ALLOWED_ORIGINS === "string"
  ? T3_INFINITY_ALLOWED_ORIGINS.split(",").map((entry) => entry.trim()).filter(Boolean)
  : [];
const runtimeVersionsUpstreams = parseUpstreamUrls(T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM);
const runtimeVersionsAllowedOrigins = [TELEMETRY_ORIGIN, PERF_REPORT_ORIGIN, ...explicitAllowedOrigins].filter(Boolean);
const handleRuntimeVersionsProxyRequest = createRuntimeVersionsProxyHandler({
  upstreams: runtimeVersionsUpstreams,
  cacheTtlMs: parseOptionalPositiveMs(T3_INFINITY_RUNTIME_VERSIONS_CACHE_TTL_MS),
  staleWhileRevalidateMs: parseOptionalPositiveMs(T3_INFINITY_RUNTIME_VERSIONS_STALE_MS),
  upstreamTimeoutMs: parseOptionalPositiveMs(T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS),
  backgroundRefreshIntervalMs: parseOptionalPositiveMs(T3_INFINITY_RUNTIME_VERSIONS_REFRESH_INTERVAL_MS),
  authToken: runtimeVersionsAuthToken,
  upstreamToken: T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM_TOKEN ?? "",
  countStatus: count,
  isDraining: () => draining,
  allowedOrigins: runtimeVersionsAllowedOrigins,
});
const handleRuntimeLimitsProxyRequest = createRuntimeLimitsProxyHandler({
  brokerUrl: T3_INFINITY_RESOURCE_BROKER_URL ?? "",
  brokerTokenPath: resourceBrokerTokenPath,
  authToken: runtimeVersionsAuthToken,
  writeAuthToken: runtimeLimitsAuthToken,
  upstreamTimeoutMs: parseOptionalPositiveMs(T3_INFINITY_RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS),
  countStatus: count,
  isDraining: () => draining,
  allowedOrigins: runtimeVersionsAllowedOrigins,
  onSuccess: () => {
    void handleRuntimeVersionsProxyRequest.refreshFromUpstreams?.().catch(() => {});
  },
});
if (runtimeVersionsAuthToken) {
  handleRuntimeVersionsProxyRequest.startBackgroundRefresh?.();
}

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
  response.writeHead(200, {
    [challengeHeader]: instance,
    [keyHeader]: publicKey,
    [proofHeader]: signature(challenge, instance),
    "Cache-Control": "no-store, no-transform",
    "Content-Type": "text/event-stream",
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
  let filePerfReportUrl;
  let fileTelemetryUrl;
  let fileRuntimeVersionsUrl;
  if (configFilePath) {
    try {
      const rawFile = readFileSync(configFilePath, "utf8");
      const parsedFile = JSON.parse(rawFile);
      filePerfReportUrl = parsedFile?.perfReportUrl;
      fileTelemetryUrl = parsedFile?.telemetryUrl;
      fileRuntimeVersionsUrl = parsedFile?.runtimeVersionsUrl;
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
  const perfReportUrl = parsePerfReportUrl(T3_INFINITY_PERF_REPORT_URL ?? filePerfReportUrl);
  const telemetryUrl = parsePerfReportUrl(T3_INFINITY_TELEMETRY_URL ?? fileTelemetryUrl);
  const runtimeVersionsToken = runtimeVersionsAuthToken || undefined;
  const runtimeVersionsUrl = runtimeVersionsToken
    ? deriveRuntimeVersionsUrl({
        explicitUrl: T3_INFINITY_RUNTIME_VERSIONS_URL,
        fileUrl: fileRuntimeVersionsUrl,
        telemetryUrl,
      })
    : undefined;
  const runtimeLimitsUrl = runtimeVersionsToken
    ? deriveRuntimeLimitsUrl({
        runtimeVersionsUrl,
        telemetryUrl,
      })
    : undefined;
  return {
    defaultWidgets,
    rightPanels,
    perfReportUrl,
    telemetryUrl,
    runtimeVersionsUrl,
    runtimeLimitsUrl,
    runtimeLimitsEnabled,
    runtimeVersionsToken,
  };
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

async function sendRuntimeVersions(response, challenge, target) {
  if (!runtimeVersionsAuthToken) {
    writeError(response, 503);
    return;
  }
  const body = await handleRuntimeVersionsProxyRequest.fetchSnapshot();
  if (response.destroyed || response.writableEnded) return;
  if (!body) {
    writeError(response, 502);
    return;
  }
  const type = "application/json; charset=utf-8";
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

function lookupAsset(assets, request, path) {
  return assets.get(path === "/" ? "/index.html" : path) ??
    (request.headers.accept?.includes("text/html") && !path.startsWith("/assets/") && !extname(path)
      ? assets.get("/index.html") : undefined);
}

function writeAsset(response, asset, bytes) {
  // Keep the exact bytes selected for this response even if the next poll succeeds.
  if (bytes) return response.end(bytes);
  pipeline(createReadStream(join(assetDir, "client", asset.name)), response, (error) => {
    if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") count(500);
  });
}

async function sendAsset(request, response, challenge, target, path) {
  const selectedBundle = bundle;
  const asset = selectedBundle && lookupAsset(selectedBundle.assets, request, path);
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
  const rawPath = target?.split("?", 1)[0];
  if (rawPath === TELEMETRY_ENDPOINT && (request.method === "POST" || request.method === "OPTIONS")) {
    if (request.headers.host && request.headers.host !== FRONTEND_HOST) {
      writeError(response, 404);
      return;
    }
    if (handleRendererTelemetryRequest(request, response)) return;
  }
  if (rawPath === RUNTIME_VERSIONS_PROXY_ENDPOINT && (request.method === "GET" || request.method === "OPTIONS")) {
    if (request.headers.host && request.headers.host !== FRONTEND_HOST) {
      writeError(response, 404);
      return;
    }
    void handleRuntimeVersionsProxyRequest(request, response);
    return;
  }
  if (
    (rawPath === RUNTIME_LIMITS_PROXY_ENDPOINT || rawPath?.startsWith(`${RUNTIME_LIMITS_PROXY_ENDPOINT}/`))
    && (request.method === "GET" || request.method === "PATCH" || request.method === "OPTIONS")
  ) {
    if (request.headers.host && request.headers.host !== FRONTEND_HOST) {
      writeError(response, 404);
      return;
    }
    void handleRuntimeLimitsProxyRequest(request, response);
    return;
  }
  if (request.headers.host !== FRONTEND_HOST || !target?.startsWith("/") || target.startsWith("//")) {
    writeError(response, 404);
    return;
  }
  if (request.method !== "GET" || typeof challenge !== "string" || !/^[a-f0-9]{32}$/.test(challenge)) {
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
      isBackendPath(path) || path === PERF_REPORT_PATH || path === PERF_REPORTS_PATH ||
      path === TELEMETRY_ENDPOINT || path === RUNTIME_VERSIONS_PROXY_ENDPOINT ||
      path === RUNTIME_LIMITS_PROXY_ENDPOINT || path.startsWith(`${RUNTIME_LIMITS_PROXY_ENDPOINT}/`)) {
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
  if (path === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
    void sendRuntimeVersions(response, challenge, target);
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

const metrics = createServer((request, response) => {
  if (handlePerfRequest(request, response)) return;
  if (handleRendererTelemetryRequest(request, response)) return;
  if (request.url?.split("?", 1)[0] === RUNTIME_VERSIONS_PROXY_ENDPOINT) {
    void handleRuntimeVersionsProxyRequest(request, response);
    return;
  }
  const metricsPath = request.url?.split("?", 1)[0];
  if (metricsPath === RUNTIME_LIMITS_PROXY_ENDPOINT || metricsPath?.startsWith(`${RUNTIME_LIMITS_PROXY_ENDPOINT}/`)) {
    void handleRuntimeLimitsProxyRequest(request, response);
    return;
  }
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
    ...watches.disconnectMetrics(),
    "# TYPE t3_sidebar_watch_connections gauge",
    `t3_sidebar_watch_connections ${watches.size}`,
    "# TYPE t3_bundle_reload_total counter",
    ...["ok", "error", "noop"].map((result) => `t3_bundle_reload_total{result="${result}"} ${reloads[result]}`),
    "# TYPE t3_bundle_last_reload_timestamp_seconds gauge",
    `t3_bundle_last_reload_timestamp_seconds ${reloads.lastSuccess}`,
    "# TYPE t3_bundle_active_assets gauge",
    `t3_bundle_active_assets ${bundle?.assets.size ?? 0}`,
    ...rendererTelemetry.prometheusMetrics(),
    "",
  ].join("\n"));
});
metrics.listen(Number(METRICS_PORT ?? 9464), "0.0.0.0");
frontend.listen(Number(FRONTEND_PORT ?? 5173), "0.0.0.0", () => {
  console.log(`T3 Desktop frontend fingerprint: ${fingerprint}`);
});

function beginGracefulShutdown() {
  if (draining) return;
  draining = true;
  stopPolling?.();
  handleRuntimeVersionsProxyRequest.stopBackgroundRefresh?.();
  // Release long-lived watches before draining asset requests. Desktop controls
  // whether a successful reconnect reloads the window.
  clearInterval(heartbeat);
  for (const watch of watches) watch.close();
  const finishShutdown = () => {
    frontend.close();
    metrics.close();
    frontend.closeIdleConnections?.();
    metrics.closeIdleConnections?.();
    const forceClose = setTimeout(() => {
      frontend.closeAllConnections?.();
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
