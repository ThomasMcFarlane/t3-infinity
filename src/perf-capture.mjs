import {
  MAX_ENTRIES, MAX_PERF_REPORT_BYTES, MAX_SAMPLES, MAX_SELF_TIME, MAX_STACK_DEPTH,
  parsePerfReportUrl, projectEntry, projectPerfReport,
} from "./perf-schema.mjs";
import { RUNTIME_CONFIG_PATH } from "./t3-composer-bridge.mjs";

const CAPTURE_DURATION_MS = 5_000;
const AUTO_COOLDOWN_MS = 5 * 60_000;
const BURST_WINDOW_MS = 2_000;
const BURST_BLOCKING_MS = 300;
const SAMPLE_INTERVAL = 10;

function resolveProfile(trace, sampleInterval) {
  if (!Array.isArray(trace?.samples)) return null;
  const frames = new Map();
  const selfTime = new Map();
  const samples = trace.samples.slice(0, MAX_SAMPLES).map(sample => {
    const stack = [];
    // A stack id indexes a linked list, starting at the executing frame.
    // Keep numeric frame/resource identities only, never names or URLs.
    let id = sample.stackId;
    while (Number.isInteger(id) && stack.length < MAX_STACK_DEPTH) {
      const link = trace.stacks?.[id];
      const frameId = link?.frameId;
      const frame = trace.frames?.[frameId];
      if (!Number.isInteger(frameId) || !frame) break;
      if (!frames.has(frameId)) {
        if (frames.size >= MAX_SAMPLES) break;
        const { resourceId, line, column } = frame;
        frames.set(frameId, { frameId, resourceId, line, column });
      }
      stack.push(frameId);
      id = link.parentId;
    }
    const leaf = stack[0];
    if (leaf !== undefined) selfTime.set(leaf, (selfTime.get(leaf) ?? 0) + sampleInterval);
    return { timestamp: sample.timestamp, stack };
  });
  const topSelfTime = [...selfTime].sort((a, b) => b[1] - a[1]).slice(0, MAX_SELF_TIME)
    .map(([frameId, selfTimeMs]) => ({ frameId, line: frames.get(frameId).line, selfTimeMs }));
  return { sampleInterval, samples, frames: [...frames.values()], topSelfTime };
}

export function sanitizePerfPayload(payload) {
  const report = projectPerfReport(payload);
  const { profiler, longAnimationFrames, longTasks } = report;
  // The projection contains only ASCII enums, build ids and numbers. Retain
  // the full summary and its frame mappings even when raw traces need thinning.
  while (JSON.stringify(report).length > MAX_PERF_REPORT_BYTES) {
    if (profiler?.samples.length) {
      profiler.samples.length = Math.floor(profiler.samples.length / 2);
      const used = new Set(profiler.topSelfTime.map(row => row.frameId));
      for (const sample of profiler.samples) for (const id of sample.stack) used.add(id);
      profiler.frames = profiler.frames.filter(frame => used.has(frame.frameId));
    } else if (longAnimationFrames.length > 1 || longTasks.length > 1) {
      longAnimationFrames.length = Math.ceil(longAnimationFrames.length / 2);
      longTasks.length = Math.ceil(longTasks.length / 2);
    } else {
      throw new Error("perf report exceeds size limit");
    }
  }
  return report;
}

function readAnimations(doc) {
  try {
    return (doc.getAnimations?.() ?? []).slice(0, MAX_ENTRIES).map(animation => {
      const rect = animation.effect?.target?.getBoundingClientRect?.();
      return { playState: animation.playState, width: rect?.width, height: rect?.height };
    });
  } catch { return []; }
}

function readVisualCounts(doc, win) {
  let backdropFilterCount = 0, willChangeCount = 0;
  for (const element of doc.querySelectorAll?.("*") ?? []) {
    const style = win.getComputedStyle?.(element);
    if (style?.backdropFilter && style.backdropFilter !== "none") backdropFilterCount++;
    if (style?.willChange && style.willChange !== "auto") willChangeCount++;
  }
  return { backdropFilterCount, willChangeCount };
}

function observePerformance(win, type, receive) {
  const Observer = win.PerformanceObserver;
  if (!Observer || (Observer.supportedEntryTypes && !Observer.supportedEntryTypes.includes(type))) return null;
  let observer;
  try {
    observer = new Observer(list => receive(list.getEntries()));
    observer.observe({ type, buffered: false });
    return observer;
  } catch {
    observer?.disconnect();
    return null;
  }
}

function makeProfiler(win) {
  if (!win.Profiler) return null;
  try {
    return new win.Profiler({ sampleInterval: SAMPLE_INTERVAL, maxBufferSize: MAX_SAMPLES });
  } catch { return null; } // Unsupported or disabled by document policy.
}

async function deliver(win, fetchImpl, payload, signal, perfReportUrl) {
  const token = win.__T3_INFINITY_PERF_TOKEN;
  if (!token || typeof fetchImpl !== "function") return "disabled";
  let configured = perfReportUrl ?? win.__T3_INFINITY_PERF_REPORT_URL;
  if (configured == null) {
    // Only look up the signed config after capture. Never send the bearer here.
    try {
      const config = await fetchImpl(RUNTIME_CONFIG_PATH, {
        method: "GET", mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error", signal,
      });
      if (!config.ok || signal.aborted) return "disabled";
      configured = (await config.json())?.perfReportUrl;
    } catch { return "disabled"; }
  }
  const endpoint = parsePerfReportUrl(configured);
  if (!endpoint || signal.aborted) return "disabled";
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(payload),
      signal,
      redirect: "error",
    });
    return response.status === 202 ? "accepted" : response.status === 429 ? "rate_limited" : "failed";
  } catch { return "failed"; }
}

export function createPerfCapture({
  windowImpl: win = globalThis.window,
  documentImpl: doc = globalThis.document,
  fetchImpl = globalThis.fetch,
  perfReportUrl,
  now = () => globalThis.performance?.now?.() ?? Date.now(),
  wallNow = () => Date.now(),
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
} = {}) {
  if (!win || !doc) return { start() {}, async trigger() { return null; }, dispose() {} };
  let disposed = false;
  let active = null;
  let disarm = null;
  let lastAuto = -Infinity;

  // Only explicit start() arms a single detection window. Loading the hook
  // alone, even with a visible button, registers no performance observers.
  function start() {
    if (disposed || active || disarm || doc.hidden || now() - lastAuto < AUTO_COOLDOWN_MS) return;
    const started = now();
    const deadline = started + BURST_WINDOW_MS;
    let timer;
    let through = started;
    let blocking = 0;
    const observer = observePerformance(win, "longtask", entries => {
      if (disarm !== stop || doc.hidden) return;
      const time = now();
      if (time > deadline) return stop();
      for (const { startTime, duration } of entries) {
        const end = startTime + duration;
        if (!Number.isFinite(end) || startTime < started || end > time || end <= through) continue;
        // Long tasks arrive in chronological order. Count each interval once.
        blocking += end - Math.max(startTime, through);
        through = end;
        if (blocking > BURST_BLOCKING_MS) {
          stop();
          lastAuto = time;
          void trigger("auto");
          return;
        }
      }
    });
    if (!observer) return;
    function stop() {
      if (disarm !== stop) return;
      disarm = null;
      observer.disconnect();
      doc.removeEventListener?.("visibilitychange", stop);
      clearTimeoutImpl(timer);
    }
    disarm = stop;
    doc.addEventListener?.("visibilitychange", stop);
    timer = setTimeoutImpl(stop, BURST_WINDOW_MS);
  }

  async function trigger(triggerType = "manual") {
    if (disposed || active) return null;
    disarm?.();
    const started = now();
    const controller = new AbortController();
    const { signal } = controller;
    const cancelled = new Promise(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
    const longTasks = [];
    const longAnimationFrames = [];
    const observers = [];
    const profiler = makeProfiler(win);
    let timer, rafId, stopped;
    let mutationCallbacks = 0, resizeCallbacks = 0;
    let callbackCount = 0, frameTotal = 0, maxFrameMs = 0, lastFrame = null;

    function frame(ts) {
      if (signal.aborted || stopped) return;
      callbackCount++;
      if (lastFrame !== null) {
        const elapsed = ts - lastFrame;
        frameTotal += elapsed;
        maxFrameMs = Math.max(maxFrameMs, elapsed);
      }
      lastFrame = ts;
      rafId = win.requestAnimationFrame(frame);
    }

    function collect(type, target) {
      const observer = observePerformance(win, type, entries => {
        if (signal.aborted || stopped) return;
        const until = Math.min(now(), started + CAPTURE_DURATION_MS);
        for (const entry of entries) {
          if (target.length >= MAX_ENTRIES) break;
          if (entry.startTime >= started && entry.startTime <= until) target.push(projectEntry(entry));
        }
      });
      if (observer) observers.push(observer);
    }

    function stop() {
      if (stopped) return stopped;
      if (timer != null) clearTimeoutImpl(timer);
      if (rafId != null) win.cancelAnimationFrame?.(rafId);
      for (const observer of observers) observer.disconnect();
      // Construction starts the profiler. Stop exactly once on all exits,
      // including cancellation while the capture timer is pending.
      try {
        stopped = Promise.resolve(profiler?.stop()).catch(() => null);
      } catch { stopped = Promise.resolve(null); }
      return stopped;
    }

    active = { cancel() { controller.abort(); stop(); } };
    try {
      collect("longtask", longTasks);
      collect("long-animation-frame", longAnimationFrames);
      if (win.MutationObserver) {
        const mutation = new win.MutationObserver(() => { mutationCallbacks++; });
        observers.push(mutation);
        mutation.observe(doc.documentElement ?? doc, {
          subtree: true, childList: true, attributes: true, characterData: true,
        });
      }
      if (win.ResizeObserver) {
        const resize = new win.ResizeObserver(() => { resizeCallbacks++; });
        observers.push(resize);
        resize.observe(doc.documentElement ?? doc.body);
      }
      rafId = win.requestAnimationFrame?.(frame);
      const elapsed = new Promise(resolve => { timer = setTimeoutImpl(resolve, CAPTURE_DURATION_MS); });
      await Promise.race([elapsed, cancelled]);
      if (signal.aborted) return null;
      const durationMs = now() - started;
      const trace = await Promise.race([stop(), cancelled]);
      if (signal.aborted) return null;
      const ratio = win.devicePixelRatio ?? 1;
      const payload = sanitizePerfPayload({
        capturedAt: wallNow(), trigger: triggerType, durationMs,
        buildVersion: doc.querySelector?.('meta[name="t3-infinity-build-version"]')?.content ??
          win.__T3_INFINITY_BUILD_VERSION,
        viewport: {
          cssWidth: win.innerWidth, cssHeight: win.innerHeight, devicePixelRatio: ratio,
          physicalWidth: win.innerWidth * ratio, physicalHeight: win.innerHeight * ratio,
        },
        longAnimationFrames, longTasks,
        profiler: resolveProfile(trace, profiler?.sampleInterval ?? SAMPLE_INTERVAL),
        raf: {
          callbackCount, elapsedMs: durationMs, maxFrameMs,
          averageFrameMs: callbackCount > 1 ? frameTotal / (callbackCount - 1) : 0,
        },
        animations: readAnimations(doc),
        ...readVisualCounts(doc, win),
        domNodeCount: doc.getElementsByTagName?.("*")?.length,
        iframeCount: doc.querySelectorAll?.("iframe")?.length,
        observers: { mutationCallbacks, resizeCallbacks },
      });
      if (signal.aborted) return null;
      const delivery = await Promise.race([deliver(win, fetchImpl, payload, signal, perfReportUrl), cancelled]);
      if (signal.aborted) return null;
      const snapshot = { ...payload, delivery };
      if (win.__t3InfinityPerfCapture === manual) win.__t3InfinityPerf = snapshot;
      return snapshot;
    } finally {
      stop();
      active = null;
    }
  }

  const manual = () => trigger("manual");
  manual.start = start;
  const button = doc.createElement?.("button");
  if (button) {
    button.type = "button";
    button.textContent = "Capture perf snapshot";
    button.setAttribute("aria-label", button.textContent);
    button.dataset.t3PerfCapture = "true";
    const enabled = new URLSearchParams(win.location?.search).get("t3PerfCapture") === "1";
    Object.assign(button.style, {
      position: "fixed", right: "10px", bottom: "10px", zIndex: "2147483647", opacity: "0.45",
      font: "11px system-ui", padding: "4px 7px", borderRadius: "5px", display: enabled ? "block" : "none",
    });
    button.addEventListener?.("click", manual);
    doc.body?.appendChild?.(button);
  }
  win.__t3InfinityPerfCapture = manual;
  win.__t3InfinityPerfCaptureButton = button ?? null;
  function dispose() {
    if (disposed) return;
    disposed = true;
    disarm?.();
    active?.cancel();
    button?.removeEventListener?.("click", manual);
    button?.remove?.();
    if (win.__t3InfinityPerfCapture === manual) {
      delete win.__t3InfinityPerf;
      delete win.__t3InfinityPerfCapture;
      delete win.__t3InfinityPerfCaptureButton;
    }
  }
  return { start, trigger, dispose };
}

if (typeof window !== "undefined" && typeof document !== "undefined") createPerfCapture();
