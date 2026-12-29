import { timingSafeEqual } from "node:crypto";
import { resolveCorsOrigin, parseTelemetryOrigin } from "./renderer-telemetry-server.mjs";
import { parsePerfReportUrl } from "./perf-schema.mjs";

export const RUNTIME_VERSIONS_PROXY_ENDPOINT = "/@t3code/desktop-frontend-runtime-versions";
export const DEFAULT_RUNTIME_VERSIONS_UPSTREAMS = Object.freeze([
  "https://t3.hq0.dynacom.dev/api/runtime-versions",
  "https://t3.hq1.dynacom.dev/api/runtime-versions",
]);
export const RUNTIME_VERSIONS_CACHE_TTL_MS = 5_000;
export const RUNTIME_VERSIONS_STALE_WHILE_REVALIDATE_MS = 180_000;
export const RUNTIME_VERSIONS_UPSTREAM_TIMEOUT_MS = 15_000;
export const RUNTIME_VERSIONS_BACKGROUND_REFRESH_INTERVAL_MS = 10_000;
export const RUNTIME_VERSIONS_ERROR_LOG_INTERVAL_MS = 30_000;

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
