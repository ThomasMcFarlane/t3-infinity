/**
 * Shared runtime-versions store and UI helpers (mo-eqr79r).
 *
 * Fetches GET /api/runtime-versions (Tailscale-only, no auth/custom headers)
 * every 60s while document.visibilityState !== "hidden", deduplicates in-flight
 * requests, and degrades silently on 404/5xx/offline.
 */

export const RUNTIME_VERSIONS_PATH = "/api/runtime-versions";
export const RUNTIME_VERSIONS_SAME_ORIGIN_PATH = "/t3-infinity-runtime-versions.json";
export const RUNTIME_LIMITS_PROXY_ENDPOINT = "/@t3code/desktop-frontend-runtime-limits";
const RUNTIME_CONFIG_PATH = "/t3-infinity-config.json";
export const RUNTIME_CPU_LIMIT_MIN_MILLICORES = 500;
export const RUNTIME_CPU_LIMIT_MAX_MILLICORES = 32_000;
export const RUNTIME_CPU_LIMIT_STEP_SMALL_MILLICORES = 500;
export const RUNTIME_CPU_LIMIT_STEP_LARGE_MILLICORES = 1_000;
export const RUNTIME_MEMORY_LIMIT_MIN_BYTES = 512 * 1024 * 1024;
export const RUNTIME_MEMORY_LIMIT_MAX_BYTES = 64 * 1024 * 1024 * 1024;
export const RUNTIME_MEMORY_LIMIT_STEP_SMALL_BYTES = 512 * 1024 * 1024;
export const RUNTIME_MEMORY_LIMIT_STEP_LARGE_BYTES = 1024 * 1024 * 1024;
export const APPLIED_LIMITS_GRACE_MS = 15_000;
export const RUNTIME_VERSIONS_POLL_INTERVAL_MS = 60_000;
export const RUNTIME_VERSIONS_FAILURE_BACKOFF_MS = 15_000;
export const RUNTIME_VERSIONS_FETCH_TIMEOUT_MS = 20_000;
export const RUNTIME_VERSIONS_MAX_CONSECUTIVE_FAILURES = 0;
export const RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS = 120_000;
export const RUNTIME_VERSIONS_THREAD_CACHE_MAX_ENTRIES = 500;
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
  t3Version: "T3 server",
  brokerVersion: "Broker",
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
  const fixed = value.toFixed(maxDecimals);
  return maxDecimals > 0 ? fixed.replace(/\.?0+$/, "") : fixed;
}

const BYTES_PER_MIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;
const BYTES_PER_TIB = 1024 * 1024 * 1024 * 1024;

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
  if (bytes >= BYTES_PER_TIB) {
    const tib = bytes / BYTES_PER_TIB;
    return `${trimDecimal(tib, tib >= 10 ? 1 : 2)} TiB`;
  }
  if (bytes >= BYTES_PER_GIB) {
    const gib = bytes / BYTES_PER_GIB;
    return `${trimDecimal(gib, gib >= 100 ? 0 : gib >= 10 ? 1 : 2)} GiB`;
  }
  if (bytes > 0 && bytes < BYTES_PER_MIB) {
    return "<1 MiB";
  }
  if (bytes === 0) {
    return "0 B";
  }
  return `${Math.round(bytes / BYTES_PER_MIB)} MiB`;
}

/**
 * Format a byte count compactly using binary units (TiB, GiB, MiB, B).
 */
export function formatBytes(bytes) {
  const value = toNonNegativeNumber(bytes);
  if (value === null) return null;
  return formatMemoryValue(value);
}

function formatBytePair(usedBytes, totalBytes) {
  if (totalBytes >= BYTES_PER_TIB && usedBytes >= BYTES_PER_TIB) {
    const u = usedBytes / BYTES_PER_TIB;
    const t = totalBytes / BYTES_PER_TIB;
    return `${trimDecimal(u, u >= 10 ? 1 : 2)} / ${trimDecimal(t, t >= 10 ? 1 : 2)} TiB`;
  }
  if (
    totalBytes >= BYTES_PER_GIB && usedBytes >= BYTES_PER_GIB
    && totalBytes < BYTES_PER_TIB && usedBytes < BYTES_PER_TIB
  ) {
    const u = usedBytes / BYTES_PER_GIB;
    const t = totalBytes / BYTES_PER_GIB;
    return `${trimDecimal(u, u >= 100 ? 0 : u >= 10 ? 1 : 2)} / ${trimDecimal(t, t >= 100 ? 0 : t >= 10 ? 1 : 2)} GiB`;
  }
  if (totalBytes < BYTES_PER_GIB && usedBytes < BYTES_PER_GIB && totalBytes >= BYTES_PER_MIB) {
    const u = usedBytes > 0 && usedBytes < BYTES_PER_MIB ? "<1" : String(Math.round(usedBytes / BYTES_PER_MIB));
    const t = String(Math.round(totalBytes / BYTES_PER_MIB));
    return `${u} / ${t} MiB`;
  }
  return `${formatMemoryValue(usedBytes)} / ${formatMemoryValue(totalBytes)}`;
}

/**
 * Format disk usage as "used / total" (or whichever fields are available).
 */
export function formatDiskUsage(disk) {
  if (!isPlainObject(disk)) return null;
  const used = toNonNegativeNumber(disk.usedBytes);
  const total = toNonNegativeNumber(disk.totalBytes);
  const free = toNonNegativeNumber(disk.freeBytes);
  if (total !== null && total > 0) {
    if (used !== null) {
      return formatBytePair(used, total);
    }
    return `— / ${formatMemoryValue(total)}`;
  }
  if (used !== null) {
    return `${formatMemoryValue(used)} used`;
  }
  if (free !== null) {
    return `${formatMemoryValue(free)} free`;
  }
  return null;
}

/**
 * Format a compact disk summary string containing used / free / total when present.
 * Example: "142 / 500 GiB · 358 GiB free"
 */
export function formatDiskSummary(disk, { compact = false } = {}) {
  if (!isPlainObject(disk)) return null;
  const used = toNonNegativeNumber(disk.usedBytes);
  const total = toNonNegativeNumber(disk.totalBytes);
  const free = toNonNegativeNumber(disk.freeBytes);
  const usage = formatDiskUsage(disk);
  const freeText = free !== null ? `${formatMemoryValue(free)} free` : null;
  if (compact) {
    if (used !== null && free !== null) {
      return `${formatMemoryValue(used)} · ${freeText}`;
    }
    if (usage) return usage;
    if (freeText) return freeText;
    return null;
  }
  if (usage && freeText && (total !== null && total > 0)) {
    return `${usage} · ${freeText}`;
  }
  if (used !== null && free !== null) {
    return `${formatMemoryValue(used)} used · ${freeText}`;
  }
  return usage ?? freeText ?? null;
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

export function httpOrigin(value, remoteOnly = false) {
  const trimmed = nonEmptyString(value);
  if (!trimmed) return null;
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    // Reject non-hierarchical schemes (e.g. javascript:, data:, mailto:) and paths,
    // while allowing schemeless host[:port][/...] values such as "t3.hq0.dynacom.dev".
    if (trimmed.startsWith("/") || /\s/.test(trimmed)) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)
        && !/^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(trimmed)
        && !/^\[[0-9a-f:.]+\]:\d+(?:[/?#]|$)/i.test(trimmed)) {
      return null;
    }
    candidate = `https://${trimmed}`;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || (remoteOnly && isLoopbackHost(url.hostname))) return null;
    // Ignore bare single-label aliases (e.g. SSH host names) when no scheme was provided.
    if (candidate !== trimmed && !url.hostname.includes(".") && !url.hostname.startsWith("[")) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function parseRuntimeVersionsFallbackUrl(value) {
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

function extractKnownEnvironments(values) {
  const byId = new Map();
  for (const value of Array.isArray(values) ? values : []) {
    if (!value || typeof value !== "object") continue;
    const id = nonEmptyString(value.environmentId ?? value.id);
    if (!id) continue;
    let entry = byId.get(id);
    if (!entry) {
      entry = { id, nodes: [] };
      byId.set(id, entry);
    }
    if (Array.isArray(value.nodes)) {
      for (const node of value.nodes) {
        const normalized = nonEmptyString(node)?.toLowerCase();
        if (normalized && !entry.nodes.includes(normalized)) {
          entry.nodes.push(normalized);
        }
      }
    }
  }
  return [...byId.values()];
}

// Keep catalogue ownership even when several connections share an HTTP origin.
function remoteCandidates(values) {
  const byOrigin = new Map();
  for (const value of Array.isArray(values) ? values : []) {
    const origin = httpOrigin(typeof value === "string" ? value : value?.origin, true);
    if (!origin) continue;
    if (!byOrigin.has(origin)) {
      byOrigin.set(origin, { url: origin + RUNTIME_VERSIONS_PATH, environments: [] });
    }
    const { environments } = byOrigin.get(origin);
    const id = nonEmptyString(value.environmentId);
    if (id && !environments.some(env => env.id === id)) {
      environments.push({
        id,
        nodes: Array.isArray(value.nodes)
          ? value.nodes.map(n => nonEmptyString(n)?.toLowerCase()).filter(Boolean)
          : [],
      });
    }
  }
  return [...byOrigin.values()];
}

// Never resolve a relative URL against the desktop custom protocol.
function runtimeCandidates(win, remotes, discoveredFallbackUrl = null) {
  const list = [...remotes];
  const location = win?.location;
  const web = location?.protocol === "http:" || location?.protocol === "https:";
  let origin = location?.origin;
  if (!web) {
    try {
      const entries = win?.desktopBridge?.getLocalEnvironmentBootstraps?.();
      const primary = Array.isArray(entries) && entries.find(entry => entry?.id === "primary");
      origin = httpOrigin(primary?.httpBaseUrl);
    } catch {
      origin = null;
    }
  }
  if (web || origin) {
    const fullUrl = origin ? origin + RUNTIME_VERSIONS_PATH : RUNTIME_VERSIONS_PATH;
    const url = web ? RUNTIME_VERSIONS_PATH : fullUrl;
    if (!list.some(remote => remote.url === fullUrl || remote.url === url)) {
      list.push({ url, environments: [], fallback: true });
    }
  }
  if (discoveredFallbackUrl && !list.some(remote => remote.url === discoveredFallbackUrl)) {
    list.push({ url: discoveredFallbackUrl, environments: [], fallback: true });
  }
  return list;
}

export function resolveRuntimeVersionsUrl(win = globalThis.window, origins = []) {
  return runtimeCandidates(win, remoteCandidates(origins))[0]?.url ?? null;
}

/**
 * Compute next manual CPU limit (millicores) when stepping down (-1) or up (+1),
 * respecting optional broker-supplied `bounds` (`minCpuMilli`, `maxCpuMilli`, `cpuStepMilli`).
 */
export function computeNextCpuLimit(currentMillicores, direction, bounds = null) {
  const current = toNonNegativeNumber(currentMillicores);
  if (current === null || current <= 0) return null;
  const dir = direction < 0 ? -1 : 1;
  const minVal = toNonNegativeNumber(bounds?.minCpuMilli) ?? RUNTIME_CPU_LIMIT_MIN_MILLICORES;
  const maxVal = toNonNegativeNumber(bounds?.maxCpuMilli) ?? RUNTIME_CPU_LIMIT_MAX_MILLICORES;
  const explicitStep = toNonNegativeNumber(bounds?.cpuStepMilli);
  const step = explicitStep && explicitStep > 0
    ? explicitStep
    : (dir < 0
      ? (current <= 2_000 ? RUNTIME_CPU_LIMIT_STEP_SMALL_MILLICORES : RUNTIME_CPU_LIMIT_STEP_LARGE_MILLICORES)
      : (current < 2_000 ? RUNTIME_CPU_LIMIT_STEP_SMALL_MILLICORES : RUNTIME_CPU_LIMIT_STEP_LARGE_MILLICORES));
  const next = Math.round(current + dir * step);
  return Math.max(minVal, Math.min(maxVal, next));
}

/**
 * Compute next manual Memory limit (bytes) when stepping down (-1) or up (+1),
 * respecting optional broker-supplied `bounds` (`minMemoryBytes`, `maxMemoryBytes`).
 */
export function computeNextMemoryLimit(currentBytes, direction, bounds = null) {
  const current = toNonNegativeNumber(currentBytes);
  if (current === null || current <= 0) return null;
  const dir = direction < 0 ? -1 : 1;
  const twoGib = 2 * BYTES_PER_GIB;
  const minVal = toNonNegativeNumber(bounds?.minMemoryBytes) ?? RUNTIME_MEMORY_LIMIT_MIN_BYTES;
  const maxVal = toNonNegativeNumber(bounds?.maxMemoryBytes) ?? RUNTIME_MEMORY_LIMIT_MAX_BYTES;
  const step = dir < 0
    ? (current <= twoGib ? RUNTIME_MEMORY_LIMIT_STEP_SMALL_BYTES : RUNTIME_MEMORY_LIMIT_STEP_LARGE_BYTES)
    : (current < twoGib ? RUNTIME_MEMORY_LIMIT_STEP_SMALL_BYTES : RUNTIME_MEMORY_LIMIT_STEP_LARGE_BYTES);
  const next = Math.round(current + dir * step);
  return Math.max(minVal, Math.min(maxVal, next));
}

function mapBrokerErrorMessage(status, payload) {
  const code = nonEmptyString(payload?.error) ?? nonEmptyString(payload?.code);
  if (code === "limit_below_usage") return "Limit cannot be lowered below current usage.";
  if (code === "resize_conflict") return "A resource resize is already in progress for this pod.";
  if (code === "thread_pod_not_found") return "No running pod found for this thread.";
  if (code === "out_of_bounds") return "Requested limit is outside the allowed bounds.";
  if (code === "kube_resize_failed") return "Cluster failed to resize pod resources.";
  if (code === "broker_unconfigured") return "Resource broker URL is not configured.";
  if (code === "unauthorized") return "Authentication required to adjust runtime limits.";
  if (code === "forbidden") return "You are not authorised to adjust runtime limits.";
  if (code === "service_unavailable" || code === "unconfigured") return "Runtime limits service is currently unavailable.";
  const explicitMsg = nonEmptyString(payload?.message);
  if (explicitMsg) return explicitMsg;
  if (status === 401) return "Authentication required to adjust runtime limits.";
  if (status === 403) return "You are not authorised to adjust runtime limits.";
  if (status === 409) return "Limit cannot be lowered below current usage or a resize is in progress.";
  if (status === 422) return "Requested limit is outside the allowed bounds.";
  if (status === 404) return "No running pod found for this thread.";
  if (status === 502) return "Cluster failed to resize pod resources.";
  if (status === 503) return "Resource broker is not configured on this server.";
  return code ?? `Failed to update limits (HTTP ${status}).`;
}

const RUNTIME_BRAND_META = Object.freeze({
  codex: { brand: "codex", label: "Codex" },
  openai: { brand: "codex", label: "Codex" },
  gpt: { brand: "codex", label: "Codex" },
  claude: { brand: "claude", label: "Claude" },
  anthropic: { brand: "claude", label: "Claude" },
  "claude-code": { brand: "claude", label: "Claude" },
  gemini: { brand: "gemini", label: "Gemini" },
  google: { brand: "gemini", label: "Gemini" },
  antigravity: { brand: "antigravity", label: "Antigravity" },
  agy: { brand: "antigravity", label: "Antigravity" },
  opencode: { brand: "opencode", label: "OpenCode" },
  cursor: { brand: "cursor", label: "Cursor" },
  grok: { brand: "grok", label: "Grok" },
  xai: { brand: "grok", label: "Grok" },
});

/**
 * Resolve normalized runtime brand key, display label, and accessible tooltip
 * from a thread's CLI name and/or provider field.
 */
export function resolveRuntimeBrand(thread) {
  if (!isPlainObject(thread)) return null;
  const cliName = isPlainObject(thread.cli) ? nonEmptyString(thread.cli.name) : null;
  const cliVersion = isPlainObject(thread.cli) ? nonEmptyString(thread.cli.version) : null;
  const providerName = nonEmptyString(thread.provider);
  const primary = cliName ?? providerName;
  if (!primary) return null;

  const lookup = (value) => {
    if (!value) return null;
    const lower = value.toLowerCase();
    if (Object.hasOwn(RUNTIME_BRAND_META, lower)) return RUNTIME_BRAND_META[lower];
    for (const key of Object.keys(RUNTIME_BRAND_META)) {
      if (lower.includes(key)) return RUNTIME_BRAND_META[key];
    }
    return null;
  };

  const matched = lookup(providerName) ?? lookup(cliName);
  const brand = matched?.brand ?? "unknown";
  const label = matched?.label ?? primary;
  const cliText = formatCliVersion(thread.cli);
  const detailParts = [];
  if (cliText) {
    detailParts.push(cliText);
  } else if (providerName && providerName.toLowerCase() !== label.toLowerCase()) {
    detailParts.push(providerName);
  }
  const tooltip = detailParts.length > 0
    ? `${label} (${detailParts.join(" · ")})`
    : label;

  return {
    brand,
    label,
    rawName: primary,
    cliName,
    cliVersion,
    tooltip,
  };
}

function runtimeLogoPaths(brand) {
  switch (brand) {
    case "codex":
      // OpenAI rosette knot
      return [
        { d: "M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 10.68 0a6.05 6.05 0 0 0-5.77 4.2 5.99 5.99 0 0 0-4 2.9 6.06 6.06 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.08ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.79 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86L13.1 8.36l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.66Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.8.8 0 0 0-.39.68Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5Z", fill: "currentColor" },
      ];
    case "claude":
      // Anthropic starburst spark
      return [
        { d: "M12 2.2v19.6M3.5 7.1l17 9.8M20.5 7.1l-17 9.8", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", fill: "none" },
        { d: "M12 7.5v9M7.8 9.8l8.4 4.4M16.2 9.8l-8.4 4.4", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", fill: "none" },
      ];
    case "gemini":
      // 4-point Gemini star
      return [
        { d: "M12 1.5C12.8 7.4 16.6 11.2 22.5 12 16.6 12.8 12.8 16.6 12 22.5 11.2 16.6 7.4 12.8 1.5 12 7.4 11.2 11.2 7.4 12 1.5Z", fill: "currentColor" },
      ];
    case "antigravity":
      // Orbiting 4-point spark
      return [
        { d: "M12 2C12.7 7.2 16.2 10.7 21.5 11.5 16.2 12.3 12.7 15.8 12 21 11.3 15.8 7.8 12.3 2.5 11.5 7.8 10.7 11.3 7.2 12 2Z", fill: "currentColor" },
        { d: "M4.5 18.5C8 21.2 16 21.2 19.5 18.5", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", fill: "none" },
      ];
    case "opencode":
      // Bracketed prompt chevron
      return [
        { d: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Z", stroke: "currentColor", strokeWidth: 1.9, fill: "none" },
        { d: "M7.5 9.2 10.8 12l-3.3 2.8M12.5 15h4", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
      ];
    case "cursor":
      // Crisp cursor cube/arrow mark
      return [
        { d: "M12 2 21 7v10l-9 5-9-5V7l9-5Z", stroke: "currentColor", strokeWidth: 1.8, strokeLinejoin: "round", fill: "none" },
        { d: "M12 22V12m0 0L3 7m9 5 9-5", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
        { d: "M12 2l9 5-9 5-9-5 9-5Z", fill: "currentColor", fillOpacity: 0.25 },
      ];
    case "grok":
      // Grok diagonal slash ring
      return [
        { d: "M12 3a9 9 0 1 0 6.36 2.64", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", fill: "none" },
        { d: "M7 17 18 4", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", fill: "none" },
      ];
    default:
      // Terminal fallback icon
      return [
        { d: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z", stroke: "currentColor", strokeWidth: 1.8, fill: "none" },
        { d: "M8 10l2.5 2L8 14m4 0h4", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
      ];
  }
}

export function renderRuntimeLogo(jsx, threadOrBrand, { size = 14, className = "", key = "rt-logo" } = {}) {
  const info = typeof threadOrBrand === "string"
    ? resolveRuntimeBrand({ provider: threadOrBrand })
    : (threadOrBrand && typeof threadOrBrand.brand === "string" && typeof threadOrBrand.tooltip === "string"
      ? threadOrBrand
      : resolveRuntimeBrand(threadOrBrand));
  if (!info) return null;
  const paths = runtimeLogoPaths(info.brand);
  const cls = ["t3-rt-logo-wrap", `t3-rt-logo--${info.brand}`, className].filter(Boolean).join(" ");
  return jsx("span", {
    className: cls,
    role: "img",
    "aria-label": info.tooltip,
    title: info.tooltip,
    "data-t3-runtime-brand": info.brand,
    children: jsx("svg", {
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      className: "t3-rt-logo-svg",
      "aria-hidden": true,
      focusable: "false",
      children: paths.map((attrs, idx) => jsx("path", attrs, `p${idx}`)),
    }, "svg"),
  }, key);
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
  if (nonEmptyString(entry.t3Version) && nonEmptyString(latest.t3Version)) {
    return true;
  }
  if (nonEmptyString(entry.brokerVersion) && nonEmptyString(latest.brokerVersion)) {
    return true;
  }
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
    t3Version: resolveNodeT3Version(raw),
    brokerVersion: resolveNodeBrokerVersion(raw),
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
    t3Version: resolveNodeT3Version(raw),
    t3Image: resolveNodeT3Image(raw),
    brokerVersion: resolveNodeBrokerVersion(raw),
    brokerImage: resolveNodeBrokerImage(raw),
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

function slugifyDiskId(value, fallback = "disk") {
  const cleaned = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

/**
 * Normalize a single disk telemetry object, deriving missing used/free/total
 * when two of the three byte counts are present.
 */
export function normalizeDiskEntry(raw, defaults = {}) {
  if (!isPlainObject(raw)) return null;
  const rawUsed = toNonNegativeNumber(raw.usedBytes);
  const rawFree = toNonNegativeNumber(raw.freeBytes) ?? toNonNegativeNumber(raw.availableBytes);
  const rawTotal =
    toNonNegativeNumber(raw.totalBytes)
    ?? toNonNegativeNumber(raw.limitBytes)
    ?? toNonNegativeNumber(raw.sizeBytes);

  let totalBytes = rawTotal !== null && rawTotal > 0 ? rawTotal : null;
  if (totalBytes === null && rawUsed !== null && rawFree !== null && rawUsed + rawFree > 0) {
    totalBytes = rawUsed + rawFree;
  }
  const freeBytes =
    rawFree !== null
      ? rawFree
      : totalBytes !== null && rawUsed !== null
        ? Math.max(0, totalBytes - rawUsed)
        : null;
  const usedBytes =
    rawUsed !== null
      ? rawUsed
      : totalBytes !== null && freeBytes !== null
        ? Math.max(0, totalBytes - freeBytes)
        : null;

  const percent = resolvePercent(raw.percent ?? raw.usedPercent, usedBytes, totalBytes);

  if (percent === null && usedBytes === null && freeBytes === null && totalBytes === null) {
    return null;
  }

  const mount =
    nonEmptyString(raw.mountpoint)
    ?? nonEmptyString(raw.mount)
    ?? nonEmptyString(raw.mountPath)
    ?? nonEmptyString(raw.path)
    ?? nonEmptyString(defaults.mount);
  const label =
    nonEmptyString(raw.label)
    ?? nonEmptyString(raw.name)
    ?? nonEmptyString(defaults.label)
    ?? (mount === "/" ? "Disk" : mount)
    ?? "Disk";
  const id =
    nonEmptyString(raw.id)
    ?? nonEmptyString(defaults.id)
    ?? slugifyDiskId(label !== "Disk" ? label : (mount ?? "disk"));

  return {
    id,
    label,
    mount,
    mountpoint: mount,
    usedBytes,
    freeBytes,
    totalBytes,
    percent,
  };
}

function defaultLabelForMount(mount, primaryMountpoint) {
  if (primaryMountpoint && mount && mount.toLowerCase() === primaryMountpoint.toLowerCase()) {
    return mount === "/" ? "Disk" : "Agent Disk";
  }
  if (mount === "/") return "Disk";
  if (mount) {
    const parts = mount.split("/").filter(Boolean);
    const tail = parts[parts.length - 1];
    if (tail) return tail;
  }
  return "Disk";
}

/**
 * Normalize primary disk, agentDisk, flat disk* / agentDisk* fields, and multi-disk
 * arrays from a node telemetry object without hardcoding mount paths or caps.
 */
export function normalizeNodeDisks(raw) {
  if (!isPlainObject(raw)) return [];
  const primaryMountpoint =
    nonEmptyString(raw.diskMountpoint)
    ?? nonEmptyString(raw.diskMount)
    ?? nonEmptyString(raw.disk?.mountpoint)
    ?? nonEmptyString(raw.disk?.mount);

  const disks = [];
  const seenMounts = new Set();
  const seenIds = new Set();

  function addDisk(entry) {
    if (!entry) return;
    const mountKey = entry.mount ? entry.mount.toLowerCase() : null;
    if (mountKey && seenMounts.has(mountKey)) return;
    const idKey = entry.id.toLowerCase();
    if (!mountKey && seenIds.has(idKey)) return;
    if (mountKey) seenMounts.add(mountKey);
    seenIds.add(idKey);
    disks.push(entry);
  }

  // Prefer explicit per-disk array order when provided, using primaryMountpoint
  // to label the primary agent storage mount cleanly without hardcoding paths.
  if (isPlainObject(raw.disk)) {
    const m = nonEmptyString(raw.disk.mountpoint) ?? nonEmptyString(raw.disk.mount) ?? primaryMountpoint;
    addDisk(normalizeDiskEntry(raw.disk, {
      id: "disk",
      label: defaultLabelForMount(m, primaryMountpoint),
      mount: m,
    }));
  }

  const flatDiskMount = nonEmptyString(raw.diskMountpoint) ?? nonEmptyString(raw.diskMount);
  const flatDisk = normalizeDiskEntry({
    usedBytes: raw.diskUsedBytes,
    freeBytes: raw.diskFreeBytes,
    availableBytes: raw.diskAvailableBytes,
    totalBytes: raw.diskTotalBytes,
    limitBytes: raw.diskLimitBytes,
    percent: raw.diskPercent,
    usedPercent: raw.diskUsedPercent,
    mountpoint: flatDiskMount,
    label: nonEmptyString(raw.diskLabel) ?? defaultLabelForMount(flatDiskMount, primaryMountpoint),
  }, {
    id: flatDiskMount && flatDiskMount !== "/" ? "agent-disk" : "disk",
    label: defaultLabelForMount(flatDiskMount, primaryMountpoint),
    mount: flatDiskMount,
  });
  addDisk(flatDisk);

  if (isPlainObject(raw.agentDisk)) {
    addDisk(normalizeDiskEntry(raw.agentDisk, { id: "agent-disk", label: "Agent Disk" }));
  }
  const flatAgentDisk = normalizeDiskEntry({
    usedBytes: raw.agentDiskUsedBytes,
    freeBytes: raw.agentDiskFreeBytes,
    availableBytes: raw.agentDiskAvailableBytes,
    totalBytes: raw.agentDiskTotalBytes,
    limitBytes: raw.agentDiskLimitBytes,
    percent: raw.agentDiskPercent,
    usedPercent: raw.agentDiskUsedPercent,
    mountpoint: raw.agentDiskMountpoint ?? raw.agentDiskMount,
    label: raw.agentDiskLabel,
  }, { id: "agent-disk", label: "Agent Disk" });
  addDisk(flatAgentDisk);

  if (Array.isArray(raw.disks)) {
    for (let i = 0; i < raw.disks.length; i += 1) {
      const item = raw.disks[i];
      if (!isPlainObject(item)) continue;
      const itemMount = nonEmptyString(item.mountpoint) ?? nonEmptyString(item.mount) ?? nonEmptyString(item.mountPath) ?? nonEmptyString(item.path);
      const isPrimary = Boolean(primaryMountpoint && itemMount && itemMount.toLowerCase() === primaryMountpoint.toLowerCase());
      const defaultLabel = nonEmptyString(item.label) ?? nonEmptyString(item.name) ?? defaultLabelForMount(itemMount, primaryMountpoint);
      const defaultId = isPrimary && itemMount !== "/"
        ? "agent-disk"
        : itemMount === "/"
          ? "disk"
          : slugifyDiskId(item.label ?? item.name ?? itemMount ?? `disk-${i + 1}`, `disk-${i + 1}`);
      addDisk(normalizeDiskEntry(item, { label: defaultLabel, id: defaultId, mount: itemMount }));
    }
  }

  return disks;
}

/**
 * Extract an optional T3 server version string from a node telemetry object.
 */
export function resolveNodeT3Version(raw) {
  if (!isPlainObject(raw)) return null;
  return (
    nonEmptyString(raw.t3Version)
    ?? nonEmptyString(raw.serverVersion)
    ?? nonEmptyString(raw.t3ServerVersion)
    ?? nonEmptyString(raw.version)
  );
}

/**
 * Extract an optional T3 server image string from a node telemetry object.
 */
export function resolveNodeT3Image(raw) {
  if (!isPlainObject(raw)) return null;
  return nonEmptyString(raw.t3Image) ?? nonEmptyString(raw.serverImage);
}

/**
 * Extract an optional T3 Broker version string from a node/thread telemetry object.
 */
export function resolveNodeBrokerVersion(raw) {
  if (!isPlainObject(raw)) return null;
  return (
    nonEmptyString(raw.brokerVersion)
    ?? nonEmptyString(raw.t3BrokerVersion)
    ?? nonEmptyString(raw.agentBrokerVersion)
    ?? (isPlainObject(raw.broker) ? nonEmptyString(raw.broker.version) : nonEmptyString(raw.broker))
  );
}

/**
 * Extract an optional T3 Broker image string from a node/thread telemetry object.
 */
export function resolveNodeBrokerImage(raw) {
  if (!isPlainObject(raw)) return null;
  return (
    nonEmptyString(raw.brokerImage)
    ?? nonEmptyString(raw.t3BrokerImage)
    ?? nonEmptyString(raw.agentBrokerImage)
    ?? (isPlainObject(raw.broker) ? nonEmptyString(raw.broker.image) : null)
  );
}

function findAgentDisk(disks) {
  return disks.find((d) =>
    d.id === "agent-disk"
    || /agent/i.test(d.id)
    || /agent/i.test(d.label),
  ) ?? null;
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
    const rawCpuUsedCores = toNonNegativeNumber(entry.cpuUsedCores);
    const rawCpuTotalCores = toNonNegativeNumber(entry.cpuTotalCores) ?? toNonNegativeNumber(entry.cpuCores);
    const cpuUsedMillicores =
      toNonNegativeNumber(entry.cpuUsedMillicores)
      ?? toNonNegativeNumber(entry.cpu?.usedMillicores)
      ?? (rawCpuUsedCores !== null ? Math.round(rawCpuUsedCores * 1000) : null);
    const cpuLimitMillicores =
      toNonNegativeNumber(entry.cpuLimitMillicores)
      ?? toNonNegativeNumber(entry.cpu?.limitMillicores)
      ?? (rawCpuTotalCores !== null ? Math.round(rawCpuTotalCores * 1000) : null);
    const hasCpuLimits = cpuLimitMillicores !== null && cpuLimitMillicores > 0;
    const cpuPercent =
      toNonNegativeNumber(entry.cpuPercent) !== null
        ? clampPercent(toNonNegativeNumber(entry.cpuPercent))
        : hasCpuLimits && cpuUsedMillicores !== null
          ? clampPercent((cpuUsedMillicores / cpuLimitMillicores) * 100)
          : null;

    const memoryUsedBytes =
      toNonNegativeNumber(entry.memoryUsedBytes)
      ?? toNonNegativeNumber(entry.ramUsedBytes)
      ?? toNonNegativeNumber(entry.memory?.usedBytes)
      ?? toNonNegativeNumber(entry.ram?.usedBytes);
    const memoryLimitBytes =
      toNonNegativeNumber(entry.memoryLimitBytes)
      ?? toNonNegativeNumber(entry.memoryTotalBytes)
      ?? toNonNegativeNumber(entry.ramTotalBytes)
      ?? toNonNegativeNumber(entry.memory?.totalBytes)
      ?? toNonNegativeNumber(entry.ram?.totalBytes);
    const hasMemLimits = memoryLimitBytes !== null && memoryLimitBytes > 0;
    const memoryPercent =
      toNonNegativeNumber(entry.memoryPercent) !== null
        ? clampPercent(toNonNegativeNumber(entry.memoryPercent))
        : toNonNegativeNumber(entry.ramPercent) !== null
          ? clampPercent(toNonNegativeNumber(entry.ramPercent))
          : hasMemLimits && memoryUsedBytes !== null
            ? clampPercent((memoryUsedBytes / memoryLimitBytes) * 100)
            : null;

    const disks = normalizeNodeDisks(entry);
    const t3Version = resolveNodeT3Version(entry);
    const t3Image = resolveNodeT3Image(entry);
    const brokerVersion = resolveNodeBrokerVersion(entry);
    const brokerImage = resolveNodeBrokerImage(entry);

    if (
      cpuPercent === null
      && memoryPercent === null
      && disks.length === 0
      && !t3Version
      && !t3Image
      && !brokerVersion
      && !brokerImage
    ) continue;
    const agentDisk = findAgentDisk(disks);
    const disk = disks.find((d) => d !== agentDisk) ?? disks[0] ?? null;
    nodes[trimmedKey] = {
      cpuPercent,
      cpuUsedMillicores: hasCpuLimits ? cpuUsedMillicores : null,
      cpuLimitMillicores: hasCpuLimits ? cpuLimitMillicores : null,
      memoryPercent,
      memoryUsedBytes: hasMemLimits ? memoryUsedBytes : null,
      memoryLimitBytes: hasMemLimits ? memoryLimitBytes : null,
      disks,
      disk,
      agentDisk,
      t3Version,
      t3Image,
      brokerVersion,
      brokerImage,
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
  const nodes = normalizeNodes(raw.nodes);
  if (!isPlainObject(raw.threads) && (raw.threads !== undefined || !nodes)) return null;
  const threads = Object.create(null);
  for (const threadId of Object.keys(raw.threads ?? {})) {
    const normalized = normalizeThreadEntry(raw.threads[threadId]);
    if (normalized) {
      threads[threadId] = normalized;
    }
  }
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

function hasTelemetry(entry) {
  return entry.resources?.cpuPercent != null || entry.resources?.memoryPercent != null;
}

function mergeKnownEnvironments(remotes, knownEnvironments = []) {
  const byId = new Map();
  for (const { environments } of remotes) {
    for (const env of environments) {
      if (!env?.id) continue;
      let entry = byId.get(env.id);
      if (!entry) {
        entry = { id: env.id, nodes: [] };
        byId.set(env.id, entry);
      }
      for (const node of Array.isArray(env.nodes) ? env.nodes : []) {
        const lower = nonEmptyString(node)?.toLowerCase();
        if (lower && !entry.nodes.includes(lower)) entry.nodes.push(lower);
      }
    }
  }
  for (const env of Array.isArray(knownEnvironments) ? knownEnvironments : []) {
    if (!env?.id) continue;
    let entry = byId.get(env.id);
    if (!entry) {
      entry = { id: env.id, nodes: [] };
      byId.set(env.id, entry);
    }
    for (const node of Array.isArray(env.nodes) ? env.nodes : []) {
      const lower = nonEmptyString(node)?.toLowerCase();
      if (lower && !entry.nodes.includes(lower)) entry.nodes.push(lower);
    }
  }
  return [...byId.values()];
}

// The live API can report every machine's threads with only a node name.
// Only associate a node with a single, unambiguous catalogue environment.
function catalogueNodes(environments) {
  const owners = new Map();
  for (const { id, nodes } of environments) {
    for (const node of nodes) {
      const key = nonEmptyString(node)?.toLowerCase();
      if (!key) continue;
      owners.set(key, owners.has(key) && owners.get(key) !== id ? null : id);
    }
  }
  return owners;
}

function sourceCacheKey(source) {
  if (source?.primary) return "primary";
  return `${source?.url ?? ""}\0${JSON.stringify(source?.environments ?? [])}`;
}

function addBucketIndexKey(bucket, rawId, entry) {
  const indexKeys = new Set();
  const decoded = safeDecodeURIComponent(rawId);
  indexKeys.add(decoded);
  const envPrefix = entry?.thread?.environmentId ? `${entry.thread.environmentId}:` : null;
  if (envPrefix && decoded.startsWith(envPrefix)) {
    indexKeys.add(decoded.slice(envPrefix.length));
  }
  const colonIdx = decoded.indexOf(":");
  if (colonIdx > 0) {
    const afterColon = decoded.slice(colonIdx + 1);
    if (afterColon) indexKeys.add(afterColon);
  }
  for (const idxKey of indexKeys) {
    let rawSet = bucket.decodedIndex.get(idxKey);
    if (!rawSet) {
      rawSet = new Set();
      bucket.decodedIndex.set(idxKey, rawSet);
    }
    rawSet.add(rawId);
  }
  bucket.entryIndexKeys.set(rawId, indexKeys);
}

function deleteCachedEntry(bucket, rawId) {
  bucket.entries.delete(rawId);
  const idxKeys = bucket.entryIndexKeys.get(rawId);
  if (idxKeys) {
    for (const idxKey of idxKeys) {
      const rawSet = bucket.decodedIndex.get(idxKey);
      if (rawSet) {
        rawSet.delete(rawId);
        if (rawSet.size === 0) {
          bucket.decodedIndex.delete(idxKey);
        }
      }
    }
    bucket.entryIndexKeys.delete(rawId);
  }
}

function setCachedEntry(bucket, rawId, entry) {
  if (bucket.entries.has(rawId)) {
    deleteCachedEntry(bucket, rawId);
  }
  bucket.entries.set(rawId, entry);
  addBucketIndexKey(bucket, rawId, entry);
}

function buildCachedSources(cachedThreadsBySource, activeSources = []) {
  if (!(cachedThreadsBySource instanceof Map) || cachedThreadsBySource.size === 0) {
    return [];
  }
  const activeKeys = new Set(activeSources.map(sourceCacheKey));
  const list = [];
  for (const [key, bucket] of cachedThreadsBySource) {
    if (!bucket || !(bucket.entries instanceof Map) || bucket.entries.size === 0) continue;
    if (!bucket.primary && !activeKeys.has(key)) continue;
    list.push({
      url: bucket.url,
      environments: bucket.environments,
      primary: Boolean(bucket.primary),
      bucket,
      payload: {
        latest: null,
        threads: null,
        nodes: null,
      },
    });
  }
  return list;
}

function combineSources(
  sources,
  remotes,
  knownEnvironments = [],
  statusMeta = null,
  cachedThreadsBySource = null,
  threadCacheTtlMs = RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS,
) {
  if (!sources.length) return null;
  const threads = Object.create(null);
  const nodes = Object.create(null);
  for (const { payload } of sources) {
    for (const [id, entry] of Object.entries(payload.threads)) {
      if (!threads[id] || !hasTelemetry(threads[id])) threads[id] = entry;
    }
    for (const [id, entry] of Object.entries(payload.nodes ?? {})) {
      nodes[id] ??= entry;
    }
  }
  const allEnvironments = mergeKnownEnvironments(remotes, knownEnvironments);
  const environmentNodes = new Map();
  for (const env of allEnvironments) {
    if (env?.id && Array.isArray(env.nodes) && env.nodes.length > 0) {
      environmentNodes.set(env.id, env.nodes);
    }
  }
  return {
    latest: sources[0].payload.latest,
    receivedAtMs: sources[0].receivedAtMs,
    threads,
    nodes,
    sources,
    cachedSources: buildCachedSources(cachedThreadsBySource, sources),
    threadCacheTtlMs,
    nodeOwners: catalogueNodes(allEnvironments),
    environmentIds: allEnvironments.map(env => env.id),
    environmentNodes,
    stale: Boolean(statusMeta?.stale),
    consecutiveFailures: statusMeta?.consecutiveFailures ?? 0,
    lastError: statusMeta?.lastError ?? null,
    lastSuccessAt: statusMeta?.lastSuccessAt ?? sources[0].receivedAtMs ?? 0,
  };
}

function safeDecodeURIComponent(value) {
  if (typeof value !== "string" || !value.includes("%")) return value;
  let current = value;
  for (let i = 0; i < 2; i += 1) {
    if (!current.includes("%")) break;
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function safeEncodeURIComponent(value) {
  if (typeof value !== "string") return value;
  try {
    return encodeURIComponent(value);
  } catch {
    return value;
  }
}

function expandThreadLookupKeys(bare, prefix) {
  const seen = new Set();
  const keys = [];
  const push = (candidate) => {
    if (!candidate || seen.has(candidate)) return;
    seen.add(candidate);
    keys.push(candidate);
  };
  const bareVariants = [bare];
  const decoded = safeDecodeURIComponent(bare);
  if (decoded !== bare) bareVariants.push(decoded);
  const encodedBare = safeEncodeURIComponent(decoded);
  if (encodedBare !== bare && encodedBare !== decoded) bareVariants.push(encodedBare);
  const delegatedPrefix = "thread:delegated-task:";
  if (decoded.startsWith(delegatedPrefix)) {
    const rest = decoded.slice(delegatedPrefix.length);
    const decodedRest = safeDecodeURIComponent(rest);
    if (decodedRest !== rest) bareVariants.push(delegatedPrefix + decodedRest);
    const encodedRest = safeEncodeURIComponent(decodedRest);
    if (encodedRest !== rest) bareVariants.push(delegatedPrefix + encodedRest);
  }
  for (const variant of bareVariants) {
    if (prefix) push(prefix + variant);
    push(variant);
  }
  return { keys, bareDecoded: decoded };
}

function findThreadKeyInCachedBucket(bucket, keys, bareDecoded, prefix) {
  if (!bucket || !(bucket.entries instanceof Map) || bucket.entries.size === 0) return null;
  for (const key of keys) {
    const entry = bucket.entries.get(key);
    if (entry) {
      return { key, entry };
    }
  }
  const candidates = bucket.decodedIndex?.get(bareDecoded);
  if (candidates) {
    for (const rawKey of candidates) {
      const entry = bucket.entries.get(rawKey);
      if (!entry) continue;
      const rawDecoded = safeDecodeURIComponent(rawKey);
      const stripped = prefix && rawKey.startsWith(prefix)
        ? rawKey.slice(prefix.length)
        : (prefix && rawDecoded.startsWith(prefix) ? rawDecoded.slice(prefix.length) : rawKey);
      if (safeDecodeURIComponent(stripped) === bareDecoded) {
        return { key: rawKey, entry };
      }
    }
  }
  return null;
}

function findThreadKeyInPayload(threadsMap, keys, bareDecoded, prefix) {
  if (!isPlainObject(threadsMap)) return null;
  for (const key of keys) {
    if (Object.hasOwn(threadsMap, key)) {
      return { key, thread: threadsMap[key] };
    }
  }
  // Fallback: match URL-encoded/decoded thread IDs (e.g. thread:delegated-task:command%3Amcp%3A...,
  // mcp%3A..., env%3Amcp%3Alaunch%3A...)
  for (const rawKey of Object.keys(threadsMap)) {
    const rawDecoded = safeDecodeURIComponent(rawKey);
    const stripped = prefix && rawKey.startsWith(prefix)
      ? rawKey.slice(prefix.length)
      : (prefix && rawDecoded.startsWith(prefix) ? rawDecoded.slice(prefix.length) : rawKey);
    if (safeDecodeURIComponent(stripped) === bareDecoded) {
      return { key: rawKey, thread: threadsMap[rawKey] };
    }
  }
  return null;
}

function resolveNodeCandidateWithKey(nodeMaps, candidates) {
  const expanded = [];
  const seen = new Set();
  const add = (val) => {
    const trimmed = nonEmptyString(val);
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    expanded.push(trimmed);
    if (lower.startsWith("t3-") && lower.length > 3) {
      const stripped = trimmed.slice(3);
      if (!seen.has(stripped.toLowerCase())) {
        seen.add(stripped.toLowerCase());
        expanded.push(stripped);
      }
    } else if (!lower.includes(".") && !lower.includes(":")) {
      const prefixed = `t3-${lower}`;
      if (!seen.has(prefixed)) {
        seen.add(prefixed);
        expanded.push(prefixed);
      }
    }
  };
  for (const candidate of candidates) add(candidate);

  for (const map of nodeMaps) {
    for (const candidate of expanded) {
      if (Object.hasOwn(map, candidate)) {
        return { key: candidate, node: map[candidate] };
      }
      const lower = candidate.toLowerCase();
      for (const k of Object.keys(map)) {
        if (k.toLowerCase() === lower) {
          return { key: k, node: map[k] };
        }
      }
    }
  }
  return null;
}

function resolveNodeCandidate(nodeMaps, candidates) {
  return resolveNodeCandidateWithKey(nodeMaps, candidates)?.node ?? null;
}

function resolveUnambiguousNodeOwner(nodeOwners, nodeKey) {
  if (!(nodeOwners instanceof Map)) return undefined;
  const lower = nonEmptyString(nodeKey)?.toLowerCase();
  if (!lower) return undefined;
  if (nodeOwners.has(lower)) return nodeOwners.get(lower);
  if (lower.startsWith("t3-") && lower.length > 3) {
    const stripped = lower.slice(3);
    if (nodeOwners.has(stripped)) return nodeOwners.get(stripped);
  } else if (!lower.includes(".") && !lower.includes(":")) {
    const prefixed = `t3-${lower}`;
    if (nodeOwners.has(prefixed)) return nodeOwners.get(prefixed);
  }
  return undefined;
}

function isCachedEntryExpired(entry, nowMs, ttlMs) {
  if (!entry) return true;
  if (ttlMs <= 0) return true;
  const seenAt = typeof entry.lastSeenAtMs === "number" && Number.isFinite(entry.lastSeenAtMs)
    ? entry.lastSeenAtMs
    : entry.receivedAtMs;
  if (typeof seenAt !== "number" || !Number.isFinite(seenAt)) return true;
  return nowMs - seenAt >= ttlMs;
}

function findMatchingThreadInSources(
  sources,
  snapshot,
  target,
  prefix,
  keys,
  bareDecoded,
  { fromCache = false, nowMs = Date.now(), ttlMs = RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS } = {},
) {
  let match = null;
  let rejectedCandidate = false;
  for (const source of sources) {
    const { payload, environments, primary = false, bucket = null } = source;
    const own = target && environments.some(env => env.id === target);
    let key = null;
    let thread = null;
    let entryMeta = null;
    if (fromCache && bucket) {
      const found = findThreadKeyInCachedBucket(bucket, keys, bareDecoded, prefix);
      if (!found) continue;
      if (isCachedEntryExpired(found.entry, nowMs, ttlMs)) continue;
      key = found.key;
      thread = found.entry.thread;
      entryMeta = found.entry;
    } else {
      const found = findThreadKeyInPayload(payload.threads, keys, bareDecoded, prefix);
      if (!found) continue;
      key = found.key;
      thread = found.thread;
    }
    if (target) {
      if (thread.environmentId && thread.environmentId !== target) {
        rejectedCandidate = true;
        continue;
      }
      // Primary cluster-wide proxy (/t3-infinity-runtime-versions.json or
      // discovered cluster proxy) aggregates pods across every K8s worker node
      // with `environmentId: null`. An agent pod for a thread owned by `hq0`
      // can be scheduled on `hq1` or `eu2`, so do not reject by `thread.node`
      // when the payload comes from the authoritative primary cluster endpoint.
      if (!primary) {
        const nodeLower = thread.node?.toLowerCase();
        const hasNodeOwner = Boolean(nodeLower && snapshot.nodeOwners?.has(nodeLower));
        const owner = thread.environmentId ?? (hasNodeOwner ? snapshot.nodeOwners.get(nodeLower) : undefined);
        if (owner && owner !== target) {
          rejectedCandidate = true;
          continue;
        }
        const isPrefixedMatch = Boolean(prefix && (key.startsWith(prefix) || safeDecodeURIComponent(key).startsWith(prefix)));
        if (!owner && !isPrefixedMatch && snapshot.environmentIds?.length) {
          const ambiguousNodeOwner = hasNodeOwner && owner === null;
          if (ambiguousNodeOwner) {
            rejectedCandidate = true;
            continue;
          }
          // For threads without a node field, keep strict origin scoping.
          // When thread.node is present and unowned by any other environment
          // (e.g. worker nodes or cluster-wide fallback payloads), allow it.
          if (!thread.node && (!own || environments.length > 1)) {
            rejectedCandidate = true;
            continue;
          }
        }
      }
    }
    // Prefer usable readings to version-only entries, and the target's
    // own endpoint to a replica with equivalent data.
    if (!match || (hasTelemetry(thread) && !hasTelemetry(match.thread))
        || (own && !match.own && hasTelemetry(thread) === hasTelemetry(match.thread))) {
      match = {
        thread,
        source,
        own,
        latest: entryMeta ? (entryMeta.latest ?? null) : (source.payload?.latest ?? null),
        receivedAtMs: entryMeta ? (entryMeta.receivedAtMs ?? null) : (source.receivedAtMs ?? null),
      };
    }
  }
  return { match, rejectedCandidate };
}

// Both React and imperative readers use the same immutable poll result. Keep
// the version info, grants and clock from the source that supplied the thread.
function resolveThreadEntry(snapshot, threadId, environmentId, nowMs = Date.now()) {
  const id = nonEmptyString(threadId);
  if (!snapshot || !id) return null;
  const target = nonEmptyString(environmentId);
  const prefix = target && target + ":";
  const idDecoded = safeDecodeURIComponent(id);
  const bare = prefix && id.startsWith(prefix)
    ? id.slice(prefix.length)
    : (prefix && idDecoded.startsWith(prefix) ? idDecoded.slice(prefix.length) : id);
  // Only strip the selected environment. Intrinsic prefixes such as
  // mcp:launch: form part of the thread ID.
  if (
    target
    && snapshot.environmentIds?.some(
      other => other !== target && (id.startsWith(other + ":") || idDecoded.startsWith(other + ":")),
    )
  ) {
    return null;
  }
  const { keys, bareDecoded } = expandThreadLookupKeys(bare, prefix);
  const sources = snapshot.sources ?? [{ payload: snapshot, environments: [] }];
  const liveResult = findMatchingThreadInSources(sources, snapshot, target, prefix, keys, bareDecoded);
  let match = liveResult.match;
  let threadStale = false;
  const ttlMs = typeof snapshot.threadCacheTtlMs === "number" && Number.isFinite(snapshot.threadCacheTtlMs)
    ? snapshot.threadCacheTtlMs
    : RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS;
  if (!match && Array.isArray(snapshot.cachedSources) && snapshot.cachedSources.length > 0) {
    const cachedResult = findMatchingThreadInSources(
      snapshot.cachedSources,
      snapshot,
      target,
      prefix,
      keys,
      bareDecoded,
      { fromCache: true, nowMs, ttlMs },
    );
    match = cachedResult.match;
    if (match) {
      threadStale = true;
    }
  }
  const envNodeAliases = target && snapshot.environmentNodes instanceof Map
    ? (snapshot.environmentNodes.get(target) ?? [])
    : [];
  if (match) {
    const { thread, source } = match;
    const latest = match.latest ?? source.payload?.latest ?? null;
    const nodeKey = nonEmptyString(thread.node);
    const envKey = nonEmptyString(thread.environmentId) ?? target;
    const nodeMaps = [source.payload?.nodes, snapshot.nodes].filter(isPlainObject);
    const node = resolveNodeCandidate(nodeMaps, [nodeKey, envKey, ...envNodeAliases]);
    const ownerNode = resolveNodeCandidate(nodeMaps, [envKey, ...envNodeAliases, nodeKey]);
    return {
      thread,
      latest,
      node,
      ownerNode,
      status: getRuntimeStatus(thread, latest),
      idle: false,
      receivedAtMs: match.receivedAtMs ?? source.receivedAtMs ?? snapshot.receivedAtMs ?? null,
      stale: Boolean(snapshot.stale || threadStale),
      threadStale,
      staleReason: threadStale ? "missing_from_poll" : null,
      lastError: snapshot.lastError ?? null,
      consecutiveFailures: snapshot.consecutiveFailures ?? 0,
      lastSuccessAt: snapshot.lastSuccessAt ?? 0,
    };
  }
  // Idle thread fallback: when a thread has no active pod in payload.threads
  // (e.g. completed/idle thread), expose its owning node's T3/Broker versions
  // and disk telemetry when:
  // (a) an authoritative source for that environment answered in the snapshot
  //     (retained with stale=true on transient poll failure so cards do not blank),
  // (b) no live candidate was rejected on ownership/ambiguity, and
  // (c) the resolved owner node has a single unambiguous owner in nodeOwners.
  if (target && !liveResult.rejectedCandidate) {
    const hasAuthoritativeSource = sources.some(
      (source) => source.primary === true
        || (Array.isArray(source.environments) && source.environments.some((env) => env.id === target)),
    );
    if (hasAuthoritativeSource) {
      const nodeMaps = [snapshot.nodes].filter(isPlainObject);
      const ownerMatch = resolveNodeCandidateWithKey(nodeMaps, [target, ...envNodeAliases]);
      if (ownerMatch && resolveUnambiguousNodeOwner(snapshot.nodeOwners, ownerMatch.key) === target) {
        const ownerNode = ownerMatch.node;
        const idleThread = {
          podName: null,
          node: ownerMatch.key,
          environmentId: target,
          provider: null,
          podStartedAt: null,
          t3Version: ownerNode.t3Version ?? null,
          t3Image: ownerNode.t3Image ?? null,
          brokerVersion: ownerNode.brokerVersion ?? null,
          brokerImage: ownerNode.brokerImage ?? null,
          agentRuntimeDigest: null,
          agentGuard: null,
          ais: null,
          cli: null,
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
          resources: null,
          activeGrants: [],
          idle: true,
        };
        return {
          thread: idleThread,
          latest: snapshot.latest ?? null,
          node: ownerNode,
          ownerNode,
          status: {
            state: "idle",
            label: "Idle (no active pod)",
            updateAvailable: false,
            restartRequired: false,
            outdatedComponents: [],
          },
          idle: true,
          receivedAtMs: snapshot.receivedAtMs ?? null,
          stale: Boolean(snapshot.stale),
          threadStale: false,
          staleReason: null,
          lastError: snapshot.lastError ?? null,
          consecutiveFailures: snapshot.consecutiveFailures ?? 0,
          lastSuccessAt: snapshot.lastSuccessAt ?? 0,
        };
      }
    }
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
  threadCacheTtlMs = RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS,
  threadCacheMaxEntries = RUNTIME_VERSIONS_THREAD_CACHE_MAX_ENTRIES,
  sameOriginRetryCooldownMs = 60_000,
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
  let lastError = null;
  let origins = [];
  let knownEnvironments = [];
  let hasConfiguredEnvironments = false;
  let discoveredPrimaryUrl = parseRuntimeVersionsFallbackUrl(win?.__T3_INFINITY_RUNTIME_VERSIONS_URL__) ?? null;
  let discoveredLimitsUrl = parseRuntimeVersionsFallbackUrl(win?.__T3_INFINITY_RUNTIME_LIMITS_URL__) ?? null;
  const effectiveCacheTtlMs = typeof threadCacheTtlMs === "number" && Number.isFinite(threadCacheTtlMs) && threadCacheTtlMs >= 0
    ? threadCacheTtlMs
    : RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS;
  const effectiveCacheMaxEntries = typeof threadCacheMaxEntries === "number" && Number.isFinite(threadCacheMaxEntries) && threadCacheMaxEntries >= 0
    ? Math.floor(threadCacheMaxEntries)
    : RUNTIME_VERSIONS_THREAD_CACHE_MAX_ENTRIES;
  let discoveredPrimaryToken = nonEmptyString(win?.__T3_INFINITY_RUNTIME_VERSIONS_TOKEN__) ?? null;
  let discoveredLimitsEnabled = typeof win?.__T3_INFINITY_RUNTIME_LIMITS_ENABLED__ === "boolean"
    ? win.__T3_INFINITY_RUNTIME_LIMITS_ENABLED__
    : null;
  let configLookupDone = Boolean(discoveredPrimaryUrl && discoveredLimitsUrl);
  let sameOriginBackoffUntil = 0;
  let inFlight = null;
  let timer = null;
  let visibilityBound = false;
  const cachedThreadsBySource = new Map();
  const listeners = new Set();

  const explicitCandidates = [...new Set(candidateUrls)].map(url => ({ url, environments: [] }));

  function abortRequest(request) {
    if (!request?.controllers) return;
    for (const controller of request.controllers) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    request.controllers.clear();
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

  function getStatus() {
    return {
      stale: Boolean(snapshot && consecutiveFailures > 0),
      consecutiveFailures,
      lastError,
      lastSuccessAt,
    };
  }

  function evictThreadCache(nowMs = nowImpl()) {
    const allowedEnvIds = new Set();
    if (hasConfiguredEnvironments) {
      for (const env of mergeKnownEnvironments(origins, knownEnvironments)) {
        if (env?.id) allowedEnvIds.add(env.id);
      }
    }
    let totalEntries = 0;
    for (const [key, bucket] of cachedThreadsBySource) {
      if (!bucket || !(bucket.entries instanceof Map)) {
        cachedThreadsBySource.delete(key);
        continue;
      }
      for (const [id, entry] of bucket.entries) {
        if (isCachedEntryExpired(entry, nowMs, effectiveCacheTtlMs)) {
          deleteCachedEntry(bucket, id);
          continue;
        }
        if (
          bucket.primary
          && hasConfiguredEnvironments
          && allowedEnvIds.size > 0
          && entry.thread?.environmentId
          && !allowedEnvIds.has(entry.thread.environmentId)
        ) {
          deleteCachedEntry(bucket, id);
          continue;
        }
      }
      if (bucket.entries.size === 0) {
        cachedThreadsBySource.delete(key);
      } else {
        totalEntries += bucket.entries.size;
      }
    }
    if (totalEntries > effectiveCacheMaxEntries) {
      const all = [];
      for (const [bucketKey, bucket] of cachedThreadsBySource) {
        for (const [id, entry] of bucket.entries) {
          const seenAt = typeof entry.lastSeenAtMs === "number" && Number.isFinite(entry.lastSeenAtMs)
            ? entry.lastSeenAtMs
            : (entry.receivedAtMs ?? 0);
          all.push({ bucketKey, bucket, id, seenAt });
        }
      }
      all.sort((a, b) => a.seenAt - b.seenAt);
      const excess = all.length - effectiveCacheMaxEntries;
      for (let i = 0; i < excess; i += 1) {
        const item = all[i];
        deleteCachedEntry(item.bucket, item.id);
        if (item.bucket.entries.size === 0) {
          cachedThreadsBySource.delete(item.bucketKey);
        }
      }
    }
  }

  function updateThreadCache(sources) {
    const nowMs = nowImpl();
    for (const source of sources) {
      const key = sourceCacheKey(source);
      let bucket = cachedThreadsBySource.get(key);
      if (!bucket) {
        bucket = {
          url: source.url,
          environments: source.environments,
          primary: Boolean(source.primary),
          entries: new Map(),
          decodedIndex: new Map(),
          entryIndexKeys: new Map(),
        };
        cachedThreadsBySource.set(key, bucket);
      } else {
        bucket.environments = source.environments;
        bucket.primary = Boolean(source.primary);
      }
      const receivedAtMs = source.receivedAtMs ?? nowMs;
      for (const [id, thread] of Object.entries(source.payload?.threads ?? {})) {
        const existing = bucket.entries.get(id);
        const reusedResources = Boolean(
          existing
          && !hasTelemetry(thread)
          && hasTelemetry(existing.thread)
          && (!thread.podName || !existing.thread.podName || thread.podName === existing.thread.podName),
        );
        const mergedThread = reusedResources
          ? { ...thread, resources: existing.thread.resources }
          : thread;
        const entryReceivedAtMs = reusedResources
          ? (existing.receivedAtMs ?? receivedAtMs)
          : receivedAtMs;
        setCachedEntry(bucket, id, {
          thread: mergedThread,
          latest: source.payload?.latest ?? existing?.latest ?? null,
          receivedAtMs: entryReceivedAtMs,
          lastSeenAtMs: receivedAtMs,
        });
      }
    }
    evictThreadCache(nowMs);
  }

  function pruneThreadCache(validCandidates) {
    const allowedKeys = new Set(validCandidates.map(sourceCacheKey));
    for (const [key, bucket] of cachedThreadsBySource) {
      if (!bucket.primary && !allowedKeys.has(key)) {
        cachedThreadsBySource.delete(key);
      }
    }
    evictThreadCache(nowImpl());
  }

  function recordSuccess(sources) {
    consecutiveFailures = 0;
    lastError = null;
    lastSuccessAt = nowImpl();
    updateThreadCache(sources);
    snapshot = combineSources(sources, origins, knownEnvironments, getStatus(), cachedThreadsBySource, effectiveCacheTtlMs);
    notify();
    return snapshot;
  }

  function recordFailure(reason = "Failed to refresh runtime telemetry") {
    consecutiveFailures += 1;
    lastError = nonEmptyString(reason) ?? "Failed to refresh runtime telemetry";
    if (
      snapshot !== null
      && maxConsecutiveFailures > 0
      && consecutiveFailures >= maxConsecutiveFailures
    ) {
      snapshot = null;
      lastSuccessAt = 0;
      notify();
      return;
    }
    if (snapshot !== null) {
      // Retain last-known-good metrics and mark snapshot stale so both Thread Info
      // and bottom-left Environments show the connection-issue badge instead of blanking.
      snapshot = {
        ...snapshot,
        stale: true,
        consecutiveFailures,
        lastError,
        lastSuccessAt,
      };
      notify();
    }
  }

  async function fetchCandidate(url, request, authToken = null) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller) request.controllers.add(controller);
    let timeoutId = null;
    try {
      if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
        timeoutId = setTimeoutImpl(() => controller.abort(), fetchTimeoutMs);
        timeoutId?.unref?.();
      }
      const fetchOptions = { signal: controller?.signal, credentials: "omit" };
      if (authToken) {
        fetchOptions.headers = { Authorization: `Bearer ${authToken}` };
      }
      const response = await fetchImpl(url, fetchOptions);
      if (!response?.ok) return null;
      return normalizeRuntimeVersionsPayload(await response.json());
    } catch {
      // Offline, timed out, or a successful SPA fallback containing HTML.
      return null;
    } finally {
      if (controller) request.controllers.delete(controller);
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") clearTimeoutImpl(timeoutId);
    }
  }

  async function fetchSameOriginRuntimeVersions(request) {
    if (explicitCandidates.length || !fetchImpl) return null;
    if (sameOriginBackoffUntil > 0 && nowImpl() < sameOriginBackoffUntil) return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller) request.controllers.add(controller);
    let timeoutId = null;
    try {
      if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
        timeoutId = setTimeoutImpl(() => controller.abort(), fetchTimeoutMs);
        timeoutId?.unref?.();
      }
      const response = await fetchImpl(RUNTIME_VERSIONS_SAME_ORIGIN_PATH, {
        method: "GET",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: controller?.signal,
      });
      if (response?.status === 404) {
        sameOriginBackoffUntil = nowImpl() + sameOriginRetryCooldownMs;
        return null;
      }
      if (!response?.ok) return null;
      sameOriginBackoffUntil = 0;
      return normalizeRuntimeVersionsPayload(await response.json());
    } catch {
      return null;
    } finally {
      if (controller) request.controllers.delete(controller);
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") clearTimeoutImpl(timeoutId);
    }
  }

  async function discoverRuntimeConfig(request) {
    if (configLookupDone || explicitCandidates.length || !fetchImpl) {
      return { url: discoveredPrimaryUrl, limitsUrl: discoveredLimitsUrl, token: discoveredPrimaryToken };
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller) request.controllers.add(controller);
    let timeoutId = null;
    try {
      if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
        timeoutId = setTimeoutImpl(() => controller.abort(), Math.min(fetchTimeoutMs, 5_000));
        timeoutId?.unref?.();
      }
      const response = await fetchImpl(RUNTIME_CONFIG_PATH, {
        method: "GET",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: controller?.signal,
      });
      if (response?.status === 404) {
        configLookupDone = true;
        return { url: null, limitsUrl: null, token: null };
      }
      if (!response?.ok) return { url: null, limitsUrl: null, token: null };
      const cfg = await response.json();
      configLookupDone = true;
      const url = parseRuntimeVersionsFallbackUrl(cfg?.runtimeVersionsUrl);
      const limitsUrl = parseRuntimeVersionsFallbackUrl(cfg?.runtimeLimitsUrl);
      const token = nonEmptyString(cfg?.runtimeVersionsToken);
      if (url) discoveredPrimaryUrl = url;
      if (limitsUrl) discoveredLimitsUrl = limitsUrl;
      if (token) discoveredPrimaryToken = token;
      if (typeof cfg?.runtimeLimitsEnabled === "boolean") {
        discoveredLimitsEnabled = cfg.runtimeLimitsEnabled;
      }
      return {
        url: discoveredPrimaryUrl,
        limitsUrl: discoveredLimitsUrl,
        token: discoveredPrimaryToken,
        limitsEnabled: discoveredLimitsEnabled,
      };
    } catch {
      return { url: null, limitsUrl: null, token: null };
    } finally {
      if (controller) request.controllers.delete(controller);
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") clearTimeoutImpl(timeoutId);
    }
  }

  async function refresh() {
    if (inFlight) return inFlight.promise;
    if (!fetchImpl) return snapshot;

    lastAttemptAt = nowImpl();
    const request = { controllers: new Set() };
    inFlight = request;
    request.promise = (async () => {
      const sources = [];
      const hasAnyThreadTelemetry = () => sources.some(({ payload }) =>
        Object.values(payload.threads).some(hasTelemetry));

      // PRIMARY source on t3-infinity (Desktop t3code://app and web):
      // same-origin GET /t3-infinity-runtime-versions.json (zero CORS/PNA preflight,
      // zero Authorization header). On 404/failure, fall back to /t3-infinity-config.json
      // discovery (all protocols) and then connectedOrigins().
      if (!explicitCandidates.length) {
        const sameOriginPayload = await fetchSameOriginRuntimeVersions(request);
        if (request !== inFlight) return snapshot;
        if (sameOriginPayload) {
          sources.push({
            url: RUNTIME_VERSIONS_SAME_ORIGIN_PATH,
            environments: [],
            primary: true,
            payload: sameOriginPayload,
            receivedAtMs: nowImpl(),
          });
          return recordSuccess(sources);
        }
        if (!configLookupDone) {
          await discoverRuntimeConfig(request);
          if (request !== inFlight) return snapshot;
        }
        if (discoveredPrimaryUrl) {
          const payload = await fetchCandidate(discoveredPrimaryUrl, request, discoveredPrimaryToken);
          if (request !== inFlight) return snapshot;
          if (payload) {
            sources.push({
              url: discoveredPrimaryUrl,
              environments: [],
              primary: true,
              payload,
              receivedAtMs: nowImpl(),
            });
            return recordSuccess(sources);
          }
        }
        // If we already have a valid snapshot from the authoritative primary
        // cluster proxy, never overwrite it with legacy per-origin endpoints
        // on a transient primary error (502/timeout): keep it marked stale so
        // cross-node thread telemetry never blanks out.
        if (snapshot?.sources?.some((source) => source.primary)) {
          recordFailure("Runtime telemetry refresh failed");
          return snapshot;
        }
      }

      const candidates = explicitCandidates.length
        ? explicitCandidates
        : runtimeCandidates(win, origins);
      if (!candidates.length && !discoveredPrimaryUrl) {
        if (snapshot) {
          if (snapshot.sources?.some(source => source.primary)) {
            recordFailure("Runtime telemetry refresh failed");
            return snapshot;
          }
          snapshot = null;
          notify();
        }
        return null;
      }

      const primaryCandidates = candidates.filter(candidate => !candidate.fallback);
      const fallbackCandidates = candidates.filter(candidate => candidate.fallback);

      if (primaryCandidates.length > 0) {
        const results = await Promise.allSettled(primaryCandidates.map(async (candidate) => {
          const payload = await fetchCandidate(candidate.url, request);
          if (request !== inFlight || !payload) return null;
          return { ...candidate, payload, receivedAtMs: nowImpl() };
        }));
        if (request !== inFlight) return snapshot;
        for (const result of results) {
          if (result.status === "fulfilled" && result.value) {
            sources.push(result.value);
          }
        }
      }

      const hadPrimarySnapshot = Boolean(snapshot?.sources?.some((s) => s.primary));
      if (!hasAnyThreadTelemetry() && !(primaryCandidates.length > 0 && hadPrimarySnapshot)) {
        for (const candidate of fallbackCandidates) {
          if (hasAnyThreadTelemetry()) break;
          const payload = await fetchCandidate(candidate.url, request);
          if (request !== inFlight) return snapshot;
          if (payload) sources.push({ ...candidate, payload, receivedAtMs: nowImpl() });
        }
      }

      if (sources.length) {
        return recordSuccess(sources);
      }
      // Back off once per failed poll, even when several origins failed.
      recordFailure("Runtime telemetry refresh failed");
      return snapshot;
    })().finally(() => {
      if (request === inFlight) inFlight = null;
    });
    return request.promise;
  }

  function setKnownEnvironments(values) {
    const nextKnown = extractKnownEnvironments(values);
    if (nextKnown.length > 0) hasConfiguredEnvironments = true;
    if (JSON.stringify(nextKnown) === JSON.stringify(knownEnvironments)) return;
    knownEnvironments = nextKnown;
    evictThreadCache(nowImpl());
    if (snapshot) {
      snapshot = combineSources(snapshot.sources, origins, knownEnvironments, getStatus(), cachedThreadsBySource, effectiveCacheTtlMs);
      notify();
    }
  }

  function setRemoteOrigins(values, knownValues = undefined) {
    if (explicitCandidates.length) return;
    const next = remoteCandidates(values);
    const nextKnown = extractKnownEnvironments(knownValues !== undefined ? knownValues : values);
    if (nextKnown.length > 0 || next.some(c => c.environments?.length > 0)) {
      hasConfiguredEnvironments = true;
    }
    const originsChanged = JSON.stringify(next) !== JSON.stringify(origins);
    const knownChanged = JSON.stringify(nextKnown) !== JSON.stringify(knownEnvironments);
    if (!originsChanged && !knownChanged) return;
    origins = next;
    knownEnvironments = nextKnown;
    if (!originsChanged) {
      evictThreadCache(nowImpl());
      if (snapshot) {
        snapshot = combineSources(snapshot.sources, origins, knownEnvironments, getStatus(), cachedThreadsBySource, effectiveCacheTtlMs);
        notify();
      }
      return;
    }
    abortRequest(inFlight);
    inFlight = null;
    pruneThreadCache(next);
    // Do not relabel cached bare keys if a URL is reassigned to a new
    // environment. Retain only sources with unchanged ownership.
    if (snapshot) {
      const retained = snapshot.sources.filter(source => source.primary || next.some(candidate =>
        candidate.url === source.url
        && JSON.stringify(candidate.environments) === JSON.stringify(source.environments)));
      snapshot = combineSources(retained, origins, knownEnvironments, getStatus(), cachedThreadsBySource, effectiveCacheTtlMs);
      notify();
    }
    lastSuccessAt = 0;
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
    abortRequest(inFlight);
    inFlight = null;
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
    const nowMs = nowImpl();
    evictThreadCache(nowMs);
    return resolveThreadEntry(snapshot, threadId, environmentId, nowMs);
  }

  async function resolveLimitsProxyUrl() {
    if (!discoveredLimitsUrl && !configLookupDone && !explicitCandidates.length) {
      const discoveryRequest = { controllers: new Set() };
      await discoverRuntimeConfig(discoveryRequest);
    }
    return discoveredLimitsUrl ?? (
      discoveredPrimaryUrl
        ? (() => {
            try {
              const parsed = new URL(discoveredPrimaryUrl, win?.location?.origin || "http://127.0.0.1");
              return `${parsed.origin}${RUNTIME_LIMITS_PROXY_ENDPOINT}`;
            } catch {
              return RUNTIME_LIMITS_PROXY_ENDPOINT;
            }
          })()
        : RUNTIME_LIMITS_PROXY_ENDPOINT
    );
  }

  async function fetchLimits(threadId, options = {}) {
    const cleanThreadId = nonEmptyString(threadId);
    if (!cleanThreadId) {
      return { ok: false, status: 400, error: "Missing thread ID." };
    }
    if (!fetchImpl) {
      return { ok: false, status: 0, error: "Network client unavailable." };
    }
    const baseUrl = await resolveLimitsProxyUrl();
    const targetUrl = `${baseUrl}?threadId=${encodeURIComponent(cleanThreadId)}`;
    const headers = {
      Accept: "application/json",
      "X-T3-Infinity-Client": "desktop",
    };
    if (discoveredPrimaryToken) {
      headers.Authorization = `Bearer ${discoveredPrimaryToken}`;
    }
    const externalSignal = options && typeof options === "object" ? options.signal : null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let onExternalAbort = null;
    if (controller && externalSignal) {
      if (externalSignal.aborted) {
        return { ok: false, status: 0, error: "Request aborted." };
      }
      onExternalAbort = () => controller.abort();
      externalSignal.addEventListener?.("abort", onExternalAbort, { once: true });
    }
    let timeoutId = null;
    try {
      if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
        timeoutId = setTimeoutImpl(() => controller.abort(), Math.min(fetchTimeoutMs, 10_000));
        timeoutId?.unref?.();
      }
      const response = await fetchImpl(targetUrl, {
        method: "GET",
        headers,
        credentials: "omit",
        cache: "no-store",
        signal: controller?.signal,
      });
      if (!response) {
        return { ok: false, status: 502, error: "No response from runtime-limits proxy." };
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        return { ok: false, status: response.status, error: mapBrokerErrorMessage(response.status, payload) };
      }
      return { ok: true, status: response.status, data: payload };
    } catch (err) {
      const msg = err?.name === "AbortError"
        ? "Timed out fetching runtime limits."
        : "Failed to reach runtime-limits endpoint.";
      return { ok: false, status: 0, error: msg };
    } finally {
      if (onExternalAbort && externalSignal) {
        externalSignal.removeEventListener?.("abort", onExternalAbort);
      }
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") clearTimeoutImpl(timeoutId);
    }
  }

  async function updateLimits({
    threadId,
    cpuMilli,
    memoryBytes,
    cpuLimitMillicores,
    memoryLimitBytes,
    reason,
    actor,
    requestId,
  } = {}) {
    const cleanThreadId = nonEmptyString(threadId);
    if (!cleanThreadId) {
      return { ok: false, status: 400, error: "Missing thread ID." };
    }
    if (!fetchImpl) {
      return { ok: false, status: 0, error: "Network client unavailable." };
    }
    const baseUrl = await resolveLimitsProxyUrl();
    const targetUrl = `${baseUrl}?threadId=${encodeURIComponent(cleanThreadId)}`;
    const body = {};
    const resolvedCpu = cpuMilli ?? cpuLimitMillicores;
    const resolvedMem = memoryBytes ?? memoryLimitBytes;
    if (typeof resolvedCpu === "number" && Number.isFinite(resolvedCpu)) {
      body.cpuMilli = Math.round(resolvedCpu);
    }
    if (typeof resolvedMem === "number" && Number.isFinite(resolvedMem)) {
      body.memoryBytes = Math.round(resolvedMem);
    }
    if (nonEmptyString(reason)) body.reason = nonEmptyString(reason);
    if (nonEmptyString(actor)) body.actor = nonEmptyString(actor);
    if (nonEmptyString(requestId)) body.requestId = nonEmptyString(requestId);

    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-T3-Infinity-Client": "desktop",
    };
    // Never send the read-only telemetry token on PATCH runtime-limits writes.

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timeoutId = null;
    try {
      if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
        timeoutId = setTimeoutImpl(() => controller.abort(), Math.min(fetchTimeoutMs, 15_000));
        timeoutId?.unref?.();
      }
      const response = await fetchImpl(targetUrl, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
        credentials: "omit",
        cache: "no-store",
        signal: controller?.signal,
      });
      if (!response) {
        return { ok: false, status: 502, error: "No response from runtime-limits proxy." };
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        return { ok: false, status: response.status, error: mapBrokerErrorMessage(response.status, payload) };
      }
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        return { ok: false, status: response.status, error: "Runtime-limits proxy returned an invalid response." };
      }
      lastSuccessAt = 0;
      void refresh();
      return { ok: true, status: response.status, data: payload };
    } catch (err) {
      const msg = err?.name === "AbortError"
        ? "Timed out updating runtime limits."
        : "Failed to reach runtime-limits endpoint.";
      return { ok: false, status: 0, error: msg };
    } finally {
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") clearTimeoutImpl(timeoutId);
    }
  }

  function isLimitsEnabled() {
    return discoveredLimitsEnabled !== false;
  }

  return {
    subscribe,
    getSnapshot,
    getStatus,
    getThreadEntry,
    setRemoteOrigins,
    setKnownEnvironments,
    refresh,
    fetchLimits,
    updateLimits,
    isLimitsEnabled,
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
  return resolveThreadEntry(snapshot, threadId, environmentId);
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
      limitValue: resources.cpuLimitMillicores,
      minLimit: RUNTIME_CPU_LIMIT_MIN_MILLICORES,
      maxLimit: RUNTIME_CPU_LIMIT_MAX_MILLICORES,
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
      limitValue: resources.memoryLimitBytes,
      minLimit: RUNTIME_MEMORY_LIMIT_MIN_BYTES,
      maxLimit: RUNTIME_MEMORY_LIMIT_MAX_BYTES,
    });
  }
  return items;
}

function buildNodeDiskItems(node, { compact = false } = {}) {
  const disks = Array.isArray(node?.disks) ? node.disks : [];
  if (disks.length === 0) return [];
  const items = [];
  for (const disk of disks) {
    if (!isPlainObject(disk)) continue;
    const usageText = compact ? (formatDiskSummary(disk, { compact: true }) ?? "—") : null;
    const detailText = compact ? null : (formatDiskSummary(disk, { compact: false }) ?? "—");
    const pct = disk.percent;
    const pctExact = pct !== null ? `${trimDecimal(pct, 2)}%` : "unknown";
    const detailParts = [formatDiskUsage(disk)];
    if (disk.freeBytes !== null) detailParts.push(`${formatMemoryValue(disk.freeBytes)} free`);
    const detailStr = detailParts.filter(Boolean).join(", ");
    const mountSuffix = disk.mount ? ` [${disk.mount}]` : "";
    items.push({
      id: `disk-${disk.id}`,
      label: disk.label || "Disk",
      usageText,
      detailText,
      percent: pct,
      percentText: formatResourcePercent(pct),
      state: getResourceBarState(pct),
      title: `${disk.label || "Disk"}${mountSuffix}: ${detailStr || "unknown"} (${pctExact})`,
      mount: disk.mount ?? null,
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

function formatStaleTooltip(info) {
  if (info?.staleReason === "missing_from_poll") {
    return "Thread pod is no longer in the latest telemetry poll. Showing last known values.";
  }
  const failures = info?.consecutiveFailures ?? 0;
  const err = nonEmptyString(info?.lastError);
  const countText = failures > 1 ? ` (${failures} consecutive poll failures)` : "";
  return err
    ? `Telemetry connection issue: ${err}${countText}. Showing last known values.`
    : `Telemetry connection issue${countText}. Showing last known values.`;
}

function renderStaleWarningBadge(jsx, info, { compact = false } = {}, key = "stale") {
  if (!info?.stale) return null;
  const tooltip = formatStaleTooltip(info);
  return jsx("span", {
    className: compact ? "t3-rt-stale-badge t3-rt-stale-badge--compact" : "t3-rt-stale-badge",
    "data-t3-runtime-stale-badge": "true",
    title: tooltip,
    role: "status",
    "aria-label": tooltip,
    children: [
      jsx("svg", {
        viewBox: "0 0 24 24",
        fill: "currentColor",
        width: compact ? 10 : 12,
        height: compact ? 10 : 12,
        className: "t3-rt-stale-icon",
        "aria-hidden": true,
        children: [
          jsx("path", {
            d: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z",
          }, "tri"),
          jsx("path", {
            d: "M12 9v4.5",
            stroke: "var(--card, #0b0d12)",
            strokeWidth: 2.2,
            strokeLinecap: "round",
            fill: "none",
          }, "bar"),
          jsx("circle", {
            cx: 12,
            cy: 17,
            r: 1.2,
            fill: "var(--card, #0b0d12)",
          }, "dot"),
        ],
      }, "svg"),
      !compact ? jsx("span", { className: "t3-rt-stale-label", children: "Stale" }, "lbl") : null,
    ],
  }, key);
}

function renderResourceBar(jsx, item, { compact = false, inline = false, raised = false, limitControls = null } = {}) {
  const widthPct = item.percent !== null && item.percent > 0 ? `max(${item.percent}%, 6px)` : "0%";
  const a11yProps = {
    role: "progressbar",
    "aria-label": item.label,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    ...(item.percent !== null ? { "aria-valuenow": Math.round(item.percent) } : {}),
  };
  if (inline && !compact) {
    const metaUsage = item.usageText ?? item.detailText ?? null;
    const controlsEl = limitControls
      ? jsx("span", {
        className: "t3-rt-limit-controls",
        "data-t3-limit-controls": item.id,
        children: [
          jsx("button", {
            type: "button",
            className: "t3-rt-limit-btn",
            "data-t3-limit-action": "decrease",
            "data-t3-limit-kind": item.id,
            disabled: limitControls.disabled || !limitControls.canDecrease,
            "aria-label": limitControls.decreaseLabel,
            title: limitControls.decreaseTitle,
            onClick: limitControls.onDecrease,
            children: "−",
          }, "dec"),
          limitControls.pending
            ? jsx("span", {
              className: "t3-rt-limit-spinner",
              "aria-hidden": true,
              "data-t3-limit-spinner": item.id,
            }, "spin")
            : null,
          jsx("button", {
            type: "button",
            className: "t3-rt-limit-btn",
            "data-t3-limit-action": "increase",
            "data-t3-limit-kind": item.id,
            disabled: limitControls.disabled || !limitControls.canIncrease,
            "aria-label": limitControls.increaseLabel,
            title: limitControls.increaseTitle,
            onClick: limitControls.onIncrease,
            children: "+",
          }, "inc"),
        ],
      }, "limctl")
      : null;
    return jsx("div", {
      className: `t3-rt-res t3-rt-res--inline${controlsEl ? " t3-rt-res--adjustable" : ""}`,
      "data-t3-resource-kind": item.id,
      title: item.title,
      children: [
        jsx("span", {
          className: "t3-rt-res-label-wrap",
          children: [
            jsx("span", { className: "t3-rt-res-label", children: item.label }, "lbl"),
            raised ? renderRaisedBadge(jsx, true, "raised") : null,
          ],
        }, "lblw"),
        jsx("div", {
          className: "t3-rt-res-track",
          ...a11yProps,
          children: jsx("div", {
            className: `t3-rt-res-fill t3-rt-res-fill--${item.state}`,
            style: { width: widthPct },
          }, "fill"),
        }, "track"),
        jsx("span", {
          className: "t3-rt-res-meta",
          children: [
            metaUsage
              ? jsx("span", { className: "t3-rt-res-usage", children: metaUsage }, "usage")
              : null,
            item.percentText
              ? jsx("span", { className: `t3-rt-res-pct t3-rt-res-pct--${item.state}`, children: item.percentText }, "pct")
              : null,
            controlsEl,
          ],
        }, "meta"),
      ],
    }, item.id);
  }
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
              item.usageText
                ? jsx("span", { className: "t3-rt-res-usage", children: item.usageText }, "usage")
                : null,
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
      !compact && item.detailText
        ? jsx("div", { className: "t3-rt-res-detail", children: item.detailText }, "detail")
        : null,
    ],
  }, item.id);
}

function renderTooltipSummary(React, jsx, threadId, environmentId = null) {
  const info = useThreadRuntimeVersion(React, threadId, environmentId);
  if (!info) return null;
  const { thread, node, ownerNode = node, status } = info;
  const shortDigest = formatShortDigest(thread.agentRuntimeDigest);
  const shortGuard = formatShortVersion(thread.agentGuard);
  const cliText = formatCliVersion(thread.cli);
  const providerText = !cliText ? nonEmptyString(thread.provider) : null;
  const shortAis = formatShortVersion(thread.ais);
  const rawT3Version = nonEmptyString(thread.t3Version) ?? nonEmptyString(ownerNode?.t3Version);
  const rawT3Image = nonEmptyString(thread.t3Image) ?? nonEmptyString(ownerNode?.t3Image);
  const nodeT3Version = formatShortVersion(rawT3Version);
  const rawBrokerVersion = nonEmptyString(thread.brokerVersion) ?? nonEmptyString(ownerNode?.brokerVersion);
  const rawBrokerImage = nonEmptyString(thread.brokerImage) ?? nonEmptyString(ownerNode?.brokerImage);
  const nodeBrokerVersion = formatShortVersion(rawBrokerVersion);
  const resourceItems = buildResourceItems(thread.resources);
  const nodeDiskItems = buildNodeDiskItems(node, { compact: true });
  const allResourceItems = [...resourceItems, ...nodeDiskItems];
  const hasVersions = Boolean(
    shortDigest || shortGuard || cliText || providerText || shortAis || nodeT3Version || nodeBrokerVersion,
  );
  if (!hasVersions && allResourceItems.length === 0 && !info.idle) return null;

  const chips = [];
  if (nodeT3Version) {
    const t3Title = rawT3Image ? `T3 server: ${rawT3Version} (${rawT3Image})` : `T3 server: ${rawT3Version}`;
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: t3Title,
      children: `T3 ${nodeT3Version}`,
    }, "t3"));
  }
  if (nodeBrokerVersion) {
    const brokerTitle = rawBrokerImage ? `Broker: ${rawBrokerVersion} (${rawBrokerImage})` : `Broker: ${rawBrokerVersion}`;
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: brokerTitle,
      children: `Broker ${nodeBrokerVersion}`,
    }, "broker"));
  }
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
  const brandInfo = resolveRuntimeBrand(thread);
  if (brandInfo) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip t3-rt-tip-chip--logo",
      title: brandInfo.tooltip,
      "aria-label": brandInfo.tooltip,
      children: renderRuntimeLogo(jsx, brandInfo, { size: 12, key: "tip-logo" }),
    }, cliText ? "cli" : "provider"));
  } else if (cliText) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `CLI: ${cliText}`,
      children: cliText,
    }, "cli"));
  } else if (providerText) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `Provider: ${providerText}`,
      children: providerText,
    }, "provider"));
  }
  if (shortAis) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `.ais: ${thread.ais}`,
      children: `.ais ${shortAis}`,
    }, "ais"));
  }

  const showRuntimeHeader = hasVersions || Boolean(info.idle);
  const children = [
    jsx("div", {
      className: "t3-rt-tooltip-header",
      children: [
        jsx("span", { className: "t3-rt-tooltip-title", children: showRuntimeHeader ? "Runtime" : "Resources" }, "title"),
        jsx("span", {
          className: "t3-rt-tooltip-badges",
          children: [
            renderStaleWarningBadge(jsx, info, { compact: true }, "stale"),
            showRuntimeHeader
              ? renderStatusBadge(jsx, status, true, "badge")
              : (thread.resources?.raised ? renderRaisedBadge(jsx, true, "raised") : null),
          ],
        }, "badges"),
      ],
    }, "hdr"),
  ];
  if (chips.length > 0) {
    children.push(jsx("div", {
      className: "t3-rt-tooltip-chips",
      children: chips,
    }, "chips"));
  }
  if (allResourceItems.length > 0) {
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
        ...allResourceItems.map((item) => renderResourceBar(jsx, item, { compact: true })),
      ],
    }, "resources"));
  }
  if (info.idle && resourceItems.length === 0) {
    children.push(jsx("div", {
      className: "t3-rt-idle-note",
      "data-t3-runtime-idle": "true",
      children: "Idle (no active pod)",
    }, "idle"));
  }

  return jsx("div", {
    className: "t3-rt-tooltip",
    "data-t3-runtime-tooltip": threadId,
    "data-t3-runtime-stale": info.stale ? "true" : undefined,
    "data-t3-runtime-idle": info.idle ? "true" : undefined,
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
      if (typeof document === "undefined" || !document.hidden) {
        setTick((count) => count + 1);
      }
    }, GRANT_TICK_INTERVAL_MS);
    if (id && typeof id.unref === "function") {
      id.unref();
    }
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setTick((count) => count + 1);
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      globalThis.clearInterval(id);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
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

function buildRuntimeSummaryText({ nodeT3Version, nodeBrokerVersion, cliText, providerText, hasBrandLogo, shortDigest, shortGuard, shortAis }) {
  const parts = [];
  if (nodeT3Version) parts.push(`T3 ${nodeT3Version}`);
  if (nodeBrokerVersion) parts.push(`Broker ${nodeBrokerVersion}`);
  if (!hasBrandLogo) {
    if (cliText) parts.push(cliText);
    else if (providerText) parts.push(providerText);
  }
  if (parts.length === 0 && shortDigest) parts.push(`img ${shortDigest}`);
  if (parts.length === 0 && shortGuard) parts.push(`guard ${shortGuard}`);
  if (parts.length === 0 && shortAis) parts.push(`.ais ${shortAis}`);
  return parts.join(" · ");
}

function renderRuntimeBrandRow(jsx, jsxs, key, label, brandInfo, { versionText, outdated, latestHint } = {}) {
  if (!brandInfo) return null;
  const fullTitle = latestHint ? `${brandInfo.tooltip} (latest: ${latestHint})` : brandInfo.tooltip;
  return jsxs("div", {
    className: `t3-rt-row${outdated ? " t3-rt-row--outdated" : ""}`,
    children: [
      jsx("span", { className: "t3-rt-row-label", children: label }, "lbl"),
      jsxs("span", {
        className: "t3-rt-row-value t3-rt-row-value--logo",
        title: fullTitle,
        children: [
          renderRuntimeLogo(jsx, brandInfo, { size: 14, key: "logo" }),
          versionText
            ? jsx("span", { className: "t3-rt-row-code", children: versionText }, "ver")
            : null,
          outdated && latestHint
            ? jsx("span", { className: "t3-rt-row-latest", children: `→ ${latestHint}` }, "latest")
            : null,
        ],
      }, "val"),
    ],
  }, key);
}

function renderDetailsSection(
  React,
  jsx,
  jsxs,
  SectionComp,
  threadId,
  environmentId = null,
  nowOverride = null,
  defaultExpanded = false,
) {
  const info = useThreadRuntimeVersion(React, threadId, environmentId);
  const rawGrants = info?.thread?.activeGrants ?? [];
  const hasExpiringGrant = rawGrants.some(
    (grant) => Boolean(grant.expiresAt) || typeof grant.remainingSeconds === "number",
  );
  const clockNow = useGrantClock(React, hasExpiringGrant);
  const hasStateHook = Boolean(React && typeof React.useState === "function");
  const [runtimeExpanded, setRuntimeExpanded] = hasStateHook
    ? React.useState(Boolean(defaultExpanded))
    : [Boolean(defaultExpanded), () => {}];
  const [hoveredKey, setHoveredKey] = hasStateHook ? React.useState(null) : [null, () => {}];
  const [focusedKey, setFocusedKey] = hasStateHook ? React.useState(null) : [null, () => {}];
  const [pinnedKey, setPinnedKey] = hasStateHook ? React.useState(null) : [null, () => {}];
  const threadKey = `${environmentId ?? ""}::${threadId ?? ""}`;
  const currentResources = info?.thread?.resources ?? null;
  const currentTelemetryReceivedAtMs = typeof info?.receivedAtMs === "number" && Number.isFinite(info.receivedAtMs)
    ? info.receivedAtMs
    : null;
  const currentTelemetrySnapshot = currentResources
    ? `${toNonNegativeNumber(currentResources.cpuLimitMillicores) ?? ""}:${toNonNegativeNumber(currentResources.memoryLimitBytes) ?? ""}`
    : null;

  const emptyLimitState = {
    threadKey,
    pendingKind: null,
    error: null,
    bounds: null,
    appliedLimits: null,
    limitsWritable: null,
  };
  const [rawLimitState, setRawLimitState] = hasStateHook
    ? React.useState(emptyLimitState)
    : [emptyLimitState, () => {}];
  const hasRefHook = Boolean(React && typeof React.useRef === "function");
  const limitReqGenRef = hasRefHook ? React.useRef(0) : { current: 0 };
  const limitThreadKeyRef = hasRefHook ? React.useRef(threadKey) : { current: threadKey };
  const latestTelemetryRef = hasRefHook
    ? React.useRef({ receivedAtMs: currentTelemetryReceivedAtMs, snapshot: currentTelemetrySnapshot })
    : { current: { receivedAtMs: currentTelemetryReceivedAtMs, snapshot: currentTelemetrySnapshot } };
  latestTelemetryRef.current = { receivedAtMs: currentTelemetryReceivedAtMs, snapshot: currentTelemetrySnapshot };
  if (limitThreadKeyRef.current !== threadKey) {
    limitThreadKeyRef.current = threadKey;
    limitReqGenRef.current += 1;
  }

  const activeLimitState = rawLimitState && rawLimitState.threadKey === threadKey
    ? rawLimitState
    : emptyLimitState;
  const limitPendingKind = activeLimitState.pendingKind;
  const limitError = activeLimitState.error;
  const brokerBounds = activeLimitState.bounds;
  const rawAppliedLimits = activeLimitState.appliedLimits;
  const nowForApplied = typeof nowOverride === "number" && Number.isFinite(nowOverride) ? nowOverride : clockNow;
  const appliedMatchesCpu = !rawAppliedLimits?.cpuLimitMillicores
    || toNonNegativeNumber(currentResources?.cpuLimitMillicores) === rawAppliedLimits.cpuLimitMillicores;
  const appliedMatchesMem = !rawAppliedLimits?.memoryLimitBytes
    || toNonNegativeNumber(currentResources?.memoryLimitBytes) === rawAppliedLimits.memoryLimitBytes;
  const telemetryMatchesApplied = Boolean(currentResources && appliedMatchesCpu && appliedMatchesMem);
  const appliedGraceExpired = typeof rawAppliedLimits?.appliedAtMs === "number"
    && (nowForApplied - rawAppliedLimits.appliedAtMs) >= APPLIED_LIMITS_GRACE_MS;
  const isAppliedLimitsStale = Boolean(
    rawAppliedLimits && (telemetryMatchesApplied || appliedGraceExpired),
  );
  const appliedLimits = isAppliedLimitsStale ? null : rawAppliedLimits;

  const updateLimitStateForThread = (targetKey, updater) => {
    setRawLimitState((prev) => {
      const base = prev && prev.threadKey === targetKey
        ? prev
        : {
            threadKey: targetKey,
            pendingKind: null,
            error: null,
            bounds: null,
            appliedLimits: null,
            limitsWritable: null,
          };
      if (limitThreadKeyRef.current !== targetKey) {
        return prev;
      }
      return { ...base, ...updater(base), threadKey: targetKey };
    });
  };
  const setLimitError = (nextError) => {
    updateLimitStateForThread(threadKey, () => ({ error: nextError }));
  };

  if (hasStateHook && typeof React.useEffect === "function") {
    React.useEffect(() => {
      limitThreadKeyRef.current = threadKey;
      limitReqGenRef.current += 1;
      const myGen = limitReqGenRef.current;
      const myThreadKey = threadKey;
      setRawLimitState({
        threadKey: myThreadKey,
        pendingKind: null,
        error: null,
        bounds: null,
        appliedLimits: null,
        limitsWritable: null,
      });
      if (!info || info.idle || !info.thread?.resources || !threadId) return undefined;
      let cancelled = false;
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const store = getRuntimeVersionsStore();
      void store.fetchLimits(threadId, controller ? { signal: controller.signal } : undefined).then((res) => {
        if (cancelled || limitReqGenRef.current !== myGen || limitThreadKeyRef.current !== myThreadKey) return;
        if (!res?.ok) {
          if (res?.status === 503) {
            updateLimitStateForThread(myThreadKey, () => ({ limitsWritable: false }));
          }
          return;
        }
        if (!isPlainObject(res.data)) return;
        const nextBounds = isPlainObject(res.data.bounds) ? res.data.bounds : undefined;
        const cpuLimitMilli = toNonNegativeNumber(res.data.cpuLimitMilli);
        const memoryLimitBytes = toNonNegativeNumber(res.data.memoryLimitBytes);
        const writable = typeof res.data.writable === "boolean" ? res.data.writable : undefined;
        const snap = latestTelemetryRef.current;
        updateLimitStateForThread(myThreadKey, (prev) => ({
          ...(nextBounds !== undefined ? { bounds: nextBounds } : {}),
          ...(writable !== undefined ? { limitsWritable: writable } : {}),
          ...(cpuLimitMilli || memoryLimitBytes
            ? {
                appliedLimits: {
                  cpuLimitMillicores: cpuLimitMilli,
                  memoryLimitBytes,
                  appliedAtMs: Date.now(),
                  telemetryReceivedAtMs: snap.receivedAtMs,
                  telemetrySnapshot: snap.snapshot,
                },
              }
            : { appliedLimits: prev.appliedLimits }),
        }));
      }).catch(() => {});
      return () => {
        cancelled = true;
        controller?.abort?.();
      };
    }, [threadKey, Boolean(info && !info.idle && info.thread?.resources)]);
  }
  if (!info) return null;
  const { thread, latest, node, ownerNode = node, status, receivedAtMs = null } = info;
  const nowMs = typeof nowOverride === "number" && Number.isFinite(nowOverride) ? nowOverride : clockNow;
  const outdatedSet = new Set(status?.outdatedComponents ?? []);

  const shortDigest = formatShortDigest(thread.agentRuntimeDigest);
  const latestDigest = latest ? formatShortDigest(latest.agentRuntimeDigest) : null;
  const shortGuard = formatShortVersion(thread.agentGuard);
  const latestGuard = latest ? formatShortVersion(latest.agentGuard) : null;
  const cliText = formatCliVersion(thread.cli);
  const cliName = thread.cli ? nonEmptyString(thread.cli.name) : null;
  const cliVersion = thread.cli ? nonEmptyString(thread.cli.version) : null;
  const providerText = !cliText ? nonEmptyString(thread.provider) : null;
  const brandInfo = resolveRuntimeBrand(thread);
  const latestCli = cliName && latest?.clis && Object.hasOwn(latest.clis, cliName)
    ? nonEmptyString(latest.clis[cliName])
    : null;
  const shortAis = formatShortVersion(thread.ais);
  const latestAis = latest ? formatShortVersion(latest.ais) : null;
  const rawT3Version = nonEmptyString(thread.t3Version) ?? nonEmptyString(ownerNode?.t3Version);
  const rawT3Image = nonEmptyString(thread.t3Image) ?? nonEmptyString(ownerNode?.t3Image);
  const nodeT3Version = formatShortVersion(rawT3Version);
  const latestT3 = latest ? formatShortVersion(latest.t3Version) : null;
  const rawBrokerVersion = nonEmptyString(thread.brokerVersion) ?? nonEmptyString(ownerNode?.brokerVersion);
  const rawBrokerImage = nonEmptyString(thread.brokerImage) ?? nonEmptyString(ownerNode?.brokerImage);
  const nodeBrokerVersion = formatShortVersion(rawBrokerVersion);
  const latestBroker = latest ? formatShortVersion(latest.brokerVersion) : null;
  const startedLabel = formatStartedAt(thread.podStartedAt);

  const outdatedLabels = status ? deduplicateOutdatedLabels(status.outdatedComponents) : [];
  const outdatedSummary = outdatedLabels.length > 0
    ? `Outdated: ${outdatedLabels.join(", ")}`
    : null;

  // Duplicate `Node` row intentionally omitted: the host node is already displayed
  // at the top of Thread Info.
  const rows = [
    renderVersionRow(jsx, jsxs, "t3", "T3 server", nodeT3Version, {
      title: rawT3Image ? `${rawT3Version} (${rawT3Image})` : rawT3Version,
      outdated: outdatedSet.has("t3Version"),
      latestHint: latestT3,
    }),
    renderVersionRow(jsx, jsxs, "broker", "Broker", nodeBrokerVersion, {
      title: rawBrokerImage ? `${rawBrokerVersion} (${rawBrokerImage})` : rawBrokerVersion,
      outdated: outdatedSet.has("brokerVersion"),
      latestHint: latestBroker,
    }),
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
    brandInfo && (cliText || providerText)
      ? renderRuntimeBrandRow(jsx, jsxs, cliText ? "cli" : "provider", cliText ? "CLI" : "Provider", brandInfo, {
        versionText: cliVersion,
        outdated: cliText ? isCliOutdated(outdatedSet, cliName) : false,
        latestHint: cliText ? latestCli : null,
      })
      : (
        renderVersionRow(jsx, jsxs, "cli", "CLI", cliText, {
          title: cliText,
          outdated: isCliOutdated(outdatedSet, cliName),
          latestHint: latestCli,
        })
        ?? renderVersionRow(jsx, jsxs, "provider", "Provider", providerText, {
          title: providerText,
        })
      ),
    renderVersionRow(jsx, jsxs, "ais", ".ais", shortAis, {
      title: thread.ais,
      outdated: outdatedSet.has("ais"),
      latestHint: latestAis,
    }),
    renderVersionRow(jsx, jsxs, "pod", "Pod", thread.podName, { title: thread.podName }),
    renderVersionRow(jsx, jsxs, "started", "Started", startedLabel, { title: thread.podStartedAt }),
  ].filter(Boolean);

  const effectiveResources = thread.resources && appliedLimits
    ? {
        ...thread.resources,
        ...(appliedLimits.cpuLimitMillicores ? { cpuLimitMillicores: appliedLimits.cpuLimitMillicores } : {}),
        ...(appliedLimits.memoryLimitBytes ? { memoryLimitBytes: appliedLimits.memoryLimitBytes } : {}),
      }
    : thread.resources;
  const resourceItems = buildResourceItems(effectiveResources);
  const nodeDiskItems = buildNodeDiskItems(node, { compact: false });
  const allResourceItems = [...resourceItems, ...nodeDiskItems];
  const storeLimitsEnabled = typeof getRuntimeVersionsStore().isLimitsEnabled === "function"
    ? getRuntimeVersionsStore().isLimitsEnabled()
    : true;
  const canAdjustLimits = !info.idle
    && Boolean(effectiveResources)
    && storeLimitsEnabled
    && activeLimitState.limitsWritable !== false;
  const applyLimitUpdate = async (kind, nextValue) => {
    if (limitPendingKind || nextValue === null) return;
    const opThreadKey = threadKey;
    const opThreadId = threadId;
    const opGen = limitReqGenRef.current;
    updateLimitStateForThread(opThreadKey, () => ({ error: null, pendingKind: kind }));
    try {
      const store = getRuntimeVersionsStore();
      const result = await store.updateLimits({
        threadId: opThreadId,
        ...(kind === "cpu" ? { cpuMilli: nextValue } : { memoryBytes: nextValue }),
        reason: "Manual limit adjustment from T3 Infinity",
      });
      if (limitReqGenRef.current !== opGen || limitThreadKeyRef.current !== opThreadKey) {
        return;
      }
      if (!result?.ok) {
        updateLimitStateForThread(opThreadKey, () => ({ error: result?.error ?? "Failed to update limit." }));
      } else if (isPlainObject(result.data)) {
        const nextBounds = isPlainObject(result.data.bounds) ? result.data.bounds : undefined;
        const applied = result.data.applied;
        const snap = latestTelemetryRef.current;
        updateLimitStateForThread(opThreadKey, () => ({
          ...(nextBounds !== undefined ? { bounds: nextBounds } : {}),
          ...(isPlainObject(applied)
            ? {
                appliedLimits: {
                  cpuLimitMillicores: toNonNegativeNumber(applied.cpuLimitMilli),
                  memoryLimitBytes: toNonNegativeNumber(applied.memoryLimitBytes),
                  appliedAtMs: Date.now(),
                  telemetryReceivedAtMs: snap.receivedAtMs,
                  telemetrySnapshot: snap.snapshot,
                },
              }
            : {}),
        }));
      }
    } catch {
      if (limitReqGenRef.current !== opGen || limitThreadKeyRef.current !== opThreadKey) {
        return;
      }
      updateLimitStateForThread(opThreadKey, () => ({ error: "Failed to update limit." }));
    } finally {
      if (limitReqGenRef.current === opGen && limitThreadKeyRef.current === opThreadKey) {
        updateLimitStateForThread(opThreadKey, () => ({ pendingKind: null }));
      }
    }
  };
  const grantItems = buildActiveGrantItems(rawGrants, nowMs, receivedAtMs);
  const activeGrantKey = hoveredKey ?? focusedKey ?? pinnedKey;
  const activeGrantItem = activeGrantKey
    ? grantItems.find((item) => item.key === activeGrantKey) ?? null
    : null;

  if (rows.length === 0 && allResourceItems.length === 0 && grantItems.length === 0 && !info.idle) return null;

  const summaryText = buildRuntimeSummaryText({
    nodeT3Version,
    nodeBrokerVersion,
    cliText,
    providerText,
    hasBrandLogo: Boolean(brandInfo),
    shortDigest,
    shortGuard,
    shortAis,
  });
  const statusState = status?.state ?? "unknown";
  const statusLabel = status?.label ?? "Unknown";

  const detailsChildren = [];
  if (rows.length > 0) {
    detailsChildren.push(
      jsxs("div", {
        className: "t3-rt-collapsible",
        "data-t3-runtime-expanded": runtimeExpanded ? "true" : "false",
        children: [
          jsxs("button", {
            type: "button",
            className: "t3-rt-toggle",
            "data-t3-runtime-toggle": "true",
            "aria-expanded": runtimeExpanded ? "true" : "false",
            onClick: () => setRuntimeExpanded((open) => !open),
            children: [
              jsxs("span", {
                className: "t3-rt-toggle-left",
                children: [
                  jsx("span", {
                    className: `t3-rt-dot t3-rt-dot--${statusState}`,
                    "data-t3-runtime-status": statusState,
                    title: statusLabel,
                    "aria-hidden": true,
                  }, "dot"),
                  jsx("span", { className: "t3-rt-toggle-title", children: "Runtime" }, "lbl"),
                  renderStaleWarningBadge(jsx, info, { compact: true }, "stale"),
                ],
              }, "left"),
              jsxs("span", {
                className: "t3-rt-toggle-right",
                children: [
                  summaryText
                    ? jsx("span", {
                      className: "t3-rt-toggle-summary",
                      title: summaryText,
                      children: summaryText,
                    }, "summary")
                    : null,
                  brandInfo
                    ? renderRuntimeLogo(jsx, brandInfo, { size: 13, className: "t3-rt-toggle-logo", key: "logo" })
                    : null,
                  jsx("svg", {
                    viewBox: "0 0 16 16",
                    width: 12,
                    height: 12,
                    fill: "none",
                    stroke: "currentColor",
                    strokeWidth: 1.75,
                    strokeLinecap: "round",
                    strokeLinejoin: "round",
                    className: `t3-rt-chevron${runtimeExpanded ? " t3-rt-chevron--open" : ""}`,
                    "aria-hidden": true,
                    children: jsx("path", { d: "M6 4l4 4-4 4" }, "p"),
                  }, "chev"),
                ],
              }, "right"),
            ],
          }, "toggle"),
          runtimeExpanded
            ? jsxs("div", {
              className: "t3-rt-expanded-body",
              "data-t3-runtime-expanded-body": "true",
              children: [
                jsxs("div", {
                  className: "t3-rt-details-status",
                  children: [
                    renderStatusBadge(jsx, status, false, "badge"),
                    renderStaleWarningBadge(jsx, info, { compact: false }, "stale"),
                    outdatedSummary
                      ? jsx("span", {
                        className: "t3-rt-outdated-summary",
                        title: outdatedSummary,
                        children: outdatedSummary,
                      }, "summary")
                      : null,
                  ],
                }, "status"),
                jsx("div", { className: "t3-rt-rows", children: rows }, "rows"),
              ],
            }, "expanded")
            : null,
        ],
      }, "runtime"),
    );
  } else if (info.stale) {
    detailsChildren.push(
      jsx("div", {
        className: "t3-rt-stale-bar",
        children: renderStaleWarningBadge(jsx, info, { compact: false }, "stale"),
      }, "stale-bar"),
    );
  }
  if (info.idle && resourceItems.length === 0) {
    detailsChildren.push(
      jsxs("div", {
        className: `t3-rt-idle-row${rows.length > 0 ? " t3-rt-details-resources--separated" : ""}`,
        "data-t3-runtime-idle": "true",
        children: [
          jsx("span", { className: "t3-rt-row-label", children: "Pod" }, "lbl"),
          jsx("span", { className: "t3-rt-idle-value", children: "Idle (no active pod)" }, "val"),
        ],
      }, "idle"),
    );
  }
  if (allResourceItems.length > 0) {
    detailsChildren.push(
      jsxs("div", {
        className: `t3-rt-details-resources${rows.length > 0 && !(info.idle && resourceItems.length === 0) ? " t3-rt-details-resources--separated" : ""}`,
        "data-t3-runtime-resources": threadId,
        children: [
          ...allResourceItems.map((item, idx) => {
            let limitControls = null;
            if (canAdjustLimits && (item.id === "cpu" || item.id === "memory") && item.limitValue > 0) {
              const isCpu = item.id === "cpu";
              const nextDown = isCpu
                ? computeNextCpuLimit(item.limitValue, -1, brokerBounds)
                : computeNextMemoryLimit(item.limitValue, -1, brokerBounds);
              const nextUp = isCpu
                ? computeNextCpuLimit(item.limitValue, 1, brokerBounds)
                : computeNextMemoryLimit(item.limitValue, 1, brokerBounds);
              const fmt = (val) => (isCpu ? `${formatCpuCoresValue(val)} vCPU` : formatMemoryValue(val));
              limitControls = {
                canDecrease: nextDown !== null && nextDown < item.limitValue,
                canIncrease: nextUp !== null && nextUp > item.limitValue,
                disabled: Boolean(limitPendingKind),
                pending: limitPendingKind === item.id,
                decreaseLabel: `Decrease ${item.label} limit`,
                increaseLabel: `Increase ${item.label} limit`,
                decreaseTitle: nextDown !== null && nextDown < item.limitValue
                  ? `Decrease ${item.label} limit to ${fmt(nextDown)}`
                  : `${item.label} limit is at minimum`,
                increaseTitle: nextUp !== null && nextUp > item.limitValue
                  ? `Increase ${item.label} limit to ${fmt(nextUp)}`
                  : `${item.label} limit is at maximum`,
                onDecrease: () => void applyLimitUpdate(item.id, nextDown),
                onIncrease: () => void applyLimitUpdate(item.id, nextUp),
              };
            }
            return renderResourceBar(jsx, item, {
              compact: false,
              inline: true,
              raised: idx === 0 && Boolean(thread.resources?.raised),
              limitControls,
            });
          }),
          limitError
            ? jsxs("div", {
              className: "t3-rt-limit-error",
              role: "alert",
              "data-t3-limit-error": "true",
              children: [
                jsx("span", { className: "t3-rt-limit-error-text", children: limitError }, "msg"),
                jsx("button", {
                  type: "button",
                  className: "t3-rt-limit-error-dismiss",
                  "aria-label": "Dismiss error",
                  onClick: () => setLimitError(null),
                  children: "×",
                }, "dismiss"),
              ],
            }, "limit-error")
            : null,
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
    "data-t3-runtime-stale": info.stale ? "true" : undefined,
    "data-t3-runtime-idle": info.idle ? "true" : undefined,
    children: detailsChildren,
  });

  if (SectionComp) {
    return jsx(SectionComp, {
      headingId: "thread-details-runtime-heading",
      title: "Runtime",
      showHeading: false,
      "data-thread-details-compact-rows": true,
      children: body,
    });
  }
  return jsx("div", {
    className: "t3-rt-card dropdown-glass isolate contain-paint overflow-hidden rounded-2xl",
    "data-t3-runtime-card": threadId,
    "data-t3-runtime-stale": info.stale ? "true" : undefined,
    "data-t3-runtime-idle": info.idle ? "true" : undefined,
    children: body,
  });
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
export function createRuntimeDetailsComponent(React, jsx, jsxs, SectionComp = null) {
  return function RuntimeDetailsSection(props) {
    return renderDetailsSection(
      React,
      jsx,
      jsxs,
      SectionComp,
      props?.threadId ?? null,
      props?.environmentId ?? null,
      props?.now ?? null,
      props?.defaultExpanded ?? false,
    );
  };
}
