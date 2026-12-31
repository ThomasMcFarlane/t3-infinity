import { Image as ExpoImage } from "expo-image";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  LIGHTBOX_DOUBLE_TAP_DISTANCE,
  LIGHTBOX_DOUBLE_TAP_MS,
  clampPanOffset,
  isZoomed,
  toggleZoomAtPoint,
  zoomAtPoint,
  type LightboxZoomState,
} from "./lightbox-zoom.mjs";

const MAX_DECODED_BITMAP_BYTES = 100 * 1024 * 1024;
const PAGER_SWIPE_THRESHOLD_RATIO = 0.2;
const PAGER_FLICK_VELOCITY_THRESHOLD = 500;
const PAGER_EDGE_RESISTANCE = 0.25;

type PinchAnchor = {
  startScale: number;
  startOffsetX: number;
  startOffsetY: number;
  startFocalX: number;
  startFocalY: number;
  startEventScale: number;
  pointers: number;
};

type PanAnchor = {
  startOffsetX: number;
  startOffsetY: number;
};

type ControllerInput = {
  zoom: LightboxZoomState;
  width: number;
  height: number;
  active: boolean;
  onZoomChange: (next: LightboxZoomState) => void;
};

type PagerControllerInput = {
  count: number;
  activeIndex: number;
  width: number;
  enabled: boolean;
  onIndexChange: (nextIndex: number) => void;
  onDragOffsetChange: (offsetX: number) => void;
};

type LoadStatus = "loading" | "loaded" | "error";

export function isSvgImageUri(uri: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().includes("svg")) return true;
  const lower = uri.toLowerCase();
  if (lower.startsWith("data:image/svg+xml")) return true;
  const pathOnly = lower.split(/[?#]/, 1)[0] ?? "";
  return pathOnly.endsWith(".svg");
}

/**
 * Module-level gesture controller matching MobileSplitWorkspace.tsx:
 * keeps mutable touch/zoom state outside React refs so React Compiler and
 * react-doctor (rules-of-hooks / react-hooks-js/refs) stay clean while
 * gesture callbacks always read the latest committed state and props.
 */
function createZoomableGestureController(initial: ControllerInput) {
  let state: ControllerInput = initial;
  let pinchAnchor: PinchAnchor | null = null;
  let panAnchor: PanAnchor | null = null;

  const applyZoom = (next: LightboxZoomState) => {
    state = { ...state, zoom: next };
    state.onZoomChange(next);
  };

  return {
    sync(next: ControllerInput) {
      state = next;
    },
    buildGesture(active: boolean, zoomed: boolean) {
      // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pinch is a gesture factory, not a React component.
      const pinch = Gesture.Pinch()
        .enabled(active)
        .runOnJS(true)
        .onStart((event) => {
          if (!state.active) return;
          const cur = state.zoom;
          pinchAnchor = {
            startScale: cur.scale,
            startOffsetX: cur.offsetX,
            startOffsetY: cur.offsetY,
            startFocalX: event.focalX,
            startFocalY: event.focalY,
            startEventScale: event.scale || 1,
            pointers: event.numberOfPointers,
          };
        })
        .onUpdate((event) => {
          if (!state.active || !pinchAnchor) return;
          if (event.numberOfPointers !== pinchAnchor.pointers) {
            // A lifted or added finger jumps the focal point; re-anchor cleanly.
            const cur = state.zoom;
            pinchAnchor = {
              startScale: cur.scale,
              startOffsetX: cur.offsetX,
              startOffsetY: cur.offsetY,
              startFocalX: event.focalX,
              startFocalY: event.focalY,
              startEventScale: event.scale || 1,
              pointers: event.numberOfPointers,
            };
            return;
          }
          const scaleRatio = (event.scale || 1) / (pinchAnchor.startEventScale || 1);
          const nextScale = pinchAnchor.startScale * scaleRatio;
          const focalX = event.focalX - state.width / 2;
          const focalY = event.focalY - state.height / 2;
          const baseState: LightboxZoomState = {
            scale: pinchAnchor.startScale,
            offsetX: pinchAnchor.startOffsetX + (event.focalX - pinchAnchor.startFocalX),
            offsetY: pinchAnchor.startOffsetY + (event.focalY - pinchAnchor.startFocalY),
          };
          applyZoom(
            zoomAtPoint(baseState, nextScale, {
              focalX,
              focalY,
              viewportWidth: state.width,
              viewportHeight: state.height,
            }),
          );
        })
        .onFinalize(() => {
          pinchAnchor = null;
        });

      // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pan is a gesture factory, not a React component.
      const pan = Gesture.Pan()
        .enabled(active && zoomed)
        .minPointers(1)
        .maxPointers(1)
        .minDistance(4)
        .runOnJS(true)
        .onStart(() => {
          if (!state.active) return;
          const cur = state.zoom;
          panAnchor = {
            startOffsetX: cur.offsetX,
            startOffsetY: cur.offsetY,
          };
        })
        .onUpdate((event) => {
          if (!state.active || !panAnchor || pinchAnchor) return;
          const cur = state.zoom;
          if (!isZoomed(cur.scale)) return;
          const clamped = clampPanOffset(
            panAnchor.startOffsetX + event.translationX,
            panAnchor.startOffsetY + event.translationY,
            cur.scale,
            state.width,
            state.height,
          );
          applyZoom({
            scale: cur.scale,
            offsetX: clamped.offsetX,
            offsetY: clamped.offsetY,
          });
        })
        .onFinalize(() => {
          panAnchor = null;
        });

      // oxlint-disable-next-line react/capitalized-calls -- Gesture.Tap is a gesture factory, not a React component.
      const doubleTap = Gesture.Tap()
        .enabled(active)
        .numberOfTaps(2)
        .maxDuration(LIGHTBOX_DOUBLE_TAP_MS)
        .maxDistance(LIGHTBOX_DOUBLE_TAP_DISTANCE)
        .runOnJS(true)
        .onEnd((event, success) => {
          if (!success || !state.active) return;
          const focalX = event.x - state.width / 2;
          const focalY = event.y - state.height / 2;
          applyZoom(
            toggleZoomAtPoint(state.zoom, {
              focalX,
              focalY,
              viewportWidth: state.width,
              viewportHeight: state.height,
            }),
          );
        });

      return Gesture.Simultaneous(doubleTap, Gesture.Simultaneous(pinch, pan));
    },
  };
}

/**
 * Module-level controller for the single-finger horizontal gallery pager.
 * Uses Gesture.Pan().maxPointers(1) instead of RNGH ScrollView so two-finger
 * pinches at any angle (including horizontal) never get stolen by a native
 * scrolling handler with disallowInterruption: true.
 */
function createGalleryPagerController(initial: PagerControllerInput) {
  let state: PagerControllerInput = initial;
  let dragging = false;

  const commitDragOffset = (offsetX: number) => {
    state.onDragOffsetChange(offsetX);
  };

  return {
    sync(next: PagerControllerInput) {
      state = next;
    },
    buildGesture(enabled: boolean) {
      // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pan is a gesture factory, not a React component.
      return Gesture.Pan()
        .enabled(enabled)
        .minPointers(1)
        .maxPointers(1)
        .activeOffsetX([-12, 12])
        .failOffsetY([-20, 20])
        .runOnJS(true)
        .onStart(() => {
          if (!state.enabled || state.count <= 1) return;
          dragging = true;
        })
        .onUpdate((event) => {
          if (!dragging || !state.enabled || state.count <= 1) return;
          const rawX = event.translationX;
          const atStart = state.activeIndex <= 0 && rawX > 0;
          const atEnd = state.activeIndex >= state.count - 1 && rawX < 0;
          commitDragOffset(atStart || atEnd ? rawX * PAGER_EDGE_RESISTANCE : rawX);
        })
        .onEnd((event) => {
          if (!dragging) return;
          dragging = false;
          commitDragOffset(0);
          if (!state.enabled || state.count <= 1 || state.width <= 0) return;
          const threshold = state.width * PAGER_SWIPE_THRESHOLD_RATIO;
          const fastFlick = Math.abs(event.velocityX) >= PAGER_FLICK_VELOCITY_THRESHOLD;
          const goNext = event.translationX <= -threshold || (fastFlick && event.velocityX < 0);
          const goPrev = event.translationX >= threshold || (fastFlick && event.velocityX > 0);
          if (goNext && state.activeIndex < state.count - 1) {
            state.onIndexChange(state.activeIndex + 1);
          } else if (goPrev && state.activeIndex > 0) {
            state.onIndexChange(state.activeIndex - 1);
          }
        })
        .onFinalize(() => {
          if (dragging) {
            dragging = false;
            commitDragOffset(0);
          }
        });
    },
  };
}

export type LightboxGalleryPagerProps = {
  readonly count: number;
  readonly activeIndex: number;
  readonly width: number;
  readonly height: number;
  readonly enabled: boolean;
  readonly onIndexChange: (nextIndex: number) => void;
  readonly renderSlide: (index: number, isActive: boolean) => ReactNode;
  readonly keyExtractor?: (index: number) => string;
};

/**
 * Virtualised single-finger horizontal pager for multi-image lightboxes.
 * Renders only slides adjacent to the active index (|idx - safeIndex| <= 1)
 * and disables itself while zoomed so panning stays inside the zoomed image.
 */
export function LightboxGalleryPager({
  count,
  activeIndex,
  width,
  height,
  enabled,
  onIndexChange,
  renderSlide,
  keyExtractor,
}: LightboxGalleryPagerProps) {
  const safeIndex = Math.max(0, Math.min(Math.max(0, count - 1), activeIndex));
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const canSwipe = enabled && count > 1;

  const [controller] = useState(() =>
    createGalleryPagerController({
      count,
      activeIndex: safeIndex,
      width,
      enabled: canSwipe,
      onIndexChange,
      onDragOffsetChange: setDragOffsetX,
    }),
  );
  useLayoutEffect(() => {
    controller.sync({
      count,
      activeIndex: safeIndex,
      width,
      enabled: canSwipe,
      onIndexChange,
      onDragOffsetChange: setDragOffsetX,
    });
  });

  const gesture = useMemo(
    () => controller.buildGesture(canSwipe),
    [controller, canSwipe],
  );

  const effectiveDrag = canSwipe ? dragOffsetX : 0;
  const visibleIndices: number[] = [];
  for (let idx = 0; idx < count; idx += 1) {
    if (Math.abs(idx - safeIndex) <= 1) {
      visibleIndices.push(idx);
    }
  }

  return (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        style={{
          width,
          height,
          overflow: "hidden",
        }}
      >
        {visibleIndices.map((idx) => {
          const isActiveSlide = idx === safeIndex;
          const slideKey = keyExtractor ? keyExtractor(idx) : String(idx);
          return (
            <View
              key={slideKey}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width,
                height,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                transform: [{ translateX: (idx - safeIndex) * width + effectiveDrag }],
              }}
            >
              {renderSlide(idx, isActiveSlide)}
            </View>
          );
        })}
      </View>
    </GestureDetector>
  );
}

export type ZoomableLightboxImageProps = {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly width: number;
  readonly height: number;
  readonly zoom: LightboxZoomState;
  readonly active: boolean;
  readonly isSvg?: boolean;
  readonly mimeType?: string;
  readonly errorLabel?: string;
  readonly onZoomChange: (next: LightboxZoomState) => void;
};

/**
 * Full-screen lightbox image powered by native react-native-gesture-handler.
 * Must be rendered inside a <GestureHandlerRootView> (including inside <Modal> on Android).
 *
 * - Pinch: always enabled when active (1x..5x), focal-point zoom via shared zoomAtPoint.
 * - Pan: enabled only when zoomed (1 finger), clamped via shared clampPanOffset so at 1x
 *   horizontal swipes pass cleanly to LightboxGalleryPager.
 * - Double-tap: toggles 1x <-> 2.5x at tap coordinates via shared toggleZoomAtPoint.
 * - SVG URIs, Image.getSize failures, and RN Image onError fall back once to expo-image
 *   before showing the error state.
 * - resizeMethod="none" is used only when natural decoded bitmap size fits within Android's
 *   100 MB cap; otherwise defaults to "resize".
 */
export function ZoomableLightboxImage({
  uri,
  accessibilityLabel,
  width,
  height,
  zoom,
  active,
  isSvg,
  mimeType,
  errorLabel,
  onZoomChange,
}: ZoomableLightboxImageProps) {
  const zoomed = isZoomed(zoom.scale);
  const isSvgSource = Boolean(isSvg) || isSvgImageUri(uri, mimeType);
  const [fallbackUri, setFallbackUri] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ uri: string; width: number; height: number } | null>(null);
  const [loadState, setLoadState] = useState<{ uri: string; status: LoadStatus }>({
    uri,
    status: "loading",
  });

  const useExpoImage = isSvgSource || fallbackUri === uri;
  const status: LoadStatus = loadState.uri === uri ? loadState.status : "loading";

  useEffect(() => {
    if (isSvgSource) return;
    let activeEffect = true;
    Image.getSize(
      uri,
      (naturalWidth, naturalHeight) => {
        if (!activeEffect) return;
        if (naturalWidth > 0 && naturalHeight > 0) {
          setNaturalSize({ uri, width: naturalWidth, height: naturalHeight });
        }
      },
      () => {
        if (!activeEffect) return;
        setFallbackUri(uri);
        setLoadState((prev) =>
          prev.uri === uri && prev.status === "error" ? prev : { uri, status: "loading" },
        );
      },
    );
    return () => {
      activeEffect = false;
    };
  }, [uri, isSvgSource]);

  const hasKnownSize =
    naturalSize !== null
    && naturalSize.uri === uri
    && naturalSize.width > 0
    && naturalSize.height > 0;
  const fitsBitmapCap =
    hasKnownSize
    && naturalSize.width * naturalSize.height * 4 <= MAX_DECODED_BITMAP_BYTES;
  const resizeMethod = fitsBitmapCap ? "none" : "resize";

  const [controller] = useState(() =>
    createZoomableGestureController({ zoom, width, height, active, onZoomChange }),
  );
  useLayoutEffect(() => {
    controller.sync({ zoom, width, height, active, onZoomChange });
  });

  const gesture = useMemo(
    () => controller.buildGesture(active, zoomed),
    [controller, active, zoomed],
  );

  const imageTransform = active
    ? [
        { translateX: zoom.offsetX },
        { translateY: zoom.offsetY },
        { scale: zoom.scale },
      ]
    : undefined;

  const handleLoadStart = () => {
    setLoadState({ uri, status: "loading" });
  };
  const handleLoadEnd = () => {
    setLoadState((prev) =>
      prev.uri === uri && prev.status === "error" ? prev : { uri, status: "loaded" },
    );
  };
  const handleRnImageError = () => {
    setFallbackUri(uri);
    setLoadState({ uri, status: "loading" });
  };
  const handleError = () => {
    setLoadState({ uri, status: "error" });
  };

  return (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
        style={{
          width,
          height,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        {useExpoImage ? (
          <ExpoImage
            contentFit="contain"
            source={{ uri }}
            onLoadStart={handleLoadStart}
            onLoadEnd={handleLoadEnd}
            onError={handleError}
            style={{
              width,
              height,
              transform: imageTransform,
            }}
          />
        ) : (
          <Image
            resizeMode="contain"
            resizeMethod={resizeMethod}
            source={{ uri }}
            onLoadStart={handleLoadStart}
            onLoadEnd={handleLoadEnd}
            onError={handleRnImageError}
            style={{
              width,
              height,
              transform: imageTransform,
            }}
          />
        )}
        {status === "loading" && (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              inset: 0,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ActivityIndicator size="small" color="#FFFFFF" />
          </View>
        )}
        {status === "error" && (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              inset: 0,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 24,
            }}
          >
            <Text style={{ color: "rgba(255,255,255,0.75)", fontSize: 14, textAlign: "center" }}>
              {errorLabel ?? "Image unavailable"}
            </Text>
          </View>
        )}
      </View>
    </GestureDetector>
  );
}
