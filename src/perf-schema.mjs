export const PERF_REPORT_PATH = "/t3-infinity-perf-report";
export const PERF_REPORTS_PATH = "/t3-infinity-perf-reports";

// The signed config is public to the renderer. Keep credentials out of it
// and never resolve a submission against Desktop's GET-only t3code: proxy.
export function parsePerfReportUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return undefined;
    return url.href;
  } catch { return undefined; }
}

export const MAX_PERF_REPORT_BYTES = 256 * 1024;
const TOP_LEVEL_KEYS = new Set(["schemaVersion","capturedAt","trigger","durationMs","buildVersion","viewport","environment","longAnimationFrames","longTasks","profiler","raf","animations","backdropFilterCount","willChangeCount","domNodeCount","iframeCount","observers"]);
const ENTRY_KEYS = new Set(["startTime","duration","blockingDuration","styleAndLayoutStart","renderStart","sourceCharPosition","scripts"]);
const SCRIPT_KEYS = new Set(["sourceCharPosition","duration"]);
const VIEWPORT_KEYS = new Set(["cssWidth","cssHeight","physicalWidth","physicalHeight","devicePixelRatio"]);
const RAF_KEYS = new Set(["callbackCount","elapsedMs","averageFrameMs","maxFrameMs"]);
const OBSERVER_KEYS = new Set(["mutationCallbacks","resizeCallbacks"]);
const ANIMATION_KEYS = new Set(["playState","width","height"]);
const PROFILER_KEYS = new Set(["sampleInterval","samples","frames","topSelfTime"]);
const SAMPLE_KEYS = new Set(["timestamp","stack"]);
const FRAME_KEYS = new Set(["frameId","resourceId","line","column"]);
const SUMMARY_KEYS = new Set(["frameId","line","selfTimeMs"]);
const ANIMATION_STATES = new Set(["idle","running","paused","finished"]);
export const MAX_ENTRIES = 200;
export const MAX_SAMPLES = 10_000;
export const MAX_STACK_DEPTH = 32;
export const MAX_SELF_TIME = 100;
const MAX_POSITION = 10_000_000;
const MAX_ID = 1_000_000;
const MAX_TIMESTAMP = 86_400_000;

function number(value, max, min = 0, fallback = 0) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function list(value, limit, project) {
  return Array.isArray(value) ? value.slice(0, limit).map(project) : [];
}

// Project browser objects by allow-list. On ingestion reject unexpected fields
// as well, so a future client cannot silently send free text to the collector.
function check(value, keys, label, strict) {
  if (!strict) return;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(label + " must be an object");
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) throw new Error("unknown " + label + " field: " + key);
  }
}

export function projectEntry(entry, strict = false) {
  check(entry, ENTRY_KEYS, "performance entry", strict);
  return {
    startTime: number(entry.startTime, MAX_TIMESTAMP),
    duration: number(entry.duration, 60_000),
    blockingDuration: number(entry.blockingDuration, 60_000),
    styleAndLayoutStart: number(entry.styleAndLayoutStart, MAX_TIMESTAMP),
    renderStart: number(entry.renderStart, MAX_TIMESTAMP),
    sourceCharPosition: number(entry.sourceCharPosition, MAX_POSITION),
    scripts: list(entry.scripts, 32, script => {
      check(script, SCRIPT_KEYS, "script attribution", strict);
      return {
        sourceCharPosition: number(script.sourceCharPosition, MAX_POSITION),
        duration: number(script.duration, 60_000),
      };
    }),
  };
}

function profiler(value, strict) {
  if (value == null) return null;
  check(value, PROFILER_KEYS, "profiler", strict);
  return {
    sampleInterval: number(value.sampleInterval, 1000, 1, 10),
    samples: list(value.samples, MAX_SAMPLES, sample => {
      check(sample, SAMPLE_KEYS, "profiler sample", strict);
      return {
        timestamp: number(sample.timestamp, MAX_TIMESTAMP),
        stack: list(sample.stack, MAX_STACK_DEPTH, id => number(id, MAX_ID)),
      };
    }),
    frames: list(value.frames, MAX_SAMPLES, frame => {
      check(frame, FRAME_KEYS, "profiler frame", strict);
      return {
        frameId: number(frame.frameId, MAX_ID),
        resourceId: number(frame.resourceId, MAX_ID, -1, -1),
        line: number(frame.line, MAX_POSITION),
        column: number(frame.column, MAX_POSITION),
      };
    }),
    topSelfTime: list(value.topSelfTime, MAX_SELF_TIME, frame => {
      check(frame, SUMMARY_KEYS, "profiler summary", strict);
      return {
        frameId: number(frame.frameId, MAX_ID),
        line: number(frame.line, MAX_POSITION),
        selfTimeMs: number(frame.selfTimeMs, 60_000),
      };
    }),
  };
}

export function projectPerfReport(value, { strict = false } = {}) {
  check(value, TOP_LEVEL_KEYS, "perf report", strict);
  if (strict && value.schemaVersion !== 1) throw new Error("unsupported perf report schema");
  if (strict && !["manual", "auto"].includes(value.trigger)) throw new Error("invalid perf report trigger");
  check(value.viewport, VIEWPORT_KEYS, "viewport", strict);
  check(value.raf, RAF_KEYS, "raf", strict);
  check(value.observers, OBSERVER_KEYS, "observers", strict);
  const version = value.buildVersion;
  const validBuild = typeof version === "string" &&
    /^(?:[0-9]+\.[0-9]+\.[0-9]+(?:-nightly\.[0-9]{8}\.[0-9]+)?|[a-f0-9]{64})$/.test(version);
  return {
    schemaVersion: 1,
    capturedAt: number(value.capturedAt, 8_640_000_000_000_000),
    trigger: value.trigger === "auto" ? "auto" : "manual",
    durationMs: number(value.durationMs, 10_000),
    buildVersion: validBuild ? version : "unknown",
    viewport: {
      cssWidth: number(value.viewport?.cssWidth, 16384),
      cssHeight: number(value.viewport?.cssHeight, 16384),
      physicalWidth: number(value.viewport?.physicalWidth, 32768),
      physicalHeight: number(value.viewport?.physicalHeight, 32768),
      devicePixelRatio: number(value.viewport?.devicePixelRatio, 8, 0.1, 1),
    },
    environment: {},
    longAnimationFrames: list(value.longAnimationFrames, MAX_ENTRIES, entry => projectEntry(entry, strict)),
    longTasks: list(value.longTasks, MAX_ENTRIES, entry => projectEntry(entry, strict)),
    profiler: profiler(value.profiler, strict),
    raf: {
      callbackCount: number(value.raf?.callbackCount, 100_000),
      elapsedMs: number(value.raf?.elapsedMs, 10_000),
      averageFrameMs: number(value.raf?.averageFrameMs, 10_000),
      maxFrameMs: number(value.raf?.maxFrameMs, 10_000),
    },
    animations: list(value.animations, MAX_ENTRIES, animation => {
      check(animation, ANIMATION_KEYS, "animation", strict);
      return {
        playState: ANIMATION_STATES.has(animation.playState) ? animation.playState : "idle",
        width: number(animation.width, 16384),
        height: number(animation.height, 16384),
      };
    }),
    backdropFilterCount: number(value.backdropFilterCount, 100_000),
    willChangeCount: number(value.willChangeCount, 100_000),
    domNodeCount: number(value.domNodeCount, 10_000_000),
    iframeCount: number(value.iframeCount, 100_000),
    observers: {
      mutationCallbacks: number(value.observers?.mutationCallbacks, 100_000),
      resizeCallbacks: number(value.observers?.resizeCallbacks, 100_000),
    },
  };
}
