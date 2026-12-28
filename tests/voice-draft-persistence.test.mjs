import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  COMPOSER_DRAFT_KEY_PREFIX,
  MAX_COMPOSER_DRAFT_CHARS,
  MAX_PERSISTED_THREADS,
  MAX_VOICE_TRANSCRIPT_CHARS,
  RECOVERY_BANNER_ID,
  RECOVERY_TTL_MS,
  VOICE_AUDIO_STORE_NAME,
  VOICE_TRANSCRIPT_KEY_PREFIX,
  clearComposerDraft,
  clearThreadAllDraftRecovery,
  clearVoiceTranscript,
  createVoiceAudioStore,
  installComposerDraftPersistence,
  loadComposerDraft,
  loadThreadRecoverySnapshot,
  loadVoiceTranscript,
  persistComposerDraft,
  persistVoiceTranscript,
} from "../src/voice-draft-persistence.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    clear() {
      data.clear();
    },
  };
}

function createFakeIndexedDB() {
  const stores = new Map();
  const makeRequest = (executor) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => executor(req));
    return req;
  };
  return {
    stores,
    open(_name, _version) {
      const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        const db = {
          objectStoreNames: {
            contains: (storeName) => stores.has(storeName),
          },
          createObjectStore(storeName) {
            if (!stores.has(storeName)) stores.set(storeName, new Map());
          },
          transaction(storeName, _mode) {
            if (!stores.has(storeName)) stores.set(storeName, new Map());
            const map = stores.get(storeName);
            const tx = { onerror: null };
            tx.objectStore = () => ({
              put(record) {
                return makeRequest((r) => {
                  map.set(record.ownerKey, record);
                  r.result = record.ownerKey;
                  r.onsuccess?.({ target: r });
                });
              },
              get(key) {
                return makeRequest((r) => {
                  r.result = map.get(key);
                  r.onsuccess?.({ target: r });
                });
              },
              delete(key) {
                return makeRequest((r) => {
                  map.delete(key);
                  r.result = undefined;
                  r.onsuccess?.({ target: r });
                });
              },
            });
            return tx;
          },
        };
        req.result = db;
        if (!stores.has(VOICE_AUDIO_STORE_NAME)) {
          req.onupgradeneeded?.({ target: req });
        }
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

function stripCommentsAndStringsForDebuggerScan(source) {
  // Remove block comments and single-line // comments while preserving code structure.
  let out = source.replace(/\/\*[\s\S]*?\*\//g, "");
  out = out.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
  return out;
}

test("mo-6kuonr: zero executable debugger; statements in src/*.mjs, src/*.js, and src/*.py", () => {
  const srcDir = path.join(REPO_ROOT, "src");
  const files = fs.readdirSync(srcDir).filter((f) => /\.(mjs|js|py)$/.test(f)).sort();
  assert.ok(files.length > 0, "Expected source files in src/");

  const hits = [];
  for (const file of files) {
    const content = fs.readFileSync(path.join(srcDir, file), "utf8");
    if (file.endsWith(".py")) {
      // Scan raw python file lines skipping pure comment lines.
      const lines = content.split("\n");
      lines.forEach((line, idx) => {
        if (/^\s*#/.test(line)) return;
        if (/\bdebugger\s*;/.test(line)) {
          hits.push(`${file}:${idx + 1}: ${line.trim()}`);
        }
      });
    } else {
      const cleaned = stripCommentsAndStringsForDebuggerScan(content);
      const lines = cleaned.split("\n");
      lines.forEach((line, idx) => {
        if (/(?:^|[;{}()\s])debugger\s*;/.test(line)) {
          hits.push(`${file}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
  }

  assert.deepEqual(hits, [], `Found executable debugger; statement(s):\n${hits.join("\n")}`);
});

test("mo-6kuonr: .github/workflows/image.yml push trigger paths match pull_request paths", () => {
  const yml = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/image.yml"), "utf8");
  const pushMatch = yml.match(/\n  push:\n([\s\S]*?)\n  pull_request:/);
  const prMatch = yml.match(/\n  pull_request:\n([\s\S]*?)\n  workflow_dispatch:/);
  assert.ok(pushMatch, "Expected push trigger block");
  assert.ok(prMatch, "Expected pull_request trigger block");

  for (const expected of ["Dockerfile", ".dockerignore", "src/**", "package.json", ".github/workflows/image.yml"]) {
    assert.ok(pushMatch[1].includes(`- ${expected}`), `push.paths missing ${expected}`);
    assert.ok(prMatch[1].includes(`- ${expected}`), `pull_request.paths missing ${expected}`);
  }
});

test("mo-6kuonr: composer draft persist, load, bound, expire, LRU evict, and clear", () => {
  const storage = createMemoryStorage();
  let t = 1_000_000;
  const now = () => t;

  assert.equal(persistComposerDraft("hq0:t1", "Long unsent draft", { storageImpl: storage, now }), true);
  assert.equal(storage.data.has(`${COMPOSER_DRAFT_KEY_PREFIX}hq0:t1`), true);
  const loaded = loadComposerDraft("hq0:t1", { storageImpl: storage, now });
  assert.equal(loaded?.text, "Long unsent draft");

  // Size bound
  const huge = "a".repeat(MAX_COMPOSER_DRAFT_CHARS + 500);
  persistComposerDraft("hq0:big", huge, { storageImpl: storage, now });
  assert.equal(loadComposerDraft("hq0:big", { storageImpl: storage, now })?.text.length, MAX_COMPOSER_DRAFT_CHARS);

  // Empty clears
  persistComposerDraft("hq0:t1", "   ", { storageImpl: storage, now });
  assert.equal(loadComposerDraft("hq0:t1", { storageImpl: storage, now }), null);

  // Expiration
  persistComposerDraft("hq0:old", "stale", { storageImpl: storage, now });
  t += RECOVERY_TTL_MS + 1;
  assert.equal(loadComposerDraft("hq0:old", { storageImpl: storage, now }), null);

  // LRU eviction keeps at most MAX_PERSISTED_THREADS
  for (let i = 0; i < MAX_PERSISTED_THREADS + 5; i += 1) {
    t += 1;
    persistComposerDraft(`hq0:lru-${i}`, `draft ${i}`, { storageImpl: storage, now });
  }
  assert.equal(loadComposerDraft("hq0:lru-0", { storageImpl: storage, now }), null);
  assert.equal(loadComposerDraft(`hq0:lru-${MAX_PERSISTED_THREADS + 4}`, { storageImpl: storage, now })?.text, `draft ${MAX_PERSISTED_THREADS + 4}`);

  clearComposerDraft("hq0:big", { storageImpl: storage });
  assert.equal(loadComposerDraft("hq0:big", { storageImpl: storage, now }), null);
});

test("mo-6kuonr: voice transcript persist, stream object, tail bound, and clear", () => {
  const storage = createMemoryStorage();
  const now = () => 2_000_000;

  persistVoiceTranscript("hq0:v1", { committed: "Hello ", tentative: "world" }, { storageImpl: storage, now });
  assert.equal(storage.data.has(`${VOICE_TRANSCRIPT_KEY_PREFIX}hq0:v1`), true);
  assert.equal(loadVoiceTranscript("hq0:v1", { storageImpl: storage, now })?.text, "Hello world");

  // Tail-preserving bound for long dictation transcripts
  const longText = `START-${"x".repeat(MAX_VOICE_TRANSCRIPT_CHARS)}-END`;
  persistVoiceTranscript("hq0:vlong", longText, { storageImpl: storage, now });
  const loadedLong = loadVoiceTranscript("hq0:vlong", { storageImpl: storage, now });
  assert.equal(loadedLong?.text.length, MAX_VOICE_TRANSCRIPT_CHARS);
  assert.equal(loadedLong?.text.endsWith("-END"), true);

  clearVoiceTranscript("hq0:v1", { storageImpl: storage });
  assert.equal(loadVoiceTranscript("hq0:v1", { storageImpl: storage, now }), null);
});

test("mo-6kuonr: audio store persists MediaRecorder chunks and blobs in IndexedDB and clears", async () => {
  const storage = createMemoryStorage();
  const indexedDbImpl = createFakeIndexedDB();
  const audioStore = createVoiceAudioStore({ indexedDbImpl, storageImpl: storage, maxBytes: 1024 });

  const listeners = new Map();
  const fakeRecorder = {
    mimeType: "audio/webm",
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };

  const detach = audioStore.attachMediaRecorder("hq0:a1", fakeRecorder);
  listeners.get("dataavailable")({ data: new Blob(["chunk-1-"], { type: "audio/webm" }) });
  await new Promise((r) => setTimeout(r, 20));
  listeners.get("dataavailable")({ data: new Blob(["chunk-2"], { type: "audio/webm" }) });
  await new Promise((r) => setTimeout(r, 20));
  detach();

  const recovered = await audioStore.getRecording("hq0:a1");
  assert.ok(recovered, "Expected recovered audio recording");
  assert.equal(recovered.chunkCount, 2);
  assert.equal(recovered.size, 15);
  assert.equal(await recovered.blob.text(), "chunk-1-chunk-2");

  // Exceeding maxBytes rejects safely without crashing
  const tooBig = new Blob([new Uint8Array(2048)], { type: "audio/webm" });
  assert.equal(await audioStore.appendChunk("hq0:a1", tooBig), false);

  // persistBlob works for attachRecording fallback
  const okBlob = await audioStore.persistBlob("hq0:a2", new Blob(["full-note"], { type: "audio/ogg" }));
  assert.equal(okBlob, true);
  const rec2 = await audioStore.getRecording("hq0:a2");
  assert.equal(rec2?.mimeType, "audio/ogg");
  assert.equal(await rec2?.blob?.text(), "full-note");

  // Combined snapshot includes transcript + recording
  persistVoiceTranscript("hq0:a1", "Ten minute note transcript", { storageImpl: storage });
  const snap = await loadThreadRecoverySnapshot("hq0:a1", { storageImpl: storage, audioStore });
  assert.equal(snap?.transcript?.text, "Ten minute note transcript");
  assert.equal(snap?.recording?.chunkCount, 2);

  await clearThreadAllDraftRecovery("hq0:a1", { storageImpl: storage, audioStore });
  assert.equal(await audioStore.getRecording("hq0:a1"), null);
  assert.equal(loadVoiceTranscript("hq0:a1", { storageImpl: storage }), null);
});

test("mo-6kuonr: installComposerDraftPersistence saves on input/pagehide, restores on reload, clears on submit", async () => {
  const storage = createMemoryStorage();
  const indexedDbImpl = createFakeIndexedDB();
  const audioStore = createVoiceAudioStore({ indexedDbImpl, storageImpl: storage });

  const docListeners = new Map();
  const winListeners = new Map();
  const appended = [];

  const createEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      textContent: "",
      style: { cssText: "" },
      attrs: new Map(),
      listeners: new Map(),
      setAttribute(k, v) { this.attrs.set(k, v); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      addEventListener(k, fn) { this.listeners.set(k, fn); },
      appendChild(child) { appended.push(child); },
      remove() {
        const i = appended.indexOf(this);
        if (i >= 0) appended.splice(i, 1);
      },
    };
    return el;
  };

  const pane = {
    dataset: { t3SplitChat: "hq0:reload-thread" },
    getAttribute(k) { return k === "data-t3-split-chat" ? "hq0:reload-thread" : null; },
  };
  const composer = {
    tagName: "TEXTAREA",
    value: "",
    isContentEditable: false,
    closest(sel) {
      if (sel.includes("data-t3-split-chat")) return pane;
      if (sel.includes("data-chat-composer-form")) return pane;
      return null;
    },
    matches() { return false; },
    dispatchEvent() {},
  };

  const doc = {
    body: {
      appendChild(child) { appended.push(child); },
    },
    createElement: createEl,
    getElementById(id) { return appended.find((el) => el.id === id) ?? null; },
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll() { return [composer]; },
  };
  const win = {
    location: { pathname: "/threads/reload-thread" },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
  };

  // Seed transcript + audio before simulated reload
  persistVoiceTranscript("hq0:reload-thread", "Recovered 10-minute voice note", { storageImpl: storage });
  await audioStore.persistBlob("hq0:reload-thread", new Blob(["audio-data"], { type: "audio/webm" }));

  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    audioStore,
    debounceMs: 50,
  });

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(composer.value, "Recovered 10-minute voice note");
  assert.ok(doc.getElementById(RECOVERY_BANNER_ID), "Expected recovery banner to be displayed");

  // Edit draft and fire pagehide -> immediately persisted
  composer.value = "Recovered 10-minute voice note + edit";
  docListeners.get("input")({ target: composer });
  winListeners.get("pagehide")();
  assert.equal(loadComposerDraft("hq0:reload-thread", { storageImpl: storage })?.text, "Recovered 10-minute voice note + edit");

  // Submit clears draft, transcript, and audio
  docListeners.get("submit")({ target: composer });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(loadComposerDraft("hq0:reload-thread", { storageImpl: storage }), null);
  assert.equal(loadVoiceTranscript("hq0:reload-thread", { storageImpl: storage }), null);
  assert.equal(await audioStore.getRecording("hq0:reload-thread"), null);

  cleanup();
});

test("mo-6kuonr: voice-dock persists live transcript updates and clears on complete/cancel", async () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  try {
    const store = createVoiceDockStore({ documentImpl: null });
    const received = [];
    store.setActiveVoiceTarget({
      targetId: "t1",
      chatKey: "hq0:vd-1",
      surface: "native-pill",
      onTranscript: (msg) => received.push(msg),
    });
    store.beginVoiceSession("hq0:vd-1");

    store.updateVoiceActivity("hq0:vd-1", { transcript: "Live partial note" });
    assert.equal(loadVoiceTranscript("hq0:vd-1", { storageImpl: storage })?.text, "Live partial note");

    store.routeTranscript("Live partial note completed", { chatKey: "hq0:vd-1", final: true });
    assert.equal(received.length, 1);
    assert.equal(loadVoiceTranscript("hq0:vd-1", { storageImpl: storage })?.text, "Live partial note completed");

    store.endVoiceSession("hq0:vd-1", { phase: "idle", reason: "completed" });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loadVoiceTranscript("hq0:vd-1", { storageImpl: storage }), null);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});
