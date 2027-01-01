import { Image as ExpoImage } from "expo-image";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { ActivityIndicator, Image, Text, View } from "react-native";
import {
  GestureDetector,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import {
  LIGHTBOX_DOUBLE_TAP_DISTANCE,
  LIGHTBOX_DOUBLE_TAP_MS,
  LIGHTBOX_ZOOM_MAX,
  LIGHTBOX_ZOOM_MIN,
  LIGHTBOX_ZOOM_TOGGLE,
} from "./lightbox-zoom.mjs";

const MAX_DECODED_BITMAP_BYTES = 100 * 1024 * 1024;
const ZOOM_EPSILON = 1e-4;
const SNAP_TO_FIT_THRESHOLD = 0.02;
const PAGER_SWIPE_THRESHOLD_RATIO = 0.2;
const PAGER_FLICK_VELOCITY_THRESHOLD = 500;
const PAGER_EDGE_RESISTANCE = 0.25;

const ZOOM_TIMING = { duration: 180, reduceMotion: ReduceMotion.System };
const PAGER_SNAP_TIMING = { duration: 160, reduceMotion: ReduceMotion.System };

type LoadStatus = "loading" | "loaded" | "error";

type PinchAnchorState = {
  active: boolean;
  startScale: number;
  startOffsetX: number;
  startOffsetY: number;
  startFocalX: number;
  startFocalY: number;
  startEventScale: number;
  pointers: number;
};

const EMPTY_PINCH_ANCHOR: PinchAnchorState = {
  active: false,
  startScale: LIGHTBOX_ZOOM_MIN,
  startOffsetX: 0,
  startOffsetY: 0,
  startFocalX: 0,
  startFocalY: 0,
  startEventScale: 1,
  pointers: 0,
};

type PagerGestureHandle = ReturnType<typeof usePanGesture>;

// Lets active ZoomableLightboxImage pinch handlers run simultaneously with the
// outer LightboxGalleryPager pan handler so a staggered two-finger pinch (finger 1
// drifting >12px before finger 2 lands) never gets cancelled by pager activation.
const LightboxPagerGestureContext = createContext<PagerGestureHandle | undefined>(undefined);

export function isSvgImageUri(uri: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().includes("svg")) return true;
  const lower = uri.toLowerCase();
  if (lower.startsWith("data:image/svg+xml")) return true;
  const pathOnly = lower.split(/[?#]/, 1)[0] ?? "";
  return pathOnly.endsWith(".svg");
}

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

export type LightboxGalleryPagerProps = {
  readonly count: number;
  readonly activeIndex: number;
  readonly width: number;
  readonly height: number;
  readonly enabled?: boolean;
  readonly zoomedShared?: SharedValue<boolean>;
  readonly onIndexChange: (nextIndex: number) => void;
  readonly renderSlide: (index: number, isActive: boolean) => ReactNode;
  readonly keyExtractor?: (index: number) => string;
};

/**
 * UI-thread single-finger horizontal pager for multi-image lightboxes.
 * Uses RNGH v3 usePanGesture (maxPointers: 1) + Reanimated SharedValues so:
 * - Horizontal swipes run entirely on the UI thread with zero React re-renders.
 * - Landing a second finger immediately cancels the pager without switching pages,
 *   while active ZoomableLightboxImage pinch handlers run simultaneously and take over.
 * - Zooming disables the pager via a SharedValue without rebuilding GestureDetector.
 */
export function LightboxGalleryPager({
  count,
  activeIndex,
  width,
  height,
  enabled = true,
  zoomedShared,
  onIndexChange,
  renderSlide,
  keyExtractor,
}: LightboxGalleryPagerProps) {
  const safeIndex = Math.max(0, Math.min(Math.max(0, count - 1), activeIndex));
  const [retainedIndex, setRetainedIndex] = useState(safeIndex);
  const trackIndex = useSharedValue(safeIndex);
  const countShared = useSharedValue(count);
  const activeIndexShared = useSharedValue(safeIndex);
  const widthShared = useSharedValue(width);
  const enabledShared = useSharedValue(enabled);
  const fallbackZoomed = useSharedValue(false);
  const zoomedFlag = zoomedShared ?? fallbackZoomed;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors pager geometry and bounds into UI-thread SharedValues
  useEffect(() => {
    const indexChangedExternally = activeIndexShared.value !== safeIndex;
    countShared.set(count);
    activeIndexShared.set(safeIndex);
    widthShared.set(width);
    enabledShared.set(enabled);
    if (indexChangedExternally) {
      cancelAnimation(trackIndex);
      trackIndex.set(safeIndex);
    }
    if (retainedIndex !== safeIndex) {
      setRetainedIndex(safeIndex);
    }
  }, [
    count,
    safeIndex,
    width,
    enabled,
    retainedIndex,
    countShared,
    activeIndexShared,
    widthShared,
    enabledShared,
    trackIndex,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pager snap animation on unmount
  useLayoutEffect(
    () => () => {
      cancelAnimation(trackIndex);
    },
    [trackIndex],
  );

  const pagerEnabled = useDerivedValue(() => {
    "worklet";
    return enabledShared.value && countShared.value > 1 && !zoomedFlag.value;
  });

  const pagerPan = usePanGesture({
    enabled: pagerEnabled,
    minPointers: 1,
    maxPointers: 1,
    activeOffsetX: [-12, 12],
    failOffsetY: [-20, 20],
    onActivate: () => {
      "worklet";
      cancelAnimation(trackIndex);
    },
    onUpdate: (event) => {
      "worklet";
      if (!pagerEnabled.value) return;
      const pageWidth = widthShared.value > 0 ? widthShared.value : 1;
      const rawX = event.translationX;
      const atStart = activeIndexShared.value <= 0 && rawX > 0;
      const atEnd = activeIndexShared.value >= countShared.value - 1 && rawX < 0;
      const offsetPx = atStart || atEnd ? rawX * PAGER_EDGE_RESISTANCE : rawX;
      trackIndex.set(activeIndexShared.value - offsetPx / pageWidth);
    },
    onDeactivate: (event) => {
      "worklet";
      const nextIndex = resolveGalleryPagerSwipeWorklet(
        activeIndexShared.value,
        countShared.value,
        widthShared.value,
        event.translationX,
        event.velocityX,
        event.canceled,
      );
      if (!event.canceled && nextIndex !== activeIndexShared.value) {
        activeIndexShared.set(nextIndex);
        trackIndex.set(withTiming(nextIndex, PAGER_SNAP_TIMING));
        runOnJS(onIndexChange)(nextIndex);
      } else {
        trackIndex.set(withTiming(activeIndexShared.value, PAGER_SNAP_TIMING));
      }
    },
    onFinalize: () => {
      "worklet";
      if (trackIndex.value !== activeIndexShared.value) {
        trackIndex.set(withTiming(activeIndexShared.value, PAGER_SNAP_TIMING));
      }
    },
  });

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: `${-trackIndex.value * 100}%` }],
  }));

  const visibleIndices: number[] = [];
  for (let idx = 0; idx < count; idx += 1) {
    if (Math.abs(idx - safeIndex) <= 1 || idx === retainedIndex) {
      visibleIndices.push(idx);
    }
  }

  return (
    <LightboxPagerGestureContext value={pagerPan}>
      <GestureDetector gesture={pagerPan}>
        <View
          collapsable={false}
          style={{
            width,
            height,
            overflow: "hidden",
          }}
        >
          <Animated.View
            style={[
              {
                width,
                height,
              },
              trackStyle,
            ]}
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
                    left: `${idx * 100}%`,
                    width,
                    height,
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                  }}
                >
                  {renderSlide(idx, isActiveSlide)}
                </View>
              );
            })}
          </Animated.View>
        </View>
      </GestureDetector>
    </LightboxPagerGestureContext>
  );
}

export type ZoomableLightboxImageProps = {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly width: number;
  readonly height: number;
  readonly active: boolean;
  readonly resetKey?: string | number;
  readonly zoomedShared?: SharedValue<boolean>;
  readonly isSvg?: boolean;
  readonly mimeType?: string;
  readonly errorLabel?: string;
};

/**
 * Full-screen lightbox image powered by RNGH v3 native detector hooks and Reanimated
 * UI-thread worklets. Must be rendered inside a <GestureHandlerRootView> (including
 * inside <Modal> on Android).
 *
 * - Pinch: UI-thread focal-point zoom (1x..5x) with zero React re-renders during gestures
 *   and zero mid-gesture handler config rebuilds.
 * - Pan: 1-finger UI-thread pan enabled via SharedValue only after pinch/double-tap settles
 *   above 1x; immediately cancels when a second finger touches down (maxPointers: 1).
 * - Double-tap: animates 1x <-> 2.5x anchored at the tap coordinates.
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
  active,
  resetKey,
  zoomedShared,
  isSvg,
  mimeType,
  errorLabel,
}: ZoomableLightboxImageProps) {
  const pagerGesture = useContext(LightboxPagerGestureContext);
  const isSvgSource = Boolean(isSvg) || isSvgImageUri(uri, mimeType);
  const [fallbackUri, setFallbackUri] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ uri: string; width: number; height: number } | null>(null);
  const [loadState, setLoadState] = useState<{ uri: string; status: LoadStatus }>({
    uri,
    status: "loading",
  });

  const useExpoImage = isSvgSource || fallbackUri === uri;
  const status: LoadStatus = loadState.uri === uri ? loadState.status : "loading";

  const scale = useSharedValue<number>(LIGHTBOX_ZOOM_MIN);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const viewportW = useSharedValue(width);
  const viewportH = useSharedValue(height);
  const activeShared = useSharedValue(active);
  const panEnabled = useSharedValue(false);
  const pinching = useSharedValue(false);
  const pinchAnchor = useSharedValue<PinchAnchorState>(EMPTY_PINCH_ANCHOR);
  const panStartX = useSharedValue(0);
  const panStartY = useSharedValue(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches natural image dimensions to gate Android 100 MB decoded bitmap cap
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors viewport dimensions into UI-thread SharedValues and clamps pan on rotation/resize
  useEffect(() => {
    viewportW.set(width);
    viewportH.set(height);
    const curScale = scale.get();
    if (curScale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
      const clamped = clampPanOffsetWorklet(offsetX.get(), offsetY.get(), curScale, width, height);
      offsetX.set(clamped.offsetX);
      offsetY.set(clamped.offsetY);
    }
  }, [width, height, viewportW, viewportH, scale, offsetX, offsetY]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets UI-thread zoom transform when slide changes or deactivates
  useEffect(() => {
    activeShared.set(active);
    cancelAnimation(scale);
    cancelAnimation(offsetX);
    cancelAnimation(offsetY);
    scale.set(LIGHTBOX_ZOOM_MIN);
    offsetX.set(0);
    offsetY.set(0);
    panEnabled.set(false);
    pinching.set(false);
    pinchAnchor.set(EMPTY_PINCH_ANCHOR);
    if (active && zoomedShared) {
      zoomedShared.set(false);
    }
  }, [
    active,
    resetKey,
    uri,
    activeShared,
    scale,
    offsetX,
    offsetY,
    panEnabled,
    pinching,
    pinchAnchor,
    zoomedShared,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active Reanimated zoom animations on unmount
  useLayoutEffect(
    () => () => {
      cancelAnimation(scale);
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
    },
    [scale, offsetX, offsetY],
  );

  const hasKnownSize =
    naturalSize !== null
    && naturalSize.uri === uri
    && naturalSize.width > 0
    && naturalSize.height > 0;
  const fitsBitmapCap =
    hasKnownSize
    && naturalSize.width * naturalSize.height * 4 <= MAX_DECODED_BITMAP_BYTES;
  const resizeMethod = fitsBitmapCap ? "none" : "resize";

  const pinch = usePinchGesture({
    enabled: activeShared,
    simultaneousWith: pagerGesture,
    onActivate: (event) => {
      "worklet";
      if (!activeShared.value) return;
      cancelAnimation(scale);
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      pinching.set(true);
      if (zoomedShared) zoomedShared.set(true);
      pinchAnchor.set({
        active: true,
        startScale: scale.value,
        startOffsetX: offsetX.value,
        startOffsetY: offsetY.value,
        startFocalX: event.focalX,
        startFocalY: event.focalY,
        startEventScale: event.scale || 1,
        pointers: event.numberOfPointers,
      });
    },
    onUpdate: (event) => {
      "worklet";
      if (!activeShared.value) return;
      const anchor = pinchAnchor.value;
      if (!anchor.active || event.numberOfPointers !== anchor.pointers) {
        // Re-anchor cleanly if a finger is added/lifted or onActivate was skipped.
        pinchAnchor.set({
          active: true,
          startScale: scale.value,
          startOffsetX: offsetX.value,
          startOffsetY: offsetY.value,
          startFocalX: event.focalX,
          startFocalY: event.focalY,
          startEventScale: event.scale || 1,
          pointers: event.numberOfPointers,
        });
        return;
      }
      const scaleRatio = (event.scale || 1) / (anchor.startEventScale || 1);
      const nextScale = anchor.startScale * scaleRatio;
      const vw = viewportW.value;
      const vh = viewportH.value;
      const focalX = event.focalX - vw / 2;
      const focalY = event.focalY - vh / 2;
      const baseOffsetX = anchor.startOffsetX + (event.focalX - anchor.startFocalX);
      const baseOffsetY = anchor.startOffsetY + (event.focalY - anchor.startFocalY);
      const next = zoomAtPointWorklet(
        anchor.startScale,
        baseOffsetX,
        baseOffsetY,
        nextScale,
        focalX,
        focalY,
        vw,
        vh,
      );
      scale.set(next.scale);
      offsetX.set(next.offsetX);
      offsetY.set(next.offsetY);
    },
    onFinalize: () => {
      "worklet";
      pinching.set(false);
      pinchAnchor.set(EMPTY_PINCH_ANCHOR);
      if (scale.value <= LIGHTBOX_ZOOM_MIN + SNAP_TO_FIT_THRESHOLD) {
        scale.set(withTiming(LIGHTBOX_ZOOM_MIN, ZOOM_TIMING));
        offsetX.set(withTiming(0, ZOOM_TIMING));
        offsetY.set(withTiming(0, ZOOM_TIMING));
        panEnabled.set(false);
        if (zoomedShared) zoomedShared.set(false);
      } else {
        panEnabled.set(activeShared.value);
        if (zoomedShared) zoomedShared.set(true);
      }
    },
  });

  const pan = usePanGesture({
    enabled: panEnabled,
    minPointers: 1,
    maxPointers: 1,
    minDistance: 4,
    onActivate: () => {
      "worklet";
      if (!activeShared.value || pinching.value) return;
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      panStartX.set(offsetX.value);
      panStartY.set(offsetY.value);
    },
    onUpdate: (event) => {
      "worklet";
      if (
        !activeShared.value
        || pinching.value
        || scale.value <= LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON
      ) {
        return;
      }
      const clamped = clampPanOffsetWorklet(
        panStartX.value + event.translationX,
        panStartY.value + event.translationY,
        scale.value,
        viewportW.value,
        viewportH.value,
      );
      offsetX.set(clamped.offsetX);
      offsetY.set(clamped.offsetY);
    },
  });

  const doubleTap = useTapGesture({
    enabled: activeShared,
    numberOfTaps: 2,
    maxDuration: LIGHTBOX_DOUBLE_TAP_MS,
    maxDistance: LIGHTBOX_DOUBLE_TAP_DISTANCE,
    onDeactivate: (event) => {
      "worklet";
      if (event.canceled || !activeShared.value) return;
      const vw = viewportW.value;
      const vh = viewportH.value;
      const focalX = event.x - vw / 2;
      const focalY = event.y - vh / 2;
      const next = toggleZoomAtPointWorklet(
        scale.value,
        offsetX.value,
        offsetY.value,
        focalX,
        focalY,
        vw,
        vh,
      );
      const nextZoomed = next.scale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON;
      scale.set(withTiming(next.scale, ZOOM_TIMING));
      offsetX.set(withTiming(next.offsetX, ZOOM_TIMING));
      offsetY.set(withTiming(next.offsetY, ZOOM_TIMING));
      panEnabled.set(nextZoomed);
      if (zoomedShared) zoomedShared.set(nextZoomed);
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, doubleTap);

  const animatedImageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: offsetX.value },
      { translateY: offsetY.value },
      { scale: scale.value },
    ],
  }));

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
        <Animated.View
          style={[
            {
              width,
              height,
              alignItems: "center",
              justifyContent: "center",
            },
            animatedImageStyle,
          ]}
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
              }}
            />
          )}
        </Animated.View>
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
