import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createMomentoApiClient,
  deepEqualJson,
} from "../src/momento-api-client.mjs";
import { renderQuestionMarkdown } from "../src/native-bottom-pill.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("mo-fix20s: deepEqualJson compares nested JSON structures accurately without serialization", () => {
  assert.equal(deepEqualJson({ a: 1, b: [2, { c: "x" }] }, { a: 1, b: [2, { c: "x" }] }), true);
  assert.equal(deepEqualJson({ a: 1, b: [2, { c: "x" }] }, { a: 1, b: [2, { c: "y" }] }), false);
  assert.equal(deepEqualJson({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(deepEqualJson([1, 2], { 0: 1, 1: 2 }), false);
  assert.equal(deepEqualJson(NaN, NaN), true);
  assert.equal(deepEqualJson(null, {}), false);
});

test("mo-fix20s: uploadQuestionAttachment throttles high-frequency XHR progress bursts while keeping 0%, jumps, and 100%", async () => {
  const OrigXHR = globalThis.XMLHttpRequest;
  const progressEmissions = [];
  class BurstXHR {
    constructor() {
      this.upload = {};
      this.status = 200;
      this.responseText = JSON.stringify({ id: "att-1", filename: "shot.png" });
    }
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      queueMicrotask(() => {
        for (let i = 0; i <= 200; i += 1) {
          this.upload.onprogress?.({ lengthComputable: true, loaded: i * 1024, total: 200 * 1024 });
        }
        this.onload?.();
      });
    }
  }
  globalThis.XMLHttpRequest = BurstXHR;
  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      fetchImpl: async () => new Response("{}", { status: 200 }),
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      }),
    });
    const blob = new Blob([new Uint8Array(128)], { type: "image/png" });
    await client.uploadQuestionAttachment("moq-1", blob, "shot.png", undefined, {
      onProgress: (p) => progressEmissions.push(p.percent),
    });
  } finally {
    globalThis.XMLHttpRequest = OrigXHR;
  }

  assert.equal(progressEmissions[0], 0, "must emit initial 0% progress");
  assert.equal(progressEmissions.at(-1), 100, "must emit final 100% progress");
  assert.ok(
    progressEmissions.length <= 20,
    `expected <=20 throttled progress ticks for 200 raw events, got ${progressEmissions.length}`,
  );
});

test("mo-fix20s: loadPinnedFeedData caches project links, parallelizes reads, and reuses scoped feed on reuseInbox", async () => {
  const counts = { projects: 0, issues: 0, links: 0, status: 0 };
  const fakeFetch = async (url) => {
    const u = String(url);
    if (/\/api\/v1\/projects\/[^/]+\/links/.test(u)) {
      counts.links += 1;
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/\/api\/v1\/projects\/[^/]+\//.test(u) || u.includes("/status")) {
      counts.status += 1;
      return new Response(
        JSON.stringify({ workers: [], leases: [], active_leases: [] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/api/v1/projects")) {
      counts.projects += 1;
      return new Response(
        JSON.stringify({ items: [{ key: "ThomasMcFarlane/t3-infinity", name: "t3-infinity" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/api/v1/issues")) {
      counts.issues += 1;
      return new Response(
        JSON.stringify({ items: [{ id: "mo-1", title: "Perf", status: "in_progress", project: "ThomasMcFarlane/t3-infinity" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    fetchImpl: fakeFetch,
    tokenExchangeImpl: async () => ({
      token: "tok-test",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
  });

  // Cold read
  const first = await client.loadPinnedFeedData({
    scope: "project",
    projectKey: "ThomasMcFarlane/t3-infinity",
    reuseInbox: false,
  });
  assert.equal(counts.links, 1);

  // 4 reuseInbox refreshes should hit scopedFeedCache (zero extra issue/link/status calls).
  for (let i = 0; i < 4; i += 1) {
    const cached = await client.loadPinnedFeedData({
      scope: "project",
      projectKey: "ThomasMcFarlane/t3-infinity",
      reuseInbox: true,
    });
    assert.equal(cached.project, first.project);
  }
  assert.equal(counts.links, 1, "project links must be cached across refreshes");
  assert.equal(counts.issues, 1, "reuseInbox must reuse cached scoped feed");
  assert.equal(counts.status, 1, "reuseInbox must reuse cached status");

  // Explicit fresh refresh still reuses 60s project-links cache.
  await client.loadPinnedFeedData({
    scope: "project",
    projectKey: "ThomasMcFarlane/t3-infinity",
    reuseInbox: false,
  });
  assert.equal(counts.links, 1, "fresh refresh within 60s TTL must reuse project-links cache");
  assert.equal(counts.issues, 2, "fresh refresh must re-fetch issues");
});

test("mo-fix20s: renderQuestionMarkdown caches rendered trees per jsx factory", () => {
  let calls = 0;
  const fakeJsx = (type, props, key) => {
    calls += 1;
    return { type, props, key };
  };
  const md = "## Heading\n- **Bold** item with `code` and [link](t3-thread://v2/hq0/t-1)";
  const first = renderQuestionMarkdown(fakeJsx, md, { inline: false }, "ctx");
  const afterFirst = calls;
  assert.ok(afterFirst > 0);

  for (let i = 0; i < 25; i += 1) {
    const next = renderQuestionMarkdown(fakeJsx, md, { inline: false }, "ctx");
    assert.equal(next, first, "repeated identical markdown render must return cached element");
  }
  assert.equal(calls, afterFirst, "cached markdown renders must perform zero new jsx allocations");
});

test("mo-fix20s: desktop native-bottom-pill splits ResizeObserver from typing, deduplicates quiet polls, caches drafts, and applies CSS containment", () => {
  const pillSrc = fs.readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");
  const cssSrc = fs.readFileSync(path.join(root, "src/native-bottom-pill.css"), "utf8");

  assert.match(pillSrc, /const MARKDOWN_RENDER_CACHE_MAX = 256;/);
  assert.match(pillSrc, /const localApprovalReasonCacheByStorage = new WeakMap\(\);/);
  assert.match(pillSrc, /lastPrunedApprovalIdsSigRef/);
  assert.match(pillSrc, /\[effectiveExpanded, expandedInputId, activeStep\]\);/);
  assert.match(pillSrc, /requestLiveRefresh\(ac\.signal, \{ adrsOnly: true \}\);\s*return true;/);
  assert.match(pillSrc, /requestLiveRefresh\(ac\.signal, \{ questionsOnly: true \}\);\s*return true;/);
  assert.match(pillSrc, /deepEqualJson\(rawQuestionsRef\.current, filteredQuestions\)/);
  assert.match(pillSrc, /const MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2;/);

  assert.match(cssSrc, /\.ast-list\s*\{[^}]*contain:\s*layout style;/);
  assert.match(cssSrc, /\.ast-row\s*\{[^}]*contain:\s*layout style;/);
});

test("mo-fix20s R2 Opus blockers: loadPinnedFeedData clears scoped/links caches on 403 from any endpoint", async () => {
  for (const failingEndpoint of ["projects", "issues", "links", "status"]) {
    let shouldFail = false;
    const counts = { projects: 0, issues: 0, links: 0, status: 0 };
    const fakeFetch = async (url) => {
      const u = String(url);
      if (/\/api\/v1\/projects\/[^/]+\/links/.test(u)) {
        counts.links += 1;
        if (shouldFail && failingEndpoint === "links") {
          return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ items: [{ url: "t3-thread://v2/hq0/t-1" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (/\/api\/v1\/projects\/[^/]+\//.test(u) || u.includes("/status")) {
        counts.status += 1;
        if (shouldFail && failingEndpoint === "status") {
          return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ workers: [], leases: [], active_leases: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (u.includes("/api/v1/projects")) {
        counts.projects += 1;
        if (shouldFail && failingEndpoint === "projects") {
          return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ items: [{ key: "ThomasMcFarlane/t3-infinity", name: "t3-infinity" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (u.includes("/api/v1/issues")) {
        counts.issues += 1;
        if (shouldFail && failingEndpoint === "issues") {
          return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ items: [{ id: "mo-1", title: "Task", status: "in_progress", project: "ThomasMcFarlane/t3-infinity" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    };

    let nowMs = Date.now();
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      now: () => nowMs,
      pollIntervalMs: 1_000,
      fetchImpl: fakeFetch,
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expiresAt: new Date(nowMs + 600_000).toISOString(),
      }),
    });

    // Warm both scopedFeedCache and projectLinksCache.
    await client.loadPinnedFeedData({
      scope: "project",
      projectKey: "ThomasMcFarlane/t3-infinity",
      reuseInbox: false,
    });
    const issuesBefore403 = counts.issues;
    const linksBefore403 = counts.links;

    if (failingEndpoint === "projects") {
      // Expire projectDirectory (1s) while keeping projectLinksCache (60s) warm.
      nowMs += 1_500;
    } else if (failingEndpoint === "links") {
      // Expire projectLinksCache (60s) so /links is hit directly.
      nowMs += 65_000;
    }

    // Trigger 403 on the target endpoint with reuseInbox: false.
    shouldFail = true;
    await assert.rejects(
      () => client.loadPinnedFeedData({
        scope: "project",
        projectKey: "ThomasMcFarlane/t3-infinity",
        reuseInbox: false,
      }),
      (err) => err?.status === 403,
      `expected 403 from ${failingEndpoint}`,
    );

    // Recover and call with reuseInbox: true: caches must have been cleared.
    shouldFail = false;
    await client.loadPinnedFeedData({
      scope: "project",
      projectKey: "ThomasMcFarlane/t3-infinity",
      reuseInbox: true,
    });
    assert.ok(counts.issues > issuesBefore403, `scopedFeedCache must be cleared after 403 from ${failingEndpoint}`);
    assert.ok(counts.links > linksBefore403, `projectLinksCache must be cleared after 403 from ${failingEndpoint}`);
  }
});

test("mo-fix20s R2 Opus blockers: desktop pill handles active error skip, first ADR apply, empty questionsLoaded, raw storage comparison, and removed queued uploads", () => {
  const pillSrc = fs.readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");

  assert.match(pillSrc, /const hasActiveErrorOrOutage = Boolean\(loadErrorRef\.current \|\| outageSurfacedRef\.current\);/);
  assert.match(pillSrc, /else if \(qOk && iOk\) \{[\s\S]*?if \(!canSkipQuestions && !canSkipFeed\) \{\s*resetOutageGraceState\(\);\s*setLoadError\(null\);/);
  assert.match(pillSrc, /const isFirstAdrLoad = !adrsLoadedRef\.current;/);
  assert.match(pillSrc, /if \(shouldApplyAdrs && effectiveAttentionStore && typeof effectiveAttentionStore\.applyMessage === "function"\)/);
  assert.match(pillSrc, /if \(!questionsUnchanged \|\| !pillEntryLoaded\)/);
  assert.match(pillSrc, /if \(!questionsUnchanged \|\| !inboxEntryLoaded\)/);
  assert.match(pillSrc, /if \(cached && cached\.raw === raw\)/);
  assert.match(pillSrc, /removedAttachmentLocalIdsRef\.current\.has\(entry\.localId\)/);
});

test("mo-fix20s R2 Blocker 1: live event arriving during a partial refresh still triggers its follow-up refresh", async () => {
  const pillSrc = fs.readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");
  const start = pillSrc.indexOf("if (!firstErr && (!qOk || !iOk)) {");
  const end = pillSrc.indexOf("} else if (firstErr) {", start);
  assert.ok(start > 0 && end > start, "must locate refresh completion branch");
  const branchCode = pillSrc.slice(start, end) + "}";

  const runBranch = (overrides = {}) => {
    const calls = {
      resetOutageGraceState: 0,
      setLoadError: [],
      setStreamError: [],
      refreshData: [],
    };
    const state = {
      firstErr: null,
      qOk: true,
      iOk: true,
      canApplySnapshot: true,
      canSkipQuestions: false,
      canSkipFeed: false,
      outageSurfacedRef: { current: false },
      pendingSseRefreshRef: { current: false },
      streamErrorIsAuthRef: { current: false },
      isMountedRef: { current: true },
      signal: { aborted: false },
      activeChatKeyRef: { current: "chat-1" },
      opChatKey: "chat-1",
      activeScopeKeyRef: { current: "scope-1" },
      opScopeKey: "scope-1",
      seq: 2,
      refreshSeqRef: { current: 2 },
      resetOutageGraceState: () => { calls.resetOutageGraceState += 1; },
      setLoadError: (v) => { calls.setLoadError.push(v); },
      setStreamError: (v) => { calls.setStreamError.push(v); },
      refreshData: (sig) => { calls.refreshData.push(sig); },
      ...overrides,
    };
    const fn = new Function(
      ...Object.keys(state),
      branchCode,
    );
    fn(...Object.values(state));
    return { calls, pendingAfter: state.pendingSseRefreshRef.current };
  };

  // Partial refresh (adrsOnly / questionsOnly: canSkipFeed=true) with an SSE event pending.
  const partialFeed = runBranch({ canSkipFeed: true, pendingSseRefreshRef: { current: true } });
  assert.equal(partialFeed.calls.refreshData.length, 1, "pending SSE event during partial feed-skipped refresh must trigger follow-up refresh");
  assert.equal(partialFeed.calls.resetOutageGraceState, 1, "unsurfaced partial refresh must reset outage grace state");
  assert.deepEqual(partialFeed.calls.setLoadError, [], "partial refresh must not clear loadError");
  assert.equal(partialFeed.pendingAfter, false, "pendingSseRefreshRef must be cleared when follow-up is scheduled");

  // Partial refresh (canSkipQuestions=true) with an SSE event pending.
  const partialQ = runBranch({ canSkipQuestions: true, pendingSseRefreshRef: { current: true } });
  assert.equal(partialQ.calls.refreshData.length, 1, "pending SSE event during partial questions-skipped refresh must trigger follow-up refresh");
  assert.equal(partialQ.calls.resetOutageGraceState, 1, "unsurfaced partial refresh must reset outage grace state");
  assert.deepEqual(partialQ.calls.setLoadError, [], "partial refresh must not clear loadError");

  // Partial refresh while an outage IS surfaced keeps outage grace & loadError until a full refresh.
  const partialSurfaced = runBranch({
    canSkipFeed: true,
    outageSurfacedRef: { current: true },
    pendingSseRefreshRef: { current: true },
  });
  assert.equal(partialSurfaced.calls.refreshData.length, 1, "surfaced partial refresh must still run pending follow-up refresh");
  assert.equal(partialSurfaced.calls.resetOutageGraceState, 0, "surfaced partial refresh must not reset outage grace state");
  assert.deepEqual(partialSurfaced.calls.setLoadError, [], "surfaced partial refresh must keep loadError until full refresh");

  // Full refresh clears outage state and triggers follow-up when pending.
  const full = runBranch({ canSkipQuestions: false, canSkipFeed: false, outageSurfacedRef: { current: true }, pendingSseRefreshRef: { current: true } });
  assert.equal(full.calls.refreshData.length, 1);
  assert.equal(full.calls.resetOutageGraceState, 1);
  assert.deepEqual(full.calls.setLoadError, [null]);
});
