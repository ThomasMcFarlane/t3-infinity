import { File, Paths } from "expo-file-system";
import { VideoView, useVideoPlayer } from "expo-video";
import { type ComponentRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import {
  LIGHTBOX_ZOOM_MAX,
  LIGHTBOX_ZOOM_MIN,
  clampPanOffset,
  createInitialZoomState,
  formatZoomPercent,
  getTouchDistance,
  getTouchMidpoint,
  isDoubleTap,
  isZoomed,
  stepZoomScale,
  toggleZoomAtPoint,
  zoomAtPoint,
  type LightboxTapRecord,
  type LightboxZoomState,
} from "./lightbox-zoom.mjs";
import {
  collectAuthorizedMediaEntries,
  collectOrderedPromptMediaItems,
  extractPromptAudioMedia,
  type Question,
  type Media,
} from "./momento-api-client.mjs";
import { InlineAudioPlayer } from "./InlineAudioPlayer";
import { getPillCopy } from "./pillI18n";
import { client } from "./useMomento";

export type ImageMeta = {
  itemKey?: string;
  url: string;
  label: string;
  caption: string;
  alt: string;
};

export type ResolvedImageItem = ImageMeta & {
  uri: string | null | undefined;
  retry: () => void;
};

function Clip({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return (
    <View className="min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40">
      <VideoView player={player} nativeControls style={{ width: "100%", aspectRatio: 16 / 9 }} />
    </View>
  );
}

export function useCachedAttachmentUri(url: string, kind: Media["kind"], retryKey: number) {
  const isDirectDataImage = kind === "image" && /^data:image\//i.test(url);
  const [uri, setUri] = useState<string | null | undefined>(isDirectDataImage ? url : undefined);
  useEffect(() => {
    if (isDirectDataImage) {
      setUri(url);
      return;
    }
    const controller = new AbortController();
    let file: File | undefined;
    const reader = new FileReader();
    const fail = () => {
      if (!controller.signal.aborted) setUri(null);
    };
    setUri(undefined);
    reader.onerror = fail;
    void client
      .fetchAttachmentBlob(url, { kind, signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) return fail();
        reader.onload = () => {
          if (controller.signal.aborted || !(reader.result instanceof ArrayBuffer)) return fail();
          try {
            const subtype = blob.type.split("/")[1] || "bin";
            file = new File(Paths.cache, uuidv4() + "." + subtype);
            file.write(new Uint8Array(reader.result));
            setUri(file.uri);
          } catch {
            fail();
          }
        };
        reader.readAsArrayBuffer(blob);
      })
      .catch(fail);
    return () => {
      controller.abort();
      reader.abort();
      if (file?.exists) file.delete();
    };
  }, [isDirectDataImage, kind, url, retryKey]);
  return uri;
}

// Native players take file URLs. The shared client alone handles authentication and MIME checks.
function Attachment({
  url,
  kind,
  pillCopy,
}: Media & { pillCopy: ReturnType<typeof getPillCopy> }) {
  const [retryKey, setRetryKey] = useState(0);
  const uri = useCachedAttachmentUri(url, kind, retryKey);
  if (!uri) {
    return (
      <View className="min-w-0 flex-row items-center justify-between gap-2 rounded-xl border border-input-border/60 bg-subtle/40 px-3 py-2">
        <AppText className="min-w-0 shrink text-xs text-foreground-muted">
          {uri === null ? pillCopy.previewUnavailable : pillCopy.previewLoading}
        </AppText>
        {uri === null && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={pillCopy.galleryRetry}
            onPress={() => setRetryKey((k) => k + 1)}
            className="shrink-0 rounded-lg border border-input-border/70 bg-card px-2 py-1 active:opacity-75"
          >
            <AppText className="text-xs font-t3-medium text-foreground">
              {pillCopy.galleryRetry}
            </AppText>
          </Pressable>
        )}
      </View>
    );
  }
  return <Clip uri={uri} />;
}

function ImageGalleryItem({
  meta,
  index,
  total,
  isStrip,
  pillCopy,
  onRegisterResolved,
  onOpenLightbox,
}: {
  meta: ImageMeta;
  index: number;
  total: number;
  isStrip: boolean;
  pillCopy: ReturnType<typeof getPillCopy>;
  onRegisterResolved: (url: string, item: ResolvedImageItem) => void;
  onOpenLightbox: (url: string) => void;
}) {
  const [retryKey, setRetryKey] = useState(0);
  const [ratio, setRatio] = useState<number>(16 / 9);
  const uri = useCachedAttachmentUri(meta.url, "image", retryKey);
  const retry = useCallback(() => setRetryKey((k) => k + 1), []);

  const itemKey = meta.itemKey ?? meta.url;
  useEffect(() => {
    onRegisterResolved(itemKey, { ...meta, itemKey, uri, retry });
  }, [itemKey, meta, uri, retry, onRegisterResolved]);

  useEffect(() => {
    if (!uri || isStrip) return;
    let active = true;
    Image.getSize(
      uri,
      (w, h) => {
        if (!active || !w || !h) return;
        const natural = w / h;
        if (Number.isFinite(natural) && natural > 0) {
          setRatio(Math.max(0.56, Math.min(2.2, natural)));
        }
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [uri, isStrip]);

  const displayCaption = meta.label || meta.caption;

  if (!uri) {
    return (
      <View
        className={`min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40 ${
          isStrip ? "w-[132px] shrink-0" : "w-full"
        }`}
      >
        <View className={`items-center justify-center gap-1.5 px-2.5 ${isStrip ? "h-[86px]" : "py-4"}`}>
          <AppText className="text-center text-xs text-foreground-muted" numberOfLines={2}>
            {uri === null ? pillCopy.galleryUnavailable : pillCopy.galleryLoading}
          </AppText>
          {uri === null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pillCopy.galleryRetry}
              onPress={retry}
              className="rounded-lg border border-input-border/70 bg-card px-2.5 py-1 active:opacity-75"
            >
              <AppText className="text-[11px] font-t3-medium text-foreground">
                {pillCopy.galleryRetry}
              </AppText>
            </Pressable>
          )}
        </View>
        {!!displayCaption && (
          <AppText className="px-2 pb-1.5 text-[11px] text-foreground-muted" numberOfLines={isStrip ? 1 : 2}>
            {displayCaption}
          </AppText>
        )}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={pillCopy.galleryOpenAria(index + 1, total, displayCaption || meta.alt)}
      onPress={() => onOpenLightbox(itemKey)}
      className={`min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40 active:opacity-80 ${
        isStrip ? "w-[132px] shrink-0" : "w-full"
      }`}
    >
      <Image
        resizeMode={isStrip ? "cover" : "contain"}
        source={{ uri }}
        onLoad={
          isStrip
            ? undefined
            : (event) => {
                const source = event.nativeEvent?.source;
                if (source?.width && source?.height) {
                  const natural = source.width / source.height;
                  if (Number.isFinite(natural) && natural > 0) {
                    setRatio(Math.max(0.56, Math.min(2.2, natural)));
                  }
                }
              }
        }
        style={
          isStrip
            ? { width: 132, height: 86 }
            : { width: "100%", aspectRatio: ratio, maxHeight: 340 }
        }
      />
      {!!displayCaption && (
        <AppText className="px-2 py-1 text-[11px] text-foreground-muted" numberOfLines={isStrip ? 1 : 2}>
          {displayCaption}
        </AppText>
      )}
    </Pressable>
  );
}

function getLightboxItemKey(item: ResolvedImageItem): string {
  return item.itemKey ?? item.url;
}

type LightboxPanHandlers = Parameters<typeof PanResponder.create>[0];

function createLightboxPan(handlers: LightboxPanHandlers) {
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: (evt, gs) => handlers.onStartShouldSetPanResponder?.(evt, gs) ?? false,
    onStartShouldSetPanResponderCapture: (evt, gs) => handlers.onStartShouldSetPanResponderCapture?.(evt, gs) ?? false,
    onMoveShouldSetPanResponder: (evt, gs) => handlers.onMoveShouldSetPanResponder?.(evt, gs) ?? false,
    onMoveShouldSetPanResponderCapture: (evt, gs) => handlers.onMoveShouldSetPanResponderCapture?.(evt, gs) ?? false,
    onPanResponderTerminationRequest: (evt, gs) => handlers.onPanResponderTerminationRequest?.(evt, gs) ?? true,
    onPanResponderGrant: (evt, gs) => handlers.onPanResponderGrant?.(evt, gs),
    onPanResponderMove: (evt, gs) => handlers.onPanResponderMove?.(evt, gs),
    onPanResponderRelease: (evt, gs) => handlers.onPanResponderRelease?.(evt, gs),
    onPanResponderTerminate: (evt, gs) => handlers.onPanResponderTerminate?.(evt, gs),
  });
  return {
    responder,
    update(next: LightboxPanHandlers) {
      handlers = next;
    },
  };
}

function useLightboxPan(handlers: LightboxPanHandlers) {
  const [pan] = useState(() => createLightboxPan(handlers));
  useLayoutEffect(() => {
    pan.update(handlers);
  });
  return pan.responder.panHandlers;
}

export function ImageGalleryLightbox({
  items,
  initialUrl,
  initialKey,
  pillCopy,
  onClose,
}: {
  items: ResolvedImageItem[];
  initialUrl?: string;
  initialKey?: string;
  pillCopy: ReturnType<typeof getPillCopy>;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const topInset = Math.max(
    insets.top,
    Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0,
  );
  const bottomInset = insets.bottom;
  const { width, height } = useWindowDimensions();
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const resolvedInitialKey = initialKey ?? initialUrl ?? "";
  const [activeKey, setActiveKey] = useState(resolvedInitialKey);
  const [fallbackIndex, setFallbackIndex] = useState(() => {
    const idx = items.findIndex((it) => getLightboxItemKey(it) === resolvedInitialKey);
    return idx >= 0 ? idx : 0;
  });
  const matchedIndex = activeKey ? items.findIndex((it) => getLightboxItemKey(it) === activeKey) : -1;
  const safeIndex = matchedIndex >= 0
    ? matchedIndex
    : Math.max(0, Math.min(items.length - 1, fallbackIndex));
  const current = items[safeIndex];
  const hasMultiple = items.length > 1;
  const lastScrolledIndexRef = useRef<number>(-1);
  const [zoom, setZoom] = useState<LightboxZoomState>(() => createInitialZoomState());
  const zoomRef = useRef<LightboxZoomState>(zoom);
  const lastTapRef = useRef<LightboxTapRecord | null>(null);
  const gestureRef = useRef<{
    mode: "none" | "pan" | "pinch";
    startScale: number;
    startOffsetX: number;
    startOffsetY: number;
    startDist: number;
    startMidX: number;
    startMidY: number;
    startPageX: number;
    startPageY: number;
    moved: boolean;
  }>({
    mode: "none",
    startScale: LIGHTBOX_ZOOM_MIN,
    startOffsetX: 0,
    startOffsetY: 0,
    startDist: 0,
    startMidX: 0,
    startMidY: 0,
    startPageX: 0,
    startPageY: 0,
    moved: false,
  });

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const stageHeight = Math.max(200, height - topInset - bottomInset - 140);
  const zoomed = isZoomed(zoom.scale);

  const applyZoom = useCallback((next: LightboxZoomState) => {
    zoomRef.current = next;
    setZoom(next);
  }, []);

  const resetZoom = useCallback(() => {
    applyZoom(createInitialZoomState());
  }, [applyZoom]);

  const handleClose = useCallback(() => {
    resetZoom();
    onClose();
  }, [resetZoom, onClose]);

  const handleZoomStep = useCallback(
    (direction: number) => {
      const cur = zoomRef.current;
      const nextScale = stepZoomScale(cur.scale, direction);
      applyZoom(
        zoomAtPoint(cur, nextScale, {
          viewportWidth: width,
          viewportHeight: stageHeight,
        }),
      );
    },
    [applyZoom, width, stageHeight],
  );

  const panHandlers = useLightboxPan({
        onStartShouldSetPanResponder: (evt) => {
          const touches = evt.nativeEvent?.touches ?? [];
          return touches.length >= 2 || isZoomed(zoomRef.current.scale);
        },
        onStartShouldSetPanResponderCapture: (evt) => {
          const touches = evt.nativeEvent?.touches ?? [];
          return touches.length >= 2;
        },
        onMoveShouldSetPanResponder: (evt, gs) => {
          const touches = evt.nativeEvent?.touches ?? [];
          if (touches.length >= 2) return true;
          return isZoomed(zoomRef.current.scale) && (Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4);
        },
        onMoveShouldSetPanResponderCapture: (evt) => {
          const touches = evt.nativeEvent?.touches ?? [];
          return touches.length >= 2;
        },
        onPanResponderTerminationRequest: () =>
          gestureRef.current.mode === "none" && !isZoomed(zoomRef.current.scale),
        onPanResponderGrant: (evt) => {
          const touches = evt.nativeEvent?.touches ?? [];
          const cur = zoomRef.current;
          const t0 = touches[0];
          const t1 = touches[1];
          if (touches.length >= 2 && t0 && t1) {
            const dist = getTouchDistance(t0, t1);
            const mid = getTouchMidpoint(t0, t1);
            gestureRef.current = {
              mode: "pinch",
              startScale: cur.scale,
              startOffsetX: cur.offsetX,
              startOffsetY: cur.offsetY,
              startDist: Math.max(1, dist),
              startMidX: mid.x,
              startMidY: mid.y,
              startPageX: mid.x,
              startPageY: mid.y,
              moved: true,
            };
          } else {
            const touch = touches[0];
            const px = touch?.pageX ?? evt.nativeEvent?.pageX ?? width / 2;
            const py = touch?.pageY ?? evt.nativeEvent?.pageY ?? stageHeight / 2;
            gestureRef.current = {
              mode: isZoomed(cur.scale) ? "pan" : "none",
              startScale: cur.scale,
              startOffsetX: cur.offsetX,
              startOffsetY: cur.offsetY,
              startDist: 0,
              startMidX: px,
              startMidY: py,
              startPageX: px,
              startPageY: py,
              moved: false,
            };
          }
        },
        onPanResponderMove: (evt, gs) => {
          const touches = evt.nativeEvent?.touches ?? [];
          const g = gestureRef.current;
          const t0 = touches[0];
          const t1 = touches[1];
          if (touches.length >= 2 && t0 && t1) {
            const dist = Math.max(1, getTouchDistance(t0, t1));
            const mid = getTouchMidpoint(t0, t1);
            if (g.mode !== "pinch") {
              const cur = zoomRef.current;
              gestureRef.current = {
                mode: "pinch",
                startScale: cur.scale,
                startOffsetX: cur.offsetX,
                startOffsetY: cur.offsetY,
                startDist: dist,
                startMidX: mid.x,
                startMidY: mid.y,
                startPageX: mid.x,
                startPageY: mid.y,
                moved: true,
              };
              return;
            }
            const nextScale = g.startScale * (dist / g.startDist);
            const focalX = mid.x - width / 2;
            const focalY = mid.y - (topInset + 52 + stageHeight / 2);
            const baseState: LightboxZoomState = {
              scale: g.startScale,
              offsetX: g.startOffsetX + (mid.x - g.startMidX),
              offsetY: g.startOffsetY + (mid.y - g.startMidY),
            };
            applyZoom(
              zoomAtPoint(baseState, nextScale, {
                focalX,
                focalY,
                viewportWidth: width,
                viewportHeight: stageHeight,
              }),
            );
            gestureRef.current.moved = true;
            return;
          }
          if (g.mode === "pan" && isZoomed(zoomRef.current.scale)) {
            if (Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4) {
              gestureRef.current.moved = true;
            }
            const clamped = clampPanOffset(
              g.startOffsetX + gs.dx,
              g.startOffsetY + gs.dy,
              zoomRef.current.scale,
              width,
              stageHeight,
            );
            applyZoom({
              scale: zoomRef.current.scale,
              offsetX: clamped.offsetX,
              offsetY: clamped.offsetY,
            });
          }
        },
        onPanResponderRelease: (evt) => {
          const g = gestureRef.current;
          gestureRef.current.mode = "none";
          if (g.moved) {
            return;
          }
          const touch = evt.nativeEvent;
          const x = touch?.pageX ?? g.startPageX;
          const y = touch?.pageY ?? g.startPageY;
          const now = Date.now();
          const tap: LightboxTapRecord = { time: now, x, y };
          if (isDoubleTap(lastTapRef.current, tap)) {
            lastTapRef.current = null;
            const focalX = x - width / 2;
            const focalY = y - (topInset + 52 + stageHeight / 2);
            applyZoom(
              toggleZoomAtPoint(zoomRef.current, {
                focalX,
                focalY,
                viewportWidth: width,
                viewportHeight: stageHeight,
              }),
            );
          } else {
            lastTapRef.current = tap;
          }
        },
        onPanResponderTerminate: () => {
          gestureRef.current.mode = "none";
        },
  });

  const handleStageTap = useCallback(
    (evt: { nativeEvent?: { pageX?: number; pageY?: number } }) => {
      const x = evt.nativeEvent?.pageX ?? width / 2;
      const y = evt.nativeEvent?.pageY ?? topInset + 52 + stageHeight / 2;
      const tap: LightboxTapRecord = { time: Date.now(), x, y };
      if (isDoubleTap(lastTapRef.current, tap)) {
        lastTapRef.current = null;
        const focalX = x - width / 2;
        const focalY = y - (topInset + 52 + stageHeight / 2);
        applyZoom(
          toggleZoomAtPoint(zoomRef.current, {
            focalX,
            focalY,
            viewportWidth: width,
            viewportHeight: stageHeight,
          }),
        );
      } else {
        lastTapRef.current = tap;
      }
    },
    [applyZoom, width, stageHeight, topInset],
  );

  const goTo = useCallback(
    (nextIdx: number) => {
      const wrapped = (nextIdx + items.length) % items.length;
      const targetItem = items[wrapped];
      resetZoom();
      if (targetItem) setActiveKey(getLightboxItemKey(targetItem));
      setFallbackIndex(wrapped);
      lastScrolledIndexRef.current = wrapped;
      scrollRef.current?.scrollTo({ x: wrapped * width, animated: true });
    },
    [items, width, resetZoom],
  );

  useEffect(() => {
    if (!hasMultiple || width <= 0) return;
    if (lastScrolledIndexRef.current === safeIndex) return;
    lastScrolledIndexRef.current = safeIndex;
    const timer = setTimeout(() => {
      scrollRef.current?.scrollTo({ x: safeIndex * width, animated: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [hasMultiple, safeIndex, items.length, width]);

  if (!current) return null;

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={handleClose}
    >
      <View
        className="flex-1 bg-black/95"
        style={{
          paddingTop: topInset,
          paddingBottom: bottomInset,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      >
        <View className="min-w-0 flex-row items-center justify-between gap-2 border-b border-white/15 px-4 py-3">
          {hasMultiple ? (
            <View className="shrink-0 rounded-full border border-white/25 bg-white/10 px-2.5 py-0.5">
              <AppText className="font-mono text-xs font-t3-bold text-white">
                {pillCopy.galleryCounter(safeIndex + 1, items.length)}
              </AppText>
            </View>
          ) : (
            <View className="w-8" />
          )}
          <AppText
            numberOfLines={1}
            className="min-w-0 flex-1 text-center text-xs font-t3-medium text-white/90"
          >
            {current.label || current.alt || pillCopy.galleryLabel}
          </AppText>
          <View className="shrink-0 flex-row items-center gap-1.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pillCopy.galleryZoomOut}
              disabled={zoom.scale <= LIGHTBOX_ZOOM_MIN}
              onPress={() => handleZoomStep(-1)}
              className="rounded-full border border-white/25 bg-white/10 px-2.5 py-1 active:opacity-75"
              style={{ opacity: zoom.scale <= LIGHTBOX_ZOOM_MIN ? 0.45 : 1 }}
            >
              <AppText className="font-mono text-xs font-t3-bold text-white">
                −
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pillCopy.galleryZoomReset}
              onPress={resetZoom}
              className="rounded-full border border-white/25 bg-white/10 px-2.5 py-1 active:opacity-75"
            >
              <AppText className="font-mono text-xs font-t3-medium text-white">
                {zoomed ? formatZoomPercent(zoom.scale) : pillCopy.galleryZoomFit}
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pillCopy.galleryZoomIn}
              disabled={zoom.scale >= LIGHTBOX_ZOOM_MAX}
              onPress={() => handleZoomStep(1)}
              className="rounded-full border border-white/25 bg-white/10 px-2.5 py-1 active:opacity-75"
              style={{ opacity: zoom.scale >= LIGHTBOX_ZOOM_MAX ? 0.45 : 1 }}
            >
              <AppText className="font-mono text-xs font-t3-bold text-white">
                +
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pillCopy.galleryClose}
              onPress={handleClose}
              className="rounded-full border border-white/30 bg-white/10 px-3 py-1.5 active:opacity-75"
            >
              <AppText className="text-xs font-t3-bold text-white">
                {pillCopy.galleryClose}
              </AppText>
            </Pressable>
          </View>
        </View>

        <View
          className="min-w-0 flex-1 items-center justify-center overflow-hidden"
          {...panHandlers}
        >
          <ScrollView
            ref={scrollRef}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed}
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(event) => {
              if (width <= 0) return;
              const page = Math.round(event.nativeEvent.contentOffset.x / width);
              if (Number.isFinite(page) && page >= 0 && page < items.length) {
                const targetItem = items[page];
                if (page !== safeIndex) resetZoom();
                if (targetItem) setActiveKey(getLightboxItemKey(targetItem));
                setFallbackIndex(page);
                lastScrolledIndexRef.current = page;
              }
            }}
            style={{ width }}
          >
            {items.map((item, idx) => {
              const isActiveSlide = idx === safeIndex;
              return (
                <View
                  key={`${getLightboxItemKey(item)}-${idx}`}
                  style={{ width, height: stageHeight }}
                  className="items-center justify-center overflow-hidden px-3"
                >
                  {item.uri ? (
                    <Pressable
                      accessibilityRole="image"
                      accessibilityLabel={item.alt || item.label || pillCopy.galleryLabel}
                      onPress={handleStageTap}
                      style={{ width: width - 24, height: stageHeight, alignItems: "center", justifyContent: "center" }}
                    >
                      <Image
                        resizeMode="contain"
                        source={{ uri: item.uri }}
                        style={{
                          width: width - 24,
                          height: stageHeight,
                          transform: isActiveSlide
                            ? [
                                { translateX: zoom.offsetX },
                                { translateY: zoom.offsetY },
                                { scale: zoom.scale },
                              ]
                            : undefined,
                        }}
                      />
                    </Pressable>
                  ) : (
                    <AppText className="text-sm text-white/70">
                      {item.uri === null ? pillCopy.galleryUnavailable : pillCopy.galleryLoading}
                    </AppText>
                  )}
                </View>
              );
            })}
          </ScrollView>
        </View>

        <View className="min-w-0 gap-2 border-t border-white/15 px-4 py-3">
          {!!current.caption && (
            <AppText className="min-w-0 text-center text-xs leading-4 text-white/80">
              {current.caption}
            </AppText>
          )}
          {hasMultiple && (
            <View className="min-w-0 flex-row items-center justify-between gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={pillCopy.galleryPrev}
                onPress={() => goTo(safeIndex - 1)}
                className="shrink-0 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 active:opacity-75"
              >
                <AppText className="text-xs font-t3-medium text-white">
                  {pillCopy.galleryPrev}
                </AppText>
              </Pressable>
              <View className="flex-row flex-wrap items-center justify-center gap-1.5">
                {items.map((_, dotIdx) => (
                  <View
                    key={dotIdx}
                    className={`size-2 rounded-full ${
                      dotIdx === safeIndex ? "bg-white" : "bg-white/30"
                    }`}
                  />
                ))}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={pillCopy.galleryNext}
                onPress={() => goTo(safeIndex + 1)}
                className="shrink-0 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 active:opacity-75"
              >
                <AppText className="text-xs font-t3-medium text-white">
                  {pillCopy.galleryNext}
                </AppText>
              </Pressable>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

export function OptionImagePreviewThumb({
  meta,
  index,
  total,
  pillCopy,
  onRegisterResolved,
  onOpenLightbox,
}: {
  meta: ImageMeta;
  index: number;
  total: number;
  pillCopy: ReturnType<typeof getPillCopy>;
  onRegisterResolved: (url: string, item: ResolvedImageItem) => void;
  onOpenLightbox: (url: string) => void;
}) {
  const [retryKey, setRetryKey] = useState(0);
  const uri = useCachedAttachmentUri(meta.url, "image", retryKey);
  const retry = useCallback(() => setRetryKey((k) => k + 1), []);
  const itemKey = meta.itemKey ?? meta.url;

  useEffect(() => {
    onRegisterResolved(itemKey, { ...meta, itemKey, uri, retry });
  }, [itemKey, meta, uri, retry, onRegisterResolved]);

  const displayCaption = meta.caption || meta.label;

  if (!uri) {
    return (
      <View className="mt-2 min-w-0 overflow-hidden rounded-lg border border-input-border/60 bg-subtle/40 px-2.5 py-2">
        <View className="flex-row items-center justify-between gap-2">
          <AppText className="min-w-0 shrink text-[11px] text-foreground-muted" numberOfLines={2}>
            {uri === null ? pillCopy.galleryUnavailable : pillCopy.galleryLoading}
          </AppText>
          {uri === null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pillCopy.galleryRetry}
              onPress={(event) => {
                event.stopPropagation();
                retry();
              }}
              className="shrink-0 rounded-md border border-input-border/70 bg-card px-2 py-0.5 active:opacity-75"
            >
              <AppText className="text-[11px] font-t3-medium text-foreground">
                {pillCopy.galleryRetry}
              </AppText>
            </Pressable>
          )}
        </View>
        {!!displayCaption && (
          <AppText className="mt-1 text-[11px] text-foreground-muted" numberOfLines={1}>
            {displayCaption}
          </AppText>
        )}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={pillCopy.galleryOpenAria(index + 1, total, meta.label || meta.caption || meta.alt)}
      onPress={(event) => {
        event.stopPropagation();
        onOpenLightbox(itemKey);
      }}
      className="mt-2 min-w-0 overflow-hidden rounded-lg border border-input-border/60 bg-subtle/40 active:opacity-80"
    >
      <Image
        resizeMode="cover"
        source={{ uri }}
        style={{ width: "100%", aspectRatio: 16 / 10, maxHeight: 160 }}
      />
      {!!meta.caption && (
        <AppText className="px-2 py-1 text-[11px] text-foreground-muted" numberOfLines={1}>
          {meta.caption}
        </AppText>
      )}
    </Pressable>
  );
}

export function QuestionMedia({
  question,
  index,
  locale,
  dedupOptionPreviews = true,
}: {
  question: Question;
  index: number;
  locale?: string | null;
  dedupOptionPreviews?: boolean;
}) {
  const pillCopy = getPillCopy(locale);
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedImageItem>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const onRegisterResolved = useCallback((itemKey: string, item: ResolvedImageItem) => {
    setResolvedMap((prev) => {
      const existing = prev[itemKey];
      if (
        existing
        && existing.uri === item.uri
        && existing.url === item.url
        && existing.label === item.label
        && existing.caption === item.caption
        && existing.alt === item.alt
      ) {
        return prev;
      }
      return { ...prev, [itemKey]: item };
    });
  }, []);

  const orderedItems = collectOrderedPromptMediaItems(question, client.origin, {
    promptIndex: index,
    dedupOptionPreviews,
  });
  const prompt = question.prompts?.[index];

  const imageMetas = useMemo<ImageMeta[]>(() => {
    return orderedItems
      .filter((e) => e.kind === "image" && !e.url.toLowerCase().startsWith("data:"))
      .map((e) => ({
        url: e.url,
        label: e.label || "",
        caption: e.caption || "",
        alt: e.alt || "",
      }));
  }, [orderedItems]);

  const videoEntries = orderedItems.filter((entry) => entry.kind === "video" && !entry.url.toLowerCase().startsWith("data:"));

  const audioItems = Array.isArray(prompt?.media)
    ? prompt.media
        .map((item, mediaIdx) => ({
          key: `aud-${prompt.id ?? index}-${mediaIdx}`,
          audio: extractPromptAudioMedia(item, client.origin),
        }))
        .filter((entry): entry is { key: string; audio: NonNullable<typeof entry.audio> } => Boolean(entry.audio))
    : [];

  if (!imageMetas.length && !videoEntries.length && !audioItems.length) return null;

  const isStrip = imageMetas.length > 1;
  const firstImage = imageMetas[0];
  const readyLightboxItems = imageMetas
    .map((m) => resolvedMap[m.url] ?? { ...m, uri: undefined, retry: () => {} })
    .filter((it) => Boolean(it.uri));

  return (
    <View className="min-w-0 gap-2">
      {imageMetas.length > 0 && (
        <View className="min-w-0 gap-1.5">
          {isStrip && (
            <View className="min-w-0 flex-row items-center justify-between gap-2">
              <View className="rounded-full border border-input-border/60 bg-subtle px-2 py-0.5">
                <AppText className="text-[11px] font-t3-medium text-foreground-muted">
                  {pillCopy.galleryCount(imageMetas.length)}
                </AppText>
              </View>
            </View>
          )}
          {isStrip ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingBottom: 2 }}
              className="min-w-0"
            >
              {imageMetas.map((meta, imgIdx) => (
                <ImageGalleryItem
                  key={`img-${meta.url}`}
                  meta={meta}
                  index={imgIdx}
                  total={imageMetas.length}
                  isStrip
                  pillCopy={pillCopy}
                  onRegisterResolved={onRegisterResolved}
                  onOpenLightbox={setLightboxUrl}
                />
              ))}
            </ScrollView>
          ) : firstImage ? (
            <ImageGalleryItem
              key={`img-${firstImage.url}`}
              meta={firstImage}
              index={0}
              total={1}
              isStrip={false}
              pillCopy={pillCopy}
              onRegisterResolved={onRegisterResolved}
              onOpenLightbox={setLightboxUrl}
            />
          ) : null}
        </View>
      )}
      {videoEntries.map((entry) => (
        <Attachment key={entry.kind + entry.url} url={entry.url} kind={entry.kind} pillCopy={pillCopy} />
      ))}
      {audioItems.map((entry) => (
        <InlineAudioPlayer
          key={entry.key}
          id={`${question.id}:${prompt?.id ?? index}:${entry.key}`}
          audio={entry.audio}
          locale={locale}
        />
      ))}
      {lightboxUrl && readyLightboxItems.length > 0 && (
        <ImageGalleryLightbox
          items={readyLightboxItems}
          initialUrl={lightboxUrl}
          pillCopy={pillCopy}
          onClose={() => setLightboxUrl(null)}
        />
      )}
    </View>
  );
}
