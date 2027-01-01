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
  const composerSource = read("mobile/overlay/apps/mobile/src/features/infinity/UnifiedCardComposer.tsx");
  const stateSource = read("mobile/overlay/apps/mobile/src/features/infinity/attachmentState.ts");
  assert.match(source, /getDocumentAsync\(\{[\s\S]*?copyToCacheDirectory:\s*false,[\s\S]*?multiple:\s*true/);
  assert.match(stateSource, /onProgress:\s*\(\{\s*percent\s*\}\)\s*=>/);
  assert.match(source, /createPendingAttachmentItems\(picked\.assets\)/);
  assert.match(stateSource, /markAttachmentProgress\(prev,\s*item\.localId,\s*percent\)/);
  assert.match(stateSource, /markAttachmentReady\(prev,\s*item\.localId,\s*result\)/);
  assert.match(stateSource, /markAttachmentError\(prev,\s*item\.localId,\s*msg\)/);
  assert.match(source, /getAttachmentSubmitGate\(filesRef\.current\)/);
  // Paperclip button and attachment strip must live inside the composer input container.
  assert.match(source, /<UnifiedCardComposer[\s\S]*?onAttachFiles=\{\(\) => void handlePickAttachments\(\)\}/);
  assert.match(composerSource, /<AttachmentStrip[\s\S]*?<Input[\s\S]*?testID="unified-composer-attach"/);
  assert.match(source, /testID="composer-input-box"[\s\S]*?<AttachmentStrip[\s\S]*?testID="composer-toolbar"[\s\S]*?<PaperclipButton/);
  assert.match(source, /disabled=\{!attachmentGate\.canSubmit\}/);
  assert.match(source, /collectCacheUrisToClean\(filesRef\.current\)/);
  assert.match(source, /cleanupAttachmentCacheFiles\(\[target\.assetUri\]\)/);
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
  const stateSource = read("mobile/overlay/apps/mobile/src/features/infinity/attachmentState.ts");
  assert.match(source, /async function runAttachmentUpload\(/);
  assert.match(stateSource, /uri,\s*name:\s*item\.filename,\s*type:\s*mimeType/);
  assert.match(source, /markUploadingAttachmentsInterrupted\(/);
  assert.match(source, /removedAttachmentIdsRef\.current\.add\(localId\)/);
  assert.match(stateSource, /if \(!isImageAttachment\(item\)\) \{\s*cleanupCache = true;/);
  assert.match(stateSource, /if \(cleanupCache && effectiveUri\.startsWith\("file:\/\/"\)\)/);
});

test("mo-fnlywm: QuestionDetail gates <Input> on allow_free_text !== false || options.length > 0 so typed text is never silently dropped", () => {
  const source = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  const composerSource = read("mobile/overlay/apps/mobile/src/features/infinity/UnifiedCardComposer.tsx");
  assert.match(
    source,
    /showInput=\{prompt\.allow_free_text !== false \|\| options\.length > 0\}/,
  );
  assert.match(composerSource, /\{showInput && \(\s*<Input/);
  // Composer container still renders attachment strip and paperclip toolbar when onAttachFiles is present.
  assert.match(
    source,
    /\{\(prompt\.allow_free_text !== false \|\| options\.length > 0 \|\| Boolean\(onAttachFiles\)\)\s*&&\s*\(\s*<UnifiedCardComposer/,
  );
});

test("mo-fnlywm: QuestionDetail falls back to async streaming src.copy(dest) in Paths.cache and cleans staged qatt-* files", () => {
  const source = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  const stateSource = read("mobile/overlay/apps/mobile/src/features/infinity/attachmentState.ts");
  assert.match(source, /import \{ File, Paths \} from "expo-file-system";/);
  assert.match(source, /async function copyContentUriToCacheFile\(uri: string, filename: string\): Promise<string>/);
  assert.match(source, /new File\(Paths\.cache,/);
  assert.match(source, /await src\.copy\(dest\);/);
  assert.doesNotMatch(source, /src\.bytes\(\)/);
  assert.doesNotMatch(source, /dest\.write\(/);
  assert.match(source, /export \{ shouldFallbackContentUriUpload \};/);
  assert.match(stateSource, /if \(!shouldFallbackContentUriUpload\(directError, effectiveUri\)\) \{\s*throw directError;\s*\}/);
  assert.match(stateSource, /cachedFallbackUri = await copyToCache\(effectiveUri, item\.filename\);/);
  assert.match(stateSource, /patchAttachmentItem\(prev, item\.localId, \{ assetUri: cachedFallbackUri \}\)/);
  assert.match(stateSource, /result = await uploadOnce\(cachedFallbackUri\);/);
  assert.match(stateSource, /if \(cleanupCache && effectiveUri\.startsWith\("file:\/\/"\)\)/);
  assert.match(stateSource, /await removeCacheFiles\(\[effectiveUri\]\);/);
});

test("mo-fnlywm: shouldFallbackContentUriUpload only triggers on non-HTTP, non-timeout, non-abort content:// errors", async () => {
  const state = await import(
    "../overlay/apps/mobile/src/features/infinity/attachmentState.ts"
  );
  const contentUri = "content://com.google.android.apps.docs.storage/document/abc";
  const fileUri = "file:///cache/qatt-123-doc.pdf";

  // Transport / read errors on content:// trigger fallback.
  assert.equal(state.shouldFallbackContentUriUpload(new TypeError("Network request failed."), contentUri), true);
  assert.equal(state.shouldFallbackContentUriUpload(new Error("Unknown content length"), contentUri), true);
  assert.equal(state.shouldFallbackContentUriUpload("unexpected error", contentUri), true);

  // Non-content:// URIs never trigger fallback.
  assert.equal(state.shouldFallbackContentUriUpload(new TypeError("Network request failed."), fileUri), false);
  assert.equal(state.shouldFallbackContentUriUpload(new TypeError("Network request failed."), null), false);

  // HTTP 4xx/5xx responses (e.g. 413, 503) never trigger fallback.
  assert.equal(state.shouldFallbackContentUriUpload(Object.assign(new Error("Payload too large"), { status: 413 }), contentUri), false);
  assert.equal(state.shouldFallbackContentUriUpload(Object.assign(new Error("Storage unavailable"), { status: 503 }), contentUri), false);
  assert.equal(state.shouldFallbackContentUriUpload(Object.assign(new Error("Bad request"), { status: 400 }), contentUri), false);

  // Timeouts and aborts never trigger fallback.
  assert.equal(state.shouldFallbackContentUriUpload(Object.assign(new Error("Upload timed out after 120s."), { name: "TimeoutError", code: "ETIMEDOUT" }), contentUri), false);
  assert.equal(state.shouldFallbackContentUriUpload(Object.assign(new Error("Upload aborted."), { name: "AbortError" }), contentUri), false);
  assert.equal(state.shouldFallbackContentUriUpload(Object.assign(new Error("Cancelled"), { code: "ABORT_ERR" }), contentUri), false);
  assert.equal(state.shouldFallbackContentUriUpload(new Error("Request timed out"), contentUri), false);
});

test("mo-fnlywm: removeAttachmentCacheFiles deletes qatt-* files in Paths.cache safely and blocks traversal", async () => {
  const state = await import(
    "../overlay/apps/mobile/src/features/infinity/attachmentState.ts"
  );
  const cacheDirUri = "file:///data/user/0/com.dynacom.t3/cache/";
  const stagedA = "file:///data/user/0/com.dynacom.t3/cache/qatt-abc-doc.pdf";
  const stagedMissing = "file:///data/user/0/com.dynacom.t3/cache/qatt-missing.pdf";
  const traversal = "file:///data/user/0/com.dynacom.t3/cache/qatt-../secret.txt";
  const outside = "file:///data/user/0/com.dynacom.t3/files/qatt-keep.txt";
  const encodedTraversal = "file:///data/user/0/com.dynacom.t3/cache/qatt-a%2F..%2Fsecret.txt";
  const pickerFile = "file:///data/user/0/com.dynacom.t3/cache/DocumentPicker/picked.pdf";

  const deleted = [];
  const forwarded = [];
  const result = await state.removeAttachmentCacheFiles(
    [stagedA, stagedA, stagedMissing, traversal, outside, encodedTraversal, pickerFile],
    {
      cacheDirUri,
      createFile: (uri) => ({
        uri,
        exists: uri !== stagedMissing,
        delete: () => {
          deleted.push(uri);
        },
      }),
      removePickerCacheFiles: async (uris) => {
        forwarded.push(...uris);
      },
    },
  );

  assert.deepEqual(deleted, [stagedA]);
  assert.deepEqual(result.deletedStaged, [stagedA]);
  assert.deepEqual(forwarded, [traversal, outside, encodedTraversal, pickerFile]);
  assert.equal(state.isStagedAttachmentCacheUri(stagedA, cacheDirUri), true);
  assert.equal(state.isStagedAttachmentCacheUri(traversal, cacheDirUri), false);
  assert.equal(state.isStagedAttachmentCacheUri(outside, cacheDirUri), false);
  assert.equal(state.isStagedAttachmentCacheUri(encodedTraversal, cacheDirUri), false);
  assert.equal(state.isStagedAttachmentCacheUri(pickerFile, cacheDirUri), false);
});

test("mo-fnlywm: runAttachmentUploadLifecycle keeps cached fallback file on abort/failure for retry, and deletes on success or removal", async () => {
  const state = await import(
    "../overlay/apps/mobile/src/features/infinity/attachmentState.ts"
  );
  const contentUri = "content://com.google.android.apps.docs.storage/document/video-1";
  const stagedUri = "file:///data/user/0/com.dynacom.t3/cache/qatt-1-report.pdf";

  // 1. Direct HTTP 413 fails WITHOUT cache fallback or cache copy.
  {
    const [item] = state.createPendingAttachmentItems([
      { uri: contentUri, name: "report.pdf", mimeType: "application/pdf", size: 5000 },
    ]);
    let files = [item];
    let copied = 0;
    const deletedCache = [];
    const controller = new AbortController();
    const controllers = new Map([[item.localId, controller]]);
    await state.runAttachmentUploadLifecycle({
      questionId: "q-1",
      item,
      controller,
      controllers,
      removedIds: new Set(),
      commitFiles: (updater) => {
        files = updater(files);
        return files;
      },
      upload: async () => {
        throw Object.assign(new Error("Payload too large"), { status: 413 });
      },
      deleteRemote: async () => {},
      copyToCache: async () => {
        copied += 1;
        return stagedUri;
      },
      removeCacheFiles: async (uris) => {
        deletedCache.push(...uris);
      },
    });
    assert.equal(copied, 0);
    assert.deepEqual(deletedCache, []);
    assert.equal(files[0].status, "error");
    assert.match(files[0].error ?? "", /Payload too large/);
  }

  // 2. Navigate-away abort AFTER fallback copy keeps staged file for Retry.
  let itemAfterAbort;
  {
    const [item] = state.createPendingAttachmentItems([
      { uri: contentUri, name: "report.pdf", mimeType: "application/pdf", size: 5000 },
    ]);
    let files = [item];
    const deletedCache = [];
    const controller = new AbortController();
    const controllers = new Map([[item.localId, controller]]);
    let attempts = 0;
    await state.runAttachmentUploadLifecycle({
      questionId: "q-1",
      item,
      controller,
      controllers,
      removedIds: new Set(),
      commitFiles: (updater) => {
        files = updater(files);
        return files;
      },
      upload: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new TypeError("Network request failed.");
        }
        controller.abort();
        throw Object.assign(new Error("Upload aborted."), { name: "AbortError" });
      },
      deleteRemote: async () => {},
      copyToCache: async () => stagedUri,
      removeCacheFiles: async (uris) => {
        deletedCache.push(...uris);
      },
    });
    assert.equal(files[0].assetUri, stagedUri);
    assert.deepEqual(deletedCache, []);
    assert.equal(controllers.has(item.localId), false);
    itemAfterAbort = files[0];
  }

  // 3. Retry succeeds with staged file and cleans it up (non-image attachment).
  {
    let files = [itemAfterAbort];
    const deletedCache = [];
    const uploadedUris = [];
    const controller = new AbortController();
    const controllers = new Map([[itemAfterAbort.localId, controller]]);
    await state.runAttachmentUploadLifecycle({
      questionId: "q-1",
      item: itemAfterAbort,
      controller,
      controllers,
      removedIds: new Set(),
      commitFiles: (updater) => {
        files = updater(files);
        return files;
      },
      upload: async (_qid, part) => {
        uploadedUris.push(part.uri);
        return {
          id: "att-retried",
          filename: "report.pdf",
          content_type: "application/pdf",
          size_bytes: 5000,
        };
      },
      deleteRemote: async () => {},
      copyToCache: async () => {
        throw new Error("Should reuse stagedUri on retry");
      },
      removeCacheFiles: async (uris) => {
        deletedCache.push(...uris);
      },
    });
    assert.deepEqual(uploadedUris, [stagedUri]);
    assert.equal(files[0].status, "ready");
    assert.equal(files[0].id, "att-retried");
    assert.deepEqual(deletedCache, [stagedUri]);
  }

  // 4. User removal mid-upload deletes staged file AND deletes orphaned remote upload.
  {
    const [item] = state.createPendingAttachmentItems([
      { uri: contentUri, name: "photo.png", mimeType: "image/png", size: 5000 },
    ]);
    let files = [item];
    const removedIds = new Set();
    const deletedCache = [];
    const deletedRemote = [];
    const controller = new AbortController();
    const controllers = new Map([[item.localId, controller]]);
    let attempts = 0;
    await state.runAttachmentUploadLifecycle({
      questionId: "q-1",
      item,
      controller,
      controllers,
      removedIds,
      commitFiles: (updater) => {
        files = updater(files);
        return files;
      },
      upload: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new TypeError("Network request failed.");
        }
        removedIds.add(item.localId);
        controller.abort();
        return { id: "att-orphan", filename: "photo.png", content_type: "image/png", size_bytes: 5000 };
      },
      deleteRemote: async (qid, attId) => {
        deletedRemote.push({ qid, attId });
      },
      copyToCache: async () => stagedUri,
      removeCacheFiles: async (uris) => {
        deletedCache.push(...uris);
      },
    });
    assert.deepEqual(deletedCache, [stagedUri]);
    assert.deepEqual(deletedRemote, [{ qid: "q-1", attId: "att-orphan" }]);
  }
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
