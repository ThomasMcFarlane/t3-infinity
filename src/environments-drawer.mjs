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
  getRuntimeVersionsStore,
  getResourceBarState,
  formatResourcePercent,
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
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "[::1]" || host === "0.0.0.0") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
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
  const candidateUrl = typeof env.displayUrl === "string" && env.displayUrl.trim()
    ? env.displayUrl
    : typeof target?.httpBaseUrl === "string" && target.httpBaseUrl.trim()
      ? target.httpBaseUrl
      : typeof target?.url === "string" && target.url.trim()
        ? target.url
        : "";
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

/**
 * Extract normalized CPU/RAM usage metrics from a single node/environment telemetry record.
 */
export function normalizeNodeTelemetry(raw) {
  if (!raw || typeof raw !== "object") return null;

  const cpuPercent =
    clampPercent(raw.cpuPercent) ??
    clampPercent(raw.cpuUsedPercent) ??
    clampPercent(raw.cpu?.percent) ??
    computePercent(raw.cpuUsedMillicores, raw.cpuLimitMillicores) ??
    computePercent(raw.cpu?.usedMillicores, raw.cpu?.limitMillicores) ??
    computePercent(raw.cpuUsedCores, raw.cpuTotalCores);

  const memoryPercent =
    clampPercent(raw.memoryPercent) ??
    clampPercent(raw.ramPercent) ??
    clampPercent(raw.memory?.percent) ??
    clampPercent(raw.ram?.percent) ??
    computePercent(raw.memoryUsedBytes, raw.memoryLimitBytes) ??
    computePercent(raw.memoryUsedBytes, raw.memoryTotalBytes) ??
    computePercent(raw.ramUsedBytes, raw.ramTotalBytes) ??
    computePercent(raw.memory?.usedBytes, raw.memory?.totalBytes) ??
    computePercent(raw.ram?.usedBytes, raw.ram?.totalBytes);

  if (cpuPercent === null && memoryPercent === null) return null;

  return {
    cpuPercent,
    memoryPercent,
  };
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

  const sources = [payload.nodes, payload.environments];
  for (const source of sources) {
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
    const pinned = Boolean(env.pinned ?? env.isPinned ?? env.entry?.pinned);
    const telemetry = lookupEnvironmentTelemetry(telemetryMap, envId, label, displayUrl);
    const canDismissUntilClear = Boolean(overloaded && pressure?.severeSince !== undefined);

    result.push({
      environmentId: envId,
      label,
      displayUrl,
      pinned,
      connected: status.connected,
      state: status.state,
      statusLabel: status.label,
      statusDetail: status.detail,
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

/**
 * Lightweight optional telemetry store reading `environments` / `nodes` from
 * `GET /api/runtime-versions`. Gracefully returns empty Map if unavailable.
 */
export function createEnvironmentTelemetryStore({
  fetchImpl = typeof globalThis.fetch === "function"
    ? (...args) => globalThis.fetch(...args)
    : null,
  url = "/api/runtime-versions",
  pollIntervalMs = 60_000,
  timeoutMs = 12_000,
} = {}) {
  let telemetryMap = new Map();
  let timer = null;
  let inFlight = null;
  let listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      try {
        listener(telemetryMap);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  async function refresh() {
    if (!fetchImpl || inFlight) return inFlight;
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId =
      controller && timeoutMs > 0
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;

    inFlight = (async () => {
      try {
        const res = await fetchImpl(url, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller ? controller.signal : undefined,
        });
        if (!res || !res.ok) return telemetryMap;
        const json = await res.json();
        telemetryMap = extractEnvironmentTelemetryMap(json);
        notify();
      } catch {
        // Telemetry is optional; degrade gracefully without spamming errors.
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
        inFlight = null;
      }
      return telemetryMap;
    })();
    return inFlight;
  }

  function start() {
    if (timer !== null || !fetchImpl) return;
    void refresh();
    if (pollIntervalMs > 0) {
      timer = setInterval(() => {
        void refresh();
      }, pollIntervalMs);
    }
  }

  function stop() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    getSnapshot() {
      return telemetryMap;
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
  };
}

let sharedController = null;
let sharedTelemetryStore = null;

function getSharedController() {
  if (!sharedController) {
    sharedController = createDrawerStateController();
  }
  return sharedController;
}

export function createRuntimeVersionsTelemetryAdapter(rtStore = getRuntimeVersionsStore()) {
  return {
    getSnapshot() {
      return extractEnvironmentTelemetryMap(rtStore.getSnapshot());
    },
    subscribe(listener) {
      return rtStore.subscribe(() => {
        listener(extractEnvironmentTelemetryMap(rtStore.getSnapshot()));
      });
    },
  };
}

function getSharedTelemetryStore() {
  if (!sharedTelemetryStore) {
    sharedTelemetryStore = createRuntimeVersionsTelemetryAdapter(getRuntimeVersionsStore());
  }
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
  const [telemetryMap, setTelemetryMap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => {
    setTelemetryMap(store.getSnapshot());
    return store.subscribe(setTelemetryMap);
  }, [store]);
  return telemetryMap;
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
  HeaviestAgentsComp = null,
  FooterButtonComp = null,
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
    const telemetryMap = useSharedTelemetry(React, resolvedTelemetry);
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
        }),
      [rawEnvironments, primaryEnvironmentId, telemetryMap, pressureByEnv, dismissals, clockTick],
    );

    const summary = React.useMemo(() => summarizeEnvironments(items), [items]);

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

    return { items, summary, dismissOverload, hasDismissAction: Boolean(setDismissals && applyDismissal) };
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
          ? jsx("span", {
              className: "t3i-env-toggle__badge",
              "data-t3i-env-overload-badge": "true",
              "aria-hidden": "true",
              children: summary.overloaded > 9 ? "9+" : String(summary.overloaded),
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

  function renderMetricBar(labelText, percent, testId) {
    const tone = getMetricBarTone(percent);
    const pctText = formatMetricPercent(percent);
    const widthPct = percent === null ? 0 : Math.min(100, Math.max(0, Math.round(percent)));
    return jsxs("div", {
      className: "t3i-env-drawer__metric",
      "data-t3i-env-metric": testId,
      children: [
        jsx("span", { className: "t3i-env-drawer__metric-label", children: labelText }),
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
        jsx("span", {
          className: "t3i-env-drawer__metric-value",
          children: pctText,
        }),
      ],
    });
  }

  function PersistentEnvironmentsPanel() {
    const open = useSharedDrawerOpen(React, resolvedController);
    const { items, summary, dismissOverload, hasDismissAction } = useDrawerData();
    const panelId = React.useId();

    const closePanel = React.useCallback(() => {
      resolvedController.setOpen(false);
    }, []);

    if (!open) return null;

    const countToneClass =
      summary.total === 0
        ? "t3i-env-drawer__count--empty"
        : summary.overloaded > 0 || summary.disconnected > 0
          ? "t3i-env-drawer__count--degraded"
          : "t3i-env-drawer__count--ok";

    return jsxs("section", {
      id: panelId,
      role: "region",
      className: "t3i-env-drawer t3i-env-drawer--open",
      "data-t3i-env-drawer": "true",
      "data-open": "true",
      "aria-label": "Enabled remote environments",
      children: [
        jsxs("div", {
          className: "t3i-env-drawer__header",
          children: [
            jsx("span", {
              className: "t3i-env-drawer__dot-summary",
              "aria-hidden": "true",
              "data-tone":
                summary.total === 0
                  ? "empty"
                  : summary.overloaded > 0
                    ? "overloaded"
                    : summary.connected === summary.total
                      ? "connected"
                      : "disconnected",
            }),
            jsx("span", {
              className: "t3i-env-drawer__title",
              children: "Environments",
            }),
            summary.overloaded > 0
              ? jsx("span", {
                  className: "t3i-env-drawer__header-overload",
                  "data-t3i-env-header-overload": "true",
                  children: `${summary.overloaded} overloaded`,
                })
              : null,
            jsx("span", {
              className: `t3i-env-drawer__count ${countToneClass}`,
              "aria-label": summary.ariaLabel,
              title: summary.ariaLabel,
              children: summary.badgeText,
            }),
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
                  children: items.map((item) =>
                    jsxs(
                      "li",
                      {
                        className: `t3i-env-drawer__card t3i-env-drawer__card--${item.connected ? "connected" : "disconnected"}${item.overloaded ? " t3i-env-drawer__card--overloaded" : ""}`,
                        "data-t3i-env-row": item.environmentId,
                        "data-connection-state": item.state,
                        "data-connected": item.connected ? "true" : "false",
                        "data-overloaded": item.overloaded ? "true" : "false",
                        "aria-label": `${item.label}: ${item.statusDetail}${item.overloaded ? ", overloaded" : ""}`,
                        children: [
                          jsxs("div", {
                            className: "t3i-env-drawer__row",
                            title: item.displayUrl
                              ? `${item.label} (${item.displayUrl}) — ${item.statusDetail}`
                              : `${item.label} — ${item.statusDetail}`,
                            children: [
                              jsx("span", {
                                className: `t3i-env-drawer__status-dot t3i-env-drawer__status-dot--${item.connected ? "connected" : "disconnected"}`,
                                "aria-hidden": "true",
                              }),
                              jsx("span", {
                                className: "t3i-env-drawer__label",
                                children: item.label,
                              }),
                              jsx("span", {
                                className: `t3i-env-drawer__badge t3i-env-drawer__badge--${item.connected ? "connected" : "disconnected"}`,
                                children: item.statusLabel,
                              }),
                            ],
                          }),
                          item.telemetry
                            ? jsxs("div", {
                                className: "t3i-env-drawer__metrics",
                                children: [
                                  renderMetricBar("CPU", item.telemetry.cpuPercent, "cpu"),
                                  renderMetricBar("RAM", item.telemetry.memoryPercent, "ram"),
                                ],
                              })
                            : null,
                          item.overloaded
                            ? jsxs("div", {
                                className: "t3i-env-drawer__overload",
                                "data-t3i-env-overload": item.environmentId,
                                children: [
                                  jsxs("div", {
                                    className: "t3i-env-drawer__overload-top",
                                    children: [
                                      jsx("div", {
                                        className: "t3i-env-drawer__overload-kinds",
                                        children: item.pressureKinds.map((kind) =>
                                          jsx(
                                            "span",
                                            {
                                              className: "t3i-env-drawer__overload-pill",
                                              children: formatPressureKindLabel(kind),
                                            },
                                            kind,
                                          ),
                                        ),
                                      }),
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
                                    ],
                                  }),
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
                    ),
                  ),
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
