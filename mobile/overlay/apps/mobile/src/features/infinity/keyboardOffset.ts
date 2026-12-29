export type KeyboardOffsetState = {
  visible: boolean;
  height: number;
};

export type KeyboardOffsetEvent =
  | { type: "show"; height: number }
  | { type: "hide" }
  | { type: "reset" }
  | { type: "sync"; isVisible: boolean; height: number };

export const INITIAL_KEYBOARD_OFFSET: KeyboardOffsetState = {
  visible: false,
  height: 0,
};

function sanitizeHeight(height: number): number {
  return Number.isFinite(height) && height > 0 ? height : 0;
}

export function reduceKeyboardOffset(
  prev: KeyboardOffsetState,
  event: KeyboardOffsetEvent,
): KeyboardOffsetState {
  if (event.type === "hide" || event.type === "reset") {
    return prev.visible || prev.height !== 0 ? INITIAL_KEYBOARD_OFFSET : prev;
  }
  if (event.type === "show") {
    const nextHeight = sanitizeHeight(event.height);
    if (nextHeight <= 0) {
      return prev.visible || prev.height !== 0 ? INITIAL_KEYBOARD_OFFSET : prev;
    }
    return prev.visible && prev.height === nextHeight ? prev : { visible: true, height: nextHeight };
  }
  if (!event.isVisible) {
    return prev.visible || prev.height !== 0 ? INITIAL_KEYBOARD_OFFSET : prev;
  }
  const nextHeight = sanitizeHeight(event.height);
  if (nextHeight <= 0) {
    return prev.visible || prev.height !== 0 ? INITIAL_KEYBOARD_OFFSET : prev;
  }
  return prev.visible && prev.height === nextHeight ? prev : { visible: true, height: nextHeight };
}

export function computePillOverlayBottom({
  windowHeight,
  safeAreaBottom,
  anchorBottom,
  keyboardHeight,
}: {
  windowHeight: number;
  safeAreaBottom: number;
  anchorBottom: number;
  keyboardHeight: number;
}): number {
  const safeWindowHeight = sanitizeHeight(windowHeight);
  const safeBottom = sanitizeHeight(safeAreaBottom);
  const kb = sanitizeHeight(keyboardHeight);
  const rawAnchorOffset = Number.isFinite(anchorBottom) ? safeWindowHeight - anchorBottom : 0;
  const anchorOffset = sanitizeHeight(rawAnchorOffset);
  return Math.max(safeBottom, kb, anchorOffset);
}

export const DEFAULT_PILL_HEADER_CLEARANCE_PX = 56;

export function resolveScaledPillHeaderClearancePx(
  fontScale = 1,
  baseHeaderPx = DEFAULT_PILL_HEADER_CLEARANCE_PX,
): number {
  const safeBase = sanitizeHeight(baseHeaderPx) || DEFAULT_PILL_HEADER_CLEARANCE_PX;
  const safeScale = Number.isFinite(fontScale) && fontScale > 1 ? fontScale : 1;
  return Math.ceil(safeBase * safeScale);
}

export function computePillOverlayMaxHeight({
  windowHeight,
  safeAreaTop,
  headerHeight,
  fontScale = 1,
  bottom,
  margin = 8,
}: {
  windowHeight: number;
  safeAreaTop: number;
  headerHeight?: number;
  fontScale?: number;
  bottom: number;
  margin?: number;
}): number {
  const safeWindowHeight = sanitizeHeight(windowHeight);
  const safeTop = sanitizeHeight(safeAreaTop);
  const safeHeader =
    headerHeight === undefined
      ? resolveScaledPillHeaderClearancePx(fontScale)
      : sanitizeHeight(headerHeight);
  const safeBottom = sanitizeHeight(bottom);
  const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : 0;
  return Math.max(
    0,
    Math.min(safeWindowHeight * 0.8, safeWindowHeight - safeTop - safeHeader - safeBottom - safeMargin),
  );
}
