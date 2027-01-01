import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  STORAGE_KEY_LAST_SESSION_ID,
  STORAGE_KEY_LAST_UNLOAD_AT,
  STORAGE_KEY_LAST_UNLOAD_REASON,
  TELEMETRY_ENDPOINT,
  createRendererTelemetry,
  extractBasename,
  sanitizeMessage,
} from "../src/renderer-telemetry.mjs";
import {
  MAX_TELEMETRY_BODY_BYTES,
  RendererTelemetryStore,
  createRendererTelemetryHandler,
  resolveCorsOrigin,
  validateTelemetryPayload,
} from "../src/renderer-telemetry-server.mjs";
import { keyType } from "../src/protocol.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    dump() { return Object.fromEntries(map); },
  };
}

function createFakeWindow(storage) {
  const listeners = new Map();
  return {
    sessionStorage: storage,
    __t3ReloadGuardPending: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function createFakeDocument({ domCount = 42, buildVersion = "abc123def", visibilityState = "visible", hasBanner = false } = {}) {
  return {
    visibilityState,
    getElementsByTagName() { return { length: domCount }; },
    querySelector(selector) {
      if (selector === 'meta[name="t3-infinity-build-version"]' && buildVersion) {
        return { content: buildVersion };
      }
      return null;
    },
    getElementById(id) {
      return id === "t3-reload-guard-banner" && hasBanner ? {} : null;
    },
  };
}

function createFakePerformance({ navType = "reload", used = 52428800, total = 67108864, limit = 2147483648 } = {}) {
  return {
    memory: {
      usedJSHeapSize: used,
      totalJSHeapSize: total,
      jsHeapSizeLimit: limit,
    },
    getEntriesByType(type) {
      return type === "navigation" ? [{ type: navType }] : [];
    },
  };
}

async function readBeaconJson(data) {
  if (typeof data === "string") return JSON.parse(data);
  if (data && typeof data.text === "function") return JSON.parse(await data.text());
  throw new TypeError("Unexpected beacon payload type");
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

test("sanitizeMessage strips URLs, tokens, paths, non-printable chars and caps at 160 chars", () => {
  const dirty = [
    "Failed fetching https://secret.internal.example/api?token=abcd1234",
    "Authorization Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
    "file=/home/user/private/secret.txt",
    "win=C:\\Users\\Alice\\secret\\file.js",
    "raw=" + "A".repeat(48),
    "\u0000\u0007\n",
  ].join(" ");
  const clean = sanitizeMessage(dirty);
  assert.ok(clean);
  assert.ok(clean.length <= 160);
  assert.doesNotMatch(clean, /https:\/\//);
  assert.doesNotMatch(clean, /abcd1234/);
  assert.doesNotMatch(clean, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(clean, /\/home\/user/);
  assert.doesNotMatch(clean, /C:\\Users/);
  assert.doesNotMatch(clean, /[\u0000-\u001f\u007f-\u009f]/);
});

test("extractBasename returns only filename without directory, query, or fragment", () => {
  assert.equal(extractBasename("https://app.example.com/assets/main-abc123.js?v=1#line"), "main-abc123.js");
  assert.equal(extractBasename("/usr/src/app/bundle.mjs"), "bundle.mjs");
  assert.equal(extractBasename("C:\\app\\assets\\chunk.js?foo=bar"), "chunk.js");
  assert.equal(extractBasename(""), null);
  assert.equal(extractBasename(null), null);
});

test("client emits load beacon with unclean crash detection when prevUnloadReason is missing", async () => {
  const storage = createMemoryStorage({
    [STORAGE_KEY_LAST_SESSION_ID]: "prevdeadbeef0001",
  });
  const win = createFakeWindow(storage);
  const beacons = [];
  const t = createRendererTelemetry({
    windowImpl: win,
    documentImpl: createFakeDocument({ domCount: 123, buildVersion: "build-230" }),
    navigatorImpl: { sendBeacon(url, data) { beacons.push({ url, data }); return true; } },
    performanceImpl: createFakePerformance({ navType: "navigate" }),
    fetchImpl: null,
    now: () => 1_700_000_000_000,
    setIntervalImpl: () => 1,
    clearIntervalImpl: () => {},
  });

  t.start();
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].url, TELEMETRY_ENDPOINT);
  const payload = await readBeaconJson(beacons[0].data);
  assert.equal(payload.event, "load");
  assert.equal(payload.sessionId, t.sessionId);
  assert.equal(payload.prevSessionId, "prevdeadbeef0001");
  assert.equal(payload.prevUnloadReason, null);
  assert.equal(payload.prevUnloadAgeMs, null);
  assert.equal(payload.navType, "navigate");
  assert.equal(payload.heapUsedBytes, 52428800);
  assert.equal(payload.heapTotalBytes, 67108864);
  assert.equal(payload.heapLimitBytes, 2147483648);
  assert.equal(payload.domNodes, 123);
  assert.equal(payload.buildVersion, "build-230");

  // Previous unload markers cleared immediately after read so a crash reports null again.
  assert.equal(storage.getItem(STORAGE_KEY_LAST_SESSION_ID), t.sessionId);
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_REASON), null);
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_AT), null);
  t.dispose();
});

test("client records beforeunload and pagehide reasons and falls back to fetch keepalive", async () => {
  let clock = 10_000;
  const storage = createMemoryStorage({
    [STORAGE_KEY_LAST_SESSION_ID]: "prev0002",
    [STORAGE_KEY_LAST_UNLOAD_REASON]: "beforeunload",
    [STORAGE_KEY_LAST_UNLOAD_AT]: "9250",
  });
  const win = createFakeWindow(storage);
  win.__t3ReloadGuardPending = true;
  const fetchCalls = [];
  let intervalCb = null;

  const t = createRendererTelemetry({
    windowImpl: win,
    documentImpl: createFakeDocument({ domCount: 77, visibilityState: "hidden" }),
    navigatorImpl: { sendBeacon() { return false; } },
    performanceImpl: createFakePerformance({ navType: "reload" }),
    endpoint: TELEMETRY_ENDPOINT,
    fetchImpl: (url, opts) => {
      fetchCalls.push({ url, opts });
      return Promise.resolve({ ok: true });
    },
    now: () => clock,
    setIntervalImpl: (cb) => { intervalCb = cb; return 99; },
    clearIntervalImpl: () => { intervalCb = null; },
  });

  t.start();
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].opts.keepalive, true);
  assert.equal(fetchCalls[0].opts.method, "POST");
  const loadPayload = JSON.parse(fetchCalls[0].opts.body);
  assert.equal(loadPayload.prevUnloadReason, "beforeunload");
  assert.equal(loadPayload.prevUnloadAgeMs, 750);

  // Heartbeat
  clock = 40_000;
  intervalCb();
  assert.equal(fetchCalls.length, 2);
  const hbPayload = JSON.parse(fetchCalls[1].opts.body);
  assert.equal(hbPayload.event, "heartbeat");
  assert.equal(hbPayload.uptimeMs, 30_000);
  assert.equal(hbPayload.visibilityState, "hidden");

  // beforeunload
  clock = 55_000;
  win.dispatch("beforeunload");
  assert.equal(fetchCalls.length, 3);
  const buPayload = JSON.parse(fetchCalls[2].opts.body);
  assert.equal(buPayload.event, "beforeunload");
  assert.equal(buPayload.reloadGuardPending, true);
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_REASON), "beforeunload");
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_AT), "55000");

  // pagehide after beforeunload must preserve first recorded reason
  clock = 55_100;
  win.dispatch("pagehide", { persisted: true });
  assert.equal(fetchCalls.length, 4);
  const phPayload = JSON.parse(fetchCalls[3].opts.body);
  assert.equal(phPayload.event, "pagehide");
  assert.equal(phPayload.persisted, true);
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_REASON), "beforeunload");

  t.dispose();
  assert.equal(win.listenerCount("beforeunload"), 0);
  assert.equal(win.listenerCount("pagehide"), 0);
  assert.equal(win.listenerCount("error"), 0);
  assert.equal(win.listenerCount("unhandledrejection"), 0);
  assert.equal(intervalCb, null);
});

test("client error and unhandledrejection beacons sanitize and rate-limit to 5/min", async () => {
  let clock = 1_000;
  const storage = createMemoryStorage();
  const win = createFakeWindow(storage);
  const beacons = [];

  const t = createRendererTelemetry({
    windowImpl: win,
    documentImpl: createFakeDocument(),
    navigatorImpl: { sendBeacon(url, data) { beacons.push({ url, data }); return true; } },
    performanceImpl: createFakePerformance(),
    now: () => clock,
    setIntervalImpl: () => 1,
    clearIntervalImpl: () => {},
  });
  t.start();
  beacons.length = 0; // discard load beacon

  for (let i = 0; i < 8; i += 1) {
    win.dispatch("error", {
      message: `Boom ${i} https://example.com/secret?token=xyz123`,
      filename: "https://app.example.com/assets/chunk-99.js?v=2",
      lineno: 12,
      colno: 34,
    });
  }
  assert.equal(beacons.length, 5);
  const errPayload = await readBeaconJson(beacons[0].data);
  assert.equal(errPayload.event, "error");
  assert.equal(errPayload.source, "chunk-99.js");
  assert.equal(errPayload.lineno, 12);
  assert.equal(errPayload.colno, 34);
  assert.doesNotMatch(errPayload.message, /xyz123/);

  // After 60s window expires, unhandledrejection is allowed again.
  clock += 61_000;
  win.dispatch("unhandledrejection", { reason: new Error("rejected /var/private/file.key") });
  assert.equal(beacons.length, 6);
  const rejPayload = await readBeaconJson(beacons[5].data);
  assert.equal(rejPayload.event, "unhandledrejection");
  assert.doesNotMatch(rejPayload.message, /\/var\/private/);
  t.dispose();
});

test("validateTelemetryPayload allowlists event and navType and sanitizes strings", () => {
  assert.equal(validateTelemetryPayload(null).ok, false);
  assert.equal(validateTelemetryPayload({ event: "arbitrary", sessionId: "abc" }).ok, false);
  assert.equal(validateTelemetryPayload({ event: "load" }).ok, false);

  const ok = validateTelemetryPayload({
    event: "load",
    sessionId: "s1\u0007",
    navType: "weird-nav-type",
    prevSessionId: "s0",
    prevUnloadReason: null,
    heapUsedBytes: 10485760,
    domNodes: 500,
    message: "x".repeat(250),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.navType, "unknown");
  assert.equal(ok.data.sessionId, "s1");
  assert.equal(ok.data.message.length, 160);
});

test("resolveCorsOrigin restricts CORS to strict allowlist and blocks third-party origins", () => {
  assert.equal(resolveCorsOrigin("t3code://app"), "t3code://app");
  assert.equal(resolveCorsOrigin("http://localhost"), "http://localhost");
  assert.equal(resolveCorsOrigin("http://localhost:5173"), "http://localhost:5173");
  assert.equal(resolveCorsOrigin("http://127.0.0.1:9464"), "http://127.0.0.1:9464");
  assert.equal(resolveCorsOrigin("https://evil.example.com"), null);
  assert.equal(resolveCorsOrigin("http://evil.example.com"), null);
  assert.equal(resolveCorsOrigin("app://-"), null);
  assert.equal(resolveCorsOrigin("https://localhost:5173"), null);
  assert.equal(resolveCorsOrigin("https://telemetry.dynacom.dev", ["https://telemetry.dynacom.dev"]), "https://telemetry.dynacom.dev");
  assert.equal(resolveCorsOrigin("https://other.dynacom.dev", ["https://telemetry.dynacom.dev"]), null);
});

test("client supports explicit window.__T3_INFINITY_TELEMETRY_URL__ and runtime config discovery", async () => {
  const storage = createMemoryStorage();
  const win = createFakeWindow(storage);
  win.__T3_INFINITY_TELEMETRY_URL__ = "https://telemetry.example.com/@t3code/desktop-frontend-telemetry";
  const beacons = [];
  const t1 = createRendererTelemetry({
    windowImpl: win,
    documentImpl: createFakeDocument(),
    navigatorImpl: { sendBeacon(url, data) { beacons.push({ url, data }); return true; } },
    performanceImpl: createFakePerformance(),
    fetchImpl: null,
    setIntervalImpl: () => 1,
    clearIntervalImpl: () => {},
  });
  t1.start();
  assert.equal(beacons[0].url, "https://telemetry.example.com/@t3code/desktop-frontend-telemetry");
  t1.dispose();

  const win2 = createFakeWindow(createMemoryStorage());
  const beacons2 = [];
  const fetchUrls = [];
  let intervalCb = null;
  const t2 = createRendererTelemetry({
    windowImpl: win2,
    documentImpl: createFakeDocument(),
    navigatorImpl: { sendBeacon(url, data) { beacons2.push({ url, data }); return true; } },
    performanceImpl: createFakePerformance(),
    fetchImpl: async (url) => {
      fetchUrls.push(url);
      return {
        ok: true,
        json: async () => ({ telemetryUrl: "https://cfg.example.com/telemetry" }),
      };
    },
    setIntervalImpl: (cb) => { intervalCb = cb; return 2; },
    clearIntervalImpl: () => {},
  });
  t2.start();
  // Initial load uses default same-origin endpoint.
  assert.equal(beacons2[0].url, TELEMETRY_ENDPOINT);
  assert.deepEqual(fetchUrls, ["/t3-infinity-config.json"]);
  await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  intervalCb();
  assert.equal(beacons2[1].url, "https://cfg.example.com/telemetry");
  t2.dispose();
});

test("server handler enforces CORS, content-type, size cap, validation, rate limit, logs and metrics", async () => {
  const logs = [];
  const store = new RendererTelemetryStore({
    rateLimitMax: 3,
    rateLimitWindowMs: 60_000,
    logger: (line) => logs.push(JSON.parse(line)),
  });
  const handler = createRendererTelemetryHandler(store, { maxBodyBytes: MAX_TELEMETRY_BODY_BYTES });
  const srv = createServer((req, res) => {
    if (!handler(req, res)) {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}${TELEMETRY_ENDPOINT}`;

  try {
    // OPTIONS preflight from allowed origin
    const optRes = await fetch(baseUrl, {
      method: "OPTIONS",
      headers: { Origin: "t3code://app", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get("access-control-allow-origin"), "t3code://app");

    // OPTIONS preflight from arbitrary third-party origin must not reflect ACAO
    const badOptRes = await fetch(baseUrl, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(badOptRes.status, 204);
    assert.equal(badOptRes.headers.get("access-control-allow-origin"), null);

    // Wrong method
    assert.equal((await fetch(baseUrl, { method: "GET" })).status, 405);

    // Unsupported content-type
    assert.equal(
      (await fetch(baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/xml" },
        body: "<bad/>",
      })).status,
      415,
    );

    // Valid unclean load event as text/plain (sendBeacon default)
    const loadRes = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8", Origin: "t3code://app" },
      body: JSON.stringify({
        event: "load",
        sessionId: "sess-b",
        prevSessionId: "sess-a",
        prevUnloadReason: null,
        navType: "reload",
        heapUsedBytes: 104857600,
        domNodes: 900,
      }),
    });
    assert.equal(loadRes.status, 204);

    // Invalid JSON -> 400
    const badJsonRes = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    assert.equal(badJsonRes.status, 400);

    // Oversized body -> 413
    const bigRes = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "error", sessionId: "s", message: "a".repeat(3000) }),
    });
    assert.equal(bigRes.status, 413);

    // 4th request hits rate limit (rateLimitMax = 3)
    const rlRes = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "heartbeat", sessionId: "sess-b" }),
    });
    assert.equal(rlRes.status, 429);

    assert.equal(logs.length, 1);
    assert.equal(logs[0].event, "renderer_telemetry");
    assert.equal(logs[0].kind, "load");
    assert.equal(logs[0].uncleanPrev, true);
    assert.equal(logs[0].heapUsedMB, 100);
    assert.equal(logs[0].domNodes, 900);

    const prom = store.prometheusMetrics().join("\n");
    assert.match(prom, /^# TYPE t3_renderer_heap_used_bytes gauge$/m);
    assert.match(prom, /^t3_renderer_heap_used_bytes 104857600$/m);
    assert.match(prom, /^# TYPE t3_renderer_dom_nodes gauge$/m);
    assert.match(prom, /^t3_renderer_dom_nodes 900$/m);
    assert.match(prom, /^# TYPE t3_renderer_lifecycle_events_total counter$/m);
    assert.match(
      prom,
      /^t3_renderer_lifecycle_events_total\{event="load",nav_type="reload",unclean_prev="true"\} 1$/m,
    );
  } finally {
    srv.close();
  }
});

test("server.mjs exposes telemetry endpoint on frontend and metrics ports and Prometheus metrics", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "t3-rt-test-"));
  let proc;
  try {
    const clientDir = join(workDir, "client");
    mkdirSync(clientDir, { recursive: true });
    const html = "<!doctype html><html><body>ok</body></html>\n";
    writeFileSync(join(clientDir, "index.html"), html);
    const digest = createHash("sha256").update(html).digest("hex");
    writeFileSync(join(workDir, "assets.json"), JSON.stringify([["index.html", Buffer.byteLength(html), digest]]));

    const { privateKey } = generateKeyPairSync(keyType);
    const keyFile = join(workDir, "signing-key.b64");
    writeFileSync(keyFile, privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"));

    const frontendPort = await freePort();
    const metricsPort = await freePort();
    proc = spawn(process.execPath, ["src/server.mjs"], {
      cwd: rootDir,
      env: {
        ...process.env,
        ASSET_DIR: workDir,
        DRAIN_GRACE_MS: "0",
        FRONTEND_HOST: `127.0.0.1:${frontendPort}`,
        FRONTEND_PORT: String(frontendPort),
        METRICS_PORT: String(metricsPort),
        SIGNING_KEY_FILE: keyFile,
        T3_INFINITY_CONFIG_FILE: join(workDir, "missing.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutLines = [];
    const rl = createInterface({ input: proc.stdout });
    const ready = new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error("server startup timeout")), 10_000);
      rl.on("line", (line) => {
        stdoutLines.push(line);
        if (line.includes("T3 Desktop frontend fingerprint:")) {
          clearTimeout(timer);
          resolveReady();
        }
      });
      proc.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`server exited early with code ${code}`));
      });
    });
    await ready;

    const metricsBase = `http://127.0.0.1:${metricsPort}`;
    const frontendBase = `http://127.0.0.1:${frontendPort}`;

    // Frontend port accepts OPTIONS and POST /@t3code/desktop-frontend-telemetry directly.
    const frontendOpt = await fetch(frontendBase + TELEMETRY_ENDPOINT, {
      method: "OPTIONS",
      headers: { Origin: "t3code://app", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(frontendOpt.status, 204);
    assert.equal(frontendOpt.headers.get("access-control-allow-origin"), "t3code://app");

    const frontendBadOpt = await fetch(frontendBase + TELEMETRY_ENDPOINT, {
      method: "OPTIONS",
      headers: { Origin: "https://attacker.example", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(frontendBadOpt.status, 204);
    assert.equal(frontendBadOpt.headers.get("access-control-allow-origin"), null);

    const postRes = await fetch(frontendBase + TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        event: "load",
        sessionId: "e2e-session-2",
        prevSessionId: "e2e-session-1",
        prevUnloadReason: null,
        navType: "reload",
        heapUsedBytes: 41943040,
        domNodes: 321,
      }),
    });
    assert.equal(postRes.status, 204);

    // Frontend port still enforces payload validation and size cap.
    const invalidRes = await fetch(frontendBase + TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(invalidRes.status, 400);

    const oversizedRes = await fetch(frontendBase + TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "error", sessionId: "e2e-big", message: "z".repeat(3000) }),
    });
    assert.equal(oversizedRes.status, 413);

    // Metrics port also continues to accept POST /@t3code/desktop-frontend-telemetry.
    const metricsPostRes = await fetch(metricsBase + TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: "heartbeat",
        sessionId: "e2e-session-2",
      }),
    });
    assert.equal(metricsPostRes.status, 204);

    const metricsText = await (await fetch(metricsBase + "/metrics")).text();
    assert.match(metricsText, /^t3_renderer_heap_used_bytes 41943040$/m);
    assert.match(metricsText, /^t3_renderer_dom_nodes 321$/m);
    assert.match(
      metricsText,
      /^t3_renderer_lifecycle_events_total\{event="load",nav_type="reload",unclean_prev="true"\} 1$/m,
    );
    assert.match(
      metricsText,
      /^t3_renderer_lifecycle_events_total\{event="heartbeat",nav_type="unknown",unclean_prev="false"\} 1$/m,
    );

    const logLine = stdoutLines.find((l) => l.includes('"event":"renderer_telemetry"'));
    assert.ok(logLine, "expected structured renderer_telemetry log on stdout");
    const parsedLog = JSON.parse(logLine);
    assert.equal(parsedLog.sessionId, "e2e-session-2");
    assert.equal(parsedLog.uncleanPrev, true);
    assert.equal(parsedLog.heapUsedMB, 40);
  } finally {
    proc?.kill("SIGTERM");
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("mo-vgzlgj: renderer telemetry collects and exposes heapTotalBytes, heapLimitBytes, threadCount, and envCount", async () => {
  const storage = createMemoryStorage();
  const win = createFakeWindow(storage);
  win.__t3TelemetryCounters = { threadCount: 1342, envCount: 6 };
  const beacons = [];
  const t = createRendererTelemetry({
    windowImpl: win,
    documentImpl: createFakeDocument({ domCount: 3297, buildVersion: "build-240" }),
    navigatorImpl: { sendBeacon(url, data) { beacons.push({ url, data }); return true; } },
    performanceImpl: createFakePerformance({
      navType: "navigate",
      used: 90_000_000,
      total: 120_000_000,
      limit: 4_294_967_296,
    }),
    fetchImpl: null,
    heartbeatIntervalMs: 0,
  });

  t.start();
  assert.equal(beacons.length, 1);
  const loadPayload = await readBeaconJson(beacons[0].data);
  assert.equal(loadPayload.heapUsedBytes, 90_000_000);
  assert.equal(loadPayload.heapTotalBytes, 120_000_000);
  assert.equal(loadPayload.heapLimitBytes, 4_294_967_296);
  assert.equal(loadPayload.threadCount, 1342);
  assert.equal(loadPayload.envCount, 6);
  t.dispose();

  const validated = validateTelemetryPayload(loadPayload);
  assert.equal(validated.ok, true);
  assert.equal(validated.data.heapTotalBytes, 120_000_000);
  assert.equal(validated.data.heapLimitBytes, 4_294_967_296);
  assert.equal(validated.data.threadCount, 1342);
  assert.equal(validated.data.envCount, 6);

  // Invalid/out-of-range counters are stripped to null instead of rejecting payload.
  const badCounters = validateTelemetryPayload({
    event: "heartbeat",
    sessionId: "sess-bad-counters",
    threadCount: -5,
    envCount: 999_999,
  });
  assert.equal(badCounters.ok, true);
  assert.equal(badCounters.data.threadCount, null);
  assert.equal(badCounters.data.envCount, null);

  const logs = [];
  const store = new RendererTelemetryStore({ logger: (line) => logs.push(JSON.parse(line)) });
  store.record(validated.data);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].threadCount, 1342);
  assert.equal(logs[0].envCount, 6);
  assert.equal(logs[0].heapTotalMB, Math.round((120_000_000 / (1024 * 1024)) * 10) / 10);
  assert.equal(logs[0].heapLimitMB, 4096);

  const prom = store.prometheusMetrics().join("\n");
  assert.match(prom, /^t3_renderer_heap_used_bytes 90000000$/m);
  assert.match(prom, /^t3_renderer_heap_total_bytes 120000000$/m);
  assert.match(prom, /^t3_renderer_heap_limit_bytes 4294967296$/m);
  assert.match(prom, /^t3_renderer_thread_count 1342$/m);
  assert.match(prom, /^t3_renderer_env_count 6$/m);
});

test("mo-hivpoc: beforeunload telemetry records guardBlocked and userActivated without poisoning prevUnloadReason on blocked unloads", async () => {
  let clock = 20_000;
  const storage = createMemoryStorage();
  const win = createFakeWindow(storage);
  win.__t3ReloadGuardPending = true;
  const beacons = [];
  const navigatorImpl = {
    userActivation: { hasBeenActive: false },
    sendBeacon(url, data) {
      beacons.push({ url, data });
      return true;
    },
  };

  const t = createRendererTelemetry({
    windowImpl: win,
    documentImpl: createFakeDocument(),
    navigatorImpl,
    performanceImpl: createFakePerformance(),
    now: () => clock,
    heartbeatIntervalMs: 0,
  });

  t.start();
  // Blocked beforeunload (defaultPrevented === true): must log guardBlocked + userActivated
  // and must NOT write prevUnloadReason so a later crash is still detected as unclean.
  clock = 25_000;
  win.dispatch("beforeunload", { defaultPrevented: true });
  assert.equal(beacons.length, 2);
  const blockedPayload = await readBeaconJson(beacons[1].data);
  assert.equal(blockedPayload.event, "beforeunload");
  assert.equal(blockedPayload.guardBlocked, true);
  assert.equal(blockedPayload.userActivated, false);
  assert.equal(blockedPayload.reloadGuardPending, true);
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_REASON), null);

  // Server validation and structured log preserve guardBlocked and userActivated.
  const validated = validateTelemetryPayload(blockedPayload);
  assert.equal(validated.ok, true);
  assert.equal(validated.data.guardBlocked, true);
  assert.equal(validated.data.userActivated, false);
  const logs = [];
  const store = new RendererTelemetryStore({ logger: (line) => logs.push(JSON.parse(line)) });
  store.record(validated.data);
  assert.equal(logs[0].guardBlocked, true);
  assert.equal(logs[0].userActivated, false);

  // If the browser still proceeds to pagehide (e.g. Chromium ignoring beforeunload without sticky user activation),
  // pagehide still records the unload reason cleanly.
  clock = 25_020;
  win.dispatch("pagehide", { persisted: false });
  assert.equal(storage.getItem(STORAGE_KEY_LAST_UNLOAD_REASON), "pagehide");

  t.dispose();
});
