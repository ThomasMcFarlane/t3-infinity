import { TELEMETRY_ENDPOINT } from "./renderer-telemetry.mjs";

export { TELEMETRY_ENDPOINT };

export const MAX_TELEMETRY_BODY_BYTES = 2048;
export const MAX_TELEMETRY_STRING_LENGTH = 160;
export const TELEMETRY_RATE_LIMIT_MAX = 60;
export const TELEMETRY_RATE_LIMIT_WINDOW_MS = 60_000;
export const MAX_TELEMETRY_CLIENTS = 1024;
export const TELEMETRY_CLIENT_TTL_MS = 5 * 60_000;

export const ALLOWED_EVENTS = new Set([
  "load",
  "heartbeat",
  "beforeunload",
  "pagehide",
  "error",
  "unhandledrejection",
]);

export const ALLOWED_NAV_TYPES = new Set([
  "navigate",
  "reload",
  "back_forward",
  "prerender",
  "unknown",
]);

const NON_PRINTABLE_RE = /[\u0000-\u001f\u007f-\u009f]+/g;
const ALLOWED_ORIGINS = new Set(["t3code://app"]);
const LOCALHOST_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/;

export function parseTelemetryOrigin(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function resolveCorsOrigin(originHeader, allowedOrigins = []) {
  if (typeof originHeader !== "string" || !originHeader.trim()) return null;
  const origin = originHeader.trim();
  if (ALLOWED_ORIGINS.has(origin)) return origin;
  if (LOCALHOST_ORIGIN_RE.test(origin)) return origin;
  if (allowedOrigins instanceof Set) {
    return allowedOrigins.has(origin) ? origin : null;
  }
  for (const candidate of allowedOrigins) {
    if (candidate && candidate === origin) return origin;
  }
  return null;
}

function sanitizeString(value, maxLength = MAX_TELEMETRY_STRING_LENGTH) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(NON_PRINTABLE_RE, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function sanitizeFiniteNumber(value, { min = 0, max = 1e14 } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return Math.round(value);
}

function escapeLabel(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}

function isAllowedContentType(header) {
  if (typeof header !== "string") return false;
  const base = header.split(";", 1)[0].trim().toLowerCase();
  return base === "text/plain" || base === "application/json";
}

export function validateTelemetryPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_payload" };
  }
  const event = typeof raw.event === "string" ? raw.event.trim() : "";
  if (!ALLOWED_EVENTS.has(event)) {
    return { ok: false, error: "invalid_event" };
  }
  const rawNavType = typeof raw.navType === "string" ? raw.navType.trim() : "";
  const navType = ALLOWED_NAV_TYPES.has(rawNavType) ? rawNavType : "unknown";

  const sessionId = sanitizeString(raw.sessionId, 64);
  if (!sessionId) {
    return { ok: false, error: "missing_session_id" };
  }

  const prevSessionId = sanitizeString(raw.prevSessionId, 64);
  const prevUnloadReason = sanitizeString(raw.prevUnloadReason, 64);
  const prevUnloadAgeMs = sanitizeFiniteNumber(raw.prevUnloadAgeMs);
  const uptimeMs = sanitizeFiniteNumber(raw.uptimeMs);
  const heapUsedBytes = sanitizeFiniteNumber(raw.heapUsedBytes);
  const heapTotalBytes = sanitizeFiniteNumber(raw.heapTotalBytes);
  const heapLimitBytes = sanitizeFiniteNumber(raw.heapLimitBytes);
  const threadCount = sanitizeFiniteNumber(raw.threadCount, { min: 0, max: 1e7 });
  const envCount = sanitizeFiniteNumber(raw.envCount, { min: 0, max: 1e4 });
  const rtNodes = sanitizeFiniteNumber(raw.rtNodes, { min: 0, max: 1e4 });
  const rtThreads = sanitizeFiniteNumber(raw.rtThreads, { min: 0, max: 1e6 });
  const domNodes = sanitizeFiniteNumber(raw.domNodes);
  const buildVersion = sanitizeString(raw.buildVersion, MAX_TELEMETRY_STRING_LENGTH);
  const visibilityState = sanitizeString(raw.visibilityState, 32);
  const message = sanitizeString(raw.message, MAX_TELEMETRY_STRING_LENGTH);
  const source = sanitizeString(raw.source, MAX_TELEMETRY_STRING_LENGTH);
  const lineno = sanitizeFiniteNumber(raw.lineno);
  const colno = sanitizeFiniteNumber(raw.colno);
  const persisted = typeof raw.persisted === "boolean" ? raw.persisted : undefined;
  const reloadGuardPending = typeof raw.reloadGuardPending === "boolean"
    ? raw.reloadGuardPending
    : undefined;
  const guardBlocked = typeof raw.guardBlocked === "boolean"
    ? raw.guardBlocked
    : undefined;
  const userActivated = typeof raw.userActivated === "boolean"
    ? raw.userActivated
    : undefined;

  return {
    ok: true,
    data: {
      event,
      navType,
      sessionId,
      prevSessionId,
      prevUnloadReason,
      prevUnloadAgeMs,
      uptimeMs,
      heapUsedBytes,
      heapTotalBytes,
      heapLimitBytes,
      threadCount,
      envCount,
      rtNodes,
      rtThreads,
      domNodes,
      buildVersion,
      visibilityState,
      message,
      source,
      lineno,
      colno,
      persisted,
      reloadGuardPending,
      guardBlocked,
      userActivated,
    },
  };
}

export class RendererTelemetryStore {
  #perIp = new Map();
  #globalTimestamps = [];
  #counts = new Map();
  #latestHeapUsedBytes = null;
  #latestHeapTotalBytes = null;
  #latestHeapLimitBytes = null;
  #latestThreadCount = null;
  #latestEnvCount = null;
  #latestDomNodes = null;

  constructor({
    rateLimitMax = TELEMETRY_RATE_LIMIT_MAX,
    rateLimitWindowMs = TELEMETRY_RATE_LIMIT_WINDOW_MS,
    maxClients = MAX_TELEMETRY_CLIENTS,
    logger = (line) => console.log(line),
  } = {}) {
    this.rateLimitMax = Math.max(1, rateLimitMax);
    this.rateLimitWindowMs = Math.max(1000, rateLimitWindowMs);
    this.maxClients = Math.max(1, maxClients);
    this.logger = logger;
  }

  allowRequest(address = "unknown", now = Date.now()) {
    const cutoff = now - this.rateLimitWindowMs;

    while (this.#globalTimestamps.length > 0 && this.#globalTimestamps[0] <= cutoff) {
      this.#globalTimestamps.shift();
    }
    if (this.#globalTimestamps.length >= this.rateLimitMax) {
      return false;
    }

    for (const [key, entry] of this.#perIp) {
      if (now - entry.lastSeen >= TELEMETRY_CLIENT_TTL_MS) {
        this.#perIp.delete(key);
      }
    }

    let entry = this.#perIp.get(address);
    if (!entry) {
      if (this.#perIp.size >= this.maxClients) return false;
      entry = { lastSeen: now, timestamps: [] };
      this.#perIp.set(address, entry);
    }
    while (entry.timestamps.length > 0 && entry.timestamps[0] <= cutoff) {
      entry.timestamps.shift();
    }
    if (entry.timestamps.length >= this.rateLimitMax) {
      return false;
    }

    entry.lastSeen = now;
    entry.timestamps.push(now);
    this.#globalTimestamps.push(now);
    return true;
  }

  record(data) {
    const uncleanPrev = data.event === "load" && Boolean(data.prevSessionId) && !data.prevUnloadReason;
    const uncleanLabel = uncleanPrev ? "true" : "false";
    const counterKey = `${data.event}\0${data.navType}\0${uncleanLabel}`;
    this.#counts.set(counterKey, (this.#counts.get(counterKey) ?? 0) + 1);

    if (data.heapUsedBytes !== null) {
      this.#latestHeapUsedBytes = data.heapUsedBytes;
    }
    if (data.heapTotalBytes !== null && data.heapTotalBytes !== undefined) {
      this.#latestHeapTotalBytes = data.heapTotalBytes;
    }
    if (data.heapLimitBytes !== null && data.heapLimitBytes !== undefined) {
      this.#latestHeapLimitBytes = data.heapLimitBytes;
    }
    if (data.threadCount !== null && data.threadCount !== undefined) {
      this.#latestThreadCount = data.threadCount;
    }
    if (data.envCount !== null && data.envCount !== undefined) {
      this.#latestEnvCount = data.envCount;
    }
    if (data.domNodes !== null) {
      this.#latestDomNodes = data.domNodes;
    }

    const heapUsedMB = data.heapUsedBytes !== null
      ? Math.round((data.heapUsedBytes / (1024 * 1024)) * 10) / 10
      : null;
    const heapTotalMB = data.heapTotalBytes !== null && data.heapTotalBytes !== undefined
      ? Math.round((data.heapTotalBytes / (1024 * 1024)) * 10) / 10
      : null;
    const heapLimitMB = data.heapLimitBytes !== null && data.heapLimitBytes !== undefined
      ? Math.round((data.heapLimitBytes / (1024 * 1024)) * 10) / 10
      : null;
    const uptimeSec = data.uptimeMs !== null
      ? Math.round((data.uptimeMs / 1000) * 10) / 10
      : null;

    const logEntry = {
      event: "renderer_telemetry",
      kind: data.event,
      sessionId: data.sessionId,
      prevSessionId: data.prevSessionId,
      prevUnloadReason: data.prevUnloadReason,
      uncleanPrev,
      navType: data.navType,
      heapUsedMB,
      domNodes: data.domNodes,
      uptimeSec,
    };
    if (heapTotalMB !== null) logEntry.heapTotalMB = heapTotalMB;
    if (heapLimitMB !== null) logEntry.heapLimitMB = heapLimitMB;
    if (data.threadCount !== null && data.threadCount !== undefined) logEntry.threadCount = data.threadCount;
    if (data.envCount !== null && data.envCount !== undefined) logEntry.envCount = data.envCount;
    if (data.rtNodes !== null && data.rtNodes !== undefined) logEntry.rtNodes = data.rtNodes;
    if (data.rtThreads !== null && data.rtThreads !== undefined) logEntry.rtThreads = data.rtThreads;
    if (data.prevUnloadAgeMs !== null) logEntry.prevUnloadAgeMs = data.prevUnloadAgeMs;
    if (data.buildVersion !== null) logEntry.buildVersion = data.buildVersion;
    if (data.visibilityState !== null) logEntry.visibilityState = data.visibilityState;
    if (data.persisted !== undefined) logEntry.persisted = data.persisted;
    if (data.reloadGuardPending !== undefined) logEntry.reloadGuardPending = data.reloadGuardPending;
    if (data.guardBlocked !== undefined) logEntry.guardBlocked = data.guardBlocked;
    if (data.userActivated !== undefined) logEntry.userActivated = data.userActivated;
    if (data.message !== null) logEntry.message = data.message;
    if (data.source !== null) logEntry.source = data.source;
    if (data.lineno !== null) logEntry.lineno = data.lineno;
    if (data.colno !== null) logEntry.colno = data.colno;

    this.logger?.(JSON.stringify(logEntry));
    return { uncleanPrev, logEntry };
  }

  prometheusMetrics() {
    const lines = [];
    lines.push("# TYPE t3_renderer_heap_used_bytes gauge");
    if (this.#latestHeapUsedBytes !== null) {
      lines.push(`t3_renderer_heap_used_bytes ${this.#latestHeapUsedBytes}`);
    }
    lines.push("# TYPE t3_renderer_heap_total_bytes gauge");
    if (this.#latestHeapTotalBytes !== null) {
      lines.push(`t3_renderer_heap_total_bytes ${this.#latestHeapTotalBytes}`);
    }
    lines.push("# TYPE t3_renderer_heap_limit_bytes gauge");
    if (this.#latestHeapLimitBytes !== null) {
      lines.push(`t3_renderer_heap_limit_bytes ${this.#latestHeapLimitBytes}`);
    }
    lines.push("# TYPE t3_renderer_thread_count gauge");
    if (this.#latestThreadCount !== null) {
      lines.push(`t3_renderer_thread_count ${this.#latestThreadCount}`);
    }
    lines.push("# TYPE t3_renderer_env_count gauge");
    if (this.#latestEnvCount !== null) {
      lines.push(`t3_renderer_env_count ${this.#latestEnvCount}`);
    }
    lines.push("# TYPE t3_renderer_dom_nodes gauge");
    if (this.#latestDomNodes !== null) {
      lines.push(`t3_renderer_dom_nodes ${this.#latestDomNodes}`);
    }
    lines.push("# TYPE t3_renderer_lifecycle_events_total counter");
    for (const [key, value] of this.#counts) {
      const [event, navType, uncleanPrev] = key.split("\0");
      lines.push(
        `t3_renderer_lifecycle_events_total{event="${escapeLabel(event)}",nav_type="${escapeLabel(navType)}",unclean_prev="${escapeLabel(uncleanPrev)}"} ${value}`,
      );
    }
    return lines;
  }
}

export function createRendererTelemetryHandler(store, {
  maxBodyBytes = MAX_TELEMETRY_BODY_BYTES,
  countStatus = () => {},
  isDraining = () => false,
  now = () => Date.now(),
  allowedOrigins = [],
} = {}) {
  const normalizedAllowedOrigins = new Set();
  for (const value of allowedOrigins) {
    const parsed = parseTelemetryOrigin(value);
    if (parsed) normalizedAllowedOrigins.add(parsed);
    else if (typeof value === "string" && ALLOWED_ORIGINS.has(value.trim())) {
      normalizedAllowedOrigins.add(value.trim());
    }
  }

  function endWith(response, status) {
    countStatus(status);
    response.writeHead(status, isDraining() ? { Connection: "close" } : undefined).end();
  }

  return function handleRendererTelemetryRequest(request, response) {
    const path = request.url?.split("?", 1)[0];
    if (path !== TELEMETRY_ENDPOINT) return false;

    const corsOrigin = resolveCorsOrigin(request.headers.origin, normalizedAllowedOrigins);
    if (corsOrigin) {
      response.setHeader("Access-Control-Allow-Origin", corsOrigin);
      response.setHeader("Vary", "Origin");
    }

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Headers": "content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Cache-Control": "no-store",
        ...(isDraining() ? { Connection: "close" } : {}),
      }).end();
      return true;
    }

    if (request.method !== "POST") {
      endWith(response, 405);
      return true;
    }

    const contentType = request.headers["content-type"];
    if (contentType !== undefined && !isAllowedContentType(contentType)) {
      endWith(response, 415);
      return true;
    }

    if (!store.allowRequest(request.socket?.remoteAddress ?? "unknown", now())) {
      endWith(response, 429);
      return true;
    }

    const declaredLength = Number(request.headers["content-length"] ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
      endWith(response, 413);
      request.resume();
      return true;
    }

    const chunks = [];
    let size = 0;
    let finished = false;
    const fail = (status) => {
      if (finished) return;
      finished = true;
      endWith(response, status);
      request.resume();
    };

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        fail(413);
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (finished) return;
      finished = true;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        endWith(response, 400);
        return;
      }
      const result = validateTelemetryPayload(parsed);
      if (!result.ok) {
        endWith(response, 400);
        return;
      }
      store.record(result.data);
      endWith(response, 204);
    });
    request.on("error", () => fail(400));
    return true;
  };
}
