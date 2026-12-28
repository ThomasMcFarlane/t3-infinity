/**
 * Durable persistence for in-progress voice recordings, live voice transcripts,
 * and composer drafts across reloads and crashes (mo-6kuonr).
 *
 * Storage layout:
 * - localStorage (`t3-infinity.composer-draft.v1:<ownerKey>`) for composer drafts
 * - localStorage (`t3-infinity.voice-transcript.v1:<ownerKey>`) for live voice transcripts & metadata
 * - IndexedDB (`t3-infinity-voice-recovery`, store `recordings`, keyPath `ownerKey`) for audio blobs
 *
 * All operations are strictly bounded and fail-safe (never throw on QuotaExceededError,
 * private browsing, or missing storage APIs).
 */

export const COMPOSER_DRAFT_KEY_PREFIX = "t3-infinity.composer-draft.v1:";
export const VOICE_TRANSCRIPT_KEY_PREFIX = "t3-infinity.voice-transcript.v1:";
export const VOICE_RECOVERY_INDEX_KEY = "t3-infinity.voice-draft-index.v1";
export const VOICE_AUDIO_DB_NAME = "t3-infinity-voice-recovery";
export const VOICE_AUDIO_DB_VERSION = 1;
export const VOICE_AUDIO_STORE_NAME = "recordings";

export const MAX_COMPOSER_DRAFT_CHARS = 65_536;
export const MAX_VOICE_TRANSCRIPT_CHARS = 65_536;
export const MAX_VOICE_AUDIO_BYTES = 50 * 1024 * 1024; // 50 MiB per thread
export const MAX_PERSISTED_THREADS = 30;
export const RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DRAFT_SAVE_DEBOUNCE_MS = 250;
export const RECOVERY_BANNER_ID = "t3-voice-draft-recovery-banner";

function getSafeStorage(storageImpl = undefined) {
  if (storageImpl !== undefined) return storageImpl;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function getSafeIndexedDb(indexedDbImpl = undefined) {
  if (indexedDbImpl !== undefined) return indexedDbImpl;
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

export function normaliseOwnerKey(ownerKey) {
  if (typeof ownerKey !== "string") return null;
  const trimmed = ownerKey.trim();
  if (!trimmed || trimmed.length > 512) return null;
  return trimmed;
}

function boundText(text, maxChars, { keepEnd = false } = {}) {
  if (typeof text !== "string") return "";
  if (text.length <= maxChars) return text;
  return keepEnd ? text.slice(-maxChars) : text.slice(0, maxChars);
}

function readJson(storage, key) {
  if (!storage || typeof storage.getItem !== "function") return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeJson(storage, key, value) {
  if (!storage || typeof storage.setItem !== "function") return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function removeKey(storage, key) {
  if (!storage || typeof storage.removeItem !== "function") return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function isExpired(record, nowMs) {
  if (!record || typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) {
    return true;
  }
  return nowMs - record.updatedAt > RECOVERY_TTL_MS;
}

function touchIndex(storage, ownerKey, nowMs) {
  const raw = readJson(storage, VOICE_RECOVERY_INDEX_KEY);
  const entries = Array.isArray(raw?.entries) ? raw.entries : [];
  const filtered = entries.filter(
    (item) =>
      item &&
      typeof item.ownerKey === "string" &&
      item.ownerKey !== ownerKey &&
      typeof item.updatedAt === "number" &&
      nowMs - item.updatedAt <= RECOVERY_TTL_MS,
  );
  filtered.push({ ownerKey, updatedAt: nowMs });

  const evicted = [];
  while (filtered.length > MAX_PERSISTED_THREADS) {
    const oldest = filtered.shift();
    if (oldest?.ownerKey) evicted.push(oldest.ownerKey);
  }
  for (const oldKey of evicted) {
    removeKey(storage, `${COMPOSER_DRAFT_KEY_PREFIX}${oldKey}`);
    removeKey(storage, `${VOICE_TRANSCRIPT_KEY_PREFIX}${oldKey}`);
  }
  writeJson(storage, VOICE_RECOVERY_INDEX_KEY, { entries: filtered });
}

export function persistComposerDraft(
  ownerKey,
  text,
  { storageImpl = undefined, now = () => Date.now() } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return false;
  if (typeof text !== "string") return false;
  if (!text.trim()) {
    return clearComposerDraft(key, { storageImpl: storage });
  }
  const bounded = boundText(text, MAX_COMPOSER_DRAFT_CHARS, { keepEnd: false });
  const nowMs = now();
  const ok = writeJson(storage, `${COMPOSER_DRAFT_KEY_PREFIX}${key}`, {
    ownerKey: key,
    text: bounded,
    updatedAt: nowMs,
  });
  if (ok) touchIndex(storage, key, nowMs);
  return ok;
}

export function loadComposerDraft(
  ownerKey,
  { storageImpl = undefined, now = () => Date.now() } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return null;
  const storageKey = `${COMPOSER_DRAFT_KEY_PREFIX}${key}`;
  const record = readJson(storage, storageKey);
  if (!record || typeof record.text !== "string" || !record.text.trim()) return null;
  if (isExpired(record, now())) {
    removeKey(storage, storageKey);
    return null;
  }
  return {
    ownerKey: key,
    text: boundText(record.text, MAX_COMPOSER_DRAFT_CHARS, { keepEnd: false }),
    updatedAt: record.updatedAt,
  };
}

export function clearComposerDraft(ownerKey, { storageImpl = undefined } = {}) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return false;
  return removeKey(storage, `${COMPOSER_DRAFT_KEY_PREFIX}${key}`);
}

export function persistVoiceTranscript(
  ownerKey,
  text,
  {
    storageImpl = undefined,
    now = () => Date.now(),
    phase = "recording",
    mimeType = null,
    hasAudio = null,
    force = false,
  } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return false;
  const rawText = typeof text === "string"
    ? text
    : (text && typeof text === "object"
      ? `${typeof text.committed === "string" ? text.committed : ""}${typeof text.tentative === "string" ? text.tentative : ""}`
      : "");
  if (!rawText.trim() && !force) return false;

  const existing = readJson(storage, `${VOICE_TRANSCRIPT_KEY_PREFIX}${key}`);
  const effectiveText = rawText.trim()
    ? rawText
    : (typeof existing?.text === "string" ? existing.text : "");
  const bounded = boundText(effectiveText, MAX_VOICE_TRANSCRIPT_CHARS, { keepEnd: true });
  const nowMs = now();
  const payload = {
    ownerKey: key,
    text: bounded,
    phase: typeof phase === "string" && phase ? phase : (existing?.phase ?? "recording"),
    mimeType: typeof mimeType === "string" && mimeType ? mimeType : (existing?.mimeType ?? null),
    hasAudio: typeof hasAudio === "boolean" ? hasAudio : Boolean(existing?.hasAudio),
    updatedAt: nowMs,
  };
  const ok = writeJson(storage, `${VOICE_TRANSCRIPT_KEY_PREFIX}${key}`, payload);
  if (ok) touchIndex(storage, key, nowMs);
  return ok;
}

export function loadVoiceTranscript(
  ownerKey,
  { storageImpl = undefined, now = () => Date.now() } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return null;
  const storageKey = `${VOICE_TRANSCRIPT_KEY_PREFIX}${key}`;
  const record = readJson(storage, storageKey);
  if (!record || typeof record.text !== "string") return null;
  if (!record.text.trim() && !record.hasAudio) return null;
  if (isExpired(record, now())) {
    removeKey(storage, storageKey);
    return null;
  }
  return {
    ownerKey: key,
    text: boundText(record.text, MAX_VOICE_TRANSCRIPT_CHARS, { keepEnd: true }),
    phase: typeof record.phase === "string" ? record.phase : "recording",
    mimeType: typeof record.mimeType === "string" ? record.mimeType : null,
    hasAudio: Boolean(record.hasAudio),
    updatedAt: record.updatedAt,
  };
}

export function clearVoiceTranscript(ownerKey, { storageImpl = undefined } = {}) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return false;
  return removeKey(storage, `${VOICE_TRANSCRIPT_KEY_PREFIX}${key}`);
}

function openAudioDatabase(indexedDb) {
  return new Promise((resolve, reject) => {
    if (!indexedDb || typeof indexedDb.open !== "function") {
      resolve(null);
      return;
    }
    try {
      const request = indexedDb.open(VOICE_AUDIO_DB_NAME, VOICE_AUDIO_DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = event?.target?.result ?? request.result;
        if (db && typeof db.objectStoreNames?.contains === "function" && !db.objectStoreNames.contains(VOICE_AUDIO_STORE_NAME)) {
          db.createObjectStore(VOICE_AUDIO_STORE_NAME, { keyPath: "ownerKey" });
        }
      };
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    } catch (err) {
      reject(err);
    }
  });
}

function toUint8Array(chunk) {
  if (!chunk) return null;
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return null;
}

function buildBlobFromChunks(chunks, mimeType) {
  if (!Array.isArray(chunks) || chunks.length === 0) return null;
  if (typeof Blob !== "function") return null;
  try {
    return new Blob(chunks, mimeType ? { type: mimeType } : undefined);
  } catch {
    return null;
  }
}

export function createVoiceAudioStore({
  indexedDbImpl = undefined,
  storageImpl = undefined,
  now = () => Date.now(),
  maxBytes = MAX_VOICE_AUDIO_BYTES,
} = {}) {
  let dbPromise = null;
  const activeChunksByOwner = new Map();

  function getDb() {
    if (!dbPromise) {
      const idb = getSafeIndexedDb(indexedDbImpl);
      if (!idb) return Promise.resolve(null);
      dbPromise = openAudioDatabase(idb).catch(() => {
        dbPromise = null;
        return null;
      });
    }
    return dbPromise;
  }

  async function writeRecord(record) {
    const db = await getDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VOICE_AUDIO_STORE_NAME, "readwrite");
        const store = tx.objectStore(VOICE_AUDIO_STORE_NAME);
        const req = store.put(record);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function readRecord(ownerKey) {
    const db = await getDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VOICE_AUDIO_STORE_NAME, "readonly");
        const store = tx.objectStore(VOICE_AUDIO_STORE_NAME);
        const req = store.get(ownerKey);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
        tx.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function deleteRecord(ownerKey) {
    const db = await getDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VOICE_AUDIO_STORE_NAME, "readwrite");
        const store = tx.objectStore(VOICE_AUDIO_STORE_NAME);
        const req = store.delete(ownerKey);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function startSession(ownerKey, { mimeType = "audio/webm" } = {}) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key) return false;
    activeChunksByOwner.set(key, {
      chunks: [],
      size: 0,
      mimeType: typeof mimeType === "string" && mimeType ? mimeType : "audio/webm",
    });
    return true;
  }

  async function appendChunk(ownerKey, chunk, { mimeType = null } = {}) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key || !chunk) return false;
    const chunkSize = typeof chunk.size === "number"
      ? chunk.size
      : (typeof chunk.byteLength === "number" ? chunk.byteLength : 0);
    if (chunkSize <= 0) return false;

    let session = activeChunksByOwner.get(key);
    if (!session) {
      session = {
        chunks: [],
        size: 0,
        mimeType: mimeType || chunk.type || "audio/webm",
      };
      activeChunksByOwner.set(key, session);
    }
    if (mimeType) session.mimeType = mimeType;
    else if (chunk.type) session.mimeType = chunk.type;

    if (session.size + chunkSize > maxBytes) {
      return false;
    }

    session.chunks.push(chunk);
    session.size += chunkSize;

    const nowMs = now();
    const record = {
      ownerKey: key,
      mimeType: session.mimeType,
      size: session.size,
      chunkCount: session.chunks.length,
      chunks: session.chunks.slice(),
      updatedAt: nowMs,
    };
    const saved = await writeRecord(record);
    if (saved) {
      persistVoiceTranscript(key, "", {
        storageImpl,
        now,
        mimeType: session.mimeType,
        hasAudio: true,
        force: true,
      });
    }
    return saved;
  }

  async function persistBlob(ownerKey, blob, { mimeType = null } = {}) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key || !blob) return false;
    const size = typeof blob.size === "number"
      ? blob.size
      : (typeof blob.byteLength === "number" ? blob.byteLength : 0);
    if (size <= 0 || size > maxBytes) return false;
    const resolvedMime = mimeType || blob.type || "audio/webm";
    const nowMs = now();
    const record = {
      ownerKey: key,
      mimeType: resolvedMime,
      size,
      chunkCount: 1,
      chunks: [blob],
      updatedAt: nowMs,
    };
    const saved = await writeRecord(record);
    if (saved) {
      persistVoiceTranscript(key, "", {
        storageImpl,
        now,
        mimeType: resolvedMime,
        hasAudio: true,
        force: true,
      });
    }
    return saved;
  }

  async function getRecording(ownerKey) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key) return null;
    const record = await readRecord(key);
    if (!record) return null;
    if (isExpired(record, now())) {
      await deleteRecord(key);
      return null;
    }
    const chunks = Array.isArray(record.chunks) ? record.chunks : [];
    const blob = buildBlobFromChunks(chunks, record.mimeType || "audio/webm")
      ?? (chunks.length === 1 ? chunks[0] : null);
    return {
      ownerKey: key,
      mimeType: record.mimeType || "audio/webm",
      size: typeof record.size === "number" ? record.size : 0,
      chunkCount: typeof record.chunkCount === "number" ? record.chunkCount : chunks.length,
      chunks,
      blob,
      updatedAt: record.updatedAt,
    };
  }

  async function clearRecording(ownerKey) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key) return false;
    activeChunksByOwner.delete(key);
    return deleteRecord(key);
  }

  function attachMediaRecorder(ownerKey, recorder) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key || !recorder || typeof recorder.addEventListener !== "function") {
      return () => {};
    }
    startSession(key, { mimeType: recorder.mimeType || "audio/webm" });
    const onDataAvailable = (event) => {
      if (event?.data) {
        void appendChunk(key, event.data, { mimeType: recorder.mimeType || event.data.type || "audio/webm" });
      }
    };
    recorder.addEventListener("dataavailable", onDataAvailable);
    return () => {
      recorder.removeEventListener?.("dataavailable", onDataAvailable);
    };
  }

  return {
    startSession,
    appendChunk,
    persistBlob,
    getRecording,
    clearRecording,
    attachMediaRecorder,
    _toUint8Array: toUint8Array,
  };
}

let sharedVoiceAudioStore = null;
export function getSharedVoiceAudioStore() {
  if (!sharedVoiceAudioStore) {
    sharedVoiceAudioStore = createVoiceAudioStore();
  }
  return sharedVoiceAudioStore;
}

export function clearThreadVoiceRecovery(ownerKey, { storageImpl = undefined, audioStore = getSharedVoiceAudioStore() } = {}) {
  clearVoiceTranscript(ownerKey, { storageImpl });
  return audioStore.clearRecording(ownerKey);
}

export function clearThreadAllDraftRecovery(ownerKey, { storageImpl = undefined, audioStore = getSharedVoiceAudioStore() } = {}) {
  clearComposerDraft(ownerKey, { storageImpl });
  clearVoiceTranscript(ownerKey, { storageImpl });
  return audioStore.clearRecording(ownerKey);
}

export async function loadThreadRecoverySnapshot(
  ownerKey,
  { storageImpl = undefined, audioStore = getSharedVoiceAudioStore(), now = () => Date.now() } = {},
) {
  const draft = loadComposerDraft(ownerKey, { storageImpl, now });
  const transcript = loadVoiceTranscript(ownerKey, { storageImpl, now });
  const recording = await audioStore.getRecording(ownerKey).catch(() => null);
  if (!draft && !transcript?.text?.trim() && !recording) return null;
  return {
    ownerKey: normaliseOwnerKey(ownerKey),
    draft,
    transcript,
    recording,
  };
}

export function resolveActiveThreadChatKey(element = null, windowImpl = globalThis.window ?? null) {
  if (element && typeof element.closest === "function") {
    const pane = element.closest("[data-t3-split-chat]");
    const splitKey = pane?.dataset?.t3SplitChat ?? pane?.getAttribute?.("data-t3-split-chat");
    if (typeof splitKey === "string" && splitKey.trim()) return splitKey.trim();
  }
  const pathname = windowImpl?.location?.pathname;
  if (typeof pathname === "string" && pathname.length > 1) {
    return `route:${pathname}`;
  }
  return null;
}

function readEditableText(element) {
  if (!element) return "";
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA" || tag === "INPUT") {
    return typeof element.value === "string" ? element.value : "";
  }
  return typeof element.innerText === "string" && element.innerText.length > 0
    ? element.innerText
    : (typeof element.textContent === "string" ? element.textContent : "");
}

function writeEditableText(element, text, documentImpl = globalThis.document ?? null, windowImpl = globalThis.window ?? null) {
  if (!element || typeof text !== "string") return false;
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA" || tag === "INPUT") {
    element.value = text;
    if (typeof Event === "function" && typeof element.dispatchEvent === "function") {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return true;
  }
  try {
    element.focus?.();
    if (typeof documentImpl?.createRange === "function" && typeof windowImpl?.getSelection === "function") {
      const range = documentImpl.createRange();
      range.selectNodeContents(element);
      const sel = windowImpl.getSelection();
      sel?.removeAllRanges?.();
      sel?.addRange?.(range);
      if (typeof documentImpl.execCommand === "function") {
        const ok = documentImpl.execCommand("insertText", false, text);
        if (ok) return true;
      }
    }
  } catch {
    // Fallback below
  }
  element.textContent = text;
  if (typeof Event === "function" && typeof element.dispatchEvent === "function") {
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return true;
}

export function showRecoveryBanner({
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
  ownerKey,
  recoveredText = "",
  recording = null,
  autoRestored = false,
  onRestore = null,
  onDismiss = null,
} = {}) {
  const doc = documentImpl;
  if (!doc || typeof doc.createElement !== "function" || !doc.body) return null;

  const existing = doc.getElementById?.(RECOVERY_BANNER_ID);
  if (existing && typeof existing.remove === "function") existing.remove();

  const banner = doc.createElement("div");
  banner.id = RECOVERY_BANNER_ID;
  banner.setAttribute("role", "status");
  banner.setAttribute("data-t3-recovery-owner", ownerKey || "");
  banner.style.cssText = [
    "position:fixed",
    "bottom:84px",
    "right:16px",
    "z-index:9999",
    "max-width:360px",
    "padding:10px 12px",
    "border-radius:10px",
    "border:1px solid rgba(255,255,255,0.16)",
    "background:rgba(18,20,26,0.96)",
    "color:#f3f4f6",
    "font-size:12px",
    "line-height:1.4",
    "box-shadow:0 8px 24px rgba(0,0,0,0.45)",
    "display:flex",
    "flex-direction:column",
    "gap:8px",
  ].join(";");

  const title = doc.createElement("div");
  title.style.cssText = "font-weight:600;display:flex;align-items:center;justify-content:space-between;gap:8px;";
  title.textContent = autoRestored
    ? "Draft / voice note recovered"
    : "Unsent draft / voice note found";
  banner.appendChild(title);

  const actions = doc.createElement("div");
  actions.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";

  const makeButton = (label, onClick) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.style.cssText = [
      "padding:4px 8px",
      "border-radius:6px",
      "border:1px solid rgba(255,255,255,0.2)",
      "background:rgba(255,255,255,0.08)",
      "color:#f9fafb",
      "font-size:11px",
      "cursor:pointer",
    ].join(";");
    btn.addEventListener("click", onClick);
    return btn;
  };

  if (!autoRestored && recoveredText && typeof onRestore === "function") {
    actions.appendChild(makeButton("Restore", () => {
      onRestore();
      banner.remove?.();
    }));
  }

  if (recoveredText) {
    actions.appendChild(makeButton("Copy text", () => {
      try {
        void windowImpl?.navigator?.clipboard?.writeText?.(recoveredText);
      } catch {
        // Ignore clipboard errors.
      }
    }));
  }

  if (recording?.blob && typeof URL?.createObjectURL === "function") {
    actions.appendChild(makeButton("Download audio", () => {
      try {
        const url = URL.createObjectURL(recording.blob);
        const a = doc.createElement("a");
        a.href = url;
        const ext = (recording.mimeType || "").includes("ogg") ? "ogg"
          : (recording.mimeType || "").includes("wav") ? "wav"
            : (recording.mimeType || "").includes("mp4") ? "m4a" : "webm";
        a.download = `t3-voice-recovery-${Date.now()}.${ext}`;
        doc.body.appendChild(a);
        a.click();
        a.remove?.();
        setTimeout(() => URL.revokeObjectURL?.(url), 5000);
      } catch {
        // Ignore download errors.
      }
    }));
  }

  actions.appendChild(makeButton("Dismiss", () => {
    onDismiss?.();
    banner.remove?.();
  }));

  banner.appendChild(actions);
  doc.body.appendChild(banner);
  return banner;
}

export function installComposerDraftPersistence({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  storageImpl = undefined,
  audioStore = getSharedVoiceAudioStore(),
  isComposerElement = (el) => Boolean(
    el?.closest?.('[data-chat-composer-form="true"], [data-chat-composer-stack="true"]')
    && (el.tagName === "TEXTAREA" || el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true" || el.getAttribute?.("contenteditable") === ""),
  ),
  debounceMs = DRAFT_SAVE_DEBOUNCE_MS,
  now = () => Date.now(),
} = {}) {
  if (!windowImpl || !documentImpl || typeof documentImpl.addEventListener !== "function") {
    return () => {};
  }

  const timersByOwner = new Map();
  const latestTextByOwner = new Map();
  const restoredOwners = new Set();

  function flushOwner(ownerKey) {
    const timer = timersByOwner.get(ownerKey);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersByOwner.delete(ownerKey);
    }
    if (!latestTextByOwner.has(ownerKey)) return;
    const text = latestTextByOwner.get(ownerKey);
    persistComposerDraft(ownerKey, text, { storageImpl, now });
  }

  function flushAll() {
    for (const ownerKey of [...latestTextByOwner.keys()]) {
      flushOwner(ownerKey);
    }
  }

  function scheduleSave(ownerKey, text) {
    latestTextByOwner.set(ownerKey, text);
    const prev = timersByOwner.get(ownerKey);
    if (prev !== undefined) clearTimeout(prev);
    const timer = setTimeout(() => {
      timersByOwner.delete(ownerKey);
      persistComposerDraft(ownerKey, text, { storageImpl, now });
    }, Math.max(0, debounceMs));
    timersByOwner.set(ownerKey, timer);
  }

  function onInputOrChange(event) {
    const target = event?.target;
    if (!target || !isComposerElement(target)) return;
    const ownerKey = resolveActiveThreadChatKey(target, windowImpl);
    if (!ownerKey) return;
    const text = readEditableText(target);
    scheduleSave(ownerKey, text);
  }

  function clearForElement(element) {
    const ownerKey = resolveActiveThreadChatKey(element, windowImpl);
    if (!ownerKey) return;
    const timer = timersByOwner.get(ownerKey);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersByOwner.delete(ownerKey);
    }
    latestTextByOwner.delete(ownerKey);
    restoredOwners.add(ownerKey);
    clearThreadAllDraftRecovery(ownerKey, { storageImpl, audioStore });
  }

  function onSubmit(event) {
    const target = event?.target;
    if (target?.matches?.('[data-chat-composer-form="true"]') || target?.closest?.('[data-chat-composer-form="true"]')) {
      clearForElement(target);
    }
  }

  function onKeyDown(event) {
    if (event?.key !== "Enter" || event.shiftKey || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const target = event?.target;
    if (!target || !isComposerElement(target)) return;
    // Defer briefly so prevented Enter handlers don't wipe drafts.
    setTimeout(() => {
      const text = readEditableText(target);
      if (!text.trim()) {
        clearForElement(target);
      }
    }, 100);
  }

  async function tryRestoreForElement(element) {
    if (!element || !isComposerElement(element)) return false;
    const ownerKey = resolveActiveThreadChatKey(element, windowImpl);
    if (!ownerKey || restoredOwners.has(ownerKey)) return false;
    restoredOwners.add(ownerKey);

    const snapshot = await loadThreadRecoverySnapshot(ownerKey, { storageImpl, audioStore, now });
    if (!snapshot) return false;

    const draftText = snapshot.draft?.text ?? "";
    const transcriptText = snapshot.transcript?.text ?? "";
    const recoveredText = draftText.trim()
      ? (transcriptText.trim() && !draftText.includes(transcriptText.trim())
        ? `${draftText}\n${transcriptText}`
        : draftText)
      : transcriptText;

    const currentText = readEditableText(element);
    let autoRestored = false;
    if (recoveredText.trim() && !currentText.trim()) {
      autoRestored = writeEditableText(element, recoveredText, documentImpl, windowImpl);
    }

    if (snapshot.recording || (recoveredText.trim() && (!autoRestored || transcriptText.trim()))) {
      showRecoveryBanner({
        documentImpl,
        windowImpl,
        ownerKey,
        recoveredText,
        recording: snapshot.recording,
        autoRestored,
        onRestore: () => {
          writeEditableText(element, recoveredText, documentImpl, windowImpl);
        },
        onDismiss: () => {
          clearThreadAllDraftRecovery(ownerKey, { storageImpl, audioStore });
        },
      });
    }
    return autoRestored || Boolean(snapshot.recording);
  }

  function scanComposers() {
    const candidates = documentImpl.querySelectorAll?.(
      '[data-chat-composer-form="true"] textarea, [data-chat-composer-form="true"] [contenteditable="true"], [data-chat-composer-form="true"] [contenteditable=""]',
    );
    if (!candidates) return;
    for (const el of candidates) {
      void tryRestoreForElement(el);
    }
  }

  documentImpl.addEventListener("input", onInputOrChange, true);
  documentImpl.addEventListener("change", onInputOrChange, true);
  documentImpl.addEventListener("submit", onSubmit, true);
  documentImpl.addEventListener("keydown", onKeyDown, true);
  windowImpl.addEventListener?.("pagehide", flushAll);
  windowImpl.addEventListener?.("beforeunload", flushAll);

  let observer = null;
  if (typeof MutationObserver === "function" && documentImpl.body) {
    observer = new MutationObserver(() => scanComposers());
    observer.observe(documentImpl.body, { childList: true, subtree: true });
  }
  scanComposers();

  return () => {
    flushAll();
    documentImpl.removeEventListener("input", onInputOrChange, true);
    documentImpl.removeEventListener("change", onInputOrChange, true);
    documentImpl.removeEventListener("submit", onSubmit, true);
    documentImpl.removeEventListener("keydown", onKeyDown, true);
    windowImpl.removeEventListener?.("pagehide", flushAll);
    windowImpl.removeEventListener?.("beforeunload", flushAll);
    observer?.disconnect?.();
  };
}
