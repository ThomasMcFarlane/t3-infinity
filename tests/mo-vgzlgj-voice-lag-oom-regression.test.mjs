import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { installComposerDraftPersistence } from "../src/voice-draft-persistence.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";
import { createPinnedWidgetStore } from "../src/composer-widget-slot.mjs";
import { createTrialPendingAtom } from "../src/pending-requests.js";
import {
  getRailSeenStatsForTest,
  markRailSourceSeen,
  resetRailSeenForTest,
} from "../src/t3-transcript-rail.mjs";

const SRC_DIR = path.resolve(import.meta.dirname, "..", "src");

function makeMemoryStorage() {
  const data = new Map();
  return {
    get length() {
      return data.size;
    },
    key(index) {
      return [...data.keys()][index] ?? null;
    },
    getItem(k) {
      return data.has(k) ? data.get(k) : null;
    },
    setItem(k, v) {
      data.set(String(k), String(v));
    },
    removeItem(k) {
      data.delete(String(k));
    },
    clear() {
      data.clear();
    },
  };
}

test("mo-vgzlgj: installComposerDraftPersistence ignores streaming/waveform DOM churn and coalesces composer mounts via rAF", () => {
  const origMO = globalThis.MutationObserver;
  let observerCallback = null;
  class FakeMutationObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver;

  try {
    let qsaCalls = 0;
    const rafQueue = [];
    let cancelledRafIds = [];
    const storage = makeMemoryStorage();
    const doc = {
      body: { nodeType: 1, tagName: "BODY" },
      documentElement: { nodeType: 1, tagName: "HTML" },
      querySelectorAll() {
        qsaCalls += 1;
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const win = {
      location: { pathname: "/env:t1" },
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame(cb) {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame(id) {
        cancelledRafIds.push(id);
      },
    };

    const handle = installComposerDraftPersistence({
      documentImpl: doc,
      windowImpl: win,
      storage,
    });
    // Initial mount scan runs once.
    assert.equal(qsaCalls, 1);
    assert.equal(typeof observerCallback, "function");

    // Simulate 500 streaming token / voice waveform bar DOM mutations.
    for (let i = 0; i < 500; i += 1) {
      observerCallback([
        {
          type: "childList",
          addedNodes: [
            {
              nodeType: 1,
              tagName: "SPAN",
              matches: () => false,
              querySelector: () => null,
            },
          ],
          removedNodes: [],
        },
      ]);
    }
    // Zero extra querySelectorAll scans and zero rAF callbacks scheduled.
    assert.equal(qsaCalls, 1);
    assert.equal(rafQueue.length, 0);

    // Simulate 5 composer form mutations in the same frame -> coalesced to 1 rAF scan.
    for (let i = 0; i < 5; i += 1) {
      observerCallback([
        {
          type: "childList",
          addedNodes: [
            {
              nodeType: 1,
              tagName: "TEXTAREA",
              matches: (sel) => sel.includes("textarea"),
              querySelector: () => null,
            },
          ],
          removedNodes: [],
        },
      ]);
    }
    assert.equal(qsaCalls, 1);
    assert.equal(rafQueue.length, 1);

    // Flushing rAF executes exactly one scan.
    rafQueue.shift()();
    assert.equal(qsaCalls, 2);

    // Scheduling a scan then disposing cancels the pending rAF.
    observerCallback([
      {
        type: "childList",
        addedNodes: [
          {
            nodeType: 1,
            tagName: "FORM",
            matches: (sel) => sel.includes("data-chat-composer-form"),
            querySelector: () => null,
          },
        ],
        removedNodes: [],
      },
    ]);
    assert.equal(rafQueue.length, 1);
    handle();
    assert.equal(cancelledRafIds.length, 1);
  } finally {
    globalThis.MutationObserver = origMO;
  }
});

test("mo-vgzlgj: voice-dock suppresses React status notifications on 60fps level-only ticks and bounds per-chat maps", () => {
  const store = createVoiceDockStore({ documentImpl: null });
  let statusNotifications = 0;
  const unsub = store.subscribeVoiceStatus(() => {
    statusNotifications += 1;
  });

  // Start recording -> 1 notification.
  store.setVoiceStatus("env:t1", { phase: "recording", transcript: "" });
  assert.equal(statusNotifications, 1);

  // Simulate 1,000 audio level ticks (e.g. ~50s of 20Hz throttled 60fps metering).
  for (let i = 0; i < 1000; i += 1) {
    store.updateVoiceActivity("env:t1", { level: (i % 100) / 100 });
  }
  // Level-only ticks must NOT wake LiveVoiceTranscriptPopover subscribers.
  assert.equal(statusNotifications, 1);

  // Transcript update DOES notify subscribers immediately.
  store.updateVoiceActivity("env:t1", { level: 0.42, transcript: "hello world" });
  assert.equal(statusNotifications, 2);
  assert.equal(store.getVoiceStatus("env:t1").transcript, "hello world");

  // Churn 200 distinct chat keys; active status map stays bounded (<= 64).
  for (let i = 0; i < 200; i += 1) {
    store.setVoiceStatus(`env:churn-${i}`, { phase: "recording", transcript: `t-${i}` });
  }
  // Oldest evicted chat returns idle snapshot; newest retains recording state.
  assert.equal(store.getVoiceStatus("env:churn-0").phase, "idle");
  assert.equal(store.getVoiceStatus("env:churn-199").phase, "recording");

  unsub();
  store.reset();
});

test("mo-vgzlgj: createPinnedWidgetStore bounds in-memory chat cache under multi-hour thread churn", () => {
  let getItemCalls = 0;
  const backing = makeMemoryStorage();
  const storage = {
    getItem(k) {
      getItemCalls += 1;
      return backing.getItem(k);
    },
    setItem(k, v) {
      backing.setItem(k, v);
    },
    removeItem(k) {
      backing.removeItem(k);
    },
  };

  const store = createPinnedWidgetStore({
    storage,
    maxCachedChats: 16,
  });

  // Visit 50 unique threads.
  for (let i = 0; i < 50; i += 1) {
    store.getForChat(`env:thread-${i}`);
  }
  assert.equal(getItemCalls, 50);

  // Most recent 16 threads are cached in memory (0 extra storage reads).
  for (let i = 34; i < 50; i += 1) {
    store.getForChat(`env:thread-${i}`);
  }
  assert.equal(getItemCalls, 50);

  // Evicted oldest thread was dropped from memory and re-hydrates on demand.
  store.getForChat("env:thread-0");
  assert.equal(getItemCalls, 51);
});

test("mo-vgzlgj: pending-requests bounds __t3ThreadMetadata and prunes removed threads on connected environments", () => {
  const prevMeta = globalThis.__t3ThreadMetadata;
  globalThis.__t3ThreadMetadata = new Map();

  try {
    let shells = [];
    for (let i = 0; i < 700; i += 1) {
      shells.push({
        id: `t-${i}`,
        environmentId: "env-a",
        title: `Thread ${i}`,
        archivedAt: null,
      });
    }
    const connected = ["env-a"];
    const known = ["env-a"];
    const atomValues = new WeakMap();
    const makeAtom = (init) => {
      const atom = typeof init === "function" ? { read: init } : { value: init };
      if (typeof init !== "function") atomValues.set(atom, init);
      return atom;
    };
    const registry = {
      set(atom, val) {
        atomValues.set(atom, val);
      },
      get(atom) {
        return typeof atom.read === "function" ? atom.read((a) => registry.get(a)) : atomValues.get(atom);
      },
    };
    const shellsAtom = makeAtom(() => shells);
    const connectedIdsAtom = makeAtom(() => connected);
    const knownIdsAtom = makeAtom(() => known);
    const detailAtom = () => makeAtom(() => null);
    const stubAttentionStore = { getSnapshot: () => [], subscribe: () => () => {} };
    const stubHostApprovals = { publishGlobalApprovals() {} };

    const pendingAtom = createTrialPendingAtom(
      makeAtom,
      registry,
      shellsAtom,
      connectedIdsAtom,
      detailAtom,
      knownIdsAtom,
      stubAttentionStore,
      null,
      stubHostApprovals,
    );

    registry.get(pendingAtom);
    assert.ok(
      globalThis.__t3ThreadMetadata.size <= 512,
      `expected __t3ThreadMetadata.size <= 512, got ${globalThis.__t3ThreadMetadata.size}`,
    );

    // Shrink connected environment to 10 threads; stale entries on env-a are pruned immediately.
    shells = shells.slice(-10);
    registry.get(pendingAtom);
    assert.equal(globalThis.__t3ThreadMetadata.size, 10);
    pendingAtom.dispose?.();
  } finally {
    if (prevMeta === undefined) {
      delete globalThis.__t3ThreadMetadata;
    } else {
      globalThis.__t3ThreadMetadata = prevMeta;
    }
  }
});

test("mo-vgzlgj: transcript rail seenByThread stays bounded across 1-hour multi-thread churn", () => {
  resetRailSeenForTest();
  try {
    for (let t = 0; t < 200; t += 1) {
      const threadKey = `env:thread-${t}`;
      for (let s = 0; s < 600; s += 1) {
        markRailSourceSeen(threadKey, `src-${s}`);
      }
    }
    const stats = getRailSeenStatsForTest();
    assert.equal(stats.threads, 64);
    assert.equal(stats.totalSources, 64 * 500);
  } finally {
    resetRailSeenForTest();
  }
});

test("mo-vgzlgj: source guards verify voice-dock observers avoid characterData/subtree reflow storms", () => {
  const slotSrc = fs.readFileSync(path.join(SRC_DIR, "composer-widget-slot.mjs"), "utf8");
  const reloadSrc = fs.readFileSync(path.join(SRC_DIR, "reload-guard.mjs"), "utf8");

  // HostedInsetVoiceDock must not observe dockEl with characterData: true.
  assert.equal(
    slotSrc.includes("mo.observe(dockElRef.current, { childList: true, subtree: true, characterData: true })"),
    false,
    "HostedInsetVoiceDock must not observe dockEl with characterData/subtree",
  );
  // WarmEmbedOverlayItem MutationObserver must skip timeline rows and voice dock waveform ticks.
  assert.ok(
    slotSrc.includes('el.closest?.("[data-timeline-row-id]")'),
    "WarmEmbedOverlayItem observer must ignore timeline row mutations",
  );
  assert.ok(
    slotSrc.includes('el.closest?.(".t3-composer-voice-dock, [data-t3-voice-status-docked]")'),
    "WarmEmbedOverlayItem observer must ignore voice dock waveform ticks",
  );
  // Reload-guard MutationObserver must ignore voice dock waveform ticks.
  assert.ok(
    reloadSrc.includes('el?.closest?.(".t3-composer-voice-dock, [data-t3-voice-status-docked]")'),
    "reload-guard observer must ignore voice dock waveform ticks",
  );
});
