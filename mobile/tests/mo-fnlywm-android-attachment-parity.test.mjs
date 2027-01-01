import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf-8");
}

test("mo-fnlywm: QuestionDetail uses instant multi-select (no blocking cache copy), paperclip inside input box, progress, submit gating, and cache cleanup", () => {
  const source = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  assert.match(source, /getDocumentAsync\(\{[\s\S]*?copyToCacheDirectory:\s*false,[\s\S]*?multiple:\s*true/);
  assert.match(source, /onProgress:\s*\(\{\s*percent\s*\}\)\s*=>/);
  assert.match(source, /createPendingAttachmentItems\(picked\.assets\)/);
  assert.match(source, /markAttachmentProgress\(prev,\s*item\.localId,\s*percent\)/);
  assert.match(source, /markAttachmentReady\(prev,\s*item\.localId,\s*result\)/);
  assert.match(source, /markAttachmentError\(prev,\s*item\.localId,\s*msg\)/);
  assert.match(source, /getAttachmentSubmitGate\(filesRef\.current\)/);
  // Paperclip button and attachment strip must live inside the composer input container.
  assert.match(source, /testID="composer-input-box"[\s\S]*?<AttachmentStrip[\s\S]*?<Input[\s\S]*?testID="composer-toolbar"[\s\S]*?<PaperclipButton/);
  assert.match(source, /disabled=\{!attachmentGate\.canSubmit\}/);
  assert.match(source, /collectCacheUrisToClean\(filesRef\.current\)/);
  assert.match(source, /removeDocumentPickerCacheFiles\(\[target\.assetUri\]\)/);
  // Ensure no external Attach file button exists outside the composer box.
  assert.doesNotMatch(source, /label=\{"Remove "\s*\+\s*file\.filename\}/);
  assert.doesNotMatch(source, /<Choice[^>]*label="Attach file/);
});

test("mo-fnlywm: QuestionAttachmentStrip renders compact square desktop-style thumbnails (no half-width pill), overlay progress, corner remove, and paperclip button", () => {
  const strip = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionAttachmentStrip.tsx");
  // Square thumbnail tile with fixed size, NOT half-width minWidth: 120 pill.
  assert.match(strip, /export const ATTACHMENT_THUMB_SIZE = 64;/);
  assert.match(strip, /width:\s*ATTACHMENT_THUMB_SIZE,\s*\n\s*height:\s*ATTACHMENT_THUMB_SIZE,/);
  assert.doesNotMatch(strip, /minWidth:\s*120/);
  assert.doesNotMatch(strip, /maxWidth:\s*hasPreview\s*\?\s*200/);
  // Image preview, centered overlay percentage, bottom progress bar, corner remove, retry on error.
  assert.match(strip, /<Image[\s\S]*?source=\{\{\s*uri:\s*item\.previewUri/);
  assert.match(strip, /\{progressPct\}%/);
  assert.match(strip, /width:\s*`\$\{progressPct\}%`/);
  assert.match(strip, /position:\s*"absolute",\s*\n\s*top:\s*3,\s*\n\s*right:\s*3,/);
  assert.match(strip, /Retry upload \$\{item\.filename\}/);
  assert.match(strip, /Remove \$\{item\.filename\}/);
  assert.match(strip, /export function PaperclipButton\(/);
  assert.match(strip, /testID="composer-attach-btn"/);
  // AttachmentStrip no longer renders an external "Attach files" button below the chips.
  assert.doesNotMatch(strip, />Attach files</);
  assert.match(strip, /numberOfLines=\{1\}/);
  assert.match(strip, /minWidth:\s*0/);
  assert.doesNotMatch(strip, /borderLeftWidth:\s*[34]/);
});

test("mo-fnlywm: attachmentState transitions cover multi-select, progress clamping, ready/error, retry, remove, submit gate, and cache cleanup", async () => {
  const state = await import(
    "../overlay/apps/mobile/src/features/infinity/attachmentState.ts"
  );

  const pending = state.createPendingAttachmentItems([
    { uri: "file:///cache/a.png", name: "shot.png", mimeType: "image/png", size: 2048 },
    { uri: "file:///cache/b.pdf", name: "spec.pdf", mimeType: "application/pdf", size: 153600 },
  ]);
  assert.equal(pending.length, 2);
  assert.equal(pending[0].status, "uploading");
  assert.equal(pending[0].progress, 0);
  assert.equal(pending[0].previewUri, "file:///cache/a.png");
  assert.equal(pending[1].previewUri, null);

  // Format sizes cleanly.
  assert.equal(state.formatAttachmentSize(2048), "2.0 KB");
  assert.equal(state.formatAttachmentSize(153600), "150 KB");
  assert.equal(state.formatAttachmentSize(2 * 1024 * 1024), "2.0 MB");

  // Gate blocks submit while uploading.
  const uploadingGate = state.getAttachmentSubmitGate(pending);
  assert.equal(uploadingGate.canSubmit, false);
  assert.equal(uploadingGate.uploadingCount, 2);
  assert.match(uploadingGate.reason, /Waiting for uploads/i);

  // Progress updates independently and clamps out-of-range values.
  let list = state.markAttachmentProgress(pending, pending[0].localId, 47.4);
  list = state.markAttachmentProgress(list, pending[1].localId, 140);
  assert.equal(list[0].progress, 47);
  assert.equal(list[1].progress, 100);

  // First succeeds, second fails -> gate blocks with retry/remove message.
  list = state.markAttachmentReady(list, pending[0].localId, {
    id: "att-1",
    filename: "shot.png",
    content_type: "image/png",
    size_bytes: 2048,
  });
  list = state.markAttachmentError(list, pending[1].localId, "Network error");
  const failedGate = state.getAttachmentSubmitGate(list);
  assert.equal(failedGate.canSubmit, false);
  assert.equal(failedGate.failedCount, 1);
  assert.equal(failedGate.readyCount, 1);
  assert.equal(failedGate.reason, "Retry or remove failed attachments before submitting.");

  // Retry resets second to uploading at 0%.
  list = state.markAttachmentUploading(list, pending[1].localId);
  assert.equal(list[1].status, "uploading");
  assert.equal(list[1].progress, 0);
  assert.equal(list[1].error, null);

  // Complete second -> submit gate opens and payload contains only persisted metadata.
  list = state.markAttachmentReady(list, pending[1].localId, {
    attachment_id: "att-2",
    filename: "spec.pdf",
    content_type: "application/pdf",
    size_bytes: 153600,
  });
  const readyGate = state.getAttachmentSubmitGate(list);
  assert.equal(readyGate.canSubmit, true);
  assert.equal(readyGate.readyCount, 2);
  assert.deepEqual(state.toUploadedAttachmentsPayload(list), [
    { id: "att-1", filename: "shot.png", content_type: "image/png", size_bytes: 2048 },
    { id: "att-2", filename: "spec.pdf", content_type: "application/pdf", size_bytes: 153600 },
  ]);

  // Cache URIs collected for cleanup on remove/submit.
  assert.deepEqual(state.collectCacheUrisToClean(list), [
    "file:///cache/a.png",
    "file:///cache/b.pdf",
  ]);

  // Remove drops the targeted item and returns it for server/cache cleanup.
  const { removed, next } = state.removeAttachmentItem(list, pending[0].localId);
  assert.equal(removed?.id, "att-1");
  assert.equal(next.length, 1);
  assert.equal(next[0].id, "att-2");
});

test("mo-fnlywm: momento-api-client.d.mts declares UploadProgress and optional onProgress", () => {
  const dts = read("mobile/overlay/apps/mobile/src/features/infinity/momento-api-client.d.mts");
  assert.match(dts, /export type UploadProgress = \{/);
  assert.match(dts, /export type ReactNativeUploadFile = \{/);
  assert.match(dts, /onProgress\?: \(progress: UploadProgress\) => void/);
  assert.match(dts, /timeoutMs\?: number/);
  assert.match(dts, /uploadQuestionAttachment\([\s\S]*?options\?: UploadQuestionAttachmentOptions/);
});

test("mo-fnlywm: unmount interrupts uploading attachments so reopen shows retryable error instead of stuck uploading", async () => {
  const state = await import(
    "../overlay/apps/mobile/src/features/infinity/attachmentState.ts"
  );
  const pending = state.createPendingAttachmentItems([
    { uri: "file:///cache/a.png", name: "shot.png", mimeType: "image/png", size: 2048 },
    { uri: "file:///cache/b.pdf", name: "spec.pdf", mimeType: "application/pdf", size: 4096 },
  ]);
  const mixed = state.markAttachmentReady(pending, pending[0].localId, {
    id: "att-ready",
    filename: "shot.png",
    content_type: "image/png",
    size_bytes: 2048,
  });

  // Simulate unmount interrupting only in-flight uploads while preserving ready attachments.
  const reopened = state.markUploadingAttachmentsInterrupted(
    mixed,
    "Upload interrupted. Tap retry to upload again.",
  );
  assert.equal(reopened[0].status, "ready");
  assert.equal(reopened[0].id, "att-ready");
  assert.equal(reopened[1].status, "error");
  assert.match(reopened[1].error ?? "", /Upload interrupted/);

  // Reopen submit gate reports failed (retryable/removable) rather than permanently uploading.
  const gate = state.getAttachmentSubmitGate(reopened);
  assert.equal(gate.uploadingCount, 0);
  assert.equal(gate.failedCount, 1);
  assert.equal(gate.canSubmit, false);
  assert.match(gate.reason ?? "", /Retry or remove/i);
});

test("mo-fnlywm: QuestionDetail uses plain RN upload object, helper outside component, unmount interrupt, and orphan delete", () => {
  const source = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  assert.match(source, /async function runAttachmentUpload\(/);
  assert.match(source, /uri,\s*name:\s*item\.filename,\s*type:\s*mimeType/);
  assert.match(source, /markUploadingAttachmentsInterrupted\(/);
  assert.match(source, /removedAttachmentIdsRef\.current\.add\(localId\)/);
  assert.match(source, /if \(!isImageAttachment\(item\)\) \{\s*cleanupCache = true;/);
  assert.match(source, /if \(cleanupCache && effectiveUri\.startsWith\("file:\/\/"\)\)/);
});

test("mo-fnlywm: QuestionDetail gates <Input> on allow_free_text !== false || options.length > 0 so typed text is never silently dropped", () => {
  const source = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  assert.match(
    source,
    /\{\(prompt\.allow_free_text !== false \|\| options\.length > 0\)\s*&&\s*\(\s*<Input/,
  );
  // Composer container still renders attachment strip and paperclip toolbar when attachmentComposer is present.
  assert.match(
    source,
    /\{\(prompt\.allow_free_text !== false \|\| options\.length > 0 \|\| attachmentComposer\)\s*&&\s*\(\s*<View\s+testID="composer-input-box"/,
  );
});

test("mo-fnlywm: QuestionDetail falls back to async Paths.cache copy when direct content:// upload fails and persists/cleans cached file:// URI", () => {
  const source = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  assert.match(source, /import \{ File, Paths \} from "expo-file-system";/);
  assert.match(source, /async function copyContentUriToCacheFile\(uri: string, filename: string\): Promise<string>/);
  assert.match(source, /new File\(Paths\.cache,/);
  assert.match(source, /if \(!effectiveUri\.startsWith\("content:\/\/"\)\) \{\s*throw directError;\s*\}/);
  assert.match(source, /cachedFallbackUri = await copyContentUriToCacheFile\(effectiveUri, item\.filename\);/);
  assert.match(source, /patchAttachmentItem\(prev, item\.localId, \{ assetUri: cachedFallbackUri \}\)/);
  assert.match(source, /result = await uploadOnce\(cachedFallbackUri\);/);
  assert.match(source, /if \(cleanupCache && effectiveUri\.startsWith\("file:\/\/"\)\)/);
  assert.match(source, /await removeDocumentPickerCacheFiles\(\[effectiveUri\]\);/);
});

test("mo-fnlywm: multi-selected content:// URIs immediately populate optimistic uploading chips and skip file://-only cache cleanup", async () => {
  const state = await import(
    "../overlay/apps/mobile/src/features/infinity/attachmentState.ts"
  );
  const pickedAssets = [
    { uri: "content://com.android.providers.media.documents/document/image%3A1", name: "photo1.jpg", mimeType: "image/jpeg", size: 4200000 },
    { uri: "content://com.android.providers.media.documents/document/image%3A2", name: "photo2.png", mimeType: "image/png", size: 3100000 },
    { uri: "file:///cache/doc.pdf", name: "doc.pdf", mimeType: "application/pdf", size: 102400 },
  ];
  const pending = state.createPendingAttachmentItems(pickedAssets);
  assert.equal(pending.length, 3);
  for (const item of pending) {
    assert.equal(item.status, "uploading");
    assert.equal(item.progress, 0);
  }
  assert.equal(pending[0].previewUri, pickedAssets[0].uri);
  assert.equal(pending[1].previewUri, pickedAssets[1].uri);
  assert.equal(pending[2].previewUri, null);

  // Only file:// cache copies are returned for cache cleanup, never content:// URIs.
  assert.deepEqual(state.collectCacheUrisToClean(pending), ["file:///cache/doc.pdf"]);

  // No-op progress updates return the exact same array reference to avoid redundant re-renders.
  const sameRef = state.markAttachmentProgress(pending, pending[0].localId, 0);
  assert.equal(sameRef, pending);
  const sameUploadingRef = state.markAttachmentUploading(pending, pending[0].localId);
  assert.equal(sameUploadingRef, pending);
});
