import { Directory, File, Paths } from "expo-file-system";
import { VideoView, useVideoPlayer } from "expo-video";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  View,
  useWindowDimensions,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { LightboxGalleryPager, ZoomableLightboxImage, isSvgImageUri } from "./ZoomableLightboxImage";
import {
  collectAuthorizedMediaEntries,
  collectOrderedPromptMediaItems,
  extractPromptAudioMedia,
  type Question,
  type Media,
} from "./momento-api-client.mjs";
import { InlineAudioPlayer } from "./InlineAudioPlayer";
import { getPillCopy } from "./pillI18n";
import { client, registerMomentoAuthCacheClearer } from "./useMomento";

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

const MAX_CACHED_ATTACHMENT_FILES = 24;
const MAX_CACHED_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;
const MEDIA_CACHE_SUBDIR = "infinity-media-cache";
type CachedAttachmentEntry = {
  file: File;
  uri: string;
  sizeBytes: number;
  refCount: number;
};
type InFlightAttachmentFetch = {
  promise: Promise<string | null>;
  controller: AbortController;
  subscribers: number;
};
const cachedAttachmentFiles = new Map<string, CachedAttachmentEntry>();
const inFlightAttachmentFetches = new Map<string, InFlightAttachmentFetch>();
let cachedAttachmentTotalBytes = 0;
let mediaCacheStartupWiped = false;

function getMediaCacheDirectory(): Directory {
  return new Directory(Paths.cache, MEDIA_CACHE_SUBDIR);
}

function wipeMediaCacheDirectory(): void {
  try {
    const dir = getMediaCacheDirectory();
    if (dir.exists) {
      dir.delete();
    }
    dir.create({ intermediates: true, idempotent: true });
  } catch {
    // Best-effort cache directory wipe/init.
  }
}

function ensureMediaCacheDirReady(): Directory {
  const dir = getMediaCacheDirectory();
  if (!mediaCacheStartupWiped) {
    mediaCacheStartupWiped = true;
    wipeMediaCacheDirectory();
    return dir;
  }
  try {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  } catch {
    // Ignore if already created.
  }
  return dir;
}

export function clearAttachmentDiskCache(): void {
  cachedAttachmentFiles.clear();
  cachedAttachmentTotalBytes = 0;
  mediaCacheStartupWiped = true;
  wipeMediaCacheDirectory();
}

registerMomentoAuthCacheClearer(clearAttachmentDiskCache);

function isMediaAuthError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

function deleteEntryFile(entry: CachedAttachmentEntry | undefined): void {
  if (!entry) return;
  try {
    if (entry.file.exists) entry.file.delete();
  } catch {
    // Best-effort cleanup of cache file.
  }
}

function evictAttachmentCacheOverflow(exemptKey?: string): void {
  for (const [key, entry] of cachedAttachmentFiles.entries()) {
    if (
      cachedAttachmentFiles.size <= MAX_CACHED_ATTACHMENT_FILES
      && cachedAttachmentTotalBytes <= MAX_CACHED_ATTACHMENT_TOTAL_BYTES
    ) {
      break;
    }
    if (key === exemptKey || entry.refCount > 0) continue;
    cachedAttachmentFiles.delete(key);
    cachedAttachmentTotalBytes = Math.max(0, cachedAttachmentTotalBytes - entry.sizeBytes);
    deleteEntryFile(entry);
  }
}

function retainCachedAttachmentEntry(cacheKey: string): void {
  const entry = cachedAttachmentFiles.get(cacheKey);
  if (entry) entry.refCount += 1;
}

function releaseCachedAttachmentEntry(cacheKey: string): void {
  const entry = cachedAttachmentFiles.get(cacheKey);
  if (!entry) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  evictAttachmentCacheOverflow();
}

function getCachedAttachmentUri(cacheKey: string): string | null {
  const entry = cachedAttachmentFiles.get(cacheKey);
  if (!entry) return null;
  if (!entry.file.exists) {
    cachedAttachmentFiles.delete(cacheKey);
    cachedAttachmentTotalBytes = Math.max(0, cachedAttachmentTotalBytes - entry.sizeBytes);
    return null;
  }
  // Touch LRU order.
  cachedAttachmentFiles.delete(cacheKey);
  cachedAttachmentFiles.set(cacheKey, entry);
  return entry.uri;
}

function storeCachedAttachmentFile(cacheKey: string, file: File, sizeBytes: number): string {
  const existing = cachedAttachmentFiles.get(cacheKey);
  const carriedRefCount = existing ? existing.refCount : 0;
  if (existing) {
    cachedAttachmentFiles.delete(cacheKey);
    cachedAttachmentTotalBytes = Math.max(0, cachedAttachmentTotalBytes - existing.sizeBytes);
    if (existing.file !== file && existing.refCount === 0) {
      deleteEntryFile(existing);
    }
  }
  const safeSize = Math.max(0, Number.isFinite(sizeBytes) ? sizeBytes : 0);
  cachedAttachmentFiles.set(cacheKey, {
    file,
    uri: file.uri,
    sizeBytes: safeSize,
    refCount: carriedRefCount,
  });
  cachedAttachmentTotalBytes += safeSize;
  evictAttachmentCacheOverflow(cacheKey);
  return file.uri;
}

function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error("Attachment read failed."));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Attachment read failed."));
    reader.onabort = () => reject(new Error("Attachment read aborted."));
    reader.readAsArrayBuffer(blob);
  });
}

function fetchAndCacheAttachment(
  cacheKey: string,
  url: string,
  kind: Media["kind"],
): { promise: Promise<string | null>; release: () => void } {
  let entry = inFlightAttachmentFetches.get(cacheKey);
  if (!entry) {
    const controller = new AbortController();
    const record: InFlightAttachmentFetch = {
      controller,
      subscribers: 0,
      promise: Promise.resolve(null),
    };
    record.promise = (async () => {
      try {
        const blob = await client.fetchAttachmentBlob(url, { kind, signal: controller.signal });
        if (controller.signal.aborted || !blob) return null;
        const bytes = await blobToArrayBuffer(blob);
        if (controller.signal.aborted) return null;
        const subtype = (blob.type.split("/")[1] || "bin").replace(/[^a-z0-9._-]/gi, "") || "bin";
        const dir = ensureMediaCacheDirReady();
        const file = new File(dir, uuidv4() + "." + subtype);
        const payload = new Uint8Array(bytes);
        file.write(payload);
        return storeCachedAttachmentFile(cacheKey, file, payload.byteLength);
      } catch (error) {
        if (isMediaAuthError(error)) {
          clearAttachmentDiskCache();
        }
        return null;
      } finally {
        if (inFlightAttachmentFetches.get(cacheKey) === record) {
          inFlightAttachmentFetches.delete(cacheKey);
        }
      }
    })();
    inFlightAttachmentFetches.set(cacheKey, record);
    entry = record;
  }
  entry.subscribers += 1;
  let released = false;
  return {
    promise: entry.promise,
    release: () => {
      if (released) return;
      released = true;
      entry.subscribers = Math.max(0, entry.subscribers - 1);
      if (entry.subscribers === 0 && inFlightAttachmentFetches.get(cacheKey) === entry) {
        inFlightAttachmentFetches.delete(cacheKey);
        entry.controller.abort();
      }
    },
  };
}

export function useCachedAttachmentUri(url: string, kind: Media["kind"], retryKey: number) {
  const isDirectDataImage = kind === "image" && /^data:image\//i.test(url);
  const cacheKey = `${kind}:${url}`;
  const [uri, setUri] = useState<string | null | undefined>(() => {
    if (isDirectDataImage) return url;
    if (retryKey === 0) {
      const cached = getCachedAttachmentUri(cacheKey);
      if (cached) return cached;
    }
    return undefined;
  });
  useEffect(() => {
    if (isDirectDataImage) {
      setUri(url);
      return;
    }
    let active = true;
    let retained = false;
    const retainOnce = () => {
      if (retained) return;
      if (cachedAttachmentFiles.has(cacheKey)) {
        retainCachedAttachmentEntry(cacheKey);
        retained = true;
      }
    };
    if (retryKey === 0) {
      const cached = getCachedAttachmentUri(cacheKey);
      if (cached) {
        retainOnce();
        setUri(cached);
        return () => {
          active = false;
          if (retained) releaseCachedAttachmentEntry(cacheKey);
        };
      }
    } else {
      const stale = cachedAttachmentFiles.get(cacheKey);
      if (stale && stale.refCount === 0) {
        cachedAttachmentFiles.delete(cacheKey);
        cachedAttachmentTotalBytes = Math.max(0, cachedAttachmentTotalBytes - stale.sizeBytes);
        deleteEntryFile(stale);
      }
    }
    setUri(undefined);
    const inFlight = fetchAndCacheAttachment(cacheKey, url, kind);
    void inFlight.promise.then((storedUri) => {
      if (!active) return;
      if (storedUri) retainOnce();
      setUri(storedUri);
    });
    return () => {
      active = false;
      inFlight.release();
      if (retained) releaseCachedAttachmentEntry(cacheKey);
    };
  }, [cacheKey, isDirectDataImage, kind, url, retryKey]);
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

const ImageGalleryItem = memo(function ImageGalleryItem({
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
        resizeMethod={isStrip ? "resize" : "auto"}
        fadeDuration={0}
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
});

function getLightboxItemKey(item: ResolvedImageItem): string {
  return item.itemKey ?? item.url;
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
  const isZoomedShared = useSharedValue(false);

  const stageHeight = Math.max(200, height - topInset - bottomInset - 140);

  const handleClose = useCallback(() => {
    isZoomedShared.set(false);
    onClose();
  }, [isZoomedShared, onClose]);

  const selectIndex = useCallback(
    (page: number) => {
      if (page < 0 || page >= items.length) return;
      if (page !== safeIndex) isZoomedShared.set(false);
      const targetItem = items[page];
      if (targetItem) setActiveKey(getLightboxItemKey(targetItem));
      setFallbackIndex(page);
    },
    [items, safeIndex, isZoomedShared],
  );

  const goTo = useCallback(
    (nextIdx: number) => {
      const wrapped = (nextIdx + items.length) % items.length;
      const targetItem = items[wrapped];
      isZoomedShared.set(false);
      if (targetItem) setActiveKey(getLightboxItemKey(targetItem));
      setFallbackIndex(wrapped);
    },
    [items, isZoomedShared],
  );

  if (!current) return null;

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={handleClose}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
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

        <View className="min-w-0 flex-1 items-center justify-center overflow-hidden">
          {hasMultiple ? (
            <LightboxGalleryPager
              count={items.length}
              activeIndex={safeIndex}
              width={width}
              height={stageHeight}
              enabled={hasMultiple}
              zoomedShared={isZoomedShared}
              onIndexChange={selectIndex}
              keyExtractor={(idx) => {
                const item = items[idx];
                return item ? `${getLightboxItemKey(item)}-${idx}` : String(idx);
              }}
              renderSlide={(idx, isActiveSlide) => {
                const item = items[idx];
                if (!item) return null;
                return (
                  <View
                    style={{ width, height: stageHeight }}
                    className="items-center justify-center overflow-hidden"
                  >
                    {item.uri ? (
                      <ZoomableLightboxImage
                        uri={item.uri}
                        accessibilityLabel={item.alt || item.label || pillCopy.galleryLabel}
                        width={width}
                        height={stageHeight}
                        contentPaddingHorizontal={12}
                        active={isActiveSlide}
                        resetKey={safeIndex}
                        zoomedShared={isActiveSlide ? isZoomedShared : undefined}
                        isSvg={isSvgImageUri(item.uri)}
                        errorLabel={pillCopy.galleryUnavailable}
                      />
                    ) : (
                      <AppText className="text-sm text-white/70">
                        {item.uri === null ? pillCopy.galleryUnavailable : pillCopy.galleryLoading}
                      </AppText>
                    )}
                  </View>
                );
              }}
            />
          ) : (
            <View
              style={{ width, height: stageHeight }}
              className="items-center justify-center overflow-hidden"
            >
              {current.uri ? (
                <ZoomableLightboxImage
                  uri={current.uri}
                  accessibilityLabel={current.alt || current.label || pillCopy.galleryLabel}
                  width={width}
                  height={stageHeight}
                  contentPaddingHorizontal={12}
                  active
                  resetKey={safeIndex}
                  zoomedShared={isZoomedShared}
                  isSvg={isSvgImageUri(current.uri)}
                  errorLabel={pillCopy.galleryUnavailable}
                />
              ) : (
                <AppText className="text-sm text-white/70">
                  {current.uri === null ? pillCopy.galleryUnavailable : pillCopy.galleryLoading}
                </AppText>
              )}
            </View>
          )}
        </View>

        {(Boolean(current.caption) || hasMultiple) && (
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
        )}
      </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const OptionImagePreviewThumbInner = memo(function OptionImagePreviewThumbInner({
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
        resizeMethod="resize"
        fadeDuration={0}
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
});

export function OptionImagePreviewThumb(props: {
  meta: ImageMeta;
  index: number;
  total: number;
  pillCopy: ReturnType<typeof getPillCopy>;
  onRegisterResolved: (url: string, item: ResolvedImageItem) => void;
  onOpenLightbox: (url: string) => void;
}) {
  return <OptionImagePreviewThumbInner {...props} />;
}

export const QuestionMedia = memo(function QuestionMedia({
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
  const pillCopy = useMemo(() => getPillCopy(locale), [locale]);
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

  const orderedItems = useMemo(
    () =>
      collectOrderedPromptMediaItems(question, client.origin, {
        promptIndex: index,
        dedupOptionPreviews,
      }),
    [question, index, dedupOptionPreviews],
  );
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

  const videoEntries = useMemo(
    () => orderedItems.filter((entry) => entry.kind === "video" && !entry.url.toLowerCase().startsWith("data:")),
    [orderedItems],
  );

  const audioItems = useMemo(
    () =>
      Array.isArray(prompt?.media)
        ? prompt.media
            .map((item, mediaIdx) => ({
              key: `aud-${prompt.id ?? index}-${mediaIdx}`,
              audio: extractPromptAudioMedia(item, client.origin),
            }))
            .filter((entry): entry is { key: string; audio: NonNullable<typeof entry.audio> } => Boolean(entry.audio))
        : [],
    [prompt, index],
  );

  const readyLightboxItems = useMemo(
    () =>
      imageMetas
        .map((m) => resolvedMap[m.url] ?? { ...m, uri: undefined, retry: () => {} })
        .filter((it) => Boolean(it.uri)),
    [imageMetas, resolvedMap],
  );

  const handleCloseLightbox = useCallback(() => setLightboxUrl(null), []);

  if (!imageMetas.length && !videoEntries.length && !audioItems.length) return null;

  const isStrip = imageMetas.length > 1;
  const firstImage = imageMetas[0];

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
          onClose={handleCloseLightbox}
        />
      )}
    </View>
  );
});
