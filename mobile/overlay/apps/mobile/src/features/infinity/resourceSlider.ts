/**
 * Pure conversion, snapping, and validation helpers for pod_raise memory/CPU
 * slider and manual human-readable numeric inputs (mo-w3xi0z).
 *
 * Shared by Android `QuestionDetail.tsx` and tested directly under `node --test`.
 */

const BYTES_PER_GIB = 1024 ** 3;
const MILLI_PER_CORE = 1000;

export function formatBytesAsGibInput(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const gib = bytes / BYTES_PER_GIB;
  return Number(gib.toFixed(3)).toString();
}

export function formatMillisAsCoresInput(milli: number): string {
  if (!Number.isFinite(milli) || milli <= 0) return "";
  const cores = milli / MILLI_PER_CORE;
  return Number(cores.toFixed(3)).toString();
}

export function isIntermediateNumericDraft(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return true;
  if (/^\d+\.$/.test(trimmed)) return true;
  if (/^\.$/.test(trimmed)) return true;
  if (/^\d*\.\d*0$/.test(trimmed)) return true;
  return false;
}

export function nearestStopIndex(stops: readonly number[], value: number): number {
  if (!Array.isArray(stops) || stops.length === 0) return 0;
  let bestIdx = 0;
  let bestDiff = Math.abs(stops[0]! - value);
  for (let i = 1; i < stops.length; i += 1) {
    const diff = Math.abs(stops[i]! - value);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function sliderRatioToValue(
  ratio: number,
  stops: readonly number[],
  fallbackMin: number,
  fallbackMax: number,
): number {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  if (Array.isArray(stops) && stops.length > 1) {
    const idx = Math.round(clamped * (stops.length - 1));
    return stops[Math.max(0, Math.min(stops.length - 1, idx))]!;
  }
  if (Array.isArray(stops) && stops.length === 1) {
    return stops[0]!;
  }
  return Math.round(fallbackMin + clamped * (fallbackMax - fallbackMin));
}

export function locationXToRatio(locationX: number, trackWidth: number): number {
  if (!Number.isFinite(locationX) || !Number.isFinite(trackWidth) || trackWidth <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(1, locationX / trackWidth));
}

export function valueToSliderRatio(value: number, stops: readonly number[]): number {
  if (!Array.isArray(stops) || stops.length <= 1) return 1;
  const idx = nearestStopIndex(stops, value);
  return Math.max(0, Math.min(1, idx / (stops.length - 1)));
}

export type ParseResourceResult =
  | { ok: true; value: number; clamped: boolean }
  | { ok: false; reason: "invalid" | "empty" };

function parsePositiveDecimal(raw: string): number | null {
  const trimmed = raw.trim().replace(",", ".");
  if (!trimmed) return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

export function parseGibInputToBytes(
  raw: string,
  bounds: { minBytes: number; maxBytes: number },
  { clamp = false } = {},
): ParseResourceResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const gib = parsePositiveDecimal(trimmed);
  if (gib === null) return { ok: false, reason: "invalid" };
  const rawBytes = Math.round(gib * BYTES_PER_GIB);
  if (!Number.isSafeInteger(rawBytes) || rawBytes <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const minBytes = Math.max(1, Math.round(bounds.minBytes));
  const maxBytes = Math.max(minBytes, Math.round(bounds.maxBytes));
  if (clamp) {
    const clampedValue = Math.max(minBytes, Math.min(maxBytes, rawBytes));
    return { ok: true, value: clampedValue, clamped: clampedValue !== rawBytes };
  }
  if (rawBytes < minBytes || rawBytes > maxBytes) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, value: rawBytes, clamped: false };
}

export function parseCoresInputToMillis(
  raw: string,
  bounds: { minMilli: number; maxMilli: number },
  { clamp = false } = {},
): ParseResourceResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const cores = parsePositiveDecimal(trimmed);
  if (cores === null) return { ok: false, reason: "invalid" };
  const rawMilli = Math.round(cores * MILLI_PER_CORE);
  if (!Number.isSafeInteger(rawMilli) || rawMilli <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const minMilli = Math.max(1, Math.round(bounds.minMilli));
  const maxMilli = Math.max(minMilli, Math.round(bounds.maxMilli));
  if (clamp) {
    const clampedValue = Math.max(minMilli, Math.min(maxMilli, rawMilli));
    return { ok: true, value: clampedValue, clamped: clampedValue !== rawMilli };
  }
  if (rawMilli < minMilli || rawMilli > maxMilli) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, value: rawMilli, clamped: false };
}
