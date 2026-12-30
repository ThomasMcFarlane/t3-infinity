import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

import {
  DEFAULT_COLD_MIC_TIMEOUT_MS,
  cachedEnumerateDevices,
  createCachedDeviceList,
  prewarmAudioDeviceList,
  resolveMicrophoneIdWithDeviceCache,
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

function makeFakeMediaDevices(initialDevices = []) {
  const listeners = new Map();
  let devices = initialDevices;
  let enumerateCalls = 0;
  let getUserMediaCalls = 0;
  return {
    listeners,
    get enumerateCalls() {
      return enumerateCalls;
    },
    get getUserMediaCalls() {
      return getUserMediaCalls;
    },
    setDevices(next) {
      devices = next;
    },
    enumerateDevices() {
      enumerateCalls += 1;
      return Promise.resolve(devices);
    },
    getUserMedia() {
      getUserMediaCalls += 1;
      throw new Error("getUserMedia must never be called during idle prewarm");
    },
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

test("mo-qmixj4: createCachedDeviceList pre-warms passively, caches only audioinput list, and invalidates on devicechange", async () => {
  const initialLookup = deferred();
  const fakeMediaDevices = makeFakeMediaDevices([
    { kind: "audioinput", deviceId: "mic-a", label: "Mic A" },
    { kind: "videoinput", deviceId: "cam-1", label: "Cam 1" },
  ]);
  let callIndex = 0;
  const origEnumerate = fakeMediaDevices.enumerateDevices.bind(fakeMediaDevices);
  fakeMediaDevices.enumerateDevices = () => {
    callIndex += 1;
    if (callIndex === 1) return initialLookup.promise;
    return origEnumerate();
  };

  const cache = createCachedDeviceList({
    mediaDevices: fakeMediaDevices,
    coldTimeoutMs: 250,
    prewarm: true,
  });

  // Pre-warm kicked off immediately at construction without calling getUserMedia.
  assert.equal(callIndex, 1);
  assert.equal(fakeMediaDevices.getUserMediaCalls, 0);
  assert.equal(fakeMediaDevices.listeners.has("devicechange"), true);

  // Cold cache waits for the in-flight lookup (bounded).
  const firstPromise = cache.getDevices();
  initialLookup.resolve([
    { kind: "audioinput", deviceId: "mic-a", label: "Mic A" },
    { kind: "videoinput", deviceId: "cam-1", label: "Cam 1" },
  ]);
  const firstList = await firstPromise;
  assert.deepEqual(firstList, [{ kind: "audioinput", deviceId: "mic-a", label: "Mic A" }]);
  assert.equal(cache.hasCachedValue(), true);

  // Warm call reuses cached list without re-calling enumerateDevices().
  const secondList = await cache.getDevices();
  assert.deepEqual(secondList, [{ kind: "audioinput", deviceId: "mic-a", label: "Mic A" }]);
  assert.equal(callIndex, 1);

  // devicechange invalidates cache and refreshes in background.
  fakeMediaDevices.setDevices([
    { kind: "audioinput", deviceId: "mic-b", label: "Mic B" },
  ]);
  fakeMediaDevices.dispatch("devicechange");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(callIndex, 2);
  assert.deepEqual(await cache.getDevices(), [
    { kind: "audioinput", deviceId: "mic-b", label: "Mic B" },
  ]);

  cache.dispose();
  assert.equal(fakeMediaDevices.listeners.has("devicechange"), false);
});

test("mo-qmixj4: switching saved mic preference in the same window takes effect immediately using cached device list", async () => {
  const fakeMediaDevices = makeFakeMediaDevices([
    { kind: "audioinput", deviceId: "mic-a", label: "Mic A" },
    { kind: "audioinput", deviceId: "mic-b", label: "Mic B" },
  ]);
  let savedMic = "mic-a";

  // Pre-warm passively at page load.
  const cache = prewarmAudioDeviceList(fakeMediaDevices);
  assert.ok(cache);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fakeMediaDevices.enumerateCalls, 1);
  assert.equal(fakeMediaDevices.getUserMediaCalls, 0);

  // First click resolves mic-a from the cached device list without enumerating again.
  const first = await resolveMicrophoneIdWithDeviceCache({
    readPreference: () => savedMic,
    mediaDevices: fakeMediaDevices,
  });
  assert.equal(first, "mic-a");
  assert.equal(fakeMediaDevices.enumerateCalls, 1);

  // Same-window preference change (no storage event fired).
  savedMic = "mic-b";
  const second = await resolveMicrophoneIdWithDeviceCache({
    readPreference: () => savedMic,
    mediaDevices: fakeMediaDevices,
  });
  assert.equal(second, "mic-b");
  assert.equal(fakeMediaDevices.enumerateCalls, 1);

  // Direct cachedEnumerateDevices also reuses the same pre-warmed cache.
  const direct = await cachedEnumerateDevices(fakeMediaDevices);
  assert.equal(direct.length, 2);
  assert.equal(fakeMediaDevices.enumerateCalls, 1);

  cache.dispose();
});

test("mo-qmixj4: createCachedDeviceList bounds cold lookup timeout and never blocks indefinitely", async () => {
  const fakeMediaDevices = {
    enumerateDevices: () => new Promise(() => {}),
    addEventListener() {},
    removeEventListener() {},
  };
  const cache = createCachedDeviceList({
    mediaDevices: fakeMediaDevices,
    coldTimeoutMs: 25,
    prewarm: true,
  });

  const startedAt = Date.now();
  const result = await cache.getDevices();
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(result, []);
  assert.equal(elapsed < 200, true);
  assert.equal(DEFAULT_COLD_MIC_TIMEOUT_MS >= 250 && DEFAULT_COLD_MIC_TIMEOUT_MS <= 300, true);
  cache.dispose();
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

test("mo-qmixj4: voice dock preserves error / settings when start() resolves after a permission error", async () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const chatKey = "chat-perm-error";
  let phase = "idle";

  store.registerVoiceController(chatKey, {
    ownerKey: "owner-perm-error",
    getPhase: () => phase,
    start: async () => {
      phase = "error";
      store.setVoiceStatus(chatKey, {
        active: true,
        phase: "error",
        error: "Microphone access is required for voice input.",
        errorAction: "settings",
      });
    },
  });

  const res = store.requestNativeVoice({
    targetId: "native-question:q-perm",
    action: "start",
    chatKey,
    onTranscript: () => {},
    onState: () => {},
  });
  assert.equal(res.ok, true);
  await new Promise((r) => setTimeout(r, 10));

  const status = store.getVoiceStatus(chatKey);
  assert.equal(status.phase, "error");
  assert.equal(status.errorAction, "settings");
  assert.equal(status.active, true);
});

test("mo-qmixj4: late rejection from an earlier start token does not roll back a newer active session", async () => {
  const store = createVoiceDockStore({ documentImpl: null });
  const chatKey = "chat-token-race";
  const firstStart = deferred();
  const secondStart = deferred();
  let startCount = 0;
  let phase = "idle";

  store.registerVoiceController(chatKey, {
    ownerKey: "owner-token-race",
    getPhase: () => phase,
    start: () => {
      startCount += 1;
      phase = "preparing";
      return startCount === 1 ? firstStart.promise : secondStart.promise;
    },
    cancel: () => {
      phase = "idle";
      store.setVoiceStatus(chatKey, { active: false, phase: "idle" });
    },
  });

  // Start #1
  store.requestNativeVoice({
    targetId: "native-question:q-1",
    action: "start",
    chatKey,
    onTranscript: () => {},
    onState: () => {},
  });
  // Cancel #1
  store.requestNativeVoice({
    targetId: "native-question:q-1",
    action: "stop",
    chatKey,
    onTranscript: () => {},
    onState: () => {},
  });
  assert.equal(store.getVoiceStatus(chatKey).phase, "idle");

  // Start #2 (new active session)
  store.requestNativeVoice({
    targetId: "native-question:q-2",
    action: "start",
    chatKey,
    onTranscript: () => {},
    onState: () => {},
  });
  phase = "recording";
  store.setVoiceStatus(chatKey, { active: true, phase: "recording", chatKey });

  // Late rejection from Start #1 must NOT roll back or clear Start #2.
  firstStart.reject(new Error("late failure from superseded start"));
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(store.getVoiceStatus(chatKey).phase, "recording");
  assert.equal(store.getVoiceStatus(chatKey).active, true);

  secondStart.resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.getVoiceStatus(chatKey).phase, "recording");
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

        // activeStartTokenByChat must be cleared so a retry is not deduplicated.
        invoke();
        assert.equal(startCalls, 2);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });
  }
}

test("mo-qmixj4: patch-voice-fast-start caches only enumerateDevices(), keeps getMicrophoneId fresh, and registers in build-assets.py", () => {
  const buildAssets = readFileSync(join(REPO_ROOT, "src/build-assets.py"), "utf8");
  assert.match(buildAssets, /"voice-fast-start"/);

  const output = execFileSync(
    "python3",
    [
      "-c",
      `
import runpy
ns = runpy.run_path("src/patch-voice-fast-start.py")
sample = "async function rU(){const p=readPref();return navigator.mediaDevices.enumerateDevices().then(d=>pick(d,p))} const cfg={getMicrophoneId:rU,onLevel:()=>{}};"
assert ns["is_voice_fast_start_bundle"](sample)
patched = ns["patch_cached_enumerate_devices"](sample)
assert "cachedEnumerateDevices(globalThis.navigator?.mediaDevices??null)" in patched
assert "getMicrophoneId:rU," in patched
assert "prewarmAudioDeviceList(" in ns["PREWARM_STMT"]
print("OK")
`,
    ],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(output.trim(), "OK");
});
