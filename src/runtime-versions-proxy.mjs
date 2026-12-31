import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { resolveCorsOrigin, parseTelemetryOrigin } from "./renderer-telemetry-server.mjs";
import { parsePerfReportUrl } from "./perf-schema.mjs";

export const RUNTIME_VERSIONS_PROXY_ENDPOINT = "/@t3code/desktop-frontend-runtime-versions";
export const RUNTIME_LIMITS_PROXY_ENDPOINT = "/@t3code/desktop-frontend-runtime-limits";
export const DEFAULT_RUNTIME_VERSIONS_UPSTREAMS = Object.freeze([
  "https://t3.hq0.dynacom.dev/api/runtime-versions",
  "https://t3.hq1.dynacom.dev/api/runtime-versions",
]);
export const RUNTIME_VERSIONS_CACHE_TTL_MS = 5_000;
export const RUNTIME_VERSIONS_STALE_WHILE_REVALIDATE_MS = 180_000;
export const RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS = 15_000;
export const RUNTIME_VERSIONS_BACKGROUND_REFRESH_INTERVAL_MS = 10_000;
export const RUNTIME_VERSIONS_ERROR_LOG_INTERVAL_MS = 30_000;
export const MAX_RUNTIME_LIMITS_BODY_BYTES = 4_096;
export const RUNTIME_LIMITS_CPU_MIN_MILLICORES = 100;
export const RUNTIME_LIMITS_CPU_MAX_MILLICORES = 128_000;
export const RUNTIME_LIMITS_MEMORY_MIN_BYTES = 128 * 1024 * 1024;
export const RUNTIME_LIMITS_MEMORY_MAX_BYTES = 256 * 1024 * 1024 * 1024;
const VALID_THREAD_ID_RE = /^[A-Za-z0-9._:@-]+$/;

const RUNTIME_LIMITS_ERROR_MESSAGES = Object.freeze({
  thread_pod_not_found: "No running pod found for this thread.",
  resize_conflict: "A resource resize is already in progress for this pod.",
  limit_below_usage: "Limit cannot be lowered below current usage.",
  out_of_bounds: "Requested limit is outside the allowed bounds.",
  kube_resize_failed: "Cluster failed to resize pod resources.",
  broker_unconfigured: "Resource broker URL is not configured.",
  unauthorized: "Authentication required to adjust runtime limits.",
  forbidden: "You are not authorised to adjust runtime limits.",
  service_unavailable: "Runtime limits service is currently unavailable.",
});

const RUNTIME_LIMITS_ALLOWED_CLIENTS = new Set(["desktop", "android"]);

const DYNACOM_DEV_ORIGIN_RE = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.dynacom\.dev(?::\d{1,5})?$/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isValidRuntimeVersionsJson(raw) {
  if (!isPlainObject(raw)) return false;
  if (isPlainObject(raw.threads)) return true;
  if (isPlainObject(raw.nodes) && Object.keys(raw.nodes).length > 0) return true;
  return false;
}

export function parseUpstreamUrls(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return [...DEFAULT_RUNTIME_VERSIONS_UPSTREAMS];
  }
  const seen = new Set();
  const urls = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      if (parsed.username || parsed.password) continue;
      const href = parsed.href;
      if (!seen.has(href)) {
        seen.add(href);
        urls.push(href);
      }
    } catch {
      // Ignore malformed upstream entries.
    }
  }
  return urls.length > 0 ? urls : [...DEFAULT_RUNTIME_VERSIONS_UPSTREAMS];
}

export function resolveRuntimeVersionsCorsOrigin(originHeader, allowedOrigins = []) {
  const base = resolveCorsOrigin(originHeader, allowedOrigins);
  if (base) return base;
  if (typeof originHeader !== "string" || !originHeader.trim()) return null;
  const origin = originHeader.trim();
  if (DYNACOM_DEV_ORIGIN_RE.test(origin)) return origin;
  return null;
}

export function deriveRuntimeVersionsUrl({ explicitUrl, fileUrl, telemetryUrl } = {}) {
  const configured = parsePerfReportUrl(explicitUrl ?? fileUrl);
  if (configured) return configured;
  if (typeof telemetryUrl === "string" && telemetryUrl.trim()) {
    try {
      const parsed = new URL(telemetryUrl.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return `${parsed.origin}${RUNTIME_VERSIONS_PROXY_ENDPOINT}`;
      }
    } catch {
      // Ignore invalid telemetryUrl.
    }
  }
  return undefined;
}

export function deriveRuntimeLimitsUrl({ explicitUrl, runtimeVersionsUrl, telemetryUrl } = {}) {
  const configured = parsePerfReportUrl(explicitUrl);
  if (configured) return configured;
  for (const candidate of [runtimeVersionsUrl, telemetryUrl]) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    try {
      const parsed = new URL(candidate.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return `${parsed.origin}${RUNTIME_LIMITS_PROXY_ENDPOINT}`;
      }
    } catch {
      // Ignore invalid URL candidate.
    }
  }
  return undefined;
}

function hasControlChars(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validateRuntimeLimitsThreadId(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (trimmed === "." || trimmed === "..") return null;
  if (hasControlChars(trimmed)) return null;
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) return null;
  if (!VALID_THREAD_ID_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Extract and strictly validate threadId from either `?threadId=...` query param
 * or `/@t3code/desktop-frontend-runtime-limits/{threadId}` path suffix.
 */
export function extractRuntimeLimitsThreadId(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const [rawPath, rawQuery = ""] = rawUrl.split("?", 2);
  if (rawPath === RUNTIME_LIMITS_PROXY_ENDPOINT) {
    if (!rawQuery) return null;
    const params = new URLSearchParams(rawQuery);
    return validateRuntimeLimitsThreadId(params.get("threadId") ?? "");
  }
  const prefix = `${RUNTIME_LIMITS_PROXY_ENDPOINT}/`;
  if (rawPath.startsWith(prefix)) {
    const suffix = rawPath.slice(prefix.length);
    if (!suffix || suffix.includes("/")) return null;
    try {
      return validateRuntimeLimitsThreadId(decodeURIComponent(suffix));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Strictly validate a PATCH runtime-limits request body matching the
 * agent-resource-broker contract (`mo-3lortc`).
 * Returns { ok: true, value } or { ok: false, error }.
 */
export function validateRuntimeLimitsPayload(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  let cpuMilli = undefined;
  const rawCpu = raw.cpuMilli;
  if (rawCpu !== undefined && rawCpu !== null) {
    if (typeof rawCpu !== "number" || !Number.isInteger(rawCpu)) {
      return { ok: false, error: "cpuMilli must be an integer." };
    }
    if (rawCpu < RUNTIME_LIMITS_CPU_MIN_MILLICORES || rawCpu > RUNTIME_LIMITS_CPU_MAX_MILLICORES) {
      return {
        ok: false,
        error: `cpuMilli must be between ${RUNTIME_LIMITS_CPU_MIN_MILLICORES} and ${RUNTIME_LIMITS_CPU_MAX_MILLICORES}.`,
      };
    }
    cpuMilli = rawCpu;
  }

  let memoryBytes = undefined;
  const rawMem = raw.memoryBytes;
  if (rawMem !== undefined && rawMem !== null) {
    if (typeof rawMem !== "number" || !Number.isInteger(rawMem)) {
      return { ok: false, error: "memoryBytes must be an integer." };
    }
    if (rawMem < RUNTIME_LIMITS_MEMORY_MIN_BYTES || rawMem > RUNTIME_LIMITS_MEMORY_MAX_BYTES) {
      return {
        ok: false,
        error: `memoryBytes must be between ${RUNTIME_LIMITS_MEMORY_MIN_BYTES} and ${RUNTIME_LIMITS_MEMORY_MAX_BYTES}.`,
      };
    }
    memoryBytes = rawMem;
  }

  if (cpuMilli === undefined && memoryBytes === undefined) {
    return { ok: false, error: "Provide cpuMilli or memoryBytes." };
  }

  const value = {};
  if (cpuMilli !== undefined) value.cpuMilli = cpuMilli;
  if (memoryBytes !== undefined) value.memoryBytes = memoryBytes;

  for (const field of ["reason", "requestId"]) {
    if (raw[field] === undefined || raw[field] === null) continue;
    if (typeof raw[field] !== "string") {
      return { ok: false, error: `${field} must be a string.` };
    }
    const trimmed = raw[field].trim();
    if (trimmed.length > 256 || hasControlChars(trimmed)) {
      return { ok: false, error: `${field} is invalid.` };
    }
    if (trimmed) value[field] = trimmed;
  }
  // Never trust client-supplied `actor`; caller derives it server-side.

  return { ok: true, value };
}

export function normalizeBrokerBaseUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function buildBrokerResourcesUrl(brokerBaseUrl, threadId) {
  const base = normalizeBrokerBaseUrl(brokerBaseUrl);
  const validThreadId = validateRuntimeLimitsThreadId(threadId);
  if (!base || !validThreadId) return null;
  return `${base}/v1/pods/by-thread/${encodeURIComponent(validThreadId)}/resources`;
}

function readProjectedToken(tokenPath, fallbackToken = "") {
  if (typeof tokenPath === "string" && tokenPath.trim()) {
    try {
      const content = readFileSync(tokenPath.trim(), "utf8").trim();
      if (content) return content;
    } catch {
      // Fall back to explicit token when token file is unreadable.
    }
  }
  return typeof fallbackToken === "string" ? fallbackToken.trim() : "";
}

function mapBrokerErrorPayload(status, rawPayload) {
  const safeObj = isPlainObject(rawPayload) ? rawPayload : null;
  const rawError = safeObj && typeof safeObj.error === "string" ? safeObj.error.trim() : null;
  const rawCode = safeObj && typeof safeObj.code === "string" ? safeObj.code.trim() : null;
  const fallbackCode = status === 401
    ? "unauthorized"
    : status === 403
      ? "forbidden"
      : status === 404
        ? "thread_pod_not_found"
        : status === 409
          ? "resize_conflict"
          : status === 422
            ? "out_of_bounds"
            : status === 502
              ? "kube_resize_failed"
              : status === 503
                ? "service_unavailable"
                : "upstream_error";
  const resolvedCode = rawError || rawCode || fallbackCode;
  const rawMessage = safeObj && typeof safeObj.message === "string" && safeObj.message.trim()
    ? safeObj.message.trim()
    : null;
  const message = Object.hasOwn(RUNTIME_LIMITS_ERROR_MESSAGES, resolvedCode)
    ? (rawMessage ?? RUNTIME_LIMITS_ERROR_MESSAGES[resolvedCode])
    : (rawMessage ?? `Request failed (HTTP ${status}).`);

  const result = {
    error: resolvedCode,
    message,
  };
  if (rawCode) result.code = rawCode;
  if (safeObj && isPlainObject(safeObj.bounds)) result.bounds = safeObj.bounds;
  if (safeObj && typeof safeObj.currentUsageBytes === "number" && Number.isFinite(safeObj.currentUsageBytes)) {
    result.currentUsageBytes = safeObj.currentUsageBytes;
  }
  if (safeObj && typeof safeObj.currentUsageMilli === "number" && Number.isFinite(safeObj.currentUsageMilli)) {
    result.currentUsageMilli = safeObj.currentUsageMilli;
  }
  return result;
}

function isSameOriginHeader(originHeader, hostHeader) {
  if (typeof originHeader !== "string" || typeof hostHeader !== "string") return false;
  const origin = originHeader.trim();
  const host = hostHeader.trim().toLowerCase();
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

export function resolveRuntimeLimitsCorsOrigin(originHeader, hostHeader, allowedOrigins = []) {
  if (typeof originHeader !== "string" || !originHeader.trim()) return null;
  const origin = originHeader.trim();
  if (origin === "*") return null;
  if (isSameOriginHeader(origin, hostHeader)) return origin;
  if (origin === "t3code://app") return origin;
  const normalized = parseTelemetryOrigin(origin);
  if (!normalized) return null;
  for (const candidate of allowedOrigins) {
    const allowed = parseTelemetryOrigin(candidate);
    if (allowed && allowed === normalized) return origin;
  }
  return null;
}

function constantTimeBearerMatch(authHeader, expectedToken) {
  if (typeof authHeader !== "string" || typeof expectedToken !== "string" || !expectedToken) {
    return false;
  }
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return false;
  const provided = authHeader.slice(prefix.length);
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

export function createRuntimeVersionsUpstreamFetcher({
  upstreams = DEFAULT_RUNTIME_VERSIONS_UPSTREAMS,
  cacheTtlMs = RUNTIME_VERSIONS_CACHE_TTL_MS,
  staleWhileRevalidateMs = RUNTIME_VERSIONS_STALE_WHILE_REVALIDATE_MS,
  upstreamTimeoutMs = undefined,
  fetchTimeoutMs = undefined,
  backgroundRefreshIntervalMs = RUNTIME_VERSIONS_BACKGROUND_REFRESH_INTERVAL_MS,
  errorLogIntervalMs = RUNTIME_VERSIONS_ERROR_LOG_INTERVAL_MS,
  upstreamToken = "",
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  onUpstreamError = (entry) => console.error(JSON.stringify(entry)),
  isDraining = () => false,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  const upstreamList = Array.isArray(upstreams) && upstreams.length > 0
    ? [...upstreams]
    : [...DEFAULT_RUNTIME_VERSIONS_UPSTREAMS];
  const resolvedUpstreamToken = typeof upstreamToken === "string" ? upstreamToken.trim() : "";
  const effectiveTimeoutMs = upstreamTimeoutMs ?? fetchTimeoutMs ?? RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS;
  const effectiveCacheTtlMs = Math.max(0, Number.isFinite(cacheTtlMs) ? cacheTtlMs : RUNTIME_VERSIONS_CACHE_TTL_MS);
  const effectiveStaleMs = Math.max(
    effectiveCacheTtlMs,
    Number.isFinite(staleWhileRevalidateMs) ? Math.max(0, staleWhileRevalidateMs) : RUNTIME_VERSIONS_STALE_WHILE_REVALIDATE_MS,
  );

  let cache = null;
  let inFlight = null;
  let refreshTimer = null;
  const lastErrorLogByUrl = new Map();

  function safeUpstreamLogUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return "<invalid_url>";
    }
  }

  function reportUpstreamError(url, status, error) {
    const safeUrl = safeUpstreamLogUrl(url);
    const ts = now();
    const lastAt = lastErrorLogByUrl.get(safeUrl);
    if (lastAt !== undefined && ts - lastAt < errorLogIntervalMs) return;
    lastErrorLogByUrl.set(safeUrl, ts);
    try {
      onUpstreamError({
        event: "runtime_versions_upstream_error",
        url: safeUrl,
        status: status ?? null,
        error: error ?? null,
      });
    } catch {
      // Never fail upstream fetch on logging errors.
    }
  }

  function hasUsefulRuntimeTelemetry(parsed) {
    if (!parsed || typeof parsed !== "object") return false;
    const hasNodes = parsed.nodes && typeof parsed.nodes === "object" && Object.keys(parsed.nodes).length > 0;
    const hasThreads = parsed.threads && typeof parsed.threads === "object" && Object.keys(parsed.threads).length > 0;
    return Boolean(hasNodes || hasThreads);
  }

  let activeCancelState = null;

  async function fetchOneUpstream(url, cancelState = null) {
    if (typeof fetchImpl !== "function") return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller && cancelState) {
      cancelState.controllers.add(controller);
    }
    let timeoutId = null;
    try {
      if (controller && effectiveTimeoutMs > 0) {
        timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
        timeoutId?.unref?.();
      }
      const headers = { Accept: "application/json" };
      if (resolvedUpstreamToken) {
        headers.Authorization = `Bearer ${resolvedUpstreamToken}`;
      }
      const res = await fetchImpl(url, {
        method: "GET",
        signal: controller?.signal,
        headers,
      });
      if (cancelState?.settled) return null;
      if (!res) {
        reportUpstreamError(url, null, "empty_response");
        return null;
      }
      if (!res.ok) {
        reportUpstreamError(url, res.status, `http_${res.status}`);
        return null;
      }
      const parsed = await res.json();
      if (cancelState?.settled) return null;
      if (!isValidRuntimeVersionsJson(parsed)) {
        reportUpstreamError(url, res.status, "invalid_payload");
        return null;
      }
      return {
        body: Buffer.from(JSON.stringify(parsed), "utf8"),
        hasTelemetry: hasUsefulRuntimeTelemetry(parsed),
      };
    } catch (err) {
      if (cancelState?.settled) return null;
      const errorCode = err?.name === "AbortError"
        ? "timeout"
        : err instanceof SyntaxError
          ? "invalid_json"
          : "fetch_failed";
      reportUpstreamError(url, null, errorCode);
      return null;
    } finally {
      if (controller && cancelState) {
        cancelState.controllers.delete(controller);
      }
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }

  function storeCache(entry) {
    const ts = now();
    cache = {
      body: entry.body,
      hasTelemetry: Boolean(entry.hasTelemetry),
      updatedAt: ts,
      expiresAt: ts + effectiveCacheTtlMs,
      staleUntil: ts + effectiveStaleMs,
    };
    return entry.body;
  }

  function abortCancelState(cancelState) {
    if (!cancelState) return;
    cancelState.settled = true;
    for (const controller of cancelState.controllers) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors on loser controllers.
      }
    }
    cancelState.controllers.clear();
    if (typeof cancelState.onAbort === "function") {
      const onAbort = cancelState.onAbort;
      cancelState.onAbort = null;
      onAbort();
    }
  }

  function raceUpstreamsConcurrently() {
    const cancelState = { settled: false, controllers: new Set(), onAbort: null };
    activeCancelState = cancelState;
    if (upstreamList.length === 1) {
      return fetchOneUpstream(upstreamList[0], cancelState).finally(() => {
        if (activeCancelState === cancelState) activeCancelState = null;
      });
    }
    return new Promise((resolve) => {
      let remaining = upstreamList.length;
      let fallbackResult = null;
      let resolved = false;

      function settle(result) {
        if (resolved) return;
        resolved = true;
        cancelState.onAbort = null;
        if (activeCancelState === cancelState) activeCancelState = null;
        resolve(result);
      }

      cancelState.onAbort = () => settle(null);

      function finish(result) {
        if (cancelState.settled) return;
        cancelState.onAbort = null;
        abortCancelState(cancelState);
        settle(result);
      }

      for (const url of upstreamList) {
        void fetchOneUpstream(url, cancelState).then((result) => {
          if (cancelState.settled) return;
          if (result?.hasTelemetry) {
            finish(result);
            return;
          }
          if (result && !fallbackResult) {
            fallbackResult = result;
          }
          remaining -= 1;
          if (remaining <= 0) {
            finish(fallbackResult);
          }
        });
      }
    });
  }

  async function refreshFromUpstreams() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const result = await raceUpstreamsConcurrently();
      if (result) {
        // Keep cached telemetry over an empty fallback only while within the stale window.
        if (!result.hasTelemetry && cache?.hasTelemetry && now() < cache.staleUntil) {
          return cache.body;
        }
        return storeCache(result);
      }
      return null;
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function fetchSnapshot() {
    const ts = now();
    if (cache && ts < cache.expiresAt) {
      return cache.body;
    }
    if (cache && ts < cache.staleUntil) {
      // Stale-while-revalidate: serve last-known-good snapshot immediately
      // while kicking off a single deduplicated background refresh.
      void refreshFromUpstreams().catch(() => {});
      return cache.body;
    }
    const fresh = await refreshFromUpstreams();
    if (fresh) return fresh;
    if (cache && now() < cache.staleUntil) {
      return cache.body;
    }
    return null;
  }

  function startBackgroundRefresh(intervalMs = backgroundRefreshIntervalMs) {
    const resolvedIntervalMs = Number.isFinite(intervalMs) && intervalMs > 0
      ? intervalMs
      : RUNTIME_VERSIONS_BACKGROUND_REFRESH_INTERVAL_MS;
    if (!cache && !isDraining()) {
      void refreshFromUpstreams().catch(() => {});
    }
    if (refreshTimer === null && typeof setIntervalImpl === "function") {
      refreshTimer = setIntervalImpl(() => {
        if (isDraining() || inFlight) return;
        void refreshFromUpstreams().catch(() => {});
      }, resolvedIntervalMs);
      refreshTimer?.unref?.();
    }
    return stopBackgroundRefresh;
  }

  function stopBackgroundRefresh() {
    if (refreshTimer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(refreshTimer);
      refreshTimer = null;
    }
    abortCancelState(activeCancelState);
    activeCancelState = null;
  }

  return {
    fetchSnapshot,
    refreshFromUpstreams,
    startBackgroundRefresh,
    stopBackgroundRefresh,
  };
}

export function createRuntimeVersionsProxyHandler({
  upstreams = DEFAULT_RUNTIME_VERSIONS_UPSTREAMS,
  cacheTtlMs = RUNTIME_VERSIONS_CACHE_TTL_MS,
  staleWhileRevalidateMs = RUNTIME_VERSIONS_STALE_WHILE_REVALIDATE_MS,
  upstreamTimeoutMs = undefined,
  fetchTimeoutMs = undefined,
  backgroundRefreshIntervalMs = RUNTIME_VERSIONS_BACKGROUND_REFRESH_INTERVAL_MS,
  errorLogIntervalMs = RUNTIME_VERSIONS_ERROR_LOG_INTERVAL_MS,
  authToken = "",
  upstreamToken = "",
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  onUpstreamError,
  upstreamFetcher = null,
  countStatus = () => {},
  isDraining = () => false,
  allowedOrigins = [],
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  const expectedAuthToken = typeof authToken === "string" ? authToken.trim() : "";

  const normalizedAllowedOrigins = new Set();
  for (const value of allowedOrigins) {
    const parsed = parseTelemetryOrigin(value);
    if (parsed) normalizedAllowedOrigins.add(parsed);
    else if (typeof value === "string" && value.trim() === "t3code://app") {
      normalizedAllowedOrigins.add(value.trim());
    }
  }

  const fetcher = upstreamFetcher ?? createRuntimeVersionsUpstreamFetcher({
    upstreams,
    cacheTtlMs,
    staleWhileRevalidateMs,
    upstreamTimeoutMs,
    fetchTimeoutMs,
    backgroundRefreshIntervalMs,
    errorLogIntervalMs,
    upstreamToken,
    fetchImpl,
    now,
    isDraining,
    setIntervalImpl,
    clearIntervalImpl,
    ...(onUpstreamError ? { onUpstreamError } : {}),
  });

  async function handleRuntimeVersionsProxyRequest(request, response) {
    const path = request.url?.split("?", 1)[0];
    if (path !== RUNTIME_VERSIONS_PROXY_ENDPOINT) return false;

    const requestPna = request.headers["access-control-request-private-network"] === "true";
    const varyHeader = "Origin, Access-Control-Request-Private-Network";
    const corsOrigin = resolveRuntimeVersionsCorsOrigin(request.headers.origin, normalizedAllowedOrigins);
    if (corsOrigin) {
      response.setHeader("Access-Control-Allow-Origin", corsOrigin);
      response.setHeader("Vary", varyHeader);
    } else if (requestPna) {
      response.setHeader("Vary", varyHeader);
    }

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Cache-Control": "no-store",
        ...(requestPna && corsOrigin ? { "Access-Control-Allow-Private-Network": "true" } : {}),
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end();
      return true;
    }

    if (request.method !== "GET") {
      countStatus(405);
      response.writeHead(405, isDraining() ? { Connection: "close" } : undefined).end();
      return true;
    }

    if (!expectedAuthToken) {
      const errBody = Buffer.from(JSON.stringify({ error: "unconfigured" }), "utf8");
      countStatus(503);
      response.writeHead(503, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": errBody.byteLength,
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end(errBody);
      return true;
    }

    if (!constantTimeBearerMatch(request.headers.authorization, expectedAuthToken)) {
      const errBody = Buffer.from(JSON.stringify({ error: "unauthorized" }), "utf8");
      countStatus(401);
      response.writeHead(401, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": errBody.byteLength,
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end(errBody);
      return true;
    }

    const body = await fetcher.fetchSnapshot();

    if (!body) {
      const errBody = Buffer.from(JSON.stringify({ error: "upstream_unavailable" }), "utf8");
      countStatus(502);
      response.writeHead(502, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": errBody.byteLength,
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end(errBody);
      return true;
    }

    countStatus(200);
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": body.byteLength,
      ...(isDraining() ? { Connection: "close" } : {}),
    }).end(body);
    return true;
  }

  handleRuntimeVersionsProxyRequest.fetchSnapshot = fetcher.fetchSnapshot;
  handleRuntimeVersionsProxyRequest.refreshFromUpstreams = fetcher.refreshFromUpstreams;
  handleRuntimeVersionsProxyRequest.startBackgroundRefresh = fetcher.startBackgroundRefresh;
  handleRuntimeVersionsProxyRequest.stopBackgroundRefresh = fetcher.stopBackgroundRefresh;
  return handleRuntimeVersionsProxyRequest;
}

function readBoundedJsonBody(request, maxBytes = MAX_RUNTIME_LIMITS_BODY_BYTES) {
  return new Promise((resolve) => {
    const declaredLength = Number(request.headers?.["content-length"] ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      request.resume?.();
      resolve({ ok: false, status: 413, error: "payload_too_large" });
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    request.on?.("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.byteLength;
      if (size > maxBytes) {
        request.resume?.();
        finish({ ok: false, status: 413, error: "payload_too_large" });
        return;
      }
      chunks.push(buf);
    });
    request.on?.("end", () => {
      if (settled) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        finish({ ok: true, value: JSON.parse(text) });
      } catch {
        finish({ ok: false, status: 400, error: "invalid_json" });
      }
    });
    request.on?.("error", () => finish({ ok: false, status: 400, error: "read_error" }));
  });
}

function writeProxyJson(response, status, payload, { countStatus, isDraining }) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  countStatus?.(status);
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    ...(isDraining?.() ? { Connection: "close" } : {}),
  }).end(body);
}

/**
 * Proxy GET & PATCH /@t3code/desktop-frontend-runtime-limits?threadId=... (or /{threadId})
 * to agent-resource-broker `/v1/pods/by-thread/{thread_id}/resources` (`mo-3lortc`).
 */
export function createRuntimeLimitsProxyHandler({
  brokerUrl = "",
  brokerToken = "",
  brokerTokenPath = "",
  authToken = "",
  writeAuthToken = "",
  upstreamTimeoutMs = RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  countStatus = () => {},
  isDraining = () => false,
  allowedOrigins = [],
  onSuccess = null,
} = {}) {
  const normalizedBrokerUrl = normalizeBrokerBaseUrl(brokerUrl);
  const expectedReadToken = typeof authToken === "string" ? authToken.trim() : "";
  const expectedWriteToken = typeof writeAuthToken === "string" ? writeAuthToken.trim() : "";
  const effectiveTimeoutMs = Number.isFinite(upstreamTimeoutMs) && upstreamTimeoutMs > 0
    ? upstreamTimeoutMs
    : RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS;

  const normalizedAllowedOrigins = new Set();
  for (const value of allowedOrigins) {
    const parsed = parseTelemetryOrigin(value);
    if (parsed) normalizedAllowedOrigins.add(parsed);
    else if (typeof value === "string" && value.trim() === "t3code://app") {
      normalizedAllowedOrigins.add(value.trim());
    }
  }

  return async function handleRuntimeLimitsProxyRequest(request, response) {
    const rawPath = request.url?.split("?", 1)[0] ?? "";
    if (rawPath !== RUNTIME_LIMITS_PROXY_ENDPOINT && !rawPath.startsWith(`${RUNTIME_LIMITS_PROXY_ENDPOINT}/`)) {
      return false;
    }

    const requestPna = request.headers?.["access-control-request-private-network"] === "true";
    const varyHeader = "Origin, Access-Control-Request-Private-Network";
    const rawOrigin = request.headers?.origin;
    const rawHost = request.headers?.host;
    const corsOrigin = resolveRuntimeLimitsCorsOrigin(rawOrigin, rawHost, normalizedAllowedOrigins);
    if (corsOrigin && corsOrigin !== "*") {
      response.setHeader("Access-Control-Allow-Origin", corsOrigin);
      response.setHeader("Vary", varyHeader);
    } else if (requestPna) {
      response.setHeader("Vary", varyHeader);
    }

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Headers": "X-T3-Infinity-Client, Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, PATCH, OPTIONS",
        "Cache-Control": "no-store",
        ...(requestPna && corsOrigin && corsOrigin !== "*" ? { "Access-Control-Allow-Private-Network": "true" } : {}),
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end();
      return true;
    }

    if (typeof rawOrigin === "string" && rawOrigin.trim() && !corsOrigin) {
      writeProxyJson(response, 403, { error: "forbidden_origin" }, { countStatus, isDraining });
      return true;
    }

    if (request.method !== "GET" && request.method !== "PATCH") {
      countStatus(405);
      response.writeHead(405, {
        Allow: "GET, PATCH, OPTIONS",
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end();
      return true;
    }

    const authHeader = request.headers?.authorization;
    const matchesWriteToken = Boolean(expectedWriteToken) && constantTimeBearerMatch(authHeader, expectedWriteToken);
    const matchesReadToken = Boolean(expectedReadToken) && constantTimeBearerMatch(authHeader, expectedReadToken);
    const clientHeader = typeof request.headers?.["x-t3-infinity-client"] === "string"
      ? request.headers["x-t3-infinity-client"].trim().toLowerCase()
      : "";
    const validClientHeader = RUNTIME_LIMITS_ALLOWED_CLIENTS.has(clientHeader);
    const secFetchSite = typeof request.headers?.["sec-fetch-site"] === "string"
      ? request.headers["sec-fetch-site"].trim().toLowerCase()
      : "";

    if (request.method === "GET") {
      if (!normalizedBrokerUrl) {
        writeProxyJson(response, 503, {
          error: "broker_unconfigured",
          writable: false,
          message: RUNTIME_LIMITS_ERROR_MESSAGES.broker_unconfigured,
        }, { countStatus, isDraining });
        return true;
      }
      if (expectedReadToken || expectedWriteToken) {
        if (!matchesWriteToken && !matchesReadToken && !validClientHeader) {
          writeProxyJson(response, 401, { error: "unauthorized", message: RUNTIME_LIMITS_ERROR_MESSAGES.unauthorized }, { countStatus, isDraining });
          return true;
        }
      }
    } else if (request.method === "PATCH") {
      // CSRF & same-origin protection for Tailscale-boundary writes.
      if (secFetchSite === "cross-site") {
        writeProxyJson(response, 403, { error: "forbidden_cross_site", message: RUNTIME_LIMITS_ERROR_MESSAGES.forbidden }, { countStatus, isDraining });
        return true;
      }
      if (!validClientHeader) {
        writeProxyJson(response, 403, { error: "forbidden_client", message: "Missing or invalid X-T3-Infinity-Client header." }, { countStatus, isDraining });
        return true;
      }
      const rawContentType = typeof request.headers?.["content-type"] === "string"
        ? request.headers["content-type"].trim().toLowerCase()
        : "";
      if (!rawContentType.startsWith("application/json")) {
        writeProxyJson(response, 415, { error: "unsupported_media_type" }, { countStatus, isDraining });
        return true;
      }
      // Read-only telemetry token MUST NEVER authorise PATCH limit changes.
      if (expectedWriteToken) {
        if (matchesReadToken && !matchesWriteToken) {
          writeProxyJson(response, 403, { error: "forbidden", message: RUNTIME_LIMITS_ERROR_MESSAGES.forbidden }, { countStatus, isDraining });
          return true;
        }
        if (!matchesWriteToken) {
          writeProxyJson(response, 401, { error: "unauthorized", message: RUNTIME_LIMITS_ERROR_MESSAGES.unauthorized }, { countStatus, isDraining });
          return true;
        }
      } else if (matchesReadToken) {
        writeProxyJson(response, 403, { error: "forbidden", message: RUNTIME_LIMITS_ERROR_MESSAGES.forbidden }, { countStatus, isDraining });
        return true;
      }
    }

    const threadId = extractRuntimeLimitsThreadId(request.url);
    if (!threadId) {
      writeProxyJson(response, 400, { error: "invalid_thread_id", message: "Missing or invalid threadId." }, { countStatus, isDraining });
      return true;
    }

    if (!normalizedBrokerUrl) {
      writeProxyJson(response, 503, {
        error: "broker_unconfigured",
        writable: false,
        message: RUNTIME_LIMITS_ERROR_MESSAGES.broker_unconfigured,
      }, { countStatus, isDraining });
      return true;
    }

    let requestBody = undefined;
    if (request.method === "PATCH") {
      const parsedBody = await readBoundedJsonBody(request, MAX_RUNTIME_LIMITS_BODY_BYTES);
      if (!parsedBody.ok) {
        writeProxyJson(response, parsedBody.status, { error: parsedBody.error }, { countStatus, isDraining });
        return true;
      }
      const validation = validateRuntimeLimitsPayload(parsedBody.value);
      if (!validation.ok) {
        writeProxyJson(response, 400, { error: "invalid_payload", message: validation.error }, { countStatus, isDraining });
        return true;
      }
      requestBody = JSON.stringify({
        ...validation.value,
        actor: "t3-infinity-owner",
      });
    }

    const upstreamUrl = buildBrokerResourcesUrl(normalizedBrokerUrl, threadId);
    if (!upstreamUrl || typeof fetchImpl !== "function") {
      writeProxyJson(response, 502, { error: "upstream_unavailable" }, { countStatus, isDraining });
      return true;
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timeoutId = null;
    try {
      if (controller && effectiveTimeoutMs > 0) {
        timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
        timeoutId?.unref?.();
      }
      const headers = { Accept: "application/json" };
      if (request.method === "PATCH") {
        headers["Content-Type"] = "application/json";
      }
      const resolvedToken = readProjectedToken(brokerTokenPath, brokerToken);
      if (resolvedToken) {
        headers.Authorization = `Bearer ${resolvedToken}`;
      }
      const upstreamRes = await fetchImpl(upstreamUrl, {
        method: request.method,
        headers,
        ...(requestBody !== undefined ? { body: requestBody } : {}),
        signal: controller?.signal,
      });
      if (!upstreamRes) {
        writeProxyJson(response, 502, { error: "upstream_unavailable" }, { countStatus, isDraining });
        return true;
      }
      let payload = null;
      try {
        payload = await upstreamRes.json();
      } catch {
        payload = null;
      }
      const status = Number.isInteger(upstreamRes.status) && upstreamRes.status >= 200 && upstreamRes.status <= 599
        ? upstreamRes.status
        : 502;
      if (upstreamRes.ok) {
        if (!isPlainObject(payload)) {
          writeProxyJson(
            response,
            502,
            {
              ok: false,
              error: "bad_gateway",
              message: "Resource broker returned an invalid response.",
            },
            { countStatus, isDraining },
          );
          return true;
        }
        if (request.method === "PATCH") {
          try {
            onSuccess?.();
          } catch {
            // Never fail the request because refresh hook threw.
          }
        }
        const responsePayload = request.method === "GET"
          ? { ...payload, writable: true }
          : payload;
        writeProxyJson(response, status, responsePayload, { countStatus, isDraining });
        return true;
      }
      writeProxyJson(
        response,
        status,
        mapBrokerErrorPayload(status, payload),
        { countStatus, isDraining },
      );
      return true;
    } catch (err) {
      const code = err?.name === "AbortError" ? "upstream_timeout" : "kube_resize_failed";
      writeProxyJson(
        response,
        502,
        { error: code, message: RUNTIME_LIMITS_ERROR_MESSAGES.kube_resize_failed },
        { countStatus, isDraining },
      );
      return true;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  };
}
