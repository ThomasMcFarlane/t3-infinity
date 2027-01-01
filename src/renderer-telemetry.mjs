import { getRuntimeVersionsStore } from "./runtime-versions.mjs";

export const TELEMETRY_ENDPOINT = "/@t3code/desktop-frontend-telemetry";
const RUNTIME_CONFIG_PATH = "/t3-infinity-config.json";
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const ERROR_RATE_LIMIT_MAX = 5;
export const ERROR_RATE_LIMIT_WINDOW_MS = 60_000;
export const MAX_MESSAGE_LENGTH = 160;
export const MAX_SOURCE_LENGTH = 120;
export const BUILD_VERSION_META_NAME = "t3-infinity-build-version";

export const STORAGE_KEY_LAST_SESSION_ID = "t3code:rt:lastSessionId";
export const STORAGE_KEY_LAST_UNLOAD_REASON = "t3code:rt:lastUnloadReason";
export const STORAGE_KEY_LAST_UNLOAD_AT = "t3code:rt:lastUnloadAt";

const NON_PRINTABLE_RE = /[\u0000-\u001f\u007f-\u009f]+/g;
const URL_RE = /\b(?:https?|wss?|file|t3code|app):\/\/[^\s"'<>)]+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const TOKEN_PARAM_RE = /\b(?:token|access_token|id_token|api_key|apikey|secret|password|auth|code|key)=[^\s&"'<>)]+/gi;
const LONG_TOKEN_RE = /\b[A-Za-z0-9+/_-]{32,}={0,2}\b/g;
const UNIX_PATH_RE = /(?:\/[A-Za-z0-9._-]+){2,}/g;
const WIN_PATH_RE = /[A-Za-z]:\\(?:[^\s"'<>]+\\)+[^\s"'<>]*/g;

export function sanitizeMessage(value, maxLength = MAX_MESSAGE_LENGTH) {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(URL_RE, "[url]")
    .replace(BEARER_RE, "Bearer [redacted]")
    .replace(TOKEN_PARAM_RE, "[param]")
    .replace(WIN_PATH_RE, "[path]")
    .replace(UNIX_PATH_RE, "[path]")
    .replace(LONG_TOKEN_RE, "[token]")
    .replace(NON_PRINTABLE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

export function extractBasename(source, maxLength = MAX_SOURCE_LENGTH) {
  if (typeof source !== "string") return null;
  const trimmed = source.trim();
  if (!trimmed) return null;
  // Strip query string and hash fragment first.
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? "";
  // Extract the last path segment across both POSIX and Windows separators.
  const parts = withoutQuery.split(/[\\/]/);
  const base = (parts[parts.length - 1] ?? "").replace(NON_PRINTABLE_RE, "").trim();
  if (!base) return null;
  return base.length > maxLength ? base.slice(0, maxLength) : base;
}

export function generateSessionId(cryptoImpl = globalThis.crypto) {
  try {
    if (cryptoImpl && typeof cryptoImpl.getRandomValues === "function") {
      const bytes = new Uint8Array(8);
      cryptoImpl.getRandomValues(bytes);
      let out = "";
      for (let i = 0; i < bytes.length; i += 1) {
        out += bytes[i].toString(16).padStart(2, "0");
      }
      return out;
    }
    if (cryptoImpl && typeof cryptoImpl.randomUUID === "function") {
      return cryptoImpl.randomUUID().replace(/-/g, "").slice(0, 16);
    }
  } catch {
    // Fall through to Math.random fallback.
  }
  return (
    Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0") +
    Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0")
  );
}

function readStorage(storage, key) {
  try {
    const value = storage?.getItem?.(key);
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStorage(storage, key, value) {
  try {
    if (value == null) {
      storage?.removeItem?.(key);
    } else {
      storage?.setItem?.(key, String(value));
    }
  } catch {
    // Ignore storage quota or security errors.
  }
}

function readMemory(perf) {
  try {
    const mem = perf?.memory;
    if (!mem || typeof mem !== "object") {
      return { heapUsedBytes: null, heapTotalBytes: null, heapLimitBytes: null };
    }
    return {
      heapUsedBytes: Number.isFinite(mem.usedJSHeapSize) ? Math.round(mem.usedJSHeapSize) : null,
      heapTotalBytes: Number.isFinite(mem.totalJSHeapSize) ? Math.round(mem.totalJSHeapSize) : null,
      heapLimitBytes: Number.isFinite(mem.jsHeapSizeLimit) ? Math.round(mem.jsHeapSizeLimit) : null,
    };
  } catch {
    return { heapUsedBytes: null, heapTotalBytes: null, heapLimitBytes: null };
  }
}

function readDomNodes(doc) {
  try {
    const count = doc?.getElementsByTagName?.("*")?.length;
    return Number.isFinite(count) && count >= 0 ? Math.round(count) : null;
  } catch {
    return null;
  }
}

function readNavType(perf) {
  try {
    const entries = perf?.getEntriesByType?.("navigation");
    const type = Array.isArray(entries) ? entries[0]?.type : null;
    return typeof type === "string" && type.length > 0 ? type : null;
  } catch {
    return null;
  }
}

function readBuildVersion(doc, win) {
  try {
    const meta = doc?.querySelector?.(`meta[name="${BUILD_VERSION_META_NAME}"]`)?.content;
    const raw = typeof meta === "string" && meta.trim()
      ? meta.trim()
      : typeof win?.__T3_INFINITY_BUILD_VERSION === "string"
        ? win.__T3_INFINITY_BUILD_VERSION.trim()
        : null;
    if (!raw) return null;
    const clean = raw.replace(NON_PRINTABLE_RE, "").trim();
    return clean ? clean.slice(0, MAX_MESSAGE_LENGTH) : null;
  } catch {
    return null;
  }
}

function readReloadGuardPending(doc, win) {
  try {
    if (win?.__t3ReloadGuardPending === true) return true;
    const banner = doc?.getElementById?.("t3-reload-guard-banner");
    return Boolean(banner);
  } catch {
    return false;
  }
}

function readUserActivation(nav) {
  try {
    const active = nav?.userActivation?.hasBeenActive;
    return typeof active === "boolean" ? active : undefined;
  } catch {
    return undefined;
  }
}

function readRuntimeCounters(win) {
  try {
    const counters = win?.__t3TelemetryCounters;
    if (!counters || typeof counters !== "object") {
      return { threadCount: null, envCount: null };
    }
    const threadCount = Number.isFinite(counters.threadCount) && counters.threadCount >= 0
      ? Math.round(counters.threadCount)
      : null;
    const envCount = Number.isFinite(counters.envCount) && counters.envCount >= 0
      ? Math.round(counters.envCount)
      : null;
    return { threadCount, envCount };
  } catch {
    return { threadCount: null, envCount: null };
  }
}

function readRuntimeVersionsCounts(getSnapshot) {
  try {
    const snap = typeof getSnapshot === "function" ? getSnapshot() : null;
    if (!snap || typeof snap !== "object") {
      return { rtNodes: 0, rtThreads: 0 };
    }
    const rtNodes = snap.nodes && typeof snap.nodes === "object"
      ? Object.keys(snap.nodes).length
      : 0;
    const rtThreads = snap.threads && typeof snap.threads === "object"
      ? Object.keys(snap.threads).length
      : 0;
    return { rtNodes, rtThreads };
  } catch {
    return { rtNodes: 0, rtThreads: 0 };
  }
}

function readVisibilityState(doc) {
  try {
    const state = doc?.visibilityState;
    return typeof state === "string" && state.length > 0 ? state.slice(0, 32) : null;
  } catch {
    return null;
  }
}

export function parseTelemetryUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.username || url.password || url.search || url.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function createRendererTelemetry({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  navigatorImpl = globalThis.navigator ?? null,
  performanceImpl = globalThis.performance ?? null,
  sessionStorageImpl = undefined,
  fetchImpl = globalThis.fetch ?? null,
  cryptoImpl = globalThis.crypto ?? null,
  endpoint = undefined,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  errorRateLimitMax = ERROR_RATE_LIMIT_MAX,
  errorRateLimitWindowMs = ERROR_RATE_LIMIT_WINDOW_MS,
  now = () => Date.now(),
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
  BlobImpl = globalThis.Blob ?? null,
  getRuntimeVersionsSnapshot = () => getRuntimeVersionsStore().getSnapshot(),
} = {}) {
  const storage = sessionStorageImpl !== undefined
    ? sessionStorageImpl
    : (() => {
        try {
          return windowImpl?.sessionStorage ?? null;
        } catch {
          return null;
        }
      })();
  const sessionId = generateSessionId(cryptoImpl);
  const startedAt = now();

  let activeEndpoint = parseTelemetryUrl(endpoint ?? windowImpl?.__T3_INFINITY_TELEMETRY_URL__) ?? TELEMETRY_ENDPOINT;
  const hasExplicitEndpoint = Boolean(endpoint ?? windowImpl?.__T3_INFINITY_TELEMETRY_URL__);
  let configLookupStarted = false;
  let prevSessionId = null;
  let prevUnloadReason = null;
  let prevUnloadAgeMs = null;
  let unloadReasonRecorded = false;
  let started = false;
  let disposed = false;
  let heartbeatTimer = null;
  const errorTimestamps = [];

  function resolveEndpointFromRuntimeConfig() {
    if (hasExplicitEndpoint || configLookupStarted || typeof fetchImpl !== "function") return;
    configLookupStarted = true;
    try {
      const promise = fetchImpl(RUNTIME_CONFIG_PATH, {
        method: "GET",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      });
      if (!promise || typeof promise.then !== "function") return;
      promise
        .then((res) => (res && res.ok ? res.json() : null))
        .then((cfg) => {
          if (disposed) return;
          const discovered = parseTelemetryUrl(cfg?.telemetryUrl);
          if (discovered) activeEndpoint = discovered;
        })
        .catch(() => {});
    } catch {
      // Never block telemetry or app startup on runtime config discovery.
    }
  }

  function send(payload) {
    if (disposed) return false;
    try {
      const body = JSON.stringify(payload);
      const beaconFn = navigatorImpl?.sendBeacon;
      if (typeof beaconFn === "function") {
        const beaconData = typeof BlobImpl === "function"
          ? new BlobImpl([body], { type: "text/plain;charset=UTF-8" })
          : body;
        const ok = beaconFn.call(navigatorImpl, activeEndpoint, beaconData);
        if (ok) return true;
      }
      if (typeof fetchImpl === "function") {
        const maybePromise = fetchImpl(activeEndpoint, {
          method: "POST",
          body,
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          keepalive: true,
          credentials: "omit",
          mode: "cors",
        });
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function allowErrorBeacon(ts) {
    const cutoff = ts - errorRateLimitWindowMs;
    while (errorTimestamps.length > 0 && errorTimestamps[0] <= cutoff) {
      errorTimestamps.shift();
    }
    if (errorTimestamps.length >= errorRateLimitMax) return false;
    errorTimestamps.push(ts);
    return true;
  }

  function recordUnloadReason(reason, ts) {
    if (unloadReasonRecorded) return;
    unloadReasonRecorded = true;
    writeStorage(storage, STORAGE_KEY_LAST_UNLOAD_REASON, reason);
    writeStorage(storage, STORAGE_KEY_LAST_UNLOAD_AT, String(ts));
  }

  function handleLoad() {
    const mem = readMemory(performanceImpl);
    const counters = readRuntimeCounters(windowImpl);
    send({
      event: "load",
      sessionId,
      prevSessionId,
      prevUnloadReason,
      prevUnloadAgeMs,
      navType: readNavType(performanceImpl),
      heapUsedBytes: mem.heapUsedBytes,
      heapTotalBytes: mem.heapTotalBytes,
      heapLimitBytes: mem.heapLimitBytes,
      threadCount: counters.threadCount,
      envCount: counters.envCount,
      domNodes: readDomNodes(documentImpl),
      buildVersion: readBuildVersion(documentImpl, windowImpl),
    });
  }

  function handleHeartbeat() {
    if (disposed) return;
    const mem = readMemory(performanceImpl);
    const counters = readRuntimeCounters(windowImpl);
    const rtCounts = readRuntimeVersionsCounts(getRuntimeVersionsSnapshot);
    send({
      event: "heartbeat",
      sessionId,
      uptimeMs: Math.max(0, Math.round(now() - startedAt)),
      heapUsedBytes: mem.heapUsedBytes,
      heapTotalBytes: mem.heapTotalBytes,
      heapLimitBytes: mem.heapLimitBytes,
      threadCount: counters.threadCount,
      envCount: counters.envCount,
      rtNodes: rtCounts.rtNodes,
      rtThreads: rtCounts.rtThreads,
      domNodes: readDomNodes(documentImpl),
      visibilityState: readVisibilityState(documentImpl),
    });
  }

  function handleBeforeUnload(event) {
    const ts = now();
    const guardBlocked = Boolean(event?.defaultPrevented);
    if (!guardBlocked) {
      recordUnloadReason("beforeunload", ts);
    }
    const mem = readMemory(performanceImpl);
    const userActivated = readUserActivation(navigatorImpl);
    const payload = {
      event: "beforeunload",
      sessionId,
      uptimeMs: Math.max(0, Math.round(ts - startedAt)),
      heapUsedBytes: mem.heapUsedBytes,
      domNodes: readDomNodes(documentImpl),
      reloadGuardPending: readReloadGuardPending(documentImpl, windowImpl),
      guardBlocked,
    };
    if (userActivated !== undefined) {
      payload.userActivated = userActivated;
    }
    send(payload);
  }

  function handlePageHide(event) {
    const ts = now();
    const persisted = Boolean(event?.persisted);
    recordUnloadReason(persisted ? "pagehide_persisted" : "pagehide", ts);
    const mem = readMemory(performanceImpl);
    send({
      event: "pagehide",
      sessionId,
      persisted,
      uptimeMs: Math.max(0, Math.round(ts - startedAt)),
      heapUsedBytes: mem.heapUsedBytes,
      domNodes: readDomNodes(documentImpl),
    });
  }

  function handleError(event) {
    const ts = now();
    if (!allowErrorBeacon(ts)) return;
    const mem = readMemory(performanceImpl);
    const rawMessage = typeof event?.message === "string" && event.message
      ? event.message
      : event?.error?.message ?? "error";
    const lineno = Number.isFinite(event?.lineno) && event.lineno >= 0 ? Math.round(event.lineno) : null;
    const colno = Number.isFinite(event?.colno) && event.colno >= 0 ? Math.round(event.colno) : null;
    send({
      event: "error",
      sessionId,
      message: sanitizeMessage(rawMessage),
      source: extractBasename(event?.filename ?? event?.source),
      lineno,
      colno,
      heapUsedBytes: mem.heapUsedBytes,
      domNodes: readDomNodes(documentImpl),
    });
  }

  function handleUnhandledRejection(event) {
    const ts = now();
    if (!allowErrorBeacon(ts)) return;
    const mem = readMemory(performanceImpl);
    const reason = event?.reason;
    const rawMessage = typeof reason === "string"
      ? reason
      : typeof reason?.message === "string"
        ? reason.message
        : reason != null
          ? String(reason)
          : "unhandledrejection";
    send({
      event: "unhandledrejection",
      sessionId,
      message: sanitizeMessage(rawMessage),
      source: null,
      lineno: null,
      colno: null,
      heapUsedBytes: mem.heapUsedBytes,
      domNodes: readDomNodes(documentImpl),
    });
  }

  function start() {
    if (started || disposed) return;
    started = true;
    try {
      prevSessionId = readStorage(storage, STORAGE_KEY_LAST_SESSION_ID);
      prevUnloadReason = readStorage(storage, STORAGE_KEY_LAST_UNLOAD_REASON);
      const rawUnloadAt = readStorage(storage, STORAGE_KEY_LAST_UNLOAD_AT);
      const parsedUnloadAt = rawUnloadAt !== null ? Number(rawUnloadAt) : Number.NaN;
      prevUnloadAgeMs = Number.isFinite(parsedUnloadAt)
        ? Math.max(0, Math.round(startedAt - parsedUnloadAt))
        : null;

      // Clear previous unload marker immediately so a crash before the next
      // beforeunload/pagehide leaves prevUnloadReason === null on the next load.
      writeStorage(storage, STORAGE_KEY_LAST_SESSION_ID, sessionId);
      writeStorage(storage, STORAGE_KEY_LAST_UNLOAD_REASON, null);
      writeStorage(storage, STORAGE_KEY_LAST_UNLOAD_AT, null);
    } catch {
      // Never block app startup.
    }

    resolveEndpointFromRuntimeConfig();
    handleLoad();

    try {
      windowImpl?.addEventListener?.("beforeunload", handleBeforeUnload);
      windowImpl?.addEventListener?.("pagehide", handlePageHide);
      windowImpl?.addEventListener?.("error", handleError);
      windowImpl?.addEventListener?.("unhandledrejection", handleUnhandledRejection);
    } catch {
      // Ignore listener registration errors.
    }

    if (heartbeatIntervalMs > 0 && typeof setIntervalImpl === "function") {
      try {
        heartbeatTimer = setIntervalImpl(handleHeartbeat, heartbeatIntervalMs);
        heartbeatTimer?.unref?.();
      } catch {
        heartbeatTimer = null;
      }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (heartbeatTimer !== null && typeof clearIntervalImpl === "function") {
      try {
        clearIntervalImpl(heartbeatTimer);
      } catch {
        // Ignore clearInterval errors.
      }
      heartbeatTimer = null;
    }
    try {
      windowImpl?.removeEventListener?.("beforeunload", handleBeforeUnload);
      windowImpl?.removeEventListener?.("pagehide", handlePageHide);
      windowImpl?.removeEventListener?.("error", handleError);
      windowImpl?.removeEventListener?.("unhandledrejection", handleUnhandledRejection);
    } catch {
      // Ignore listener removal errors.
    }
  }

  return {
    sessionId,
    get prevSessionId() { return prevSessionId; },
    get prevUnloadReason() { return prevUnloadReason; },
    get prevUnloadAgeMs() { return prevUnloadAgeMs; },
    send,
    start,
    dispose,
  };
}

if (
  typeof window !== "undefined" &&
  typeof document !== "undefined" &&
  !window.__T3_DISABLE_RENDERER_TELEMETRY &&
  !window.__t3RendererTelemetry
) {
  try {
    const telemetry = createRendererTelemetry();
    window.__t3RendererTelemetry = telemetry;
    telemetry.start();
  } catch {
    // Never throw during bootstrap.
  }
}
