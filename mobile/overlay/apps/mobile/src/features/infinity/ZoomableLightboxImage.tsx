import { Image as ExpoImage } from "expo-image";
import { useLayoutEffect, useMemo, useState } from "react";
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

export type LightboxScrollGesture = ReturnType<typeof Gesture.Native>;

type ControllerInput = {
  zoom: LightboxZoomState;
  width: number;
  height: number;
  active: boolean;
  onZoomChange: (next: LightboxZoomState) => void;
};

type LoadStatus = "loading" | "loaded" | "error";

export function isSvgImageUri(uri: string): boolean {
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
    buildGesture(
      active: boolean,
      zoomed: boolean,
      scrollGesture?: LightboxScrollGesture,
    ) {
      // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pinch is a gesture factory, not a React component.
      let pinch = Gesture.Pinch()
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
      let pan = Gesture.Pan()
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

      if (scrollGesture) {
        pinch = pinch.blocksExternalGesture(scrollGesture);
        pan = pan.blocksExternalGesture(scrollGesture);
      }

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

export type ZoomableLightboxImageProps = {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly width: number;
  readonly height: number;
  readonly zoom: LightboxZoomState;
  readonly active: boolean;
  readonly isSvg?: boolean;
  readonly errorLabel?: string;
  readonly scrollGesture?: LightboxScrollGesture;
  readonly onZoomChange: (next: LightboxZoomState) => void;
};

/**
 * Full-screen lightbox image powered by native react-native-gesture-handler.
 * Must be rendered inside a <GestureHandlerRootView> (including inside <Modal> on Android).
 *
 * - Pinch: always enabled when active (1x..5x), focal-point zoom via shared zoomAtPoint.
 *   Blocks the surrounding RNGH ScrollView (when present) so horizontal/diagonal pinches win.
 * - Pan: enabled only when zoomed (1 finger), clamped via shared clampPanOffset so at 1x
 *   horizontal swipes pass straight through to the gallery ScrollView.
 * - Double-tap: toggles 1x <-> 2.5x at tap coordinates via shared toggleZoomAtPoint.
 * - SVG URIs render through expo-image so vector previews do not go blank on Android.
 */
export function ZoomableLightboxImage({
  uri,
  accessibilityLabel,
  width,
  height,
  zoom,
  active,
  isSvg,
  errorLabel,
  scrollGesture,
  onZoomChange,
}: ZoomableLightboxImageProps) {
  const zoomed = isZoomed(zoom.scale);
  const useExpoImage = Boolean(isSvg) || isSvgImageUri(uri);
  const [loadState, setLoadState] = useState<{ uri: string; status: LoadStatus }>({
    uri,
    status: "loading",
  });
  const status: LoadStatus = loadState.uri === uri ? loadState.status : "loading";

  const [controller] = useState(() =>
    createZoomableGestureController({ zoom, width, height, active, onZoomChange }),
  );
  useLayoutEffect(() => {
    controller.sync({ zoom, width, height, active, onZoomChange });
  });

  const gesture = useMemo(
    () => controller.buildGesture(active, zoomed, scrollGesture),
    [controller, active, zoomed, scrollGesture],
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
            resizeMethod="none"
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
