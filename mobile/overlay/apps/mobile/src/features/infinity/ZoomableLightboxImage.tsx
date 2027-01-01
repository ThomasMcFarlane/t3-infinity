import { Image as ExpoImage } from "expo-image";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { ActivityIndicator, Image, Text, View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  useManualGesture,
  type GestureTouchEvent,
} from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import {
  LIGHTBOX_ZOOM_MIN,
  ZOOM_EPSILON,
  clampPanOffsetWorklet,
  clampZoomScaleWorklet,
  createInitialLightboxGestureState,
  resolveGalleryPagerSwipeWorklet,
  stepLightboxTouchesCancel,
  stepLightboxTouchesDown,
  stepLightboxTouchesMove,
  stepLightboxTouchesUp,
  toggleZoomAtPointWorklet,
  zoomAtPointWorklet,
  type LightboxGestureContext,
  type LightboxGestureState,
  type LightboxGestureStepResult,
  type StateManagerCommand,
} from "./lightboxGestureMachine";

export {
  clampPanOffsetWorklet,
  clampZoomScaleWorklet,
  resolveGalleryPagerSwipeWorklet,
  toggleZoomAtPointWorklet,
  zoomAtPointWorklet,
};

const MAX_DECODED_BITMAP_BYTES = 100 * 1024 * 1024;
const ZOOM_TIMING = { duration: 180, reduceMotion: ReduceMotion.System };
const PAGER_SNAP_TIMING = { duration: 160, reduceMotion: ReduceMotion.System };

type LoadStatus = "loading" | "loaded" | "error";

type LightboxPagerContextValue = {
  readonly scale: SharedValue<number>;
  readonly offsetX: SharedValue<number>;
  readonly offsetY: SharedValue<number>;
  readonly activeIndex: SharedValue<number>;
};

const LightboxPagerContext = createContext<LightboxPagerContextValue | null>(null);
const LightboxSlideIndexContext = createContext<number | null>(null);

export function isSvgImageUri(uri: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().includes("svg")) return true;
  const lower = uri.toLowerCase();
  if (lower.startsWith("data:image/svg+xml")) return true;
  const pathOnly = lower.split(/[?#]/, 1)[0] ?? "";
  return pathOnly.endsWith(".svg");
}

function applyStateManagerCommandWorklet(handlerTag: number, command: StateManagerCommand): void {
  "worklet";
  if (command === "none" || !Number.isFinite(handlerTag)) return;
  if (command === "activate") {
    GestureStateManager.activate(handlerTag);
  } else if (command === "deactivate") {
    GestureStateManager.deactivate(handlerTag);
  } else if (command === "fail") {
    GestureStateManager.fail(handlerTag);
  }
}

type UseLightboxMultiTouchGestureParams = {
  readonly scale: SharedValue<number>;
  readonly offsetX: SharedValue<number>;
  readonly offsetY: SharedValue<number>;
  readonly viewportW: SharedValue<number>;
  readonly viewportH: SharedValue<number>;
  readonly enabledShared: SharedValue<boolean>;
  readonly canSwipeShared: SharedValue<boolean>;
  readonly countShared: SharedValue<number>;
  readonly activeIndexShared: SharedValue<number>;
  readonly trackIndex: SharedValue<number>;
  readonly gestureState: SharedValue<LightboxGestureState>;
  readonly zoomedShared?: SharedValue<boolean>;
  readonly onCommitIndex?: (nextIndex: number) => void;
};

/**
 * Single-detector multi-touch gesture hook backed by RNGH v3 `useManualGesture`.
 * All pinch, pan, gallery swipe, and double-tap logic runs on the Reanimated UI
 * thread with zero config rebuilds during active interactions.
 */
function useLightboxMultiTouchGesture({
  scale,
  offsetX,
  offsetY,
  viewportW,
  viewportH,
  enabledShared,
  canSwipeShared,
  countShared,
  activeIndexShared,
  trackIndex,
  gestureState,
  zoomedShared,
  onCommitIndex,
}: UseLightboxMultiTouchGestureParams) {
  const [commitHolder] = useState<{ call: ((nextIndex: number) => void) | undefined }>(() => ({
    call: onCommitIndex,
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps stable JS commit callback reference without rebuilding RNGH gesture config
  useEffect(() => {
    commitHolder.call = onCommitIndex;
  }, [commitHolder, onCommitIndex]);

  const dispatchCommitIndex = useMemo(
    () => (nextIndex: number) => {
      commitHolder.call?.(nextIndex);
    },
    [commitHolder],
  );

  const manualConfig = useMemo(() => {
    const readContext = (): LightboxGestureContext => {
      "worklet";
      return {
        viewportWidth: viewportW.value,
        viewportHeight: viewportH.value,
        scale: scale.value,
        offsetX: offsetX.value,
        offsetY: offsetY.value,
        enabled: enabledShared.value,
        canSwipe: canSwipeShared.value,
        activeIndex: activeIndexShared.value,
        count: countShared.value,
      };
    };

    const applyResult = (handlerTag: number, res: LightboxGestureStepResult) => {
      "worklet";
      gestureState.set(res.state);
      if (res.cancelTransformAnimations) {
        cancelAnimation(scale);
        cancelAnimation(offsetX);
        cancelAnimation(offsetY);
      }
      if (res.cancelTrackAnimation) {
        cancelAnimation(trackIndex);
      }
      if (res.setTransform) {
        scale.set(res.scale);
        offsetX.set(res.offsetX);
        offsetY.set(res.offsetY);
      } else if (res.animateTransform) {
        scale.set(withTiming(res.targetScale, ZOOM_TIMING));
        offsetX.set(withTiming(res.targetOffsetX, ZOOM_TIMING));
        offsetY.set(withTiming(res.targetOffsetY, ZOOM_TIMING));
      }
      if (res.commitIndex !== null) {
        // Reset zoom cleanly on the UI thread before committing the new slide.
        cancelAnimation(scale);
        cancelAnimation(offsetX);
        cancelAnimation(offsetY);
        scale.set(LIGHTBOX_ZOOM_MIN);
        offsetX.set(0);
        offsetY.set(0);
        activeIndexShared.set(res.commitIndex);
        trackIndex.set(withTiming(res.commitIndex, PAGER_SNAP_TIMING));
        if (zoomedShared) zoomedShared.set(false);
        runOnJS(dispatchCommitIndex)(res.commitIndex);
      } else if (res.setTrackIndex) {
        trackIndex.set(res.trackIndex);
      } else if (res.animateTrackIndex) {
        trackIndex.set(withTiming(res.targetTrackIndex, PAGER_SNAP_TIMING));
      }
      if (res.zoomedFlag !== null && zoomedShared) {
        zoomedShared.set(res.zoomedFlag);
      }
      applyStateManagerCommandWorklet(handlerTag, res.stateManagerCommand);
    };

    return {
      shouldCancelWhenOutside: false,
      onTouchesDown: (event: GestureTouchEvent) => {
        "worklet";
        const res = stepLightboxTouchesDown(
          gestureState.value,
          event.allTouches,
          readContext(),
          Date.now(),
        );
        applyResult(event.handlerTag, res);
      },
      onTouchesMove: (event: GestureTouchEvent) => {
        "worklet";
        const res = stepLightboxTouchesMove(
          gestureState.value,
          event.allTouches,
          readContext(),
          Date.now(),
        );
        applyResult(event.handlerTag, res);
      },
      onTouchesUp: (event: GestureTouchEvent) => {
        "worklet";
        const res = stepLightboxTouchesUp(
          gestureState.value,
          event.allTouches,
          event.changedTouches,
          readContext(),
          Date.now(),
        );
        applyResult(event.handlerTag, res);
      },
      onTouchesCancel: (event: GestureTouchEvent) => {
        "worklet";
        const res = stepLightboxTouchesCancel(gestureState.value, readContext());
        applyResult(event.handlerTag, res);
      },
    };
  }, [
    scale,
    offsetX,
    offsetY,
    viewportW,
    viewportH,
    enabledShared,
    canSwipeShared,
    countShared,
    activeIndexShared,
    trackIndex,
    gestureState,
    zoomedShared,
    dispatchCommitIndex,
  ]);

  return useManualGesture(manualConfig);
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
 * Single-detector UI-thread gallery pager + zoom controller for multi-image lightboxes.
 *
 * Mounts ONE `GestureDetector` (`useManualGesture`) across the entire untransformed
 * `width x height` viewport so:
 * - There are zero nested `GestureDetector`s and zero cross-detector cancellation races.
 * - Both simultaneous and staggered two-finger pinches activate on frame 1 even if
 *   finger 1 already drifted horizontally into a swipe.
 * - Active slide zoom/pan transforms read the pager's SharedValues directly on the UI
 *   thread with zero React re-renders.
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

  const scale = useSharedValue<number>(LIGHTBOX_ZOOM_MIN);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const trackIndex = useSharedValue(safeIndex);
  const countShared = useSharedValue(count);
  const activeIndexShared = useSharedValue(safeIndex);
  const viewportW = useSharedValue(width);
  const viewportH = useSharedValue(height);
  const enabledShared = useSharedValue(true);
  const canSwipeShared = useSharedValue(enabled && count > 1);
  const gestureState = useSharedValue<LightboxGestureState>(createInitialLightboxGestureState());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors pager geometry into UI-thread SharedValues and resets zoom on external slide changes
  useEffect(() => {
    const indexChangedExternally = activeIndexShared.value !== safeIndex;
    countShared.set(count);
    activeIndexShared.set(safeIndex);
    viewportW.set(width);
    viewportH.set(height);
    enabledShared.set(true);
    canSwipeShared.set(enabled && count > 1);

    if (indexChangedExternally) {
      cancelAnimation(trackIndex);
      cancelAnimation(scale);
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      trackIndex.set(safeIndex);
      scale.set(LIGHTBOX_ZOOM_MIN);
      offsetX.set(0);
      offsetY.set(0);
      gestureState.set(createInitialLightboxGestureState());
      if (zoomedShared) zoomedShared.set(false);
    } else {
      const curScale = scale.get();
      if (curScale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
        const clamped = clampPanOffsetWorklet(
          offsetX.get(),
          offsetY.get(),
          curScale,
          width,
          height,
        );
        offsetX.set(clamped.offsetX);
        offsetY.set(clamped.offsetY);
      }
    }

    if (retainedIndex !== safeIndex) {
      setRetainedIndex(safeIndex);
    }
  }, [
    count,
    safeIndex,
    width,
    height,
    enabled,
    retainedIndex,
    countShared,
    activeIndexShared,
    viewportW,
    viewportH,
    enabledShared,
    canSwipeShared,
    trackIndex,
    scale,
    offsetX,
    offsetY,
    gestureState,
    zoomedShared,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active UI-thread animations on unmount
  useLayoutEffect(
    () => () => {
      cancelAnimation(trackIndex);
      cancelAnimation(scale);
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
    },
    [trackIndex, scale, offsetX, offsetY],
  );

  const pagerGesture = useLightboxMultiTouchGesture({
    scale,
    offsetX,
    offsetY,
    viewportW,
    viewportH,
    enabledShared,
    canSwipeShared,
    countShared,
    activeIndexShared,
    trackIndex,
    gestureState,
    zoomedShared,
    onCommitIndex: onIndexChange,
  });

  const pagerContextValue = useMemo<LightboxPagerContextValue>(
    () => ({
      scale,
      offsetX,
      offsetY,
      activeIndex: activeIndexShared,
    }),
    [scale, offsetX, offsetY, activeIndexShared],
  );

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
    <LightboxPagerContext value={pagerContextValue}>
      <GestureDetector gesture={pagerGesture}>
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
                <LightboxSlideIndexContext key={slideKey} value={idx}>
                  <View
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
                </LightboxSlideIndexContext>
              );
            })}
          </Animated.View>
        </View>
      </GestureDetector>
    </LightboxPagerContext>
  );
}

export type ZoomableLightboxImageProps = {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly width: number;
  readonly height: number;
  readonly active: boolean;
  readonly contentPaddingHorizontal?: number;
  readonly resetKey?: string | number;
  readonly zoomedShared?: SharedValue<boolean>;
  readonly isSvg?: boolean;
  readonly mimeType?: string;
  readonly errorLabel?: string;
};

type ZoomableImageVisualProps = {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly width: number;
  readonly height: number;
  readonly contentPaddingHorizontal: number;
  readonly errorLabel?: string;
  readonly isSvg?: boolean;
  readonly mimeType?: string;
  readonly animatedImageStyle: ReturnType<typeof useAnimatedStyle>;
};

function ZoomableImageVisual({
  uri,
  accessibilityLabel,
  width,
  height,
  contentPaddingHorizontal,
  errorLabel,
  isSvg,
  mimeType,
  animatedImageStyle,
}: ZoomableImageVisualProps) {
  const isSvgSource = Boolean(isSvg) || isSvgImageUri(uri, mimeType);
  const [fallbackUri, setFallbackUri] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{
    uri: string;
    width: number;
    height: number;
  } | null>(null);
  const [loadState, setLoadState] = useState<{ uri: string; status: LoadStatus }>({
    uri,
    status: "loading",
  });

  const useExpoImage = isSvgSource || fallbackUri === uri;
  const status: LoadStatus = loadState.uri === uri ? loadState.status : "loading";
  const imageWidth = Math.max(1, width - Math.max(0, contentPaddingHorizontal) * 2);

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

  const hasKnownSize =
    naturalSize !== null &&
    naturalSize.uri === uri &&
    naturalSize.width > 0 &&
    naturalSize.height > 0;
  const fitsBitmapCap =
    hasKnownSize && naturalSize.width * naturalSize.height * 4 <= MAX_DECODED_BITMAP_BYTES;
  const resizeMethod = fitsBitmapCap ? "none" : "resize";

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
            width: imageWidth,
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
              width: imageWidth,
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
              width: imageWidth,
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
  );
}

function PagerManagedZoomableLightboxImage({
  pagerContext,
  slideIndex,
  props,
}: {
  readonly pagerContext: LightboxPagerContextValue;
  readonly slideIndex: number | null;
  readonly props: ZoomableLightboxImageProps;
}) {
  const activeShared = useSharedValue(props.active);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fallback active flag if slide index context is absent
  useEffect(() => {
    activeShared.set(props.active);
  }, [props.active, activeShared]);

  const animatedImageStyle = useAnimatedStyle(() => {
    const isSlideActive =
      slideIndex !== null ? pagerContext.activeIndex.value === slideIndex : activeShared.value;
    if (!isSlideActive) {
      return {
        transform: [{ translateX: 0 }, { translateY: 0 }, { scale: LIGHTBOX_ZOOM_MIN }],
      };
    }
    return {
      transform: [
        { translateX: pagerContext.offsetX.value },
        { translateY: pagerContext.offsetY.value },
        { scale: pagerContext.scale.value },
      ],
    };
  });

  return (
    <ZoomableImageVisual
      uri={props.uri}
      accessibilityLabel={props.accessibilityLabel}
      width={props.width}
      height={props.height}
      contentPaddingHorizontal={props.contentPaddingHorizontal ?? 0}
      errorLabel={props.errorLabel}
      isSvg={props.isSvg}
      mimeType={props.mimeType}
      animatedImageStyle={animatedImageStyle}
    />
  );
}

function StandaloneZoomableLightboxImage(props: ZoomableLightboxImageProps) {
  const scale = useSharedValue<number>(LIGHTBOX_ZOOM_MIN);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const viewportW = useSharedValue(props.width);
  const viewportH = useSharedValue(props.height);
  const enabledShared = useSharedValue(props.active);
  const canSwipeShared = useSharedValue(false);
  const countShared = useSharedValue(1);
  const activeIndexShared = useSharedValue(0);
  const trackIndex = useSharedValue(0);
  const gestureState = useSharedValue<LightboxGestureState>(createInitialLightboxGestureState());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors viewport dimensions into UI-thread SharedValues and clamps pan on rotation/resize
  useEffect(() => {
    viewportW.set(props.width);
    viewportH.set(props.height);
    const curScale = scale.get();
    if (curScale > LIGHTBOX_ZOOM_MIN + ZOOM_EPSILON) {
      const clamped = clampPanOffsetWorklet(
        offsetX.get(),
        offsetY.get(),
        curScale,
        props.width,
        props.height,
      );
      offsetX.set(clamped.offsetX);
      offsetY.set(clamped.offsetY);
    }
  }, [props.width, props.height, viewportW, viewportH, scale, offsetX, offsetY]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets UI-thread zoom transform when slide changes or deactivates
  useEffect(() => {
    enabledShared.set(props.active);
    cancelAnimation(scale);
    cancelAnimation(offsetX);
    cancelAnimation(offsetY);
    scale.set(LIGHTBOX_ZOOM_MIN);
    offsetX.set(0);
    offsetY.set(0);
    gestureState.set(createInitialLightboxGestureState());
    if (props.active && props.zoomedShared) {
      props.zoomedShared.set(false);
    }
  }, [
    props.active,
    props.resetKey,
    props.uri,
    enabledShared,
    scale,
    offsetX,
    offsetY,
    gestureState,
    props.zoomedShared,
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

  const manualGesture = useLightboxMultiTouchGesture({
    scale,
    offsetX,
    offsetY,
    viewportW,
    viewportH,
    enabledShared,
    canSwipeShared,
    countShared,
    activeIndexShared,
    trackIndex,
    gestureState,
    zoomedShared: props.zoomedShared,
  });

  const animatedImageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: offsetX.value },
      { translateY: offsetY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={manualGesture}>
      <ZoomableImageVisual
        uri={props.uri}
        accessibilityLabel={props.accessibilityLabel}
        width={props.width}
        height={props.height}
        contentPaddingHorizontal={props.contentPaddingHorizontal ?? 0}
        errorLabel={props.errorLabel}
        isSvg={props.isSvg}
        mimeType={props.mimeType}
        animatedImageStyle={animatedImageStyle}
      />
    </GestureDetector>
  );
}

/**
 * Full-screen lightbox image powered by RNGH v3 `useManualGesture` raw multi-touch
 * events and Reanimated UI-thread worklets. Must be rendered inside a
 * `<GestureHandlerRootView>` (including inside `<Modal>` on Android).
 *
 * - Inside `LightboxGalleryPager`: consumes the pager's UI-thread SharedValues directly
 *   with zero nested `GestureDetector`s.
 * - Standalone (single image): mounts a single `GestureDetector` covering the full
 *   `width x height` untransformed stage.
 * - Pinch: instant frame-1 focal-point zoom (1x..5x) for both simultaneous and staggered
 *   two-finger touches, with zero Android `ScaleGestureDetector` slop deadzone.
 * - Pan: 1-finger UI-thread pan while zoomed (`scale > 1`), with seamless 2->1 finger
 *   handoff.
 * - Double-tap: animates 1x <-> 2.5x anchored at the tap coordinates.
 * - SVG URIs, `Image.getSize` failures, and RN `Image` `onError` fall back once to
 *   `expo-image` before showing the error state.
 * - `resizeMethod="none"` is used only when natural decoded bitmap size fits within
 *   Android's 100 MB cap; otherwise defaults to `"resize"`.
 */
export function ZoomableLightboxImage(props: ZoomableLightboxImageProps) {
  const pagerContext = useContext(LightboxPagerContext);
  const slideIndex = useContext(LightboxSlideIndexContext);

  if (pagerContext !== null) {
    return (
      <PagerManagedZoomableLightboxImage
        pagerContext={pagerContext}
        slideIndex={slideIndex}
        props={props}
      />
    );
  }

  return <StandaloneZoomableLightboxImage {...props} />;
}
