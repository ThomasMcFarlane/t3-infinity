import assert from "node:assert/strict";
import test from "node:test";

import { createPerfCapture, sanitizePerfPayload } from "../src/perf-capture.mjs";
import { PerfReportStore, sanitizePerfReport } from "../src/perf-report.mjs";

function payload(overrides = {}) {
  return {
    schemaVersion: 1, capturedAt: 0, trigger: "manual", durationMs: 5000,
    buildVersion: "0.1.19", viewport: { cssWidth: 100, cssHeight: 80, physicalWidth: 200, physicalHeight: 160, devicePixelRatio: 2 },
    environment: { userAgent: "test", platform: "test" }, longAnimationFrames: [], longTasks: [], profiler: null,
    raf: { callbackCount: 1, elapsedMs: 5, averageFrameMs: 5, maxFrameMs: 5 }, animations: [],
    backdropFilterCount: 0, willChangeCount: 0, domNodeCount: 1, iframeCount: 0, observers: { mutationCallbacks: 0, resizeCallbacks: 0 },
    ...overrides,
  };
}

test("perf capture sanitises sources and excludes message-like fields", () => {
  const report = sanitizePerfPayload(payload({ longAnimationFrames: [{ sourceURL: "https://example.test/app.js?token=secret#message", sourceFunctionName: "render", invoker: "requestAnimationFrame", duration: 12 }] }));
  assert.equal(Object.hasOwn(report.longAnimationFrames[0], "sourceURL"), false);
  assert.equal(Object.hasOwn(report, "message"), false);
  assert.equal(Object.hasOwn(report.longAnimationFrames[0], "text"), false);
  assert.equal(JSON.stringify(report).includes("secret"), false);
});

test("perf capture manual hook records a bounded snapshot and posts it", async () => {
  const posted = [];
  const callbacks = [];
  const body = { appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }, getElementsByTagName() { return []; }, documentElement: {} };
  const fakeDocument = {
    body,
    documentElement: {},
    createElement() { return { style: {}, dataset: {}, setAttribute() {}, addEventListener() {}, remove() {}, }; },
    querySelector() { return { content: "0.1.17" }; },
    querySelectorAll() { return []; },
    getElementsByTagName() { return []; },
    getAnimations() { return []; },
  };
  let clock = 0;
  const fakeWindow = {
    __T3_INFINITY_PERF_TOKEN: "test-perf-token-0123456789",
    innerWidth: 100, innerHeight: 80, devicePixelRatio: 2, navigator: { userAgent: "ua", platform: "platform" },
    requestAnimationFrame(callback) { callbacks.push(callback); return callbacks.length; },
    cancelAnimationFrame() {},
    PerformanceObserver: class { constructor(callback) { this.callback = callback; } observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  const perfReportUrl = "https://metrics.example.test/t3-infinity-perf-report";
  const capture = createPerfCapture({
    windowImpl: fakeWindow, documentImpl: fakeDocument, perfReportUrl,
    async fetchImpl(url, init) {
      posted.push({ url, method: init.method, body: JSON.parse(init.body) });
      return { status: 202 };
    },
    now: () => clock, wallNow: () => 0, setTimeoutImpl: (resolve) => { clock += 5000; resolve(); },
  });
  const report = await fakeWindow.__t3InfinityPerfCapture();
  assert.equal(report.buildVersion, "0.1.17");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, perfReportUrl);
  assert.equal(posted[0].method, "POST");
  assert.equal(posted[0].body.trigger, "manual");
  assert.equal(report.delivery, "accepted");
  capture.dispose();
});

test("perf report store validates strict payloads, rate limits and keeps a ring", () => {
  const store = new PerfReportStore({ maxReports: 2, rateLimitMs: 100 });
  assert.throws(() => sanitizePerfReport({ ...payload(), unexpected: true }), /unknown perf report field/);
  assert.equal(store.add(payload(), "client", 1000).accepted, true);
  assert.equal(store.add(payload(), "client", 1050).rateLimited, true);
  assert.equal(store.add(payload(), "client", 1100).accepted, true);
  assert.equal(store.add(payload(), "client", 1200).accepted, true);
  assert.equal(store.list().length, 2);
});

test("perf capture has zero idle rAF work, isolates capture windows, and disposes active work", async () => {
  let rafCalls = 0;
  let timerResolve;
  const documentImpl = { body: { appendChild() {} }, documentElement: {}, createElement() { return { style: {}, dataset: {}, setAttribute() {}, addEventListener() {}, remove() {} }; }, querySelector() { return { content: "0.1.19" }; }, querySelectorAll() { return []; }, getElementsByTagName() { return []; }, getAnimations() { return []; } };
  const windowImpl = { innerWidth: 1, innerHeight: 1, devicePixelRatio: 1, location: { search: "" }, requestAnimationFrame() { rafCalls += 1; return 1; }, cancelAnimationFrame() {}, PerformanceObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} } };
  const capture = createPerfCapture({ windowImpl, documentImpl, fetchImpl: async () => ({ status: 202 }), setTimeoutImpl: (resolve) => { timerResolve = resolve; return 1; }, clearTimeoutImpl() {} });
  assert.equal(rafCalls, 0);
  const pending = windowImpl.__t3InfinityPerfCapture();
  assert.equal(rafCalls, 1);
  capture.dispose();
  assert.equal(await pending, null);
  assert.equal(rafCalls, 1);
});

test("perf sanitisation removes every free-text attribution, URL and profiler label", () => {
  const report = sanitizePerfPayload(payload({
    environment: { userAgent: "private", platform: "private" },
    longTasks: [{ sourceURL: "https://private.test/a?secret=x", sourceFunctionName: "private", invoker: "private", invokerType: "private", scripts: [{ sourceURL: "https://private.test/b", sourceFunctionName: "private", invoker: "private" }] }],
    profiler: { sampleInterval: 10, samples: [{ timestamp: 1, stack: [{ file: "private", function: "private", line: 4 }] }], topSelfTime: [{ file: "private", function: "private", line: 4, selfTimeMs: 1 }] },
    animations: [{ playState: "running", animationName: "private", targetTag: "DIV", targetClass: "private", width: 1, height: 2 }],
  }));
  assert.deepEqual(report.environment, {});
  assert.equal(JSON.stringify(report).includes("private"), false);
  assert.equal(JSON.stringify(report).includes("private.test"), false);
});

test("non-empty reports round-trip with numeric attribution and no source or DOM labels", () => {
  const entry = { startTime: 1, duration: 75, sourceURL: "private", invoker: "private",
    scripts: [{ duration: 55, sourceCharPosition: 7, sourceFunctionName: "private" }] };
  const report = sanitizePerfPayload({
    buildVersion: "0.1.19-private", longAnimationFrames: [entry], longTasks: [entry],
    animations: [{ playState: "running", animationName: "private", targetClass: "private", width: 10, height: 20 }],
    profiler: { frames: [{ frameId: 1, resourceId: 0, name: "private", line: 2, column: 3 }],
      samples: [{ timestamp: 10, stack: [1] }], topSelfTime: [{ frameId: 1, line: 2, selfTimeMs: 10 }] },
  });
  assert.deepEqual(sanitizePerfReport(report), report);
  assert.equal(JSON.stringify(report).includes("private"), false);
  assert.deepEqual(report.longAnimationFrames[0].scripts, [{ duration: 55, sourceCharPosition: 7 }]);
  report.profiler.frames[0].name = "";
  assert.throws(() => sanitizePerfReport(report), /unknown profiler frame/);
});

test("a dense sample trace stays within the wire limit and preserves summary attribution", () => {
  const report = sanitizePerfPayload({ profiler: {
    frames: [{ frameId: 1 }, { frameId: 2 }],
    samples: Array.from({ length: 10_000 }, (_, timestamp) => ({ timestamp, stack: Array(32).fill(1) })),
    topSelfTime: [{ frameId: 2, selfTimeMs: 50 }],
  } });
  assert.ok(report.profiler.samples.length > 0 && report.profiler.samples.length < 10_000);
  assert.deepEqual(report.profiler.frames.map(f => f.frameId), [1, 2]);
  assert.deepEqual(sanitizePerfReport(report), report);
});

function captureFixture({ stop, fetchImpl } = {}) {
  const counts = { starts: 0, stops: 0, posts: 0, disconnected: 0 };
  const performanceObservers = new Map();
  let clock = 10_000, tick, frame;
  const doc = new EventTarget();
  doc.documentElement = {};
  class Observer {
    constructor(callback) { this.callback = callback; }
    observe() {}
    disconnect() { counts.disconnected++; }
  }
  const win = {
    __T3_INFINITY_PERF_TOKEN: "test-perf-token-0123456789",
    PerformanceObserver: class extends Observer {
      observe({ type, buffered }) {
        performanceObservers.set(type, { buffered, fire: entries => this.callback({ getEntries: () => entries }) });
      }
    },
    MutationObserver: Observer, ResizeObserver: Observer,
    Profiler: class {
      constructor() { counts.starts++; }
      stop() { counts.stops++; return stop?.(); }
    },
    requestAnimationFrame(callback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = null; },
  };
  const capture = createPerfCapture({
    windowImpl: win, documentImpl: doc, now: () => clock,
    setTimeoutImpl(callback) { tick = callback; return 1; },
    clearTimeoutImpl() { tick = null; },
    fetchImpl: (url, init) => {
      if (init.method === "POST") counts.posts++;
      return fetchImpl?.(url, init) ?? Response.json({});
    },
  });
  return {
    counts, win, doc, capture, performanceObservers,
    advance(ms) { clock += ms; },
    finish() { clock += 5_000; tick(); },
    frame(ts) { frame(ts); },
    idle() { return !tick && !frame; },
  };
}

test("packaged Desktop without a collector only requests signed config and keeps the latest snapshot", async () => {
  const requests = [];
  const f = captureFixture({ fetchImpl(path, init) {
    const url = new URL(path, "t3code://app/");
    requests.push([init.method, url.href, init.headers]);
    // Packaged FrontendServer forwards only GET to the signed listener.
    return init.method === "GET" ? Response.json({}) : new Response(null, { status: 404 });
  } });
  assert.deepEqual(requests, []);
  const pending = f.win.__t3InfinityPerfCapture();
  f.finish();
  const snapshot = await pending;
  assert.deepEqual(requests, [["GET", "t3code://app/t3-infinity-config.json", undefined]]);
  assert.equal(snapshot.delivery, "disabled");
  assert.equal(f.win.__t3InfinityPerf, snapshot);
  delete f.win.__T3_INFINITY_PERF_TOKEN;
  const next = f.capture.trigger();
  f.finish();
  const local = await next;
  assert.notEqual(local, snapshot);
  assert.equal(f.win.__t3InfinityPerf, local);
  assert.equal(local.delivery, "disabled");
  assert.equal(requests.length, 1);
  f.capture.dispose();
  assert.equal("__t3InfinityPerf" in f.win, false);
});

test("perf capture never posts to invalid overrides or falls back after a config error", async () => {
  const calls = [];
  const f = captureFixture({ fetchImpl(path, init) {
    calls.push([path, init.method]);
    throw new Error("config unavailable");
  } });
  for (const value of ["/t3-infinity-perf-report", "//metrics.example.test/report", "t3code://app/report",
    "https://user@metrics.example.test/report", "https://metrics.example.test/report?key=x", undefined]) {
    f.win.__T3_INFINITY_PERF_REPORT_URL = value;
    const pending = f.capture.trigger();
    f.finish();
    assert.equal((await pending).delivery, "disabled");
  }
  assert.deepEqual(calls, [["/t3-infinity-config.json", "GET"]]);
  f.capture.dispose();
});

test("perf disposal during signed config parsing prevents late submission", async () => {
  const parsing = Promise.withResolvers();
  const config = Promise.withResolvers();
  const f = captureFixture({ fetchImpl(path, init) {
    return { ok: true, json() { parsing.resolve(init.signal); return config.promise; } };
  } });
  const pending = f.capture.trigger();
  f.finish();
  const signal = await parsing.promise;
  f.capture.dispose();
  assert.equal(signal.aborted, true);
  config.resolve({ perfReportUrl: "https://metrics.example.test/report" });
  assert.equal(await pending, null);
  assert.equal(f.counts.posts, 0);
  assert.equal("__t3InfinityPerf" in f.win, false);
});

test("perf detection is opt-in, ignores historical or overlapping tasks and expires on visibility or timeout", () => {
  const f = captureFixture();
  assert.equal(f.performanceObservers.size, 0);
  assert.ok(f.idle());
  f.capture.start();
  const first = f.performanceObservers.get("longtask");
  assert.equal(first.buffered, false);
  f.advance(500);
  first.fire([{ startTime: 0, duration: 180 }, { startTime: 5100, duration: 160 },
    { startTime: 10_000, duration: 180 }, { startTime: 10_000, duration: 180 }]);
  assert.equal(f.counts.starts, 0);
  f.doc.dispatchEvent(new Event("visibilitychange"));
  assert.ok(f.idle());
  first.fire([{ startTime: 10_200, duration: 200 }]);
  f.capture.start();
  f.advance(2100);
  f.performanceObservers.get("longtask").fire([{ startTime: 10_500, duration: 400 }]);
  assert.ok(f.idle());
  assert.equal(f.counts.starts, 0);
  f.capture.start();
  f.advance(500);
  f.performanceObservers.get("longtask").fire([{ startTime: 12_600, duration: 180 }, { startTime: 12_900, duration: 160 }]);
  assert.equal(f.counts.starts, 1);
  f.capture.dispose();
  assert.ok(f.idle());
});

test("perf observer data is window-local, capped during collection and counts the first frame", async () => {
  const f = captureFixture();
  const pending = f.capture.trigger();
  f.frame(10); f.frame(20); f.frame(40);
  f.advance(1000);
  const tasks = f.performanceObservers.get("longtask");
  const entries = Array.from({ length: 200 }, () => ({ startTime: 10_001, duration: 55 }));
  tasks.fire([{ startTime: 9990, duration: 500 }, ...entries,
    { get startTime() { throw new Error("accessed an entry past the cap"); } }]);
  f.finish();
  const first = await pending;
  assert.equal(first.longTasks.length, 200);
  assert.equal(first.longTasks[0].duration, 55);
  assert.equal(first.raf.callbackCount, 3);
  assert.equal(first.raf.averageFrameMs, 15);
  assert.equal(f.counts.disconnected, 4);
  assert.ok(f.idle());
  const second = f.capture.trigger();
  tasks.fire(entries);
  f.finish();
  const result = await second;
  assert.equal(result.raf.callbackCount, 0);
  assert.deepEqual(result.longTasks, []);
  f.capture.dispose();
});

test("perf disposal stops all observers, timer, frame and profiler once before timeout", async () => {
  const f = captureFixture();
  const pending = f.capture.trigger();
  f.capture.dispose();
  f.capture.dispose();
  assert.equal(await pending, null);
  assert.ok(f.idle());
  assert.deepEqual(f.counts, { starts: 1, stops: 1, posts: 0, disconnected: 4 });
  assert.equal("__t3InfinityPerfCaptureButton" in f.win, false);
  assert.equal("__t3InfinityPerfCapture" in f.win, false);
});

test("perf disposal during profiler shutdown suppresses delivery", async () => {
  const stopping = Promise.withResolvers();
  const trace = Promise.withResolvers();
  const f = captureFixture({ stop() { stopping.resolve(); return trace.promise; } });
  const pending = f.capture.trigger();
  f.finish();
  await stopping.promise;
  f.capture.dispose();
  trace.resolve({ samples: [] });
  assert.equal(await pending, null);
  assert.deepEqual(f.counts, { starts: 1, stops: 1, posts: 0, disconnected: 4 });
});

test("perf disposal aborts in-flight delivery and suppresses late success", async () => {
  const uploading = Promise.withResolvers();
  const response = Promise.withResolvers();
  const f = captureFixture({ fetchImpl(url, init) { uploading.resolve(init.signal); return response.promise; } });
  f.win.__T3_INFINITY_PERF_REPORT_URL = "https://metrics.example.test/report";
  const pending = f.capture.trigger();
  f.finish();
  const signal = await uploading.promise;
  assert.equal(f.counts.posts, 1);
  f.capture.dispose();
  assert.equal(signal.aborted, true);
  response.resolve({ status: 202 });
  assert.equal(await pending, null);
  assert.equal(f.counts.stops, 1);
});
