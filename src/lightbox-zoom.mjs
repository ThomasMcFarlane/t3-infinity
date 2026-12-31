/**
 * Pure zoom and pan math helpers for image lightboxes across Web, Desktop, and Mobile.
 * Zero dependencies so it can be shared byte-for-byte via mobile/shared.json and tested in Node.
 */

export const LIGHTBOX_ZOOM_MIN = 1;
export const LIGHTBOX_ZOOM_MAX = 5;
export const LIGHTBOX_ZOOM_STEP = 0.5;
export const LIGHTBOX_ZOOM_TOGGLE = 2.5;
export const LIGHTBOX_ZOOM_WHEEL_SENSITIVITY = 0.0025;
export const LIGHTBOX_ZOOM_WHEEL_MAX_DELTA = 120;
export const LIGHTBOX_DOUBLE_TAP_MS = 300;
export const LIGHTBOX_DOUBLE_TAP_DISTANCE = 32;

const ZOOM_EPSILON = 1e-4;

export function createInitialZoomState() {
  return { scale: LIGHTBOX_ZOOM_MIN, offsetX: 0, offsetY: 0 };
}

function toFiniteNumber(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clampZoomScale(scale, minScale = LIGHTBOX_ZOOM_MIN, maxScale = LIGHTBOX_ZOOM_MAX) {
  const min = Math.max(0.1, toFiniteNumber(minScale, LIGHTBOX_ZOOM_MIN));
  const max = Math.max(min, toFiniteNumber(maxScale, LIGHTBOX_ZOOM_MAX));
  const numeric = toFiniteNumber(scale, min);
  const clamped = Math.min(max, Math.max(min, numeric));
  // Snap tiny floating-point noise back to min/max bounds.
  if (Math.abs(clamped - min) < ZOOM_EPSILON) return min;
  if (Math.abs(clamped - max) < ZOOM_EPSILON) return max;
  return clamped;
}

export function getPanBounds(scale, viewportWidth, viewportHeight, minScale = LIGHTBOX_ZOOM_MIN) {
  const s = clampZoomScale(scale, minScale);
  const vw = Math.max(0, toFiniteNumber(viewportWidth, 0));
  const vh = Math.max(0, toFiniteNumber(viewportHeight, 0));
  if (s <= minScale + ZOOM_EPSILON || vw === 0 || vh === 0) {
    return { maxOffsetX: 0, maxOffsetY: 0 };
  }
  return {
    maxOffsetX: Math.max(0, ((s - 1) * vw) / 2),
    maxOffsetY: Math.max(0, ((s - 1) * vh) / 2),
  };
}

export function clampPanOffset(
  offsetX,
  offsetY,
  scale,
  viewportWidth,
  viewportHeight,
  minScale = LIGHTBOX_ZOOM_MIN,
) {
  const { maxOffsetX, maxOffsetY } = getPanBounds(scale, viewportWidth, viewportHeight, minScale);
  if (maxOffsetX === 0 && maxOffsetY === 0) {
    return { offsetX: 0, offsetY: 0 };
  }
  const x = toFiniteNumber(offsetX, 0);
  const y = toFiniteNumber(offsetY, 0);
  return {
    offsetX: Math.max(-maxOffsetX, Math.min(maxOffsetX, x)),
    offsetY: Math.max(-maxOffsetY, Math.min(maxOffsetY, y)),
  };
}

export function isZoomed(scale, minScale = LIGHTBOX_ZOOM_MIN) {
  const min = Math.max(0.1, toFiniteNumber(minScale, LIGHTBOX_ZOOM_MIN));
  return toFiniteNumber(scale, min) > min + ZOOM_EPSILON;
}

/**
 * Compute the next { scale, offsetX, offsetY } when zooming around a focal point
 * expressed in coordinates relative to the viewport center (focalX=0, focalY=0 is center).
 */
export function zoomAtPoint(
  state,
  nextScale,
  {
    focalX = 0,
    focalY = 0,
    viewportWidth = 0,
    viewportHeight = 0,
    minScale = LIGHTBOX_ZOOM_MIN,
    maxScale = LIGHTBOX_ZOOM_MAX,
  } = {},
) {
  const curScale = clampZoomScale(state?.scale, minScale, maxScale);
  const curOffsetX = toFiniteNumber(state?.offsetX, 0);
  const curOffsetY = toFiniteNumber(state?.offsetY, 0);
  const targetScale = clampZoomScale(nextScale, minScale, maxScale);

  if (!isZoomed(targetScale, minScale)) {
    return { scale: targetScale, offsetX: 0, offsetY: 0 };
  }

  const fx = toFiniteNumber(focalX, 0);
  const fy = toFiniteNumber(focalY, 0);
  const ratio = targetScale / curScale;
  const rawOffsetX = fx - (fx - curOffsetX) * ratio;
  const rawOffsetY = fy - (fy - curOffsetY) * ratio;
  const clamped = clampPanOffset(
    rawOffsetX,
    rawOffsetY,
    targetScale,
    viewportWidth,
    viewportHeight,
    minScale,
  );
  return {
    scale: targetScale,
    offsetX: clamped.offsetX,
    offsetY: clamped.offsetY,
  };
}

export function stepZoomScale(
  currentScale,
  direction,
  {
    step = LIGHTBOX_ZOOM_STEP,
    minScale = LIGHTBOX_ZOOM_MIN,
    maxScale = LIGHTBOX_ZOOM_MAX,
  } = {},
) {
  const cur = clampZoomScale(currentScale, minScale, maxScale);
  const dir = toFiniteNumber(direction, 0);
  if (dir === 0) return cur;
  const safeStep = Math.max(0.05, toFiniteNumber(step, LIGHTBOX_ZOOM_STEP));
  return clampZoomScale(cur + (dir > 0 ? safeStep : -safeStep), minScale, maxScale);
}

export function wheelZoomScale(
  currentScale,
  deltaY,
  {
    sensitivity = LIGHTBOX_ZOOM_WHEEL_SENSITIVITY,
    maxDelta = LIGHTBOX_ZOOM_WHEEL_MAX_DELTA,
    minScale = LIGHTBOX_ZOOM_MIN,
    maxScale = LIGHTBOX_ZOOM_MAX,
  } = {},
) {
  const cur = clampZoomScale(currentScale, minScale, maxScale);
  const dy = toFiniteNumber(deltaY, 0);
  if (dy === 0) return cur;
  const safeSensitivity = Math.max(0.0001, toFiniteNumber(sensitivity, LIGHTBOX_ZOOM_WHEEL_SENSITIVITY));
  const safeMaxDelta = Math.max(1, toFiniteNumber(maxDelta, LIGHTBOX_ZOOM_WHEEL_MAX_DELTA));
  const clampedDelta = Math.max(-safeMaxDelta, Math.min(safeMaxDelta, dy));
  const multiplier = Math.exp(-clampedDelta * safeSensitivity);
  return clampZoomScale(cur * multiplier, minScale, maxScale);
}

export function toggleZoomAtPoint(
  state,
  {
    focalX = 0,
    focalY = 0,
    viewportWidth = 0,
    viewportHeight = 0,
    minScale = LIGHTBOX_ZOOM_MIN,
    maxScale = LIGHTBOX_ZOOM_MAX,
    toggleScale = LIGHTBOX_ZOOM_TOGGLE,
  } = {},
) {
  if (isZoomed(state?.scale, minScale)) {
    return { scale: clampZoomScale(minScale, minScale, maxScale), offsetX: 0, offsetY: 0 };
  }
  const target = clampZoomScale(toggleScale, minScale, maxScale);
  return zoomAtPoint(state, target, {
    focalX,
    focalY,
    viewportWidth,
    viewportHeight,
    minScale,
    maxScale,
  });
}

export function formatZoomPercent(scale) {
  const safe = clampZoomScale(scale);
  return `${Math.round(safe * 100)}%`;
}

export function getTouchDistance(touchA, touchB) {
  const ax = toFiniteNumber(touchA?.pageX, 0);
  const ay = toFiniteNumber(touchA?.pageY, 0);
  const bx = toFiniteNumber(touchB?.pageX, 0);
  const by = toFiniteNumber(touchB?.pageY, 0);
  return Math.hypot(bx - ax, by - ay);
}

export function getTouchMidpoint(touchA, touchB) {
  const ax = toFiniteNumber(touchA?.pageX, 0);
  const ay = toFiniteNumber(touchA?.pageY, 0);
  const bx = toFiniteNumber(touchB?.pageX, 0);
  const by = toFiniteNumber(touchB?.pageY, 0);
  return { x: (ax + bx) / 2, y: (ay + by) / 2 };
}

export function isDoubleTap(lastTap, nextTap, maxDelayMs = LIGHTBOX_DOUBLE_TAP_MS, maxDistance = LIGHTBOX_DOUBLE_TAP_DISTANCE) {
  if (!lastTap || !nextTap) return false;
  const dt = toFiniteNumber(nextTap.time, -Infinity) - toFiniteNumber(lastTap.time, Infinity);
  if (dt < 0 || dt > maxDelayMs) return false;
  const dist = Math.hypot(
    toFiniteNumber(nextTap.x, 0) - toFiniteNumber(lastTap.x, 0),
    toFiniteNumber(nextTap.y, 0) - toFiniteNumber(lastTap.y, 0),
  );
  return dist <= maxDistance;
}

export function buildZoomTransformStyle(state) {
  const scale = clampZoomScale(state?.scale);
  if (!isZoomed(scale)) {
    return "translate3d(0px, 0px, 0px) scale(1)";
  }
  const offsetX = toFiniteNumber(state?.offsetX, 0);
  const offsetY = toFiniteNumber(state?.offsetY, 0);
  return `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px, 0px) scale(${scale.toFixed(4)})`;
}

export function resolveGalleryPagerSwipe({
  activeIndex,
  count,
  width,
  translationX,
  velocityX,
  success,
  thresholdRatio = 0.2,
  flickVelocity = 500,
}) {
  const safeIndex = Math.max(0, Math.min(Math.max(0, count - 1), Math.trunc(toFiniteNumber(activeIndex, 0))));
  if (!success || count <= 1 || !Number.isFinite(width) || width <= 0) {
    return safeIndex;
  }
  const tx = toFiniteNumber(translationX, 0);
  const vx = toFiniteNumber(velocityX, 0);
  const threshold = width * thresholdRatio;
  const fastFlick = Math.abs(vx) >= flickVelocity;
  const goNext = tx <= -threshold || (fastFlick && vx < 0);
  const goPrev = tx >= threshold || (fastFlick && vx > 0);
  if (goNext && safeIndex < count - 1) return safeIndex + 1;
  if (goPrev && safeIndex > 0) return safeIndex - 1;
  return safeIndex;
}
