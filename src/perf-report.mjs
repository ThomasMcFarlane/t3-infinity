import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PERF_REPORT_PATH = "/t3-infinity-perf-report";
export const PERF_REPORTS_PATH = "/t3-infinity-perf-reports";
export const MAX_PERF_REPORT_BYTES = 256 * 1024;
export const MAX_PERF_REPORTS = 20;
export const PERF_REPORT_RATE_LIMIT_MS = 5_000;

const TOP_LEVEL_KEYS = new Set([
  "schemaVersion", "capturedAt", "trigger", "durationMs", "buildVersion", "viewport",
  "environment", "longAnimationFrames", "longTasks", "profiler", "raf", "animations",
  "backdropFilterCount", "willChangeCount", "domNodeCount", "iframeCount", "observers",
]);
const ENTRY_KEYS = new Set([
  "startTime", "duration", "blockingDuration", "styleAndLayoutStart", "renderStart",
  "sourceURL", "sourceFunctionName", "sourceCharPosition", "invoker", "invokerType", "scripts",
]);

function finite(value, fallback = 0, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value)) : fallback;
}

function text(value, max = 256) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function rejectUnknownKeys(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`unknown ${label} field: ${key}`);
  }
}

function cleanViewport(value) {
  rejectUnknownKeys(value, new Set(["cssWidth", "cssHeight", "physicalWidth", "physicalHeight", "devicePixelRatio"]), "viewport");
  return {
    cssWidth: finite(value.cssWidth, 0, 0, 16_384),
    cssHeight: finite(value.cssHeight, 0, 0, 16_384),
    physicalWidth: finite(value.physicalWidth, 0, 0, 32_768),
    physicalHeight: finite(value.physicalHeight, 0, 0, 32_768),
    devicePixelRatio: finite(value.devicePixelRatio, 1, 0.1, 8),
  };
}

function cleanEntry(value) {
  rejectUnknownKeys(value, ENTRY_KEYS, "performance entry");
  return {
    startTime: finite(value.startTime, 0, 0, 86_400_000),
    duration: finite(value.duration, 0, 0, 60_000),
    blockingDuration: finite(value.blockingDuration, 0, 0, 60_000),
    styleAndLayoutStart: finite(value.styleAndLayoutStart, 0, 0, 86_400_000),
    renderStart: finite(value.renderStart, 0, 0, 86_400_000),
    sourceURL: text(value.sourceURL, 512).split(/[?#]/, 1)[0],
    sourceFunctionName: text(value.sourceFunctionName, 256),
    sourceCharPosition: finite(value.sourceCharPosition, 0, 0, 10_000_000),
    invoker: text(value.invoker, 256),
    invokerType: text(value.invokerType, 128),
    scripts: Array.isArray(value.scripts) ? value.scripts.slice(0, 32).map((script) => {
      rejectUnknownKeys(script, new Set(["sourceURL", "sourceFunctionName", "sourceCharPosition", "invoker", "invokerType", "duration"]), "script attribution");
      return {
        sourceURL: text(script.sourceURL, 512).split(/[?#]/, 1)[0], sourceFunctionName: text(script.sourceFunctionName, 256),
        sourceCharPosition: finite(script.sourceCharPosition, 0, 0, 10_000_000), invoker: text(script.invoker, 256),
        invokerType: text(script.invokerType, 128), duration: finite(script.duration, 0, 0, 60_000),
      };
    }) : [],
  };
}

function cleanAnimation(value) {
  rejectUnknownKeys(value, new Set(["playState", "animationName", "targetTag", "targetClass", "width", "height"]), "animation");
  return {
    playState: text(value.playState, 32),
    animationName: text(value.animationName, 128),
    targetTag: text(value.targetTag, 32),
    targetClass: text(value.targetClass, 256),
    width: finite(value.width, 0, 0, 16_384),
    height: finite(value.height, 0, 0, 16_384),
  };
}

export function sanitizePerfReport(value) {
  rejectUnknownKeys(value, TOP_LEVEL_KEYS, "perf report");
  if (value.schemaVersion !== 1) throw new Error("unsupported perf report schema");
  if (value.trigger !== "manual" && value.trigger !== "auto") throw new Error("invalid perf report trigger");
  const report = {
    schemaVersion: 1,
    capturedAt: text(value.capturedAt, 64),
    trigger: value.trigger,
    durationMs: finite(value.durationMs, 0, 0, 10_000),
    buildVersion: text(value.buildVersion, 64),
    viewport: cleanViewport(value.viewport),
    environment: (() => {
      rejectUnknownKeys(value.environment, new Set(["userAgent", "platform"]), "environment");
      return { userAgent: text(value.environment.userAgent, 512), platform: text(value.environment.platform, 128) };
    })(),
    longAnimationFrames: Array.isArray(value.longAnimationFrames) ? value.longAnimationFrames.slice(0, 200).map(cleanEntry) : [],
    longTasks: Array.isArray(value.longTasks) ? value.longTasks.slice(0, 200).map(cleanEntry) : [],
    profiler: (() => {
      if (value.profiler == null) return null;
      rejectUnknownKeys(value.profiler, new Set(["sampleInterval", "samples", "topSelfTime"]), "profiler");
      return {
        sampleInterval: finite(value.profiler.sampleInterval, 10, 1, 1000),
        samples: Array.isArray(value.profiler.samples) ? value.profiler.samples.slice(0, 10_000).map((sample) => {
          rejectUnknownKeys(sample, new Set(["timestamp", "stack"]), "profiler sample");
          return {
            timestamp: finite(sample.timestamp, 0, 0, 86_400_000),
            stack: Array.isArray(sample.stack) ? sample.stack.slice(0, 32).map((frame) => {
              rejectUnknownKeys(frame, new Set(["file", "function", "line"]), "profiler frame");
              return { file: text(frame.file, 512).split(/[?#]/, 1)[0], function: text(frame.function, 256), line: finite(frame.line, 0, 0, 10_000_000) };
            }) : [],
          };
        }) : [],
        topSelfTime: Array.isArray(value.profiler.topSelfTime) ? value.profiler.topSelfTime.slice(0, 100).map((frame) => {
          rejectUnknownKeys(frame, new Set(["file", "function", "line", "selfTimeMs"]), "profiler summary");
          return { file: text(frame.file, 512).split(/[?#]/, 1)[0], function: text(frame.function, 256), line: finite(frame.line, 0, 0, 10_000_000), selfTimeMs: finite(frame.selfTimeMs, 0, 0, 60_000) };
        }) : [],
      };
    })(),
    raf: (() => {
      rejectUnknownKeys(value.raf, new Set(["callbackCount", "elapsedMs", "averageFrameMs", "maxFrameMs"]), "raf");
      return {
        callbackCount: finite(value.raf.callbackCount, 0, 0, 100_000),
        elapsedMs: finite(value.raf.elapsedMs, 0, 0, 10_000),
        averageFrameMs: finite(value.raf.averageFrameMs, 0, 0, 10_000),
        maxFrameMs: finite(value.raf.maxFrameMs, 0, 0, 10_000),
      };
    })(),
    animations: Array.isArray(value.animations) ? value.animations.slice(0, 200).map(cleanAnimation) : [],
    backdropFilterCount: finite(value.backdropFilterCount, 0, 0, 100_000),
    willChangeCount: finite(value.willChangeCount, 0, 0, 100_000),
    domNodeCount: finite(value.domNodeCount, 0, 0, 10_000_000),
    iframeCount: finite(value.iframeCount, 0, 0, 100_000),
    observers: (() => {
      rejectUnknownKeys(value.observers, new Set(["mutationCallbacks", "resizeCallbacks"]), "observers");
      return {
        mutationCallbacks: finite(value.observers.mutationCallbacks, 0, 0, 100_000),
        resizeCallbacks: finite(value.observers.resizeCallbacks, 0, 0, 100_000),
      };
    })(),
  };
  const encoded = Buffer.byteLength(JSON.stringify(report), "utf8");
  if (encoded > MAX_PERF_REPORT_BYTES) throw new Error("perf report exceeds size limit");
  return report;
}

export class PerfReportStore {
  #reports = [];
  #lastByAddress = new Map();
  constructor({ maxReports = MAX_PERF_REPORTS, rateLimitMs = PERF_REPORT_RATE_LIMIT_MS, reportDir = "" } = {}) {
    this.maxReports = maxReports;
    this.rateLimitMs = rateLimitMs;
    this.reportDir = reportDir;
  }
  add(value, address = "unknown", now = Date.now()) {
    const last = this.#lastByAddress.get(address) ?? 0;
    if (now - last < this.rateLimitMs) return { accepted: false, rateLimited: true };
    const report = sanitizePerfReport(value);
    this.#lastByAddress.set(address, now);
    const stored = { receivedAt: new Date(now).toISOString(), report };
    this.#reports.push(stored);
    while (this.#reports.length > this.maxReports) this.#reports.shift();
    if (this.reportDir) {
      mkdirSync(this.reportDir, { recursive: true });
      writeFileSync(join(this.reportDir, `${now}-${this.#reports.length}.json`), JSON.stringify(stored) + "\n", { mode: 0o600 });
    }
    return { accepted: true, stored };
  }
  list() { return this.#reports.slice().reverse(); }
}
