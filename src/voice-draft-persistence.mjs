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
export const VOICE_TRANSCRIPT_SAVE_DEBOUNCE_MS = 400;
export const RECOVERY_BANNER_ID = "t3-voice-draft-recovery-banner";
const AUDIO_CHUNK_KEY_SEP = "::chunk::";

export const NON_CHAT_VOICE_TARGET_PREFIXES = Object.freeze([
  "native-question:",
  "momento-question:",
]);

export const NON_CHAT_VOICE_SURFACES = Object.freeze([
  "native-pill",
  "composer-embed",
  "right-panel",
]);

export function isNonChatVoiceTargetId(targetId) {
  if (typeof targetId !== "string") return false;
  const trimmed = targetId.trim();
  if (!trimmed) return false;
  return NON_CHAT_VOICE_TARGET_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function isNonChatVoiceTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (target.isNative === true) return true;
  if (typeof target.surface === "string" && NON_CHAT_VOICE_SURFACES.includes(target.surface)) {
    return true;
  }
  if (isNonChatVoiceTargetId(target.targetId)) return true;
  return false;
}

const pendingTranscriptsByOwner = new Map();
const activeDraftClearHooks = new Set();

function notifyDraftCleared(ownerKey) {
  for (const hook of activeDraftClearHooks) {
    try {
      hook(ownerKey);
    } catch {
      // Ignore hook errors.
    }
  }
}

function audioChunkKey(ownerKey, seq) {
  return `${ownerKey}${AUDIO_CHUNK_KEY_SEP}${seq}`;
}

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

function isQuotaExceededError(err) {
  if (!err) return false;
  return (
    err.name === "QuotaExceededError"
    || err.name === "NS_ERROR_DOM_QUOTA_REACHED"
    || err.code === 22
    || err.code === 1014
  );
}

function evictOldestFromIndex(storage, { onEvict = null, excludeKey = null } = {}) {
  const raw = readJson(storage, VOICE_RECOVERY_INDEX_KEY);
  const entries = Array.isArray(raw?.entries) ? raw.entries : [];
  if (entries.length === 0) return false;

  const idx = entries.findIndex(
    (item) =>
      item
      && typeof item.ownerKey === "string"
      && `${COMPOSER_DRAFT_KEY_PREFIX}${item.ownerKey}` !== excludeKey
      && `${VOICE_TRANSCRIPT_KEY_PREFIX}${item.ownerKey}` !== excludeKey,
  );
  if (idx < 0) return false;

  const [oldest] = entries.splice(idx, 1);
  if (oldest?.ownerKey) {
    removeKey(storage, `${COMPOSER_DRAFT_KEY_PREFIX}${oldest.ownerKey}`);
    removeKey(storage, `${VOICE_TRANSCRIPT_KEY_PREFIX}${oldest.ownerKey}`);
    notifyEvict(oldest.ownerKey, onEvict);
  }
  try {
    storage.setItem(VOICE_RECOVERY_INDEX_KEY, JSON.stringify({ entries }));
  } catch {
    // Best-effort index update under quota pressure.
  }
  return true;
}

function notifyEvict(ownerKey, onEvict) {
  if (typeof onEvict === "function") {
    try {
      onEvict(ownerKey);
    } catch {
      // Ignore eviction callback errors.
    }
    return;
  }
  if (sharedVoiceAudioStore) {
    void sharedVoiceAudioStore.clearRecording(ownerKey).catch?.(() => {});
  }
}

function writeJson(storage, key, value, { onEvict = null } = {}) {
  if (!storage || typeof storage.setItem !== "function") return false;
  let serialised;
  try {
    serialised = JSON.stringify(value);
  } catch {
    return false;
  }
  try {
    storage.setItem(key, serialised);
    return true;
  } catch (err) {
    if (!isQuotaExceededError(err) || key === VOICE_RECOVERY_INDEX_KEY) {
      return false;
    }
    const evicted = evictOldestFromIndex(storage, { onEvict, excludeKey: key });
    if (!evicted) return false;
    try {
      storage.setItem(key, serialised);
      return true;
    } catch {
      return false;
    }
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

function touchIndex(storage, ownerKey, nowMs, { onEvict = null } = {}) {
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
    notifyEvict(oldKey, onEvict);
  }
  writeJson(storage, VOICE_RECOVERY_INDEX_KEY, { entries: filtered }, { onEvict });
}

export function persistComposerDraft(
  ownerKey,
  text,
  { storageImpl = undefined, now = () => Date.now(), onEvict = null } = {},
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
  }, { onEvict });
  if (ok) touchIndex(storage, key, nowMs, { onEvict });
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
  if (!key) return false;
  notifyDraftCleared(key);
  const storage = getSafeStorage(storageImpl);
  if (!storage) return false;
  return removeKey(storage, `${COMPOSER_DRAFT_KEY_PREFIX}${key}`);
}

function extractTranscriptText(text) {
  if (typeof text === "string") return text;
  if (text && typeof text === "object") {
    return `${typeof text.committed === "string" ? text.committed : ""}${typeof text.tentative === "string" ? text.tentative : ""}`;
  }
  return "";
}

export function cancelPendingVoiceTranscript(ownerKey) {
  const key = normaliseOwnerKey(ownerKey);
  if (!key) return false;
  const pending = pendingTranscriptsByOwner.get(key);
  if (!pending) return false;
  if (pending.timer !== undefined) clearTimeout(pending.timer);
  pendingTranscriptsByOwner.delete(key);
  return true;
}

export function schedulePersistVoiceTranscript(
  ownerKey,
  text,
  {
    storageImpl = undefined,
    now = () => Date.now(),
    phase = "recording",
    mimeType = null,
    hasAudio = null,
    force = false,
    onEvict = null,
    debounceMs = VOICE_TRANSCRIPT_SAVE_DEBOUNCE_MS,
    targetId = null,
    surface = null,
    isNative = false,
  } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  if (!key) return false;
  if (isNonChatVoiceTargetId(key) || isNonChatVoiceTarget({ targetId, surface, isNative })) {
    cancelPendingVoiceTranscript(key);
    return false;
  }
  const rawText = extractTranscriptText(text);
  if (!rawText.trim() && !force) return false;

  const existing = pendingTranscriptsByOwner.get(key);
  if (existing?.timer !== undefined) {
    clearTimeout(existing.timer);
  }
  const entry = {
    text: rawText,
    options: { storageImpl, now, phase, mimeType, hasAudio, force, onEvict, targetId, surface, isNative },
    timer: undefined,
  };
  entry.timer = setTimeout(() => {
    const current = pendingTranscriptsByOwner.get(key);
    if (current !== entry) return;
    pendingTranscriptsByOwner.delete(key);
    persistVoiceTranscript(key, entry.text, entry.options);
  }, Math.max(0, debounceMs));
  pendingTranscriptsByOwner.set(key, entry);
  return true;
}

export function flushVoiceTranscript(ownerKey, { storageImpl = undefined } = {}) {
  const key = normaliseOwnerKey(ownerKey);
  if (!key) return false;
  const pending = pendingTranscriptsByOwner.get(key);
  if (!pending) return false;
  if (pending.timer !== undefined) clearTimeout(pending.timer);
  pendingTranscriptsByOwner.delete(key);
  const opts = storageImpl !== undefined
    ? { ...pending.options, storageImpl }
    : pending.options;
  return persistVoiceTranscript(key, pending.text, opts);
}

export function flushAllPendingVoiceTranscripts() {
  for (const ownerKey of [...pendingTranscriptsByOwner.keys()]) {
    flushVoiceTranscript(ownerKey);
  }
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
    onEvict = null,
    targetId = null,
    surface = null,
    isNative = false,
  } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  if (!key) return false;
  if (isNonChatVoiceTargetId(key) || isNonChatVoiceTarget({ targetId, surface, isNative })) {
    cancelPendingVoiceTranscript(key);
    return false;
  }
  const storage = getSafeStorage(storageImpl);
  if (!storage) return false;
  const rawText = extractTranscriptText(text);
  if (!rawText.trim() && !force) return false;

  // Cancel any stale pending interim write so it cannot overwrite this write.
  cancelPendingVoiceTranscript(key);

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
  const ok = writeJson(storage, `${VOICE_TRANSCRIPT_KEY_PREFIX}${key}`, payload, { onEvict });
  if (ok) touchIndex(storage, key, nowMs, { onEvict });
  return ok;
}

export function loadVoiceTranscript(
  ownerKey,
  { storageImpl = undefined, now = () => Date.now() } = {},
) {
  const key = normaliseOwnerKey(ownerKey);
  const storage = getSafeStorage(storageImpl);
  if (!key || !storage) return null;
  if (isNonChatVoiceTargetId(key)) return null;
  const storageKey = `${VOICE_TRANSCRIPT_KEY_PREFIX}${key}`;
  const record = readJson(storage, storageKey);
  if (!record || typeof record.text !== "string") return null;
  // Self-heal any legacy leaked non-chat transcript records saved under a chatKey.
  if (isNonChatVoiceTarget({
    targetId: record.targetId,
    surface: record.surface,
    isNative: record.isNative,
  })) {
    removeKey(storage, storageKey);
    return null;
  }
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
  if (!key) return false;
  cancelPendingVoiceTranscript(key);
  const storage = getSafeStorage(storageImpl);
  if (!storage) return false;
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
  maxActiveSessions = MAX_PERSISTED_THREADS,
} = {}) {
  let dbPromise = null;
  let sweptOnOpen = false;
  const activeChunksByOwner = new Map();

  function getAllRecords(db) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VOICE_AUDIO_STORE_NAME, "readonly");
        const store = tx.objectStore(VOICE_AUDIO_STORE_NAME);
        if (typeof store.getAll === "function") {
          const req = store.getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
          tx.onerror = () => resolve([]);
          return;
        }
        resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function deleteKeys(db, keys) {
    if (!keys.length) return true;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VOICE_AUDIO_STORE_NAME, "readwrite");
        const store = tx.objectStore(VOICE_AUDIO_STORE_NAME);
        let remaining = keys.length;
        let ok = true;
        const done = () => {
          remaining -= 1;
          if (remaining === 0) resolve(ok);
        };
        for (const k of keys) {
          const req = store.delete(k);
          req.onsuccess = done;
          req.onerror = () => {
            ok = false;
            done();
          };
        }
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function sweepExpiredInternal(db) {
    const records = await getAllRecords(db);
    if (!records.length) return 0;
    const nowMs = now();
    const toDelete = new Set();
    for (const record of records) {
      if (!record || typeof record.ownerKey !== "string") continue;
      if (!isExpired(record, nowMs)) continue;
      toDelete.add(record.ownerKey);
      if (record.kind !== "chunk" && typeof record.chunkCount === "number" && record.chunkCount > 0) {
        for (let i = 0; i < record.chunkCount; i += 1) {
          toDelete.add(audioChunkKey(record.ownerKey, i));
        }
      }
    }
    if (toDelete.size === 0) return 0;
    await deleteKeys(db, [...toDelete]);
    return toDelete.size;
  }

  function getDb() {
    if (!dbPromise) {
      const idb = getSafeIndexedDb(indexedDbImpl);
      if (!idb) return Promise.resolve(null);
      dbPromise = openAudioDatabase(idb)
        .then((db) => {
          if (db && !sweptOnOpen) {
            sweptOnOpen = true;
            void sweepExpiredInternal(db).catch(() => {});
          }
          return db;
        })
        .catch(() => {
          dbPromise = null;
          return null;
        });
    }
    return dbPromise;
  }

  async function sweepExpired() {
    const db = await getDb();
    if (!db) return 0;
    return sweepExpiredInternal(db);
  }

  function boundActiveSessions(keepKey) {
    if (activeChunksByOwner.has(keepKey)) {
      const existing = activeChunksByOwner.get(keepKey);
      activeChunksByOwner.delete(keepKey);
      activeChunksByOwner.set(keepKey, existing);
      return;
    }
    while (activeChunksByOwner.size >= maxActiveSessions) {
      const oldestKey = activeChunksByOwner.keys().next().value;
      if (oldestKey === undefined) break;
      activeChunksByOwner.delete(oldestKey);
    }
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
    return deleteKeys(db, [ownerKey]);
  }

  async function deleteRecordingAndChunks(ownerKey, knownChunkCount = 0) {
    const db = await getDb();
    if (!db) return false;
    const keys = [ownerKey];
    for (let i = 0; i < knownChunkCount; i += 1) {
      keys.push(audioChunkKey(ownerKey, i));
    }
    return deleteKeys(db, keys);
  }

  function startSession(ownerKey, { mimeType = "audio/webm" } = {}) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key) return false;
    boundActiveSessions(key);
    activeChunksByOwner.set(key, {
      nextSeq: 0,
      size: 0,
      mimeType: typeof mimeType === "string" && mimeType ? mimeType : "audio/webm",
      updatedAt: now(),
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
      boundActiveSessions(key);
      session = {
        nextSeq: 0,
        size: 0,
        mimeType: mimeType || chunk.type || "audio/webm",
        updatedAt: now(),
      };
      activeChunksByOwner.set(key, session);
    } else {
      // Refresh LRU position.
      boundActiveSessions(key);
    }
    const resolvedMime = mimeType || chunk.type || session.mimeType || "audio/webm";
    const nextSize = session.size + chunkSize;
    if (nextSize > maxBytes) {
      return false;
    }

    const seq = session.nextSeq;
    const nowMs = now();
    const chunkKey = audioChunkKey(key, seq);
    const chunkRecord = {
      ownerKey: chunkKey,
      kind: "chunk",
      parentOwnerKey: key,
      seq,
      data: chunk,
      size: chunkSize,
      updatedAt: nowMs,
    };
    const chunkSaved = await writeRecord(chunkRecord);
    if (!chunkSaved) {
      return false;
    }

    const metaRecord = {
      ownerKey: key,
      kind: "meta",
      mimeType: resolvedMime,
      size: nextSize,
      chunkCount: seq + 1,
      updatedAt: nowMs,
    };
    const metaSaved = await writeRecord(metaRecord);
    if (!metaSaved) {
      // Roll back the orphaned chunk write and leave in-memory session untouched.
      await deleteRecord(chunkKey);
      return false;
    }

    session.nextSeq = seq + 1;
    session.size = nextSize;
    session.mimeType = resolvedMime;
    session.updatedAt = nowMs;

    persistVoiceTranscript(key, "", {
      storageImpl,
      now,
      mimeType: resolvedMime,
      hasAudio: true,
      force: true,
      onEvict: (oldKey) => {
        void clearRecording(oldKey);
      },
    });
    return true;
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
    const prevMeta = await readRecord(key);
    const prevChunkCount = typeof prevMeta?.chunkCount === "number" ? prevMeta.chunkCount : 0;

    const chunkKey = audioChunkKey(key, 0);
    const chunkSaved = await writeRecord({
      ownerKey: chunkKey,
      kind: "chunk",
      parentOwnerKey: key,
      seq: 0,
      data: blob,
      size,
      updatedAt: nowMs,
    });
    if (!chunkSaved) return false;

    const metaSaved = await writeRecord({
      ownerKey: key,
      kind: "meta",
      mimeType: resolvedMime,
      size,
      chunkCount: 1,
      updatedAt: nowMs,
    });
    if (!metaSaved) {
      await deleteRecord(chunkKey);
      return false;
    }

    if (prevChunkCount > 1) {
      const db = await getDb();
      if (db) {
        const extraKeys = [];
        for (let i = 1; i < prevChunkCount; i += 1) {
          extraKeys.push(audioChunkKey(key, i));
        }
        void deleteKeys(db, extraKeys);
      }
    }

    boundActiveSessions(key);
    activeChunksByOwner.set(key, {
      nextSeq: 1,
      size,
      mimeType: resolvedMime,
      updatedAt: nowMs,
    });

    persistVoiceTranscript(key, "", {
      storageImpl,
      now,
      mimeType: resolvedMime,
      hasAudio: true,
      force: true,
      onEvict: (oldKey) => {
        void clearRecording(oldKey);
      },
    });
    return true;
  }

  async function getRecording(ownerKey) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key) return null;
    const record = await readRecord(key);
    if (!record) return null;
    const expectedCount = typeof record.chunkCount === "number" ? record.chunkCount : 0;
    if (isExpired(record, now())) {
      await deleteRecordingAndChunks(key, expectedCount);
      return null;
    }
    let chunks;
    if (Array.isArray(record.chunks)) {
      // Legacy inline-chunk record compatibility.
      chunks = record.chunks;
    } else {
      const reads = [];
      for (let i = 0; i < expectedCount; i += 1) {
        reads.push(readRecord(audioChunkKey(key, i)));
      }
      const chunkRecords = await Promise.all(reads);
      chunks = chunkRecords
        .filter((item) => item && item.data !== undefined)
        .map((item) => item.data);
    }
    const blob = buildBlobFromChunks(chunks, record.mimeType || "audio/webm")
      ?? (chunks.length === 1 ? chunks[0] : null);
    return {
      ownerKey: key,
      mimeType: record.mimeType || "audio/webm",
      size: typeof record.size === "number" ? record.size : 0,
      chunkCount: expectedCount || chunks.length,
      chunks,
      blob,
      updatedAt: record.updatedAt,
    };
  }

  async function clearRecording(ownerKey) {
    const key = normaliseOwnerKey(ownerKey);
    if (!key) return false;
    const session = activeChunksByOwner.get(key);
    activeChunksByOwner.delete(key);
    const meta = await readRecord(key);
    const metaCount = typeof meta?.chunkCount === "number" ? meta.chunkCount : 0;
    const sessionCount = typeof session?.nextSeq === "number" ? session.nextSeq : 0;
    const maxCount = Math.max(metaCount, sessionCount);
    return deleteRecordingAndChunks(key, maxCount);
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
    sweepExpired,
    attachMediaRecorder,
    _activeSessionCount: () => activeChunksByOwner.size,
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

function isInsideExcludedComposerWidget(el) {
  return Boolean(
    el && typeof el.closest === "function"
    && (el.closest(".t3-composer-widget-slot") || el.closest(".t3-warm-embed-item")),
  );
}

function isDraftOwnerKey(ownerKey) {
  return typeof ownerKey === "string"
    && (ownerKey.startsWith("route:/draft/") || ownerKey.startsWith("draft:"));
}

function isEnabledSendButton(target) {
  if (!target || typeof target.closest !== "function") return false;
  if (isInsideExcludedComposerWidget(target)) return false;
  const button = target.closest("button, [role='button']");
  if (!button) return false;
  if (isInsideExcludedComposerWidget(button)) return false;
  const inComposerForm = Boolean(button.closest?.('[data-chat-composer-form="true"]'));
  if (!inComposerForm) return false;
  if (button.disabled === true) return false;
  if (button.getAttribute?.("aria-disabled") === "true") return false;
  const typeAttr = typeof button.getAttribute === "function"
    ? button.getAttribute("type")
    : button.type;
  if (typeof typeAttr === "string" && typeAttr.toLowerCase() === "submit") {
    return true;
  }
  const label = [
    button.getAttribute?.("aria-label"),
    button.getAttribute?.("data-testid"),
    button.getAttribute?.("title"),
  ]
    .filter((v) => typeof v === "string" && v.trim())
    .join(" ");
  if (!label) return false;
  if (/\b(cancel|stop|voice|mic|microphone|dictat|record|attach|upload|remove|delete|close|model|mode|reasoning)\b/i.test(label)) {
    return false;
  }
  return /\b(send|submit)\b/i.test(label);
}

export function installComposerDraftPersistence({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  storageImpl = undefined,
  audioStore = getSharedVoiceAudioStore(),
  isComposerElement = (el) => Boolean(
    el
    && !isInsideExcludedComposerWidget(el)
    && el.closest?.('[data-chat-composer-form="true"]')
    && (el.tagName === "TEXTAREA" || el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true" || el.getAttribute?.("contenteditable") === ""),
  ),
  debounceMs = DRAFT_SAVE_DEBOUNCE_MS,
  now = () => Date.now(),
} = {}) {
  if (!windowImpl || !documentImpl || typeof documentImpl.addEventListener !== "function") {
    return () => {};
  }

  const maxRestoredOwners = 256;
  const ENTER_RECHECK_DELAYS_MS = [100, 100, 150, 200, 250, 200];
  const timersByOwner = new Map();
  const latestTextByOwner = new Map();
  const restoredOwners = new Set();
  const ownerGeneration = new Map();
  const pendingEnterChecks = new Map();
  let clearAllGeneration = 0;

  function cancelPendingEnterCheck(ownerKey) {
    if (!ownerKey) return;
    const entry = pendingEnterChecks.get(ownerKey);
    if (!entry) return;
    entry.cancelled = true;
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    pendingEnterChecks.delete(ownerKey);
  }

  function cancelAllPendingEnterChecks() {
    for (const entry of pendingEnterChecks.values()) {
      entry.cancelled = true;
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
      }
    }
    pendingEnterChecks.clear();
  }

  function bumpOwnerGeneration(ownerKey) {
    if (!ownerKey) return 0;
    const next = (ownerGeneration.get(ownerKey) ?? 0) + 1;
    ownerGeneration.delete(ownerKey);
    ownerGeneration.set(ownerKey, next);
    while (ownerGeneration.size > maxRestoredOwners) {
      const oldest = ownerGeneration.keys().next().value;
      if (oldest === undefined) break;
      ownerGeneration.delete(oldest);
    }
    return next;
  }

  function cancelPendingOwner(ownerKey) {
    if (!ownerKey) return;
    cancelPendingEnterCheck(ownerKey);
    const timer = timersByOwner.get(ownerKey);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersByOwner.delete(ownerKey);
    }
    latestTextByOwner.delete(ownerKey);
    bumpOwnerGeneration(ownerKey);
  }

  function cancelAllPendingOwners() {
    cancelAllPendingEnterChecks();
    for (const timer of timersByOwner.values()) {
      clearTimeout(timer);
    }
    timersByOwner.clear();
    latestTextByOwner.clear();
    clearAllGeneration += 1;
    for (const ownerKey of [...ownerGeneration.keys()]) {
      bumpOwnerGeneration(ownerKey);
    }
  }

  activeDraftClearHooks.add(cancelPendingOwner);

  function markOwnerRestored(ownerKey) {
    if (!ownerKey) return;
    if (restoredOwners.has(ownerKey)) {
      restoredOwners.delete(ownerKey);
      restoredOwners.add(ownerKey);
      return;
    }
    restoredOwners.add(ownerKey);
    while (restoredOwners.size > maxRestoredOwners) {
      const oldest = restoredOwners.values().next().value;
      if (oldest === undefined) break;
      restoredOwners.delete(oldest);
    }
  }

  function flushOwner(ownerKey) {
    const timer = timersByOwner.get(ownerKey);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersByOwner.delete(ownerKey);
    }
    if (!latestTextByOwner.has(ownerKey)) return;
    const text = latestTextByOwner.get(ownerKey);
    latestTextByOwner.delete(ownerKey);
    persistComposerDraft(ownerKey, text, { storageImpl, now });
  }

  function flushAll() {
    for (const ownerKey of [...latestTextByOwner.keys()]) {
      flushOwner(ownerKey);
    }
    flushAllPendingVoiceTranscripts();
  }

  function scheduleSave(ownerKey, text) {
    latestTextByOwner.set(ownerKey, text);
    const prev = timersByOwner.get(ownerKey);
    if (prev !== undefined) clearTimeout(prev);
    const timer = setTimeout(() => {
      timersByOwner.delete(ownerKey);
      const pendingText = latestTextByOwner.get(ownerKey);
      latestTextByOwner.delete(ownerKey);
      if (pendingText !== undefined) {
        persistComposerDraft(ownerKey, pendingText, { storageImpl, now });
      }
    }, Math.max(0, debounceMs));
    timersByOwner.set(ownerKey, timer);
  }

  function clearOwner(ownerKey) {
    if (!ownerKey) return;
    cancelPendingOwner(ownerKey);
    markOwnerRestored(ownerKey);
    clearThreadAllDraftRecovery(ownerKey, { storageImpl, audioStore });
    const banner = documentImpl.getElementById?.(RECOVERY_BANNER_ID);
    if (banner && banner.getAttribute?.("data-t3-recovery-owner") === ownerKey) {
      banner.remove?.();
    }
  }

  function onInputOrChange(event) {
    const target = event?.target;
    if (!target || !isComposerElement(target)) return;
    const ownerKey = resolveActiveThreadChatKey(target, windowImpl);
    if (!ownerKey) return;
    const text = readEditableText(target);
    if (!text.trim()) {
      cancelPendingOwner(ownerKey);
      clearComposerDraft(ownerKey, { storageImpl });
      return;
    }
    cancelPendingEnterCheck(ownerKey);
    bumpOwnerGeneration(ownerKey);
    scheduleSave(ownerKey, text);
  }

  function clearForElement(element) {
    const ownerKey = resolveActiveThreadChatKey(element, windowImpl);
    if (!ownerKey) return;
    clearOwner(ownerKey);
  }

  function onSubmit(event) {
    const target = event?.target;
    if (isInsideExcludedComposerWidget(target)) return;
    if (target?.matches?.('[data-chat-composer-form="true"]') || target?.closest?.('[data-chat-composer-form="true"]')) {
      clearForElement(target);
    }
  }

  function onClick(event) {
    const target = event?.target;
    if (!isEnabledSendButton(target)) return;
    const ownerKey = resolveActiveThreadChatKey(target, windowImpl);
    if (!ownerKey) return;
    clearOwner(ownerKey);
  }

  function onKeyDown(event) {
    const isModHeld = Boolean(event?.ctrlKey || event?.metaKey);
    if (event?.key !== "Enter" || event.isComposing || (event.shiftKey && !isModHeld)) {
      return;
    }
    const target = event?.target;
    if (!target || !isComposerElement(target)) return;
    const capturedOwnerKey = resolveActiveThreadChatKey(target, windowImpl);
    if (!capturedOwnerKey) return;
    cancelPendingEnterCheck(capturedOwnerKey);
    const entry = { timer: undefined, cancelled: false };
    pendingEnterChecks.set(capturedOwnerKey, entry);

    const scheduleCheck = (attempt) => {
      const delay = ENTER_RECHECK_DELAYS_MS[attempt];
      if (delay === undefined) {
        if (pendingEnterChecks.get(capturedOwnerKey) === entry) {
          pendingEnterChecks.delete(capturedOwnerKey);
        }
        return;
      }
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        if (entry.cancelled || pendingEnterChecks.get(capturedOwnerKey) !== entry) return;
        const text = readEditableText(target);
        const currentOwnerKey = resolveActiveThreadChatKey(target, windowImpl);
        const ownerChanged = currentOwnerKey !== capturedOwnerKey;
        const draftPromoted =
          target.isConnected === false
          && isDraftOwnerKey(capturedOwnerKey)
          && ownerChanged;
        if (draftPromoted) {
          pendingEnterChecks.delete(capturedOwnerKey);
          clearOwner(capturedOwnerKey);
          return;
        }
        if (ownerChanged) {
          pendingEnterChecks.delete(capturedOwnerKey);
          return;
        }
        if (!text.trim()) {
          pendingEnterChecks.delete(capturedOwnerKey);
          clearOwner(capturedOwnerKey);
          return;
        }
        scheduleCheck(attempt + 1);
      }, delay);
    };
    // Defer briefly and retry bounded times so prevented Enter handlers don't wipe drafts
    // while delayed sends (e.g. worktree/attachment prep) still clear properly.
    scheduleCheck(0);
  }

  function onStorage(event) {
    if (!event) return;
    if (event.key === null) {
      cancelAllPendingOwners();
      return;
    }
    if (typeof event.key !== "string" || event.newValue !== null) return;
    if (event.key.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) {
      const ownerKey = event.key.slice(COMPOSER_DRAFT_KEY_PREFIX.length);
      cancelPendingOwner(ownerKey);
      return;
    }
    if (event.key.startsWith(VOICE_TRANSCRIPT_KEY_PREFIX)) {
      const ownerKey = event.key.slice(VOICE_TRANSCRIPT_KEY_PREFIX.length);
      cancelPendingVoiceTranscript(ownerKey);
    }
  }

  async function tryRestoreForElement(element) {
    if (!element || !isComposerElement(element)) return false;
    const ownerKey = resolveActiveThreadChatKey(element, windowImpl);
    if (!ownerKey || restoredOwners.has(ownerKey)) return false;
    markOwnerRestored(ownerKey);
    const startGen = ownerGeneration.get(ownerKey) ?? 0;
    const startClearAllGen = clearAllGeneration;

    const snapshot = await loadThreadRecoverySnapshot(ownerKey, { storageImpl, audioStore, now });
    if (!snapshot) return false;

    // Abort if the owner was cleared/edited/sent, detached, or switched while awaiting storage.
    if (clearAllGeneration !== startClearAllGen) {
      restoredOwners.delete(ownerKey);
      return false;
    }
    if ((ownerGeneration.get(ownerKey) ?? 0) !== startGen) return false;
    if (element.isConnected === false || resolveActiveThreadChatKey(element, windowImpl) !== ownerKey) {
      restoredOwners.delete(ownerKey);
      return false;
    }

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
          clearOwner(ownerKey);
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
  documentImpl.addEventListener("click", onClick, true);
  documentImpl.addEventListener("keydown", onKeyDown, true);
  windowImpl.addEventListener?.("storage", onStorage);
  windowImpl.addEventListener?.("pagehide", flushAll);
  windowImpl.addEventListener?.("beforeunload", flushAll);

  let observer = null;
  let scanFrame = null;
  const rafImpl = typeof windowImpl?.requestAnimationFrame === "function"
    ? (cb) => windowImpl.requestAnimationFrame(cb)
    : (typeof globalThis.requestAnimationFrame === "function" ? (cb) => globalThis.requestAnimationFrame(cb) : null);
  const cafImpl = typeof windowImpl?.cancelAnimationFrame === "function"
    ? (id) => windowImpl.cancelAnimationFrame(id)
    : (typeof globalThis.cancelAnimationFrame === "function" ? (id) => globalThis.cancelAnimationFrame(id) : null);
  const COMPOSER_SELECTOR = '[data-chat-composer-form="true"] textarea, [data-chat-composer-form="true"] [contenteditable="true"], [data-chat-composer-form="true"] [contenteditable=""]';

  function hasPotentialComposerMount(records) {
    if (!Array.isArray(records) || records.length === 0) return true;
    for (const record of records) {
      const addedNodes = record?.addedNodes;
      if (!addedNodes || addedNodes.length === 0) continue;
      for (const node of addedNodes) {
        if (!node || node.nodeType !== 1) continue;
        const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
        if (
          tag === "TEXTAREA"
          || node.isContentEditable === true
          || node.getAttribute?.("contenteditable") === "true"
          || node.getAttribute?.("contenteditable") === ""
          || node.matches?.('[data-chat-composer-form="true"]')
          || node.matches?.(COMPOSER_SELECTOR)
          || Boolean(node.querySelector?.(COMPOSER_SELECTOR))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function scheduleScanComposers() {
    if (scanFrame !== null) return;
    if (rafImpl) {
      scanFrame = rafImpl(() => {
        scanFrame = null;
        scanComposers();
      });
    } else {
      scanComposers();
    }
  }

  if (typeof MutationObserver === "function" && documentImpl.body) {
    observer = new MutationObserver((records) => {
      if (!hasPotentialComposerMount(records)) return;
      scheduleScanComposers();
    });
    observer.observe(documentImpl.body, { childList: true, subtree: true });
  }
  scanComposers();

  return () => {
    activeDraftClearHooks.delete(cancelPendingOwner);
    cancelAllPendingEnterChecks();
    if (scanFrame !== null && cafImpl) {
      cafImpl(scanFrame);
      scanFrame = null;
    }
    flushAll();
    documentImpl.removeEventListener("input", onInputOrChange, true);
    documentImpl.removeEventListener("change", onInputOrChange, true);
    documentImpl.removeEventListener("submit", onSubmit, true);
    documentImpl.removeEventListener("click", onClick, true);
    documentImpl.removeEventListener("keydown", onKeyDown, true);
    windowImpl.removeEventListener?.("storage", onStorage);
    windowImpl.removeEventListener?.("pagehide", flushAll);
    windowImpl.removeEventListener?.("beforeunload", flushAll);
    observer?.disconnect?.();
  };
}
