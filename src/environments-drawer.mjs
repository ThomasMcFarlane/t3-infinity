/**
 * Unified Persistent Environments Toggle & Bottom-Left Panel for T3 Infinity (mo-cfarms).
 *
 * Features:
 * - Bottom-left sidebar footer toggle button (`Environments`) alongside Settings, Usage, etc.
 * - Consolidated overload notification badge on the toggle button itself (replaces the
 *   standalone sidebar Overloaded button from upstream 0.1.17 `ose` / 0.1.19 `XW`).
 * - Bottom-left persistent panel/drawer that stays open across clicks/focus/blur and
 *   persists open state in `localStorage` across reloads (plus cross-tab sync).
 * - Strict filtering:
 *   1. Enabled in Settings ONLY (`entry.enabled === true` / `isEnabled === true` / `enabled === true`).
 *   2. Root/remote environments ONLY (excludes local machines: `PrimaryConnectionTarget`,
 *      `BearerConnectionTarget` with `local:` prefix, `isLocal`/`isPrimary` flags, or
 *      `environmentId === primaryEnvironmentId`).
 * - Live per-environment connected/disconnected status from T3's live presentations store.
 * - Live per-environment CPU and RAM usage bars/percentages read from an optional
 *   `environments` / `nodes` map on `GET /api/runtime-versions` (gracefully degrades
 *   when telemetry is absent).
 * - Inline overload details and real clear/relieve actions wired directly to upstream T3's
 *   host-pressure dismissal state (`t3code:host-pressure-dismissals`) and heaviest-agents
 *   stop component (`$J` in 0.1.17, `tG` in 0.1.19).
 * - Never hardcodes environment names, IDs, or counts.
 */

import {
  createRuntimeVersionsStore,
  getRuntimeVersionsStore,
  httpOrigin,
  isLoopbackHost,
  getResourceBarState,
  formatResourcePercent,
  formatDiskSummary,
  formatDiskUsage,
  formatMemoryUsage,
  formatBytes,
  normalizeNodeDisks,
  resolveNodeT3Version,
  resolveNodeT3Image,
  resolveNodeBrokerVersion,
  resolveNodeBrokerImage,
} from "./runtime-versions.mjs";

export const STORAGE_KEY_OPEN = "t3-infinity:environments-drawer:open";
export const STORAGE_KEY_POPOVER_OPEN = "t3-infinity:environments-popover:open";
const LOCAL_CONNECTION_PREFIX = "local:";
const PRESSURE_ORDER = ["memory", "disk", "cpu", "io"];

function getDefaultStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

/**
 * Read persisted boolean open preference from localStorage.
 */
export function readDrawerOpenPreference(
  storage = getDefaultStorage(),
  key = STORAGE_KEY_OPEN,
  defaultOpen = false,
) {
  if (!storage || typeof storage.getItem !== "function") return Boolean(defaultOpen);
  try {
    const raw = storage.getItem(key);
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    return Boolean(defaultOpen);
  } catch {
    return Boolean(defaultOpen);
  }
}

/**
 * Persist boolean open preference to localStorage.
 */
export function writeDrawerOpenPreference(
  open,
  storage = getDefaultStorage(),
  key = STORAGE_KEY_OPEN,
) {
  if (!storage || typeof storage.setItem !== "function") return false;
  try {
    storage.setItem(key, open ? "true" : "false");
    return true;
  } catch {
    return false;
  }
}

function isLoopbackOrEmptyUrl(urlStr) {
  if (typeof urlStr !== "string" || !urlStr.trim()) return true;
  let host = "";
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(urlStr.trim())
      ? urlStr.trim()
      : `https://${urlStr.trim()}`;
    host = new URL(withScheme).hostname.toLowerCase();
  } catch {
    return true;
  }
  return isLoopbackHost(host);
}

function wsToHttpUrl(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (/^wss:\/\//i.test(trimmed)) return `https://${trimmed.slice(6)}`;
  if (/^ws:\/\//i.test(trimmed)) return `http://${trimmed.slice(5)}`;
  return "";
}

function unwrapOption(value) {
  if (!value || typeof value !== "object") return null;
  if (value._tag === "None") return null;
  if (value._tag === "Some") return value.value && typeof value.value === "object" ? value.value : null;
  if ("value" in value && value.value && typeof value.value === "object") return value.value;
  return value;
}

function collectAlternateRouteUrls(env) {
  const routes = Array.isArray(env?.entry?.alternateRoutes)
    ? env.entry.alternateRoutes
    : Array.isArray(env?.alternateRoutes)
      ? env.alternateRoutes
      : [];
  const urls = [];
  for (const route of routes) {
    if (!route || typeof route !== "object") continue;
    const routeTarget = route.target && typeof route.target === "object" ? route.target : null;
    const routeProfile = unwrapOption(route.profile);
    urls.push(
      routeTarget?.httpBaseUrl,
      routeProfile?.httpBaseUrl,
      route.httpBaseUrl,
      wsToHttpUrl(routeTarget?.wsBaseUrl),
      wsToHttpUrl(routeProfile?.wsBaseUrl),
      wsToHttpUrl(route.wsBaseUrl),
    );
  }
  return urls;
}

export function resolveEnvironmentHttpUrl(env, getPreparedConnection = null) {
  if (!env || typeof env !== "object") return "";
  const target = env.entry?.target ?? env.target ?? null;
  const profile = unwrapOption(env.entry?.profile ?? env.profile);
  const envId = env.environmentId ?? env.id ?? env.entry?.environmentId ?? null;
  let prepared = null;
  if (envId && typeof getPreparedConnection === "function") {
    try {
      prepared = getPreparedConnection(envId);
    } catch {
      prepared = null;
    }
  }
  const candidates = [
    target?.httpBaseUrl,
    env.httpBaseUrl,
    env.entry?.httpBaseUrl,
    profile?.httpBaseUrl,
    prepared?.httpBaseUrl,
    wsToHttpUrl(target?.wsBaseUrl),
    wsToHttpUrl(env.wsBaseUrl),
    wsToHttpUrl(env.entry?.wsBaseUrl),
    wsToHttpUrl(profile?.wsBaseUrl),
    wsToHttpUrl(prepared?.wsBaseUrl),
    ...collectAlternateRouteUrls(env),
    env.displayUrl,
    target?.url,
  ];
  let firstNonEmpty = "";
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (!firstNonEmpty) firstNonEmpty = trimmed;
    if (httpOrigin(trimmed)) {
      return trimmed;
    }
  }
  return firstNonEmpty;
}

/**
 * Returns true if the given environment entry represents a local machine
 * rather than a root/remote environment.
 *
 * Matches upstream T3 0.1.17 & 0.1.19 predicates:
 * - target._tag === "PrimaryConnectionTarget" (unless backed by a non-loopback remote web origin)
 * - target._tag === "BearerConnectionTarget" && target.connectionId.startsWith("local:")
 * - env.isLocal === true || env.isPrimary === true
 * - primaryEnvironmentId != null && env.environmentId === primaryEnvironmentId
 */
export function isLocalEnvironmentEntry(env, primaryEnvironmentId = null) {
  if (!env || typeof env !== "object") return true;
  if (env.isLocal === true) return true;

  const target = env.entry?.target ?? env.target ?? null;
  const candidateUrl = resolveEnvironmentHttpUrl(env);
  const isRemotePrimary =
    target && typeof target === "object"
    && target._tag === "PrimaryConnectionTarget"
    && !isLoopbackOrEmptyUrl(candidateUrl);

  if (isRemotePrimary) return false;

  if (env.isPrimary === true) return true;

  const envId = typeof env.environmentId === "string" ? env.environmentId : null;
  if (
    primaryEnvironmentId != null &&
    primaryEnvironmentId !== "" &&
    envId === String(primaryEnvironmentId)
  ) {
    return true;
  }

  if (target && typeof target === "object") {
    if (target._tag === "PrimaryConnectionTarget") return true;
    if (
      target._tag === "BearerConnectionTarget" &&
      typeof target.connectionId === "string" &&
      target.connectionId.startsWith(LOCAL_CONNECTION_PREFIX)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true ONLY if the environment is explicitly enabled in Settings.
 */
export function isEnvironmentEnabled(env) {
  if (!env || typeof env !== "object") return false;
  if (env.entry && typeof env.entry === "object" && "enabled" in env.entry) {
    return env.entry.enabled === true;
  }
  if ("isEnabled" in env && typeof env.isEnabled === "boolean") {
    return env.isEnabled === true;
  }
  if ("enabled" in env && typeof env.enabled === "boolean") {
    return env.enabled === true;
  }
  return false;
}

/**
 * Extract the raw error string from a T3 environment / connection object,
 * using upstream's `formatConnectionError(connection)` when available.
 */
export function extractEnvironmentDisconnectError(env, formatConnectionError = null) {
  if (!env || typeof env !== "object") return "";
  const conn = env.connection && typeof env.connection === "object" ? env.connection : null;

  if (conn && typeof formatConnectionError === "function") {
    try {
      const formatted = formatConnectionError(conn);
      if (typeof formatted === "string" && formatted.trim()) {
        return formatted.trim();
      }
    } catch {
      // Fall through to raw field inspection.
    }
  }

  const candidates = [
    conn?.error,
    conn?.lastError,
    conn?.errorMessage,
    conn?.reason,
    env.error,
    env.lastError,
    env.errorMessage,
    env.entry?.unsupportedReason,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
    if (candidate && typeof candidate === "object" && typeof candidate.message === "string" && candidate.message.trim()) {
      return candidate.message.trim();
    }
  }
  return "";
}

/**
 * Build the human-readable disconnect/error tooltip message for a disconnected
 * environment row, matching upstream T3's connection status copy.
 */
export function getEnvironmentDisconnectMessage(env, status, formatConnectionError = null) {
  const errText = extractEnvironmentDisconnectError(env, formatConnectionError);
  const conn = env?.connection && typeof env.connection === "object" ? env.connection : null;
  const rawPhase = String(
    conn?.phase ?? env?.connectionState ?? env?.phase ?? "",
  )
    .trim()
    .toLowerCase();

  if (rawPhase === "reconnecting" || rawPhase === "backoff") {
    if (conn?.awaitingApproval) {
      return errText || "Waiting for approval on the host";
    }
    return errText ? `Reconnecting: ${errText}` : "Reconnecting…";
  }
  if (rawPhase === "error") {
    return errText ? `Connection failed: ${errText}` : "Connection failed";
  }
  if (rawPhase === "connecting") {
    return errText ? `Connecting… (${errText})` : "Connecting…";
  }
  if (rawPhase === "unsupported") {
    return errText ? `Client not supported: ${errText}` : "Client not supported";
  }
  if (rawPhase === "offline") {
    return errText ? `Offline: ${errText}` : "Offline";
  }
  if (rawPhase === "available") {
    return errText ? `Not connected: ${errText}` : "Not connected";
  }
  if (errText) return errText;
  return status?.detail || "Disconnected";
}

/**
 * Derives live connected/disconnected status from T3's connection state.
 */
export function getEnvironmentConnectionStatus(env) {
  const rawPhase = String(
    env?.connection?.phase ?? env?.connectionState ?? env?.phase ?? "",
  )
    .trim()
    .toLowerCase();

  if (rawPhase === "connected") {
    return {
      connected: true,
      state: "connected",
      label: "Connected",
      detail: "Connected",
    };
  }
  if (rawPhase === "connecting") {
    return {
      connected: false,
      state: "connecting",
      label: "Disconnected",
      detail: "Disconnected (connecting)",
    };
  }
  if (rawPhase === "reconnecting" || rawPhase === "backoff") {
    return {
      connected: false,
      state: "reconnecting",
      label: "Disconnected",
      detail: "Disconnected (reconnecting)",
    };
  }
  if (rawPhase === "error") {
    return {
      connected: false,
      state: "error",
      label: "Disconnected",
      detail: "Disconnected (error)",
    };
  }
  if (rawPhase === "unsupported") {
    return {
      connected: false,
      state: "unsupported",
      label: "Disconnected",
      detail: "Disconnected (unsupported)",
    };
  }
  return {
    connected: false,
    state: "disconnected",
    label: "Disconnected",
    detail: "Disconnected",
  };
}

function toFiniteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function toFiniteNonNegative(value) {
  const n = toFiniteNumber(value);
  return n !== null && n >= 0 ? n : null;
}

function clampPercent(value) {
  const n = toFiniteNumber(value);
  if (n === null || n < 0) return null;
  return Math.min(100, Math.max(0, n));
}

function computePercent(used, total) {
  const u = toFiniteNumber(used);
  const t = toFiniteNumber(total);
  if (u === null || t === null || t <= 0 || u < 0) return null;
  return clampPercent((u / t) * 100);
}

const NODE_BYTES_PER_TIB = 1024 * 1024 * 1024 * 1024;

function trimFixed(value, maxDecimals) {
  const fixed = value.toFixed(maxDecimals);
  return maxDecimals > 0 ? fixed.replace(/\.?0+$/, "") : fixed;
}

function formatCoreCount(millicores) {
  const cores = millicores / 1000;
  if (millicores > 0 && millicores < 10) {
    return trimFixed(cores, 3);
  }
  return trimFixed(cores, cores >= 10 ? 1 : 2);
}

/**
 * Format node CPU usage vs total capacity (e.g. "31.3 / 128 cores").
 * Returns null when total capacity is absent.
 */
export function formatNodeCpuDetail(telemetry) {
  if (!telemetry || typeof telemetry !== "object") return null;
  const limit = toFiniteNonNegative(telemetry.cpuLimitMillicores);
  if (limit === null || limit <= 0) return null;
  let used = toFiniteNonNegative(telemetry.cpuUsedMillicores);
  if (used === null) {
    const pct = clampPercent(telemetry.cpuPercent);
    if (pct !== null) {
      used = (pct / 100) * limit;
    }
  }
  const unit = limit === 1000 ? "core" : "cores";
  const limitText = formatCoreCount(limit);
  if (used === null) return `— / ${limitText} ${unit}`;
  return `${formatCoreCount(used)} / ${limitText} ${unit}`;
}

/**
 * Format node RAM usage vs total capacity (e.g. "93.8 / 251.5 GiB").
 * Returns null when total capacity is absent.
 */
export function formatNodeMemoryDetail(telemetry) {
  if (!telemetry || typeof telemetry !== "object") return null;
  const limit = toFiniteNonNegative(telemetry.memoryLimitBytes);
  if (limit === null || limit <= 0) return null;
  let used = toFiniteNonNegative(telemetry.memoryUsedBytes);
  if (used === null) {
    const pct = clampPercent(telemetry.memoryPercent);
    if (pct !== null) {
      used = (pct / 100) * limit;
    }
  }
  if (used !== null && limit >= NODE_BYTES_PER_TIB && used >= NODE_BYTES_PER_TIB) {
    const u = used / NODE_BYTES_PER_TIB;
    const t = limit / NODE_BYTES_PER_TIB;
    return `${trimFixed(u, u >= 10 ? 1 : 2)} / ${trimFixed(t, t >= 10 ? 1 : 2)} TiB`;
  }
  return formatMemoryUsage(used, limit);
}

/**
 * Extract normalized CPU/RAM/Disk/version metrics from a single node/environment telemetry record.
 * Omits optional raw/disk/version keys when absent to keep legacy CPU/RAM-only records minimal.
 */
export function normalizeNodeTelemetry(raw) {
  if (!raw || typeof raw !== "object") return null;

  const rawCpuUsedMillicores =
    toFiniteNonNegative(raw.cpuUsedMillicores) ??
    toFiniteNonNegative(raw.cpu?.usedMillicores) ??
    (() => {
      const usedCores = toFiniteNonNegative(raw.cpuUsedCores ?? raw.cpu?.usedCores);
      return usedCores !== null ? Math.round(usedCores * 1000) : null;
    })();

  const rawCpuLimitMillicores =
    toFiniteNonNegative(raw.cpuLimitMillicores) ??
    toFiniteNonNegative(raw.cpuTotalMillicores) ??
    toFiniteNonNegative(raw.cpuCapacityMillicores) ??
    toFiniteNonNegative(raw.cpu?.limitMillicores) ??
    toFiniteNonNegative(raw.cpu?.totalMillicores) ??
    toFiniteNonNegative(raw.cpu?.capacityMillicores) ??
    (() => {
      const totalCores = toFiniteNonNegative(
        raw.cpuTotalCores ??
        raw.cpuCores ??
        raw.cpuCapacityCores ??
        raw.cpuLimitCores ??
        raw.cpu?.totalCores ??
        raw.cpu?.cores ??
        raw.cpu?.capacityCores ??
        raw.cpu?.limitCores,
      );
      return totalCores !== null ? Math.round(totalCores * 1000) : null;
    })();

  const cpuPercent =
    clampPercent(raw.cpuPercent) ??
    clampPercent(raw.cpuUsedPercent) ??
    clampPercent(raw.cpu?.percent) ??
    computePercent(rawCpuUsedMillicores, rawCpuLimitMillicores);

  const rawMemoryUsedBytes =
    toFiniteNonNegative(raw.memoryUsedBytes) ??
    toFiniteNonNegative(raw.ramUsedBytes) ??
    toFiniteNonNegative(raw.memory?.usedBytes) ??
    toFiniteNonNegative(raw.ram?.usedBytes);

  const rawMemoryLimitBytes =
    toFiniteNonNegative(raw.memoryLimitBytes) ??
    toFiniteNonNegative(raw.memoryTotalBytes) ??
    toFiniteNonNegative(raw.ramLimitBytes) ??
    toFiniteNonNegative(raw.ramTotalBytes) ??
    toFiniteNonNegative(raw.memoryCapacityBytes) ??
    toFiniteNonNegative(raw.ramCapacityBytes) ??
    toFiniteNonNegative(raw.memory?.limitBytes) ??
    toFiniteNonNegative(raw.memory?.totalBytes) ??
    toFiniteNonNegative(raw.ram?.limitBytes) ??
    toFiniteNonNegative(raw.ram?.totalBytes);

  const memoryPercent =
    clampPercent(raw.memoryPercent) ??
    clampPercent(raw.ramPercent) ??
    clampPercent(raw.memory?.percent) ??
    clampPercent(raw.ram?.percent) ??
    computePercent(rawMemoryUsedBytes, rawMemoryLimitBytes);

  const cpuUsedMillicores =
    rawCpuUsedMillicores !== null
      ? rawCpuUsedMillicores
      : rawCpuLimitMillicores !== null && rawCpuLimitMillicores > 0 && cpuPercent !== null
        ? Math.round((cpuPercent / 100) * rawCpuLimitMillicores)
        : null;

  const memoryUsedBytes =
    rawMemoryUsedBytes !== null
      ? rawMemoryUsedBytes
      : rawMemoryLimitBytes !== null && rawMemoryLimitBytes > 0 && memoryPercent !== null
        ? Math.round((memoryPercent / 100) * rawMemoryLimitBytes)
        : null;

  const disks = normalizeNodeDisks(raw);
  const t3Version = resolveNodeT3Version(raw);
  const t3Image = resolveNodeT3Image(raw);
  const brokerVersion = resolveNodeBrokerVersion(raw);
  const brokerImage = resolveNodeBrokerImage(raw);

  if (
    cpuPercent === null &&
    memoryPercent === null &&
    rawCpuLimitMillicores === null &&
    rawMemoryLimitBytes === null &&
    disks.length === 0 &&
    !t3Version &&
    !t3Image &&
    !brokerVersion &&
    !brokerImage
  ) {
    return null;
  }

  const result = {
    cpuPercent,
    memoryPercent,
  };
  if (cpuUsedMillicores !== null) result.cpuUsedMillicores = cpuUsedMillicores;
  if (rawCpuLimitMillicores !== null && rawCpuLimitMillicores > 0) {
    result.cpuLimitMillicores = rawCpuLimitMillicores;
  }
  if (memoryUsedBytes !== null) result.memoryUsedBytes = memoryUsedBytes;
  if (rawMemoryLimitBytes !== null && rawMemoryLimitBytes > 0) {
    result.memoryLimitBytes = rawMemoryLimitBytes;
  }
  if (disks.length > 0) {
    result.disks = disks;
    const agentDisk = disks.find((d) =>
      d.id === "agent-disk" || /agent/i.test(d.id) || /agent/i.test(d.label),
    ) ?? null;
    result.disk = disks.find((d) => d !== agentDisk) ?? disks[0] ?? null;
    if (agentDisk) {
      result.agentDisk = agentDisk;
    }
  }
  if (t3Version) result.t3Version = t3Version;
  if (t3Image) result.t3Image = t3Image;
  if (brokerVersion) result.brokerVersion = brokerVersion;
  if (brokerImage) result.brokerImage = brokerImage;
  return result;
}

/**
 * Extract candidate node key(s) from a displayUrl/hostname without hardcoding names.
 * Example: "https://t3.node-a.example.com" -> ["t3.node-a.example.com", "node-a"]
 * Example: "https://worker-a.example.com:8443" -> ["worker-a.example.com", "worker-a"]
 */
export function extractHostnameNodeCandidates(displayUrl) {
  if (typeof displayUrl !== "string") return [];
  const trimmed = displayUrl.trim();
  if (!trimmed) return [];
  let host = trimmed;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    host = new URL(withScheme).hostname;
  } catch {
    host = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[/?#:]/)[0] || "";
  }
  host = host.trim().toLowerCase();
  if (!host) return [];
  const candidates = [host];
  const parts = host.split(".").filter(Boolean);
  if (parts.length >= 2) {
    // Generic prefix handling: if first label is a service prefix like "t3", take the next label.
    if ((parts[0] === "t3" || parts[0] === "app") && parts.length >= 3) {
      candidates.push(parts[1]);
    }
    candidates.push(parts[0]);
  }
  return candidates;
}

/**
 * Extract an optional `nodes` (or `environments`) telemetry map from a
 * `GET /api/runtime-versions` response payload.
 */
export function extractEnvironmentTelemetryMap(payload) {
  const map = new Map();
  if (!payload || typeof payload !== "object") return map;

  for (const source of [payload.nodes, payload.environments]) {
    if (!source || typeof source !== "object") continue;
    if (Array.isArray(source)) {
      for (const entry of source) {
        if (!entry || typeof entry !== "object") continue;
        const normalized = normalizeNodeTelemetry(entry);
        if (!normalized) continue;
        const id = typeof entry.environmentId === "string" ? entry.environmentId.trim() : "";
        const node = typeof entry.node === "string" ? entry.node.trim() : "";
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        const label = typeof entry.label === "string" ? entry.label.trim() : "";
        if (id && !map.has(id)) map.set(id, normalized);
        for (const alias of [node, name, label]) {
          if (alias) {
            const k = alias.toLowerCase();
            if (!map.has(k)) map.set(k, normalized);
          }
        }
      }
      continue;
    }

    for (const [key, entry] of Object.entries(source)) {
      const normalized = normalizeNodeTelemetry(entry);
      if (!normalized) continue;
      const trimmed = String(key || "").trim();
      if (!trimmed) continue;
      if (!map.has(trimmed)) map.set(trimmed, normalized);
      const lower = trimmed.toLowerCase();
      if (!map.has(lower)) map.set(lower, normalized);
    }
  }

  return map;
}

/**
 * Look up live CPU/RAM telemetry for an environment by ID, normalized label,
 * or hostname prefix from displayUrl.
 */
export function lookupEnvironmentTelemetry(telemetryMap, environmentId, label, displayUrl = "") {
  if (!(telemetryMap instanceof Map) || telemetryMap.size === 0) return null;
  if (environmentId && telemetryMap.has(environmentId)) {
    return telemetryMap.get(environmentId);
  }
  const lowerId = typeof environmentId === "string" ? environmentId.trim().toLowerCase() : "";
  if (lowerId && telemetryMap.has(lowerId)) {
    return telemetryMap.get(lowerId);
  }
  const lowerLabel = typeof label === "string" ? label.trim().toLowerCase() : "";
  if (lowerLabel && telemetryMap.has(lowerLabel)) {
    return telemetryMap.get(lowerLabel);
  }
  for (const candidate of extractHostnameNodeCandidates(displayUrl)) {
    if (telemetryMap.has(candidate)) {
      return telemetryMap.get(candidate);
    }
  }
  return null;
}

/**
 * Classify bar tone for CPU/RAM percentage using runtime-versions thresholds
 * (>= 80 warning, >= 90 critical).
 */
export function getMetricBarTone(percent) {
  return getResourceBarState(percent);
}

/**
 * Format percentage compactly for display (e.g. "42%", "99%").
 */
export function formatMetricPercent(percent) {
  const n = clampPercent(percent);
  if (n === null) return "—";
  return formatResourcePercent(n);
}

/**
 * Extract active severe pressure kinds for an environment using upstream's
 * pressure object shape (`{ cpu, memory, io, disk, severeSince, macOSMemory, heaviestAgents }`).
 */
export function getSeverePressureKinds(pressure) {
  if (!pressure || typeof pressure !== "object") return [];
  return PRESSURE_ORDER.filter((kind) => pressure[kind] === "severe");
}

/**
 * Format a pressure kind into a concise, human-readable badge label.
 */
export function formatPressureKindLabel(kind) {
  switch (kind) {
    case "cpu":
      return "Overloaded";
    case "memory":
      return "Low memory";
    case "disk":
      return "Disk full";
    case "io":
      return "I/O waits";
    default:
      return String(kind || "Overloaded");
  }
}

/**
 * Strictly filters T3's live environment list to ONLY:
 * - enabled in Settings
 * - root/remote environments (excluding local machines)
 *
 * Attaches live connection status, optional CPU/RAM telemetry, and active
 * overload/host-pressure details.
 */
export function filterPersistentEnvironments(environments, options = {}) {
  const {
    primaryEnvironmentId = null,
    telemetryMap = null,
    pressureByEnv = null,
    dismissals = [],
    nowMs = Date.now(),
    filterDismissed = null,
    formatConnectionError = null,
    getPreparedConnection = null,
  } = options;
  if (!Array.isArray(environments)) return [];

  const seen = new Set();
  const result = [];

  for (const env of environments) {
    if (!env || typeof env !== "object") continue;

    const envId = typeof env.environmentId === "string" ? env.environmentId.trim() : "";
    if (!envId || seen.has(envId)) continue;

    if (!isEnvironmentEnabled(env)) continue;
    const isLocal = isLocalEnvironmentEntry(env, primaryEnvironmentId);

    const status = getEnvironmentConnectionStatus(env);
    let pressure = null;
    if (pressureByEnv instanceof Map) {
      pressure = pressureByEnv.get(envId) ?? null;
    } else if (pressureByEnv && typeof pressureByEnv === "object") {
      pressure = pressureByEnv[envId] ?? null;
    }

    let pressureKinds = [];
    if (status.connected && pressure) {
      if (typeof filterDismissed === "function") {
        pressureKinds = filterDismissed(dismissals, { environmentId: envId, pressure }, nowMs);
      } else {
        pressureKinds = getSeverePressureKinds(pressure);
      }
    }

    const overloaded = Array.isArray(pressureKinds) && pressureKinds.length > 0;
    // Exclude local machines unless they are actively overloaded (never drop overload alerts).
    if (isLocal && !overloaded) continue;

    seen.add(envId);

    const rawLabel =
      env.label ?? env.environmentLabel ?? env.entry?.target?.label ?? envId;
    const label = String(rawLabel || envId).trim() || envId;
    const displayUrl = typeof env.displayUrl === "string" ? env.displayUrl : "";
    const telemetryLookupUrl = displayUrl || resolveEnvironmentHttpUrl(env, getPreparedConnection);
    const pinned = Boolean(env.pinned ?? env.isPinned ?? env.entry?.pinned);
    const telemetry = lookupEnvironmentTelemetry(telemetryMap, envId, label, telemetryLookupUrl);
    const canDismissUntilClear = Boolean(overloaded && pressure?.severeSince !== undefined);
    const disconnectError = status.connected
      ? ""
      : extractEnvironmentDisconnectError(env, formatConnectionError);
    const disconnectMessage = status.connected
      ? ""
      : getEnvironmentDisconnectMessage(env, status, formatConnectionError);
    const signInMissing = Boolean(env?.connection?.signInMissing);
    const canRetry = !status.connected && status.state !== "unsupported";

    result.push({
      environmentId: envId,
      label,
      displayUrl,
      pinned,
      connected: status.connected,
      state: status.state,
      statusLabel: status.label,
      statusDetail: status.detail,
      disconnectError,
      disconnectMessage,
      signInMissing,
      canRetry,
      telemetry,
      pressure,
      pressureKinds: overloaded ? pressureKinds : [],
      overloaded,
      isLocalAlert: isLocal && overloaded,
      canDismissUntilClear,
    });
  }

  result.sort((a, b) => {
    if (a.overloaded !== b.overloaded) return a.overloaded ? -1 : 1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const byLabel = a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
    if (byLabel !== 0) return byLabel;
    return a.environmentId.localeCompare(b.environmentId);
  });

  return result;
}

/**
 * Builds summary counts and accessible label for the Environments footer toggle & header.
 */
export function summarizeEnvironments(items) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  let connected = 0;
  let overloaded = 0;
  for (const item of list) {
    if (!item) continue;
    if (item.connected) connected += 1;
    if (item.overloaded) overloaded += 1;
  }
  const disconnected = total - connected;
  const badgeText = total === 0 ? "0" : `${connected}/${total}`;
  const parts = [];
  if (total === 0) {
    parts.push("No enabled remote environments");
  } else {
    parts.push(
      `${connected} of ${total} remote environment${total === 1 ? "" : "s"} connected`,
    );
    if (disconnected > 0) parts.push(`${disconnected} disconnected`);
  }
  if (overloaded > 0) {
    parts.push(`${overloaded} overloaded`);
  }
  return {
    total,
    connected,
    disconnected,
    overloaded,
    badgeText,
    ariaLabel: parts.join(", "),
  };
}

/**
 * Shared pub/sub open-state controller so the footer toggle button and the
 * persistent bottom-left panel stay synchronized across React trees & tabs.
 */
export function createDrawerStateController(storage = null, key = STORAGE_KEY_OPEN) {
  let listeners = new Set();
  let current = readDrawerOpenPreference(storage ?? getDefaultStorage(), key, false);

  function notify() {
    for (const listener of listeners) {
      try {
        listener(current);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  return {
    getOpen() {
      return current;
    },
    setOpen(next) {
      const value = Boolean(next);
      if (value === current) return current;
      current = value;
      writeDrawerOpenPreference(current, storage ?? getDefaultStorage(), key);
      notify();
      return current;
    },
    toggle() {
      return this.setOpen(!current);
    },
    syncFromStorage() {
      const value = readDrawerOpenPreference(storage ?? getDefaultStorage(), key, false);
      if (value !== current) {
        current = value;
        notify();
      }
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function collectEnvironmentNodeCandidates(env, value) {
  const target = env.entry?.target ?? env.target;
  const label = env.label ?? env.environmentLabel ?? target?.label;
  const nodeCandidates = new Set();
  if (typeof label === "string" && label.trim()) {
    nodeCandidates.add(label.trim().toLowerCase());
  }
  for (const candidate of extractHostnameNodeCandidates(value)) {
    nodeCandidates.add(candidate);
  }
  if (typeof env.displayUrl === "string" && env.displayUrl.trim() && env.displayUrl.trim() !== value) {
    for (const candidate of extractHostnameNodeCandidates(env.displayUrl)) {
      nodeCandidates.add(candidate);
    }
  }
  for (const altUrl of collectAlternateRouteUrls(env)) {
    for (const candidate of extractHostnameNodeCandidates(altUrl)) {
      nodeCandidates.add(candidate);
    }
  }
  if (typeof target?.host === "string" && target.host.trim()) {
    for (const candidate of extractHostnameNodeCandidates(target.host)) {
      nodeCandidates.add(candidate);
    }
  }
  return [...nodeCandidates];
}

// Collect enabled environments (including local/primary) so cluster-wide
// payloads can map idle threads on any enabled environment to its owner node.
export function knownEnvironmentEntries(environments, getPreparedConnection = null) {
  const entries = [];
  for (const env of Array.isArray(environments) ? environments : []) {
    if (!isEnvironmentEnabled(env)) continue;
    const value = resolveEnvironmentHttpUrl(env, getPreparedConnection);
    const environmentId = env.environmentId ?? env.id ?? env.entry?.environmentId;
    if (!environmentId) continue;
    entries.push({
      environmentId,
      nodes: collectEnvironmentNodeCandidates(env, value),
    });
  }
  return entries;
}

// Collect enabled remote environments for the runtime-versions store.
// Connected HTTP origins are polled directly; Relay/SSH and disconnected
// enabled remote environments still register `{ environmentId, nodes }` so
// cluster-wide payloads preserve `nodeOwners` mapping.
export function connectedOrigins(environments, primaryEnvironmentId, getPreparedConnection = null) {
  const origins = [];
  for (const env of Array.isArray(environments) ? environments : []) {
    if (!isEnvironmentEnabled(env) || isLocalEnvironmentEntry(env, primaryEnvironmentId)) continue;
    const connected = getEnvironmentConnectionStatus(env).connected;
    const value = resolveEnvironmentHttpUrl(env, getPreparedConnection);
    const environmentId = env.environmentId ?? env.id ?? env.entry?.environmentId;
    origins.push({
      origin: connected ? value : "",
      environmentId,
      nodes: collectEnvironmentNodeCandidates(env, value),
    });
  }
  return origins;
}

let sharedController = null;
let sharedTelemetryStore = null;

function getSharedController() {
  if (!sharedController) {
    sharedController = createDrawerStateController();
  }
  return sharedController;
}

const DEFAULT_TELEMETRY_STATUS = Object.freeze({
  stale: false,
  consecutiveFailures: 0,
  lastError: null,
  lastSuccessAt: 0,
});

function readStoreStatus(store) {
  if (store && typeof store.getStatus === "function") {
    const status = store.getStatus();
    if (status && typeof status === "object") {
      return {
        stale: Boolean(status.stale),
        consecutiveFailures: Number(status.consecutiveFailures) || 0,
        lastError: typeof status.lastError === "string" && status.lastError ? status.lastError : null,
        lastSuccessAt: Number(status.lastSuccessAt) || 0,
      };
    }
  }
  return DEFAULT_TELEMETRY_STATUS;
}

export function createRuntimeVersionsTelemetryAdapter(
  rtStore = getRuntimeVersionsStore(),
  { getPreparedConnection = null } = {},
) {
  return {
    async refresh() {
      return extractEnvironmentTelemetryMap(await rtStore.refresh());
    },
    setEnvironments(environments, primaryEnvironmentId, getPreparedConnectionOverride = undefined) {
      const preparedFn = getPreparedConnectionOverride !== undefined
        ? getPreparedConnectionOverride
        : getPreparedConnection;
      const entries = connectedOrigins(environments, primaryEnvironmentId, preparedFn);
      const knownEntries = knownEnvironmentEntries(environments, preparedFn);
      if (typeof rtStore.setRemoteOrigins === "function") {
        rtStore.setRemoteOrigins(entries, knownEntries);
      } else if (typeof rtStore.setKnownEnvironments === "function") {
        rtStore.setKnownEnvironments(knownEntries);
      }
    },
    getSnapshot() {
      return extractEnvironmentTelemetryMap(rtStore.getSnapshot());
    },
    getStatus() {
      return readStoreStatus(rtStore);
    },
    subscribe(listener) {
      return rtStore.subscribe(() => {
        listener(extractEnvironmentTelemetryMap(rtStore.getSnapshot()), readStoreStatus(rtStore));
      });
    },
  };
}

// Use the shared poller by default. Explicit test/standalone options still
// create an isolated store and use the same desktop resolution and failover.
export function createEnvironmentTelemetryStore({ url, timeoutMs, ...options } = {}) {
  if (!url && timeoutMs === undefined && !Object.keys(options).length) {
    return createRuntimeVersionsTelemetryAdapter();
  }
  const store = createRuntimeVersionsStore({
    ...options,
    fetchTimeoutMs: timeoutMs,
    ...(url ? { candidateUrls: [String(url)] } : {}),
  });
  return createRuntimeVersionsTelemetryAdapter(store);
}

function getSharedTelemetryStore() {
  if (!sharedTelemetryStore) sharedTelemetryStore = createEnvironmentTelemetryStore();
  return sharedTelemetryStore;
}

function useSharedDrawerOpen(React, controller) {
  const [open, setOpen] = React.useState(() => controller.getOpen());
  React.useEffect(() => {
    setOpen(controller.getOpen());
    const unsub = controller.subscribe(setOpen);
    const onStorage = (event) => {
      if (event && event.key === STORAGE_KEY_OPEN) {
        controller.syncFromStorage();
      }
    };
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("storage", onStorage);
    }
    return () => {
      unsub();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", onStorage);
      }
    };
  }, [controller]);
  return open;
}

function useSharedTelemetry(React, store) {
  const [state, setState] = React.useState(() => ({
    telemetryMap: store.getSnapshot(),
    telemetryStatus: readStoreStatus(store),
  }));
  React.useEffect(() => {
    const sync = (nextMap, nextStatus) => {
      setState({
        telemetryMap: nextMap !== undefined ? nextMap : store.getSnapshot(),
        telemetryStatus: nextStatus !== undefined ? nextStatus : readStoreStatus(store),
      });
    };
    sync(store.getSnapshot(), readStoreStatus(store));
    return store.subscribe((nextMap, nextStatus) => {
      sync(nextMap, nextStatus);
    });
  }, [store]);
  return state;
}

/**
 * Create the unified footer toggle button + bottom-left persistent drawer pair,
 * bound directly to T3's live React hooks and upstream overload/pressure actions.
 */
export function createEnvironmentsDrawerComponents({
  React,
  jsx,
  jsxs,
  useEnvironments,
  usePrimaryEnvironmentId,
  useHostPressureMap = null,
  useDismissals = null,
  filterDismissed = null,
  applyDismissal = null,
  useRetryConnection = null,
  formatConnectionError = null,
  HeaviestAgentsComp = null,
  FooterButtonComp = null,
  getPreparedConnection = null,
  controller = null,
  telemetryStore = null,
}) {
  const resolvedController = controller ?? getSharedController();
  const resolvedTelemetry = telemetryStore ?? getSharedTelemetryStore();

  function useDrawerData() {
    const envSnapshot =
      typeof useEnvironments === "function" ? useEnvironments() : null;
    const rawEnvironments = Array.isArray(envSnapshot?.environments)
      ? envSnapshot.environments
      : [];
    const primaryEnvironmentId =
      typeof usePrimaryEnvironmentId === "function"
        ? usePrimaryEnvironmentId()
        : null;
    const pressureByEnv =
      typeof useHostPressureMap === "function" ? useHostPressureMap() : null;
    const dismissalState =
      typeof useDismissals === "function" ? useDismissals() : [null, null];
    const dismissals = Array.isArray(dismissalState?.[0]) ? dismissalState[0] : [];
    const setDismissals =
      typeof dismissalState?.[1] === "function" ? dismissalState[1] : null;
    const retryNowFn =
      typeof useRetryConnection === "function" ? useRetryConnection() : null;
    React.useEffect(() => {
      resolvedTelemetry.setEnvironments?.(rawEnvironments, primaryEnvironmentId, getPreparedConnection);
    }, [rawEnvironments, primaryEnvironmentId]);
    const { telemetryMap, telemetryStatus } = useSharedTelemetry(React, resolvedTelemetry);
    const [clockTick, setClockTick] = React.useState(() => Date.now());
    React.useEffect(() => {
      const id = setInterval(() => {
        setClockTick(Date.now());
      }, 60_000);
      return () => clearInterval(id);
    }, []);

    const items = React.useMemo(
      () =>
        filterPersistentEnvironments(rawEnvironments, {
          primaryEnvironmentId,
          telemetryMap,
          pressureByEnv,
          dismissals,
          nowMs: Math.max(clockTick, Date.now()),
          filterDismissed,
          formatConnectionError,
          getPreparedConnection,
        }),
      [rawEnvironments, primaryEnvironmentId, telemetryMap, pressureByEnv, dismissals, clockTick],
    );

    const summary = React.useMemo(() => summarizeEnvironments(items), [items]);

    const retryEnvironment = React.useCallback(
      (item) => {
        if (!item || !item.canRetry || item.state === "connecting") return;
        if (item.signInMissing) {
          if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
            window.location.reload();
          }
          return;
        }
        if (typeof retryNowFn === "function") {
          void retryNowFn(item.environmentId);
        }
      },
      [retryNowFn],
    );

    const dismissOverload = React.useCallback(
      (item, mode) => {
        if (!item || !item.overloaded || !setDismissals || typeof applyDismissal !== "function") {
          return;
        }
        const strained = [
          {
            environmentId: item.environmentId,
            label: item.label,
            pressure: item.pressure,
            kinds: item.pressureKinds,
          },
        ];
        setDismissals((prev) => applyDismissal(Array.isArray(prev) ? prev : [], strained, mode, Date.now()));
      },
      [setDismissals],
    );

    return {
      items,
      summary,
      telemetryStatus,
      dismissOverload,
      hasDismissAction: Boolean(setDismissals && applyDismissal),
      retryEnvironment,
      hasRetryAction: typeof retryNowFn === "function",
    };
  }

  function renderServerIcon() {
    return jsxs("svg", {
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.85,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      width: 16,
      height: 16,
      className: "t3i-env-toggle__svg",
      "aria-hidden": "true",
      children: [
        jsx("rect", { x: 3, y: 3, width: 18, height: 7, rx: 1.5 }),
        jsx("rect", { x: 3, y: 14, width: 18, height: 7, rx: 1.5 }),
        jsx("circle", { cx: 7, cy: 6.5, r: 0.9, fill: "currentColor", stroke: "none" }),
        jsx("circle", { cx: 7, cy: 17.5, r: 0.9, fill: "currentColor", stroke: "none" }),
      ],
    });
  }

  function renderWarningTriangleIcon({
    size = 13,
    className = "t3i-env-drawer__warning-icon",
    dataAttr = "data-t3i-env-warning-icon",
    title = undefined,
  } = {}) {
    return jsxs("span", {
      className,
      [dataAttr]: "true",
      title,
      "aria-hidden": title ? undefined : "true",
      children: [
        jsxs("svg", {
          viewBox: "0 0 24 24",
          fill: "currentColor",
          stroke: "none",
          width: size,
          height: size,
          "aria-hidden": "true",
          children: [
            jsx("path", {
              d: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z",
            }),
            jsx("path", {
              d: "M12 9v4.5",
              stroke: "var(--sidebar, #0b0d12)",
              strokeWidth: 2.2,
              strokeLinecap: "round",
              fill: "none",
            }),
            jsx("circle", {
              cx: 12,
              cy: 17,
              r: 1.2,
              fill: "var(--sidebar, #0b0d12)",
            }),
          ],
        }),
      ],
    });
  }

  function EnvironmentsFooterToggle() {
    const open = useSharedDrawerOpen(React, resolvedController);
    const { summary } = useDrawerData();
    const label = summary.overloaded > 0
      ? `Environments (${summary.overloaded} overloaded)`
      : `Environments (${summary.badgeText} connected)`;

    const iconNode = jsxs("span", {
      className: "t3i-env-toggle__icon-wrap",
      "data-open": open ? "true" : "false",
      "data-overloaded": summary.overloaded > 0 ? "true" : "false",
      "data-t3i-env-toggle": "true",
      children: [
        renderServerIcon(),
        summary.overloaded > 0
          ? renderWarningTriangleIcon({
              size: 11,
              className: "t3i-env-toggle__warn-badge",
              dataAttr: "data-t3i-env-overload-badge",
            })
          : null,
      ],
    });

    const onClick = React.useCallback(() => {
      resolvedController.toggle();
    }, []);

    const hostRef = React.useRef ? React.useRef(null) : { current: null };
    const hostPressureAttr = summary.overloaded > 0 ? "overloaded" : undefined;

    React.useEffect(() => {
      const host = hostRef.current;
      const btn = host && typeof host.querySelector === "function" ? host.querySelector("button") : null;
      if (!btn || typeof btn.setAttribute !== "function") return;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-pressed", open ? "true" : "false");
      if (hostPressureAttr) {
        btn.setAttribute("data-host-pressure", hostPressureAttr);
      } else if (typeof btn.removeAttribute === "function") {
        btn.removeAttribute("data-host-pressure");
      }
    }, [open, hostPressureAttr]);

    if (FooterButtonComp) {
      return jsx("span", {
        ref: hostRef,
        className: "t3i-env-toggle-host",
        "data-open": open ? "true" : "false",
        "data-host-pressure": hostPressureAttr,
        children: jsx(FooterButtonComp, {
          icon: iconNode,
          label,
          onClick,
          "aria-pressed": open,
          "aria-expanded": open,
          "data-host-pressure": hostPressureAttr,
        }),
      });
    }

    return jsx("button", {
      type: "button",
      className: `t3i-env-toggle-btn${open ? " t3i-env-toggle-btn--open" : ""}`,
      "aria-label": label,
      "aria-pressed": open,
      "aria-expanded": open,
      "data-t3i-env-toggle": "true",
      "data-host-pressure": summary.overloaded > 0 ? "overloaded" : undefined,
      onClick,
      children: iconNode,
    });
  }

  function renderMetricBar(labelText, percent, testId, { detailText = null, title = undefined, compactLabel = false, inlineDetail = false } = {}) {
    const tone = getMetricBarTone(percent);
    const pctText = formatMetricPercent(percent);
    const widthPct = percent === null ? 0 : Math.min(100, Math.max(0, Math.round(percent)));
    const hasInlineDetail = Boolean(inlineDetail && detailText);
    const hasStackedDetail = Boolean(!inlineDetail && detailText);
    return jsxs("div", {
      className: `t3i-env-drawer__metric-group${detailText ? " t3i-env-drawer__metric-group--detailed" : ""}${hasInlineDetail ? " t3i-env-drawer__metric-group--inline" : ""}`,
      "data-t3i-env-metric": testId,
      tabIndex: hasInlineDetail ? 0 : undefined,
      title,
      children: [
        jsxs("div", {
          className: "t3i-env-drawer__metric",
          children: [
            jsx("span", {
              className: `t3i-env-drawer__metric-label${compactLabel ? " t3i-env-drawer__metric-label--wide" : ""}`,
              children: labelText,
            }),
            jsx("span", {
              className: "t3i-env-drawer__metric-track",
              role: percent === null ? undefined : "progressbar",
              "aria-label": percent === null ? undefined : `${labelText} usage`,
              "aria-valuenow": percent === null ? undefined : widthPct,
              "aria-valuemin": percent === null ? undefined : 0,
              "aria-valuemax": percent === null ? undefined : 100,
              children: jsx("span", {
                className: `t3i-env-drawer__metric-fill t3i-env-drawer__metric-fill--${tone}`,
                style: { width: `${widthPct}%` },
              }),
            }),
            hasInlineDetail
              ? jsx("span", {
                  className: "t3i-env-drawer__metric-inline-detail",
                  "data-t3i-env-metric-detail": testId,
                  children: detailText,
                })
              : null,
            jsx("span", {
              className: "t3i-env-drawer__metric-value",
              children: pctText,
            }),
          ],
        }),
        hasStackedDetail
          ? jsx("div", {
              className: "t3i-env-drawer__metric-detail",
              children: detailText,
            })
          : null,
      ],
    });
  }

  function renderDiskMetricBars(disks) {
    if (!Array.isArray(disks) || disks.length === 0) return [];
    return disks.map((disk) => {
      const label = disk.label || "Disk";
      const shortLabel = /^agent disk$/i.test(label) ? "Agent" : (label.length > 8 ? label.slice(0, 8) : label);
      const detailText = formatDiskSummary(disk, { compact: false });
      const usageStr = formatDiskUsage(disk);
      const freeStr = disk.freeBytes !== null ? `${formatBytes(disk.freeBytes)} free` : null;
      const pctStr = disk.percent !== null ? `${Math.round(disk.percent)}%` : "unknown";
      const mountPart = disk.mount ? ` [${disk.mount}]` : "";
      const titleParts = [usageStr, freeStr].filter(Boolean).join(", ");
      const title = `${label}${mountPart}: ${titleParts || "unknown"} (${pctStr})`;
      return renderMetricBar(shortLabel, disk.percent, `disk-${disk.id}`, {
        detailText,
        title,
        compactLabel: shortLabel.length > 3,
      });
    });
  }

  function renderDisconnectedIcon(tooltipText) {
    const title = typeof tooltipText === "string" && tooltipText.trim()
      ? tooltipText.trim()
      : "Disconnected";
    return jsx("span", {
      className: "t3i-env-drawer__disconnected-icon",
      "data-t3i-env-disconnected-icon": "true",
      title,
      "aria-label": title,
      children: jsxs("svg", {
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        width: 13,
        height: 13,
        "aria-hidden": "true",
        children: [
          jsx("path", { d: "m19 5 3-3" }),
          jsx("path", { d: "m2 22 3-3" }),
          jsx("path", { d: "M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" }),
          jsx("path", { d: "M7.5 13.5 10 11" }),
          jsx("path", { d: "M10.5 16.5 13 14" }),
          jsx("path", { d: "m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z" }),
        ],
      }),
    });
  }

  function PersistentEnvironmentsPanel() {
    const open = useSharedDrawerOpen(React, resolvedController);
    const {
      items,
      telemetryStatus,
      dismissOverload,
      hasDismissAction,
      retryEnvironment,
      hasRetryAction,
    } = useDrawerData();
    const panelId = React.useId();

    const closePanel = React.useCallback(() => {
      resolvedController.setOpen(false);
    }, []);

    if (!open) return null;

    const isTelemetryStale = Boolean(telemetryStatus?.stale);
    const staleTooltip = isTelemetryStale
      ? `Telemetry connection issue${telemetryStatus?.lastError ? ` (${telemetryStatus.lastError})` : ""}. Showing last-known-good metrics.`
      : "";

    return jsxs("section", {
      id: panelId,
      role: "region",
      className: "t3i-env-drawer t3i-env-drawer--open",
      "data-t3i-env-drawer": "true",
      "data-open": "true",
      "data-t3i-env-telemetry-stale": isTelemetryStale ? "true" : undefined,
      "aria-label": "Enabled remote environments",
      children: [
        jsxs("div", {
          className: "t3i-env-drawer__header",
          children: [
            jsx("span", {
              className: "t3i-env-drawer__title",
              children: "Environments",
            }),
            isTelemetryStale
              ? jsxs("span", {
                  className: "t3i-env-drawer__stale-badge",
                  "data-t3i-env-stale-badge": "true",
                  role: "status",
                  title: staleTooltip,
                  "aria-label": staleTooltip,
                  children: [
                    renderWarningTriangleIcon({
                      size: 11,
                      className: "t3i-env-drawer__stale-icon",
                      dataAttr: "data-t3i-env-stale-icon",
                    }),
                    jsx("span", { children: "Stale" }),
                  ],
                })
              : null,
            jsx("button", {
              type: "button",
              className: "t3i-env-drawer__close",
              "aria-label": "Close environments panel",
              "data-t3i-env-drawer-close": "true",
              onClick: closePanel,
              children: "×",
            }),
          ],
        }),
        jsx("div", {
          className: "t3i-env-drawer__panel",
          "data-t3i-env-drawer-panel": "true",
          children:
            items.length === 0
              ? jsx("div", {
                  className: "t3i-env-drawer__empty",
                  "data-t3i-env-drawer-empty": "true",
                  children: "No enabled remote environments",
                })
              : jsx("ul", {
                  className: "t3i-env-drawer__list",
                  children: items.map((item) => {
                    const warningDetail = item.overloaded && item.pressureKinds.length > 0
                      ? item.pressureKinds.map(formatPressureKindLabel).join(", ")
                      : item.overloaded
                        ? "Overloaded"
                        : "";
                    const disconnectTooltip = !item.connected
                      ? (item.disconnectMessage || item.statusDetail || "Disconnected")
                      : "";
                    const effectiveStatus = !item.connected ? disconnectTooltip : item.statusDetail;
                    const baseRowTitle = item.displayUrl
                      ? `${item.label} (${item.displayUrl}) — ${effectiveStatus}`
                      : `${item.label} — ${effectiveStatus}`;
                    const rowTitle = warningDetail ? `${baseRowTitle} (${warningDetail})` : baseRowTitle;
                    const showRetryLink =
                      !item.connected && item.canRetry && (hasRetryAction || item.signInMissing);
                    const retryDisabled = item.state === "connecting";
                    return jsxs(
                      "li",
                      {
                        className: `t3i-env-drawer__card t3i-env-drawer__card--${item.connected ? "connected" : "disconnected"}${item.overloaded ? " t3i-env-drawer__card--overloaded" : ""}`,
                        "data-t3i-env-row": item.environmentId,
                        "data-connection-state": item.state,
                        "data-connected": item.connected ? "true" : "false",
                        "data-overloaded": item.overloaded ? "true" : "false",
                        "aria-label": `${item.label}: ${effectiveStatus}${warningDetail ? `, ${warningDetail}` : ""}`,
                        children: [
                          jsxs("div", {
                            className: "t3i-env-drawer__row",
                            title: rowTitle,
                            children: [
                              !item.connected ? renderDisconnectedIcon(disconnectTooltip) : null,
                              item.overloaded
                                ? renderWarningTriangleIcon({
                                    size: 13,
                                    className: "t3i-env-drawer__warning-icon",
                                    dataAttr: "data-t3i-env-warning-icon",
                                    title: warningDetail,
                                  })
                                : null,
                              jsx("span", {
                                className: "t3i-env-drawer__label",
                                children: item.label,
                              }),
                              item.connected && item.telemetry?.t3Version
                                ? jsx("span", {
                                    className: "t3i-env-drawer__version",
                                    "data-t3i-env-version": item.environmentId,
                                    title: [
                                      item.telemetry.t3Image
                                        ? `T3 server ${item.telemetry.t3Version} (${item.telemetry.t3Image})`
                                        : `T3 server ${item.telemetry.t3Version}`,
                                      item.telemetry.brokerVersion
                                        ? item.telemetry.brokerImage
                                          ? `Broker ${item.telemetry.brokerVersion} (${item.telemetry.brokerImage})`
                                          : `Broker ${item.telemetry.brokerVersion}`
                                        : null,
                                    ].filter(Boolean).join(" · "),
                                    children: item.telemetry.t3Version,
                                  })
                                : null,
                              showRetryLink
                                ? jsx("button", {
                                    type: "button",
                                    className: "t3i-env-drawer__retry-link",
                                    "data-t3i-env-retry": item.environmentId,
                                    disabled: retryDisabled,
                                    "aria-disabled": retryDisabled ? "true" : undefined,
                                    title: retryDisabled ? "Connecting…" : `Retry connection to ${item.label}`,
                                    onClick: () => retryEnvironment(item),
                                    children: "Retry connection",
                                  })
                                : null,
                            ],
                          }),
                          item.connected && item.telemetry
                            ? (() => {
                                const cpuDetail = formatNodeCpuDetail(item.telemetry);
                                const ramDetail = formatNodeMemoryDetail(item.telemetry);
                                const cpuPctText = formatMetricPercent(item.telemetry.cpuPercent);
                                const ramPctText = formatMetricPercent(item.telemetry.memoryPercent);
                                return jsxs("div", {
                                  className: "t3i-env-drawer__metrics",
                                  children: [
                                    item.telemetry.cpuPercent !== null || cpuDetail !== null
                                      ? renderMetricBar("CPU", item.telemetry.cpuPercent, "cpu", {
                                          detailText: cpuDetail,
                                          title: cpuDetail ? `CPU: ${cpuDetail} (${cpuPctText})` : `CPU: ${cpuPctText}`,
                                          inlineDetail: true,
                                        })
                                      : null,
                                    item.telemetry.memoryPercent !== null || ramDetail !== null
                                      ? renderMetricBar("RAM", item.telemetry.memoryPercent, "ram", {
                                          detailText: ramDetail,
                                          title: ramDetail ? `RAM: ${ramDetail} (${ramPctText})` : `RAM: ${ramPctText}`,
                                          inlineDetail: true,
                                        })
                                      : null,
                                    ...renderDiskMetricBars(item.telemetry.disks),
                                  ],
                                });
                              })()
                            : null,
                          item.overloaded && (hasDismissAction || (HeaviestAgentsComp && item.pressure))
                            ? jsxs("div", {
                                className: "t3i-env-drawer__overload",
                                "data-t3i-env-overload": item.environmentId,
                                children: [
                                  hasDismissAction
                                    ? jsxs("div", {
                                        className: "t3i-env-drawer__overload-actions",
                                        children: [
                                          item.canDismissUntilClear
                                            ? jsx("button", {
                                                type: "button",
                                                className: "t3i-env-drawer__action-btn",
                                                "data-t3i-env-clear": item.environmentId,
                                                "data-clear-mode": "untilClear",
                                                onClick: () => dismissOverload(item, "untilClear"),
                                                children: "Clear",
                                              })
                                            : null,
                                          jsx("button", {
                                            type: "button",
                                            className: "t3i-env-drawer__action-btn",
                                            "data-t3i-env-clear": item.environmentId,
                                            "data-clear-mode": "hour",
                                            onClick: () => dismissOverload(item, "hour"),
                                            children: "Mute 1h",
                                          }),
                                          jsx("button", {
                                            type: "button",
                                            className: "t3i-env-drawer__action-btn",
                                            "data-t3i-env-clear": item.environmentId,
                                            "data-clear-mode": "tomorrow",
                                            onClick: () => dismissOverload(item, "tomorrow"),
                                            children: "Until tomorrow",
                                          }),
                                        ],
                                      })
                                    : null,
                                  HeaviestAgentsComp && item.pressure
                                    ? jsx("div", {
                                        className: "t3i-env-drawer__heaviest",
                                        children: jsx(HeaviestAgentsComp, {
                                          environmentId: item.environmentId,
                                          pressure: item.pressure,
                                        }),
                                      })
                                    : null,
                                ],
                              })
                            : null,
                        ],
                      },
                      item.environmentId,
                    );
                  }),
                }),
        }),
      ],
    });
  }

  return {
    EnvironmentsFooterToggle,
    PersistentEnvironmentsPanel,
    controller: resolvedController,
    telemetryStore: resolvedTelemetry,
  };
}
