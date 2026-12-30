import {
  DEFAULT_SEEN_CACHE_LIMIT,
  normalizeNotificationPreferences,
  resolveNotificationLocale,
  type NotificationLocale,
  type NotificationPreferences,
} from "./notifications";

export const BG_SYNC_CHANNEL_ID = "t3_bg_sync";

export type BgSyncStrings = {
  readonly channelName: string;
  readonly channelDescription: string;
  readonly ongoingTitle: string;
  readonly ongoingText: string;
  readonly settingsLabel: string;
  readonly settingsSubtitle: string;
  readonly batteryLabel: string;
  readonly batteryUnrestricted: string;
  readonly batteryRestricted: string;
  readonly batteryActionSubtitle: string;
};

export const BG_SYNC_NOTIFICATION_STRINGS: Readonly<Record<NotificationLocale, BgSyncStrings>> =
  Object.freeze({
    "en-GB": {
      channelName: "Background sync",
      channelDescription: "Keeps Momento notifications active while T3 Infinity is in the background.",
      ongoingTitle: "T3 Infinity",
      ongoingText: "Listening for notifications in background",
      settingsLabel: "Background listener",
      settingsSubtitle: "Keeps Momento alerts arriving when the app is in the background.",
      batteryLabel: "Unrestricted battery use",
      batteryUnrestricted: "Allowed (Doze exempt)",
      batteryRestricted: "Optimised (may delay alerts)",
      batteryActionSubtitle: "Allow T3 Infinity to ignore battery optimisation so alerts arrive during Deep Doze.",
    },
    th: {
      channelName: "การซิงค์พื้นหลัง",
      channelDescription: "ช่วยให้การแจ้งเตือนจาก Momento ทำงานได้ในพื้นหลัง",
      ongoingTitle: "T3 Infinity",
      ongoingText: "กำลังรับการแจ้งเตือนในพื้นหลัง",
      settingsLabel: "ตัวรับการแจ้งเตือนพื้นหลัง",
      settingsSubtitle: "ช่วยให้รับการแจ้งเตือนจาก Momento ได้ต่อเนื่องเมื่อแอปอยู่เบื้องหลัง",
      batteryLabel: "การใช้แบตเตอรี่แบบไม่จำกัด",
      batteryUnrestricted: "อนุญาตแล้ว (ยกเว้น Doze)",
      batteryRestricted: "ปรับให้เหมาะสม (อาจแจ้งเตือนช้า)",
      batteryActionSubtitle: "อนุญาตให้ T3 Infinity ข้ามการประหยัดแบตเตอรี่เพื่อให้รับการแจ้งเตือนได้ระหว่าง Deep Doze",
    },
  });

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s\\]/;

function isPrivateOrLocalHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return true;
  }
  if (host.endsWith(".local") || host.endsWith(".ts.net")) {
    return true;
  }
  const match = IPV4_RE.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const a = octets[0]!;
  const b = octets[1]!;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Validate a Momento origin before syncing it to the native Android background service.
 * Allows HTTPS anywhere and HTTP only on loopback / RFC1918 / Tailscale / .local / .ts.net.
 */
export function validateBgMomentoOrigin(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed || CONTROL_OR_SPACE_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === "http:" && !isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function hasAnyCategoryEnabled(preferences: NotificationPreferences): boolean {
  return (
    preferences.questions ||
    preferences.approvals ||
    preferences.alerts ||
    preferences.prompts
  );
}

export function shouldRunBackgroundService(input: {
  readonly platform: string;
  readonly enabled: boolean;
  readonly permissionGranted: boolean;
  readonly baseUrl: string | null | undefined;
  readonly preferences?: NotificationPreferences;
}): boolean {
  if (input.platform !== "android") return false;
  if (!input.enabled || !input.permissionGranted) return false;
  if (!validateBgMomentoOrigin(input.baseUrl)) return false;
  if (input.preferences && !hasAnyCategoryEnabled(input.preferences)) return false;
  return true;
}

export type NativeBgConfigPayload = {
  readonly baseUrl: string;
  readonly authToken?: string;
  readonly preferences: NotificationPreferences;
  readonly locale: NotificationLocale;
  readonly hydrated?: boolean;
};

export function buildNativeBgConfig(input: {
  readonly baseUrl: string;
  readonly authToken?: string | null;
  readonly preferences?: Partial<NotificationPreferences> | null;
  readonly locale?: string | null;
  readonly hydrated?: boolean;
}): NativeBgConfigPayload | null {
  const validOrigin = validateBgMomentoOrigin(input.baseUrl);
  if (!validOrigin) return null;
  const prefs = normalizeNotificationPreferences(input.preferences);
  const locale = resolveNotificationLocale(input.locale);
  const payload: {
    baseUrl: string;
    authToken?: string;
    preferences: NotificationPreferences;
    locale: NotificationLocale;
    hydrated?: boolean;
  } = {
    baseUrl: validOrigin,
    preferences: prefs,
    locale,
  };
  if (typeof input.authToken === "string") {
    payload.authToken = input.authToken.trim();
  }
  if (typeof input.hydrated === "boolean") {
    payload.hydrated = input.hydrated;
  }
  return payload;
}

/**
 * Merge canonical seen IDs from JS and native in insertion order with a bounded LRU cap.
 */
export function mergeCanonicalSeenIds(
  primaryIds: ReadonlyArray<string>,
  secondaryIds: ReadonlyArray<string>,
  maxSize = DEFAULT_SEEN_CACHE_LIMIT,
): string[] {
  const cap = Number.isFinite(maxSize) && maxSize > 0 ? Math.floor(maxSize) : DEFAULT_SEEN_CACHE_LIMIT;
  const ordered = new Set<string>();
  const add = (raw: string) => {
    if (typeof raw !== "string") return;
    const clean = raw.trim();
    if (!clean) return;
    if (ordered.has(clean)) ordered.delete(clean);
    ordered.add(clean);
  };
  for (const id of primaryIds) add(id);
  for (const id of secondaryIds) add(id);
  const all = [...ordered];
  return all.length > cap ? all.slice(all.length - cap) : all;
}
