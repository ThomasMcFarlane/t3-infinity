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

export const SLIDER_THUMB_SIZE = 18;
export const SLIDER_THUMB_RADIUS = SLIDER_THUMB_SIZE / 2;

export function locationXToRatio(
  locationX: number,
  trackWidth: number,
  thumbRadius = SLIDER_THUMB_RADIUS,
): number {
  if (!Number.isFinite(locationX) || !Number.isFinite(trackWidth) || trackWidth <= 0) {
    return 0;
  }
  if (trackWidth <= thumbRadius * 2) {
    return Math.max(0, Math.min(1, locationX / trackWidth));
  }
  const travel = Math.max(1, trackWidth - thumbRadius * 2);
  return Math.max(0, Math.min(1, (locationX - thumbRadius) / travel));
}

export function pageXToRatio(
  pageX: number,
  trackPageX: number,
  trackWidth: number,
  thumbRadius = SLIDER_THUMB_RADIUS,
): number {
  if (!Number.isFinite(pageX) || !Number.isFinite(trackPageX)) return 0;
  return locationXToRatio(pageX - trackPageX, trackWidth, thumbRadius);
}

export function shouldClaimSliderMove(dx: number, dy: number, threshold = 6): boolean {
  return Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > threshold;
}

export function valueToSliderRatio(value: number, stops: readonly number[]): number {
  if (!Array.isArray(stops) || stops.length <= 1) return 1;
  const idx = nearestStopIndex(stops, value);
  return Math.max(0, Math.min(1, idx / (stops.length - 1)));
}

export type ResourceSnapSpec = {
  min: number;
  max: number;
  step: number;
  requested: number;
  stops?: readonly number[];
  hasOptions?: boolean;
};

export function isResourceValueServerValid(
  value: number,
  spec: ResourceSnapSpec,
): boolean {
  if (!Number.isSafeInteger(value) || value <= 0) return false;
  const min = Math.max(0, Math.round(spec.min));
  const max = Math.max(min, Math.round(spec.max));
  if (value < min || value > max) return false;
  if (spec.hasOptions && Array.isArray(spec.stops) && spec.stops.length > 0) {
    return spec.stops.includes(value);
  }
  if (value === spec.requested || value === max || (min > 0 && value === min)) return true;
  const step = Number.isFinite(spec.step) && spec.step > 0 ? Math.round(spec.step) : 1;
  return (value - min) % step === 0;
}

export function snapResourceValueToServerRule(
  rawValue: number,
  spec: ResourceSnapSpec,
): number {
  const min = Math.max(0, Math.round(spec.min));
  const max = Math.max(min, Math.round(spec.max));
  const positiveFloor = max >= 1 ? Math.max(1, min) : min;
  const requestedRaw = Math.round(spec.requested);
  const requested = Math.max(
    positiveFloor,
    Math.min(max, Number.isFinite(requestedRaw) ? requestedRaw : positiveFloor),
  );
  if (!Number.isFinite(rawValue)) return requested;
  const clamped = Math.max(positiveFloor, Math.min(max, Math.round(rawValue)));

  if (spec.hasOptions && Array.isArray(spec.stops) && spec.stops.length > 0) {
    const positiveStops = spec.stops.filter((s) => Number.isFinite(s) && s > 0);
    const pool = positiveStops.length > 0 ? positiveStops : spec.stops;
    return pool[nearestStopIndex(pool, clamped)]!;
  }

  const step = Number.isFinite(spec.step) && spec.step > 0 ? Math.round(spec.step) : 1;
  const candidates: number[] = [max, requested];
  if (min > 0) candidates.push(min);
  const lowStep = min + Math.floor((clamped - min) / step) * step;
  const highStep = min + Math.ceil((clamped - min) / step) * step;
  if (lowStep >= positiveFloor && lowStep <= max) candidates.push(lowStep);
  if (highStep >= positiveFloor && highStep <= max) candidates.push(highStep);

  let best = candidates[0]!;
  let bestDiff = Math.abs(best - clamped);
  for (let i = 1; i < candidates.length; i += 1) {
    const c = candidates[i]!;
    const diff = Math.abs(c - clamped);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  return best;
}

export type ParseResourceResult =
  | { ok: true; value: number; clamped: boolean; snapped: boolean }
  | { ok: false; reason: "invalid" | "empty" | "range" };

function parsePositiveDecimal(raw: string): number | null {
  const trimmed = raw.trim().replace(",", ".");
  if (!trimmed) return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function alignDisplayedBoundary(
  decimalNum: number,
  rawUnits: number,
  positiveMin: number,
  max: number,
  formatUnits: (v: number) => string,
): number {
  if (positiveMin > 0 && rawUnits < positiveMin) {
    const fmtMin = formatUnits(positiveMin);
    if (fmtMin !== "" && decimalNum === Number(fmtMin)) return positiveMin;
  }
  if (max > 0 && rawUnits > max) {
    const fmtMax = formatUnits(max);
    if (fmtMax !== "" && decimalNum === Number(fmtMax)) return max;
  }
  return rawUnits;
}

export function parseGibInputToBytes(
  raw: string,
  bounds: {
    minBytes: number;
    maxBytes: number;
    stepBytes?: number;
    requestedBytes?: number;
    stops?: readonly number[];
    hasOptions?: boolean;
  },
  { clamp = false, snap = false } = {},
): ParseResourceResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const gib = parsePositiveDecimal(trimmed);
  if (gib === null) return { ok: false, reason: "invalid" };
  const parsedBytes = Math.round(gib * BYTES_PER_GIB);
  if (!Number.isSafeInteger(parsedBytes) || parsedBytes <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const minBytes = Math.max(0, Math.round(bounds.minBytes));
  const maxBytes = Math.max(minBytes, Math.round(bounds.maxBytes));
  const positiveMinBytes = maxBytes >= 1 ? Math.max(1, minBytes) : minBytes;
  const rawBytes = alignDisplayedBoundary(
    gib,
    parsedBytes,
    positiveMinBytes,
    maxBytes,
    formatBytesAsGibInput,
  );
  if (!clamp && (rawBytes < positiveMinBytes || rawBytes > maxBytes)) {
    return { ok: false, reason: "range" };
  }
  const clampedValue = clamp ? Math.max(positiveMinBytes, Math.min(maxBytes, rawBytes)) : rawBytes;
  const clamped = clampedValue !== rawBytes;
  if (snap) {
    const snappedValue = snapResourceValueToServerRule(clampedValue, {
      min: minBytes,
      max: maxBytes,
      step: bounds.stepBytes ?? 1,
      requested: bounds.requestedBytes ?? positiveMinBytes,
      stops: bounds.stops,
      hasOptions: bounds.hasOptions,
    });
    return { ok: true, value: snappedValue, clamped, snapped: snappedValue !== rawBytes };
  }
  return { ok: true, value: clampedValue, clamped, snapped: clamped };
}

export function parseCoresInputToMillis(
  raw: string,
  bounds: {
    minMilli: number;
    maxMilli: number;
    stepMilli?: number;
    requestedMilli?: number;
    stops?: readonly number[];
    hasOptions?: boolean;
  },
  { clamp = false, snap = false } = {},
): ParseResourceResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const cores = parsePositiveDecimal(trimmed);
  if (cores === null) return { ok: false, reason: "invalid" };
  const parsedMilli = Math.round(cores * MILLI_PER_CORE);
  if (!Number.isSafeInteger(parsedMilli) || parsedMilli <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const minMilli = Math.max(0, Math.round(bounds.minMilli));
  const maxMilli = Math.max(minMilli, Math.round(bounds.maxMilli));
  const positiveMinMilli = maxMilli >= 1 ? Math.max(1, minMilli) : minMilli;
  const rawMilli = alignDisplayedBoundary(
    cores,
    parsedMilli,
    positiveMinMilli,
    maxMilli,
    formatMillisAsCoresInput,
  );
  if (!clamp && (rawMilli < positiveMinMilli || rawMilli > maxMilli)) {
    return { ok: false, reason: "range" };
  }
  const clampedValue = clamp ? Math.max(positiveMinMilli, Math.min(maxMilli, rawMilli)) : rawMilli;
  const clamped = clampedValue !== rawMilli;
  if (snap) {
    const snappedValue = snapResourceValueToServerRule(clampedValue, {
      min: minMilli,
      max: maxMilli,
      step: bounds.stepMilli ?? 1,
      requested: bounds.requestedMilli ?? positiveMinMilli,
      stops: bounds.stops,
      hasOptions: bounds.hasOptions,
    });
    return { ok: true, value: snappedValue, clamped, snapped: snappedValue !== rawMilli };
  }
  return { ok: true, value: clampedValue, clamped, snapped: clamped };
}
