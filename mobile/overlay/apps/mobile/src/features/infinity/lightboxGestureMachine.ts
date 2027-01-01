/**
 * Pure, zero-dependency UI-thread worklet state machine for Android lightbox
 * multi-touch gestures (pinch-to-zoom, 1-finger pan while zoomed, 1-finger
 * horizontal gallery swipe while unzoomed, and double-tap zoom toggle).
 *
 * Designed to drive RNGH v3 `useManualGesture` raw touch callbacks directly
 * (`onTouchesDown` / `onTouchesMove` / `onTouchesUp` / `onTouchesCancel`),
 * bypassing Android's `ScaleGestureDetector` triple-slop deadzone (~72px+),
 * `ACTION_DOWN`-only initialization bug, QuickScale hijack, and cross-detector
 * cancellation races.
 *
 * Every exported and helper function carries `"worklet";` and uses only plain
 * objects, arrays, and primitives so it runs safely on both the Reanimated UI
 * runtime (Hermes) and Node unit tests.
 */

export const LIGHTBOX_ZOOM_MIN = 1;
export const LIGHTBOX_ZOOM_MAX = 5;
export const LIGHTBOX_ZOOM_TOGGLE = 2.5;
export const LIGHTBOX_DOUBLE_TAP_MS = 300;
export const LIGHTBOX_DOUBLE_TAP_DISTANCE = 32;

export const ZOOM_EPSILON = 1e-4;
export const SNAP_TO_FIT_THRESHOLD = 0.02;
export const MIN_PINCH_SPAN = 4;
export const PAN_ACTIVATION_DISTANCE = 4;
export const SWIPE_ACTIVATION_DISTANCE = 10;
export const SWIPE_HORIZONTAL_RATIO = 1.1;
export const SWIPE_VELOCITY_PAUSE_MS = 120;
export const TAP_MAX_SLOP = 16;
export const TAP_MAX_DURATION_MS = 300;
export const PAGER_SWIPE_THRESHOLD_RATIO = 0.2;
export const PAGER_FLICK_VELOCITY_THRESHOLD = 500;
export const PAGER_EDGE_RESISTANCE = 0.25;

export type TouchPoint = {
  readonly id: number;
  readonly x: number;
  readonly y: number;
};

export type GestureMode =
  | "idle"
  | "pending-single"
  | "pan"
  | "swipe"
  | "pinch"
  | "pinch-settling";

export type StateManagerCommand = "none" | "activate" | "deactivate" | "fail";

export type LightboxGestureState = {
  readonly mode: GestureMode;
  readonly activated: boolean;
  readonly pointers: readonly TouchPoint[];
  readonly hadMultiTouch: boolean;
  readonly primaryPointerId: number | null;
  readonly downX: number;
  readonly downY: number;
  readonly downTimeMs: number;
  readonly movedBeyondTapSlop: boolean;
  readonly panStartX: number;
  readonly panStartY: number;
  readonly panStartOffsetX: number;
  readonly panStartOffsetY: number;
  readonly swipeStartX: number;
  readonly swipeLastX: number;
  readonly swipeLastTimeMs: number;
  readonly swipeVelocityX: number;
  readonly swipeTranslationX: number;
  readonly pinchIdA: number | null;
  readonly pinchIdB: number | null;
  readonly pinchStartSpan: number;
  readonly pinchStartMidX: number;
  readonly pinchStartMidY: number;
  readonly pinchStartScale: number;
  readonly pinchStartOffsetX: number;
  readonly pinchStartOffsetY: number;
  readonly lastTapTimeMs: number;
  readonly lastTapX: number;
  readonly lastTapY: number;
  readonly hasLastTap: boolean;
};

export type LightboxGestureContext = {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly enabled: boolean;
  readonly canSwipe: boolean;
  readonly activeIndex: number;
  readonly count: number;
};

export type LightboxGestureStepResult = {
  readonly state: LightboxGestureState;
  readonly stateManagerCommand: StateManagerCommand;
  readonly setTransform: boolean;
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly animateTransform: boolean;
  readonly targetScale: number;
  readonly targetOffsetX: number;
  readonly targetOffsetY: number;
  readonly setTrackIndex: boolean;
  readonly trackIndex: number;
  readonly animateTrackIndex: boolean;
  readonly targetTrackIndex: number;
  readonly commitIndex: number | null;
  readonly cancelTransformAnimations: boolean;
  readonly cancelTrackAnimation: boolean;
  readonly zoomedFlag: boolean | null;
};

export function clampZoomScaleWorklet(scale: number): number {
  "worklet";
  const numeric = Number.isFinite(scale) ? scale : LIGHTBOX_ZOOM_MIN;
  const clamped = Math.min(LIGHTBOX_ZOOM_MAX, Math.max(LIGHTBOX_ZOOM_MIN, numeric));
  if (Math.abs(clamped - LIGHTBOX_ZOOM_MIN) < ZOOM_EPSILON) return LIGHTBOX_ZOOM_MIN;
  if (Math.abs(clamped - LIGHTBOX_ZOOM_MAX) < ZOOM_EPSILON) return LIGHTBOX_ZOOM_MAX;
  return clamped;
}

export function clampPanOffsetWorklet(
  offsetX: number,
  offsetY: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
): { offsetX: number; offsetY: number } {
  "worklet";
  const s = clampZoomScaleWorklet(scale);
  const vw = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const vh = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  if (s <= LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON || vw === 0 || vh === 0) {
    return { offsetX: 0, offsetY: 0 };
  }
  const maxOffsetX = Math.max(0, ((s - 1) * vw) / 2);
  const maxOffsetY = Math.max(0, ((s - 1) * vh) / 2);
  const x = Number.isFinite(offsetX) ? offsetX : 0;
  const y = Number.isFinite(offsetY) ? offsetY : 0;
  return {
    offsetX: Math.max(-maxOffsetX, Math.min(maxOffsetX, x)),
    offsetY: Math.max(-maxOffsetY, Math.min(maxOffsetY, y)),
  };
}

export function zoomAtPointWorklet(
  curScale: number,
  curOffsetX: number,
  curOffsetY: number,
  nextScale: number,
  focalX: number,
  focalY: number,
  viewportWidth: number,
  viewportHeight: number,
): { scale: number; offsetX: number; offsetY: number } {
  "worklet";
  const safeCurScale = clampZoomScaleWorklet(curScale);
  const safeOffsetX = Number.isFinite(curOffsetX) ? curOffsetX : 0;
  const safeOffsetY = Number.isFinite(curOffsetY) ? curOffsetY : 0;
  const targetScale = clampZoomScaleWorklet(nextScale);
  if (targetScale <= LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
    return { scale: LIGHTBOX_ZOOM_MIN, offsetX: 0, offsetY: 0 };
  }
  const fx = Number.isFinite(focalX) ? focalX : 0;
  const fy = Number.isFinite(focalY) ? focalY : 0;
  const ratio = targetScale / safeCurScale;
  const rawOffsetX = fx - (fx - safeOffsetX) * ratio;
  const rawOffsetY = fy - (fy - safeOffsetY) * ratio;
  const clamped = clampPanOffsetWorklet(
    rawOffsetX,
    rawOffsetY,
    targetScale,
    viewportWidth,
    viewportHeight,
  );
  return {
    scale: targetScale,
    offsetX: clamped.offsetX,
    offsetY: clamped.offsetY,
  };
}

export function toggleZoomAtPointWorklet(
  curScale: number,
  curOffsetX: number,
  curOffsetY: number,
  focalX: number,
  focalY: number,
  viewportWidth: number,
  viewportHeight: number,
): { scale: number; offsetX: number; offsetY: number } {
  "worklet";
  if (curScale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
    return { scale: LIGHTBOX_ZOOM_MIN, offsetX: 0, offsetY: 0 };
  }
  return zoomAtPointWorklet(
    curScale,
    curOffsetX,
    curOffsetY,
    LIGHTBOX_ZOOM_TOGGLE,
    focalX,
    focalY,
    viewportWidth,
    viewportHeight,
  );
}

export function resolveGalleryPagerSwipeWorklet(
  activeIndex: number,
  count: number,
  width: number,
  translationX: number,
  velocityX: number,
  canceled: boolean,
): number {
  "worklet";
  const maxIndex = Math.max(0, Math.floor(count) - 1);
  const safeIndex = Math.max(0, Math.min(maxIndex, Math.floor(activeIndex)));
  if (canceled || count <= 1 || width <= 0) {
    return safeIndex;
  }
  const dx = Number.isFinite(translationX) ? translationX : 0;
  const vx = Number.isFinite(velocityX) ? velocityX : 0;
  const threshold = width * PAGER_SWIPE_THRESHOLD_RATIO;
  if (dx < -threshold || vx < -PAGER_FLICK_VELOCITY_THRESHOLD) {
    return Math.min(maxIndex, safeIndex + 1);
  }
  if (dx > threshold || vx > PAGER_FLICK_VELOCITY_THRESHOLD) {
    return Math.max(0, safeIndex - 1);
  }
  return safeIndex;
}

export function createInitialLightboxGestureState(): LightboxGestureState {
  "worklet";
  return {
    mode: "idle",
    activated: false,
    pointers: [],
    hadMultiTouch: false,
    primaryPointerId: null,
    downX: 0,
    downY: 0,
    downTimeMs: 0,
    movedBeyondTapSlop: false,
    panStartX: 0,
    panStartY: 0,
    panStartOffsetX: 0,
    panStartOffsetY: 0,
    swipeStartX: 0,
    swipeLastX: 0,
    swipeLastTimeMs: 0,
    swipeVelocityX: 0,
    swipeTranslationX: 0,
    pinchIdA: null,
    pinchIdB: null,
    pinchStartSpan: MIN_PINCH_SPAN,
    pinchStartMidX: 0,
    pinchStartMidY: 0,
    pinchStartScale: LIGHTBOX_ZOOM_MIN,
    pinchStartOffsetX: 0,
    pinchStartOffsetY: 0,
    lastTapTimeMs: 0,
    lastTapX: 0,
    lastTapY: 0,
    hasLastTap: false,
  };
}

function makeNoopResult(
  state: LightboxGestureState,
  ctx: LightboxGestureContext,
): LightboxGestureStepResult {
  "worklet";
  return {
    state,
    stateManagerCommand: "none",
    setTransform: false,
    scale: ctx.scale,
    offsetX: ctx.offsetX,
    offsetY: ctx.offsetY,
    animateTransform: false,
    targetScale: ctx.scale,
    targetOffsetX: ctx.offsetX,
    targetOffsetY: ctx.offsetY,
    setTrackIndex: false,
    trackIndex: ctx.activeIndex,
    animateTrackIndex: false,
    targetTrackIndex: ctx.activeIndex,
    commitIndex: null,
    cancelTransformAnimations: false,
    cancelTrackAnimation: false,
    zoomedFlag: null,
  };
}

function sanitizeTouchesWorklet(rawTouches: readonly TouchPoint[] | undefined | null): TouchPoint[] {
  "worklet";
  if (!rawTouches || rawTouches.length === 0) return [];
  const result: TouchPoint[] = [];
  for (let i = 0; i < rawTouches.length; i += 1) {
    const t = rawTouches[i];
    if (!t) continue;
    if (!Number.isFinite(t.id) || !Number.isFinite(t.x) || !Number.isFinite(t.y)) continue;
    let existingIdx = -1;
    for (let j = 0; j < result.length; j += 1) {
      if (result[j]?.id === t.id) {
        existingIdx = j;
        break;
      }
    }
    const clean: TouchPoint = { id: t.id, x: t.x, y: t.y };
    if (existingIdx >= 0) {
      result[existingIdx] = clean;
    } else {
      result.push(clean);
    }
  }
  return result;
}

function removeTouchesByIdWorklet(
  allTouches: readonly TouchPoint[],
  removedTouches: readonly TouchPoint[],
): TouchPoint[] {
  "worklet";
  if (allTouches.length === 0) return [];
  if (removedTouches.length === 0) return allTouches.slice();
  const remaining: TouchPoint[] = [];
  for (let i = 0; i < allTouches.length; i += 1) {
    const t = allTouches[i];
    if (!t) continue;
    let isRemoved = false;
    for (let j = 0; j < removedTouches.length; j += 1) {
      if (removedTouches[j]?.id === t.id) {
        isRemoved = true;
        break;
      }
    }
    if (!isRemoved) {
      remaining.push(t);
    }
  }
  return remaining;
}

function findTouchByIdWorklet(
  touches: readonly TouchPoint[],
  id: number | null,
): TouchPoint | null {
  "worklet";
  if (id === null) return null;
  for (let i = 0; i < touches.length; i += 1) {
    const t = touches[i];
    if (t && t.id === id) return t;
  }
  return null;
}

function resetToIdlePreservingTap(
  prevState: LightboxGestureState,
  keepTap: boolean,
  tapTimeMs: number,
  tapX: number,
  tapY: number,
): LightboxGestureState {
  "worklet";
  const base = createInitialLightboxGestureState();
  if (!keepTap) {
    return base;
  }
  return {
    ...base,
    hasLastTap: true,
    lastTapTimeMs: tapTimeMs,
    lastTapX: tapX,
    lastTapY: tapY,
  };
}

function enterPinchWorklet(
  prevState: LightboxGestureState,
  pointers: readonly TouchPoint[],
  ctx: LightboxGestureContext,
): LightboxGestureStepResult {
  "worklet";
  const existingA = findTouchByIdWorklet(pointers, prevState.pinchIdA);
  const existingB = findTouchByIdWorklet(pointers, prevState.pinchIdB);
  const keepExistingAnchor =
    prevState.mode === "pinch" && existingA !== null && existingB !== null;

  const pA = keepExistingAnchor ? existingA : pointers[0]!;
  const pB = keepExistingAnchor ? existingB : pointers[1]!;

  const wasSwiping =
    prevState.mode === "swipe" || Math.abs(prevState.swipeTranslationX) > ZOOM_EPSILON;
  const needsActivate = !prevState.activated;

  if (keepExistingAnchor) {
    const nextState: LightboxGestureState = {
      ...prevState,
      pointers,
      hadMultiTouch: true,
      hasLastTap: false,
      activated: true,
    };
    const res = makeNoopResult(nextState, ctx);
    return {
      ...res,
      stateManagerCommand: needsActivate ? "activate" : "none",
    };
  }

  const rawSpan = Math.hypot(pB.x - pA.x, pB.y - pA.y);
  const safeSpan = Math.max(MIN_PINCH_SPAN, rawSpan);
  const midX = (pA.x + pB.x) / 2;
  const midY = (pA.y + pB.y) / 2;
  const startScale = clampZoomScaleWorklet(ctx.scale);
  const startClamped = clampPanOffsetWorklet(
    ctx.offsetX,
    ctx.offsetY,
    startScale,
    ctx.viewportWidth,
    ctx.viewportHeight,
  );

  const nextState: LightboxGestureState = {
    ...prevState,
    mode: "pinch",
    activated: true,
    pointers,
    hadMultiTouch: true,
    movedBeyondTapSlop: true,
    swipeTranslationX: 0,
    swipeVelocityX: 0,
    pinchIdA: pA.id,
    pinchIdB: pB.id,
    pinchStartSpan: safeSpan,
    pinchStartMidX: midX,
    pinchStartMidY: midY,
    pinchStartScale: startScale,
    pinchStartOffsetX: startClamped.offsetX,
    pinchStartOffsetY: startClamped.offsetY,
    hasLastTap: false,
  };

  const snapTrack = ctx.count > 1 && (wasSwiping || prevState.mode !== "pinch");

  return {
    ...makeNoopResult(nextState, ctx),
    stateManagerCommand: needsActivate ? "activate" : "none",
    cancelTransformAnimations: true,
    cancelTrackAnimation: ctx.count > 1,
    setTrackIndex: snapTrack,
    trackIndex: ctx.activeIndex,
    zoomedFlag: true,
  };
}

function transitionPinchToSingleWorklet(
  prevState: LightboxGestureState,
  remainingPointer: TouchPoint,
  ctx: LightboxGestureContext,
): LightboxGestureStepResult {
  "worklet";
  const curScale = clampZoomScaleWorklet(ctx.scale);
  if (curScale > LIGHTBOX_ZOOM_MIN + SNAP_TO_FIT_THRESHOLD) {
    const clamped = clampPanOffsetWorklet(
      ctx.offsetX,
      ctx.offsetY,
      curScale,
      ctx.viewportWidth,
      ctx.viewportHeight,
    );
    const nextState: LightboxGestureState = {
      ...prevState,
      mode: "pan",
      activated: true,
      pointers: [remainingPointer],
      hadMultiTouch: true,
      movedBeyondTapSlop: true,
      primaryPointerId: remainingPointer.id,
      panStartX: remainingPointer.x,
      panStartY: remainingPointer.y,
      panStartOffsetX: clamped.offsetX,
      panStartOffsetY: clamped.offsetY,
      pinchIdA: null,
      pinchIdB: null,
      hasLastTap: false,
    };
    return {
      ...makeNoopResult(nextState, ctx),
      zoomedFlag: true,
    };
  }

  // Near 1x: stay in pinch-settling until all fingers lift so uneven finger
  // release after zooming out never triggers an accidental gallery swipe.
  const nextState: LightboxGestureState = {
    ...prevState,
    mode: "pinch-settling",
    activated: true,
    pointers: [remainingPointer],
    hadMultiTouch: true,
    movedBeyondTapSlop: true,
    primaryPointerId: remainingPointer.id,
    pinchIdA: null,
    pinchIdB: null,
    hasLastTap: false,
  };
  return makeNoopResult(nextState, ctx);
}

export function stepLightboxTouchesDown(
  prevState: LightboxGestureState,
  allTouches: readonly TouchPoint[],
  ctx: LightboxGestureContext,
  nowMs: number,
): LightboxGestureStepResult {
  "worklet";
  if (!ctx.enabled) {
    return makeNoopResult(prevState, ctx);
  }
  const pointers = sanitizeTouchesWorklet(allTouches);
  if (pointers.length === 0) {
    return makeNoopResult(prevState, ctx);
  }
  if (pointers.length >= 2) {
    return enterPinchWorklet(prevState, pointers, ctx);
  }

  const p = pointers[0]!;
  // First finger down: start in pending-single (do NOT activate yet so a
  // second finger arriving 30-150ms later transitions directly to pinch).
  const nextState: LightboxGestureState = {
    ...createInitialLightboxGestureState(),
    mode: "pending-single",
    activated: false,
    pointers,
    hadMultiTouch: false,
    primaryPointerId: p.id,
    downX: p.x,
    downY: p.y,
    downTimeMs: nowMs,
    movedBeyondTapSlop: false,
    swipeStartX: p.x,
    swipeLastX: p.x,
    swipeLastTimeMs: nowMs,
    swipeVelocityX: 0,
    swipeTranslationX: 0,
    hasLastTap: prevState.hasLastTap,
    lastTapTimeMs: prevState.lastTapTimeMs,
    lastTapX: prevState.lastTapX,
    lastTapY: prevState.lastTapY,
  };
  return makeNoopResult(nextState, ctx);
}

export function stepLightboxTouchesMove(
  prevState: LightboxGestureState,
  allTouches: readonly TouchPoint[],
  ctx: LightboxGestureContext,
  nowMs: number,
): LightboxGestureStepResult {
  "worklet";
  if (!ctx.enabled) {
    return makeNoopResult(prevState, ctx);
  }
  const pointers = sanitizeTouchesWorklet(allTouches);
  if (pointers.length === 0) {
    return makeNoopResult(prevState, ctx);
  }

  if (pointers.length >= 2) {
    if (prevState.mode !== "pinch") {
      return enterPinchWorklet(prevState, pointers, ctx);
    }
    const pA = findTouchByIdWorklet(pointers, prevState.pinchIdA);
    const pB = findTouchByIdWorklet(pointers, prevState.pinchIdB);
    if (!pA || !pB) {
      return enterPinchWorklet(prevState, pointers, ctx);
    }
    const curSpan = Math.hypot(pB.x - pA.x, pB.y - pA.y);
    if (curSpan < MIN_PINCH_SPAN) {
      return makeNoopResult({ ...prevState, pointers }, ctx);
    }
    const midX = (pA.x + pB.x) / 2;
    const midY = (pA.y + pB.y) / 2;
    const scaleRatio = curSpan / Math.max(MIN_PINCH_SPAN, prevState.pinchStartSpan);
    const nextScale = clampZoomScaleWorklet(prevState.pinchStartScale * scaleRatio);
    const vw = ctx.viewportWidth;
    const vh = ctx.viewportHeight;

    let nextOffsetX = 0;
    let nextOffsetY = 0;
    if (nextScale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
      const startRelX = prevState.pinchStartMidX - vw / 2;
      const startRelY = prevState.pinchStartMidY - vh / 2;
      const curRelX = midX - vw / 2;
      const curRelY = midY - vh / 2;
      const ratio = nextScale / Math.max(LIGHTBOX_ZOOM_MIN, prevState.pinchStartScale);
      const rawOffsetX = curRelX - (startRelX - prevState.pinchStartOffsetX) * ratio;
      const rawOffsetY = curRelY - (startRelY - prevState.pinchStartOffsetY) * ratio;
      const clamped = clampPanOffsetWorklet(rawOffsetX, rawOffsetY, nextScale, vw, vh);
      nextOffsetX = clamped.offsetX;
      nextOffsetY = clamped.offsetY;
    }

    const nextState: LightboxGestureState = {
      ...prevState,
      pointers,
      hasLastTap: false,
    };
    return {
      ...makeNoopResult(nextState, ctx),
      setTransform: true,
      scale: nextScale,
      offsetX: nextOffsetX,
      offsetY: nextOffsetY,
      zoomedFlag: true,
    };
  }

  // Single pointer move
  const p = pointers[0]!;

  if (prevState.mode === "pinch") {
    return transitionPinchToSingleWorklet(prevState, p, ctx);
  }

  if (prevState.mode === "pinch-settling") {
    return makeNoopResult({ ...prevState, pointers }, ctx);
  }

  if (prevState.mode === "pan") {
    const curScale = clampZoomScaleWorklet(ctx.scale);
    if (curScale <= LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
      return makeNoopResult({ ...prevState, pointers }, ctx);
    }
    const rawOffsetX = prevState.panStartOffsetX + (p.x - prevState.panStartX);
    const rawOffsetY = prevState.panStartOffsetY + (p.y - prevState.panStartY);
    const clamped = clampPanOffsetWorklet(
      rawOffsetX,
      rawOffsetY,
      curScale,
      ctx.viewportWidth,
      ctx.viewportHeight,
    );
    return {
      ...makeNoopResult({ ...prevState, pointers }, ctx),
      setTransform: true,
      scale: curScale,
      offsetX: clamped.offsetX,
      offsetY: clamped.offsetY,
    };
  }

  if (prevState.mode === "swipe") {
    const rawDx = p.x - prevState.swipeStartX;
    const dtMs = nowMs - prevState.swipeLastTimeMs;
    let nextVelocityX = prevState.swipeVelocityX;
    let nextLastX = prevState.swipeLastX;
    let nextLastTimeMs = prevState.swipeLastTimeMs;
    if (dtMs >= 4) {
      const instantVx = ((p.x - prevState.swipeLastX) / dtMs) * 1000;
      nextVelocityX =
        prevState.swipeLastTimeMs === prevState.downTimeMs
          ? instantVx
          : prevState.swipeVelocityX * 0.35 + instantVx * 0.65;
      nextLastX = p.x;
      nextLastTimeMs = nowMs;
    }

    const atStart = ctx.activeIndex <= 0 && rawDx > 0;
    const atEnd = ctx.activeIndex >= ctx.count - 1 && rawDx < 0;
    const offsetPx = atStart || atEnd ? rawDx * PAGER_EDGE_RESISTANCE : rawDx;
    const pageWidth = ctx.viewportWidth > 0 ? ctx.viewportWidth : 1;
    const nextTrackIndex = ctx.activeIndex - offsetPx / pageWidth;

    const nextState: LightboxGestureState = {
      ...prevState,
      pointers,
      swipeLastX: nextLastX,
      swipeLastTimeMs: nextLastTimeMs,
      swipeVelocityX: nextVelocityX,
      swipeTranslationX: rawDx,
    };
    return {
      ...makeNoopResult(nextState, ctx),
      setTrackIndex: true,
      trackIndex: nextTrackIndex,
    };
  }

  if (prevState.mode === "pending-single") {
    const dx = p.x - prevState.downX;
    const dy = p.y - prevState.downY;
    const dist = Math.hypot(dx, dy);
    const movedBeyondTapSlop = prevState.movedBeyondTapSlop || dist > TAP_MAX_SLOP;
    const isZoomed = ctx.scale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON;

    if (isZoomed && dist >= PAN_ACTIVATION_DISTANCE) {
      const curScale = clampZoomScaleWorklet(ctx.scale);
      const clamped = clampPanOffsetWorklet(
        ctx.offsetX,
        ctx.offsetY,
        curScale,
        ctx.viewportWidth,
        ctx.viewportHeight,
      );
      const nextState: LightboxGestureState = {
        ...prevState,
        mode: "pan",
        activated: true,
        pointers,
        movedBeyondTapSlop: true,
        panStartX: p.x,
        panStartY: p.y,
        panStartOffsetX: clamped.offsetX,
        panStartOffsetY: clamped.offsetY,
        hasLastTap: false,
      };
      return {
        ...makeNoopResult(nextState, ctx),
        stateManagerCommand: prevState.activated ? "none" : "activate",
        cancelTransformAnimations: true,
      };
    }

    if (
      !isZoomed &&
      ctx.canSwipe &&
      ctx.count > 1 &&
      Math.abs(dx) >= SWIPE_ACTIVATION_DISTANCE &&
      Math.abs(dx) >= Math.abs(dy) * SWIPE_HORIZONTAL_RATIO
    ) {
      const nextState: LightboxGestureState = {
        ...prevState,
        mode: "swipe",
        activated: true,
        pointers,
        movedBeyondTapSlop: true,
        swipeStartX: p.x,
        swipeLastX: p.x,
        swipeLastTimeMs: nowMs,
        swipeVelocityX: 0,
        swipeTranslationX: 0,
        hasLastTap: false,
      };
      return {
        ...makeNoopResult(nextState, ctx),
        stateManagerCommand: prevState.activated ? "none" : "activate",
        cancelTrackAnimation: true,
      };
    }

    return makeNoopResult(
      {
        ...prevState,
        pointers,
        movedBeyondTapSlop,
      },
      ctx,
    );
  }

  return makeNoopResult({ ...prevState, pointers }, ctx);
}

export function stepLightboxTouchesUp(
  prevState: LightboxGestureState,
  allTouches: readonly TouchPoint[],
  changedTouches: readonly TouchPoint[],
  ctx: LightboxGestureContext,
  nowMs: number,
): LightboxGestureStepResult {
  "worklet";
  const cleanAll = sanitizeTouchesWorklet(allTouches);
  const cleanChanged = sanitizeTouchesWorklet(changedTouches);
  // RNGH Android dispatches onTouchesUp before clearing lifted pointers from
  // allTouches (GestureHandler.kt:468-493), so always subtract changedTouches.
  const remaining = removeTouchesByIdWorklet(cleanAll, cleanChanged);

  if (remaining.length >= 2) {
    return enterPinchWorklet(prevState, remaining, ctx);
  }

  if (remaining.length === 1) {
    const remainingPointer = remaining[0]!;
    if (prevState.mode === "pinch") {
      return transitionPinchToSingleWorklet(prevState, remainingPointer, ctx);
    }
    return makeNoopResult({ ...prevState, pointers: remaining }, ctx);
  }

  // All fingers lifted (remaining.length === 0).
  const finishCommand: StateManagerCommand = prevState.activated ? "deactivate" : "fail";

  if (prevState.mode === "swipe") {
    const paused = nowMs - prevState.swipeLastTimeMs > SWIPE_VELOCITY_PAUSE_MS;
    const effectiveVx = paused ? 0 : prevState.swipeVelocityX;
    const nextIndex = resolveGalleryPagerSwipeWorklet(
      ctx.activeIndex,
      ctx.count,
      ctx.viewportWidth,
      prevState.swipeTranslationX,
      effectiveVx,
      false,
    );
    const nextState = resetToIdlePreservingTap(prevState, false, 0, 0, 0);
    return {
      ...makeNoopResult(nextState, ctx),
      stateManagerCommand: finishCommand,
      animateTrackIndex: ctx.count > 1,
      targetTrackIndex: nextIndex,
      commitIndex: nextIndex !== ctx.activeIndex ? nextIndex : null,
    };
  }

  if (
    prevState.mode === "pinch" ||
    prevState.mode === "pinch-settling" ||
    prevState.mode === "pan"
  ) {
    const nextState = resetToIdlePreservingTap(prevState, false, 0, 0, 0);
    const curScale = clampZoomScaleWorklet(ctx.scale);
    if (curScale <= LIGHTBOX_ZOOM_MIN + SNAP_TO_FIT_THRESHOLD) {
      return {
        ...makeNoopResult(nextState, ctx),
        stateManagerCommand: finishCommand,
        animateTransform: true,
        targetScale: LIGHTBOX_ZOOM_MIN,
        targetOffsetX: 0,
        targetOffsetY: 0,
        zoomedFlag: false,
      };
    }
    return {
      ...makeNoopResult(nextState, ctx),
      stateManagerCommand: finishCommand,
      zoomedFlag: true,
    };
  }

  if (prevState.mode === "pending-single") {
    const lifted =
      findTouchByIdWorklet(cleanChanged, prevState.primaryPointerId) ??
      cleanChanged[0] ?? {
        id: prevState.primaryPointerId ?? 0,
        x: prevState.downX,
        y: prevState.downY,
      };
    const duration = nowMs - prevState.downTimeMs;
    const drift = Math.hypot(lifted.x - prevState.downX, lifted.y - prevState.downY);
    const isCleanTap =
      !prevState.hadMultiTouch &&
      !prevState.movedBeyondTapSlop &&
      duration >= 0 &&
      duration <= TAP_MAX_DURATION_MS &&
      drift <= TAP_MAX_SLOP;

    if (isCleanTap && ctx.enabled) {
      const dtSinceLastTap = nowMs - prevState.lastTapTimeMs;
      const distFromLastTap = Math.hypot(
        lifted.x - prevState.lastTapX,
        lifted.y - prevState.lastTapY,
      );
      if (
        prevState.hasLastTap &&
        dtSinceLastTap >= 0 &&
        dtSinceLastTap <= LIGHTBOX_DOUBLE_TAP_MS &&
        distFromLastTap <= LIGHTBOX_DOUBLE_TAP_DISTANCE
      ) {
        const focalX = lifted.x - ctx.viewportWidth / 2;
        const focalY = lifted.y - ctx.viewportHeight / 2;
        const toggled = toggleZoomAtPointWorklet(
          ctx.scale,
          ctx.offsetX,
          ctx.offsetY,
          focalX,
          focalY,
          ctx.viewportWidth,
          ctx.viewportHeight,
        );
        const nextZoomed = toggled.scale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON;
        const nextState = resetToIdlePreservingTap(prevState, false, 0, 0, 0);
        return {
          ...makeNoopResult(nextState, ctx),
          stateManagerCommand: finishCommand,
          animateTransform: true,
          targetScale: toggled.scale,
          targetOffsetX: toggled.offsetX,
          targetOffsetY: toggled.offsetY,
          zoomedFlag: nextZoomed,
        };
      }

      // First clean tap: record timestamp and coordinates for double-tap detection.
      const nextState = resetToIdlePreservingTap(prevState, true, nowMs, lifted.x, lifted.y);
      return {
        ...makeNoopResult(nextState, ctx),
        stateManagerCommand: finishCommand,
      };
    }

    const nextState = resetToIdlePreservingTap(prevState, false, 0, 0, 0);
    return {
      ...makeNoopResult(nextState, ctx),
      stateManagerCommand: finishCommand,
    };
  }

  const nextState = resetToIdlePreservingTap(prevState, false, 0, 0, 0);
  return {
    ...makeNoopResult(nextState, ctx),
    stateManagerCommand: finishCommand,
  };
}

export function stepLightboxTouchesCancel(
  prevState: LightboxGestureState,
  ctx: LightboxGestureContext,
): LightboxGestureStepResult {
  "worklet";
  const finishCommand: StateManagerCommand = prevState.activated ? "deactivate" : "fail";
  const wasSwiping =
    prevState.mode === "swipe" || Math.abs(prevState.swipeTranslationX) > ZOOM_EPSILON;
  const wasPinching = prevState.mode === "pinch" || prevState.mode === "pinch-settling";
  const curScale = clampZoomScaleWorklet(ctx.scale);
  const shouldSnapToFit = wasPinching && curScale <= LIGHTBOX_ZOOM_MIN + SNAP_TO_FIT_THRESHOLD;
  const nextState = createInitialLightboxGestureState();

  return {
    ...makeNoopResult(nextState, ctx),
    stateManagerCommand: finishCommand,
    animateTransform: shouldSnapToFit,
    targetScale: LIGHTBOX_ZOOM_MIN,
    targetOffsetX: 0,
    targetOffsetY: 0,
    animateTrackIndex: ctx.count > 1 && wasSwiping,
    targetTrackIndex: ctx.activeIndex,
    zoomedFlag: shouldSnapToFit ? false : null,
  };
}
