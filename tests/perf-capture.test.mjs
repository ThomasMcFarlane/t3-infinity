import assert from "node:assert/strict";
import test from "node:test";

import { createPerfCapture, sanitizePerfPayload } from "../src/perf-capture.mjs";
import { PerfReportStore, sanitizePerfReport } from "../src/perf-report.mjs";

function payload(overrides = {}) {
  return {
    schemaVersion: 1, capturedAt: new Date(0).toISOString(), trigger: "manual", durationMs: 5000,
    buildVersion: "0.1.19", viewport: { cssWidth: 100, cssHeight: 80, physicalWidth: 200, physicalHeight: 160, devicePixelRatio: 2 },
    environment: { userAgent: "test", platform: "test" }, longAnimationFrames: [], longTasks: [], profiler: null,
    raf: { callbackCount: 1, elapsedMs: 5, averageFrameMs: 5, maxFrameMs: 5 }, animations: [],
    backdropFilterCount: 0, willChangeCount: 0, domNodeCount: 1, iframeCount: 0, observers: { mutationCallbacks: 0, resizeCallbacks: 0 },
    ...overrides,
  };
}

test("perf capture sanitises sources and excludes message-like fields", () => {
  const report = sanitizePerfPayload(payload({ longAnimationFrames: [{ sourceURL: "https://example.test/app.js?token=secret#message", sourceFunctionName: "render", invoker: "requestAnimationFrame", duration: 12 }] }));
  assert.equal(report.longAnimationFrames[0].sourceURL, "https://example.test/app.js");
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
    innerWidth: 100, innerHeight: 80, devicePixelRatio: 2, navigator: { userAgent: "ua", platform: "platform" },
    requestAnimationFrame(callback) { callbacks.push(callback); return callbacks.length; },
    cancelAnimationFrame() {},
    PerformanceObserver: class { constructor(callback) { this.callback = callback; } observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  const capture = createPerfCapture({ windowImpl: fakeWindow, documentImpl: fakeDocument, fetchImpl: async (_url, init) => { posted.push(JSON.parse(init.body)); }, now: () => clock, wallNow: () => 0, setTimeoutImpl: (resolve) => { clock += 5000; resolve(); } });
  const report = await fakeWindow.__t3InfinityPerfCapture();
  assert.equal(report.buildVersion, "0.1.17");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].trigger, "manual");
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
