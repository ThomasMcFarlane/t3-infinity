/**
 * Pure helpers, SVG brand paths, i18n copy (`en-GB` + `th`), and API client
 * for the Android Runtime card (mo-a7rhhb):
 * - Runtime logo-only badge (accessible label + tooltip metadata)
 * - Manual CPU & Memory limit stepping and clamping
 * - POST /@t3code/desktop-frontend-runtime-limits proxy request helper
 */

import type { PillLocale } from "./pillI18n";

export const RUNTIME_LIMITS_PROXY_ENDPOINT = "/@t3code/desktop-frontend-runtime-limits";
export const DEFAULT_T3_INFINITY_ORIGIN = "http://100.69.199.83:5173";
export const T3_INFINITY_ORIGIN: string =
  (typeof process !== "undefined" && typeof process.env.EXPO_PUBLIC_T3_INFINITY_ORIGIN === "string"
    ? process.env.EXPO_PUBLIC_T3_INFINITY_ORIGIN.trim()
    : "") || DEFAULT_T3_INFINITY_ORIGIN;

function isAllowedCleartextHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1") return true;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return false;
  const [a = -1, b = -1] = octets;
  return a === 100 && b >= 64 && b <= 127;
}

function normalizeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === "http:") {
      if (!isAllowedCleartextHost(parsed.hostname)) return null;
    } else if (parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolve the base URL for `t3-infinity` runtime-limits requests.
 *
 * Uses `explicitBaseUrl` only when it matches the configured `t3-infinity`
 * origin (`EXPO_PUBLIC_T3_INFINITY_ORIGIN` or `DEFAULT_T3_INFINITY_ORIGIN`),
 * so a paired T3 Code server URL is never used for runtime-limits calls.
 */
export function resolveRuntimeLimitsBaseUrl(options?: {
  explicitBaseUrl?: string | null;
  configuredOrigin?: string | null;
}): string {
  const configured =
    normalizeOrigin(options?.configuredOrigin) ??
    normalizeOrigin(T3_INFINITY_ORIGIN) ??
    DEFAULT_T3_INFINITY_ORIGIN;
  const explicit = normalizeOrigin(options?.explicitBaseUrl);
  if (explicit && explicit === configured) return explicit;
  return configured;
}
export const RUNTIME_CPU_LIMIT_MIN_MILLICORES = 500;
export const RUNTIME_CPU_LIMIT_MAX_MILLICORES = 32_000;
export const RUNTIME_CPU_LIMIT_STEP_SMALL_MILLICORES = 500;
export const RUNTIME_CPU_LIMIT_STEP_LARGE_MILLICORES = 1_000;
export const RUNTIME_MEMORY_LIMIT_MIN_BYTES = 512 * 1024 * 1024;
export const RUNTIME_MEMORY_LIMIT_MAX_BYTES = 64 * 1024 * 1024 * 1024;
export const RUNTIME_MEMORY_LIMIT_STEP_SMALL_BYTES = 512 * 1024 * 1024;
export const RUNTIME_MEMORY_LIMIT_STEP_LARGE_BYTES = 1024 * 1024 * 1024;

const BYTES_PER_MIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

export type RuntimeBrandKey =
  | "codex"
  | "claude"
  | "gemini"
  | "antigravity"
  | "opencode"
  | "cursor"
  | "grok"
  | "unknown";

export type RuntimeBrandInfo = {
  brand: RuntimeBrandKey;
  label: string;
  rawName: string;
  cliName: string | null;
  cliVersion: string | null;
  tooltip: string;
};

export type RuntimeLogoPath = {
  d: string;
  fill?: string;
  fillOpacity?: number;
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: "round" | "butt" | "square";
  strokeLinejoin?: "round" | "bevel" | "miter";
};

export type RuntimeCardCopy = {
  runtimeTitle: string;
  cpuLabel: string;
  memoryLabel: string;
  decreaseCpu: string;
  increaseCpu: string;
  decreaseMemory: string;
  increaseMemory: string;
  decreaseLimitTo: (label: string, value: string) => string;
  increaseLimitTo: (label: string, value: string) => string;
  atMinimum: (label: string) => string;
  atMaximum: (label: string) => string;
  dismissError: string;
  notImplemented: string;
  podNotFound: string;
  resizeConflict: string;
  limitBelowUsage: string;
  outOfBounds: string;
  kubeResizeFailed: string;
  brokerUnconfigured: string;
  unauthorized: string;
  forbidden: string;
  serviceUnavailable: string;
  upstreamTimeout: string;
  invalidPayload: string;
  badGateway: string;
  updateFailed: string;
  networkError: string;
};

const COPY: Record<PillLocale, RuntimeCardCopy> = {
  "en-GB": {
    runtimeTitle: "Runtime",
    cpuLabel: "CPU",
    memoryLabel: "Memory",
    decreaseCpu: "Decrease CPU limit",
    increaseCpu: "Increase CPU limit",
    decreaseMemory: "Decrease Memory limit",
    increaseMemory: "Increase Memory limit",
    decreaseLimitTo: (label, value) => `Decrease ${label} limit to ${value}`,
    increaseLimitTo: (label, value) => `Increase ${label} limit to ${value}`,
    atMinimum: (label) => `${label} limit is at minimum`,
    atMaximum: (label) => `${label} limit is at maximum`,
    dismissError: "Dismiss error",
    notImplemented: "Manual limit updates are not supported on this node yet.",
    podNotFound: "No running pod found for this thread.",
    resizeConflict: "A resource resize is already in progress for this pod.",
    limitBelowUsage: "Limit cannot be lowered below current usage.",
    outOfBounds: "Requested limit is outside the allowed bounds.",
    kubeResizeFailed: "Cluster failed to resize pod resources.",
    brokerUnconfigured: "Resource broker URL is not configured.",
    unauthorized: "Authentication required to adjust runtime limits.",
    forbidden: "You are not authorised to adjust runtime limits.",
    serviceUnavailable: "Runtime limits service is currently unavailable.",
    upstreamTimeout: "Timed out waiting for the resource broker.",
    invalidPayload: "Invalid limit request.",
    badGateway: "Resource broker returned an invalid response.",
    updateFailed: "Failed to update limit.",
    networkError: "Failed to reach runtime-limits endpoint.",
  },
  th: {
    runtimeTitle: "รันไทม์",
    cpuLabel: "ซีพียู",
    memoryLabel: "หน่วยความจำ",
    decreaseCpu: "ลดขีดจำกัดซีพียู",
    increaseCpu: "เพิ่มขีดจำกัดซีพียู",
    decreaseMemory: "ลดขีดจำกัดหน่วยความจำ",
    increaseMemory: "เพิ่มขีดจำกัดหน่วยความจำ",
    decreaseLimitTo: (label, value) => `ลดขีดจำกัด${label}เป็น ${value}`,
    increaseLimitTo: (label, value) => `เพิ่มขีดจำกัด${label}เป็น ${value}`,
    atMinimum: (label) => `ขีดจำกัด${label}อยู่ที่ค่าต่ำสุดแล้ว`,
    atMaximum: (label) => `ขีดจำกัด${label}อยู่ที่ค่าสูงสุดแล้ว`,
    dismissError: "ปิดข้อความผิดพลาด",
    notImplemented: "โหนดนี้ยังไม่รองรับการปรับขีดจำกัดด้วยตนเอง",
    podNotFound: "ไม่พบพอดที่กำลังทำงานสำหรับเธรดนี้",
    resizeConflict: "กำลังปรับขนาดทรัพยากรสำหรับพอดนี้อยู่",
    limitBelowUsage: "ไม่สามารถลดขีดจำกัดต่ำกว่าการใช้งานปัจจุบันได้",
    outOfBounds: "ค่าที่ร้องขออยู่นอกขอบเขตที่อนุญาต",
    kubeResizeFailed: "คลัสเตอร์ไม่สามารถปรับขนาดทรัพยากรพอดได้",
    brokerUnconfigured: "ยังไม่ได้ตั้งค่า URL ของ Resource Broker",
    unauthorized: "ต้องยืนยันตัวตนเพื่อปรับขีดจำกัดรันไทม์",
    forbidden: "คุณไม่มีสิทธิ์ปรับขีดจำกัดรันไทม์",
    serviceUnavailable: "บริการปรับขีดจำกัดรันไทม์ไม่พร้อมใช้งานในขณะนี้",
    upstreamTimeout: "หมดเวลารอการตอบกลับจาก Resource Broker",
    invalidPayload: "คำขอปรับขีดจำกัดไม่ถูกต้อง",
    badGateway: "Resource Broker ตอบกลับไม่ถูกต้อง",
    updateFailed: "ไม่สามารถอัปเดตขีดจำกัดได้",
    networkError: "ไม่สามารถเชื่อมต่อปลายทางปรับขีดจำกัดได้",
  },
};

export type RuntimeLimitBounds = {
  minMemoryBytes?: number | null;
  maxMemoryBytes?: number | null;
  minCpuMilli?: number | null;
  maxCpuMilli?: number | null;
  cpuStepMilli?: number | null;
};

export function getRuntimeCardCopy(locale: PillLocale | string = "en-GB"): RuntimeCardCopy {
  const normalized = typeof locale === "string" && /^th(?:-|$)/i.test(locale.trim()) ? "th" : "en-GB";
  return COPY[normalized];
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const RUNTIME_BRAND_META: Record<string, { brand: RuntimeBrandKey; label: string }> = {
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
};

export function resolveRuntimeBrand(input: {
  provider?: string | null;
  cli?: { name?: string | null; version?: string | null } | null;
} | null | undefined): RuntimeBrandInfo | null {
  if (!input || typeof input !== "object") return null;
  const cliName = nonEmptyString(input.cli?.name);
  const cliVersion = nonEmptyString(input.cli?.version);
  const providerName = nonEmptyString(input.provider);
  const primary = cliName ?? providerName;
  if (!primary) return null;

  const lookup = (value: string | null) => {
    if (!value) return null;
    const lower = value.toLowerCase();
    if (Object.hasOwn(RUNTIME_BRAND_META, lower)) return RUNTIME_BRAND_META[lower]!;
    for (const key of Object.keys(RUNTIME_BRAND_META)) {
      if (lower.includes(key)) return RUNTIME_BRAND_META[key]!;
    }
    return null;
  };

  const matched = lookup(providerName) ?? lookup(cliName);
  const brand: RuntimeBrandKey = matched?.brand ?? "unknown";
  const label = matched?.label ?? primary;
  const cliText = cliName && cliVersion ? `${cliName} ${cliVersion}` : (cliName ?? cliVersion);
  const detailParts: string[] = [];
  if (cliText) {
    detailParts.push(cliText);
  } else if (providerName && providerName.toLowerCase() !== label.toLowerCase()) {
    detailParts.push(providerName);
  }
  const tooltip = detailParts.length > 0 ? `${label} (${detailParts.join(" · ")})` : label;

  return { brand, label, rawName: primary, cliName, cliVersion, tooltip };
}

export function getRuntimeLogoPaths(brand: RuntimeBrandKey): readonly RuntimeLogoPath[] {
  switch (brand) {
    case "codex":
      return [
        {
          d: "M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 10.68 0a6.05 6.05 0 0 0-5.77 4.2 5.99 5.99 0 0 0-4 2.9 6.06 6.06 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.08ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.79 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86L13.1 8.36l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.66Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.8.8 0 0 0-.39.68Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5Z",
          fill: "currentColor",
        },
      ];
    case "claude":
      return [
        { d: "M12 2.2v19.6M3.5 7.1l17 9.8M20.5 7.1l-17 9.8", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", fill: "none" },
        { d: "M12 7.5v9M7.8 9.8l8.4 4.4M16.2 9.8l-8.4 4.4", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", fill: "none" },
      ];
    case "gemini":
      return [
        { d: "M12 1.5C12.8 7.4 16.6 11.2 22.5 12 16.6 12.8 12.8 16.6 12 22.5 11.2 16.6 7.4 12.8 1.5 12 7.4 11.2 11.2 7.4 12 1.5Z", fill: "currentColor" },
      ];
    case "antigravity":
      return [
        { d: "M12 2C12.7 7.2 16.2 10.7 21.5 11.5 16.2 12.3 12.7 15.8 12 21 11.3 15.8 7.8 12.3 2.5 11.5 7.8 10.7 11.3 7.2 12 2Z", fill: "currentColor" },
        { d: "M4.5 18.5C8 21.2 16 21.2 19.5 18.5", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", fill: "none" },
      ];
    case "opencode":
      return [
        { d: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Z", stroke: "currentColor", strokeWidth: 1.9, fill: "none" },
        { d: "M7.5 9.2 10.8 12l-3.3 2.8M12.5 15h4", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
      ];
    case "cursor":
      return [
        { d: "M12 2 21 7v10l-9 5-9-5V7l9-5Z", stroke: "currentColor", strokeWidth: 1.8, strokeLinejoin: "round", fill: "none" },
        { d: "M12 22V12m0 0L3 7m9 5 9-5", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
        { d: "M12 2l9 5-9 5-9-5 9-5Z", fill: "currentColor", fillOpacity: 0.25 },
      ];
    case "grok":
      return [
        { d: "M12 3a9 9 0 1 0 6.36 2.64", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", fill: "none" },
        { d: "M7 17 18 4", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", fill: "none" },
      ];
    default:
      return [
        { d: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z", stroke: "currentColor", strokeWidth: 1.8, fill: "none" },
        { d: "M8 10l2.5 2L8 14m4 0h4", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
      ];
  }
}

export function computeNextCpuLimit(
  currentMillicores: number,
  direction: number,
  bounds?: RuntimeLimitBounds | null,
): number | null {
  if (!Number.isFinite(currentMillicores) || currentMillicores <= 0) return null;
  const dir = direction < 0 ? -1 : 1;
  const minVal = typeof bounds?.minCpuMilli === "number" && Number.isFinite(bounds.minCpuMilli) && bounds.minCpuMilli > 0
    ? bounds.minCpuMilli
    : RUNTIME_CPU_LIMIT_MIN_MILLICORES;
  const maxVal = typeof bounds?.maxCpuMilli === "number" && Number.isFinite(bounds.maxCpuMilli) && bounds.maxCpuMilli > 0
    ? bounds.maxCpuMilli
    : RUNTIME_CPU_LIMIT_MAX_MILLICORES;
  const explicitStep = typeof bounds?.cpuStepMilli === "number" && Number.isFinite(bounds.cpuStepMilli) && bounds.cpuStepMilli > 0
    ? bounds.cpuStepMilli
    : null;
  const step = explicitStep ?? (dir < 0
    ? (currentMillicores <= 2_000 ? RUNTIME_CPU_LIMIT_STEP_SMALL_MILLICORES : RUNTIME_CPU_LIMIT_STEP_LARGE_MILLICORES)
    : (currentMillicores < 2_000 ? RUNTIME_CPU_LIMIT_STEP_SMALL_MILLICORES : RUNTIME_CPU_LIMIT_STEP_LARGE_MILLICORES));
  const next = Math.round(currentMillicores + dir * step);
  return Math.max(minVal, Math.min(maxVal, next));
}

export function computeNextMemoryLimit(
  currentBytes: number,
  direction: number,
  bounds?: RuntimeLimitBounds | null,
): number | null {
  if (!Number.isFinite(currentBytes) || currentBytes <= 0) return null;
  const dir = direction < 0 ? -1 : 1;
  const twoGib = 2 * BYTES_PER_GIB;
  const minVal = typeof bounds?.minMemoryBytes === "number" && Number.isFinite(bounds.minMemoryBytes) && bounds.minMemoryBytes > 0
    ? bounds.minMemoryBytes
    : RUNTIME_MEMORY_LIMIT_MIN_BYTES;
  const maxVal = typeof bounds?.maxMemoryBytes === "number" && Number.isFinite(bounds.maxMemoryBytes) && bounds.maxMemoryBytes > 0
    ? bounds.maxMemoryBytes
    : RUNTIME_MEMORY_LIMIT_MAX_BYTES;
  const step = dir < 0
    ? (currentBytes <= twoGib ? RUNTIME_MEMORY_LIMIT_STEP_SMALL_BYTES : RUNTIME_MEMORY_LIMIT_STEP_LARGE_BYTES)
    : (currentBytes < twoGib ? RUNTIME_MEMORY_LIMIT_STEP_SMALL_BYTES : RUNTIME_MEMORY_LIMIT_STEP_LARGE_BYTES);
  const next = Math.round(currentBytes + dir * step);
  return Math.max(minVal, Math.min(maxVal, next));
}

function mapBrokerError(
  status: number,
  payload: Record<string, unknown> | null,
  copy: RuntimeCardCopy,
  locale: PillLocale = "en-GB",
): string {
  const code = nonEmptyString(payload?.error) ?? nonEmptyString(payload?.code);
  if (code === "limit_below_usage") return copy.limitBelowUsage;
  if (code === "out_of_bounds") return copy.outOfBounds;
  if (code === "resize_conflict") return copy.resizeConflict;
  if (code === "thread_pod_not_found") return copy.podNotFound;
  if (code === "kube_resize_failed") return copy.kubeResizeFailed;
  if (code === "broker_unconfigured") return copy.brokerUnconfigured;
  if (code === "unauthorized") return copy.unauthorized;
  if (code === "forbidden" || code === "forbidden_origin" || code === "forbidden_cross_site" || code === "forbidden_client") return copy.forbidden;
  if (code === "service_unavailable" || code === "unconfigured") return copy.serviceUnavailable;
  if (code === "upstream_timeout") return copy.upstreamTimeout;
  if (code === "invalid_payload" || code === "invalid_thread_id" || code === "invalid_json") return copy.invalidPayload;
  if (code === "bad_gateway" || code === "upstream_unavailable" || code === "upstream_error") return copy.badGateway;
  if (locale === "th") {
    if (status === 400) return copy.invalidPayload;
    if (status === 401) return copy.unauthorized;
    if (status === 403) return copy.forbidden;
    if (status === 404) return copy.podNotFound;
    if (status === 409) return copy.limitBelowUsage;
    if (status === 422) return copy.outOfBounds;
    if (status === 502) return copy.badGateway;
    if (status === 503) return copy.serviceUnavailable;
    if (status === 504) return copy.upstreamTimeout;
    if (status === 501) return copy.notImplemented;
    return copy.updateFailed;
  }
  const msg = nonEmptyString(payload?.message);
  if (msg) return msg;
  if (status === 400) return copy.invalidPayload;
  if (status === 401) return copy.unauthorized;
  if (status === 403) return copy.forbidden;
  if (status === 404) return copy.podNotFound;
  if (status === 409) return copy.limitBelowUsage;
  if (status === 422) return copy.outOfBounds;
  if (status === 502) return copy.badGateway;
  if (status === 503) return copy.serviceUnavailable;
  if (status === 504) return copy.upstreamTimeout;
  if (status === 501) return copy.notImplemented;
  return code ?? copy.updateFailed;
}

export function formatCpuCoresLabel(millicores: number): string {
  const cores = millicores / 1000;
  return `${Number(cores.toFixed(2))} vCPU`;
}

export function formatMemoryLimitLabel(bytes: number): string {
  if (bytes >= BYTES_PER_GIB) {
    return `${Number((bytes / BYTES_PER_GIB).toFixed(2))} GiB`;
  }
  return `${Math.round(bytes / BYTES_PER_MIB)} MiB`;
}

export type UpdateRuntimeLimitsParams = {
  baseUrl: string;
  threadId: string;
  cpuMilli?: number;
  memoryBytes?: number;
  reason?: string;
  actor?: string;
  requestId?: string;
  authToken?: string | null;
  locale?: PillLocale;
  fetchImpl?: typeof fetch;
};

export type UpdateRuntimeLimitsResult =
  | { ok: true; status: number; data: Record<string, unknown> | null }
  | { ok: false; status: number; error: string };

export async function fetchThreadRuntimeLimits(params: {
  baseUrl: string;
  threadId: string;
  authToken?: string | null;
  locale?: PillLocale;
  fetchImpl?: typeof fetch;
}): Promise<UpdateRuntimeLimitsResult> {
  const copy = getRuntimeCardCopy(params.locale ?? "en-GB");
  const cleanThreadId = nonEmptyString(params.threadId);
  if (!cleanThreadId) {
    return { ok: false, status: 400, error: copy.updateFailed };
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { ok: false, status: 0, error: copy.networkError };
  }
  const base = params.baseUrl.replace(/\/+$/, "");
  const endpoint = base.endsWith(RUNTIME_LIMITS_PROXY_ENDPOINT)
    ? base
    : `${base}${RUNTIME_LIMITS_PROXY_ENDPOINT}`;
  const url = `${endpoint}?threadId=${encodeURIComponent(cleanThreadId)}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-T3-Infinity-Client": "android",
  };
  const token = nonEmptyString(params.authToken);
  if (token) headers.Authorization = `Bearer ${token}`;

  const resolvedLocale: PillLocale = typeof params.locale === "string" && /^th(?:-|$)/i.test(params.locale.trim()) ? "th" : "en-GB";
  try {
    const response = await fetchFn(url, { method: "GET", headers });
    let payload: Record<string, unknown> | null = null;
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      return { ok: false, status: response.status, error: mapBrokerError(response.status, payload, copy, resolvedLocale) };
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, status: response.status, error: copy.badGateway };
    }
    return { ok: true, status: response.status, data: payload };
  } catch {
    return { ok: false, status: 0, error: copy.networkError };
  }
}

export async function updateThreadRuntimeLimits(
  params: UpdateRuntimeLimitsParams,
): Promise<UpdateRuntimeLimitsResult> {
  const copy = getRuntimeCardCopy(params.locale ?? "en-GB");
  const cleanThreadId = nonEmptyString(params.threadId);
  if (!cleanThreadId) {
    return { ok: false, status: 400, error: copy.updateFailed };
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { ok: false, status: 0, error: copy.networkError };
  }
  const base = params.baseUrl.replace(/\/+$/, "");
  const endpoint = base.endsWith(RUNTIME_LIMITS_PROXY_ENDPOINT)
    ? base
    : `${base}${RUNTIME_LIMITS_PROXY_ENDPOINT}`;
  const url = `${endpoint}?threadId=${encodeURIComponent(cleanThreadId)}`;

  const body: Record<string, string | number> = {};
  if (typeof params.cpuMilli === "number" && Number.isFinite(params.cpuMilli)) {
    body.cpuMilli = Math.round(params.cpuMilli);
  }
  if (typeof params.memoryBytes === "number" && Number.isFinite(params.memoryBytes)) {
    body.memoryBytes = Math.round(params.memoryBytes);
  }
  if (nonEmptyString(params.reason)) body.reason = nonEmptyString(params.reason)!;
  if (nonEmptyString(params.actor)) body.actor = nonEmptyString(params.actor)!;
  if (nonEmptyString(params.requestId)) body.requestId = nonEmptyString(params.requestId)!;

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-T3-Infinity-Client": "android",
  };
  // Never send the read-only telemetry token on PATCH runtime-limits writes.

  const resolvedLocale: PillLocale = typeof params.locale === "string" && /^th(?:-|$)/i.test(params.locale.trim()) ? "th" : "en-GB";
  try {
    const response = await fetchFn(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    });
    let payload: Record<string, unknown> | null = null;
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      return { ok: false, status: response.status, error: mapBrokerError(response.status, payload, copy, resolvedLocale) };
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, status: response.status, error: copy.badGateway };
    }
    return { ok: true, status: response.status, data: payload };
  } catch {
    return { ok: false, status: 0, error: copy.networkError };
  }
}
