export type AttachmentUploadStatus = "uploading" | "ready" | "error";

export interface QuestionAttachmentItem {
  localId: string;
  id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  status: AttachmentUploadStatus;
  progress: number;
  error: string | null;
  previewUri: string | null;
  assetUri: string | null;
  mimeType?: string | null;
}

export interface PickedAttachmentAsset {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
  size?: number | null;
}

export interface PersistedUploadedAttachment {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
}

const IMAGE_EXTENSION_RE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|svg)$/i;

export function isImageAttachment(item: {
  content_type?: string | null;
  mimeType?: string | null;
  filename?: string | null;
}): boolean {
  const mime = String(item.content_type || item.mimeType || "").trim().toLowerCase();
  if (mime.startsWith("image/")) return true;
  if (typeof item.filename === "string" && IMAGE_EXTENSION_RE.test(item.filename.trim())) {
    return true;
  }
  return false;
}

export function formatAttachmentSize(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function clampUploadPercent(percent: number | null | undefined): number {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return 0;
  return Math.max(0, Math.min(100, Math.round(percent)));
}

let attachmentSeq = 0;

export function createPendingAttachmentItems(
  assets: ReadonlyArray<PickedAttachmentAsset>,
): QuestionAttachmentItem[] {
  return assets
    .filter((asset) => Boolean(asset && typeof asset.uri === "string" && asset.uri.trim()))
    .map((asset) => {
      attachmentSeq += 1;
      const filename = (typeof asset.name === "string" && asset.name.trim()) ? asset.name.trim() : "attachment";
      const contentType =
        (typeof asset.mimeType === "string" && asset.mimeType.trim())
          ? asset.mimeType.trim()
          : "application/octet-stream";
      const sizeBytes =
        typeof asset.size === "number" && Number.isFinite(asset.size) && asset.size > 0
          ? asset.size
          : 0;
      const isImg = isImageAttachment({ content_type: contentType, mimeType: asset.mimeType, filename });
      return {
        localId: `att-${attachmentSeq}`,
        id: null,
        filename,
        content_type: contentType,
        size_bytes: sizeBytes,
        status: "uploading",
        progress: 0,
        error: null,
        previewUri: isImg ? asset.uri : null,
        assetUri: asset.uri,
        mimeType: asset.mimeType ?? null,
      };
    });
}

export function patchAttachmentItem(
  items: ReadonlyArray<QuestionAttachmentItem>,
  localId: string,
  patch: Partial<QuestionAttachmentItem>,
): QuestionAttachmentItem[] {
  const idx = items.findIndex((item) => item.localId === localId);
  if (idx === -1) return items as QuestionAttachmentItem[];
  const existing = items[idx]!;
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof QuestionAttachmentItem>) {
    if (!Object.is(existing[key], patch[key])) {
      changed = true;
      break;
    }
  }
  if (!changed) return items as QuestionAttachmentItem[];
  const next = items.slice();
  next[idx] = { ...existing, ...patch };
  return next;
}

export function markAttachmentUploading(
  items: ReadonlyArray<QuestionAttachmentItem>,
  localId: string,
): QuestionAttachmentItem[] {
  const existing = items.find((item) => item.localId === localId);
  if (!existing) return items as QuestionAttachmentItem[];
  if (existing.status === "uploading" && existing.progress === 0 && existing.error === null) {
    return items as QuestionAttachmentItem[];
  }
  return patchAttachmentItem(items, localId, {
    status: "uploading",
    progress: 0,
    error: null,
  });
}

export function markAttachmentProgress(
  items: ReadonlyArray<QuestionAttachmentItem>,
  localId: string,
  percent: number,
): QuestionAttachmentItem[] {
  const clamped = clampUploadPercent(percent);
  const existing = items.find((item) => item.localId === localId);
  if (!existing) return items as QuestionAttachmentItem[];
  if (existing.status === "uploading" && existing.progress === clamped && existing.error === null) {
    return items as QuestionAttachmentItem[];
  }
  return patchAttachmentItem(items, localId, {
    status: "uploading",
    progress: clamped,
    error: null,
  });
}

export function markAttachmentReady(
  items: ReadonlyArray<QuestionAttachmentItem>,
  localId: string,
  result: {
    id?: string | null;
    attachment_id?: string | null;
    filename?: string | null;
    content_type?: string | null;
    size_bytes?: number | null;
  },
): QuestionAttachmentItem[] {
  const id = result.id ?? result.attachment_id ?? null;
  if (!id) {
    return markAttachmentError(items, localId, "The server did not return an attachment ID.");
  }
  const existing = items.find((item) => item.localId === localId);
  if (!existing) return [...items];
  return patchAttachmentItem(items, localId, {
    id,
    filename: result.filename ?? existing.filename,
    content_type: result.content_type ?? existing.content_type,
    size_bytes:
      typeof result.size_bytes === "number" && Number.isFinite(result.size_bytes) && result.size_bytes >= 0
        ? result.size_bytes
        : existing.size_bytes,
    status: "ready",
    progress: 100,
    error: null,
  });
}

export function markAttachmentError(
  items: ReadonlyArray<QuestionAttachmentItem>,
  localId: string,
  message: string,
): QuestionAttachmentItem[] {
  return patchAttachmentItem(items, localId, {
    status: "error",
    error: message || "Upload failed.",
  });
}

export function markUploadingAttachmentsInterrupted(
  items: ReadonlyArray<QuestionAttachmentItem>,
  message = "Upload interrupted.",
): QuestionAttachmentItem[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.status !== "uploading") return item;
    changed = true;
    return {
      ...item,
      status: "error" as const,
      error: message,
    };
  });
  return changed ? next : [...items];
}

export function removeAttachmentItem(
  items: ReadonlyArray<QuestionAttachmentItem>,
  localId: string,
): { removed: QuestionAttachmentItem | null; next: QuestionAttachmentItem[] } {
  const removed = items.find((item) => item.localId === localId) ?? null;
  if (!removed) return { removed: null, next: [...items] };
  return {
    removed,
    next: items.filter((item) => item.localId !== localId),
  };
}

export function getAttachmentSubmitGate(items: ReadonlyArray<QuestionAttachmentItem>): {
  uploadingCount: number;
  failedCount: number;
  readyCount: number;
  canSubmit: boolean;
  reason: string | null;
} {
  let uploadingCount = 0;
  let failedCount = 0;
  let readyCount = 0;
  for (const item of items) {
    if (item.status === "uploading") uploadingCount += 1;
    else if (item.status === "error" || (item.status === "ready" && !item.id)) failedCount += 1;
    else if (item.status === "ready" && item.id) readyCount += 1;
  }
  if (failedCount > 0) {
    return {
      uploadingCount,
      failedCount,
      readyCount,
      canSubmit: false,
      reason: "Retry or remove failed attachments before submitting.",
    };
  }
  if (uploadingCount > 0) {
    return {
      uploadingCount,
      failedCount,
      readyCount,
      canSubmit: false,
      reason: "Waiting for uploads to finish before submitting.",
    };
  }
  return {
    uploadingCount,
    failedCount,
    readyCount,
    canSubmit: true,
    reason: null,
  };
}

export function toUploadedAttachmentsPayload(
  items: ReadonlyArray<QuestionAttachmentItem>,
): PersistedUploadedAttachment[] {
  return items
    .filter((item) => item.status === "ready" && typeof item.id === "string" && item.id.trim().length > 0)
    .map((item) => ({
      id: item.id as string,
      filename: item.filename,
      content_type: item.content_type,
      size_bytes: item.size_bytes,
    }));
}

export function collectCacheUrisToClean(
  items: ReadonlyArray<Pick<QuestionAttachmentItem, "assetUri" | "status" | "previewUri">>,
): string[] {
  const uris = new Set<string>();
  for (const item of items) {
    if (item.assetUri && item.assetUri.startsWith("file://")) {
      uris.add(item.assetUri);
    }
  }
  return [...uris];
}

export const STAGED_ATTACHMENT_CACHE_PREFIX = "qatt-";

export function shouldFallbackContentUriUpload(err: unknown, uri: string | null | undefined): boolean {
  if (typeof uri !== "string" || !uri.startsWith("content://")) {
    return false;
  }
  if (!err || typeof err !== "object") {
    return true;
  }
  const record = err as { status?: unknown; name?: unknown; code?: unknown; message?: unknown };
  if (typeof record.status === "number" && Number.isFinite(record.status) && record.status >= 400) {
    return false;
  }
  const name = typeof record.name === "string" ? record.name : "";
  if (name === "AbortError" || name === "TimeoutError") {
    return false;
  }
  const code = typeof record.code === "string" ? record.code : "";
  if (code === "ETIMEDOUT" || code === "ABORT_ERR") {
    return false;
  }
  const message = typeof record.message === "string" ? record.message : "";
  if (/\b(?:timed?\s*out|aborted)\b/i.test(message)) {
    return false;
  }
  return true;
}

export function isStagedAttachmentCacheUri(
  uri: string | null | undefined,
  cacheDirUri: string | null | undefined,
): boolean {
  if (typeof uri !== "string" || typeof cacheDirUri !== "string") return false;
  if (!uri.startsWith("file://") || !cacheDirUri.startsWith("file://")) return false;
  const normalizedUri = uri.split(/[?#]/, 1)[0];
  if (!normalizedUri || normalizedUri.includes("\\")) return false;
  let decodedPath: string;
  let decodedCache: string;
  try {
    decodedPath = decodeURIComponent(normalizedUri.slice("file://".length));
    decodedCache = decodeURIComponent(cacheDirUri.slice("file://".length));
  } catch {
    return false;
  }
  const cacheBase = decodedCache.endsWith("/") ? decodedCache : `${decodedCache}/`;
  if (!decodedPath.startsWith(cacheBase)) return false;
  const relative = decodedPath.slice(cacheBase.length);
  if (!relative || relative.includes("/") || relative.includes("..")) return false;
  return relative.startsWith(STAGED_ATTACHMENT_CACHE_PREFIX);
}

export interface StagedCacheFileHandle {
  uri: string;
  exists?: boolean;
  delete: () => void | Promise<void>;
}

export async function removeAttachmentCacheFiles(
  uris: ReadonlyArray<string | null | undefined>,
  deps: {
    cacheDirUri: string;
    createFile: (uri: string) => StagedCacheFileHandle;
    removePickerCacheFiles?: (uris: string[]) => Promise<unknown>;
  },
): Promise<{ deletedStaged: string[]; forwardedPicker: string[] }> {
  const unique = new Set<string>();
  for (const uri of uris) {
    if (typeof uri === "string" && uri.trim()) unique.add(uri);
  }
  const deletedStaged: string[] = [];
  const forwardedPicker: string[] = [];
  for (const uri of unique) {
    if (isStagedAttachmentCacheUri(uri, deps.cacheDirUri)) {
      try {
        const handle = deps.createFile(uri);
        if (handle.exists !== false) {
          await handle.delete();
          deletedStaged.push(uri);
        }
      } catch {
        // Best-effort cleanup of staged qatt-* cache file.
      }
    } else {
      forwardedPicker.push(uri);
    }
  }
  if (forwardedPicker.length > 0 && deps.removePickerCacheFiles) {
    try {
      await deps.removePickerCacheFiles(forwardedPicker);
    } catch {
      // Best-effort cleanup of DocumentPicker cache files.
    }
  }
  return { deletedStaged, forwardedPicker };
}

export interface AttachmentUploadLifecycleDeps<TResult extends {
  id?: string | null;
  attachment_id?: string | null;
  filename?: string | null;
  content_type?: string | null;
  size_bytes?: number | null;
}> {
  questionId: string;
  item: QuestionAttachmentItem;
  controller: AbortController;
  controllers: Map<string, AbortController>;
  removedIds: Set<string>;
  commitFiles: (
    updater: (prev: QuestionAttachmentItem[]) => QuestionAttachmentItem[],
  ) => QuestionAttachmentItem[];
  upload: (
    questionId: string,
    part: { uri: string; name: string; type: string; size?: number },
    filename: string,
    signal: AbortSignal,
    options: { onProgress: (evt: { percent: number }) => void },
  ) => Promise<TResult>;
  deleteRemote: (questionId: string, attachmentId: string) => Promise<unknown>;
  copyToCache: (uri: string, filename: string) => Promise<string>;
  removeCacheFiles: (uris: string[]) => Promise<unknown>;
}

export async function runAttachmentUploadLifecycle<TResult extends {
  id?: string | null;
  attachment_id?: string | null;
  filename?: string | null;
  content_type?: string | null;
  size_bytes?: number | null;
}>({
  questionId,
  item,
  controller,
  controllers,
  removedIds,
  commitFiles,
  upload,
  deleteRemote,
  copyToCache,
  removeCacheFiles,
}: AttachmentUploadLifecycleDeps<TResult>): Promise<void> {
  let effectiveUri = item.assetUri;
  if (!effectiveUri) {
    commitFiles((prev) => markAttachmentError(prev, item.localId, "Attachment file is unavailable."));
    return;
  }
  const mimeType = (item.content_type || item.mimeType || "application/octet-stream").trim()
    || "application/octet-stream";
  const uploadOnce = (uri: string) => {
    const uploadPart = {
      uri,
      name: item.filename,
      type: mimeType,
      ...(item.size_bytes > 0 ? { size: item.size_bytes } : {}),
    };
    return upload(
      questionId,
      uploadPart,
      item.filename,
      controller.signal,
      {
        onProgress: ({ percent }) => {
          if (controller.signal.aborted || removedIds.has(item.localId)) return;
          commitFiles((prev) => markAttachmentProgress(prev, item.localId, percent));
        },
      },
    );
  };
  let cleanupCache = false;
  let cachedFallbackUri: string | null = null;
  try {
    let result: TResult;
    try {
      result = await uploadOnce(effectiveUri);
    } catch (directError) {
      if (controller.signal.aborted || removedIds.has(item.localId)) {
        if (removedIds.has(item.localId) && effectiveUri.startsWith("file://")) {
          cleanupCache = true;
        }
        return;
      }
      if (!shouldFallbackContentUriUpload(directError, effectiveUri)) {
        throw directError;
      }
      // Streamed/pipe content:// URIs (e.g. Google Drive) can fail direct OkHttp upload
      // when content-length is unknown. Copy asynchronously to cache after chips render
      // and retry with the file:// URI.
      cachedFallbackUri = await copyToCache(effectiveUri, item.filename);
      effectiveUri = cachedFallbackUri;
      commitFiles((prev) =>
        patchAttachmentItem(prev, item.localId, { assetUri: cachedFallbackUri }),
      );
      if (controller.signal.aborted || removedIds.has(item.localId)) {
        if (removedIds.has(item.localId)) {
          cleanupCache = true;
        }
        return;
      }
      result = await uploadOnce(cachedFallbackUri);
    }
    const uploadedId = result?.id ?? result?.attachment_id ?? null;
    if (controller.signal.aborted || removedIds.has(item.localId)) {
      if (removedIds.has(item.localId) && (cachedFallbackUri || effectiveUri.startsWith("file://"))) {
        cleanupCache = true;
      }
      if (uploadedId) {
        try {
          await deleteRemote(questionId, uploadedId);
        } catch {
          // Best-effort cleanup of orphaned upload after cancel/remove race.
        }
      }
      return;
    }
    const next = commitFiles((prev) => markAttachmentReady(prev, item.localId, result));
    const stillPresent = next.some((entry) => entry.localId === item.localId);
    if (!stillPresent) {
      if (cachedFallbackUri || effectiveUri.startsWith("file://")) {
        cleanupCache = true;
      }
      if (uploadedId) {
        try {
          await deleteRemote(questionId, uploadedId);
        } catch {
          // Best-effort cleanup if item disappeared during commit.
        }
      }
      return;
    }
    if (!isImageAttachment(item)) {
      cleanupCache = true;
    }
  } catch (e) {
    if (controller.signal.aborted || removedIds.has(item.localId)) {
      if (removedIds.has(item.localId) && (cachedFallbackUri || effectiveUri.startsWith("file://"))) {
        cleanupCache = true;
      }
      return;
    }
    const msg = e instanceof Error && e.message ? e.message : "Upload failed.";
    commitFiles((prev) => markAttachmentError(prev, item.localId, msg));
  } finally {
    if (controllers.get(item.localId) === controller) {
      controllers.delete(item.localId);
    }
    if (cleanupCache && effectiveUri.startsWith("file://")) {
      try {
        await removeCacheFiles([effectiveUri]);
      } catch {
        // Best-effort cleanup of staged cache copy.
      }
    }
  }
}
