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
  let changed = false;
  const next = items.map((item) => {
    if (item.localId !== localId) return item;
    changed = true;
    return { ...item, ...patch };
  });
  return changed ? next : [...items];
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
