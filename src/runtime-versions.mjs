/**
 * Shared runtime-versions store and UI helpers (mo-eqr79r).
 *
 * Fetches GET /api/runtime-versions (Tailscale-only, no auth/custom headers)
 * every 60s while document.visibilityState !== "hidden", deduplicates in-flight
 * requests, and degrades silently on 404/5xx/offline.
 */

export const RUNTIME_VERSIONS_PATH = "/api/runtime-versions";
export const RUNTIME_VERSIONS_POLL_INTERVAL_MS = 60_000;
export const RUNTIME_VERSIONS_FAILURE_BACKOFF_MS = 15_000;
export const RUNTIME_VERSIONS_FETCH_TIMEOUT_MS = 12_000;
export const RUNTIME_VERSIONS_MAX_CONSECUTIVE_FAILURES = 3;
export const SHORT_DIGEST_HEX_LEN = 12;
export const GRANT_TICK_INTERVAL_MS = 15_000;

const GRANT_KIND_LABELS = Object.freeze({
  ssh: "SSH",
  db: "DB",
  database: "DB",
  postgres: "DB",
  pg: "DB",
  egress: "LAN",
  lan: "LAN",
  "lan-egress": "LAN",
  secret: "Secret",
  secrets: "Secret",
  k8s: "K8s",
  kubernetes: "K8s",
  http: "HTTP",
  dns: "DNS",
});

const COMPONENT_LABELS = Object.freeze({
  agentRuntimeDigest: "Pod image",
  agentGuard: "agent-guard",
  ais: ".ais",
  cli: "CLI",
});

function nonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toNonNegativeNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function clampPercent(value) {
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 100) / 100;
}

function resolvePercent(rawPercent, used, limit) {
  const explicit = toNonNegativeNumber(rawPercent);
  if (explicit !== null) return clampPercent(explicit);
  if (used !== null && limit !== null && limit > 0) {
    return clampPercent((used / limit) * 100);
  }
  return null;
}

function trimDecimal(value, maxDecimals) {
  return value.toFixed(maxDecimals).replace(/\.?0+$/, "");
}

const BYTES_PER_MIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

function formatCpuCoresValue(millicores) {
  const cores = millicores / 1000;
  if (millicores > 0 && millicores < 10) {
    return trimDecimal(cores, 3);
  }
  return trimDecimal(cores, 2);
}

/**
 * Format CPU usage vs limit compactly (e.g. "0.42 / 4 vCPU").
 */
export function formatCpuUsage(usedMillicores, limitMillicores) {
  const limit = toNonNegativeNumber(limitMillicores);
  if (limit === null || limit <= 0) return null;
  const used = toNonNegativeNumber(usedMillicores);
  const limitText = formatCpuCoresValue(limit);
  if (used === null) return `— / ${limitText} vCPU`;
  return `${formatCpuCoresValue(used)} / ${limitText} vCPU`;
}

function formatMemoryValue(bytes) {
  if (bytes >= BYTES_PER_GIB) {
    const gib = bytes / BYTES_PER_GIB;
    return `${trimDecimal(gib, gib >= 10 ? 1 : 2)} GiB`;
  }
  if (bytes > 0 && bytes < BYTES_PER_MIB) {
    return "<1 MiB";
  }
  return `${Math.round(bytes / BYTES_PER_MIB)} MiB`;
}

/**
 * Format memory usage vs limit compactly (e.g. "1.5 / 8 GiB", "512 / 768 MiB", "512 MiB / 8 GiB").
 */
export function formatMemoryUsage(usedBytes, limitBytes) {
  const limit = toNonNegativeNumber(limitBytes);
  if (limit === null || limit <= 0) return null;
  const used = toNonNegativeNumber(usedBytes);
  if (used === null) return `— / ${formatMemoryValue(limit)}`;
  if (limit >= BYTES_PER_GIB && used >= BYTES_PER_GIB) {
    const usedGib = trimDecimal(used / BYTES_PER_GIB, used / BYTES_PER_GIB >= 10 ? 1 : 2);
    const limitGib = trimDecimal(limit / BYTES_PER_GIB, limit / BYTES_PER_GIB >= 10 ? 1 : 2);
    return `${usedGib} / ${limitGib} GiB`;
  }
  if (limit < BYTES_PER_GIB && used < BYTES_PER_GIB) {
    const usedMib = used > 0 && used < BYTES_PER_MIB ? "<1" : String(Math.round(used / BYTES_PER_MIB));
    const limitMib = String(Math.round(limit / BYTES_PER_MIB));
    return `${usedMib} / ${limitMib} MiB`;
  }
  return `${formatMemoryValue(used)} / ${formatMemoryValue(limit)}`;
}

/**
 * Format a resource utilization percentage (0..100) compactly.
 */
export function formatResourcePercent(percent) {
  const value = toNonNegativeNumber(percent);
  if (value === null) return null;
  const clamped = clampPercent(value);
  if (clamped > 0 && clamped < 1) return "<1%";
  return `${Math.round(clamped)}%`;
}

/**
 * Return semantic threshold state for a resource progress bar.
 */
export function getResourceBarState(percent) {
  const value = toNonNegativeNumber(percent);
  if (value === null) return "unknown";
  const clamped = clampPercent(value);
  if (clamped >= 90) return "critical";
  if (clamped >= 80) return "warning";
  return "normal";
}

function normalizeResources(raw) {
  if (!isPlainObject(raw)) return null;
  const cpuUsedMillicores = toNonNegativeNumber(raw.cpuUsedMillicores);
  const cpuLimitMillicores = toNonNegativeNumber(raw.cpuLimitMillicores);
  const hasCpu = cpuLimitMillicores !== null && cpuLimitMillicores > 0;
  const cpuPercent = hasCpu ? resolvePercent(raw.cpuPercent, cpuUsedMillicores, cpuLimitMillicores) : null;

  const memoryUsedBytes = toNonNegativeNumber(raw.memoryUsedBytes);
  const memoryLimitBytes = toNonNegativeNumber(raw.memoryLimitBytes);
  const hasMemory = memoryLimitBytes !== null && memoryLimitBytes > 0;
  const memoryPercent = hasMemory ? resolvePercent(raw.memoryPercent, memoryUsedBytes, memoryLimitBytes) : null;

  if (!hasCpu && !hasMemory) return null;

  return {
    cpuUsedMillicores: hasCpu ? cpuUsedMillicores : null,
    cpuLimitMillicores: hasCpu ? cpuLimitMillicores : null,
    cpuPercent,
    memoryUsedBytes: hasMemory ? memoryUsedBytes : null,
    memoryLimitBytes: hasMemory ? memoryLimitBytes : null,
    memoryPercent,
    raised: raw.raised === true,
    updatedAt: nonEmptyString(raw.updatedAt),
  };
}

export function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return !host || host === "localhost" || host.endsWith(".localhost")
    || host === "[::1]" || host === "[::]" || host === "0.0.0.0"
    || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function httpOrigin(value, remoteOnly = false) {
  if (!nonEmptyString(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || (remoteOnly && isLoopbackHost(url.hostname))) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function candidateOrigin(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;
  return value.origin ?? value.url ?? value.displayUrl ?? value.httpBaseUrl ?? null;
}

function candidateEnvironmentIds(value) {
  if (!value || typeof value !== "object") return [];
  const values = Array.isArray(value.environmentIds)
    ? value.environmentIds
    : [value.environmentId];
  return [...new Set(values.map(nonEmptyString).filter(Boolean))];
}

function normaliseRuntimeCandidate(value, { fallback = false, explicit = false } = {}) {
  const rawOrigin = candidateOrigin(value);
  if (!nonEmptyString(rawOrigin)) return null;
  const origin = explicit ? nonEmptyString(rawOrigin) : httpOrigin(rawOrigin, true);
  if (!origin) return null;
  return {
    url: explicit ? origin : origin + RUNTIME_VERSIONS_PATH,
    origin: explicit ? null : origin,
    environmentIds: candidateEnvironmentIds(value),
    fallback: Boolean(fallback),
  };
}

function mergeRuntimeCandidates(values, options = {}) {
  const byUrl = new Map();
  for (const value of values) {
    const candidate = normaliseRuntimeCandidate(value, options);
    if (!candidate) continue;
    const existing = byUrl.get(candidate.url);
    if (existing) {
      existing.environmentIds = [...new Set([...existing.environmentIds, ...candidate.environmentIds])];
      existing.fallback = existing.fallback && candidate.fallback;
      continue;
    }
    byUrl.set(candidate.url, candidate);
  }
  return [...byUrl.values()];
}

function remoteOrigins(values) {
  return mergeRuntimeCandidates(values).map(candidate => candidate.origin);
}

// Never resolve a relative URL against the desktop custom protocol.
function runtimeCandidates(win, origins) {
  const candidates = mergeRuntimeCandidates(origins);
  const location = win?.location;
  if (location?.protocol === "http:" || location?.protocol === "https:") {
    if (!candidates.some(candidate => candidate.origin === location.origin)) {
      candidates.push({ url: RUNTIME_VERSIONS_PATH, origin: null, environmentIds: [], fallback: true });
    }
  } else {
    try {
      const entries = win?.desktopBridge?.getLocalEnvironmentBootstraps?.();
      const primary = Array.isArray(entries) && entries.find(entry => entry?.id === "primary");
      const origin = httpOrigin(primary?.httpBaseUrl);
      if (origin && !candidates.some(candidate => candidate.origin === origin)) {
        candidates.push({
          url: origin + RUNTIME_VERSIONS_PATH,
          origin,
          environmentIds: [],
          fallback: true,
        });
      }
    } catch {
      // A missing or unavailable bridge must not suppress remote candidates.
    }
  }
  const seen = new Set();
  return candidates.filter(candidate => {
    if (!candidate || !candidate.url || seen.has(candidate.url)) return false;
    seen.add(candidate.url);
    return true;
  });
}

function runtimeUrls(win, origins) {
  return runtimeCandidates(win, origins).map(candidate => candidate.url);
}

export function resolveRuntimeVersionsUrl(win = globalThis.window, origins = []) {
  return runtimeUrls(win, remoteOrigins(origins))[0] ?? null;
}

/**
 * Format a sha256:... image digest to 12 hex characters (e.g. "sha256:abcdef012345..." -> "abcdef012345").
 */
export function formatShortDigest(digest, hexLen = SHORT_DIGEST_HEX_LEN) {
  const trimmed = nonEmptyString(digest);
  if (!trimmed) return null;
  const match = /^sha256:([a-fA-F0-9]+)$/.exec(trimmed);
  if (match) {
    return match[1].slice(0, hexLen).toLowerCase();
  }
  return trimmed.slice(0, hexLen);
}

/**
 * Format a git SHA or version string compactly.
 */
export function formatShortVersion(value, maxLen = 12) {
  const trimmed = nonEmptyString(value);
  if (!trimmed) return null;
  if (/^[a-fA-F0-9]{13,}$/.test(trimmed)) {
    return trimmed.slice(0, Math.min(maxLen, 12)).toLowerCase();
  }
  return trimmed;
}

/**
 * Return true if a component key represents a CLI (either "cli" or "cli:<name>").
 */
export function isCliComponentKey(key) {
  return typeof key === "string" && (key === "cli" || key.startsWith("cli:"));
}

/**
 * Return a human-readable label for an outdated component key.
 */
export function formatComponentLabel(key) {
  const trimmed = nonEmptyString(key);
  if (!trimmed) return "";
  if (isCliComponentKey(trimmed)) {
    const name = trimmed.startsWith("cli:") ? trimmed.slice(4).trim() : "";
    return name ? `${name} CLI` : "CLI";
  }
  return Object.hasOwn(COMPONENT_LABELS, trimmed) ? COMPONENT_LABELS[trimmed] : trimmed;
}

/**
 * Format a provider CLI entry as "<name> <version>" (or whichever side is present).
 */
export function formatCliVersion(cli) {
  if (!isPlainObject(cli)) return null;
  const name = nonEmptyString(cli.name);
  const version = nonEmptyString(cli.version);
  if (name && version) return `${name} ${version}`;
  if (name) return name;
  if (version) return version;
  return null;
}

function hasComparableComponent(entry, latest) {
  if (!isPlainObject(entry) || !isPlainObject(latest)) return false;
  if (nonEmptyString(entry.agentRuntimeDigest) && nonEmptyString(latest.agentRuntimeDigest)) {
    return true;
  }
  if (nonEmptyString(entry.agentGuard) && nonEmptyString(latest.agentGuard)) {
    return true;
  }
  if (nonEmptyString(entry.ais) && nonEmptyString(latest.ais)) {
    return true;
  }
  if (isPlainObject(entry.cli) && isPlainObject(latest.clis)) {
    const cliName = nonEmptyString(entry.cli.name);
    const cliVersion = nonEmptyString(entry.cli.version);
    if (cliName && cliVersion && Object.hasOwn(latest.clis, cliName) && nonEmptyString(latest.clis[cliName])) {
      return true;
    }
  }
  return false;
}

/**
 * Compute status purely from server-provided updateAvailable, restartRequired,
 * and outdatedComponents (no client-side version string comparison).
 */
export function getRuntimeStatus(entry, latest = null) {
  if (!isPlainObject(entry)) return null;
  const outdatedSet = new Set(
    Array.isArray(entry.outdatedComponents)
      ? entry.outdatedComponents.map(nonEmptyString).filter(Boolean)
      : [],
  );

  const outdatedComponents = [...outdatedSet];
  const restartRequired = Boolean(entry.restartRequired);
  const updateAvailable = Boolean(entry.updateAvailable);

  if (restartRequired) {
    return {
      state: "restart",
      label: "Restart required",
      updateAvailable: true,
      restartRequired: true,
      outdatedComponents,
    };
  }
  if (updateAvailable || outdatedComponents.length > 0) {
    return {
      state: "update",
      label: "Update available",
      updateAvailable: true,
      restartRequired: false,
      outdatedComponents,
    };
  }
  if (!hasComparableComponent(entry, latest)) {
    return {
      state: "unknown",
      label: "Unknown",
      updateAvailable: false,
      restartRequired: false,
      outdatedComponents,
    };
  }
  return {
    state: "current",
    label: "Up to date",
    updateAvailable: false,
    restartRequired: false,
    outdatedComponents,
  };
}

function normalizeCliEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const name = nonEmptyString(raw.name);
  const version = nonEmptyString(raw.version);
  if (!name && !version) return null;
  return { name, version };
}

function normalizeLatest(raw) {
  if (!isPlainObject(raw)) return null;
  const clis = Object.create(null);
  if (isPlainObject(raw.clis)) {
    for (const key of Object.keys(raw.clis)) {
      const value = nonEmptyString(raw.clis[key]);
      if (value) {
        clis[key] = value;
      }
    }
  }
  return {
    agentRuntimeDigest: nonEmptyString(raw.agentRuntimeDigest),
    agentGuard: nonEmptyString(raw.agentGuard),
    ais: nonEmptyString(raw.ais),
    clis,
    updatedAt: nonEmptyString(raw.updatedAt),
  };
}

function parseIsoTimestamp(value) {
  const trimmed = nonEmptyString(value);
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? { iso: trimmed, ms } : null;
}

/**
 * Format a grant kind concisely (e.g. "ssh" -> "SSH", "lan-egress" -> "LAN").
 */
export function formatGrantKind(kind) {
  const trimmed = nonEmptyString(kind);
  if (!trimmed) return "Grant";
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(GRANT_KIND_LABELS, lower)) {
    return GRANT_KIND_LABELS[lower];
  }
  if (trimmed.length <= 4) {
    return trimmed.toUpperCase();
  }
  return trimmed;
}

/**
 * Format remaining grant seconds concisely (e.g. 2580 -> "43m", 45 -> "45s", 3720 -> "1h 2m").
 */
export function formatGrantRemaining(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null;
  if (seconds <= 0) return "Expired";
  const totalSeconds = Math.ceil(seconds);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalSeconds < 3600) {
    return `${totalMinutes}m`;
  }
  if (totalSeconds < 86400) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

/**
 * Return semantic threshold state for a remaining-time grant progress bar.
 */
export function getGrantBarState(percent) {
  const value = toNonNegativeNumber(percent);
  if (value === null) return "unknown";
  const clamped = clampPercent(value);
  if (clamped <= 10) return "critical";
  if (clamped <= 20) return "warning";
  return "normal";
}

function toFiniteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Compute live remaining seconds, total duration, clamped percentage (0..100),
 * expiry state, and progress bar threshold state for a normalized grant.
 */
export function getGrantRemaining(grant, nowMs = Date.now(), receivedAtMs = null) {
  if (!isPlainObject(grant)) {
    return {
      remainingSeconds: null,
      totalSeconds: null,
      percent: null,
      expired: false,
      state: "unknown",
    };
  }
  const expiresParsed = parseIsoTimestamp(grant.expiresAt);
  const grantedParsed = parseIsoTimestamp(grant.grantedAt);

  let remainingSeconds = null;
  if (expiresParsed !== null) {
    remainingSeconds = Math.max(0, (expiresParsed.ms - nowMs) / 1000);
  } else {
    const fallbackRemaining = toFiniteNumber(grant.remainingSeconds);
    if (fallbackRemaining !== null) {
      if (fallbackRemaining <= 0) {
        remainingSeconds = 0;
      } else if (
        typeof receivedAtMs === "number"
        && Number.isFinite(receivedAtMs)
        && typeof nowMs === "number"
        && Number.isFinite(nowMs)
        && nowMs > receivedAtMs
      ) {
        remainingSeconds = Math.max(0, fallbackRemaining - (nowMs - receivedAtMs) / 1000);
      } else {
        remainingSeconds = fallbackRemaining;
      }
    }
  }

  let totalSeconds = null;
  const explicitDuration = toNonNegativeNumber(grant.durationSeconds);
  if (explicitDuration !== null && explicitDuration > 0) {
    totalSeconds = explicitDuration;
  } else if (grantedParsed !== null && expiresParsed !== null && expiresParsed.ms > grantedParsed.ms) {
    totalSeconds = (expiresParsed.ms - grantedParsed.ms) / 1000;
  }

  const expired = remainingSeconds !== null && remainingSeconds <= 0;
  let percent = null;
  if (remainingSeconds !== null) {
    if (remainingSeconds <= 0) {
      percent = 0;
    } else if (totalSeconds !== null && totalSeconds > 0) {
      percent = clampPercent((remainingSeconds / totalSeconds) * 100);
    }
  }

  const state = expired ? "critical" : getGrantBarState(percent);
  return {
    remainingSeconds,
    totalSeconds,
    percent,
    expired,
    state,
  };
}

function normalizeActiveGrant(raw) {
  if (!isPlainObject(raw)) return null;
  const id = nonEmptyString(raw.id);
  const kind = nonEmptyString(raw.kind);
  if (!id && !kind) return null;

  const grantedParsed = parseIsoTimestamp(raw.grantedAt);
  const expiresParsed = parseIsoTimestamp(raw.expiresAt);

  const rawRemaining = toFiniteNumber(raw.remainingSeconds);
  return {
    id,
    kind,
    target: nonEmptyString(raw.target),
    scope: nonEmptyString(raw.scope),
    grantedAt: grantedParsed ? grantedParsed.iso : null,
    expiresAt: expiresParsed ? expiresParsed.iso : null,
    durationSeconds: toNonNegativeNumber(raw.durationSeconds),
    remainingSeconds: rawRemaining === null ? null : Math.max(0, rawRemaining),
  };
}

function normalizeActiveGrants(raw) {
  if (!Array.isArray(raw)) return [];
  const grants = [];
  for (const item of raw) {
    const normalized = normalizeActiveGrant(item);
    if (normalized) {
      grants.push(normalized);
    }
  }
  return grants;
}

function normalizeThreadEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const outdatedComponents = Array.isArray(raw.outdatedComponents)
    ? raw.outdatedComponents.map(nonEmptyString).filter(Boolean)
    : [];
  return {
    podName: nonEmptyString(raw.podName),
    node: nonEmptyString(raw.node),
    environmentId: nonEmptyString(raw.environmentId),
    provider: nonEmptyString(raw.provider),
    podStartedAt: nonEmptyString(raw.podStartedAt),
    agentRuntimeDigest: nonEmptyString(raw.agentRuntimeDigest),
    agentGuard: nonEmptyString(raw.agentGuard),
    ais: nonEmptyString(raw.ais),
    cli: normalizeCliEntry(raw.cli),
    updateAvailable: raw.updateAvailable === true,
    restartRequired: raw.restartRequired === true,
    outdatedComponents,
    resources: normalizeResources(raw.resources),
    activeGrants: normalizeActiveGrants(raw.activeGrants),
  };
}

function normalizeNodes(raw) {
  if (!isPlainObject(raw)) return null;
  const nodes = Object.create(null);
  let count = 0;
  for (const key of Object.keys(raw)) {
    const trimmedKey = nonEmptyString(key);
    if (!trimmedKey) continue;
    const entry = raw[key];
    if (!isPlainObject(entry)) continue;
    const cpuUsedMillicores = toNonNegativeNumber(entry.cpuUsedMillicores);
    const cpuLimitMillicores = toNonNegativeNumber(entry.cpuLimitMillicores);
    const hasCpuLimits = cpuLimitMillicores !== null && cpuLimitMillicores > 0;
    const cpuPercent =
      toNonNegativeNumber(entry.cpuPercent) !== null
        ? clampPercent(toNonNegativeNumber(entry.cpuPercent))
        : hasCpuLimits && cpuUsedMillicores !== null
          ? clampPercent((cpuUsedMillicores / cpuLimitMillicores) * 100)
          : null;

    const memoryUsedBytes = toNonNegativeNumber(entry.memoryUsedBytes);
    const memoryLimitBytes = toNonNegativeNumber(entry.memoryLimitBytes);
    const hasMemLimits = memoryLimitBytes !== null && memoryLimitBytes > 0;
    const memoryPercent =
      toNonNegativeNumber(entry.memoryPercent) !== null
        ? clampPercent(toNonNegativeNumber(entry.memoryPercent))
        : hasMemLimits && memoryUsedBytes !== null
          ? clampPercent((memoryUsedBytes / memoryLimitBytes) * 100)
          : null;

    if (cpuPercent === null && memoryPercent === null) continue;
    nodes[trimmedKey] = {
      cpuPercent,
      cpuUsedMillicores: hasCpuLimits ? cpuUsedMillicores : null,
      cpuLimitMillicores: hasCpuLimits ? cpuLimitMillicores : null,
      memoryPercent,
      memoryUsedBytes: hasMemLimits ? memoryUsedBytes : null,
      memoryLimitBytes: hasMemLimits ? memoryLimitBytes : null,
      updatedAt: nonEmptyString(entry.updatedAt),
    };
    count += 1;
  }
  return count > 0 ? nodes : null;
}

/**
 * Normalize and strictly type-validate raw API JSON.
 * Returns null if the top-level payload or threads map is invalid.
 */
export function normalizeRuntimeVersionsPayload(raw) {
  if (!isPlainObject(raw)) return null;
  if (!isPlainObject(raw.threads)) return null;
  const threads = Object.create(null);
  for (const threadId of Object.keys(raw.threads)) {
    const normalized = normalizeThreadEntry(raw.threads[threadId]);
    if (normalized) {
      threads[threadId] = normalized;
    }
  }
  const nodes = normalizeNodes(raw.nodes);
  return nodes
    ? {
        latest: normalizeLatest(raw.latest),
        threads,
        nodes,
      }
    : {
        latest: normalizeLatest(raw.latest),
        threads,
      };
}

/**
 * Format an ISO timestamp as a compact local/UTC string for display.
 */
export function formatStartedAt(isoString) {
  const trimmed = nonEmptyString(isoString);
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return trimmed;
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return trimmed;
  }
}

function normaliseEnvironmentId(value) {
  return nonEmptyString(value);
}

function lookupThreadInPayload(payload, threadId, environmentId, candidate) {
  if (!payload || !isPlainObject(payload.threads)) return null;
  const rawId = nonEmptyString(threadId);
  if (!rawId) return null;
  const targetEnvironment = normaliseEnvironmentId(environmentId);
  const candidateEnvironments = Array.isArray(candidate?.environmentIds)
    ? candidate.environmentIds
    : [];
  const prefix = targetEnvironment ? `${targetEnvironment}:` : "";
  const unprefixedId = targetEnvironment && rawId.startsWith(prefix)
    ? rawId.slice(prefix.length)
    : rawId;
  const keys = [rawId];
  if (unprefixedId !== rawId) keys.push(unprefixedId);
  if (targetEnvironment && !rawId.startsWith(prefix)) keys.push(`${prefix}${rawId}`);
  if (targetEnvironment && unprefixedId !== rawId) keys.push(`${prefix}${unprefixedId}`);

  for (const key of [...new Set(keys)]) {
    const entry = payload.threads[key];
    if (!isPlainObject(entry)) continue;
    const entryEnvironment = normaliseEnvironmentId(entry.environmentId);
    const keyHasTargetPrefix = targetEnvironment && key.startsWith(prefix);
    const keyHasKnownForeignPrefix = candidateEnvironments.some(
      id => id !== targetEnvironment && key.startsWith(`${id}:`),
    );
    if (targetEnvironment) {
      if (entryEnvironment && entryEnvironment !== targetEnvironment) continue;
      if (keyHasKnownForeignPrefix) continue;
      // A bare entry is scoped to the candidate that supplied it only when
      // that candidate is explicitly associated with the requested environment.
      if (!entryEnvironment && !keyHasTargetPrefix && !candidateEnvironments.includes(targetEnvironment)) {
        continue;
      }
    }
    return entry;
  }
  return null;
}

function resolveThreadEntryFromRecords(candidates, records, threadId, environmentId = null, receivedAtMs = null) {
  const targetEnvironment = normaliseEnvironmentId(environmentId);
  const ordered = [];
  for (const candidate of candidates) {
    const record = records.get(candidate?.url ?? "");
    if (!record) continue;
    const preferred = targetEnvironment && candidate.environmentIds?.includes(targetEnvironment) ? 0 : 1;
    ordered.push({ candidate, record, preferred });
  }
  ordered.sort((a, b) => a.preferred - b.preferred);
  for (const { candidate, record } of ordered) {
    const entry = lookupThreadInPayload(record.payload, threadId, targetEnvironment, candidate);
    if (!entry) continue;
    return {
      thread: entry,
      latest: record.payload.latest,
      status: getRuntimeStatus(entry, record.payload.latest),
      receivedAtMs: typeof receivedAtMs === "number" && Number.isFinite(receivedAtMs) ? receivedAtMs : null,
    };
  }
  return null;
}

/**
 * Build a singleton runtime-versions store.
 */
export function createRuntimeVersionsStore({
  fetchImpl = typeof globalThis.fetch === "function" ? (...args) => globalThis.fetch(...args) : null,
  win = typeof window !== "undefined" ? window : null,
  doc = typeof document !== "undefined" ? document : null,
  pollIntervalMs = RUNTIME_VERSIONS_POLL_INTERVAL_MS,
  failureBackoffMs = RUNTIME_VERSIONS_FAILURE_BACKOFF_MS,
  fetchTimeoutMs = RUNTIME_VERSIONS_FETCH_TIMEOUT_MS,
  maxConsecutiveFailures = RUNTIME_VERSIONS_MAX_CONSECUTIVE_FAILURES,
  nowImpl = () => Date.now(),
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
  candidateUrls = [],
} = {}) {
  let snapshot = null;
  let lastSuccessAt = 0;
  let lastAttemptAt = 0;
  let consecutiveFailures = 0;
  let origins = [];
  let candidateSnapshots = new Map();
  let inFlight = null;
  let timer = null;
  let visibilityBound = false;
  const listeners = new Set();

  const explicitCandidates = mergeRuntimeCandidates(candidateUrls, { explicit: true });

  function candidateKey(candidate) {
    return candidate?.url ?? "";
  }

  function candidateList() {
    return explicitCandidates.length ? explicitCandidates : runtimeCandidates(win, origins);
  }

  function candidateListChanged(next) {
    if (next.length !== origins.length) return true;
    return next.some((candidate, index) => {
      const current = origins[index];
      return candidate.url !== current?.url
        || candidate.fallback !== current?.fallback
        || candidate.environmentIds.length !== current?.environmentIds?.length
        || candidate.environmentIds.some((id, i) => id !== current.environmentIds[i]);
    });
  }

  function resourceTelemetry(resources) {
    if (!isPlainObject(resources)) return null;
    const cpuPercent = resolvePercent(
      resources.cpuPercent,
      toNonNegativeNumber(resources.cpuUsedMillicores),
      toNonNegativeNumber(resources.cpuLimitMillicores),
    );
    const memoryPercent = resolvePercent(
      resources.memoryPercent,
      toNonNegativeNumber(resources.memoryUsedBytes),
      toNonNegativeNumber(resources.memoryLimitBytes),
    );
    if (cpuPercent === null && memoryPercent === null) return null;
    return {
      cpuPercent,
      memoryPercent,
    };
  }

  function rebuildSnapshot(receivedAtMs = null) {
    const records = candidateList()
      .map(candidate => candidateSnapshots.get(candidateKey(candidate)))
      .filter(Boolean);
    if (records.length === 0) {
      snapshot = null;
      return null;
    }

    const threads = Object.create(null);
    const nodes = Object.create(null);
    const environmentTelemetry = Object.create(null);
    let latest = null;
    for (const record of records) {
      const payload = record.payload;
      latest ??= payload.latest;
      for (const [threadId, entry] of Object.entries(payload.threads ?? {})) {
        if (!Object.hasOwn(threads, threadId)) threads[threadId] = entry;
        const environmentId = nonEmptyString(entry?.environmentId);
        const telemetry = resourceTelemetry(entry?.resources);
        if (environmentId && telemetry && !Object.hasOwn(environmentTelemetry, environmentId)) {
          environmentTelemetry[environmentId] = telemetry;
        }
      }
      for (const [nodeId, entry] of Object.entries(payload.nodes ?? {})) {
        if (!Object.hasOwn(nodes, nodeId)) nodes[nodeId] = entry;
      }
    }

    const next = {
      latest,
      threads,
      ...(Object.keys(nodes).length > 0 ? { nodes } : {}),
      ...(Object.keys(environmentTelemetry).length > 0 ? { environmentTelemetry } : {}),
    };
    if (typeof receivedAtMs === "number" && Number.isFinite(receivedAtMs)) {
      next.receivedAtMs = receivedAtMs;
    } else if (typeof snapshot?.receivedAtMs === "number") {
      next.receivedAtMs = snapshot.receivedAtMs;
    }
    snapshot = next;
    return snapshot;
  }

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Never break polling loop on subscriber errors.
      }
    }
  }

  function isHidden() {
    return Boolean(doc && doc.visibilityState === "hidden");
  }

  function isSnapshotFresh() {
    const now = nowImpl();
    if (snapshot && pollIntervalMs > 0 && now - lastSuccessAt < pollIntervalMs) {
      return true;
    }
    if (consecutiveFailures > 0 && failureBackoffMs > 0 && now - lastAttemptAt < failureBackoffMs) {
      return true;
    }
    return false;
  }

  function recordFailure() {
    consecutiveFailures += 1;
    if (
      snapshot !== null
      && maxConsecutiveFailures > 0
      && consecutiveFailures >= maxConsecutiveFailures
    ) {
      snapshot = null;
      candidateSnapshots = new Map();
      lastSuccessAt = 0;
      notify();
    }
  }

  async function fetchCandidate(url, request) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    request.controller = controller;
    let timeoutId = null;
    try {
      if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
        timeoutId = setTimeoutImpl(() => controller.abort(), fetchTimeoutMs);
        timeoutId?.unref?.();
      }
      const response = await fetchImpl(url, { signal: controller?.signal, credentials: "omit" });
      if (!response?.ok) return null;
      return normalizeRuntimeVersionsPayload(await response.json());
    } catch {
      // Offline, timed out, or a successful SPA fallback containing HTML.
      return null;
    } finally {
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") clearTimeoutImpl(timeoutId);
    }
  }

  async function refresh() {
    if (inFlight) return inFlight.promise;
    if (!fetchImpl) return snapshot;
    const candidates = candidateList();
    if (!candidates.length) {
      if (snapshot !== null || candidateSnapshots.size > 0) {
        candidateSnapshots = new Map();
        snapshot = null;
        lastSuccessAt = 0;
        notify();
      }
      consecutiveFailures = 0;
      return null;
    }

    lastAttemptAt = nowImpl();
    const request = {};
    inFlight = request;
    request.promise = (async () => {
      let successful = false;
      let remoteSuccessful = false;
      for (const candidate of candidates) {
        // A desktop primary or web same-origin endpoint is a fallback. Once a
        // remote candidate succeeds, its data is preferred and the fallback is
        // unnecessary. Remote candidates are all visited so each environment
        // keeps its own scoped snapshot.
        if (candidate.fallback && remoteSuccessful) break;
        const normalized = await fetchCandidate(candidate.url, request);
        if (request !== inFlight) return snapshot;
        const key = candidateKey(candidate);
        if (!normalized) continue;
        successful = true;
        if (!candidate.fallback) remoteSuccessful = true;
        candidateSnapshots.set(key, { candidate, payload: normalized });
      }
      if (request !== inFlight) return snapshot;
      if (successful) {
        consecutiveFailures = 0;
        lastSuccessAt = nowImpl();
        rebuildSnapshot(lastSuccessAt);
        notify();
        return snapshot;
      }
      // Back off once per failed poll, even when several origins failed.
      rebuildSnapshot();
      recordFailure();
      return snapshot;
    })().finally(() => {
      if (request === inFlight) inFlight = null;
    });
    return request.promise;
  }

  function setRemoteOrigins(values) {
    const next = mergeRuntimeCandidates(Array.isArray(values) ? values : []);
    if (!candidateListChanged(next)) return;
    origins = next;
    // The environment catalogue can arrive after a loopback request has started.
    inFlight?.controller?.abort();
    inFlight = null;
    const eligible = new Set(next.map(candidateKey));
    let changed = false;
    for (const key of candidateSnapshots.keys()) {
      if (!eligible.has(key)) {
        candidateSnapshots.delete(key);
        changed = true;
      }
    }
    if (changed || snapshot !== null) {
      rebuildSnapshot();
      notify();
    }
    consecutiveFailures = 0;
    if (listeners.size && !isHidden()) void refresh();
  }

  function onVisibilityChange() {
    if (!isHidden() && listeners.size > 0 && !isSnapshotFresh()) {
      void refresh();
    }
  }

  function startPolling() {
    if (timer === null && pollIntervalMs > 0 && typeof setIntervalImpl === "function") {
      timer = setIntervalImpl(() => {
        if (!isHidden() && listeners.size > 0) {
          void refresh();
        }
      }, pollIntervalMs);
      if (timer && typeof timer.unref === "function") {
        timer.unref();
      }
    }
    if (!visibilityBound && doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("visibilitychange", onVisibilityChange);
      visibilityBound = true;
    }
    if (!isHidden() && !isSnapshotFresh()) {
      void refresh();
    }
  }

  function stopPolling() {
    if (timer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(timer);
      timer = null;
    }
    if (visibilityBound && doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      visibilityBound = false;
    }
    inFlight?.controller?.abort();
    inFlight = null;
    // The in-flight generation is invalidated above. A fetch implementation
    // that ignores AbortSignal will still be ignored by refresh's generation
    // check and cannot notify a store with no subscribers.
  }

  function subscribe(listener) {
    listeners.add(listener);
    if (listeners.size === 1) {
      startPolling();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stopPolling();
      }
    };
  }

  function getSnapshot() {
    return snapshot;
  }

  function getThreadEntry(threadId, environmentId = null) {
    return resolveThreadEntryFromRecords(
      candidateList(),
      candidateSnapshots,
      threadId,
      environmentId,
      snapshot?.receivedAtMs ?? null,
    );
  }

  return {
    subscribe,
    getSnapshot,
    getThreadEntry,
    setRemoteOrigins,
    refresh,
    stop: stopPolling,
  };
}

let sharedStore = null;

export function getRuntimeVersionsStore() {
  if (!sharedStore) {
    sharedStore = createRuntimeVersionsStore();
  }
  return sharedStore;
}

/**
 * React hook returning { thread, latest, status } for threadId, or null.
 * Uses React.useSyncExternalStore when passed React namespace.
 */
export function useThreadRuntimeVersion(React, threadId, environmentId = null) {
  const store = getRuntimeVersionsStore();
  const snapshot = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => null,
  );
  if (!threadId || !snapshot || !snapshot.threads) return null;
  const liveSnapshot = store.getSnapshot();
  const info = snapshot === liveSnapshot
    ? store.getThreadEntry(threadId, environmentId)
    : (() => {
      const entry = lookupThreadInPayload(snapshot, threadId, environmentId, {
        environmentIds: environmentId ? [environmentId] : [],
      });
      if (!entry) return null;
      return {
        thread: entry,
        latest: snapshot.latest,
        status: getRuntimeStatus(entry, snapshot.latest),
        receivedAtMs: typeof snapshot.receivedAtMs === "number" && Number.isFinite(snapshot.receivedAtMs)
          ? snapshot.receivedAtMs
          : null,
      };
    })();
  return info;
}

function renderStatusBadge(jsx, status, compact = false, key = undefined) {
  const state = status?.state ?? "unknown";
  const label = status?.label ?? "Unknown";
  const cls = compact
    ? `t3-rt-badge t3-rt-badge--compact t3-rt-badge--${state}`
    : `t3-rt-badge t3-rt-badge--${state}`;
  return jsx("span", {
    className: cls,
    "data-t3-runtime-status": state,
    children: [
      jsx("span", { className: "t3-rt-dot", "aria-hidden": true }, "dot"),
      jsx("span", { className: "t3-rt-badge-label", children: label }, "label"),
    ],
  }, key);
}

function isCliOutdated(outdatedSet, cliName) {
  if (outdatedSet.has("cli")) return true;
  if (cliName && outdatedSet.has(`cli:${cliName}`)) return true;
  for (const key of outdatedSet) {
    if (key.startsWith("cli:") && !cliName) return true;
  }
  return false;
}

function deduplicateOutdatedLabels(outdatedComponents) {
  const labels = [];
  const seen = new Set();
  for (const key of outdatedComponents) {
    const label = formatComponentLabel(key);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

function buildResourceItems(resources) {
  if (!isPlainObject(resources)) return [];
  const items = [];
  const cpuUsage = formatCpuUsage(resources.cpuUsedMillicores, resources.cpuLimitMillicores);
  if (cpuUsage) {
    const pct = resolvePercent(resources.cpuPercent, resources.cpuUsedMillicores, resources.cpuLimitMillicores);
    const rawPct =
      resources.cpuUsedMillicores !== null && resources.cpuLimitMillicores > 0
        ? (resources.cpuUsedMillicores / resources.cpuLimitMillicores) * 100
        : pct;
    const pctExact = rawPct !== null ? `${trimDecimal(rawPct, 2)}%` : "unknown";
    items.push({
      id: "cpu",
      label: "CPU",
      usageText: cpuUsage,
      percent: pct,
      percentText: formatResourcePercent(pct),
      state: getResourceBarState(pct),
      title: `CPU: ${cpuUsage} (${pctExact})`,
    });
  }
  const memUsage = formatMemoryUsage(resources.memoryUsedBytes, resources.memoryLimitBytes);
  if (memUsage) {
    const pct = resolvePercent(resources.memoryPercent, resources.memoryUsedBytes, resources.memoryLimitBytes);
    const rawPct =
      resources.memoryUsedBytes !== null && resources.memoryLimitBytes > 0
        ? (resources.memoryUsedBytes / resources.memoryLimitBytes) * 100
        : pct;
    const pctExact = rawPct !== null ? `${trimDecimal(rawPct, 2)}%` : "unknown";
    items.push({
      id: "memory",
      label: "Memory",
      usageText: memUsage,
      percent: pct,
      percentText: formatResourcePercent(pct),
      state: getResourceBarState(pct),
      title: `Memory: ${memUsage} (${pctExact})`,
    });
  }
  return items;
}

function renderRaisedBadge(jsx, compact = false, key = undefined) {
  return jsx("span", {
    className: compact ? "t3-rt-raised-badge t3-rt-raised-badge--compact" : "t3-rt-raised-badge",
    "data-t3-runtime-raised": "true",
    title: "Resource allowance raised via agent-resource",
    children: "raised",
  }, key);
}

function renderResourceBar(jsx, item, { compact = false } = {}) {
  const widthPct = item.percent !== null && item.percent > 0 ? `max(${item.percent}%, 6px)` : "0%";
  const a11yProps = {
    role: "progressbar",
    "aria-label": item.label,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    ...(item.percent !== null ? { "aria-valuenow": Math.round(item.percent) } : {}),
  };
  return jsx("div", {
    className: compact ? "t3-rt-res t3-rt-res--compact" : "t3-rt-res",
    "data-t3-resource-kind": item.id,
    title: item.title,
    children: [
      jsx("div", {
        className: "t3-rt-res-header",
        children: [
          jsx("span", { className: "t3-rt-res-label", children: item.label }, "lbl"),
          jsx("span", {
            className: "t3-rt-res-meta",
            children: [
              jsx("span", { className: "t3-rt-res-usage", children: item.usageText }, "usage"),
              !compact && item.percentText
                ? jsx("span", { className: `t3-rt-res-pct t3-rt-res-pct--${item.state}`, children: item.percentText }, "pct")
                : null,
            ],
          }, "meta"),
        ],
      }, "hdr"),
      jsx("div", {
        className: "t3-rt-res-track",
        ...a11yProps,
        children: jsx("div", {
          className: `t3-rt-res-fill t3-rt-res-fill--${item.state}`,
          style: { width: widthPct },
        }, "fill"),
      }, "track"),
    ],
  }, item.id);
}

function renderTooltipSummary(React, jsx, threadId, environmentId = null) {
  const info = useThreadRuntimeVersion(React, threadId, environmentId);
  if (!info) return null;
  const { thread, status } = info;
  const shortDigest = formatShortDigest(thread.agentRuntimeDigest);
  const shortGuard = formatShortVersion(thread.agentGuard);
  const cliText = formatCliVersion(thread.cli);
  const shortAis = formatShortVersion(thread.ais);
  const resourceItems = buildResourceItems(thread.resources);
  const hasVersions = Boolean(shortDigest || shortGuard || cliText || shortAis);
  if (!hasVersions && resourceItems.length === 0) return null;

  const chips = [];
  if (shortDigest) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `Pod image: ${thread.agentRuntimeDigest}`,
      children: `img ${shortDigest}`,
    }, "img"));
  }
  if (shortGuard) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `agent-guard: ${thread.agentGuard}`,
      children: `guard ${shortGuard}`,
    }, "guard"));
  }
  if (cliText) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `CLI: ${cliText}`,
      children: cliText,
    }, "cli"));
  }
  if (shortAis) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `.ais: ${thread.ais}`,
      children: `.ais ${shortAis}`,
    }, "ais"));
  }

  const children = [
    jsx("div", {
      className: "t3-rt-tooltip-header",
      children: [
        jsx("span", { className: "t3-rt-tooltip-title", children: hasVersions ? "Runtime" : "Resources" }, "title"),
        hasVersions
          ? renderStatusBadge(jsx, status, true, "badge")
          : (thread.resources?.raised ? renderRaisedBadge(jsx, true, "raised") : null),
      ],
    }, "hdr"),
  ];
  if (chips.length > 0) {
    children.push(jsx("div", {
      className: "t3-rt-tooltip-chips",
      children: chips,
    }, "chips"));
  }
  if (resourceItems.length > 0) {
    children.push(jsx("div", {
      className: "t3-rt-tooltip-resources",
      "data-t3-runtime-resources": threadId,
      children: [
        hasVersions && thread.resources?.raised
          ? jsx("div", {
            className: "t3-rt-res-section-header t3-rt-res-section-header--compact",
            children: [
              jsx("span", { className: "t3-rt-res-section-title", children: "Resources" }, "rtitle"),
              renderRaisedBadge(jsx, true, "raised"),
            ],
          }, "rhdr")
          : null,
        ...resourceItems.map((item) => renderResourceBar(jsx, item, { compact: true })),
      ],
    }, "resources"));
  }

  return jsx("div", {
    className: "t3-rt-tooltip",
    "data-t3-runtime-tooltip": threadId,
    children,
  });
}

function renderVersionRow(jsx, jsxs, key, label, value, { title, outdated, latestHint } = {}) {
  if (!value) return null;
  const fullTitle = title || value;
  return jsxs("div", {
    className: `t3-rt-row${outdated ? " t3-rt-row--outdated" : ""}`,
    children: [
      jsx("span", { className: "t3-rt-row-label", children: label }, "lbl"),
      jsxs("span", {
        className: "t3-rt-row-value",
        title: latestHint ? `${fullTitle} (latest: ${latestHint})` : fullTitle,
        children: [
          jsx("span", { className: "t3-rt-row-code", children: value }, "code"),
          outdated && latestHint
            ? jsx("span", { className: "t3-rt-row-latest", children: `→ ${latestHint}` }, "latest")
            : null,
        ],
      }, "val"),
    ],
  }, key);
}

function useGrantClock(React, enabled) {
  const hasHooks = Boolean(
    React
    && typeof React.useState === "function"
    && typeof React.useEffect === "function",
  );
  if (!hasHooks) {
    return Date.now();
  }
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!enabled) return undefined;
    const id = globalThis.setInterval(() => {
      setTick((count) => count + 1);
    }, GRANT_TICK_INTERVAL_MS);
    if (id && typeof id.unref === "function") {
      id.unref();
    }
    return () => {
      globalThis.clearInterval(id);
    };
  }, [enabled]);
  return Date.now();
}

function buildActiveGrantItems(activeGrants, nowMs, receivedAtMs = null) {
  if (!Array.isArray(activeGrants) || activeGrants.length === 0) return [];
  const items = [];
  for (let i = 0; i < activeGrants.length; i += 1) {
    const grant = activeGrants[i];
    const timing = getGrantRemaining(grant, nowMs, receivedAtMs);
    if (timing.expired) continue;
    const kindLabel = formatGrantKind(grant.kind);
    const chipLabel = grant.target ? `${kindLabel} · ${grant.target}` : kindLabel;
    const remainingText = formatGrantRemaining(timing.remainingSeconds);
    const safeId = (grant.id || grant.kind || `grant-${i}`).replace(/[^a-zA-Z0-9_-]/g, "-");
    items.push({
      key: `${grant.id || grant.kind || "grant"}-${i}`,
      domId: `t3-rt-grant-detail-${safeId}-${i}`,
      grant,
      timing,
      kindLabel,
      chipLabel,
      remainingText,
      grantedLabel: formatStartedAt(grant.grantedAt),
      expiresLabel: formatStartedAt(grant.expiresAt),
    });
  }
  return items;
}

function renderGrantDetailRow(jsx, jsxs, key, label, value, title) {
  if (!value) return null;
  return jsxs("div", {
    className: "t3-rt-row",
    children: [
      jsx("span", { className: "t3-rt-row-label", children: label }, "lbl"),
      jsxs("span", {
        className: "t3-rt-row-value",
        title: title || value,
        children: [
          jsx("span", { className: "t3-rt-row-code", children: value }, "code"),
        ],
      }, "val"),
    ],
  }, key);
}

function renderGrantChip(jsx, jsxs, item, { isActive, onHover, onFocus, onBlur, onToggle }) {
  const { grant, timing, chipLabel, remainingText } = item;
  return jsxs("button", {
    type: "button",
    className: `t3-rt-grant-chip t3-rt-grant-chip--${timing.state}${isActive ? " t3-rt-grant-chip--active" : ""}`,
    "data-t3-grant-id": grant.id || undefined,
    "data-t3-grant-kind": grant.kind || undefined,
    "data-t3-grant-state": timing.state,
    "aria-expanded": isActive ? "true" : "false",
    "aria-controls": isActive ? item.domId : undefined,
    onMouseEnter: onHover,
    onFocus,
    onBlur,
    onClick: onToggle,
    children: [
      jsx("span", { className: "t3-rt-grant-dot", "aria-hidden": true }, "dot"),
      jsx("span", { className: "t3-rt-grant-chip-label", children: chipLabel }, "label"),
      remainingText
        ? jsx("span", { className: `t3-rt-grant-chip-time t3-rt-grant-chip-time--${timing.state}`, children: remainingText }, "time")
        : null,
    ],
  }, item.key);
}

function renderGrantDetailCard(jsx, jsxs, item) {
  if (!item) return null;
  const { grant, timing, kindLabel, chipLabel, remainingText, grantedLabel, expiresLabel } = item;
  const pct = timing.percent;
  const widthPct = pct !== null && pct > 0 ? `max(${pct}%, 6px)` : "0%";
  const a11yProgressProps = {
    role: "progressbar",
    "aria-label": `${chipLabel} remaining time`,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    ...(pct !== null ? { "aria-valuenow": Math.round(pct) } : {}),
  };
  const pctLabel = pct !== null ? formatResourcePercent(pct) : null;
  const detailRows = [
    renderGrantDetailRow(jsx, jsxs, "kind", "Type", grant.kind || kindLabel, grant.kind || kindLabel),
    renderGrantDetailRow(jsx, jsxs, "target", "Target", grant.target, grant.target),
    renderGrantDetailRow(jsx, jsxs, "scope", "Scope", grant.scope, grant.scope),
    renderGrantDetailRow(jsx, jsxs, "granted", "Granted", grantedLabel, grant.grantedAt),
    renderGrantDetailRow(jsx, jsxs, "expires", "Expires", expiresLabel, grant.expiresAt),
  ].filter(Boolean);

  return jsxs("div", {
    id: item.domId,
    role: "region",
    "aria-label": `${chipLabel} details`,
    className: "t3-rt-grant-popover",
    "data-t3-grant-detail": grant.id || item.key,
    children: [
      jsx("div", { className: "t3-rt-rows", children: detailRows }, "rows"),
      timing.remainingSeconds !== null || pct !== null
        ? jsxs("div", {
          className: "t3-rt-res t3-rt-grant-progress",
          children: [
            jsxs("div", {
              className: "t3-rt-res-header",
              children: [
                jsx("span", { className: "t3-rt-res-label", children: "Remaining" }, "rlbl"),
                jsxs("span", {
                  className: "t3-rt-res-meta",
                  children: [
                    remainingText
                      ? jsx("span", { className: "t3-rt-res-usage", children: remainingText }, "rtime")
                      : null,
                    pctLabel
                      ? jsx("span", { className: `t3-rt-res-pct t3-rt-res-pct--${timing.state}`, children: pctLabel }, "rpct")
                      : null,
                  ],
                }, "rmeta"),
              ],
            }, "rhdr"),
            jsx("div", {
              className: "t3-rt-res-track",
              ...a11yProgressProps,
              children: jsx("div", {
                className: `t3-rt-res-fill t3-rt-res-fill--${timing.state}`,
                style: { width: widthPct },
              }, "rfill"),
            }, "rtrack"),
          ],
        }, "progress")
        : null,
    ],
  }, `detail-${item.key}`);
}

function renderDetailsSection(React, jsx, jsxs, SectionComp, threadId, environmentId = null, nowOverride = null) {
  const info = useThreadRuntimeVersion(React, threadId, environmentId);
  const rawGrants = info?.thread?.activeGrants ?? [];
  const hasExpiringGrant = rawGrants.some(
    (grant) => Boolean(grant.expiresAt) || typeof grant.remainingSeconds === "number",
  );
  const clockNow = useGrantClock(React, hasExpiringGrant);
  const hasStateHook = Boolean(React && typeof React.useState === "function");
  const [hoveredKey, setHoveredKey] = hasStateHook ? React.useState(null) : [null, () => {}];
  const [focusedKey, setFocusedKey] = hasStateHook ? React.useState(null) : [null, () => {}];
  const [pinnedKey, setPinnedKey] = hasStateHook ? React.useState(null) : [null, () => {}];
  if (!info) return null;
  const { thread, latest, status, receivedAtMs = null } = info;
  const nowMs = typeof nowOverride === "number" && Number.isFinite(nowOverride) ? nowOverride : clockNow;
  const outdatedSet = new Set(status?.outdatedComponents ?? []);

  const shortDigest = formatShortDigest(thread.agentRuntimeDigest);
  const latestDigest = latest ? formatShortDigest(latest.agentRuntimeDigest) : null;
  const shortGuard = formatShortVersion(thread.agentGuard);
  const latestGuard = latest ? formatShortVersion(latest.agentGuard) : null;
  const cliText = formatCliVersion(thread.cli);
  const cliName = thread.cli ? nonEmptyString(thread.cli.name) : null;
  const latestCli = cliName && latest?.clis && Object.hasOwn(latest.clis, cliName)
    ? nonEmptyString(latest.clis[cliName])
    : null;
  const shortAis = formatShortVersion(thread.ais);
  const latestAis = latest ? formatShortVersion(latest.ais) : null;
  const startedLabel = formatStartedAt(thread.podStartedAt);

  const outdatedLabels = status ? deduplicateOutdatedLabels(status.outdatedComponents) : [];
  const outdatedSummary = outdatedLabels.length > 0
    ? `Outdated: ${outdatedLabels.join(", ")}`
    : null;

  const rows = [
    renderVersionRow(jsx, jsxs, "image", "Pod image", shortDigest, {
      title: thread.agentRuntimeDigest,
      outdated: outdatedSet.has("agentRuntimeDigest"),
      latestHint: latestDigest,
    }),
    renderVersionRow(jsx, jsxs, "guard", "agent-guard", shortGuard, {
      title: thread.agentGuard,
      outdated: outdatedSet.has("agentGuard"),
      latestHint: latestGuard,
    }),
    renderVersionRow(jsx, jsxs, "cli", "CLI", cliText, {
      title: cliText,
      outdated: isCliOutdated(outdatedSet, cliName),
      latestHint: latestCli,
    }),
    renderVersionRow(jsx, jsxs, "ais", ".ais", shortAis, {
      title: thread.ais,
      outdated: outdatedSet.has("ais"),
      latestHint: latestAis,
    }),
    renderVersionRow(jsx, jsxs, "pod", "Pod", thread.podName, { title: thread.podName }),
    renderVersionRow(jsx, jsxs, "node", "Node", thread.node, { title: thread.node }),
    renderVersionRow(jsx, jsxs, "started", "Started", startedLabel, { title: thread.podStartedAt }),
  ].filter(Boolean);

  const resourceItems = buildResourceItems(thread.resources);
  const grantItems = buildActiveGrantItems(rawGrants, nowMs, receivedAtMs);
  const activeGrantKey = hoveredKey ?? focusedKey ?? pinnedKey;
  const activeGrantItem = activeGrantKey
    ? grantItems.find((item) => item.key === activeGrantKey) ?? null
    : null;

  if (rows.length === 0 && resourceItems.length === 0 && grantItems.length === 0) return null;

  const detailsChildren = [];
  if (rows.length > 0) {
    detailsChildren.push(
      jsxs("div", {
        className: "t3-rt-details-status",
        children: [
          renderStatusBadge(jsx, status, false, "badge"),
          outdatedSummary
            ? jsx("span", { className: "t3-rt-outdated-summary", title: outdatedSummary, children: outdatedSummary }, "summary")
            : null,
        ],
      }, "status"),
    );
    detailsChildren.push(jsx("div", { className: "t3-rt-rows", children: rows }, "rows"));
  }
  if (resourceItems.length > 0) {
    detailsChildren.push(
      jsx("div", {
        className: "t3-rt-details-resources",
        "data-t3-runtime-resources": threadId,
        children: [
          jsx("div", {
            className: "t3-rt-res-section-header",
            children: [
              jsx("span", { className: "t3-rt-res-section-title", children: "Resources" }, "rtitle"),
              thread.resources?.raised ? renderRaisedBadge(jsx, false, "raised") : null,
            ],
          }, "rhdr"),
          ...resourceItems.map((item) => renderResourceBar(jsx, item, { compact: false })),
        ],
      }, "resources"),
    );
  }
  if (grantItems.length > 0) {
    detailsChildren.push(
      jsxs("div", {
        className: "t3-rt-details-grants",
        "data-t3-runtime-grants": threadId,
        onMouseLeave: () => setHoveredKey(null),
        children: [
          jsxs("div", {
            className: "t3-rt-res-section-header",
            children: [
              jsx("span", { className: "t3-rt-res-section-title", children: "Permissions" }, "gtitle"),
              jsx("span", { className: "t3-rt-grant-count", children: String(grantItems.length) }, "gcount"),
            ],
          }, "ghdr"),
          jsx("div", {
            className: "t3-rt-grant-list",
            children: grantItems.map((item) =>
              renderGrantChip(jsx, jsxs, item, {
                isActive: activeGrantItem?.key === item.key,
                onHover: () => setHoveredKey(item.key),
                onFocus: () => setFocusedKey(item.key),
                onBlur: () => setFocusedKey((cur) => (cur === item.key ? null : cur)),
                onToggle: () => setPinnedKey((cur) => (cur === item.key ? null : item.key)),
              }),
            ),
          }, "glist"),
          activeGrantItem ? renderGrantDetailCard(jsx, jsxs, activeGrantItem) : null,
        ],
      }, "grants"),
    );
  }

  const body = jsxs("div", {
    className: "t3-rt-details",
    "data-t3-runtime-details": threadId,
    children: detailsChildren,
  });

  if (SectionComp) {
    return jsx(SectionComp, {
      headingId: "thread-details-runtime-heading",
      title: "Runtime",
      showHeading: true,
      "data-thread-details-compact-rows": true,
      children: body,
    });
  }
  return body;
}

/**
 * Factory for the sidebar hover tooltip component.
 */
export function createRuntimeTooltipComponent(React, jsx) {
  return function RuntimeTooltipSummary(props) {
    return renderTooltipSummary(React, jsx, props?.threadId ?? null, props?.environmentId ?? null);
  };
}

/**
 * Factory for the Thread Details Runtime section component.
 */
export function createRuntimeDetailsComponent(React, jsx, jsxs, SectionComp) {
  return function RuntimeDetailsSection(props) {
    return renderDetailsSection(
      React,
      jsx,
      jsxs,
      SectionComp,
      props?.threadId ?? null,
      props?.environmentId ?? null,
      props?.now ?? null,
    );
  };
}
