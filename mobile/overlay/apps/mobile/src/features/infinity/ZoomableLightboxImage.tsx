import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import { Image, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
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

export type ZoomableLightboxImageProps = {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly width: number;
  readonly height: number;
  readonly zoom: LightboxZoomState;
  readonly active: boolean;
  readonly onZoomChange: (next: LightboxZoomState) => void;
};

/**
 * Full-screen lightbox image powered by native react-native-gesture-handler.
 * Must be rendered inside a <GestureHandlerRootView> (including inside <Modal> on Android).
 *
 * - Pinch: always enabled when active (1x..5x), focal-point zoom via shared zoomAtPoint.
 * - Pan: enabled only when zoomed (1 finger), clamped via shared clampPanOffset so at 1x
 *   horizontal swipes pass straight through to the gallery ScrollView.
 * - Double-tap: toggles 1x <-> 2.5x at tap coordinates via shared toggleZoomAtPoint.
 */
export function ZoomableLightboxImage({
  uri,
  accessibilityLabel,
  width,
  height,
  zoom,
  active,
  onZoomChange,
}: ZoomableLightboxImageProps) {
  const zoomed = isZoomed(zoom.scale);
  const pinchRef = useRef<PinchAnchor | null>(null);
  const panRef = useRef<PanAnchor | null>(null);
  const latestZoomRef = useRef<LightboxZoomState>(zoom);

  useEffect(() => {
    latestZoomRef.current = zoom;
  }, [zoom]);

  const getZoom = useEffectEvent(() => latestZoomRef.current);
  const getDims = useEffectEvent(() => ({ width, height }));
  const applyZoom = useEffectEvent((next: LightboxZoomState) => {
    latestZoomRef.current = next;
    onZoomChange(next);
  });

  const gesture = useMemo(() => {
    // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pinch is a gesture factory, not a React component.
    const pinch = Gesture.Pinch()
      .enabled(active)
      .runOnJS(true)
      .onStart((event) => {
        const cur = getZoom();
        pinchRef.current = {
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
        const anchor = pinchRef.current;
        if (!anchor) return;
        const dims = getDims();
        if (event.numberOfPointers !== anchor.pointers) {
          // A lifted or added finger jumps the focal point; re-anchor cleanly.
          const cur = getZoom();
          pinchRef.current = {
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
        const scaleRatio = (event.scale || 1) / (anchor.startEventScale || 1);
        const nextScale = anchor.startScale * scaleRatio;
        const focalX = event.focalX - dims.width / 2;
        const focalY = event.focalY - dims.height / 2;
        const baseState: LightboxZoomState = {
          scale: anchor.startScale,
          offsetX: anchor.startOffsetX + (event.focalX - anchor.startFocalX),
          offsetY: anchor.startOffsetY + (event.focalY - anchor.startFocalY),
        };
        applyZoom(
          zoomAtPoint(baseState, nextScale, {
            focalX,
            focalY,
            viewportWidth: dims.width,
            viewportHeight: dims.height,
          }),
        );
      })
      .onFinalize(() => {
        pinchRef.current = null;
      });

    // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pan is a gesture factory, not a React component.
    const pan = Gesture.Pan()
      .enabled(active && zoomed)
      .minPointers(1)
      .maxPointers(1)
      .minDistance(4)
      .runOnJS(true)
      .onStart(() => {
        const cur = getZoom();
        panRef.current = {
          startOffsetX: cur.offsetX,
          startOffsetY: cur.offsetY,
        };
      })
      .onUpdate((event) => {
        const anchor = panRef.current;
        if (!anchor || pinchRef.current) return;
        const cur = getZoom();
        if (!isZoomed(cur.scale)) return;
        const dims = getDims();
        const clamped = clampPanOffset(
          anchor.startOffsetX + event.translationX,
          anchor.startOffsetY + event.translationY,
          cur.scale,
          dims.width,
          dims.height,
        );
        applyZoom({
          scale: cur.scale,
          offsetX: clamped.offsetX,
          offsetY: clamped.offsetY,
        });
      })
      .onFinalize(() => {
        panRef.current = null;
      });

    // oxlint-disable-next-line react/capitalized-calls -- Gesture.Tap is a gesture factory, not a React component.
    const doubleTap = Gesture.Tap()
      .enabled(active)
      .numberOfTaps(2)
      .maxDuration(LIGHTBOX_DOUBLE_TAP_MS)
      .runOnJS(true)
      .onEnd((event, success) => {
        if (!success) return;
        const dims = getDims();
        const focalX = event.x - dims.width / 2;
        const focalY = event.y - dims.height / 2;
        applyZoom(
          toggleZoomAtPoint(getZoom(), {
            focalX,
            focalY,
            viewportWidth: dims.width,
            viewportHeight: dims.height,
          }),
        );
      });

    return Gesture.Simultaneous(doubleTap, Gesture.Simultaneous(pinch, pan));
  }, [active, zoomed]);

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
        <Image
          resizeMode="contain"
          source={{ uri }}
          style={{
            width,
            height,
            transform: active
              ? [
                  { translateX: zoom.offsetX },
                  { translateY: zoom.offsetY },
                  { scale: zoom.scale },
                ]
              : undefined,
          }}
        />
      </View>
    </GestureDetector>
  );
}
