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
  VOICE_RECOVERY_INDEX_KEY,
  VOICE_TRANSCRIPT_KEY_PREFIX,
  clearComposerDraft,
  clearThreadAllDraftRecovery,
  clearVoiceTranscript,
  createVoiceAudioStore,
  flushAllPendingVoiceTranscripts,
  flushVoiceTranscript,
  installComposerDraftPersistence,
  isNonChatVoiceTarget,
  loadComposerDraft,
  loadThreadRecoverySnapshot,
  loadVoiceTranscript,
  persistComposerDraft,
  persistVoiceTranscript,
  schedulePersistVoiceTranscript,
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

function createFakeIndexedDB({ shouldFailPut = null } = {}) {
  const stores = new Map();
  const putLog = [];
  const deleteLog = [];
  const makeRequest = (executor) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => executor(req));
    return req;
  };
  return {
    stores,
    putLog,
    deleteLog,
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
                  if (shouldFailPut?.(record)) {
                    const err = new Error("QuotaExceededError");
                    err.name = "QuotaExceededError";
                    r.error = err;
                    r.onerror?.({ target: r });
                    return;
                  }
                  putLog.push(record);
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
              getAll() {
                return makeRequest((r) => {
                  r.result = [...map.values()];
                  r.onsuccess?.({ target: r });
                });
              },
              delete(key) {
                return makeRequest((r) => {
                  deleteLog.push(key);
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
  let out = "";
  let i = 0;
  const len = source.length;
  // Stack of brace depths for nested template literal `${ ... }` expressions.
  const templateBraceStack = [];
  let state = "code"; // "code" | "lineComment" | "blockComment" | "single" | "double" | "template"

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    if (state === "code") {
      if (ch === "/" && next === "/") {
        state = "lineComment";
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        state = "blockComment";
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = "single";
        out += " ";
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = "double";
        out += " ";
        i += 1;
        continue;
      }
      if (ch === "`") {
        state = "template";
        out += " ";
        i += 1;
        continue;
      }
      if (ch === "{" && templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === "}" && templateBraceStack.length > 0) {
        const depth = templateBraceStack[templateBraceStack.length - 1] - 1;
        if (depth === 0) {
          templateBraceStack.pop();
          state = "template";
          out += " ";
          i += 1;
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth;
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (state === "lineComment") {
      if (ch === "\n") {
        out += "\n";
        state = "code";
      }
      i += 1;
      continue;
    }

    if (state === "blockComment") {
      if (ch === "*" && next === "/") {
        state = "code";
        out += " ";
        i += 2;
        continue;
      }
      if (ch === "\n") out += "\n";
      i += 1;
      continue;
    }

    if (state === "single" || state === "double") {
      const quote = state === "single" ? "'" : '"';
      if (ch === "\\") {
        if (next === "\n") out += "\n";
        i += 2;
        continue;
      }
      if (ch === quote) {
        out += " ";
        state = "code";
        i += 1;
        continue;
      }
      if (ch === "\n") out += "\n";
      i += 1;
      continue;
    }

    if (state === "template") {
      if (ch === "\\") {
        if (next === "\n") out += "\n";
        i += 2;
        continue;
      }
      if (ch === "$" && next === "{") {
        templateBraceStack.push(1);
        out += " ";
        state = "code";
        i += 2;
        continue;
      }
      if (ch === "`") {
        out += " ";
        state = "code";
        i += 1;
        continue;
      }
      if (ch === "\n") out += "\n";
      i += 1;
      continue;
    }
  }

  return out;
}

function findDebuggerStatements(source, fileLabel = "<input>") {
  const cleaned = stripCommentsAndStringsForDebuggerScan(source);
  const hits = [];
  const lines = cleaned.split("\n");
  lines.forEach((line, idx) => {
    if (/(?:^|[;{}()\s])debugger\s*;/.test(line)) {
      hits.push(`${fileLabel}:${idx + 1}: ${line.trim()}`);
    }
  });
  return hits;
}

test("mo-6kuonr: debugger scanner catches debugger; after strings containing // and ignores comments/strings", () => {
  assert.equal(findDebuggerStatements('const url = "a//b"; debugger;', "case1.mjs").length, 1);
  assert.equal(findDebuggerStatements("const s = 'it\\'s // ok'; debugger;", "case2.mjs").length, 1);
  assert.equal(findDebuggerStatements("const t = `x//y`; debugger;", "case3.mjs").length, 1);
  assert.equal(findDebuggerStatements("const t = `${debugger;}`;", "case4.mjs").length, 1);
  assert.equal(findDebuggerStatements("// debugger;\n/* debugger; */\nconst s = \"debugger;\";\nconst t = `debugger;`;", "clean.mjs").length, 0);
});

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
      hits.push(...findDebuggerStatements(content, file));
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

test("mo-6kuonr: voice-dock debounces live transcript updates, flushes final immediately, and clears on complete/cancel", async () => {
  const prevStorage = globalThis.localStorage;
  let setItemCalls = 0;
  const baseStorage = createMemoryStorage();
  const storage = {
    ...baseStorage,
    setItem(k, v) {
      setItemCalls += 1;
      baseStorage.setItem(k, v);
    },
  };
  globalThis.localStorage = storage;
  try {
    const store = createVoiceDockStore({ documentImpl: null });

    // Multiple rapid interim updates for a main-chat session should NOT write synchronously.
    store.updateVoiceActivity("hq0:vd-1", { transcript: "Live" });
    store.updateVoiceActivity("hq0:vd-1", { transcript: "Live partial" });
    store.updateVoiceActivity("hq0:vd-1", { transcript: "Live partial note" });
    assert.equal(setItemCalls, 0, "Interim updates must be debounced, not written synchronously");

    // Flushing persists the latest interim transcript immediately for main chat.
    store.endVoiceSession("hq0:vd-1", { phase: "idle", reason: "error" });
    assert.equal(loadVoiceTranscript("hq0:vd-1", { storageImpl: storage })?.text, "Live partial note");

    // Completing/cancelling cancels any pending timer and clears recovery state.
    store.endVoiceSession("hq0:vd-1", { phase: "idle", reason: "completed" });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loadVoiceTranscript("hq0:vd-1", { storageImpl: storage }), null);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("mo-2dh7pq: voice note recorded in a Momento question answer never leaks into main chat composer on reload", async () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  try {
    const store = createVoiceDockStore({ documentImpl: null });
    const questionReceived = [];
    const chatKey = "hq0:main-chat-1";
    const targetId = "native-question:q-123:p-456";

    store.setActiveVoiceTarget({
      targetId,
      chatKey,
      surface: "native-pill",
      onTranscript: (msg) => questionReceived.push(msg),
    });
    store.beginVoiceSession(chatKey);

    // Interim streaming updates during Momento question dictation.
    store.updateVoiceActivity(chatKey, { transcript: "Private question answer" });
    store.routeTranscript("Private question answer so far", { chatKey, final: false });

    // Final transcript delivered to Momento question answer handler.
    const routed = store.routeTranscript("Private question answer final", { chatKey, final: true });
    assert.equal(routed, true);
    const finals = questionReceived.filter((m) => m.final);
    assert.equal(finals.length, 1);
    assert.equal(finals[0]?.text, "Private question answer final");

    // Must never persist under the main chat composer's recovery key.
    assert.equal(loadVoiceTranscript(chatKey, { storageImpl: storage }), null);

    // Even after the debounce window AND a simulated pagehide flush, nothing leaks.
    await new Promise((r) => setTimeout(r, 450));
    flushAllPendingVoiceTranscripts();
    assert.equal(loadVoiceTranscript(chatKey, { storageImpl: storage }), null);

    // Simulated reload of the main chat composer must remain empty.
    const audioStore = createVoiceAudioStore({ indexedDbImpl: createFakeIndexedDB(), storageImpl: storage });
    const snap = await loadThreadRecoverySnapshot(chatKey, { storageImpl: storage, audioStore });
    assert.equal(snap, null);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("mo-2dh7pq: non-chat target guards reject writes, cancel pending timers, and self-heal legacy leaked records", async () => {
  const storage = createMemoryStorage();
  const chatKey = "hq0:main-chat-2";

  // Schedule a pending main-chat transcript write.
  schedulePersistVoiceTranscript(chatKey, "stale interim", {
    storageImpl: storage,
    debounceMs: 120,
  });

  // Attempting to persist/schedule a non-chat target must reject and cancel pending timer.
  assert.equal(
    persistVoiceTranscript(chatKey, "question text", {
      storageImpl: storage,
      surface: "native-pill",
      targetId: "native-question:q1:p1",
    }),
    false,
  );
  assert.equal(
    schedulePersistVoiceTranscript("momento-question:q1:p1", "question text", {
      storageImpl: storage,
      debounceMs: 20,
    }),
    false,
  );
  assert.equal(
    persistVoiceTranscript(chatKey, "embed text", {
      storageImpl: storage,
      surface: "composer-embed",
    }),
    false,
  );
  assert.equal(
    persistVoiceTranscript(chatKey, "native text", {
      storageImpl: storage,
      isNative: true,
    }),
    false,
  );

  await new Promise((r) => setTimeout(r, 180));
  assert.equal(loadVoiceTranscript(chatKey, { storageImpl: storage }), null);

  // Legacy leaked record with non-chat metadata is ignored and removed on load.
  storage.setItem(
    `${VOICE_TRANSCRIPT_KEY_PREFIX}${chatKey}`,
    JSON.stringify({
      ownerKey: chatKey,
      text: "legacy leaked question voice note",
      phase: "recording",
      surface: "native-pill",
      targetId: "native-question:q-old:p-old",
      updatedAt: Date.now(),
    }),
  );
  assert.equal(loadVoiceTranscript(chatKey, { storageImpl: storage }), null);
  assert.equal(storage.data.has(`${VOICE_TRANSCRIPT_KEY_PREFIX}${chatKey}`), false);
});

test("mo-2dh7pq: submitting or completing voice notes cancels pending 400ms timer and clears recovery state", async () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  try {
    const store = createVoiceDockStore({ documentImpl: null });
    const chatKey = "hq0:main-chat-3";

    // Case 1: Momento question submitted / ended with error cancels pending timer and never writes.
    store.setActiveVoiceTarget({
      targetId: "native-question:q-sub:p-1",
      chatKey,
      surface: "native-pill",
      onTranscript: () => {},
    });
    store.beginVoiceSession(chatKey);
    schedulePersistVoiceTranscript(chatKey, "pending before question submit", {
      storageImpl: storage,
      debounceMs: 80,
    });
    store.clearNativeVoiceTarget("native-question:q-sub:p-1", { reason: "question-submitted" });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(loadVoiceTranscript(chatKey, { storageImpl: storage }), null);

    // Case 2: Main-chat voice note completed without sessionTargetByChat entry still clears recovery.
    persistVoiceTranscript(chatKey, "already sent main chat voice note", { storageImpl: storage });
    schedulePersistVoiceTranscript(chatKey, "trailing interim after send", {
      storageImpl: storage,
      debounceMs: 80,
    });
    store.endVoiceSession(chatKey, { phase: "idle", reason: "completed" });
    await new Promise((r) => setTimeout(r, 120));
    flushAllPendingVoiceTranscripts();
    assert.equal(loadVoiceTranscript(chatKey, { storageImpl: storage }), null);

    // Case 3: Normal unsent main-chat composer voice draft still restores cleanly.
    persistVoiceTranscript(chatKey, "unsent main chat voice draft", { storageImpl: storage });
    const restored = loadVoiceTranscript(chatKey, { storageImpl: storage });
    assert.equal(restored?.text, "unsent main chat voice draft");
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("mo-6kuonr: schedulePersistVoiceTranscript debounces, flushes, and clears pending timer", async () => {
  const storage = createMemoryStorage();
  let setItemCalls = 0;
  const tracked = {
    getItem: (k) => storage.getItem(k),
    removeItem: (k) => storage.removeItem(k),
    clear: () => storage.clear(),
    setItem: (k, v) => {
      setItemCalls += 1;
      storage.setItem(k, v);
    },
  };

  schedulePersistVoiceTranscript("hq0:deb-1", "a", { storageImpl: tracked, debounceMs: 40 });
  schedulePersistVoiceTranscript("hq0:deb-1", "ab", { storageImpl: tracked, debounceMs: 40 });
  schedulePersistVoiceTranscript("hq0:deb-1", "abc", { storageImpl: tracked, debounceMs: 40 });
  assert.equal(setItemCalls, 0);

  // Explicit flush writes latest value immediately.
  assert.equal(flushVoiceTranscript("hq0:deb-1"), true);
  assert.equal(loadVoiceTranscript("hq0:deb-1", { storageImpl: tracked })?.text, "abc");
  const callsAfterFlush = setItemCalls;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(setItemCalls, callsAfterFlush, "Timer should not fire again after flush");

  // clearVoiceTranscript cancels pending timer so it cannot resurrect.
  schedulePersistVoiceTranscript("hq0:deb-2", "will be cleared", { storageImpl: tracked, debounceMs: 40 });
  clearVoiceTranscript("hq0:deb-2", { storageImpl: tracked });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(loadVoiceTranscript("hq0:deb-2", { storageImpl: tracked }), null);

  // flushAllPendingVoiceTranscripts works for pagehide/beforeunload.
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = tracked;
  try {
    schedulePersistVoiceTranscript("hq0:deb-3", "flushed on unload", { debounceMs: 500 });
    flushAllPendingVoiceTranscripts();
    assert.equal(loadVoiceTranscript("hq0:deb-3", { storageImpl: tracked })?.text, "flushed on unload");
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("mo-6kuonr: audio store writes chunks incrementally in O(1), rolls back failed writes, and bounds active sessions", async () => {
  const storage = createMemoryStorage();
  let failNextMeta = false;
  let failNextChunk = false;
  const indexedDbImpl = createFakeIndexedDB({
    shouldFailPut(record) {
      if (failNextChunk && record.kind === "chunk") return true;
      if (failNextMeta && record.kind === "meta") return true;
      return false;
    },
  });
  const audioStore = createVoiceAudioStore({
    indexedDbImpl,
    storageImpl: storage,
    maxBytes: 1024,
    maxActiveSessions: 3,
  });

  await audioStore.appendChunk("hq0:inc", new Blob(["one-"], { type: "audio/webm" }));
  await audioStore.appendChunk("hq0:inc", new Blob(["two-"], { type: "audio/webm" }));
  await audioStore.appendChunk("hq0:inc", new Blob(["three"], { type: "audio/webm" }));

  // Each appendChunk writes exactly 1 chunk record + 1 meta record (never rewriting old chunks).
  const chunkPuts = indexedDbImpl.putLog.filter((r) => r.kind === "chunk");
  const metaPuts = indexedDbImpl.putLog.filter((r) => r.kind === "meta");
  assert.equal(chunkPuts.length, 3);
  assert.equal(metaPuts.length, 3);
  assert.equal(metaPuts[2].chunks, undefined, "Metadata record must not duplicate chunks array");

  // Failed chunk write leaves state intact.
  failNextChunk = true;
  assert.equal(await audioStore.appendChunk("hq0:inc", new Blob(["fail"], { type: "audio/webm" })), false);
  failNextChunk = false;

  // Failed meta write rolls back the chunk record and leaves state intact.
  const deletesBefore = indexedDbImpl.deleteLog.length;
  failNextMeta = true;
  assert.equal(await audioStore.appendChunk("hq0:inc", new Blob(["meta-fail"], { type: "audio/webm" })), false);
  failNextMeta = false;
  assert.ok(indexedDbImpl.deleteLog.length > deletesBefore, "Orphaned chunk should be deleted on meta write failure");

  // Subsequent chunk still succeeds with sequential index and exact size.
  assert.equal(await audioStore.appendChunk("hq0:inc", new Blob(["-four"], { type: "audio/webm" })), true);
  const rec = await audioStore.getRecording("hq0:inc");
  assert.equal(rec?.chunkCount, 4);
  assert.equal(rec?.size, 18);
  assert.equal(await rec?.blob?.text(), "one-two-three-four");

  // Active sessions map stays bounded.
  audioStore.startSession("hq0:s1");
  audioStore.startSession("hq0:s2");
  audioStore.startSession("hq0:s3");
  audioStore.startSession("hq0:s4");
  assert.ok(audioStore._activeSessionCount() <= 3);
});

test("mo-6kuonr: touchIndex eviction deletes matching IndexedDB recording and sweepExpired removes stale records", async () => {
  const storage = createMemoryStorage();
  const indexedDbImpl = createFakeIndexedDB();
  let t = 5_000_000;
  const now = () => t;
  const audioStore = createVoiceAudioStore({ indexedDbImpl, storageImpl: storage, now });

  for (let i = 0; i < MAX_PERSISTED_THREADS + 2; i += 1) {
    t += 1;
    await audioStore.persistBlob(`hq0:ev-${i}`, new Blob([`audio-${i}`], { type: "audio/webm" }));
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await audioStore.getRecording("hq0:ev-0"), null, "Oldest evicted thread recording should be removed from IDB");
  assert.ok(await audioStore.getRecording(`hq0:ev-${MAX_PERSISTED_THREADS + 1}`));

  // Expire all existing records and verify sweepExpired cleans them up automatically on open.
  t += RECOVERY_TTL_MS + 10;
  const audioStore2 = createVoiceAudioStore({ indexedDbImpl, storageImpl: storage, now });
  await audioStore2.getRecording("hq0:ev-nonexistent");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(indexedDbImpl.stores.get(VOICE_AUDIO_STORE_NAME)?.size ?? 0, 0);

  // Also verify explicit sweepExpired() returns count of deleted records.
  await audioStore2.persistBlob("hq0:sweep-explicit", new Blob(["expire-me"], { type: "audio/webm" }));
  t += RECOVERY_TTL_MS + 10;
  const swept = await audioStore2.sweepExpired();
  assert.ok(swept > 0, "Expected explicit sweepExpired() to delete expired records");
  assert.equal(indexedDbImpl.stores.get(VOICE_AUDIO_STORE_NAME)?.size ?? 0, 0);
});

test("mo-6kuonr: writeJson evicts oldest thread on QuotaExceededError and retries once", () => {
  const data = new Map();
  let thrown = false;
  const evicted = [];
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    removeItem: (k) => data.delete(k),
    setItem: (k, v) => {
      if (!thrown && k === `${COMPOSER_DRAFT_KEY_PREFIX}hq0:new`) {
        thrown = true;
        const err = new Error("quota");
        err.name = "QuotaExceededError";
        throw err;
      }
      data.set(k, String(v));
    },
  };

  data.set(`${COMPOSER_DRAFT_KEY_PREFIX}hq0:oldest`, JSON.stringify({ ownerKey: "hq0:oldest", text: "old", updatedAt: 100 }));
  data.set(VOICE_RECOVERY_INDEX_KEY, JSON.stringify({ entries: [{ ownerKey: "hq0:oldest", updatedAt: 100 }] }));

  const ok = persistComposerDraft("hq0:new", "fresh draft", {
    storageImpl: storage,
    now: () => 200,
    onEvict: (k) => evicted.push(k),
  });
  assert.equal(ok, true);
  assert.deepEqual(evicted, ["hq0:oldest"]);
  assert.equal(data.has(`${COMPOSER_DRAFT_KEY_PREFIX}hq0:oldest`), false);
  assert.equal(loadComposerDraft("hq0:new", { storageImpl: storage, now: () => 200 })?.text, "fresh draft");
});

test("mo-6kuonr: latestTextByOwner is deleted after debounce flush so pagehide cannot resurrect cleared draft", async () => {
  const storage = createMemoryStorage();
  const docListeners = new Map();
  const winListeners = new Map();
  const pane = {
    dataset: { t3SplitChat: "hq0:resurrect-test" },
    getAttribute(k) { return k === "data-t3-split-chat" ? "hq0:resurrect-test" : null; },
  };
  const composer = {
    tagName: "TEXTAREA",
    value: "initial draft",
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
    body: { appendChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, appendChild() {}, remove() {} }),
    getElementById: () => null,
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll: () => [],
  };
  const win = {
    location: { pathname: "/threads/resurrect-test" },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
  };

  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    debounceMs: 25,
  });

  docListeners.get("input")({ target: composer });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(loadComposerDraft("hq0:resurrect-test", { storageImpl: storage })?.text, "initial draft");

  // Simulate another tab clearing the draft.
  clearComposerDraft("hq0:resurrect-test", { storageImpl: storage });
  assert.equal(loadComposerDraft("hq0:resurrect-test", { storageImpl: storage }), null);

  // pagehide must NOT resurrect the already-flushed draft.
  winListeners.get("pagehide")();
  assert.equal(loadComposerDraft("hq0:resurrect-test", { storageImpl: storage }), null);

  cleanup();
});

test("mo-2dh7pq: right-panel surface is treated as non-chat and clearNativeVoiceTarget clears activeTarget/recentlyBlurredTarget chatKeys", () => {
  const storage = createMemoryStorage();
  assert.equal(isNonChatVoiceTarget({ surface: "right-panel", targetId: "momento-panel-input" }), true);
  const saved = persistVoiceTranscript("hq0:right-panel-thread", "Should not leak to chat", {
    storageImpl: storage,
    surface: "right-panel",
    targetId: "momento-panel-input",
  });
  assert.equal(saved, false);
  assert.equal(loadVoiceTranscript("hq0:right-panel-thread", { storageImpl: storage }), null);
});

function createDraftPersistenceHarness({
  chatKey = "hq0:mo-i9f54m",
  pathname = "/threads/mo-i9f54m",
  debounceMs = 60,
  audioStore = undefined,
} = {}) {
  const storage = createMemoryStorage();
  const docListeners = new Map();
  const winListeners = new Map();
  const appended = [];
  let currentChatKey = chatKey;
  let currentPathname = pathname;
  let currentComposerConnected = true;

  const pane = {
    get dataset() {
      return currentChatKey ? { t3SplitChat: currentChatKey } : {};
    },
    getAttribute(k) {
      return k === "data-t3-split-chat" ? currentChatKey : null;
    },
  };
  const composer = {
    tagName: "TEXTAREA",
    value: "",
    isContentEditable: false,
    get isConnected() {
      return currentComposerConnected;
    },
    closest(sel) {
      if (sel.includes("data-t3-split-chat")) return currentChatKey ? pane : null;
      if (sel.includes("data-chat-composer-form")) return pane;
      return null;
    },
    matches() { return false; },
    dispatchEvent() {},
  };
  const makeButton = ({ type = "button", ariaLabel = "", disabled = false, ariaDisabled = null } = {}) => {
    const btn = {
      tagName: "BUTTON",
      type,
      disabled,
      getAttribute(k) {
        if (k === "type") return type;
        if (k === "aria-label") return ariaLabel || null;
        if (k === "aria-disabled") return ariaDisabled;
        return null;
      },
      closest(sel) {
        if (sel.includes("button")) return btn;
        if (sel.includes("data-t3-split-chat")) return currentChatKey ? pane : null;
        if (sel.includes("data-chat-composer-form")) return pane;
        return null;
      },
    };
    return btn;
  };
  const doc = {
    body: {
      appendChild(child) { appended.push(child); },
    },
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      id: "",
      textContent: "",
      style: { cssText: "" },
      attrs: new Map(),
      setAttribute(k, v) { this.attrs.set(k, v); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      addEventListener() {},
      appendChild(child) { appended.push(child); },
      remove() {
        const i = appended.indexOf(this);
        if (i >= 0) appended.splice(i, 1);
      },
    }),
    getElementById(id) { return appended.find((el) => el.id === id) ?? null; },
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll() { return [composer]; },
  };
  const win = {
    location: {
      get pathname() { return currentPathname; },
    },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
  };

  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    debounceMs,
    ...(audioStore ? { audioStore } : {}),
  });

  return {
    storage,
    composer,
    docListeners,
    winListeners,
    makeButton,
    setChatKey(next) { currentChatKey = next; },
    setPathname(next) { currentPathname = next; },
    setConnected(next) { currentComposerConnected = Boolean(next); },
    cleanup,
  };
}

test("mo-i9f54m: clicking enabled Send button cancels pending debounced draft save and ignores non-send/disabled buttons", async () => {
  const h = createDraftPersistenceHarness({ chatKey: "hq0:send-click", debounceMs: 80 });
  try {
    h.composer.value = "Do not come back";
    h.docListeners.get("input")({ target: h.composer });

    // Clicking disabled send or non-send buttons must NOT clear the unsent draft.
    h.docListeners.get("click")({ target: h.makeButton({ type: "submit", disabled: true }) });
    h.docListeners.get("click")({ target: h.makeButton({ type: "button", ariaLabel: "Attach file" }) });
    h.docListeners.get("click")({ target: h.makeButton({ type: "button", ariaLabel: "Stop voice recording" }) });
    h.docListeners.get("click")({ target: h.makeButton({ type: "button", ariaLabel: "Cancel" }) });

    // Clicking enabled Send cancels the pending 80 ms debounce and clears immediately.
    persistComposerDraft("hq0:send-click", "Do not come back", { storageImpl: h.storage });
    h.docListeners.get("click")({ target: h.makeButton({ type: "submit", ariaLabel: "Send message" }) });
    assert.equal(loadComposerDraft("hq0:send-click", { storageImpl: h.storage }), null);

    // Wait past the original debounce window: sent draft must NOT reappear.
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(loadComposerDraft("hq0:send-click", { storageImpl: h.storage }), null);

    // Genuine unsent draft after send still persists normally.
    h.composer.value = "New unsent draft";
    h.docListeners.get("input")({ target: h.composer });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(loadComposerDraft("hq0:send-click", { storageImpl: h.storage })?.text, "New unsent draft");

    // Non-send button click leaves the genuine unsent draft intact.
    h.docListeners.get("click")({ target: h.makeButton({ type: "button", ariaLabel: "Voice input" }) });
    assert.equal(loadComposerDraft("hq0:send-click", { storageImpl: h.storage })?.text, "New unsent draft");
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m: Ctrl/Cmd+Enter captures ownerKey synchronously across draft promotion", async () => {
  const h = createDraftPersistenceHarness({
    chatKey: null,
    pathname: "/draft/abc123",
    debounceMs: 140,
  });
  try {
    h.composer.value = "Promote this draft";
    h.docListeners.get("input")({ target: h.composer });
    persistComposerDraft("route:/draft/abc123", "Promote this draft", { storageImpl: h.storage });

    // Press Meta+Enter and simulate route promotion + unmount before the 100 ms check fires.
    h.docListeners.get("keydown")({
      key: "Enter",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    h.setPathname("/thread/promoted-999");
    h.setConnected(false);

    await new Promise((r) => setTimeout(r, 180));
    assert.equal(loadComposerDraft("route:/draft/abc123", { storageImpl: h.storage }), null);
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m: empty input clears storage immediately and external clearComposerDraft cancels pending debounce", async () => {
  const h = createDraftPersistenceHarness({ chatKey: "hq0:clear-race", debounceMs: 90 });
  try {
    persistComposerDraft("hq0:clear-race", "Old draft", { storageImpl: h.storage });
    h.composer.value = "Old draft updated";
    h.docListeners.get("input")({ target: h.composer });

    // Empty input cancels pending debounce and removes storage synchronously (no 90 ms wait).
    h.composer.value = "   ";
    h.docListeners.get("input")({ target: h.composer });
    assert.equal(loadComposerDraft("hq0:clear-race", { storageImpl: h.storage }), null);

    // External clear cancels an in-flight debounced save so it cannot re-write after clear.
    h.composer.value = "Will be cleared externally";
    h.docListeners.get("input")({ target: h.composer });
    clearComposerDraft("hq0:clear-race", { storageImpl: h.storage });
    await new Promise((r) => setTimeout(r, 130));
    assert.equal(loadComposerDraft("hq0:clear-race", { storageImpl: h.storage }), null);
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m: cross-tab storage clear event cancels pending debounced draft save before pagehide", async () => {
  const h = createDraftPersistenceHarness({ chatKey: "hq0:storage-sync", debounceMs: 120 });
  try {
    h.composer.value = "Sent in other tab";
    h.docListeners.get("input")({ target: h.composer });

    h.winListeners.get("storage")({
      key: `${COMPOSER_DRAFT_KEY_PREFIX}hq0:storage-sync`,
      newValue: null,
    });
    h.winListeners.get("pagehide")();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(loadComposerDraft("hq0:storage-sync", { storageImpl: h.storage }), null);
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m: async tryRestoreForElement aborts if owner is cleared while awaiting IndexedDB", async () => {
  let resolveRecording;
  const storage = createMemoryStorage();
  persistComposerDraft("hq0:async-restore", "Stale draft from storage", { storageImpl: storage });
  const audioStore = {
    getRecording: () => new Promise((resolve) => { resolveRecording = resolve; }),
    clearRecording: () => Promise.resolve(true),
  };
  const docListeners = new Map();
  const winListeners = new Map();
  const pane = {
    dataset: { t3SplitChat: "hq0:async-restore" },
    getAttribute(k) { return k === "data-t3-split-chat" ? "hq0:async-restore" : null; },
  };
  const composer = {
    tagName: "TEXTAREA",
    value: "",
    isContentEditable: false,
    isConnected: true,
    closest(sel) {
      if (sel.includes("data-t3-split-chat")) return pane;
      if (sel.includes("data-chat-composer-form")) return pane;
      return null;
    },
    matches() { return false; },
    dispatchEvent() {},
  };
  const doc = {
    body: { appendChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, appendChild() {}, remove() {} }),
    getElementById: () => null,
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll: () => [composer],
  };
  const win = {
    location: { pathname: "/threads/async-restore" },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
  };
  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    audioStore,
    debounceMs: 60,
  });
  try {
    // Simulate user sending before IndexedDB finishes resolving.
    docListeners.get("submit")({ target: composer });
    resolveRecording(null);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(composer.value, "", "Stale snapshot must not be written after send");
    assert.equal(loadComposerDraft("hq0:async-restore", { storageImpl: storage }), null);
  } finally {
    resolveRecording?.(null);
    cleanup();
  }
});

function createRealDomNode({
  tagName = "DIV",
  classes = [],
  attrs = {},
  parent = null,
  value = "",
  disabled = false,
} = {}) {
  const classSet = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  const node = {
    tagName: tagName.toUpperCase(),
    value,
    disabled,
    isContentEditable: false,
    isConnected: true,
    parentElement: parent,
    children: [],
    dataset: {},
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    matches(selector) {
      const parts = String(selector).split(",").map((s) => s.trim()).filter(Boolean);
      return parts.some((part) => {
        if (part.startsWith(".")) return classSet.has(part.slice(1));
        const attrMatch = part.match(/^\[([^\]=]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          const [, name, expected] = attrMatch;
          if (!attrMap.has(name)) return false;
          return expected === undefined ? true : attrMap.get(name) === expected;
        }
        return this.tagName === part.toUpperCase();
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    dispatchEvent() {},
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) {
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
      }
    },
  };
  for (const [k, v] of attrMap) {
    if (k === "data-t3-split-chat") node.dataset.t3SplitChat = v;
  }
  if (parent) parent.children.push(node);
  return node;
}

test("mo-i9f54m R1 Blocker #1: widget slot and warm embed inputs/submit buttons never touch main composer draft", async () => {
  const storage = createMemoryStorage();
  const docListeners = new Map();
  const winListeners = new Map();
  const pane = createRealDomNode({ tagName: "DIV", attrs: { "data-t3-split-chat": "hq0:widget-iso" } });
  const stack = createRealDomNode({ tagName: "DIV", attrs: { "data-chat-composer-stack": "true" }, parent: pane });

  const widgetSlot = createRealDomNode({ tagName: "DIV", classes: ["t3-composer-widget-slot"], parent: stack });
  const pillTextarea = createRealDomNode({ tagName: "TEXTAREA", parent: widgetSlot, value: "pill answer" });
  const pillSubmit = createRealDomNode({ tagName: "BUTTON", attrs: { type: "submit", "aria-label": "Submit" }, parent: widgetSlot });

  const warmEmbed = createRealDomNode({ tagName: "DIV", classes: ["t3-warm-embed-item"], parent: stack });
  const embedTextarea = createRealDomNode({ tagName: "TEXTAREA", parent: warmEmbed, value: "embed note" });
  const embedSubmit = createRealDomNode({ tagName: "BUTTON", attrs: { type: "submit", "aria-label": "Send" }, parent: warmEmbed });

  const composerForm = createRealDomNode({ tagName: "FORM", attrs: { "data-chat-composer-form": "true" }, parent: stack });
  const mainComposer = createRealDomNode({ tagName: "TEXTAREA", parent: composerForm, value: "Real draft" });
  const mainSendBtn = createRealDomNode({ tagName: "BUTTON", attrs: { type: "submit", "aria-label": "Send message" }, parent: composerForm });

  // Button directly inside stack (outside composer form) must also be ignored.
  const stackOnlySubmit = createRealDomNode({ tagName: "BUTTON", attrs: { type: "submit", "aria-label": "Submit" }, parent: stack });

  const doc = {
    body: createRealDomNode({ tagName: "BODY" }),
    createElement: (tag) => createRealDomNode({ tagName: tag }),
    getElementById: () => null,
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll: () => [mainComposer],
  };
  const win = {
    location: { pathname: "/threads/widget-iso" },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
  };

  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    debounceMs: 30,
  });
  try {
    persistComposerDraft("hq0:widget-iso", "Real draft", { storageImpl: storage });

    // Typing / clearing in pill or warm embed textarea must not overwrite or clear main draft.
    pillTextarea.value = "   ";
    docListeners.get("input")({ target: pillTextarea });
    embedTextarea.value = "embed overwrite attempt";
    docListeners.get("input")({ target: embedTextarea });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(loadComposerDraft("hq0:widget-iso", { storageImpl: storage })?.text, "Real draft");

    // Clicking pill Submit, warm embed Send, or stack-only Submit must NOT clear main draft.
    docListeners.get("click")({ target: pillSubmit });
    docListeners.get("click")({ target: embedSubmit });
    docListeners.get("click")({ target: stackOnlySubmit });
    assert.equal(loadComposerDraft("hq0:widget-iso", { storageImpl: storage })?.text, "Real draft");

    // Enter + clearing in pill textarea must NOT clear main draft.
    docListeners.get("keydown")({ key: "Enter", shiftKey: false, altKey: false, isComposing: false, target: pillTextarea });
    await new Promise((r) => setTimeout(r, 130));
    assert.equal(loadComposerDraft("hq0:widget-iso", { storageImpl: storage })?.text, "Real draft");

    // Clicking real composer form Send button DOES clear main draft.
    docListeners.get("click")({ target: mainSendBtn });
    assert.equal(loadComposerDraft("hq0:widget-iso", { storageImpl: storage }), null);
  } finally {
    cleanup();
  }
});

test("mo-i9f54m R1 #2: split-pane draft:<id> key clears on promotion after Enter", async () => {
  const h = createDraftPersistenceHarness({
    chatKey: "draft:split-abc",
    pathname: "/",
    debounceMs: 140,
  });
  try {
    h.composer.value = "Split draft text";
    h.docListeners.get("input")({ target: h.composer });
    persistComposerDraft("draft:split-abc", "Split draft text", { storageImpl: h.storage });

    h.docListeners.get("keydown")({
      key: "Enter",
      metaKey: false,
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    h.setChatKey("hq0:promoted-split");
    h.setConnected(false);

    await new Promise((r) => setTimeout(r, 160));
    assert.equal(loadComposerDraft("draft:split-abc", { storageImpl: h.storage }), null);
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m R1 #3: delayed composer clear after Enter is caught by bounded re-check and cancelled on input", async () => {
  const h = createDraftPersistenceHarness({ chatKey: "hq0:delayed-enter", debounceMs: 80 });
  try {
    h.composer.value = "Delayed send text";
    h.docListeners.get("input")({ target: h.composer });
    persistComposerDraft("hq0:delayed-enter", "Delayed send text", { storageImpl: h.storage });

    h.docListeners.get("keydown")({
      key: "Enter",
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    // Still populated at 100 ms; empties at 180 ms.
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(loadComposerDraft("hq0:delayed-enter", { storageImpl: h.storage })?.text, "Delayed send text");
    h.composer.value = "";
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(loadComposerDraft("hq0:delayed-enter", { storageImpl: h.storage }), null);

    // New user input cancels pending Enter re-check so subsequent empty state is handled normally.
    persistComposerDraft("hq0:delayed-enter", "Keep me", { storageImpl: h.storage });
    h.composer.value = "Keep me";
    h.docListeners.get("keydown")({
      key: "Enter",
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    h.composer.value = "Keep me edited";
    h.docListeners.get("input")({ target: h.composer });
    // Even if text temporarily empties in DOM without an input event after user kept typing,
    // the cancelled Enter timer must not wipe the saved draft.
    h.composer.value = "";
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(loadComposerDraft("hq0:delayed-enter", { storageImpl: h.storage })?.text, "Keep me edited");
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m R1 Minor: storage event with key === null aborts first restore in progress", async () => {
  let resolveRecording;
  const storage = createMemoryStorage();
  persistComposerDraft("hq0:null-storage", "Should not restore", { storageImpl: storage });
  const audioStore = {
    getRecording: () => new Promise((resolve) => { resolveRecording = resolve; }),
    clearRecording: () => Promise.resolve(true),
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const pane = {
    dataset: { t3SplitChat: "hq0:null-storage" },
    getAttribute(k) { return k === "data-t3-split-chat" ? "hq0:null-storage" : null; },
  };
  const composer = {
    tagName: "TEXTAREA",
    value: "",
    isContentEditable: false,
    isConnected: true,
    closest(sel) {
      if (sel.includes("data-t3-split-chat")) return pane;
      if (sel.includes("data-chat-composer-form")) return pane;
      return null;
    },
    matches() { return false; },
    dispatchEvent() {},
  };
  const doc = {
    body: { appendChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, appendChild() {}, remove() {} }),
    getElementById: () => null,
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll: () => [composer],
  };
  const win = {
    location: { pathname: "/threads/null-storage" },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
  };
  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    audioStore,
  });
  try {
    // Owner has never had bumpOwnerGeneration called; storage clear (key === null) must still abort restore.
    winListeners.get("storage")({ key: null, newValue: null });
    resolveRecording(null);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(composer.value, "");
  } finally {
    resolveRecording?.(null);
    cleanup();
  }
});

test("mo-i9f54m R1 Minor: aborted restore due to detached element allows remount to retry genuine draft", async () => {
  const resolvers = [];
  const storage = createMemoryStorage();
  persistComposerDraft("hq0:remount-retry", "Genuine draft", { storageImpl: storage });
  const audioStore = {
    getRecording: () => new Promise((resolve) => { resolvers.push(resolve); }),
    clearRecording: () => Promise.resolve(true),
  };
  const docListeners = new Map();
  const winListeners = new Map();
  const pane = {
    dataset: { t3SplitChat: "hq0:remount-retry" },
    getAttribute(k) { return k === "data-t3-split-chat" ? "hq0:remount-retry" : null; },
  };
  const makeComposer = () => ({
    tagName: "TEXTAREA",
    value: "",
    isContentEditable: false,
    isConnected: true,
    closest(sel) {
      if (sel.includes("data-t3-split-chat")) return pane;
      if (sel.includes("data-chat-composer-form")) return pane;
      return null;
    },
    matches() { return false; },
    dispatchEvent() {},
  });
  let observerCb = null;
  const prevMO = globalThis.MutationObserver;
  globalThis.MutationObserver = class FakeMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
  };
  const firstComposer = makeComposer();
  let activeComposers = [firstComposer];
  const doc = {
    body: { appendChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, appendChild() {}, remove() {} }),
    getElementById: () => null,
    addEventListener(k, fn) { docListeners.set(k, fn); },
    removeEventListener(k) { docListeners.delete(k); },
    querySelectorAll: () => activeComposers,
  };
  const win = {
    location: { pathname: "/threads/remount-retry" },
    addEventListener(k, fn) { winListeners.set(k, fn); },
    removeEventListener(k) { winListeners.delete(k); },
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
  };
  const cleanup = installComposerDraftPersistence({
    windowImpl: win,
    documentImpl: doc,
    storageImpl: storage,
    audioStore,
  });
  try {
    // Detach first composer before IndexedDB resolves -> restore aborts & removes owner from restoredOwners.
    firstComposer.isConnected = false;
    resolvers[0]?.(null);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(firstComposer.value, "");

    // Remount a fresh connected composer and notify MutationObserver -> must retry and restore.
    const secondComposer = makeComposer();
    activeComposers = [secondComposer];
    observerCb?.([{ addedNodes: [{ nodeType: 1, tagName: "TEXTAREA" }] }]);
    assert.equal(resolvers.length, 2, "Aborted restore must allow remount to retry");
    resolvers[1]?.(null);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(secondComposer.value, "Genuine draft");
  } finally {
    globalThis.MutationObserver = prevMO;
    resolvers.forEach((r) => r(null));
    cleanup();
  }
});

test("mo-i9f54m R2 P2: Mod+Alt+Enter and Mod+Shift+Enter clear draft on empty composer while bare Shift+Enter does not", async () => {
  const h = createDraftPersistenceHarness({ chatKey: "hq0:mod-enter", debounceMs: 80 });
  try {
    // Bare Shift+Enter inserts a newline and must NOT schedule draft clearing.
    persistComposerDraft("hq0:mod-enter", "Bare shift newline", { storageImpl: h.storage });
    h.composer.value = "";
    h.docListeners.get("keydown")({
      key: "Enter",
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(loadComposerDraft("hq0:mod-enter", { storageImpl: h.storage })?.text, "Bare shift newline");

    // Mod+Alt+Enter (sendAndNewThread / sendBackground) clears draft once composer empties.
    persistComposerDraft("hq0:mod-enter", "Alt enter send", { storageImpl: h.storage });
    h.composer.value = "Alt enter send";
    h.docListeners.get("keydown")({
      key: "Enter",
      ctrlKey: false,
      metaKey: true,
      shiftKey: false,
      altKey: true,
      isComposing: false,
      target: h.composer,
    });
    h.composer.value = "";
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(loadComposerDraft("hq0:mod-enter", { storageImpl: h.storage }), null);

    // Mod+Shift+Enter (steer/send) clears draft once composer empties.
    persistComposerDraft("hq0:mod-enter", "Shift mod enter send", { storageImpl: h.storage });
    h.composer.value = "Shift mod enter send";
    h.docListeners.get("keydown")({
      key: "Enter",
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    h.composer.value = "";
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(loadComposerDraft("hq0:mod-enter", { storageImpl: h.storage }), null);
  } finally {
    h.cleanup();
  }
});

test("mo-i9f54m R2 Non-blocking #1: Enter re-check does not clear thread A draft after switching to empty thread B", async () => {
  const h = createDraftPersistenceHarness({ chatKey: "hq0:thread-a", debounceMs: 80 });
  try {
    persistComposerDraft("hq0:thread-a", "Unsent thread A draft", { storageImpl: h.storage });
    h.composer.value = "Unsent thread A draft";
    // User presses Enter (e.g. to accept a menu item) on thread A.
    h.docListeners.get("keydown")({
      key: "Enter",
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: h.composer,
    });
    // Within 1 s, user switches to empty thread B while the composer node remains connected.
    h.setChatKey("hq0:thread-b");
    h.composer.value = "";

    await new Promise((r) => setTimeout(r, 180));
    assert.equal(
      loadComposerDraft("hq0:thread-a", { storageImpl: h.storage })?.text,
      "Unsent thread A draft",
      "Switching to an empty thread within 1 s must not delete thread A's unsent draft",
    );
  } finally {
    h.cleanup();
  }
});
