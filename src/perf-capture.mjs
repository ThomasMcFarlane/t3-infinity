const CAPTURE_DURATION_MS = 5_000;
const AUTO_COOLDOWN_MS = 5 * 60_000;
const BURST_WINDOW_MS = 2_000;
const BURST_BLOCKING_MS = 300;
const MAX_ENTRIES = 200;

const finite = (value, fallback = 0) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const clamp = (value, min, max) => Math.min(max, Math.max(min, finite(value, min)));
const cleanText = (value, max) => typeof value === "string" ? value.slice(0, max) : "";
const cleanSourceUrl = (value) => cleanText(value, 512).split(/[?#]/, 1)[0];

export function sanitizePerfPayload(payload) {
  const entries = (values) => (Array.isArray(values) ? values : []).slice(0, MAX_ENTRIES).map((entry) => ({
    startTime: clamp(entry.startTime, 0, 86_400_000),
    duration: clamp(entry.duration, 0, 60_000),
    blockingDuration: clamp(entry.blockingDuration, 0, 60_000),
    styleAndLayoutStart: clamp(entry.styleAndLayoutStart, 0, 86_400_000),
    renderStart: clamp(entry.renderStart, 0, 86_400_000),
    sourceURL: cleanSourceUrl(entry.sourceURL),
    sourceFunctionName: cleanText(entry.sourceFunctionName, 256),
    sourceCharPosition: clamp(entry.sourceCharPosition, 0, 10_000_000),
    invoker: cleanText(entry.invoker, 256),
    invokerType: cleanText(entry.invokerType, 128),
    scripts: Array.isArray(entry.scripts) ? entry.scripts.slice(0, 32).map((script) => ({
      sourceURL: cleanSourceUrl(script.sourceURL), sourceFunctionName: cleanText(script.sourceFunctionName, 256), sourceCharPosition: clamp(script.sourceCharPosition, 0, 10_000_000),
      invoker: cleanText(script.invoker, 256), invokerType: cleanText(script.invokerType, 128), duration: clamp(script.duration, 0, 60_000),
    })) : [],
  }));
  return {
    schemaVersion: 1,
    capturedAt: cleanText(payload.capturedAt, 64),
    trigger: payload.trigger === "auto" ? "auto" : "manual",
    durationMs: clamp(payload.durationMs, 0, 10_000),
    buildVersion: cleanText(payload.buildVersion, 64),
    viewport: {
      cssWidth: clamp(payload.viewport?.cssWidth, 0, 16_384), cssHeight: clamp(payload.viewport?.cssHeight, 0, 16_384),
      physicalWidth: clamp(payload.viewport?.physicalWidth, 0, 32_768), physicalHeight: clamp(payload.viewport?.physicalHeight, 0, 32_768),
      devicePixelRatio: clamp(payload.viewport?.devicePixelRatio, 0.1, 8),
    },
    environment: { userAgent: cleanText(payload.environment?.userAgent, 512), platform: cleanText(payload.environment?.platform, 128) },
    longAnimationFrames: entries(payload.longAnimationFrames),
    longTasks: entries(payload.longTasks),
    profiler: payload.profiler ? {
      sampleInterval: clamp(payload.profiler.sampleInterval, 1, 1000),
      samples: Array.isArray(payload.profiler.samples) ? payload.profiler.samples.slice(0, 10_000).map((sample) => ({
        timestamp: clamp(sample.timestamp, 0, 86_400_000),
        stack: Array.isArray(sample.stack) ? sample.stack.slice(0, 32).map((frame) => ({ file: cleanSourceUrl(frame.file), function: cleanText(frame.function, 256), line: clamp(frame.line, 0, 10_000_000) })) : [],
      })) : [],
      topSelfTime: Array.isArray(payload.profiler.topSelfTime) ? payload.profiler.topSelfTime.slice(0, 100).map((frame) => ({ file: cleanSourceUrl(frame.file), function: cleanText(frame.function, 256), line: clamp(frame.line, 0, 10_000_000), selfTimeMs: clamp(frame.selfTimeMs, 0, 60_000) })) : [],
    } : null,
    raf: {
      callbackCount: clamp(payload.raf?.callbackCount, 0, 100_000), elapsedMs: clamp(payload.raf?.elapsedMs, 0, 10_000),
      averageFrameMs: clamp(payload.raf?.averageFrameMs, 0, 10_000), maxFrameMs: clamp(payload.raf?.maxFrameMs, 0, 10_000),
    },
    animations: (Array.isArray(payload.animations) ? payload.animations : []).slice(0, 200).map((animation) => ({
      playState: cleanText(animation.playState, 32), animationName: cleanText(animation.animationName, 128), targetTag: cleanText(animation.targetTag, 32), targetClass: cleanText(animation.targetClass, 256), width: clamp(animation.width, 0, 16_384), height: clamp(animation.height, 0, 16_384),
    })),
    backdropFilterCount: clamp(payload.backdropFilterCount, 0, 100_000), willChangeCount: clamp(payload.willChangeCount, 0, 100_000),
    domNodeCount: clamp(payload.domNodeCount, 0, 10_000_000), iframeCount: clamp(payload.iframeCount, 0, 100_000),
    observers: { mutationCallbacks: clamp(payload.observers?.mutationCallbacks, 0, 100_000), resizeCallbacks: clamp(payload.observers?.resizeCallbacks, 0, 100_000) },
  };
}

function readEntry(entry) {
  return {
    startTime: finite(entry.startTime), duration: finite(entry.duration), blockingDuration: finite(entry.blockingDuration),
    styleAndLayoutStart: finite(entry.styleAndLayoutStart), renderStart: finite(entry.renderStart),
    sourceURL: cleanSourceUrl(entry.sourceURL), sourceFunctionName: cleanText(entry.sourceFunctionName, 256),
    sourceCharPosition: finite(entry.sourceCharPosition), invoker: cleanText(entry.invoker, 256), invokerType: cleanText(entry.invokerType, 128),
    scripts: Array.isArray(entry.scripts) ? entry.scripts.slice(0, 32).map((script) => ({
      sourceURL: cleanSourceUrl(script.sourceURL), sourceFunctionName: cleanText(script.sourceFunctionName, 256), sourceCharPosition: finite(script.sourceCharPosition),
      invoker: cleanText(script.invoker, 256), invokerType: cleanText(script.invokerType, 128), duration: finite(script.duration),
    })) : [],
  };
}

function readAnimations(documentImpl) {
  try {
    return Array.from(documentImpl.getAnimations?.() ?? []).slice(0, 200).map((animation) => {
      const target = animation.effect?.target;
      const rect = target?.getBoundingClientRect?.();
      return {
        playState: cleanText(animation.playState, 32), animationName: cleanText(animation.animationName ?? animation.effect?.getKeyframes?.()?.[0]?.animationName, 128),
        targetTag: cleanText(target?.tagName, 32), targetClass: cleanText(target?.className, 256), width: finite(rect?.width), height: finite(rect?.height),
      };
    });
  } catch { return []; }
}

function readVisualCounts(documentImpl, windowImpl) {
  let backdropFilterCount = 0;
  let willChangeCount = 0;
  try {
    for (const element of Array.from(documentImpl.querySelectorAll?.("*") ?? [])) {
      const style = windowImpl.getComputedStyle?.(element);
      if (style?.backdropFilter && style.backdropFilter !== "none") backdropFilterCount += 1;
      if (style?.willChange && style.willChange !== "auto") willChangeCount += 1;
    }
  } catch { /* A restricted document should not prevent a report. */ }
  return { backdropFilterCount, willChangeCount };
}

export function createPerfCapture({ windowImpl = globalThis.window, documentImpl = globalThis.document, fetchImpl = globalThis.fetch, now = () => globalThis.performance?.now?.() ?? Date.now(), wallNow = () => Date.now(), setTimeoutImpl = globalThis.setTimeout, clearTimeoutImpl = globalThis.clearTimeout } = {}) {
  if (!windowImpl || !documentImpl) return { start() {}, trigger() { return Promise.resolve(null); }, dispose() {} };
  let disposed = false;
  let active = null;
  let lastAutoCapture = -Infinity;
  const blocking = [];
  const observers = [];
  let rafId = null;
  let lastFrame = null;
  let rafCount = 0;
  let frameTotal = 0;
  let frameMax = 0;
  let mutationCallbacks = 0;
  let resizeCallbacks = 0;
  const reportUrl = "/t3-infinity-perf-report";

  const maybeAutoCapture = (duration) => {
    const current = now();
    blocking.push({ at: current, duration });
    while (blocking.length && current - blocking[0].at > BURST_WINDOW_MS) blocking.shift();
    const total = blocking.reduce((sum, item) => sum + item.duration, 0);
    if (total > BURST_BLOCKING_MS && current - lastAutoCapture >= AUTO_COOLDOWN_MS) {
      lastAutoCapture = current;
      void trigger("auto");
    }
  };
  const observePerformance = (type, target) => {
    if (typeof windowImpl.PerformanceObserver !== "function") return;
    try {
      const observer = new windowImpl.PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const duration = finite(entry.blockingDuration, finite(entry.duration));
          maybeAutoCapture(duration);
          if (active && (type === "long-animation-frame" || type === "longtask")) active[type === "longtask" ? "longTasks" : "longAnimationFrames"].push(readEntry(entry));
        }
      });
      observer.observe({ type, buffered: true });
      observers.push(observer);
    } catch { /* Browser does not support this entry type. */ }
  };
  const frame = (timestamp) => {
    if (disposed) return;
    if (lastFrame != null) {
      const delta = timestamp - lastFrame;
      rafCount += 1;
      frameTotal += delta;
      frameMax = Math.max(frameMax, delta);
      if (delta > 100) maybeAutoCapture(delta);
    }
    lastFrame = timestamp;
    rafId = windowImpl.requestAnimationFrame?.(frame);
  };
  const makeProfiler = async () => {
    if (typeof windowImpl.Profiler !== "function") return null;
    try {
      const profiler = new windowImpl.Profiler({ sampleInterval: 10, maxBufferSize: 10_000 });
      await profiler.start();
      return profiler;
    } catch { return null; }
  };
  async function trigger(triggerType = "manual") {
    if (disposed || active) return null;
    const started = now();
    const state = { longAnimationFrames: [], longTasks: [], profiler: null };
    active = state;
    const profilerPromise = makeProfiler();
    let mutationObserver;
    let resizeObserver;
    try {
      if (typeof windowImpl.MutationObserver === "function") {
        mutationObserver = new windowImpl.MutationObserver(() => { mutationCallbacks += 1; });
        mutationObserver.observe(documentImpl.documentElement ?? documentImpl, { subtree: true, childList: true, attributes: true, characterData: true });
      }
      if (typeof windowImpl.ResizeObserver === "function") {
        resizeObserver = new windowImpl.ResizeObserver(() => { resizeCallbacks += 1; });
        resizeObserver.observe(documentImpl.documentElement ?? documentImpl.body);
      }
    } catch { /* Instrumentation must never affect the host app. */ }
    await new Promise((resolve) => setTimeoutImpl(resolve, CAPTURE_DURATION_MS));
    try { state.profiler = await profilerPromise; if (state.profiler) state.profiler = await state.profiler.stop(); } catch { state.profiler = null; }
    mutationObserver?.disconnect?.();
    resizeObserver?.disconnect?.();
    const payload = sanitizePerfPayload({
      schemaVersion: 1, capturedAt: new Date(wallNow()).toISOString(), trigger: triggerType, durationMs: now() - started,
      buildVersion: documentImpl.querySelector?.('meta[name="t3-infinity-build-version"]')?.content ?? windowImpl.__T3_INFINITY_BUILD_VERSION ?? "unknown",
      viewport: { cssWidth: windowImpl.innerWidth, cssHeight: windowImpl.innerHeight, physicalWidth: windowImpl.innerWidth * (windowImpl.devicePixelRatio ?? 1), physicalHeight: windowImpl.innerHeight * (windowImpl.devicePixelRatio ?? 1), devicePixelRatio: windowImpl.devicePixelRatio },
      environment: { userAgent: windowImpl.navigator?.userAgent, platform: windowImpl.navigator?.platform },
      longAnimationFrames: state.longAnimationFrames, longTasks: state.longTasks,
      profiler: state.profiler ? { sampleInterval: 10, samples: state.profiler.samples ?? [], topSelfTime: state.profiler.topSelfTime ?? [] } : null,
      raf: { callbackCount: rafCount, elapsedMs: now() - started, averageFrameMs: rafCount ? frameTotal / rafCount : 0, maxFrameMs: frameMax },
      animations: readAnimations(documentImpl),
      ...readVisualCounts(documentImpl, windowImpl),
      domNodeCount: documentImpl.getElementsByTagName?.("*")?.length ?? 0, iframeCount: documentImpl.querySelectorAll?.("iframe")?.length ?? 0,
      observers: { mutationCallbacks, resizeCallbacks },
    });
    active = null;
    if (typeof fetchImpl === "function") {
      try { await fetchImpl(reportUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), keepalive: true }); } catch { /* Telemetry is best effort. */ }
    }
    return payload;
  }
  const button = documentImpl.createElement?.("button");
  if (button) {
    button.type = "button";
    button.textContent = "Capture perf snapshot";
    button.setAttribute("aria-label", "Capture perf snapshot");
    button.dataset.t3PerfCapture = "true";
    const manualButtonEnabled = /(?:^|&)t3PerfCapture=1(?:&|$)/.test(windowImpl.location?.search?.slice(1) ?? "");
    Object.assign(button.style, { position: "fixed", right: "10px", bottom: "10px", zIndex: "2147483647", opacity: "0.45", font: "11px system-ui", padding: "4px 7px", borderRadius: "5px", display: manualButtonEnabled ? "block" : "none" });
    button.addEventListener?.("click", () => void trigger("manual"));
    documentImpl.body?.appendChild?.(button);
  }
  windowImpl.__t3InfinityPerfCapture = () => trigger("manual");
  windowImpl.__t3InfinityPerfCaptureButton = button ?? null;
  observePerformance("long-animation-frame", "long-animation-frame");
  observePerformance("longtask", "longtask");
  rafId = windowImpl.requestAnimationFrame?.(frame);
  return { start() {}, trigger, dispose() { disposed = true; if (rafId != null) windowImpl.cancelAnimationFrame?.(rafId); for (const observer of observers) observer.disconnect?.(); button?.remove?.(); if (windowImpl.__t3InfinityPerfCapture) delete windowImpl.__t3InfinityPerfCapture; } };
}

if (typeof window !== "undefined" && typeof document !== "undefined") createPerfCapture();
