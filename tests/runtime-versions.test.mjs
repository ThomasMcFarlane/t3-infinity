import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRuntimeVersionsTelemetryAdapter, createEnvironmentTelemetryStore } from "../src/environments-drawer.mjs";

import {
  RUNTIME_LIMITS_PROXY_ENDPOINT,
  RUNTIME_VERSIONS_PATH,
  RUNTIME_VERSIONS_SAME_ORIGIN_PATH,
  RUNTIME_VERSIONS_THREAD_CACHE_MAX_ENTRIES,
  RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS,
  computeNextCpuLimit,
  computeNextMemoryLimit,
  createRuntimeDetailsComponent,
  createRuntimeTooltipComponent,
  createRuntimeVersionsStore,
  formatCliVersion,
  formatComponentLabel,
  formatCpuUsage,
  formatGrantKind,
  formatGrantRemaining,
  formatMemoryUsage,
  formatResourcePercent,
  formatShortDigest,
  formatShortVersion,
  getGrantBarState,
  getGrantRemaining,
  getResourceBarState,
  getRuntimeStatus,
  getRuntimeVersionsStore,
  httpOrigin,
  isCliComponentKey,
  normalizeRuntimeVersionsPayload,
  renderRuntimeLogo,
  resolveRuntimeBrand,
  resolveRuntimeVersionsUrl,
} from "../src/runtime-versions.mjs";

function makeFakeReact(snapshotRef) {
  return {
    useSyncExternalStore(subscribe, getSnapshot) {
      if (subscribe) {
        const snap = getSnapshot();
        return snap ?? snapshotRef.value;
      }
      return snapshotRef.value;
    },
  };
}

function fakeJsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

function collectNodes(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out);
    return out;
  }
  if (typeof node === "object") {
    if (predicate(node)) out.push(node);
    if (node.props && node.props.children !== undefined) {
      collectNodes(node.props.children, predicate, out);
    }
  }
  return out;
}

describe("resolveRuntimeVersionsUrl", () => {
  test("uses same-origin relative path on web origins", () => {
    assert.equal(resolveRuntimeVersionsUrl({ location: { protocol: "https:" } }), RUNTIME_VERSIONS_PATH);
    assert.equal(resolveRuntimeVersionsUrl({ location: { protocol: "http:" } }), RUNTIME_VERSIONS_PATH);
  });

  test("resolves desktop bootstrap primary httpBaseUrl on t3code://app", () => {
    const win = {
      location: { protocol: "t3code:" },
      desktopBridge: {
        getLocalEnvironmentBootstraps() {
          return [
            { id: "secondary", httpBaseUrl: "http://127.0.0.1:9999/" },
            { id: "primary", httpBaseUrl: "http://127.0.0.1:3773/" },
          ];
        },
      },
    };
    assert.equal(resolveRuntimeVersionsUrl(win), "http://127.0.0.1:3773/api/runtime-versions");
  });

  test("returns null when desktop bootstrap is missing", () => {
    assert.equal(resolveRuntimeVersionsUrl({ location: { protocol: "t3code:" } }), null);
    assert.equal(resolveRuntimeVersionsUrl(null), null);
  });
});

describe("formatting helpers", () => {
  test("formatShortDigest extracts 12 hex chars from sha256 digest", () => {
    assert.equal(
      formatShortDigest("sha256:ABCDEF0123456789abcdef0123456789"),
      "abcdef012345",
    );
    assert.equal(formatShortDigest("short"), "short");
    assert.equal(formatShortDigest(""), null);
    assert.equal(formatShortDigest(null), null);
  });

  test("formatShortVersion truncates long hex SHAs and preserves semver", () => {
    assert.equal(formatShortVersion("0123456789abcdef012345"), "0123456789ab");
    assert.equal(formatShortVersion("v1.4.2"), "v1.4.2");
    assert.equal(formatShortVersion(undefined), null);
  });

  test("formatCliVersion, isCliComponentKey, and formatComponentLabel", () => {
    assert.equal(formatCliVersion({ name: "agy", version: "2.1.0" }), "agy 2.1.0");
    assert.equal(formatCliVersion({ name: "claude" }), "claude");
    assert.equal(formatCliVersion({ version: "1.0.0" }), "1.0.0");
    assert.equal(formatCliVersion(null), null);
    assert.equal(isCliComponentKey("cli"), true);
    assert.equal(isCliComponentKey("cli:codex"), true);
    assert.equal(isCliComponentKey("agentGuard"), false);
    assert.equal(formatComponentLabel("agentRuntimeDigest"), "Pod image");
    assert.equal(formatComponentLabel("agentGuard"), "agent-guard");
    assert.equal(formatComponentLabel("ais"), ".ais");
    assert.equal(formatComponentLabel("cli"), "CLI");
    assert.equal(formatComponentLabel("cli:codex"), "codex CLI");
    assert.equal(formatComponentLabel("cli:agy"), "agy CLI");
    // Prototype key guard
    assert.equal(formatComponentLabel("constructor"), "constructor");
    assert.equal(formatComponentLabel("toString"), "toString");
  });
});

describe("getRuntimeStatus", () => {
  test("uses server flags as the only source of truth (v1.2.3 vs 1.2.3 is current)", () => {
    const latest = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "abc123",
      ais: "def456",
      clis: { agy: "1.2.3", codex: "1.2.3" },
    };
    const entry = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "vabc123",
      ais: "def456",
      cli: { name: "agy", version: "v1.2.3" },
      updateAvailable: false,
      restartRequired: false,
      outdatedComponents: [],
    };
    const status = getRuntimeStatus(entry, latest);
    assert.equal(status.state, "current");
    assert.equal(status.label, "Up to date");
    assert.equal(status.updateAvailable, false);
    assert.equal(status.restartRequired, false);
    assert.deepEqual(status.outdatedComponents, []);
  });

  test("does NOT run client-side drift comparison when server says current", () => {
    const status = getRuntimeStatus(
      {
        agentGuard: "old-sha",
        cli: { name: "codex", version: "0.9.0" },
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      {
        agentGuard: "new-sha",
        clis: { codex: "1.0.0" },
      },
    );
    assert.equal(status.state, "current");
    assert.equal(status.label, "Up to date");
    assert.deepEqual(status.outdatedComponents, []);
  });

  test("returns Restart required when restartRequired is true", () => {
    const status = getRuntimeStatus({
      agentRuntimeDigest: "sha256:old",
      updateAvailable: true,
      restartRequired: true,
      outdatedComponents: ["agentRuntimeDigest", "agentGuard"],
    });
    assert.equal(status.state, "restart");
    assert.equal(status.label, "Restart required");
    assert.deepEqual(status.outdatedComponents, ["agentRuntimeDigest", "agentGuard"]);
  });

  test("returns Update available for cli:codex when server reports it outdated", () => {
    const status = getRuntimeStatus(
      {
        cli: { name: "codex", version: "0.9.0" },
        updateAvailable: true,
        restartRequired: false,
        outdatedComponents: ["cli:codex"],
      },
      {
        clis: { codex: "1.0.0" },
      },
    );
    assert.equal(status.state, "update");
    assert.equal(status.label, "Update available");
    assert.deepEqual(status.outdatedComponents, ["cli:codex"]);
  });

  test("returns Unknown when thread has no version data (node-c fixture) or latest is empty", () => {
    const emptyNodeC = {
      podName: "agent-run-node-c",
      node: "node-c",
      agentRuntimeDigest: null,
      agentGuard: null,
      ais: null,
      cli: null,
      updateAvailable: false,
      restartRequired: false,
      outdatedComponents: [],
    };
    const latest = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "abc123",
      ais: "def456",
      clis: { codex: "1.2.3" },
    };
    const statusNoVersions = getRuntimeStatus(emptyNodeC, latest);
    assert.equal(statusNoVersions.state, "unknown");
    assert.equal(statusNoVersions.label, "Unknown");

    const statusNoLatest = getRuntimeStatus(
      {
        agentGuard: "abc123",
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      null,
    );
    assert.equal(statusNoLatest.state, "unknown");
    assert.equal(statusNoLatest.label, "Unknown");

    // Pod has agentRuntimeDigest only, latest lacks agentRuntimeDigest -> Unknown
    const statusDisjointDigest = getRuntimeStatus(
      {
        agentRuntimeDigest: "sha256:111111111111222222222222",
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      {
        agentGuard: "abc123",
        ais: "def456",
        clis: { codex: "1.2.3" },
      },
    );
    assert.equal(statusDisjointDigest.state, "unknown");
    assert.equal(statusDisjointDigest.label, "Unknown");

    // Pod has codex CLI version only, latest.clis has claude only -> Unknown
    const statusDisjointCli = getRuntimeStatus(
      {
        cli: { name: "codex", version: "1.2.3" },
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      {
        clis: { claude: "2.0.0" },
      },
    );
    assert.equal(statusDisjointCli.state, "unknown");
    assert.equal(statusDisjointCli.label, "Unknown");
  });
});

describe("normalizeRuntimeVersionsPayload", () => {
  test("rejects invalid top-level payloads", () => {
    assert.equal(normalizeRuntimeVersionsPayload(null), null);
    assert.equal(normalizeRuntimeVersionsPayload([]), null);
    assert.equal(normalizeRuntimeVersionsPayload({}), null);
    assert.equal(normalizeRuntimeVersionsPayload({ threads: [] }), null);
  });

  test("coerces malformed non-string fields to null so React never crashes", () => {
    const normalized = normalizeRuntimeVersionsPayload({
      latest: {
        agentRuntimeDigest: { bad: true },
        agentGuard: 12345,
        ais: "good-ais",
        clis: { codex: "1.2.3", bad: { v: 2 }, constructor: "ignored-non-issue" },
        updatedAt: [],
      },
      threads: {
        "t-malformed": {
          podName: { a: 1 },
          node: 42,
          environmentId: false,
          provider: ["gemini"],
          podStartedAt: { ts: 1 },
          agentRuntimeDigest: 999,
          agentGuard: null,
          ais: "   ",
          cli: { name: "codex", version: { nested: "obj" } },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: ["cli:codex", 123, { x: 1 }, ""],
        },
      },
    });
    assert.equal(normalized.latest.agentRuntimeDigest, null);
    assert.equal(normalized.latest.agentGuard, null);
    assert.equal(normalized.latest.ais, "good-ais");
    assert.equal(normalized.latest.clis.codex, "1.2.3");
    assert.equal(normalized.latest.clis.bad, undefined);
    assert.equal(normalized.latest.updatedAt, null);

    const t = normalized.threads["t-malformed"];
    assert.equal(t.podName, null);
    assert.equal(t.node, null);
    assert.equal(t.environmentId, null);
    assert.equal(t.provider, null);
    assert.equal(t.podStartedAt, null);
    assert.equal(t.agentRuntimeDigest, null);
    assert.equal(t.agentGuard, null);
    assert.equal(t.ais, null);
    assert.deepEqual(t.cli, { name: "codex", version: null });
    assert.deepEqual(t.outdatedComponents, ["cli:codex"]);
    assert.equal(t.updateAvailable, false);
    assert.equal(t.restartRequired, false);

    // Truthy non-boolean values must not flip flags true
    const nonBool = normalizeRuntimeVersionsPayload({
      threads: {
        "t-truthy": {
          updateAvailable: "false",
          restartRequired: 1,
        },
      },
    });
    assert.equal(nonBool.threads["t-truthy"].updateAvailable, false);
    assert.equal(nonBool.threads["t-truthy"].restartRequired, false);
  });
});

describe("createRuntimeVersionsStore", () => {
  test("deduplicates in-flight fetches and sends no custom headers", async () => {
    let calls = 0;
    let lastArgs = null;
    let resolveFetch;
    const fetchImpl = (...args) => {
      calls += 1;
      lastArgs = args;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    };
    const store = createRuntimeVersionsStore({
      fetchImpl,
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
    });

    const p1 = store.refresh();
    const p2 = store.refresh();
    assert.equal(calls, 1);
    assert.equal(lastArgs[0], RUNTIME_VERSIONS_SAME_ORIGIN_PATH);
    assert.equal(lastArgs[1]?.mode, "same-origin");
    assert.equal(lastArgs[1]?.credentials, "omit");
    assert.equal(lastArgs[1]?.cache, "no-store");
    assert.equal(lastArgs[1]?.redirect, "error");
    assert.equal(lastArgs[1]?.headers, undefined);

    resolveFetch({
      ok: true,
      async json() {
        return {
          latest: { agentRuntimeDigest: "sha256:aaaaaaaaaaaa1111" },
          threads: {
            "thread-1": {
              podName: "agent-run-abc",
              node: "node-a",
              agentRuntimeDigest: "sha256:bbbbbbbbbbbb2222",
              agentGuard: "g1",
              ais: "a1",
              cli: { name: "agy", version: "2.1" },
              updateAvailable: true,
              restartRequired: true,
              outdatedComponents: ["agentRuntimeDigest"],
            },
          },
        };
      },
    });

    await Promise.all([p1, p2]);
    const info = store.getThreadEntry("thread-1");
    assert.ok(info);
    assert.equal(info.status.state, "restart");
    assert.equal(store.getThreadEntry("missing"), null);
  });

  test("aborts hung fetches after timeout and clears timeout in finally", async () => {
    let timeoutCleared = false;
    let capturedSignal = null;
    let scheduledCb = null;
    const store = createRuntimeVersionsStore({
      fetchImpl: (url, opts) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return new Promise((_resolve, reject) => {
            capturedSignal = opts?.signal ?? null;
            capturedSignal?.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          });
        }
        return Promise.resolve({ ok: false, status: 404 });
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
      fetchTimeoutMs: 50,
      setTimeoutImpl(fn) {
        scheduledCb = fn;
        return 77;
      },
      clearTimeoutImpl(id) {
        if (id === 77) timeoutCleared = true;
      },
    });

    const p = store.refresh();
    assert.ok(capturedSignal);
    assert.equal(typeof scheduledCb, "function");
    scheduledCb();
    await p;
    assert.equal(capturedSignal.aborted, true);
    assert.equal(timeoutCleared, true);
  });

  test("skips immediate re-fetch on hover when snapshot is fresh (< 60s old)", async () => {
    let calls = 0;
    let now = 1_000_000;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, async json() { return { latest: null, threads: {} }; } };
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 60_000,
      nowImpl: () => now,
      setIntervalImpl: () => 1,
      clearIntervalImpl: () => {},
    });

    const unsub1 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    unsub1();

    // Hover again 10s later -> snapshot is fresh, no fetch.
    now += 10_000;
    const unsub2 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    unsub2();

    // Hover again 61s later -> snapshot is stale, fetches.
    now += 51_000;
    const unsub3 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 2);
    unsub3();
  });

  test("backs off 15s on sequential hovers during a 404/outage", async () => {
    let calls = 0;
    let now = 2_000_000;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        calls += 1;
        return { ok: false, status: 404 };
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 60_000,
      failureBackoffMs: 15_000,
      nowImpl: () => now,
      setIntervalImpl: () => 1,
      clearIntervalImpl: () => {},
    });

    const unsub1 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    // First refresh probes same-origin runtime versions (404), config (404), then /api/runtime-versions (404).
    assert.equal(calls, 3);
    unsub1();

    // Hover 5s later during 404 -> backed off, no fetch.
    now += 5_000;
    const unsub2 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 3);
    unsub2();

    // Hover 16s after failure -> retries only /api/runtime-versions (same-origin & config 404 cached).
    now += 11_000;
    const unsub3 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 4);
    unsub3();
  });

  test("expires stale snapshot after 3 consecutive failed polls", async () => {
    let fail = false;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        if (fail) return { ok: false, status: 503 };
        return {
          ok: true,
          async json() {
            return {
              latest: { agentGuard: "g1" },
              threads: { t1: { agentGuard: "g1" } },
            };
          },
        };
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
      maxConsecutiveFailures: 3,
    });

    await store.refresh();
    assert.ok(store.getSnapshot());

    fail = true;
    await store.refresh();
    assert.ok(store.getSnapshot());
    await store.refresh();
    assert.ok(store.getSnapshot());
    await store.refresh();
    assert.equal(store.getSnapshot(), null);
  });

  test("degrades silently on 404 and network errors", async () => {
    const store404 = createRuntimeVersionsStore({
      fetchImpl: async () => ({ ok: false, status: 404 }),
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
    });
    await store404.refresh();
    assert.equal(store404.getSnapshot(), null);

    const storeErr = createRuntimeVersionsStore({
      fetchImpl: async () => {
        throw new Error("offline");
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
    });
    await storeErr.refresh();
    assert.equal(storeErr.getSnapshot(), null);
  });

  test("skips polling while document is hidden and refreshes when visible", async () => {
    let calls = 0;
    const listeners = new Map();
    const doc = {
      visibilityState: "hidden",
      addEventListener(name, fn) {
        listeners.set(name, fn);
      },
      removeEventListener(name) {
        listeners.delete(name);
      },
    };
    let intervalCb = null;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, async json() { return { latest: null, threads: {} }; } };
      },
      win: { location: { protocol: "https:" } },
      doc,
      pollIntervalMs: 60_000,
      setIntervalImpl(fn) {
        intervalCb = fn;
        return 123;
      },
      clearIntervalImpl() {
        intervalCb = null;
      },
    });

    const unsub = store.subscribe(() => {});
    assert.equal(calls, 0);
    intervalCb();
    assert.equal(calls, 0);

    doc.visibilityState = "visible";
    listeners.get("visibilitychange")();
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);

    unsub();
    assert.equal(intervalCb, null);
    assert.equal(listeners.size, 0);
  });
});

describe("component factories", () => {
  test("tooltip and details components return null without a thread entry", () => {
    const React = makeFakeReact({ value: null });
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    assert.equal(Tooltip({ threadId: "unknown-thread" }), null);
    assert.equal(Details({ threadId: "unknown-thread" }), null);
  });

  test("renders populated .cluster #6605 fixtures including cli:codex, v1.2.3 vs 1.2.3, and empty node-c entry", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      latest: {
        agentRuntimeDigest: "sha256:abcdef01234567890000111122223333",
        agentGuard: "1111222233334444",
        ais: "aaaabbbbccccdddd",
        clis: { codex: "1.2.3", agy: "2.0.0" },
        updatedAt: "2026-12-26T09:00:00Z",
      },
      threads: {
        "t-outdated": {
          podName: "agent-run-node-a",
          node: "node-a",
          provider: "codex",
          podStartedAt: "2026-12-26T08:00:00Z",
          agentRuntimeDigest: "sha256:99998888777766665555444433332222",
          agentGuard: "1111222233334444",
          ais: "aaaabbbbccccdddd",
          cli: { name: "codex", version: "1.1.0" },
          updateAvailable: true,
          restartRequired: true,
          outdatedComponents: ["agentRuntimeDigest", "cli:codex"],
        },
        "t-vprefix": {
          podName: "agent-run-node-b",
          node: "node-b",
          provider: "codex",
          agentRuntimeDigest: "sha256:abcdef01234567890000111122223333",
          agentGuard: "1111222233334444",
          ais: "aaaabbbbccccdddd",
          cli: { name: "codex", version: "v1.2.3" },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
        "t-node-c-empty": {
          podName: "agent-run-node-c",
          node: "node-c",
          agentRuntimeDigest: null,
          agentGuard: null,
          ais: null,
          cli: null,
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
        "t-malformed": {
          podName: { nested: "bad" },
          node: 123,
          agentRuntimeDigest: "sha256:abcdef01234567890000111122223333",
          cli: { name: "agy", version: { bad: true } },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: ["cli:agy", 42],
        },
      },
    });

    const originalGetSnapshot = getRuntimeVersionsStore().getSnapshot;
    const React = {
      useSyncExternalStore(_sub, _getSnap) {
        return fixture;
      },
    };
    assert.equal(typeof originalGetSnapshot, "function");

    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    // Outdated thread with cli:codex: collapsed toggle carries status dot; expanded shows details
    const outdatedCollapsed = Details({ threadId: "t-outdated" });
    const collapsedBadges = collectNodes(outdatedCollapsed, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(collapsedBadges[0].props["data-t3-runtime-status"], "restart");
    assert.equal(collectNodes(outdatedCollapsed, (n) => n.props?.["data-t3-runtime-toggle"] === "true").length, 1);
    assert.equal(collectNodes(outdatedCollapsed, (n) => n.props?.["data-t3-runtime-expanded-body"] === "true").length, 0);

    const outdatedDetails = Details({ threadId: "t-outdated", defaultExpanded: true });
    const outdatedBadges = collectNodes(outdatedDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(outdatedBadges[0].props["data-t3-runtime-status"], "restart");
    const outdatedSummaryNodes = collectNodes(outdatedDetails, (n) => n.props?.className === "t3-rt-outdated-summary");
    assert.equal(outdatedSummaryNodes[0].props.children, "Outdated: Pod image, codex CLI");
    const outdatedRows = collectNodes(outdatedDetails, (n) => String(n.props?.className ?? "").includes("t3-rt-row--outdated"));
    assert.equal(outdatedRows.length, 2);
    // Duplicate Node row is intentionally removed (node is shown in native Thread Info header)
    const rowLabels = collectNodes(outdatedDetails, (n) => n.props?.className === "t3-rt-row-label").map((n) => n.props.children);
    assert.equal(rowLabels.includes("Node"), false);

    const outdatedTip = Tooltip({ threadId: "t-outdated" });
    const outdatedTipBadge = collectNodes(outdatedTip, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(outdatedTipBadge[0].props["data-t3-runtime-status"], "restart");

    // v1.2.3 vs 1.2.3 thread is Up to date (server says current)
    const vprefixDetails = Details({ threadId: "t-vprefix" });
    const vprefixBadge = collectNodes(vprefixDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(vprefixBadge[0].props["data-t3-runtime-status"], "current");

    // Empty node-c entry renders Unknown (not green Up to date)
    const emptyDetails = Details({ threadId: "t-node-c-empty" });
    const emptyBadge = collectNodes(emptyDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(emptyBadge[0].props["data-t3-runtime-status"], "unknown");
    assert.equal(Tooltip({ threadId: "t-node-c-empty" }), null);

    // Malformed payload does not crash render
    const malDetails = Details({ threadId: "t-malformed" });
    assert.ok(malDetails);
    const malBadge = collectNodes(malDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(malBadge[0].props["data-t3-runtime-status"], "update");
  });

  test("renders nothing extra for resources when absent or null", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "g1" },
      threads: {
        "t-no-res": {
          agentGuard: "g1",
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
        "t-null-res": {
          agentGuard: "g1",
          resources: null,
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    for (const id of ["t-no-res", "t-null-res"]) {
      assert.equal(collectNodes(Tooltip({ threadId: id }), (n) => n.props?.["data-t3-runtime-resources"]).length, 0);
      assert.equal(collectNodes(Details({ threadId: id }), (n) => n.props?.["data-t3-runtime-resources"]).length, 0);
      assert.equal(collectNodes(Details({ threadId: id }), (n) => n.props?.role === "progressbar").length, 0);
    }
  });

  test("renders CPU & memory bars, raised badge, partial limits, and threshold states", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "g1" },
      threads: {
        "t-full": {
          agentGuard: "g1",
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
          resources: {
            cpuUsedMillicores: 420,
            cpuLimitMillicores: 4000,
            cpuPercent: 10.5,
            memoryUsedBytes: 1610612736,
            memoryLimitBytes: 8589934592,
            memoryPercent: 18.75,
            raised: true,
            updatedAt: "2026-12-26T13:17:00Z",
          },
        },
        "t-cpu-only": {
          agentGuard: "g1",
          resources: {
            cpuUsedMillicores: 3200,
            cpuLimitMillicores: 4000,
            memoryLimitBytes: 0,
            raised: false,
          },
        },
        "t-mem-only-critical": {
          resources: {
            cpuLimitMillicores: -1,
            memoryUsedBytes: 760 * 1024 * 1024,
            memoryLimitBytes: 800 * 1024 * 1024,
            raised: true,
          },
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    // Full thread details
    const fullDetails = Details({ threadId: "t-full" });
    const fullBars = collectNodes(fullDetails, (n) => n.props?.role === "progressbar");
    assert.equal(fullBars.length, 2);
    assert.equal(fullBars[0].props["aria-label"], "CPU");
    assert.equal(fullBars[0].props["aria-valuenow"], 11);
    assert.equal(fullBars[1].props["aria-label"], "Memory");
    assert.equal(fullBars[1].props["aria-valuenow"], 19);
    const fullUsageTexts = collectNodes(fullDetails, (n) => n.props?.className === "t3-rt-res-usage").map((n) => n.props.children);
    assert.deepEqual(fullUsageTexts, ["0.42 / 4 vCPU", "1.5 / 8 GiB"]);
    const fullPctTexts = collectNodes(fullDetails, (n) => String(n.props?.className ?? "").startsWith("t3-rt-res-pct")).map((n) => n.props.children);
    assert.deepEqual(fullPctTexts, ["11%", "19%"]);
    assert.equal(collectNodes(fullDetails, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 1);

    // Full thread tooltip
    const fullTip = Tooltip({ threadId: "t-full" });
    const tipBars = collectNodes(fullTip, (n) => n.props?.role === "progressbar");
    assert.equal(tipBars.length, 2);
    assert.equal(collectNodes(fullTip, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 1);
    const tipUsageTexts = collectNodes(fullTip, (n) => n.props?.className === "t3-rt-res-usage").map((n) => n.props.children);
    assert.deepEqual(tipUsageTexts, ["0.42 / 4 vCPU", "1.5 / 8 GiB"]);

    // CPU-only warning state
    const cpuOnlyDetails = Details({ threadId: "t-cpu-only" });
    const cpuOnlyBars = collectNodes(cpuOnlyDetails, (n) => n.props?.role === "progressbar");
    assert.equal(cpuOnlyBars.length, 1);
    assert.equal(cpuOnlyBars[0].props["aria-label"], "CPU");
    assert.equal(cpuOnlyBars[0].props["aria-valuenow"], 80);
    assert.equal(collectNodes(cpuOnlyDetails, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill--warning")).length, 1);
    assert.equal(collectNodes(cpuOnlyDetails, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 0);

    // Memory-only critical state without version fields
    const memTip = Tooltip({ threadId: "t-mem-only-critical" });
    assert.ok(memTip);
    const memBars = collectNodes(memTip, (n) => n.props?.role === "progressbar");
    assert.equal(memBars.length, 1);
    assert.equal(memBars[0].props["aria-label"], "Memory");
    assert.equal(memBars[0].props["aria-valuenow"], 95);
    assert.equal(collectNodes(memTip, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill--critical")).length, 1);
    assert.equal(collectNodes(memTip, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 1);
    const memUsage = collectNodes(memTip, (n) => n.props?.className === "t3-rt-res-usage").map((n) => n.props.children);
    assert.deepEqual(memUsage, ["760 / 800 MiB"]);

    const memDetails = Details({ threadId: "t-mem-only-critical" });
    assert.ok(memDetails);
    assert.equal(collectNodes(memDetails, (n) => n.props?.role === "progressbar").length, 1);
  });

  test("matches context bar smallest non-zero fill (max(N%, 6px)) and uncapped over-limit hover title", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      threads: {
        "t-edge": {
          resources: {
            cpuUsedMillicores: 4,
            cpuLimitMillicores: 16000,
            memoryUsedBytes: 9.75 * 1024 ** 3,
            memoryLimitBytes: 4 * 1024 ** 3,
          },
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    const out = Details({ threadId: "t-edge" });
    const fills = collectNodes(out, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill"));
    assert.equal(fills.length, 2);
    assert.equal(fills[0].props.style.width, "max(0.03%, 6px)");
    assert.equal(fills[1].props.style.width, "max(100%, 6px)");
    const rows = collectNodes(out, (n) => n.props?.["data-t3-resource-kind"]);
    assert.equal(rows[1].props.title, "Memory: 9.75 / 4 GiB (243.75%)");
  });
});

describe("resource formatting and normalization (mo-6eoiuk)", () => {
  test("formatCpuUsage formats vCPU cleanly without awkward decimals", () => {
    assert.equal(formatCpuUsage(420, 4000), "0.42 / 4 vCPU");
    assert.equal(formatCpuUsage(420.000001, 4000), "0.42 / 4 vCPU");
    assert.equal(formatCpuUsage(1500, 4000), "1.5 / 4 vCPU");
    assert.equal(formatCpuUsage(5, 4000), "0.005 / 4 vCPU");
    assert.equal(formatCpuUsage(0, 2000), "0 / 2 vCPU");
    assert.equal(formatCpuUsage(null, 4000), "— / 4 vCPU");
    assert.equal(formatCpuUsage(420, 0), null);
    assert.equal(formatCpuUsage(420, null), null);
  });

  test("formatMemoryUsage uses GiB and MiB cleanly", () => {
    const GiB = 1024 ** 3;
    const MiB = 1024 ** 2;
    assert.equal(formatMemoryUsage(1.5 * GiB, 8 * GiB), "1.5 / 8 GiB");
    assert.equal(formatMemoryUsage(512 * MiB, 768 * MiB), "512 / 768 MiB");
    assert.equal(formatMemoryUsage(512 * MiB, 8 * GiB), "512 MiB / 8 GiB");
    assert.equal(formatMemoryUsage(512 * 1024, 512 * MiB), "<1 / 512 MiB");
    assert.equal(formatMemoryUsage(null, 8 * GiB), "— / 8 GiB");
    assert.equal(formatMemoryUsage(100, 0), null);
  });

  test("formatResourcePercent and getResourceBarState handle clamping and thresholds", () => {
    assert.equal(formatResourcePercent(0), "0%");
    assert.equal(formatResourcePercent(0.4), "<1%");
    assert.equal(formatResourcePercent(10.5), "11%");
    assert.equal(formatResourcePercent(140), "100%");
    assert.equal(formatResourcePercent(null), null);

    assert.equal(getResourceBarState(null), "unknown");
    assert.equal(getResourceBarState(10.5), "normal");
    assert.equal(getResourceBarState(79.9), "normal");
    assert.equal(getResourceBarState(80), "warning");
    assert.equal(getResourceBarState(89.9), "warning");
    assert.equal(getResourceBarState(90), "critical");
    assert.equal(getResourceBarState(120), "critical");
  });

  test("normalizeRuntimeVersionsPayload parses, computes, clamps, and guards resources", () => {
    const payload = normalizeRuntimeVersionsPayload({
      threads: {
        "t-contract": {
          resources: {
            cpuUsedMillicores: 420,
            cpuLimitMillicores: 4000,
            cpuPercent: 10.5,
            memoryUsedBytes: 1610612736,
            memoryLimitBytes: 8589934592,
            memoryPercent: 18.75,
            raised: true,
            updatedAt: "2026-12-26T13:17:00Z",
          },
        },
        "t-clamped-and-computed": {
          resources: {
            cpuUsedMillicores: "1000",
            cpuLimitMillicores: "4000",
            cpuPercent: -10,
            memoryUsedBytes: 1024 * 1024 * 1024,
            memoryLimitBytes: 2 * 1024 * 1024 * 1024,
            memoryPercent: 250,
            raised: "true",
          },
        },
        "t-invalid-limits": {
          resources: {
            cpuUsedMillicores: 100,
            cpuLimitMillicores: 0,
            memoryUsedBytes: 100,
            memoryLimitBytes: "bad",
            raised: true,
          },
        },
        "t-non-object": {
          resources: "nope",
        },
      },
    });

    assert.deepEqual(payload.threads["t-contract"].resources, {
      cpuUsedMillicores: 420,
      cpuLimitMillicores: 4000,
      cpuPercent: 10.5,
      memoryUsedBytes: 1610612736,
      memoryLimitBytes: 8589934592,
      memoryPercent: 18.75,
      raised: true,
      updatedAt: "2026-12-26T13:17:00Z",
    });

    const computed = payload.threads["t-clamped-and-computed"].resources;
    assert.equal(computed.cpuUsedMillicores, 1000);
    assert.equal(computed.cpuLimitMillicores, 4000);
    assert.equal(computed.cpuPercent, 25);
    assert.equal(computed.memoryPercent, 100);
    assert.equal(computed.raised, false);

    assert.equal(payload.threads["t-invalid-limits"].resources, null);
    assert.equal(payload.threads["t-non-object"].resources, null);
  });
});

describe("activeGrants formatting, normalization, and UI (mo-z29pxn)", () => {
  test("formatGrantKind formats known kinds, short unknowns, and guards prototype keys", () => {
    assert.equal(formatGrantKind("ssh"), "SSH");
    assert.equal(formatGrantKind("db"), "DB");
    assert.equal(formatGrantKind("lan-egress"), "LAN");
    assert.equal(formatGrantKind("postgres"), "DB");
    assert.equal(formatGrantKind("secret"), "Secret");
    assert.equal(formatGrantKind("k8s"), "K8s");
    assert.equal(formatGrantKind("nfs"), "NFS");
    assert.equal(formatGrantKind("custom-grant"), "custom-grant");
    assert.equal(formatGrantKind("constructor"), "constructor");
    assert.equal(formatGrantKind("toString"), "toString");
    assert.equal(formatGrantKind(""), "Grant");
    assert.equal(formatGrantKind(null), "Grant");
  });

  test("formatGrantRemaining formats seconds, minutes, hours, days, and expired cleanly", () => {
    assert.equal(formatGrantRemaining(0), "Expired");
    assert.equal(formatGrantRemaining(-12), "Expired");
    assert.equal(formatGrantRemaining(45), "45s");
    assert.equal(formatGrantRemaining(0.5), "1s");
    assert.equal(formatGrantRemaining(59.5), "1m");
    assert.equal(formatGrantRemaining(2580), "43m");
    assert.equal(formatGrantRemaining(3599.5), "1h");
    assert.equal(formatGrantRemaining(3600), "1h");
    assert.equal(formatGrantRemaining(3720), "1h 2m");
    assert.equal(formatGrantRemaining(86399.5), "1d");
    assert.equal(formatGrantRemaining(86400), "1d");
    assert.equal(formatGrantRemaining(90000), "1d 1h");
    assert.equal(formatGrantRemaining(null), null);
    assert.equal(formatGrantRemaining(Number.NaN), null);
  });

  test("getGrantBarState applies remaining-time thresholds (<=20% warning, <=10% critical)", () => {
    assert.equal(getGrantBarState(null), "unknown");
    assert.equal(getGrantBarState(100), "normal");
    assert.equal(getGrantBarState(20.1), "normal");
    assert.equal(getGrantBarState(20), "warning");
    assert.equal(getGrantBarState(10.1), "warning");
    assert.equal(getGrantBarState(10), "critical");
    assert.equal(getGrantBarState(0), "critical");
  });

  test("getGrantRemaining prefers live expiresAt and falls back to remainingSeconds", () => {
    const nowMs = Date.parse("2026-12-26T13:17:00Z");
    const live = getGrantRemaining({
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
      durationSeconds: 3600,
      remainingSeconds: 9999,
    }, nowMs);
    assert.equal(live.remainingSeconds, 2580);
    assert.equal(live.totalSeconds, 3600);
    assert.equal(live.percent, 71.67);
    assert.equal(live.expired, false);
    assert.equal(live.state, "normal");

    // Derives total duration from grantedAt -> expiresAt when durationSeconds absent
    const derived = getGrantRemaining({
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
    }, Date.parse("2026-12-26T13:51:00Z"));
    assert.equal(derived.remainingSeconds, 540);
    assert.equal(derived.totalSeconds, 3600);
    assert.equal(derived.percent, 15);
    assert.equal(derived.state, "warning");

    // Critical at <= 10%
    const critical = getGrantRemaining({
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
      durationSeconds: 3600,
    }, Date.parse("2026-12-26T13:55:00Z"));
    assert.equal(critical.remainingSeconds, 300);
    assert.equal(critical.percent, 8.33);
    assert.equal(critical.state, "critical");

    // Expired when expiresAt <= nowMs
    const expired = getGrantRemaining({
      expiresAt: "2026-12-26T13:00:00Z",
      durationSeconds: 3600,
    }, nowMs);
    assert.equal(expired.remainingSeconds, 0);
    assert.equal(expired.percent, 0);
    assert.equal(expired.expired, true);
    assert.equal(expired.state, "critical");

    // Falls back to remainingSeconds when expiresAt is absent
    const fallback = getGrantRemaining({
      durationSeconds: 1000,
      remainingSeconds: 500,
    }, nowMs);
    assert.equal(fallback.remainingSeconds, 500);
    assert.equal(fallback.percent, 50);
    assert.equal(fallback.expired, false);
    assert.equal(fallback.state, "normal");

    // Counts down remainingSeconds-only grants using receivedAtMs
    const countdown = getGrantRemaining({
      durationSeconds: 100,
      remainingSeconds: 30,
    }, nowMs + 20_000, nowMs);
    assert.equal(countdown.remainingSeconds, 10);
    assert.equal(countdown.percent, 10);
    assert.equal(countdown.expired, false);
    assert.equal(countdown.state, "critical");

    const countdownExpired = getGrantRemaining({
      durationSeconds: 100,
      remainingSeconds: 30,
    }, nowMs + 45_000, nowMs);
    assert.equal(countdownExpired.remainingSeconds, 0);
    assert.equal(countdownExpired.expired, true);

    // Negative remainingSeconds without expiresAt is treated as expired
    const negExpired = getGrantRemaining({
      durationSeconds: 600,
      remainingSeconds: -5,
    }, nowMs);
    assert.equal(negExpired.remainingSeconds, 0);
    assert.equal(negExpired.percent, 0);
    assert.equal(negExpired.expired, true);
    assert.equal(negExpired.state, "critical");
  });

  test("normalizeRuntimeVersionsPayload filters malformed grants and guards non-strings", () => {
    const payload = normalizeRuntimeVersionsPayload({
      threads: {
        "t-valid": {
          activeGrants: [
            {
              id: "grant-1",
              kind: "ssh",
              target: "node-a",
              scope: "host-ssh",
              grantedAt: "2026-12-26T13:00:00Z",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
              remainingSeconds: 2580,
            },
            {
              // Missing both id and kind -> filtered out
              target: "node-b",
            },
            "not-an-object",
            null,
            {
              id: "grant-2",
              kind: { bad: true },
              target: 123,
              scope: ["bad"],
              grantedAt: "not-a-date",
              expiresAt: 456,
              durationSeconds: -10,
              remainingSeconds: "300",
            },
            {
              id: "grant-neg",
              kind: "ssh",
              target: "node-b",
              remainingSeconds: -5,
            },
          ],
        },
        "t-non-array": {
          activeGrants: { id: "bad" },
        },
        "t-null": {
          activeGrants: null,
        },
      },
    });

    assert.equal(payload.threads["t-valid"].activeGrants.length, 3);
    assert.deepEqual(payload.threads["t-valid"].activeGrants[0], {
      id: "grant-1",
      kind: "ssh",
      target: "node-a",
      scope: "host-ssh",
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
      durationSeconds: 3600,
      remainingSeconds: 2580,
    });
    assert.deepEqual(payload.threads["t-valid"].activeGrants[1], {
      id: "grant-2",
      kind: null,
      target: null,
      scope: null,
      grantedAt: null,
      expiresAt: null,
      durationSeconds: null,
      remainingSeconds: 300,
    });
    assert.equal(payload.threads["t-valid"].activeGrants[2].remainingSeconds, 0);
    assert.deepEqual(payload.threads["t-non-array"].activeGrants, []);
    assert.deepEqual(payload.threads["t-null"].activeGrants, []);
  });

  test("renders nothing extra when activeGrants is absent, null, empty, or all expired", () => {
    const nowMs = Date.parse("2026-12-26T15:00:00Z");
    const fixture = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "g1" },
      threads: {
        "t-absent": { agentGuard: "g1" },
        "t-null": { agentGuard: "g1", activeGrants: null },
        "t-empty": { agentGuard: "g1", activeGrants: [] },
        "t-expired": {
          agentGuard: "g1",
          activeGrants: [
            {
              id: "g-old",
              kind: "ssh",
              target: "node-a",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
            },
          ],
        },
        "t-expired-only": {
          activeGrants: [
            {
              id: "g-old-only",
              kind: "ssh",
              target: "node-a",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
            },
          ],
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    for (const id of ["t-absent", "t-null", "t-empty", "t-expired"]) {
      const out = Details({ threadId: id, now: nowMs });
      assert.ok(out);
      assert.equal(collectNodes(out, (n) => n.props?.["data-t3-runtime-grants"]).length, 0);
      assert.equal(collectNodes(out, (n) => n.props?.role === "progressbar").length, 0);
    }
    assert.equal(Details({ threadId: "t-expired-only", now: nowMs }), null);
  });

  test("renders multiple active grants with hover/focus details and remaining-time bars (even without version fields)", () => {
    const nowMs = Date.parse("2026-12-26T13:17:00Z");
    const fixture = normalizeRuntimeVersionsPayload({
      threads: {
        "t-grants-only": {
          activeGrants: [
            {
              id: "grant-ssh-1",
              kind: "ssh",
              target: "node-a",
              scope: "host-ssh",
              grantedAt: "2026-12-26T13:00:00Z",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
              remainingSeconds: 2580,
            },
            {
              id: "grant-db-2",
              kind: "db",
              target: "pg-read",
              scope: "postgres:readonly",
              grantedAt: "2026-12-26T12:22:00Z",
              expiresAt: "2026-12-26T13:22:00Z",
              durationSeconds: 3600,
            },
            {
              id: "grant-expired",
              kind: "lan-egress",
              target: "10.0.0.5",
              expiresAt: "2026-12-26T13:10:00Z",
              durationSeconds: 1800,
            },
          ],
        },
      },
    });
    const states = [];
    let stateIdx = 0;
    const React = {
      useSyncExternalStore: () => fixture,
      useState: (initial) => {
        const idx = stateIdx++;
        if (idx >= states.length) {
          states.push(typeof initial === "function" ? initial() : initial);
        }
        return [
          states[idx],
          (next) => {
            states[idx] = typeof next === "function" ? next(states[idx]) : next;
          },
        ];
      },
      useEffect: () => {},
    };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    const render = () => {
      stateIdx = 0;
      return Details({ threadId: "t-grants-only", now: nowMs });
    };

    const out = render();
    assert.ok(out);

    const section = collectNodes(out, (n) => n.props?.["data-t3-runtime-grants"] === "t-grants-only");
    assert.equal(section.length, 1);

    const grantCount = collectNodes(out, (n) => n.props?.className === "t3-rt-grant-count");
    assert.equal(grantCount[0].props.children, "2");

    const chipLabels = collectNodes(out, (n) => n.props?.className === "t3-rt-grant-chip-label").map((n) => n.props.children);
    assert.deepEqual(chipLabels, ["SSH · node-a", "DB · pg-read"]);

    const chipTimes = collectNodes(out, (n) => String(n.props?.className ?? "").startsWith("t3-rt-grant-chip-time")).map((n) => n.props.children);
    assert.deepEqual(chipTimes, ["43m", "5m"]);

    const buttons = collectNodes(out, (n) => n.type === "button" && String(n.props?.className ?? "").includes("t3-rt-grant-chip"));
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].props["aria-expanded"], "false");
    assert.equal(buttons[1].props["aria-expanded"], "false");
    // No detail card rendered before hover/focus/click
    assert.equal(collectNodes(out, (n) => n.props?.className === "t3-rt-grant-popover").length, 0);

    // Hovering chip 1 opens its shared detail card below the list
    buttons[0].props.onMouseEnter();
    const hovered0 = render();
    const popover0 = collectNodes(hovered0, (n) => n.props?.className === "t3-rt-grant-popover");
    assert.equal(popover0.length, 1);
    const bar0 = collectNodes(hovered0, (n) => n.props?.role === "progressbar");
    assert.equal(bar0.length, 1);
    assert.equal(bar0[0].props["aria-label"], "SSH · node-a remaining time");
    assert.equal(bar0[0].props["aria-valuenow"], 72);
    const fill0 = collectNodes(hovered0, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill"));
    assert.ok(fill0[0].props.className.includes("t3-rt-res-fill--normal"));
    assert.equal(fill0[0].props.style.width, "max(71.67%, 6px)");

    // Hovering chip 2 switches the shared detail card cleanly without moving chip 2
    buttons[1].props.onMouseEnter();
    const hovered1 = render();
    const buttons1 = collectNodes(hovered1, (n) => n.type === "button" && String(n.props?.className ?? "").includes("t3-rt-grant-chip"));
    assert.equal(buttons1[1].props["aria-expanded"], "true");
    const popover1 = collectNodes(hovered1, (n) => n.props?.className === "t3-rt-grant-popover");
    assert.equal(popover1.length, 1);
    assert.equal(popover1[0].props.id, buttons1[1].props["aria-controls"]);
    const bar1 = collectNodes(hovered1, (n) => n.props?.role === "progressbar");
    assert.equal(bar1.length, 1);
    assert.equal(bar1[0].props["aria-label"], "DB · pg-read remaining time");
    assert.equal(bar1[0].props["aria-valuenow"], 8);
    const fill1 = collectNodes(hovered1, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill"));
    assert.ok(fill1[0].props.className.includes("t3-rt-res-fill--critical"));
    assert.equal(fill1[0].props.style.width, "max(8.33%, 6px)");

    // Leaving the grants section closes the hover card
    const section1 = collectNodes(hovered1, (n) => n.props?.["data-t3-runtime-grants"] === "t-grants-only")[0];
    section1.props.onMouseLeave();
    const closed = render();
    assert.equal(collectNodes(closed, (n) => n.props?.className === "t3-rt-grant-popover").length, 0);
  });

  test("newly arriving grant uses fresh Date.now() immediately (no stale mount clock)", () => {
    let fakeNow = Date.parse("2026-12-26T12:00:00Z");
    const origDateNow = Date.now;
    Date.now = () => fakeNow;
    try {
      let currentSnapshot = normalizeRuntimeVersionsPayload({
        threads: { "t-late": { agentGuard: "g1", activeGrants: [] } },
      });
      const states = [];
      let stateIdx = 0;
      const React = {
        useSyncExternalStore: () => currentSnapshot,
        useState: (initial) => {
          const idx = stateIdx++;
          if (idx >= states.length) {
            states.push(typeof initial === "function" ? initial() : initial);
          }
          return [states[idx], (v) => { states[idx] = typeof v === "function" ? v(states[idx]) : v; }];
        },
        useEffect: () => {},
      };
      const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

      // Initial mount at 12:00 with no grants
      stateIdx = 0;
      Details({ threadId: "t-late" });

      // 2 hours later (14:00), a 30-minute grant arrives (expires 14:29)
      fakeNow = Date.parse("2026-12-26T14:00:00Z");
      currentSnapshot = normalizeRuntimeVersionsPayload({
        threads: {
          "t-late": {
            agentGuard: "g1",
            activeGrants: [
              {
                id: "g-late",
                kind: "ssh",
                target: "node-a",
                grantedAt: "2026-12-26T13:59:00Z",
                expiresAt: "2026-12-26T14:29:00Z",
                durationSeconds: 1800,
              },
            ],
          },
        },
      });
      stateIdx = 0;
      const out = Details({ threadId: "t-late" });
      const chipTimes = collectNodes(out, (n) => String(n.props?.className ?? "").startsWith("t3-rt-grant-chip-time")).map((n) => n.props.children);
      assert.deepEqual(chipTimes, ["29m"]);
    } finally {
      Date.now = origDateNow;
    }
  });
});

describe("desktop runtime telemetry", () => {
  const local = "http://127.0.0.1:3773";
  const a = "https://node-a.example.test";
  const b = "https://node-b.example.test";
  const win = {
    location: { protocol: "t3code:" },
    desktopBridge: {
      getLocalEnvironmentBootstraps: () => [{ id: "primary", httpBaseUrl: local }],
    },
  };
  const remote = (displayUrl) => ({
    displayUrl,
    entry: { enabled: true, target: { _tag: "BearerConnectionTarget" } },
    connection: { phase: "connected" },
  });
  const resources = {
    cpuUsedMillicores: 250, cpuLimitMillicores: 1000,
    memoryUsedBytes: 512 * 1024 * 1024, memoryLimitBytes: 1024 * 1024 * 1024,
  };
  const payload = {
    threads: { "mcp:launch:abc": { resources }, "thread:abc": {}, abc: {} },
    nodes: { "node-a": { cpuPercent: 30, memoryPercent: 40 } },
  };

  const envA = { ...remote(a), environmentId: "env-a" };
  const envB = { ...remote(b), environmentId: "env-b" };
  const usageA = { ...resources, cpuUsedMillicores: 170, memoryUsedBytes: 310, memoryLimitBytes: 1000 };

  function checkCards(store, threadId, environmentId, expected) {
    const React = { useSyncExternalStore: () => store.getSnapshot() };
    const usage = store.getThreadEntry(threadId, environmentId)?.thread.resources;
    assert.deepEqual(usage ? [usage.cpuPercent, usage.memoryPercent] : [], expected);
    for (const render of [
      createRuntimeTooltipComponent(React, fakeJsx),
      createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null),
    ]) {
      const bars = collectNodes(render({ threadId, environmentId }), node => node.props?.role === "progressbar");
      assert.deepEqual(bars.map(bar => bar.props["aria-valuenow"]), expected);
    }
  }

  test("both cards prefer the owning origin over a replica and reject another origin's bare ID", async () => {
    let offline = false;
    const store = createRuntimeVersionsStore({ win, fetchImpl: async url => {
      if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
        return new Response(null, { status: 404 });
      }
      if (url.startsWith(b) && offline) throw new Error("offline");
      return Response.json({ threads: url.startsWith(a)
        ? { abc: { resources: usageA }, replica: { node: "node-b", resources: usageA } }
        : { abc: { resources }, replica: { node: "node-b", resources } },
      });
    } });
    createRuntimeVersionsTelemetryAdapter(store).setEnvironments([envA, envB]);
    await store.refresh();
    checkCards(store, "abc", "env-a", [17, 31]);
    checkCards(store, "abc", "env-b", [25, 50]);
    checkCards(store, "replica", "env-b", [25, 50]);
    checkCards(store, "replica", "env-a", []);
    offline = true;
    await store.refresh();
    checkCards(store, "abc", "env-b", []);
    checkCards(store, "abc", "env-a", [17, 31]);
  });

  for (const [name, first] of [
    ["404", () => new Response(null, { status: 404 })],
    ["HTML", () => new Response("<html>Fallback</html>")],
    ["versions only", () => Response.json({ threads: { abc: { agentGuard: "1" } } })],
  ]) {
    test("both cards use a cluster response by node after " + name, async () => {
      const store = createRuntimeVersionsStore({ win, fetchImpl: async url => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        return url.startsWith(a)
          ? first()
          : Response.json({
            nodes: { "node-a": { cpuPercent: 22 }, "node-b": { memoryPercent: 33 } },
            threads: { abc: { node: "node-a", resources }, def: { node: "node-b", resources: usageA } },
          });
      } });
      createRuntimeVersionsTelemetryAdapter(store).setEnvironments([envA, envB]);
      await store.refresh();
      checkCards(store, "abc", "env-a", [25, 50]);
      checkCards(store, "abc", "env-b", []);
      checkCards(store, "def", "env-a", []);
    });
  }

  test("only the selected environment's prefix is interchangeable with a bare ID", async () => {
    const store = createRuntimeVersionsStore({ win, fetchImpl: async () => Response.json({
      threads: {
        "env-a:abc": { resources: usageA },
        "env-b:abc": { resources },
        "env-b:mcp:launch:def": { resources },
        ghi: { environmentId: "env-b", resources },
      },
    }) });
    createRuntimeVersionsTelemetryAdapter(store).setEnvironments([envA, envB]);
    await store.refresh();
    checkCards(store, "abc", "env-a", [17, 31]);
    checkCards(store, "abc", "env-b", [25, 50]);
    checkCards(store, "env-a:abc", "env-b", []);
    checkCards(store, "mcp:launch:def", "env-b", [25, 50]);
    checkCards(store, "def", "env-b", []);
    checkCards(store, "env-b:ghi", "env-b", [25, 50]);
  });

  test("clears both cards before and after a failed replacement, including URL reassignment", async () => {
    for (const replacement of [[], [envB], [{ ...envB, displayUrl: a }]]) {
      let offline = false;
      const store = createRuntimeVersionsStore({ win: { location: { protocol: "t3code:" } },
        pollIntervalMs: 0, fetchImpl: async url => {
          if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
            return new Response(null, { status: 404 });
          }
          if (offline) throw new Error("offline");
          return Response.json({ threads: { abc: { resources: usageA } } });
        },
      });
      const drawer = createRuntimeVersionsTelemetryAdapter(store);
      drawer.setEnvironments([envA]);
      const notifications = [];
      const off = store.subscribe(() => notifications.push(store.getSnapshot()));
      try {
        await store.refresh();
        checkCards(store, "abc", "env-a", [17, 31]);
        offline = true;
        drawer.setEnvironments(replacement);
        assert.equal(notifications.at(-1), null);
        checkCards(store, "abc", "env-b", []);
        await store.refresh();
        checkCards(store, "abc", "env-a", []);
        checkCards(store, "abc", "env-b", []);
      } finally {
        off();
      }
    }
  });

  test("scopes duplicate thread IDs to their environment and visits every remote origin", async () => {
    const calls = [];
    const store = createRuntimeVersionsStore({
      win,
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        calls.push(url);
        const environmentId = url.includes("node-a") ? "env-a" : "env-b";
        const cpu = environmentId === "env-a" ? 170 : 250;
        const memory = environmentId === "env-a" ? 310 : 500;
        return Response.json({
          threads: {
            abc: {
              environmentId,
              resources: {
                cpuUsedMillicores: cpu,
                cpuLimitMillicores: 1000,
                memoryUsedBytes: memory,
                memoryLimitBytes: 1000,
              },
            },
          },
        });
      },
    });
    store.setRemoteOrigins([
      { origin: a, environmentId: "env-a" },
      { origin: b, environmentId: "env-b" },
    ]);
    await store.refresh();
    assert.deepEqual(calls.filter(u => u !== "/t3-infinity-config.json"), [a + RUNTIME_VERSIONS_PATH, b + RUNTIME_VERSIONS_PATH]);
    assert.equal(store.getThreadEntry("abc", "env-a").thread.resources.cpuPercent, 17);
    assert.equal(store.getThreadEntry("abc", "env-a").thread.resources.memoryPercent, 31);
    assert.equal(store.getThreadEntry("abc", "env-b").thread.resources.cpuPercent, 25);
    assert.equal(store.getThreadEntry("abc", "env-b").thread.resources.memoryPercent, 50);
  });

  test("does not stop at node-only telemetry from an earlier origin", async () => {
    const store = createRuntimeVersionsStore({
      win,
      pollIntervalMs: 0,
      fetchImpl: async (url) => url.includes("node-a")
        ? Response.json({ nodes: { "node-a": { cpuPercent: 17, memoryPercent: 31 } } })
        : Response.json({
          threads: {
            abc: {
              environmentId: "env-b",
              resources: {
                cpuUsedMillicores: 250,
                cpuLimitMillicores: 1000,
                memoryUsedBytes: 500,
                memoryLimitBytes: 1000,
              },
            },
          },
        }),
    });
    store.setRemoteOrigins([
      { origin: a, environmentId: "env-a" },
      { origin: b, environmentId: "env-b" },
    ]);
    await store.refresh();
    assert.equal(store.getThreadEntry("abc", "env-b").thread.resources.cpuPercent, 25);
    assert.equal(store.getThreadEntry("abc", "env-a"), null);
  });

  test("matches environment-prefixed API keys without collapsing intrinsic thread IDs", async () => {
    const store = createRuntimeVersionsStore({
      win,
      pollIntervalMs: 0,
      fetchImpl: async () => Response.json({
        threads: {
          "env-b:mcp:launch:abc": {
            environmentId: "env-b",
            resources: {
              cpuUsedMillicores: 200,
              cpuLimitMillicores: 1000,
              memoryUsedBytes: 250,
              memoryLimitBytes: 1000,
            },
          },
          "env-b:abc": {
            environmentId: "env-b",
            resources: {
              cpuUsedMillicores: 300,
              cpuLimitMillicores: 1000,
              memoryUsedBytes: 350,
              memoryLimitBytes: 1000,
            },
          },
        },
      }),
    });
    store.setRemoteOrigins([{ origin: b, environmentId: "env-b" }]);
    await store.refresh();
    assert.equal(store.getThreadEntry("mcp:launch:abc", "env-b").thread.resources.cpuPercent, 20);
    assert.equal(store.getThreadEntry("abc", "env-b").thread.resources.cpuPercent, 30);
    assert.equal(store.getThreadEntry("mcp:launch:abc", "env-a"), null);
  });

  test("clears telemetry as soon as its origin is removed", async () => {
    const store = createRuntimeVersionsStore({
      win,
      pollIntervalMs: 0,
      fetchImpl: async url => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        return Response.json({
          threads: {
            abc: {
              environmentId: "env-a",
              resources: { cpuPercent: 17, memoryPercent: 31 },
            },
          },
        });
      },
    });
    store.setRemoteOrigins([{ origin: a, environmentId: "env-a" }]);
    await store.refresh();
    assert.ok(store.getThreadEntry("abc", "env-a"));
    store.setRemoteOrigins([]);
    assert.equal(store.getSnapshot(), null);
    assert.equal(store.getThreadEntry("abc", "env-a"), null);
  });

  test("invalidates a subscription refresh when the last subscriber leaves", async () => {
    let resolveFetch;
    const fetchStarted = new Promise((resolve) => {
      resolveFetch = resolve;
    });
    let calls = 0;
    const store = createRuntimeVersionsStore({
      win,
      pollIntervalMs: 0,
      fetchImpl: async (_url, { signal }) => {
        calls += 1;
        resolveFetch();
        await new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    });
    store.setRemoteOrigins([{ origin: a, environmentId: "env-a" }]);
    const unsubscribe = store.subscribe(() => {});
    await fetchStarted;
    unsubscribe();
    store.stop();
    assert.equal(store.getSnapshot(), null);
    assert.equal(calls, 1);
  });

  test("the live environment list supplies one poll for the drawer, details and tooltip", async () => {
    assert.equal(resolveRuntimeVersionsUrl(win, [local, a]), a + RUNTIME_VERSIONS_PATH);
    const calls = [];
    const store = createRuntimeVersionsStore({
      win, pollIntervalMs: 0,
      fetchImpl: async (url, options) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        calls.push(url);
        assert.equal(options.credentials, "omit");
        return Response.json(payload);
      },
    });
    const drawer = createRuntimeVersionsTelemetryAdapter(store);
    const environments = [
      remote(local), remote("http://[::1]"), remote("https://test.localhost."),
      remote("ssh://example.test"), remote("https://user@example.test"),
      { ...remote(b), connection: { phase: "offline" } },
      { ...remote(b), entry: { enabled: false } },
      { ...remote(b), isLocal: true },
      remote(a + "/path?query=1#fragment"), remote(a),
    ];
    drawer.setEnvironments(environments);
    const ref = { value: null };
    const React = makeFakeReact(ref);
    const components = [
      createRuntimeTooltipComponent(React, fakeJsx),
      createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null),
    ];
    const props = { threadId: "mcp:launch:abc" };
    for (const render of components) assert.equal(render(props), null);
    const unsubscribe = store.subscribe(() => { ref.value = store.getSnapshot(); });
    try {
      drawer.setEnvironments([...environments]);
      const nodes = await drawer.refresh();
      assert.deepEqual(calls.filter(u => u !== "/t3-infinity-config.json"), [a + RUNTIME_VERSIONS_PATH]);
      assert.deepEqual(nodes.get("node-a"), { cpuPercent: 30, memoryPercent: 40 });
      for (const render of components) {
        const bars = collectNodes(render(props), node => node.props.role === "progressbar");
        assert.deepEqual(bars.map(({ props }) => [props["aria-label"], props["aria-valuenow"]]),
          [["CPU", 25], ["Memory", 50]]);
      }
      assert.equal(store.getThreadEntry("thread:abc").thread.resources, null);
      assert.equal(store.getThreadEntry("abc").thread.resources, null);
      assert.equal(store.getThreadEntry("thread:missing"), null);
    } finally {
      unsubscribe();
    }
  });

  for (const [name, fail] of [
    ["HTML", () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } })],
    ["404", () => new Response(null, { status: 404 })],
    ["invalid schema", () => Response.json({})],
    ["network error", () => { throw new Error("offline"); }],
  ]) {
    test(`fails over after ${name} and skips duplicate origins`, async () => {
      const calls = [];
      const store = createRuntimeVersionsStore({
        win, fetchImpl: async url => {
          if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
            return new Response(null, { status: 404 });
          }
          calls.push(url);
          return url.startsWith(a) ? fail() : Response.json(payload);
        },
      });
      store.setRemoteOrigins([a, a + "/", b]);
      await store.refresh();
      assert.deepEqual(calls.filter(u => u !== "/t3-infinity-config.json"), [a, b].map(origin => origin + RUNTIME_VERSIONS_PATH));
      assert.equal(store.getThreadEntry("mcp:launch:abc").thread.resources.cpuPercent, 25);
    });
  }

  test("a late environment supersedes an in-flight bootstrap and ignores the old result", async () => {
    let finish, signal;
    const store = createRuntimeVersionsStore({
      win, pollIntervalMs: 0,
      fetchImpl: (url, options) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        if (url === a + RUNTIME_VERSIONS_PATH) return Response.json(payload);
        signal = options.signal;
        return new Promise(resolve => { finish = resolve; });
      },
    });
    const unsubscribe = store.subscribe(() => {});
    try {
      const pending = store.refresh();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      store.setRemoteOrigins([a]);
      assert.ok(signal.aborted);
      await store.refresh();
      finish(Response.json({ threads: {} }));
      await pending;
      assert.ok(store.getThreadEntry("mcp:launch:abc"));
    } finally {
      unsubscribe();
    }
  });

  test("falls back to primary on desktop and same origin on web", async () => {
    for (const [client, fallback] of [[win, local], [{ location: { protocol: "https:" } }, ""]]) {
      const calls = [];
      const store = createRuntimeVersionsStore({
        win: client, fetchImpl: async url => {
          if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
            return new Response(null, { status: 404 });
          }
          calls.push(url);
          return url.startsWith(a) ? new Response(null, { status: 404 }) : Response.json(payload);
        },
      });
      store.setRemoteOrigins([a]);
      await store.refresh();
      assert.deepEqual(calls.filter(u => u !== "/t3-infinity-config.json"), [a, fallback].map(origin => origin + RUNTIME_VERSIONS_PATH));
    }
  });
});

describe("runtime candidate quality and explicit URLs", () => {
  test("continues after a schema-valid response with no telemetry", async () => {
    const calls = [];
    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      fetchImpl: async url => {
        calls.push(url);
        return url.startsWith("https://partial.example.test")
          ? Response.json({ threads: {}, nodes: {} })
          : Response.json({ threads: { abc: { resources: {
            cpuUsedMillicores: 100, cpuLimitMillicores: 200,
            memoryUsedBytes: 1, memoryLimitBytes: 2,
          } } } });
      },
      candidateUrls: ["https://partial.example.test/api/runtime-versions", "https://full.example.test/api/runtime-versions"],
      pollIntervalMs: 0,
    });
    await store.refresh();
    assert.deepEqual(calls, [
      "https://partial.example.test/api/runtime-versions",
      "https://full.example.test/api/runtime-versions",
    ]);
    assert.equal(store.getThreadEntry("abc").thread.resources.cpuPercent, 50);
  });

  test("keeps the last snapshot while remote origins are refreshed", async () => {
    let payload = { threads: { abc: { resources: {
      cpuUsedMillicores: 100, cpuLimitMillicores: 200,
      memoryUsedBytes: 1, memoryLimitBytes: 2,
    } } } };
    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      fetchImpl: async () => Response.json(payload),
      pollIntervalMs: 0,
    });
    store.setRemoteOrigins(["https://primary.example.test"]);
    await store.refresh();
    store.setRemoteOrigins(["https://primary.example.test", "https://secondary.example.test"]);
    assert.equal(store.getThreadEntry("abc").thread.resources.cpuPercent, 50);
  });

  test("explicit standalone URL is fetched unchanged", async () => {
    const calls = [];
    const store = createEnvironmentTelemetryStore({
      url: "http://127.0.0.1:3773/custom/runtime-versions",
      fetchImpl: async url => {
        calls.push(url);
        return Response.json({ threads: {}, nodes: {} });
      },
      pollIntervalMs: 0,
    });
    await store.refresh();
    assert.deepEqual(calls, ["http://127.0.0.1:3773/custom/runtime-versions"]);
  });
});

describe("node disk usage, multi-disk array, and t3Version (mo-p9c4y9)", () => {
  const GiB = 1024 * 1024 * 1024;
  const TiB = 1024 * GiB;

  test("normalizes backend contract fields (diskMountpoint, diskAvailableBytes, disks[], t3Version, t3Image)", () => {
    const payload = normalizeRuntimeVersionsPayload({
      latest: { agentRuntimeDigest: null, agentGuard: null, ais: null, clis: {}, updatedAt: null },
      threads: {},
      nodes: {
        hq0: {
          cpuPercent: 25,
          memoryPercent: 50,
          diskUsedBytes: 400 * GiB,
          diskAvailableBytes: 600 * GiB,
          diskTotalBytes: 1000 * GiB,
          diskPercent: 40,
          diskMountpoint: "/home/Storage/Projects/repositories",
          disks: [
            {
              mountpoint: "/home/Storage/Projects/repositories",
              usedBytes: 400 * GiB,
              availableBytes: 600 * GiB,
              totalBytes: 1000 * GiB,
              percent: 40,
            },
            {
              mountpoint: "/",
              usedBytes: 45 * GiB,
              availableBytes: 55 * GiB,
              totalBytes: 100 * GiB,
              percent: 45,
            },
          ],
          t3Version: "0.1.19",
          t3Image: "ghcr.io/pingdotgg/t3code:0.1.19",
        },
        // Deduplicates duplicate mountpoint from flat + disks array
        hq1: {
          diskUsedBytes: 20 * GiB,
          diskAvailableBytes: 80 * GiB,
          diskTotalBytes: 100 * GiB,
          diskPercent: 20,
          diskMountpoint: "/",
          disks: [
            { mountpoint: "/", usedBytes: 20 * GiB, availableBytes: 80 * GiB, totalBytes: 100 * GiB, percent: 20 },
          ],
        },
        // Derives total/percent from used + freeBytes fallback and supports TiB formatting
        hq2: {
          agentDisk: {
            mount: "/data/agents",
            label: "Agent Pool",
            usedBytes: 1.5 * TiB,
            freeBytes: 0.5 * TiB,
          },
          serverVersion: "0.1.17",
        },
        // Partial free-only disk keeps record without crashing
        hq3: {
          diskFreeBytes: 12 * GiB,
        },
      },
    });

    assert.ok(payload.nodes);
    const hq0 = payload.nodes.hq0;
    assert.equal(hq0.t3Version, "0.1.19");
    assert.equal(hq0.t3Image, "ghcr.io/pingdotgg/t3code:0.1.19");
    assert.equal(hq0.disks.length, 2);
    assert.equal(hq0.agentDisk.label, "Agent Disk");
    assert.equal(hq0.agentDisk.mountpoint, "/home/Storage/Projects/repositories");
    assert.equal(hq0.agentDisk.percent, 40);
    assert.equal(hq0.disk.label, "Disk");
    assert.equal(hq0.disk.mountpoint, "/");
    assert.equal(hq0.disk.percent, 45);

    assert.equal(payload.nodes.hq1.disks.length, 1);
    assert.equal(payload.nodes.hq1.disk.mountpoint, "/");

    assert.equal(payload.nodes.hq2.t3Version, "0.1.17");
    assert.equal(payload.nodes.hq2.agentDisk.label, "Agent Pool");
    assert.equal(payload.nodes.hq2.agentDisk.totalBytes, 2 * TiB);
    assert.equal(payload.nodes.hq2.agentDisk.percent, 75);

    assert.equal(payload.nodes.hq3.disks.length, 1);
    assert.equal(payload.nodes.hq3.disks[0].freeBytes, 12 * GiB);
    assert.equal(payload.nodes.hq3.disks[0].percent, null);
  });

  test("Thread Details and sidebar tooltip render node disk bars, t3Version, and digest/provider fallback", async () => {
    const payload = {
      latest: { agentRuntimeDigest: null, agentGuard: null, ais: null, clis: {}, updatedAt: null },
      nodes: {
        hq0: {
          cpuPercent: 18,
          memoryPercent: 42,
          diskUsedBytes: 180 * GiB,
          diskAvailableBytes: 320 * GiB,
          diskTotalBytes: 500 * GiB,
          diskPercent: 36,
          diskMountpoint: "/home/Storage/Projects/repositories",
          disks: [
            {
              mountpoint: "/home/Storage/Projects/repositories",
              usedBytes: 180 * GiB,
              availableBytes: 320 * GiB,
              totalBytes: 500 * GiB,
              percent: 36,
            },
            {
              mountpoint: "/",
              usedBytes: 91 * GiB,
              availableBytes: 9 * GiB,
              totalBytes: 100 * GiB,
              percent: 91,
            },
          ],
          t3Version: "0.1.19",
          t3Image: "ghcr.io/pingdotgg/t3code:0.1.19",
        },
      },
      threads: {
        "thread-disk": {
          podName: "agent-run-c398059640",
          node: "hq0",
          provider: "gemini",
          podStartedAt: "2026-12-28T18:41:49Z",
          agentRuntimeDigest: "sha256:91b04a167bee65520886d51dc940a8592d4f7772d8c70ed71821d42034684fe4",
          agentGuard: null,
          ais: null,
          cli: { name: "agy", version: null },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
          resources: {
            cpuUsedMillicores: 250,
            cpuLimitMillicores: 4000,
            cpuPercent: 6.25,
            memoryUsedBytes: 716595200,
            memoryLimitBytes: 4294967296,
            memoryPercent: 16.68,
            raised: false,
            updatedAt: "2026-12-28T18:59:56Z",
          },
        },
      },
    };

    const store = getRuntimeVersionsStore();
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json(payload);
    try {
      store.setRemoteOrigins(["https://t3.hq0.dynacom.dev"]);
      await store.refresh();

      const fakeReact = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => [typeof init === "function" ? init() : init, () => {}],
        useEffect: () => {},
      };
      const mkEl = (type, props, key) => ({ type, props: props || {}, key });
      const Tooltip = createRuntimeTooltipComponent(fakeReact, mkEl);
      const Details = createRuntimeDetailsComponent(fakeReact, mkEl, mkEl, null);

      const collectAllText = (n) => {
        if (n === null || n === undefined || typeof n === "boolean") return "";
        if (typeof n === "string" || typeof n === "number") return String(n);
        if (Array.isArray(n)) return n.map(collectAllText).join(" ");
        if (n.props && n.props.children !== undefined) return collectAllText(n.props.children);
        return "";
      };

      const tip = Tooltip({ threadId: "thread-disk" });
      assert.ok(tip);
      const tipText = collectAllText(tip);
      assert.match(tipText, /T3 0\.1\.19/);
      assert.match(tipText, /img 91b04a167bee/);
      // mo-a7rhhb: runtime/provider is rendered as logo only with accessible aria-label/title
      const tipLogos = collectNodes(tip, (n) => n.props?.["data-t3-runtime-brand"]);
      assert.ok(tipLogos.length > 0, "expected runtime logo in tooltip");
      assert.equal(tipLogos[0].props["data-t3-runtime-brand"], "gemini");
      assert.match(tipLogos[0].props["aria-label"], /agy/);
      assert.match(tipLogos[0].props.title, /agy/);
      assert.match(tipText, /Agent Disk/);
      assert.match(tipText, /180 GiB · 320 GiB free/);
      assert.match(tipText, /91 GiB · 9 GiB free/);

      // Collapsed Thread Details shows compact version summary + resource/disk bars (no Resources heading)
      const detailsCollapsed = Details({ threadId: "thread-disk" });
      assert.ok(detailsCollapsed);
      const collapsedText = collectAllText(detailsCollapsed);
      assert.match(collapsedText, /T3 0\.1\.19/);
      assert.match(collapsedText, /180 \/ 500 GiB · 320 GiB free/);
      assert.match(collapsedText, /91 \/ 100 GiB · 9 GiB free/);
      assert.match(collapsedText, /91%/);
      assert.doesNotMatch(collapsedText, /\bResources\b/);

      // Expanded Thread Details reveals T3 server, Pod image digest, and omits duplicate Node row
      const detailsExpanded = Details({ threadId: "thread-disk", defaultExpanded: true });
      assert.ok(detailsExpanded);
      const detText = collectAllText(detailsExpanded);
      assert.match(detText, /T3 server/);
      assert.match(detText, /0\.1\.19/);
      assert.match(detText, /91b04a167bee/);
      assert.doesNotMatch(detText, /\bNode\b/);
    } finally {
      globalThis.fetch = origFetch;
      store.stop();
      store.setRemoteOrigins([]);
    }
  });
});

describe("mo-kaj2gq schemeless origin resolution", () => {
  test("httpOrigin accepts schemeless host[:port] and rejects unsafe/loopback/alias values", () => {
    assert.equal(httpOrigin("t3.hq0.dynacom.dev", true), "https://t3.hq0.dynacom.dev");
    assert.equal(httpOrigin("t3.hq0.dynacom.dev:443", true), "https://t3.hq0.dynacom.dev");
    assert.equal(httpOrigin("t3.hq0.dynacom.dev:8443/some/path?x=1", true), "https://t3.hq0.dynacom.dev:8443");
    assert.equal(httpOrigin("https://t3.hq0.dynacom.dev/", true), "https://t3.hq0.dynacom.dev");
    assert.equal(httpOrigin("http://100.64.0.10:3773/", true), "http://100.64.0.10:3773");

    // Reject bare SSH aliases, loopback (when remoteOnly), credentials, paths, and unsafe schemes.
    assert.equal(httpOrigin("hq0", true), null);
    assert.equal(httpOrigin("ssh-alias", true), null);
    assert.equal(httpOrigin("127.0.0.1:3773", true), null);
    assert.equal(httpOrigin("localhost:3773", true), null);
    assert.equal(httpOrigin("[::1]:3773", true), null);
    assert.equal(httpOrigin("test.localhost.", true), null);
    assert.equal(httpOrigin("user@t3.hq0.dynacom.dev", true), null);
    assert.equal(httpOrigin("user:pass@t3.hq0.dynacom.dev", true), null);
    assert.equal(httpOrigin("ssh://t3.hq0.dynacom.dev", true), null);
    assert.equal(httpOrigin("javascript:alert(1)", true), null);
    assert.equal(httpOrigin("data:text/plain,hello", true), null);
    assert.equal(httpOrigin("/api/runtime-versions", true), null);
    assert.equal(httpOrigin("", true), null);
    assert.equal(httpOrigin(null, true), null);
  });

  test("t3code://app resolves schemeless displayUrl, httpBaseUrl, and wsBaseUrl for all three surfaces", async () => {
    const win = {
      location: { protocol: "t3code:" },
      desktopBridge: {
        getLocalEnvironmentBootstraps: () => [{ id: "primary", httpBaseUrl: "http://127.0.0.1:3773/" }],
      },
    };
    const livePayload = {
      latest: { agentRuntimeDigest: null, agentGuard: null, ais: null, clis: {}, updatedAt: null },
      nodes: {
        hq: {
          cpuPercent: 45.44,
          cpuUsedMillicores: 6362,
          cpuLimitMillicores: 14000,
          memoryPercent: 95.0,
          memoryUsedBytes: 23859376128,
          memoryLimitBytes: 25116364800,
          t3Version: "0.1.19",
          updatedAt: "2026-12-28T22:36:59Z",
        },
        hq0: {
          cpuPercent: 31.47,
          cpuUsedMillicores: 38398,
          cpuLimitMillicores: 122000,
          memoryPercent: 28.16,
          memoryUsedBytes: 70595108864,
          memoryLimitBytes: 250700537856,
          t3Version: "0.1.19",
          updatedAt: "2026-12-28T22:37:00Z",
        },
        hq1: {
          cpuPercent: 23.97,
          cpuUsedMillicores: 29240,
          cpuLimitMillicores: 122000,
          memoryPercent: 29.98,
          memoryUsedBytes: 59973693440,
          memoryLimitBytes: 200016363520,
          t3Version: "0.1.19",
          updatedAt: "2026-12-28T22:37:00Z",
        },
      },
      threads: {
        "thread-hq0": {
          podName: "agent-run-hq0",
          node: "hq0",
          provider: "gemini",
          resources: {
            cpuUsedMillicores: 1000,
            cpuLimitMillicores: 4000,
            cpuPercent: 25,
            memoryUsedBytes: 2147483648,
            memoryLimitBytes: 4294967296,
            memoryPercent: 50,
          },
        },
      },
    };

    const calls = [];
    const store = createRuntimeVersionsStore({
      win,
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        calls.push(url);
        if (url === "http://127.0.0.1:3773/api/runtime-versions") {
          return new Response(null, { status: 404 });
        }
        return Response.json(livePayload);
      },
    });
    const adapter = createRuntimeVersionsTelemetryAdapter(store);

    // 1. Schemeless displayUrl WITH target.httpBaseUrl (upstream T3 0.1.19 shape)
    adapter.setEnvironments([
      {
        environmentId: "env-hq0",
        label: "hq0",
        displayUrl: "t3.hq0.dynacom.dev",
        entry: {
          enabled: true,
          target: {
            _tag: "BearerConnectionTarget",
            connectionId: "remote:hq0",
            httpBaseUrl: "https://t3.hq0.dynacom.dev/",
            wsBaseUrl: "wss://t3.hq0.dynacom.dev/",
          },
        },
        connection: { phase: "connected" },
      },
    ]);
    await adapter.refresh();
    assert.deepEqual(calls.filter(u => u !== "/t3-infinity-config.json"), ["https://t3.hq0.dynacom.dev/api/runtime-versions"]);
    assert.equal(adapter.getSnapshot().get("hq0")?.cpuPercent, 31.47);
    assert.equal(adapter.getSnapshot().get("hq")?.memoryPercent, 95);
    assert.equal(adapter.getSnapshot().get("hq1")?.cpuPercent, 23.97);

    // 2. Schemeless displayUrl WITHOUT target.httpBaseUrl
    calls.length = 0;
    adapter.setEnvironments([
      {
        environmentId: "env-hq1",
        label: "hq1",
        displayUrl: "t3.hq1.dynacom.dev",
        entry: {
          enabled: true,
          target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq1" },
        },
        connection: { phase: "connected" },
      },
    ]);
    await adapter.refresh();
    assert.deepEqual(calls, ["https://t3.hq1.dynacom.dev/api/runtime-versions"]);
    assert.equal(adapter.getSnapshot().get("hq1")?.cpuPercent, 23.97);

    // 3. wsBaseUrl only (wss:// -> https://)
    calls.length = 0;
    adapter.setEnvironments([
      {
        environmentId: "env-hq",
        label: "hq",
        displayUrl: "",
        entry: {
          enabled: true,
          target: {
            _tag: "BearerConnectionTarget",
            connectionId: "remote:hq",
            wsBaseUrl: "wss://t3.hq.dynacom.dev/",
          },
        },
        connection: { phase: "connected" },
      },
    ]);
    await adapter.refresh();
    assert.deepEqual(calls, ["https://t3.hq.dynacom.dev/api/runtime-versions"]);
    assert.equal(adapter.getSnapshot().get("hq")?.cpuPercent, 45.44);

    // 4. env.httpBaseUrl / env.entry.httpBaseUrl when target.httpBaseUrl absent
    calls.length = 0;
    adapter.setEnvironments([
      {
        environmentId: "env-hq0-top",
        label: "hq0",
        displayUrl: "hq0",
        httpBaseUrl: "https://t3.hq0.dynacom.dev",
        entry: {
          enabled: true,
          target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq0" },
        },
        connection: { phase: "connected" },
      },
    ]);
    await adapter.refresh();
    assert.deepEqual(calls.filter(u => u !== "/t3-infinity-config.json"), ["https://t3.hq0.dynacom.dev/api/runtime-versions"]);
    assert.equal(store.getThreadEntry("thread-hq0", "env-hq0-top")?.thread.resources.cpuPercent, 25);

    store.stop();
  });
});

describe("mo-kaj2gq same-origin runtime-versions primary fetch", () => {
  const samplePayload = {
    nodes: { hq0: { cpuPercent: 18, memoryPercent: 42 } },
    threads: {
      "thread-1": {
        node: "hq0",
        resources: { cpuPercent: 10, memoryPercent: 20, cpuLimitMillicores: 1000, memoryLimitBytes: 1024 },
      },
    },
  };

  test("uses same-origin /t3-infinity-runtime-versions.json on t3code://app and http://127.0.0.1 with no Authorization header", async () => {
    for (const protocol of ["t3code:", "http:"]) {
      const seen = [];
      const store = createRuntimeVersionsStore({
        win: { location: { protocol, origin: protocol === "http:" ? "http://127.0.0.1:5173" : "t3code://app" } },
        pollIntervalMs: 0,
        fetchImpl: async (url, opts) => {
          seen.push({ url, opts });
          return Response.json(samplePayload);
        },
      });
      await store.refresh();
      assert.equal(seen.length, 1);
      assert.equal(seen[0].url, RUNTIME_VERSIONS_SAME_ORIGIN_PATH);
      assert.equal(seen[0].opts?.mode, "same-origin");
      assert.equal(seen[0].opts?.credentials, "omit");
      assert.equal(seen[0].opts?.cache, "no-store");
      assert.equal(seen[0].opts?.redirect, "error");
      assert.equal(seen[0].opts?.headers, undefined);
      assert.equal(store.getSnapshot()?.nodes?.hq0?.cpuPercent, 18);
      assert.equal(store.getThreadEntry("thread-1")?.thread?.node, "hq0");
      store.stop();
    }
  });

  test("falls back from same-origin 404 to /t3-infinity-config.json on non-t3code protocol and skips retrying same-origin", async () => {
    const seen = [];
    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "https:", origin: "https://t3-infinity.dynacom.dev" } },
      pollIntervalMs: 0,
      fetchImpl: async (url, opts) => {
        seen.push({ url, auth: opts?.headers?.Authorization ?? null });
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) return new Response(null, { status: 404 });
        if (url === "/t3-infinity-config.json") {
          return Response.json({
            runtimeVersionsUrl: "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions",
            runtimeVersionsToken: "tok-123",
          });
        }
        return Response.json(samplePayload);
      },
    });
    await store.refresh();
    assert.deepEqual(seen, [
      { url: RUNTIME_VERSIONS_SAME_ORIGIN_PATH, auth: null },
      { url: "/t3-infinity-config.json", auth: null },
      { url: "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions", auth: "Bearer tok-123" },
    ]);
    assert.equal(store.getSnapshot()?.nodes?.hq0?.cpuPercent, 18);

    // Second refresh does not retry 404'd same-origin endpoint or rediscover config.
    seen.length = 0;
    await store.refresh();
    assert.deepEqual(seen, [
      { url: "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions", auth: "Bearer tok-123" },
    ]);
    store.stop();
  });

  test("falls back to connectedOrigins() when both same-origin and config discovery return 404", async () => {
    const seen = [];
    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        seen.push(url);
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH || url === "/t3-infinity-config.json") {
          return new Response(null, { status: 404 });
        }
        return Response.json(samplePayload);
      },
    });
    store.setRemoteOrigins(["https://t3.hq0.dynacom.dev"]);
    await store.refresh();
    assert.deepEqual(seen, [
      RUNTIME_VERSIONS_SAME_ORIGIN_PATH,
      "/t3-infinity-config.json",
      "https://t3.hq0.dynacom.dev/api/runtime-versions",
    ]);
    assert.equal(store.getSnapshot()?.nodes?.hq0?.cpuPercent, 18);
    store.stop();
  });

  test("retries same-origin endpoint after 404 cooldown elapses", async () => {
    let now = 10_000;
    let sameOriginReady = false;
    const seen = [];
    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      pollIntervalMs: 0,
      sameOriginRetryCooldownMs: 60_000,
      nowImpl: () => now,
      fetchImpl: async (url) => {
        seen.push(url);
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return sameOriginReady ? Response.json(samplePayload) : new Response(null, { status: 404 });
        }
        return new Response(null, { status: 404 });
      },
    });

    await store.refresh();
    assert.deepEqual(seen, [RUNTIME_VERSIONS_SAME_ORIGIN_PATH, "/t3-infinity-config.json"]);

    // Within cooldown: does not re-probe same-origin 404.
    seen.length = 0;
    now += 30_000;
    await store.refresh();
    assert.deepEqual(seen, []);

    // After cooldown elapses: retries same-origin and recovers automatically.
    sameOriginReady = true;
    now += 31_000;
    await store.refresh();
    assert.deepEqual(seen, [RUNTIME_VERSIONS_SAME_ORIGIN_PATH]);
    assert.equal(store.getSnapshot()?.nodes?.hq0?.cpuPercent, 18);
    store.stop();
  });
});

describe("mo-kaj2gq live thread keys, cross-node K8s scheduling, stale retention, and collapsible card", () => {
  const collectAllText = (n) => {
    if (n === null || n === undefined || typeof n === "boolean") return "";
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(collectAllText).join(" ");
    if (n.props && n.props.children !== undefined) return collectAllText(n.props.children);
    return "";
  };

  test("resolves mcp:launch, URL-encoded/decoded thread:delegated-task, UUID, and cross-node K8s pods on primary proxy", async () => {
    const livePayload = {
      latest: {
        t3Version: "0.1.19",
        brokerVersion: "2.4.1",
        agentGuard: "1.9.0",
        ais: "0.8.2",
        clis: { agy: "1.2.0" },
      },
      nodes: {
        hq0: {
          cpuPercent: 25,
          cpuUsedMillicores: 31300,
          cpuLimitMillicores: 128000,
          memoryPercent: 37,
          memoryUsedBytes: Math.round(93.8 * 1024 ** 3),
          memoryLimitBytes: Math.round(251.5 * 1024 ** 3),
          t3Version: "0.1.19",
          brokerVersion: "2.4.1",
        },
        hq1: {
          cpuPercent: 19,
          memoryPercent: 30,
          t3Version: "0.1.19",
          brokerVersion: "2.4.1",
        },
      },
      threads: {
        "mcp:launch:123e282111002ebc": {
          podName: "agent-run-hq1-pod",
          node: "hq1",
          cli: { name: "agy", version: "1.2.0" },
          resources: {
            cpuUsedMillicores: 500,
            cpuLimitMillicores: 4000,
            cpuPercent: 12.5,
            memoryUsedBytes: 1024 ** 3,
            memoryLimitBytes: 4 * 1024 ** 3,
            memoryPercent: 25,
          },
        },
        "thread:delegated-task:command%3Amcp%3Alaunch%3Aabc": {
          podName: "agent-run-delegated",
          node: "hq1",
          resources: {
            cpuUsedMillicores: 1000,
            cpuLimitMillicores: 4000,
            cpuPercent: 25,
            memoryUsedBytes: 2 * 1024 ** 3,
            memoryLimitBytes: 4 * 1024 ** 3,
            memoryPercent: 50,
          },
        },
        "3c0d9050-c729-42ca-909e-53dafd80dc7a": {
          podName: "agent-run-uuid",
          node: "hq0",
          resources: {
            cpuUsedMillicores: 200,
            cpuLimitMillicores: 2000,
            cpuPercent: 10,
            memoryUsedBytes: 512 * 1024 ** 2,
            memoryLimitBytes: 2 * 1024 ** 3,
            memoryPercent: 25,
          },
        },
        "mcp:direct-123": {
          podName: "agent-run-mcp",
          node: "hq0",
          resources: {
            cpuUsedMillicores: 400,
            cpuLimitMillicores: 2000,
            cpuPercent: 20,
            memoryUsedBytes: 1024 ** 3,
            memoryLimitBytes: 2 * 1024 ** 3,
            memoryPercent: 50,
          },
        },
      },
    };

    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) return Response.json(livePayload);
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      { origin: "https://t3.hq0.dynacom.dev", environmentId: "env-hq0", nodes: ["hq0"] },
      { origin: "https://t3.hq1.dynacom.dev", environmentId: "env-hq1", nodes: ["hq1"] },
    ]);
    await store.refresh();

    const React = {
      useSyncExternalStore: () => store.getSnapshot(),
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
    };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    // Cross-node K8s scheduling: thread owned by env-hq0 running pod on hq1 MUST render CPU/RAM!
    for (const [threadId, envId, expectedCpu, expectedMem] of [
      ["mcp:launch:123e282111002ebc", "env-hq0", /0\.5 \/ 4 vCPU/, /1 \/ 4 GiB/],
      ["thread:delegated-task:command:mcp:launch:abc", "env-hq0", /1 \/ 4 vCPU/, /2 \/ 4 GiB/],
      ["thread:delegated-task:command%3Amcp%3Alaunch%3Aabc", "env-hq0", /1 \/ 4 vCPU/, /2 \/ 4 GiB/],
      ["3c0d9050-c729-42ca-909e-53dafd80dc7a", "env-hq0", /0\.2 \/ 2 vCPU/, /512 MiB \/ 2 GiB/],
      ["mcp:direct-123", "env-hq0", /0\.4 \/ 2 vCPU/, /1 \/ 2 GiB/],
    ]) {
      const tip = Tooltip({ threadId, environmentId: envId });
      assert.ok(tip, `Expected tooltip for ${threadId}`);
      const tipText = collectAllText(tip);
      assert.match(tipText, expectedCpu);
      assert.match(tipText, expectedMem);

      const details = Details({ threadId, environmentId: envId });
      assert.ok(details, `Expected Thread Details card for ${threadId}`);
      assert.equal(details.props["data-t3-runtime-card"], threadId);
      assert.match(details.props.className, /\bt3-rt-card\b/);
      assert.match(details.props.className, /\brounded-2xl\b/);
      const detText = collectAllText(details);
      assert.match(detText, expectedCpu);
      assert.match(detText, expectedMem);
      assert.doesNotMatch(detText, /\bResources\b/);
    }

    // Restored T3 server + Broker versions appear in collapsed summary and expanded detail rows
    const collapsed = Details({ threadId: "mcp:launch:123e282111002ebc", environmentId: "env-hq0" });
    const collapsedText = collectAllText(collapsed);
    assert.match(collapsedText, /T3 0\.1\.19/);
    assert.match(collapsedText, /Broker 2\.4\.1/);

    const expanded = Details({
      threadId: "mcp:launch:123e282111002ebc",
      environmentId: "env-hq0",
      defaultExpanded: true,
    });
    const expandedText = collectAllText(expanded);
    assert.match(expandedText, /T3 server/);
    assert.match(expandedText, /Broker/);
    assert.match(expandedText, /2\.4\.1/);
    assert.doesNotMatch(expandedText, /\bNode\b/);

    store.stop();
  });

  test("retains last-known-good snapshot across transient errors and displays stale badge without blanking", async () => {
    let shouldFail = false;
    let calls = 0;
    const store = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        calls += 1;
        if (shouldFail) throw new Error("network timeout");
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { cpuPercent: 25, memoryPercent: 40, t3Version: "0.1.19" } },
            threads: {
              "mcp:launch:resilient": {
                node: "hq0",
                resources: {
                  cpuUsedMillicores: 1000,
                  cpuLimitMillicores: 4000,
                  cpuPercent: 25,
                  memoryUsedBytes: 2 * 1024 ** 3,
                  memoryLimitBytes: 8 * 1024 ** 3,
                  memoryPercent: 25,
                },
              },
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    });

    await store.refresh();
    assert.equal(store.getStatus().stale, false);
    assert.ok(store.getSnapshot());
    assert.equal(calls, 1);

    // 5 consecutive transient failures MUST NOT wipe snapshot!
    shouldFail = true;
    for (let i = 0; i < 5; i++) {
      await store.refresh();
    }
    assert.ok(store.getSnapshot(), "Snapshot must be retained across transient errors");
    assert.equal(store.getStatus().stale, true);
    assert.equal(store.getStatus().consecutiveFailures, 5);
    assert.equal(store.getSnapshot().stale, true);

    const React = {
      useSyncExternalStore: () => store.getSnapshot(),
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
    };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    const details = Details({ threadId: "mcp:launch:resilient" });
    assert.ok(details);
    assert.equal(details.props["data-t3-runtime-stale"], "true");
    assert.ok(collectNodes(details, (n) => n.props?.["data-t3-runtime-stale-badge"] === "true").length >= 1);
    assert.match(collectAllText(details), /1 \/ 4 vCPU/);

    const tip = Tooltip({ threadId: "mcp:launch:resilient" });
    assert.ok(tip);
    assert.ok(collectNodes(tip, (n) => n.props?.["data-t3-runtime-stale-badge"] === "true").length >= 1);
    assert.match(collectAllText(tip), /1 \/ 4 vCPU/);

    // Recovers cleanly when upstream returns 200 again
    shouldFail = false;
    await store.refresh();
    assert.equal(store.getStatus().stale, false);
    assert.equal(store.getStatus().consecutiveFailures, 0);
    assert.equal(store.getSnapshot().stale, false);
    store.stop();
  });

  test("mo-kaj2gq R2: primary 502 with legacy 200 keeps primary snapshot stale instead of dropping cross-node telemetry", async () => {
    let primaryFails = false;
    const primaryPayload = {
      nodes: {
        hq0: { cpuPercent: 10, t3Version: "0.1.19-hq0", brokerVersion: "1.2.0-hq0" },
        hq1: { cpuPercent: 20, t3Version: "0.1.18-hq1", brokerVersion: "1.1.0-hq1", diskUsedBytes: 50 * 1024 ** 3, diskTotalBytes: 100 * 1024 ** 3, diskPercent: 50 },
      },
      threads: {
        "mcp:launch:cross-node": {
          node: "hq1",
          environmentId: null,
          resources: {
            cpuUsedMillicores: 500,
            cpuLimitMillicores: 4000,
            cpuPercent: 12.5,
            memoryUsedBytes: 1024 ** 3,
            memoryLimitBytes: 4 * 1024 ** 3,
            memoryPercent: 25,
          },
        },
      },
    };
    const legacyPayload = {
      nodes: { hq0: { cpuPercent: 10, t3Version: "0.1.19-hq0" } },
      threads: {
        "mcp:launch:cross-node": {
          node: "hq1",
          environmentId: null,
          resources: { cpuPercent: 12.5 },
        },
      },
    };
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return primaryFails ? new Response(null, { status: 502 }) : Response.json(primaryPayload);
        }
        if (url.startsWith("https://t3.hq0.dynacom.dev")) {
          return Response.json(legacyPayload);
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      { environmentId: "env0", origin: "https://t3.hq0.dynacom.dev", nodes: ["hq0"] },
      { environmentId: "env1", origin: "https://t3.hq1.dynacom.dev", nodes: ["hq1"] },
    ]);

    await store.refresh();
    const initial = store.getThreadEntry("mcp:launch:cross-node", "env0");
    assert.ok(initial, "Cross-node thread must resolve from primary");
    assert.equal(initial.stale, false);
    assert.equal(initial.thread.resources.cpuPercent, 12.5);
    // Owner node (env0 -> hq0) provides T3/Broker versions, pod node (hq1) provides disk.
    assert.equal(initial.node?.t3Version, "0.1.18-hq1");
    assert.equal(initial.ownerNode?.t3Version, "0.1.19-hq0");
    assert.equal(initial.ownerNode?.brokerVersion, "1.2.0-hq0");

    const React = {
      useSyncExternalStore: () => store.getSnapshot(),
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
    };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    const detailsText = collectAllText(Details({ threadId: "mcp:launch:cross-node", environmentId: "env0" }));
    assert.match(detailsText, /0\.1\.19-hq0/, "T3 server version must come from owning environment");
    assert.doesNotMatch(detailsText, /0\.1\.18-hq1/, "T3 server version must not come from pod worker node");

    // Primary returns 502 while legacy returns 200: must keep primary snapshot marked stale!
    primaryFails = true;
    await store.refresh();
    const after502 = store.getThreadEntry("mcp:launch:cross-node", "env0");
    assert.ok(after502, "Cross-node thread must NOT disappear when primary returns 502 and legacy returns 200");
    assert.equal(after502.stale, true);
    assert.equal(after502.thread.resources.cpuPercent, 12.5);
    store.stop();
  });

  test("mo-d2owg4: retains last-known-good thread card with stale badge when a thread drops out of a subsequent poll", async () => {
    let includeThread = true;
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            latest: { t3Version: "0.1.19", brokerVersion: "2.4.1" },
            nodes: {
              hq0: { cpuPercent: 20, memoryPercent: 35, t3Version: "0.1.19", brokerVersion: "2.4.1" },
            },
            threads: includeThread
              ? {
                  "mcp:93476092-c088-481c-865a-a19c72c40aaf": {
                    podName: "agent-run-hq0-orch",
                    node: "hq0",
                    resources: {
                      cpuUsedMillicores: 750,
                      cpuLimitMillicores: 4000,
                      cpuPercent: 18.75,
                      memoryUsedBytes: 1.5 * 1024 ** 3,
                      memoryLimitBytes: 8 * 1024 ** 3,
                      memoryPercent: 18.75,
                    },
                  },
                }
              : {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      {
        origin: "https://t3.hq0.dynacom.dev",
        environmentId: "f3837a5f-1d84-4e86-83e2-67f505c42446",
        nodes: ["hq0"],
      },
    ]);

    const threadId = "mcp:93476092-c088-481c-865a-a19c72c40aaf";
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const React = {
      useSyncExternalStore: () => store.getSnapshot(),
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
    };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    await store.refresh();
    const fresh = store.getThreadEntry(threadId, envId);
    assert.ok(fresh);
    assert.equal(fresh.stale, false);
    assert.equal(fresh.threadStale, false);
    assert.equal(fresh.thread.resources.memoryPercent, 18.75);

    // Subsequent poll succeeds (200 OK) without this thread in payload.threads:
    // card MUST stay visible with last-known data + stale indicator instead of vanishing.
    includeThread = false;
    await store.refresh();
    assert.equal(store.getStatus().stale, false, "Snapshot itself stayed healthy");

    const retained = store.getThreadEntry(threadId, envId);
    assert.ok(retained, "Thread card must not vanish when dropped from a subsequent poll");
    assert.equal(retained.stale, true);
    assert.equal(retained.threadStale, true);
    assert.equal(retained.staleReason, "missing_from_poll");
    assert.equal(retained.thread.podName, "agent-run-hq0-orch");
    assert.equal(retained.thread.resources.cpuPercent, 18.75);
    assert.equal(retained.thread.resources.memoryPercent, 18.75);

    const details = Details({ threadId, environmentId: envId });
    assert.ok(details);
    assert.equal(details.props["data-t3-runtime-stale"], "true");
    assert.match(collectAllText(details), /0\.75 \/ 4 vCPU/);
    assert.match(collectAllText(details), /1\.5 \/ 8 GiB/);
    const detStaleBadges = collectNodes(details, (n) => n.props?.["data-t3-runtime-stale-badge"] === "true");
    assert.ok(detStaleBadges.length >= 1);
    assert.match(detStaleBadges[0].props.title, /no longer in the latest telemetry poll/i);

    const tip = Tooltip({ threadId, environmentId: envId });
    assert.ok(tip);
    assert.equal(tip.props["data-t3-runtime-stale"], "true");
    assert.match(collectAllText(tip), /1\.5 \/ 8 GiB/);

    // Recovers cleanly when the thread returns in a later poll
    includeThread = true;
    await store.refresh();
    const recovered = store.getThreadEntry(threadId, envId);
    assert.ok(recovered);
    assert.equal(recovered.stale, false);
    assert.equal(recovered.threadStale, false);
    store.stop();
  });

  test("mo-d2owg4: idle thread with no active pod renders owner-node runtime info and Idle status in Thread Info and hover tooltip", async () => {
    const threadId = "mcp:93476092-c088-481c-865a-a19c72c40aaf";
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            latest: { t3Version: "0.1.19", brokerVersion: "2.4.1" },
            nodes: {
              hq0: {
                cpuPercent: 22,
                memoryPercent: 38,
                diskUsedBytes: 120 * 1024 ** 3,
                diskTotalBytes: 500 * 1024 ** 3,
                diskPercent: 24,
                t3Version: "0.1.19",
                brokerVersion: "2.4.1",
              },
            },
            threads: {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      {
        origin: "https://t3.hq0.dynacom.dev",
        environmentId: envId,
        nodes: ["hq0"],
      },
    ]);
    await store.refresh();

    const entry = store.getThreadEntry(threadId, envId);
    assert.ok(entry, "Idle thread must resolve to owner-node entry instead of null");
    assert.equal(entry.idle, true);
    assert.equal(entry.status.state, "idle");
    assert.equal(entry.status.label, "Idle (no active pod)");
    assert.equal(entry.thread.t3Version, "0.1.19");
    assert.equal(entry.thread.brokerVersion, "2.4.1");
    assert.equal(entry.thread.resources, null);

    const React = {
      useSyncExternalStore: () => store.getSnapshot(),
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
    };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    const tip = Tooltip({ threadId, environmentId: envId });
    assert.ok(tip, "Idle thread must render hover tooltip");
    assert.equal(tip.props["data-t3-runtime-idle"], "true");
    const tipText = collectAllText(tip);
    assert.match(tipText, /T3 0\.1\.19/);
    assert.match(tipText, /Broker 2\.4\.1/);
    assert.match(tipText, /Idle \(no active pod\)/);

    const details = Details({ threadId, environmentId: envId });
    assert.ok(details, "Idle thread must render Thread Info runtime card");
    assert.equal(details.props["data-t3-runtime-idle"], "true");
    const detText = collectAllText(details);
    assert.match(detText, /T3 0\.1\.19/);
    assert.match(detText, /Broker 2\.4\.1/);
    assert.match(detText, /Idle \(no active pod\)/);
    assert.match(detText, /120 \/ 500 GiB/);

    const expanded = Details({ threadId, environmentId: envId, defaultExpanded: true });
    const expandedText = collectAllText(expanded);
    assert.match(expandedText, /T3 server/);
    assert.match(expandedText, /Broker/);
    assert.match(expandedText, /Idle \(no active pod\)/);
    store.stop();
  });

  test("mo-d2owg4: matches mcp:, mcp:launch:, URL-encoded, env-prefixed encoded, and double-encoded thread IDs", async () => {
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { t3Version: "0.1.19", brokerVersion: "2.4.1" } },
            threads: {
              "mcp:93476092-c088-481c-865a-a19c72c40aaf": {
                podName: "pod-mcp",
                node: "hq0",
                resources: { cpuUsedMillicores: 250, cpuLimitMillicores: 1000, cpuPercent: 25, memoryUsedBytes: 1024 ** 3, memoryLimitBytes: 4 * 1024 ** 3, memoryPercent: 25 },
              },
              "mcp:launch:abc-123": {
                podName: "pod-launch",
                node: "hq0",
                resources: { cpuUsedMillicores: 500, cpuLimitMillicores: 1000, cpuPercent: 50, memoryUsedBytes: 2 * 1024 ** 3, memoryLimitBytes: 4 * 1024 ** 3, memoryPercent: 50 },
              },
              [`${envId}%3Amcp%3Aenv-enc-456`]: {
                podName: "pod-env-enc",
                node: "hq0",
                resources: { cpuUsedMillicores: 300, cpuLimitMillicores: 1000, cpuPercent: 30, memoryUsedBytes: 1024 ** 3, memoryLimitBytes: 2 * 1024 ** 3, memoryPercent: 50 },
              },
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      { origin: "https://t3.hq0.dynacom.dev", environmentId: envId, nodes: ["hq0"] },
    ]);
    await store.refresh();

    const cases = [
      ["mcp:93476092-c088-481c-865a-a19c72c40aaf", "pod-mcp", 25],
      ["mcp%3A93476092-c088-481c-865a-a19c72c40aaf", "pod-mcp", 25],
      ["mcp%253A93476092-c088-481c-865a-a19c72c40aaf", "pod-mcp", 25],
      [`${envId}%3Amcp%3A93476092-c088-481c-865a-a19c72c40aaf`, "pod-mcp", 25],
      ["mcp:launch:abc-123", "pod-launch", 50],
      ["mcp%3Alaunch%3Aabc-123", "pod-launch", 50],
      ["mcp:env-enc-456", "pod-env-enc", 30],
    ];
    for (const [lookupId, expectedPod, expectedCpu] of cases) {
      const entry = store.getThreadEntry(lookupId, envId);
      assert.ok(entry, `Expected match for ${lookupId}`);
      assert.equal(entry.idle, false, `${lookupId} should match active pod, not idle fallback`);
      assert.equal(entry.thread.podName, expectedPod);
      assert.equal(entry.thread.resources.cpuPercent, expectedCpu);
    }
    store.stop();
  });

  test("mo-d2owg4 R1 (F1): enforces TTL expiry and max entry cap eviction including primary bucket", async () => {
    let nowMs = 1_000_000;
    let payloadThreads = {};
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      nowImpl: () => nowMs,
      threadCacheTtlMs: 30_000,
      threadCacheMaxEntries: 2,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { t3Version: "0.1.19", brokerVersion: "2.4.1" } },
            threads: payloadThreads,
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    assert.equal(RUNTIME_VERSIONS_THREAD_CACHE_TTL_MS, 120_000);
    assert.equal(RUNTIME_VERSIONS_THREAD_CACHE_MAX_ENTRIES, 500);

    // Poll 1: t1 seen at t=1_000_000
    payloadThreads = {
      "mcp:t1": { podName: "pod-t1", node: "hq0", resources: { cpuPercent: 10, cpuLimitMillicores: 1000, cpuUsedMillicores: 100 } },
    };
    await store.refresh();

    // Poll 2: t2 seen at t=1_005_000
    nowMs = 1_005_000;
    payloadThreads = {
      "mcp:t2": { podName: "pod-t2", node: "hq0", resources: { cpuPercent: 20, cpuLimitMillicores: 1000, cpuUsedMillicores: 200 } },
    };
    await store.refresh();

    // Poll 3: t3 seen at t=1_010_000 -> cap=2 evicts oldest (t1), keeps t2 (stale) and t3 (live)
    nowMs = 1_010_000;
    payloadThreads = {
      "mcp:t3": { podName: "pod-t3", node: "hq0", resources: { cpuPercent: 30, cpuLimitMillicores: 1000, cpuUsedMillicores: 300 } },
    };
    await store.refresh();

    assert.equal(store.getThreadEntry("mcp:t1"), null, "Oldest entry t1 must be evicted by max entries cap");
    const t2Retained = store.getThreadEntry("mcp:t2");
    assert.ok(t2Retained, "Newer dropped entry t2 must remain within cap and TTL");
    assert.equal(t2Retained.threadStale, true);
    const t3Live = store.getThreadEntry("mcp:t3");
    assert.ok(t3Live);
    assert.equal(t3Live.threadStale, false);

    // Advance past t2's TTL (1_005_000 + 30_000 = 1_035_000) while t3 stays live in poll
    nowMs = 1_035_000;
    await store.refresh();
    assert.equal(store.getThreadEntry("mcp:t2"), null, "t2 must be evicted once TTL expires");
    assert.ok(store.getThreadEntry("mcp:t3"), "t3 refreshed in current poll must stay live");
    store.stop();
  });

  test("mo-d2owg4 R1 (F2): transitions from stale during grace window to Idle (no active pod) after TTL expiry", async () => {
    let nowMs = 5_000_000;
    let includeThread = true;
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const threadId = "mcp:grace-to-idle";
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      nowImpl: () => nowMs,
      threadCacheTtlMs: 60_000,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            latest: { t3Version: "0.1.19", brokerVersion: "2.4.1" },
            nodes: { hq0: { t3Version: "0.1.19", brokerVersion: "2.4.1" } },
            threads: includeThread
              ? {
                  [threadId]: {
                    podName: "pod-grace",
                    node: "hq0",
                    resources: { cpuUsedMillicores: 250, cpuLimitMillicores: 1000, cpuPercent: 25 },
                  },
                }
              : {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      { origin: "https://t3.hq0.dynacom.dev", environmentId: envId, nodes: ["hq0"] },
    ]);

    // Poll 1: live pod
    await store.refresh();
    const live = store.getThreadEntry(threadId, envId);
    assert.equal(live.idle, false);
    assert.equal(live.stale, false);

    // Poll 2 (+15s): thread dropped -> stale within grace window
    nowMs += 15_000;
    includeThread = false;
    await store.refresh();
    const stale = store.getThreadEntry(threadId, envId);
    assert.ok(stale);
    assert.equal(stale.idle, false);
    assert.equal(stale.threadStale, true);
    assert.equal(stale.staleReason, "missing_from_poll");

    // Advance past grace window (total elapsed 61s from last seen) -> transitions to Idle
    nowMs += 46_000;
    await store.refresh();
    const idle = store.getThreadEntry(threadId, envId);
    assert.ok(idle);
    assert.equal(idle.idle, true);
    assert.equal(idle.stale, false);
    assert.equal(idle.threadStale, false);
    assert.equal(idle.status.state, "idle");
    assert.equal(idle.status.label, "Idle (no active pod)");
    store.stop();
  });

  test("mo-d2owg4 R1 (F3): preserves per-thread receivedAtMs so remainingSeconds-only grant expires accurately", async () => {
    let nowMs = 10_000_000;
    let includeTarget = true;
    const targetId = "mcp:grant-dropped";
    const otherId = "mcp:grant-active";
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      nowImpl: () => nowMs,
      threadCacheTtlMs: 300_000,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          const threads = {
            [otherId]: { podName: "pod-other", node: "hq0" },
          };
          if (includeTarget) {
            threads[targetId] = {
              podName: "pod-target",
              node: "hq0",
              activeGrants: [
                { id: "g-1", kind: "ssh", target: "hq0", remainingSeconds: 60 },
              ],
            };
          }
          return Response.json({
            latest: { t3Version: "0.1.19" },
            nodes: { hq0: { t3Version: "0.1.19" } },
            threads,
          });
        }
        return new Response(null, { status: 404 });
      },
    });

    // Poll 1: target seen at t=10_000_000 with remainingSeconds=60
    await store.refresh();
    const firstSeenAt = nowMs;

    // Poll 2 (+65s): target dropped, other thread refreshed at t=10_065_000
    includeTarget = false;
    nowMs = firstSeenAt + 65_000;
    await store.refresh();

    const retained = store.getThreadEntry(targetId);
    assert.ok(retained);
    assert.equal(retained.threadStale, true);
    assert.equal(retained.receivedAtMs, firstSeenAt, "Dropped thread must keep its own receivedAtMs, not the bucket newest timestamp");

    const remaining = getGrantRemaining(retained.thread.activeGrants[0], nowMs, retained.receivedAtMs);
    assert.equal(remaining.expired, true, "remainingSeconds-only grant must expire based on thread's own receivedAtMs");
    assert.equal(remaining.remainingSeconds, 0);
    store.stop();
  });

  test("mo-d2owg4 R1 (F4): does NOT show Idle for ambiguous node, rejected live pod, or offline origin", async () => {
    // 1. Ambiguous node (shared by env-a and env-b -> nodeOwners.get("hq0") === null)
    const ambStore = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { t3Version: "0.1.19" } },
            threads: {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    ambStore.setRemoteOrigins([
      { origin: "https://a.dynacom.dev", environmentId: "env-a", nodes: ["hq0"] },
      { origin: "https://b.dynacom.dev", environmentId: "env-b", nodes: ["hq0"] },
    ]);
    await ambStore.refresh();
    assert.equal(ambStore.getThreadEntry("mcp:missing", "env-a"), null, "Ambiguous node must not show Idle");
    ambStore.stop();

    // 2. Rejected live pod (live candidate exists for env-b, queried under env-a)
    const rejStore = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: {
              hq0: { t3Version: "0.1.19" },
              hq1: { t3Version: "0.1.19" },
            },
            threads: {
              "mcp:owned-by-b": { podName: "pod-b", environmentId: "env-b", node: "hq1" },
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    rejStore.setRemoteOrigins([
      { origin: "https://a.dynacom.dev", environmentId: "env-a", nodes: ["hq0"] },
      { origin: "https://b.dynacom.dev", environmentId: "env-b", nodes: ["hq1"] },
    ]);
    await rejStore.refresh();
    assert.equal(rejStore.getThreadEntry("mcp:owned-by-b", "env-a"), null, "Rejected live pod must not show Idle");
    rejStore.stop();

    // 3. Offline origin:
    // (a) When primary snapshot goes stale after a transient failure, keep Idle
    //     visible and mark it stale (mo-d2owg4 R2 N1) instead of blanking out.
    let failPrimary = false;
    const offlinePrimaryStore = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return failPrimary
            ? new Response(null, { status: 503 })
            : Response.json({ nodes: { hq0: { t3Version: "0.1.19" } }, threads: {} });
        }
        return new Response(null, { status: 404 });
      },
    });
    offlinePrimaryStore.setRemoteOrigins([
      { origin: "https://a.dynacom.dev", environmentId: "env-a", nodes: ["hq0"] },
    ]);
    await offlinePrimaryStore.refresh();
    assert.equal(offlinePrimaryStore.getThreadEntry("mcp:idle-when-online", "env-a")?.idle, true);
    assert.equal(offlinePrimaryStore.getThreadEntry("mcp:idle-when-online", "env-a")?.stale, false);
    failPrimary = true;
    await offlinePrimaryStore.refresh();
    const staleIdle = offlinePrimaryStore.getThreadEntry("mcp:idle-when-online", "env-a");
    assert.equal(staleIdle?.idle, true, "Stale primary snapshot must retain Idle card/tooltip");
    assert.equal(staleIdle?.stale, true, "Retained Idle entry on failed poll must be marked stale");
    offlinePrimaryStore.stop();

    // 3b. Non-primary: env-b answers with hq0 node metadata, env-a is offline -> no Idle for env-a
    const offlineOriginStore = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url.startsWith("https://b.dynacom.dev")) {
          return Response.json({ nodes: { hq0: { t3Version: "0.1.19" } }, threads: {} });
        }
        return new Response(null, { status: 404 });
      },
    });
    offlineOriginStore.setRemoteOrigins([
      { origin: "https://a.dynacom.dev", environmentId: "env-a", nodes: ["hq0"] },
      { origin: "https://b.dynacom.dev", environmentId: "env-b", nodes: ["hq1"] },
    ]);
    await offlineOriginStore.refresh();
    assert.equal(offlineOriginStore.getThreadEntry("mcp:missing", "env-a"), null, "Offline origin with no authoritative source must not show Idle");
    offlineOriginStore.stop();
  });

  test("mo-d2owg4 R1 (F5): lone-surrogate thread ID does not throw URIError", async () => {
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { t3Version: "0.1.19" } },
            threads: { "mcp:valid": { podName: "pod-valid", node: "hq0" } },
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    await store.refresh();
    assert.doesNotThrow(() => {
      assert.equal(store.getThreadEntry("mcp:\ud800"), null);
      assert.equal(store.getThreadEntry("thread:delegated-task:bad\udc00id"), null);
    });
    store.stop();
  });

  test("mo-d2owg4 R1 (F6): prunes primary cache entries tagged with removed environmentId", async () => {
    let includeThread = true;
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://t3-infinity.dynacom.dev", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { t3Version: "0.1.19" } },
            threads: includeThread
              ? { "mcp:env-a-thread": { podName: "pod-a", environmentId: "env-a", node: "hq0" } }
              : {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      { origin: "https://a.dynacom.dev", environmentId: "env-a", nodes: ["hq0"] },
      { origin: "https://b.dynacom.dev", environmentId: "env-b", nodes: ["hq1"] },
    ]);
    await store.refresh();
    includeThread = false;
    await store.refresh();
    assert.equal(store.getThreadEntry("mcp:env-a-thread", "env-a")?.threadStale, true);

    // Remove env-a from known origins -> cached entry tagged with env-a must be pruned
    store.setRemoteOrigins([
      { origin: "https://b.dynacom.dev", environmentId: "env-b", nodes: ["hq1"] },
    ]);
    assert.equal(store.getThreadEntry("mcp:env-a-thread", "env-a"), null);
    store.stop();
  });

  test("mo-d2owg4 R2: primary/local environment idle thread (mcp:93476092-...) shows Idle in both hover tooltip and Thread Info", async () => {
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const threadId = "mcp:93476092-c088-481c-865a-a19c72c40aaf";
    const origFetch = globalThis.fetch;
    const origWindow = globalThis.window;
    const store = getRuntimeVersionsStore();
    globalThis.window = { location: { origin: "https://app.t3.codes", protocol: "https:" } };
    globalThis.fetch = async (url) => {
      if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
        return Response.json({
          latest: { t3Version: "0.1.19" },
          nodes: {
            hq0: {
              t3Version: "0.1.19",
              brokerVersion: "0.1.19",
              disks: [],
            },
          },
          threads: {},
        });
      }
      return new Response(null, { status: 404 });
    };
    try {
      const adapter = createRuntimeVersionsTelemetryAdapter(store);
      adapter.setEnvironments(
        [
          {
            environmentId: envId,
            label: "hq0",
            isPrimary: true,
            enabled: true,
            target: { _tag: "PrimaryConnectionTarget" },
          },
        ],
        envId,
      );
      await store.refresh();

      const entry = store.getThreadEntry(threadId, envId);
      assert.ok(entry, "Primary/local environment idle thread must resolve via owner-node fallback");
      assert.equal(entry.idle, true);
      assert.equal(entry.status.state, "idle");
      assert.equal(entry.status.label, "Idle (no active pod)");

      const ReactStub = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => [typeof init === "function" ? init() : init, () => {}],
        useEffect: () => {},
      };
      const mkEl = (type, props, key) => ({ type, props: props ?? {}, key });
      const collectText = (n) => {
        if (n === null || n === undefined || typeof n === "boolean") return "";
        if (typeof n === "string" || typeof n === "number") return String(n);
        if (Array.isArray(n)) return n.map(collectText).join(" ");
        if (n.props && n.props.children !== undefined) return collectText(n.props.children);
        return "";
      };

      const Tooltip = createRuntimeTooltipComponent(ReactStub, mkEl);
      const tip = Tooltip({ threadId, environmentId: envId });
      assert.ok(tip, "Hover popover must render for primary/local idle thread");
      assert.equal(tip.props["data-t3-runtime-idle"], "true");
      assert.match(collectText(tip), /Idle \(no active pod\)/);
      assert.match(collectText(tip), /T3 0\.1\.19/);

      const Details = createRuntimeDetailsComponent(ReactStub, mkEl, mkEl, null);
      const details = Details({ threadId, environmentId: envId });
      assert.ok(details, "Thread Info card must render for primary/local idle thread");
      assert.equal(details.props["data-t3-runtime-idle"], "true");
      assert.match(collectText(details), /Idle \(no active pod\)/);
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
      globalThis.window = origWindow;
    }
  });

  test("mo-d2owg4 R2 (N1): failed poll retains idle tooltip/card and marks it stale instead of blanking out", async () => {
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const threadId = "mcp:93476092-c088-481c-865a-a19c72c40aaf";
    let fail = false;
    const origFetch = globalThis.fetch;
    const origWindow = globalThis.window;
    const store = getRuntimeVersionsStore();
    globalThis.window = { location: { origin: "https://app.t3.codes", protocol: "https:" } };
    globalThis.fetch = async (url) => {
      if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
        return fail
          ? new Response(null, { status: 503 })
          : Response.json({
              latest: { t3Version: "0.1.19" },
              nodes: { hq0: { t3Version: "0.1.19" } },
              threads: {},
            });
      }
      return new Response(null, { status: 404 });
    };
    try {
      store.setRemoteOrigins(
        [],
        [{ environmentId: envId, nodes: ["hq0"] }],
      );
      await store.refresh();
      assert.equal(store.getThreadEntry(threadId, envId)?.idle, true);
      assert.equal(store.getThreadEntry(threadId, envId)?.stale, false);

      fail = true;
      await store.refresh();
      const staleEntry = store.getThreadEntry(threadId, envId);
      assert.ok(staleEntry, "Idle entry must survive a transient poll failure");
      assert.equal(staleEntry.idle, true);
      assert.equal(staleEntry.stale, true);

      const ReactStub = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => [typeof init === "function" ? init() : init, () => {}],
        useEffect: () => {},
      };
      const mkEl = (type, props, key) => ({ type, props: props ?? {}, key });
      const collectNodes = (node, pred, out = []) => {
        if (!node || typeof node !== "object") return out;
        if (Array.isArray(node)) {
          for (const item of node) collectNodes(item, pred, out);
          return out;
        }
        if (pred(node)) out.push(node);
        if (node.props?.children !== undefined) collectNodes(node.props.children, pred, out);
        return out;
      };

      const Tooltip = createRuntimeTooltipComponent(ReactStub, mkEl);
      const tip = Tooltip({ threadId, environmentId: envId });
      assert.ok(tip, "Idle hover tooltip must stay visible when poll fails");
      assert.equal(tip.props["data-t3-runtime-stale"], "true");
      assert.ok(collectNodes(tip, (n) => n.props?.["data-t3-runtime-stale-badge"] === "true").length >= 1);

      const Details = createRuntimeDetailsComponent(ReactStub, mkEl, mkEl, null);
      const details = Details({ threadId, environmentId: envId });
      assert.ok(details, "Idle Thread Info card must stay visible when poll fails");
      assert.equal(details.props["data-t3-runtime-stale"], "true");
      assert.ok(collectNodes(details, (n) => n.props?.["data-t3-runtime-stale-badge"] === "true").length >= 1);
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
      globalThis.window = origWindow;
    }
  });

  test("mo-d2owg4 R2 (N2): reusing old resources on a telemetry-less poll keeps original receivedAtMs", async () => {
    const threadId = "mcp:res-ts";
    let mode = "with-res";
    let t = 5_000_000;
    const s = createRuntimeVersionsStore({
      win: { location: { origin: "https://app.t3.codes", protocol: "https:" } },
      pollIntervalMs: 0,
      nowImpl: () => t,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          const threads = mode === "drop"
            ? {}
            : {
                [threadId]: mode === "with-res"
                  ? {
                      podName: "pod-1",
                      node: "hq0",
                      resources: { cpuUsedMillicores: 250, cpuLimitMillicores: 1000 },
                    }
                  : { podName: "pod-1", node: "hq0", resources: null },
              };
          return Response.json({ nodes: { hq0: { t3Version: "0.1.19" } }, threads });
        }
        return new Response(null, { status: 404 });
      },
    });
    await s.refresh();
    const resTimestamp = t;

    mode = "no-res";
    t = resTimestamp + 30_000;
    await s.refresh();

    mode = "drop";
    t = resTimestamp + 45_000;
    await s.refresh();

    const retained = s.getThreadEntry(threadId);
    assert.ok(retained);
    assert.equal(retained.threadStale, true);
    assert.equal(retained.thread.resources.cpuUsedMillicores, 250);
    assert.equal(
      retained.receivedAtMs,
      resTimestamp,
      "Cached entry that reused older resources must preserve the timestamp of those resources",
    );
    s.stop();
  });

  test("mo-d2owg4 R2 (N3): briefly empty environment list does not clear tagged cache entries", async () => {
    let includeThread = true;
    const store = createRuntimeVersionsStore({
      win: { location: { origin: "https://app.t3.codes", protocol: "https:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
          return Response.json({
            nodes: { hq0: { t3Version: "0.1.19" } },
            threads: includeThread
              ? { "mcp:env-a-keep": { podName: "pod-a", environmentId: "env-a", node: "hq0" } }
              : {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    store.setRemoteOrigins([
      { origin: "https://a.dynacom.dev", environmentId: "env-a", nodes: ["hq0"] },
    ]);
    await store.refresh();

    includeThread = false;
    await store.refresh();
    assert.equal(store.getThreadEntry("mcp:env-a-keep", "env-a")?.threadStale, true);

    // Briefly empty environment list (e.g. during reconnect/re-hydration)
    store.setRemoteOrigins([]);
    const retained = store.getThreadEntry("mcp:env-a-keep", "env-a");
    assert.ok(retained, "Briefly empty environment list must not wipe tagged cache entries");
    assert.equal(retained.threadStale, true);
    assert.equal(retained.idle, false);
    store.stop();
  });

  test("mo-d2owg4 R2: hover tooltip still renders Idle badge when owner node has no version fields", async () => {
    const envId = "f3837a5f-1d84-4e86-83e2-67f505c42446";
    const threadId = "mcp:93476092-c088-481c-865a-a19c72c40aaf";
    const origFetch = globalThis.fetch;
    const origWindow = globalThis.window;
    const store = getRuntimeVersionsStore();
    globalThis.window = { location: { origin: "https://app.t3.codes", protocol: "https:" } };
    globalThis.fetch = async (url) => {
      if (url === RUNTIME_VERSIONS_SAME_ORIGIN_PATH) {
        return Response.json({
          nodes: { hq0: { cpuPercent: 31, memoryPercent: 28 } },
          threads: {},
        });
      }
      return new Response(null, { status: 404 });
    };
    try {
      store.setRemoteOrigins([], [{ environmentId: envId, nodes: ["hq0"] }]);
      await store.refresh();

      const ReactStub = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => [typeof init === "function" ? init() : init, () => {}],
        useEffect: () => {},
      };
      const mkEl = (type, props, key) => ({ type, props: props ?? {}, key });
      const collectText = (n) => {
        if (n === null || n === undefined || typeof n === "boolean") return "";
        if (typeof n === "string" || typeof n === "number") return String(n);
        if (Array.isArray(n)) return n.map(collectText).join(" ");
        if (n.props && n.props.children !== undefined) return collectText(n.props.children);
        return "";
      };

      const Tooltip = createRuntimeTooltipComponent(ReactStub, mkEl);
      const tip = Tooltip({ threadId, environmentId: envId });
      assert.ok(tip, "Idle hover tooltip must render even when owner node has no versions or disks");
      assert.equal(tip.props["data-t3-runtime-idle"], "true");
      assert.match(collectText(tip), /Idle \(no active pod\)/);
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
      globalThis.window = origWindow;
    }
  });
});

describe("mo-a7rhhb runtime logo-only & manual CPU/Memory limit controls", () => {
  test("resolveRuntimeBrand and renderRuntimeLogo handle all providers with accessible labels", () => {
    const brands = [
      [{ provider: "codex", cli: { name: "codex", version: "1.0.0" } }, "codex", /Codex \(codex 1\.0\.0\)/],
      [{ provider: "claude" }, "claude", /Claude/],
      [{ provider: "gemini" }, "gemini", /Gemini/],
      [{ cli: { name: "agy", version: "2.3.4" } }, "antigravity", /Antigravity \(agy 2\.3\.4\)/],
      [{ provider: "opencode" }, "opencode", /OpenCode/],
      [{ provider: "cursor" }, "cursor", /Cursor/],
      [{ provider: "grok" }, "grok", /Grok/],
      [{ provider: "custom-runtime" }, "unknown", /custom-runtime/],
    ];
    for (const [thread, expectedBrand, expectedLabel] of brands) {
      const info = resolveRuntimeBrand(thread);
      assert.ok(info);
      assert.equal(info.brand, expectedBrand);
      assert.match(info.tooltip, expectedLabel);
      const node = renderRuntimeLogo(fakeJsx, thread);
      assert.equal(node.props.role, "img");
      assert.equal(node.props["data-t3-runtime-brand"], expectedBrand);
      assert.match(node.props["aria-label"], expectedLabel);
      assert.match(node.props.title, expectedLabel);
    }
  });

  test("computeNextCpuLimit and computeNextMemoryLimit clamp to broker bounds", () => {
    const bounds = {
      minCpuMilli: 1000,
      maxCpuMilli: 4000,
      cpuStepMilli: 500,
      minMemoryBytes: 1024 ** 3,
      maxMemoryBytes: 8 * 1024 ** 3,
    };
    assert.equal(computeNextCpuLimit(2000, 1, bounds), 2500);
    assert.equal(computeNextCpuLimit(4000, 1, bounds), 4000);
    assert.equal(computeNextCpuLimit(1000, -1, bounds), 1000);
    assert.equal(computeNextMemoryLimit(2 * 1024 ** 3, -1, bounds), 1.5 * 1024 ** 3);
    assert.equal(computeNextMemoryLimit(1024 ** 3, -1, bounds), 1024 ** 3);
    assert.equal(computeNextMemoryLimit(8 * 1024 ** 3, 1, bounds), 8 * 1024 ** 3);
  });

  test("store fetchLimits and updateLimits use GET/PATCH broker proxy contract", async () => {
    const calls = [];
    const store = createRuntimeVersionsStore({
      win: {
        location: { protocol: "https:", origin: "https://t3-infinity.dynacom.dev" },
        __T3_INFINITY_RUNTIME_LIMITS_URL__: `https://t3-infinity.dynacom.dev${RUNTIME_LIMITS_PROXY_ENDPOINT}`,
        __T3_INFINITY_RUNTIME_VERSIONS_TOKEN__: "test-tok",
      },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (init.method === "GET") {
          return Response.json({
            cpuLimitMilli: 2000,
            memoryLimitBytes: 4 * 1024 ** 3,
            bounds: { minCpuMilli: 500, maxCpuMilli: 8000, cpuStepMilli: 500 },
          });
        }
        return Response.json({ ok: true, applied: { cpuLimitMilli: 2500, memoryLimitBytes: 4 * 1024 ** 3 } });
      },
    });
    const got = await store.fetchLimits("mcp:launch:123");
    assert.equal(got.ok, true);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(
      calls[0].url,
      `https://t3-infinity.dynacom.dev${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3A123`,
    );

    const patched = await store.updateLimits({ threadId: "mcp:launch:123", cpuMilli: 2500 });
    assert.equal(patched.ok, true);
    assert.equal(calls[1].init.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[1].init.body), { cpuMilli: 2500 });
    store.stop();
  });

  test("store updateLimits rejects non-JSON HTML responses on 200 OK", async () => {
    const store = createRuntimeVersionsStore({
      win: {
        location: { protocol: "http:", origin: "http://100.69.199.83:5173" },
        __T3_INFINITY_RUNTIME_LIMITS_URL__: `http://100.69.199.83:5173${RUNTIME_LIMITS_PROXY_ENDPOINT}`,
      },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError("Unexpected token '<'");
        },
      }),
    });
    const htmlRes = await store.updateLimits({ threadId: "mcp:launch:html", cpuMilli: 2500 });
    assert.equal(htmlRes.ok, false);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.error, /invalid response/i);
    store.stop();
  });

  test("Runtime Details renders logo-only in header and +/- steppers on CPU and Memory rows", async () => {
    const payload = {
      nodes: { hq0: { t3Version: "0.2.0" } },
      threads: {
        "t-ctrl": {
          podName: "agent-run-ctrl",
          node: "hq0",
          provider: "codex",
          cli: { name: "codex", version: "1.4.0" },
          resources: {
            cpuUsedMillicores: 1000,
            cpuLimitMillicores: 4000,
            cpuPercent: 25,
            memoryUsedBytes: 2 * 1024 ** 3,
            memoryLimitBytes: 8 * 1024 ** 3,
            memoryPercent: 25,
          },
        },
      },
    };
    const store = getRuntimeVersionsStore();
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json(payload);
    try {
      store.setRemoteOrigins(["https://t3.hq0.dynacom.dev"]);
      await store.refresh();
      const fakeReact = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => [typeof init === "function" ? init() : init, () => {}],
        useEffect: () => {},
      };
      const Details = createRuntimeDetailsComponent(fakeReact, fakeJsx, fakeJsx, null);
      const tree = Details({ threadId: "t-ctrl" });
      assert.ok(tree);
      const logos = collectNodes(tree, (n) => n.props?.["data-t3-runtime-brand"] === "codex");
      assert.ok(logos.length > 0, "expected codex logo in Runtime card header");
      const buttons = collectNodes(tree, (n) => n.props?.["data-t3-limit-action"]);
      assert.equal(buttons.length, 4, "expected − and + buttons on both CPU and Memory rows");
      assert.ok(buttons.some((b) => b.props["aria-label"] === "Decrease CPU limit"));
      assert.ok(buttons.some((b) => b.props["aria-label"] === "Increase CPU limit"));
      assert.ok(buttons.some((b) => b.props["aria-label"] === "Decrease Memory limit"));
      assert.ok(buttons.some((b) => b.props["aria-label"] === "Increase Memory limit"));
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
    }
  });

  test("switching from Thread A (8 vCPU / 16 GiB) to Thread B (2 vCPU / 4 GiB, GET 404) isolates limits state and ignores late responses", async () => {
    const GiB = 1024 ** 3;
    const store = getRuntimeVersionsStore();
    const origFetch = globalThis.fetch;
    let resolveThreadAGet;
    const patchCalls = [];
    const telemetryA = {
      nodes: { hq0: { t3Version: "0.2.0" } },
      threads: {
        "t-a": {
          podName: "pod-a",
          node: "hq0",
          provider: "codex",
          resources: {
            cpuUsedMillicores: 2000,
            cpuLimitMillicores: 8000,
            cpuPercent: 25,
            memoryUsedBytes: 4 * GiB,
            memoryLimitBytes: 16 * GiB,
            memoryPercent: 25,
          },
        },
        "t-b": {
          podName: "pod-b",
          node: "hq0",
          provider: "claude",
          resources: {
            cpuUsedMillicores: 500,
            cpuLimitMillicores: 2000,
            cpuPercent: 25,
            memoryUsedBytes: 1 * GiB,
            memoryLimitBytes: 4 * GiB,
            memoryPercent: 25,
          },
        },
      },
    };
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      if (href.includes("runtime-limits")) {
        if (init?.method === "PATCH") {
          patchCalls.push({ url: href, body: JSON.parse(init.body) });
          return Response.json({ ok: true, applied: { cpuLimitMilli: 2000, memoryLimitBytes: 3 * GiB } });
        }
        if (href.includes("threadId=t-a")) {
          return new Promise((resolve) => {
            resolveThreadAGet = resolve;
          });
        }
        return Response.json({ error: "thread_pod_not_found" }, { status: 404 });
      }
      return Response.json(telemetryA);
    };

    try {
      store.setRemoteOrigins(["https://t3.hq0.dynacom.dev"]);
      await store.refresh();

      // Lightweight persistent hook harness simulating an unkeyed reused ChatView
      const states = [];
      const refs = [];
      const effectDeps = [];
      const effectCleanups = [];
      let stateIdx = 0;
      let refIdx = 0;
      let effectIdx = 0;
      const fakeReact = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => {
          const i = stateIdx++;
          if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
          const setState = (val) => {
            states[i] = typeof val === "function" ? val(states[i]) : val;
          };
          return [states[i], setState];
        },
        useRef: (init) => {
          const i = refIdx++;
          if (!(i in refs)) refs[i] = { current: init };
          return refs[i];
        },
        useEffect: (fn, deps) => {
          const i = effectIdx++;
          const prev = effectDeps[i];
          const changed = !prev || deps.length !== prev.length || deps.some((d, k) => !Object.is(d, prev[k]));
          if (changed) {
            effectCleanups[i]?.();
            effectDeps[i] = deps;
            effectCleanups[i] = fn();
          }
        },
      };
      const render = (tid) => {
        stateIdx = 0;
        refIdx = 0;
        effectIdx = 0;
        const Details = createRuntimeDetailsComponent(fakeReact, fakeJsx, fakeJsx, null);
        return Details({ threadId: tid });
      };

      // Mount Thread A (GET hangs)
      render("t-a");
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(resolveThreadAGet, "expected in-flight GET for Thread A");

      // Switch to Thread B (GET 404)
      const treeB = render("t-b");
      assert.ok(treeB);
      await new Promise((r) => setTimeout(r, 10));

      // Late GET response from Thread A resolves with 16 GiB / 8 vCPU
      resolveThreadAGet(Response.json({
        cpuLimitMilli: 8000,
        memoryLimitBytes: 16 * GiB,
        bounds: { minMemoryBytes: 512 * 1024 ** 2, maxMemoryBytes: 64 * GiB },
      }));
      await new Promise((r) => setTimeout(r, 10));

      // Re-render Thread B: decreasing memory MUST target Thread B (4 GiB -> 3 GiB), NOT Thread A (15 GiB)
      const treeBAfterLateA = render("t-b");
      const memDecBtn = collectNodes(
        treeBAfterLateA,
        (n) => n.props?.["data-t3-limit-action"] === "decrease" && /Memory/i.test(n.props?.["aria-label"] ?? ""),
      )[0];
      assert.ok(memDecBtn, "expected decrease memory button on Thread B");
      assert.match(memDecBtn.props.title ?? "", /3 GiB/);
      await memDecBtn.props.onClick();
      assert.equal(patchCalls.length, 1);
      assert.ok(patchCalls[0].url.includes("threadId=t-b"));
      assert.equal(patchCalls[0].body.memoryBytes, 3 * GiB);
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
    }
  });

  test("retains appliedLimits override across stale telemetry ticks until matching telemetry or grace expiry", async () => {
    const store = getRuntimeVersionsStore();
    const origFetch = globalThis.fetch;
    const GiB = 1024 * 1024 * 1024;
    let currentMemLimit = 4 * GiB;
    const patchHeaders = [];
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      if (href.includes("runtime-limits")) {
        if (init?.method === "PATCH") {
          patchHeaders.push(init.headers);
          return Response.json({
            ok: true,
            applied: { cpuLimitMilli: 2000, memoryLimitBytes: 5 * GiB },
          });
        }
        return Response.json({
          cpuLimitMilli: 2000,
          memoryLimitBytes: 4 * GiB,
          writable: true,
        });
      }
      return Response.json({
        threads: {
          "t-stale": {
            podName: "pod-stale",
            node: "hq0",
            provider: "claude",
            resources: {
              cpuUsedMillicores: 500,
              cpuLimitMillicores: 2000,
              cpuPercent: 25,
              memoryUsedBytes: 1 * GiB,
              memoryLimitBytes: currentMemLimit,
              memoryPercent: Math.round((GiB / currentMemLimit) * 100),
            },
          },
        },
      });
    };

    try {
      store.setRemoteOrigins(["https://t3.hq0.dynacom.dev"]);
      await store.refresh();

      const states = [];
      const refs = [];
      const effectDeps = [];
      const effectCleanups = [];
      let stateIdx = 0;
      let refIdx = 0;
      let effectIdx = 0;
      const fakeReact = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => {
          const i = stateIdx++;
          if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
          const setState = (val) => {
            states[i] = typeof val === "function" ? val(states[i]) : val;
          };
          return [states[i], setState];
        },
        useRef: (init) => {
          const i = refIdx++;
          if (!(i in refs)) refs[i] = { current: init };
          return refs[i];
        },
        useEffect: (fn, deps) => {
          const i = effectIdx++;
          const prev = effectDeps[i];
          const changed = !prev || deps.length !== prev.length || deps.some((d, k) => !Object.is(d, prev[k]));
          if (changed) {
            effectCleanups[i]?.();
            effectDeps[i] = deps;
            effectCleanups[i] = fn();
          }
        },
      };
      const render = (nowOverride) => {
        stateIdx = 0;
        refIdx = 0;
        effectIdx = 0;
        const Details = createRuntimeDetailsComponent(fakeReact, fakeJsx, fakeJsx, null);
        return Details({ threadId: "t-stale", now: nowOverride });
      };

      const t0 = Date.now();
      const initialTree = render(t0);
      await new Promise((r) => setTimeout(r, 10));
      const memIncBtn = collectNodes(
        initialTree,
        (n) => n.props?.["data-t3-limit-action"] === "increase" && /Memory/i.test(n.props?.["aria-label"] ?? ""),
      )[0];
      assert.ok(memIncBtn, "expected increase memory button");
      await memIncBtn.props.onClick();

      // Verify PATCH sent X-T3-Infinity-Client: desktop and NO Authorization header
      assert.equal(patchHeaders.length, 1);
      assert.equal(patchHeaders[0]["X-T3-Infinity-Client"], "desktop");
      assert.equal(patchHeaders[0].Authorization, undefined);

      // Immediate telemetry tick STILL reporting 4 GiB must NOT revert displayed 5 GiB
      await store.refresh();
      const afterStaleTick = render(t0 + 2_000);
      const memIncAfterStale = collectNodes(
        afterStaleTick,
        (n) => n.props?.["data-t3-limit-action"] === "increase" && /Memory/i.test(n.props?.["aria-label"] ?? ""),
      )[0];
      assert.match(memIncAfterStale.props.title ?? "", /6 GiB/);

      // After grace expiry (15_000 ms), override clears back to telemetry 4 GiB (next up is 5 GiB)
      const afterExpiry = render(t0 + 16_000);
      const memIncAfterExpiry = collectNodes(
        afterExpiry,
        (n) => n.props?.["data-t3-limit-action"] === "increase" && /Memory/i.test(n.props?.["aria-label"] ?? ""),
      )[0];
      assert.match(memIncAfterExpiry.props.title ?? "", /5 GiB/);
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
    }
  });

  test("stamps appliedAtMs with Date.now() on PATCH success even after idle render", async () => {
    const store = getRuntimeVersionsStore();
    const origFetch = globalThis.fetch;
    const GiB = 1024 * 1024 * 1024;
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      if (href.includes("runtime-limits")) {
        if (init?.method === "PATCH") {
          return Response.json({
            ok: true,
            applied: { cpuLimitMilli: 2000, memoryLimitBytes: 5 * GiB },
          });
        }
        return Response.json({ writable: true, bounds: {} });
      }
      return Response.json({
        threads: {
          "t-idle-patch": {
            podName: "pod-idle-patch",
            node: "hq0",
            provider: "claude",
            resources: {
              cpuUsedMillicores: 500,
              cpuLimitMillicores: 2000,
              cpuPercent: 25,
              memoryUsedBytes: 1 * GiB,
              memoryLimitBytes: 4 * GiB,
              memoryPercent: 25,
            },
          },
        },
      });
    };

    try {
      store.setRemoteOrigins(["https://t3.hq0.dynacom.dev"]);
      await store.refresh();

      const states = [];
      const refs = [];
      const effectDeps = [];
      const effectCleanups = [];
      let stateIdx = 0;
      let refIdx = 0;
      let effectIdx = 0;
      const fakeReact = {
        useSyncExternalStore: (_sub, getSnap) => getSnap(),
        useState: (init) => {
          const i = stateIdx++;
          if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
          const setState = (val) => {
            states[i] = typeof val === "function" ? val(states[i]) : val;
          };
          return [states[i], setState];
        },
        useRef: (init) => {
          const i = refIdx++;
          if (!(i in refs)) refs[i] = { current: init };
          return refs[i];
        },
        useEffect: (fn, deps) => {
          const i = effectIdx++;
          const prev = effectDeps[i];
          const changed = !prev || deps.length !== prev.length || deps.some((d, k) => !Object.is(d, prev[k]));
          if (changed) {
            effectCleanups[i]?.();
            effectDeps[i] = deps;
            effectCleanups[i] = fn();
          }
        },
      };
      const render = (nowOverride) => {
        stateIdx = 0;
        refIdx = 0;
        effectIdx = 0;
        const Details = createRuntimeDetailsComponent(fakeReact, fakeJsx, fakeJsx, null);
        return Details({ threadId: "t-idle-patch", now: nowOverride });
      };

      const now = Date.now();
      // Simulate a component that last rendered 30s ago before the user clicked +
      render(now - 30_000);
      await new Promise((r) => setTimeout(r, 20));
      const staleTree = render(now - 30_000);
      const memIncBtn = collectNodes(
        staleTree,
        (n) => n.props?.["data-t3-limit-action"] === "increase" && /Memory/i.test(n.props?.["aria-label"] ?? ""),
      )[0];
      assert.ok(memIncBtn, "expected increase memory button");
      memIncBtn.props.onClick();
      await new Promise((r) => setTimeout(r, 50));

      // Immediately after PATCH, override must still be active (next step is 6 GiB, NOT 5 GiB).
      const rightAfter = render(now + 500);
      const memIncRightAfter = collectNodes(
        rightAfter,
        (n) => n.props?.["data-t3-limit-action"] === "increase" && /Memory/i.test(n.props?.["aria-label"] ?? ""),
      )[0];
      assert.match(memIncRightAfter.props.title ?? "", /6 GiB/);
    } finally {
      store.stop();
      store.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
    }
  });
});
