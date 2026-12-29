import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

import {
  createAudioChunkBuffer,
  createCachedMicrophoneIdResolver,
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

test("mo-qmixj4: createCachedMicrophoneIdResolver returns synchronously without blocking on enumerateDevices", async () => {
  const slowEnumerate = deferred();
  let calls = 0;
  const listeners = new Map();
  const fakeMediaDevices = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };

  const resolver = createCachedMicrophoneIdResolver({
    resolvePreferred: () => {
      calls += 1;
      return calls === 1 ? slowEnumerate.promise : Promise.resolve("usb-mic-2");
    },
    mediaDevices: fakeMediaDevices,
  });

  // First click returns immediately (undefined) while slow enumerateDevices runs in background.
  const firstResult = resolver.getMicrophoneId();
  assert.equal(firstResult, undefined);
  assert.equal(calls, 1);
  assert.equal(resolver.hasCachedValue(), false);
  assert.equal(listeners.has("devicechange"), true);

  // Resolve background refresh; subsequent click returns cached device synchronously.
  slowEnumerate.resolve("usb-mic-1");
  await slowEnumerate.promise;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolver.hasCachedValue(), true);
  assert.equal(resolver.getCachedId(), "usb-mic-1");

  const secondResult = resolver.getMicrophoneId();
  assert.equal(secondResult, "usb-mic-1");

  // Wait for the background refresh kicked off by secondResult, then verify devicechange also refreshes.
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolver.getCachedId(), "usb-mic-2");
  listeners.get("devicechange")();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls >= 3, true);

  resolver.dispose();
  assert.equal(listeners.has("devicechange"), false);
});

test("mo-qmixj4: resolveCachedMicrophoneId caches per resolver function", async () => {
  let count = 0;
  const fn = async () => {
    count += 1;
    return `mic-${count}`;
  };
  assert.equal(resolveCachedMicrophoneId(fn, null), undefined);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolveCachedMicrophoneId(fn, null), "mic-1");
});

test("mo-qmixj4: createAudioChunkBuffer buffers early chunks and flushes in FIFO order on handshake completion", () => {
  const received = [];
  const buffer = createAudioChunkBuffer({ maxChunks: 4, maxBytes: 100 });

  assert.equal(buffer.isAttached(), false);
  assert.equal(buffer.push(new Uint8Array([1, 2])), true);
  assert.equal(buffer.push(new Uint8Array([3, 4])), true);
  assert.equal(buffer.getBufferedCount(), 2);
  assert.equal(buffer.getBufferedBytes(), 4);

  buffer.attach((chunk) => received.push(Array.from(chunk)));
  assert.equal(buffer.isAttached(), true);
  assert.equal(buffer.getBufferedCount(), 0);
  assert.equal(buffer.getBufferedBytes(), 0);
  assert.deepEqual(received, [
    [1, 2],
    [3, 4],
  ]);

  // After attach, new chunks pass straight through to the sink.
  buffer.push(new Uint8Array([5, 6]));
  assert.deepEqual(received, [
    [1, 2],
    [3, 4],
    [5, 6],
  ]);

  buffer.clear();
  assert.equal(buffer.isAttached(), false);
});

test("mo-qmixj4: createAudioChunkBuffer bounds buffered chunks and drops oldest", () => {
  const buffer = createAudioChunkBuffer({ maxChunks: 2, maxBytes: 100 });
  buffer.push(new Uint8Array([1]));
  buffer.push(new Uint8Array([2]));
  buffer.push(new Uint8Array([3]));
  assert.equal(buffer.getBufferedCount(), 2);
  assert.equal(buffer.getDroppedCount(), 1);
  const flushed = [];
  buffer.attach((chunk) => flushed.push(chunk[0]));
  assert.deepEqual(flushed, [2, 3]);
});

test("mo-qmixj4: voice dock publishes optimistic preparing state synchronously on click and deduplicates double-clicks", async () => {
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

  // First click publishes preparing synchronously (0 ms) before slowStart resolves.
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

  // Rapid stop/cancel during startup cancels cleanly with no stuck state.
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

  // Declined start rolls optimistic preparing state back to idle.
  slowStart.resolve();
  await slowStart.promise;
  await Promise.resolve();
  assert.equal(store.getVoiceStatus("chat-2").phase, "idle");
});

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
