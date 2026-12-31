export declare const LIGHTBOX_ZOOM_MIN: number;
export declare const LIGHTBOX_ZOOM_MAX: number;
export declare const LIGHTBOX_ZOOM_STEP: number;
export declare const LIGHTBOX_ZOOM_TOGGLE: number;
export declare const LIGHTBOX_ZOOM_WHEEL_SENSITIVITY: number;
export declare const LIGHTBOX_ZOOM_WHEEL_MAX_DELTA: number;
export declare const LIGHTBOX_DOUBLE_TAP_MS: number;
export declare const LIGHTBOX_DOUBLE_TAP_DISTANCE: number;

export interface LightboxZoomState {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface LightboxZoomOptions {
  focalX?: number;
  focalY?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  minScale?: number;
  maxScale?: number;
  toggleScale?: number;
}

export interface LightboxStepOptions {
  step?: number;
  minScale?: number;
  maxScale?: number;
}

export interface LightboxWheelOptions {
  sensitivity?: number;
  maxDelta?: number;
  minScale?: number;
  maxScale?: number;
}

export interface LightboxTouchPoint {
  pageX: number;
  pageY: number;
}

export interface LightboxTapRecord {
  time: number;
  x: number;
  y: number;
}

export declare function createInitialZoomState(): LightboxZoomState;
export declare function clampZoomScale(scale: number, minScale?: number, maxScale?: number): number;
export declare function getPanBounds(
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
  minScale?: number,
): { maxOffsetX: number; maxOffsetY: number };
export declare function clampPanOffset(
  offsetX: number,
  offsetY: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
  minScale?: number,
): { offsetX: number; offsetY: number };
export declare function isZoomed(scale: number, minScale?: number): boolean;
export declare function zoomAtPoint(
  state: LightboxZoomState,
  nextScale: number,
  options?: LightboxZoomOptions,
): LightboxZoomState;
export declare function stepZoomScale(
  currentScale: number,
  direction: number,
  options?: LightboxStepOptions,
): number;
export declare function wheelZoomScale(
  currentScale: number,
  deltaY: number,
  options?: LightboxWheelOptions,
): number;
export declare function toggleZoomAtPoint(
  state: LightboxZoomState,
  options?: LightboxZoomOptions,
): LightboxZoomState;
export declare function formatZoomPercent(scale: number): string;
export declare function getTouchDistance(touchA: LightboxTouchPoint, touchB: LightboxTouchPoint): number;
export declare function getTouchMidpoint(touchA: LightboxTouchPoint, touchB: LightboxTouchPoint): { x: number; y: number };
export declare function isDoubleTap(
  lastTap: LightboxTapRecord | null | undefined,
  nextTap: LightboxTapRecord | null | undefined,
  maxDelayMs?: number,
  maxDistance?: number,
): boolean;
export declare function buildZoomTransformStyle(state: LightboxZoomState): string;
export declare function resolveGalleryPagerSwipe(options: {
  activeIndex: number;
  count: number;
  width: number;
  translationX: number;
  velocityX: number;
  success: boolean;
  thresholdRatio?: number;
  flickVelocity?: number;
}): number;
