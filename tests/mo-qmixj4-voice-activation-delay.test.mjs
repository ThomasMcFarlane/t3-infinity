import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

import {
  DEFAULT_COLD_MIC_TIMEOUT_MS,
  createCachedMicrophoneIdResolver,
  prewarmMicrophoneId,
  resolveCachedMicrophoneId,
} from "../src/voice-fast-start.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";

const REPO_ROOT = join(import.meta.dirname, "..");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeWindow() {
  const posted = [];
  return {
    closed: false,
    posted,
    postMessage(payload, origin) {
      posted.push({ payload, origin });
    },
  };
}

function makeFakeEventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
    dispatch(type) {
      listeners.get(type)?.();
    },
  };
}

test("mo-qmixj4: createCachedMicrophoneIdResolver pre-warms, waits bounded timeout when cold, and returns sync when warm", async () => {
  const initialLookup = deferred();
  let calls = 0;
  const fakeMediaDevices = makeFakeEventTarget();
  const fakeWindow = makeFakeEventTarget();

  const resolver = createCachedMicrophoneIdResolver({
    resolvePreferred: () => {
      calls += 1;
      if (calls === 1) return initialLookup.promise;
      return Promise.resolve(`usb-mic-${calls}`);
    },
    mediaDevices: fakeMediaDevices,
    eventTarget: fakeWindow,
    coldTimeoutMs: 250,
    prewarm: true,
  });

  // Pre-warm kicked off immediately at construction without opening the mic.
  assert.equal(calls, 1);
  assert.equal(fakeMediaDevices.listeners.has("devicechange"), true);
  assert.equal(fakeWindow.listeners.has("storage"), true);

  // Cold cache waits for the in-flight lookup (bounded) so the saved mic is used on first dictation.
  const firstPromise = resolver.getMicrophoneId();
  assert.equal(typeof firstPromise?.then, "function");
  initialLookup.resolve("usb-mic-1");
  const firstResult = await firstPromise;
  assert.equal(firstResult, "usb-mic-1");
  assert.equal(resolver.hasCachedValue(), true);
  assert.equal(resolver.getCachedId(), "usb-mic-1");

  // Once warm, returns synchronously (0 ms) and refreshes in the background.
  const secondResult = resolver.getMicrophoneId();
  assert.equal(secondResult, "usb-mic-1");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolver.getCachedId(), "usb-mic-2");

  // devicechange and storage events trigger background refresh.
  const beforeDevice = calls;
  fakeMediaDevices.dispatch("devicechange");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls > beforeDevice, true);

  const beforeStorage = calls;
  fakeWindow.dispatch("storage");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls > beforeStorage, true);

  resolver.dispose();
  assert.equal(fakeMediaDevices.listeners.has("devicechange"), false);
  assert.equal(fakeWindow.listeners.has("storage"), false);
});

test("mo-qmixj4: createCachedMicrophoneIdResolver bounds cold lookup timeout and never blocks indefinitely", async () => {
  const neverResolves = new Promise(() => {});
  const resolver = createCachedMicrophoneIdResolver({
    resolvePreferred: () => neverResolves,
    mediaDevices: null,
    eventTarget: null,
    coldTimeoutMs: 25,
    prewarm: true,
  });

  const startedAt = Date.now();
  const result = await resolver.getMicrophoneId();
  const elapsed = Date.now() - startedAt;
  assert.equal(result, undefined);
  assert.equal(elapsed < 200, true);
  assert.equal(DEFAULT_COLD_MIC_TIMEOUT_MS >= 250 && DEFAULT_COLD_MIC_TIMEOUT_MS <= 300, true);
  resolver.dispose();
});

test("mo-qmixj4: resolveCachedMicrophoneId and prewarmMicrophoneId cache per resolver function", async () => {
  let count = 0;
  const fn = async () => {
    count += 1;
    return `mic-${count}`;
  };
  const resolver = prewarmMicrophoneId(fn, null, { eventTarget: null });
  assert.ok(resolver);
  assert.equal(await resolveCachedMicrophoneId(fn, null, { eventTarget: null }), "mic-1");
  // Warm call returns synchronously.
  assert.equal(resolveCachedMicrophoneId(fn, null, { eventTarget: null }), "mic-1");
  resolver.dispose();
});

test("mo-qmixj4: voice dock publishes optimistic preparing state synchronously on click and cancels cleanly", async () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const slowStart = deferred();
  const stateEvents = [];
  let startCalls = 0;
  let cancelCalls = 0;
  let phase = "idle";

  store.registerVoiceController("chat-1", {
    ownerKey: "owner-1",
    getPhase: () => phase,
    start: () => {
      startCalls += 1;
      phase = "preparing";
      return slowStart.promise;
    },
    cancel: () => {
      cancelCalls += 1;
      phase = "idle";
      store.setVoiceStatus("chat-1", { active: false, phase: "idle" });
    },
  });

  const first = store.requestNativeVoice({
    targetId: "native-question:q1",
    action: "toggle",
    chatKey: "chat-1",
    onTranscript: () => {},
    onState: (ev) => stateEvents.push(ev),
  });
  assert.equal(first.ok, true);
  assert.equal(startCalls, 1);
  assert.equal(store.getVoiceStatus("chat-1").phase, "preparing");
  assert.equal(store.getVoiceStatus("chat-1").active, true);
  assert.equal(stateEvents[0]?.phase, "preparing");

  const cancelRes = store.requestNativeVoice({
    targetId: "native-question:q1",
    action: "toggle",
    chatKey: "chat-1",
    onTranscript: () => {},
    onState: (ev) => stateEvents.push(ev),
  });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelCalls, 1);
  assert.equal(store.getVoiceStatus("chat-1").phase, "idle");

  slowStart.resolve();
  await slowStart.promise;
  await Promise.resolve();
  assert.equal(store.getVoiceStatus("chat-1").phase, "idle");
});

test("mo-qmixj4: voice dock deduplicates double-click start when controller phase is still idle synchronously", async () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const slowStart = deferred();
  let startCalls = 0;

  store.registerVoiceController("chat-2", {
    ownerKey: "owner-2",
    getPhase: () => "idle",
    start: () => {
      startCalls += 1;
      return slowStart.promise;
    },
  });

  const first = store.requestNativeVoice({
    targetId: "native-question:q2",
    action: "toggle",
    chatKey: "chat-2",
    onTranscript: () => {},
    onState: () => {},
  });
  const second = store.requestNativeVoice({
    targetId: "native-question:q2",
    action: "toggle",
    chatKey: "chat-2",
    onTranscript: () => {},
    onState: () => {},
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.deduplicated, true);
  assert.equal(startCalls, 1);
  assert.equal(store.getVoiceStatus("chat-2").phase, "preparing");

  slowStart.resolve();
  await slowStart.promise;
  await Promise.resolve();
  assert.equal(store.getVoiceStatus("chat-2").phase, "idle");
});

for (const surface of ["iframe", "native"]) {
  for (const mode of ["declined-resolve", "async-reject", "sync-throw", "non-promise"]) {
    test(`mo-qmixj4 B1: ${surface} path rolls back preparing state on ${mode}`, async () => {
      const store = createVoiceDockStore({ documentImpl: null });
      const chatKey = `chat-${surface}-${mode}`;
      const iframeWin = makeFakeWindow();
      const origin = "https://artifacts.dynacom.dev";
      const nativeStates = [];
      let startCalls = 0;
      let unhandled = null;
      const onUnhandled = (err) => {
        unhandled = err;
      };
      process.on("unhandledRejection", onUnhandled);

      try {
        store.registerVoiceController(chatKey, {
          ownerKey: `owner-${surface}-${mode}`,
          getPhase: () => "idle",
          start: () => {
            startCalls += 1;
            if (mode === "declined-resolve") return Promise.resolve();
            if (mode === "async-reject") return Promise.reject(new Error("boom-async"));
            if (mode === "sync-throw") throw new Error("boom-sync");
            return undefined;
          },
        });

        const invoke = () => {
          if (surface === "iframe") {
            return store.handleVoiceRequestMessage(
              { protocol: "t3.widget.v1", type: "t3:voice_request", action: "start", targetId: "q-1" },
              { iframeWindow: iframeWin, origin, chatKey, surface: "composer-embed" },
            );
          }
          return store.requestNativeVoice({
            targetId: "native-question:q-1",
            action: "start",
            chatKey,
            onTranscript: () => {},
            onState: (ev) => nativeStates.push(ev),
          });
        };

        const res = invoke();
        if (mode === "sync-throw") {
          assert.equal(res.ok, false);
          assert.equal(res.error, "boom-sync");
        } else {
          assert.equal(res.ok, true);
        }

        // Flush promise microtasks for declined-resolve / async-reject.
        await new Promise((r) => setTimeout(r, 10));

        assert.equal(unhandled, null, "must not emit unhandledRejection");
        assert.equal(store.getVoiceStatus(chatKey).phase, "idle");
        assert.equal(store.getVoiceStatus(chatKey).active, false);

        const publishedStates = surface === "iframe"
          ? iframeWin.posted.map((m) => m.payload)
          : nativeStates;
        assert.equal(publishedStates[0]?.phase, "preparing");
        assert.equal(publishedStates.at(-1)?.phase, "idle");

        // inFlightStartByChat must be cleared so a retry is not deduplicated.
        invoke();
        assert.equal(startCalls, 2);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });
  }
}

test("mo-qmixj4: patch-voice-fast-start replaces blocking getMicrophoneId and registers in build-assets.py", () => {
  const buildAssets = readFileSync(join(REPO_ROOT, "src/build-assets.py"), "utf8");
  assert.match(buildAssets, /"voice-fast-start"/);

  const output = execFileSync(
    "python3",
    [
      "-c",
      `
import runpy
ns = runpy.run_path("src/patch-voice-fast-start.py")
sample = "async function rU(){return navigator.mediaDevices.enumerateDevices()} const cfg={getMicrophoneId:rU,onLevel:()=>{}};"
assert ns["is_voice_fast_start_bundle"](sample)
patched = ns["patch_cached_microphone_id"](sample)
assert "resolveCachedMicrophoneId(rU,globalThis.navigator?.mediaDevices??null)" in patched
print("OK")
`,
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(output.trim(), "OK");
});
