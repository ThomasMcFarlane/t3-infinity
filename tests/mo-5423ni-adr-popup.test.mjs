import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  MAX_ADR_CONTENT_BYTES,
  createMomentoApiClient,
  filterAdrsByScope,
  isAdrRefreshEvent,
  normalizeAdrDetail,
  normalizeAdrSummary,
  validateAdrDecisionPayload,
} from "../src/momento-api-client.mjs";
import {
  getPillCopy,
  NativeBottomPill,
  renderAdrIcon,
  renderReadyForTestIcon,
  selectDefaultPillTab,
} from "../src/native-bottom-pill.mjs";
import { requestOpenPillItem } from "../src/transcript-cards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function makeMiniReact() {
  const state = [];
  const refs = [];
  const memos = [];
  const effects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;

  const depsEqual = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  };

  const React = {
    Fragment: Symbol("Fragment"),
    useState(init) {
      const i = stateIdx++;
      if (!(i in state)) state[i] = typeof init === "function" ? init() : init;
      return [
        state[i],
        (next) => {
          state[i] = typeof next === "function" ? next(state[i]) : next;
        },
      ];
    },
    useRef(init) {
      const i = refIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useMemo(fn, deps) {
      const i = memoIdx++;
      const prev = memos[i];
      if (prev && depsEqual(prev.deps, deps)) return prev.value;
      const value = fn();
      memos[i] = { value, deps };
      return value;
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      if (!prev || !depsEqual(prev.deps, deps)) {
        effects[i] = { fn, deps, pending: true };
      }
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };

  return {
    React,
    reset() {
      stateIdx = 0;
      refIdx = 0;
      memoIdx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const e of effects) {
        if (e?.pending) {
          e.pending = false;
          e.fn();
        }
      }
    },
  };
}

function miniJsx(type, props = {}, key) {
  return { type, props, key };
}

function walkTree(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, predicate, out);
    return out;
  }
  if (typeof node === "object") {
    if (predicate(node)) out.push(node);
    if (node.props?.children) walkTree(node.props.children, predicate, out);
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && node.props?.children) return textOf(node.props.children);
  return "";
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function makeMockAdr(overrides = {}) {
  return {
    id: "moadr-0048",
    project: "DynacomSolutions/momento",
    issue_id: "mo-0o66q4",
    adr_number: 48,
    title: "Bottom Pill ADR Contract",
    status: "proposed",
    revision: 2,
    summary: "Expose ADR REST + SSE endpoints under TokenScope::Widget.",
    source: { path: "docs/adr/0048.md" },
    implementation_status: "in_progress",
    implementation_progress: 65,
    implementation_notes: "REST live, UI in review.",
    supersedes: ["moadr-0041"],
    superseded_by: null,
    conflicts_with: [{ adr_id: "moadr-0039", reason: "Overlaps pill tab ordering" }],
    body_markdown: "# ADR-48\n\nInitial **markdown** body.",
    body_sha256: "abc123",
    size_bytes: 34,
    inline_comments: [{ id: "ic-1", quote: "Initial", comment: "Clarify scope" }],
    created_at: "2026-12-30T10:00:00Z",
    updated_at: "2026-12-31T08:00:00Z",
    ...overrides,
  };
}

test("mo-5423ni: Ready-for-Test uses Beaker icon and ADR uses Option B Scroll & Seal icon", () => {
  const rft = renderReadyForTestIcon(miniJsx, "rft");
  assert.equal(rft.props["data-t3-rft-glyph"], "beaker");
  assert.match(rft.props.className, /c-green/);
  assert.equal(rft.props.fill, "none");

  const adr = renderAdrIcon(miniJsx, "adr");
  assert.equal(adr.props["data-t3-adr-glyph"], "scroll-seal");
  assert.match(adr.props.className, /c-purple/);
  assert.equal(adr.props.fill, "none");
  assert.ok(adr.props.children.some((c) => c.type === "circle" && c.props.cx === "17" && c.props.cy === "17"));
});

test("mo-5423ni: Momento client listAdrs falls back gracefully on 404 and 501 without error", async () => {
  for (const status of [404, 501]) {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-widget", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      fetchImpl: async () => new Response(JSON.stringify({ error: "not found" }), { status }),
    });
    const res = await client.listAdrs({ project: "DynacomSolutions/momento" });
    assert.deepEqual(res.adrs, []);
    assert.equal(res.unsupported, true);
    assert.equal(res.next_cursor, null);
    assert.equal(res.counts_by_status.proposed, 0);
  }
});

test("mo-5423ni: Momento client getAdr, decideAdr, and patchAdr enforce Idempotency-Key and request_changes validation", async () => {
  const seen = [];
  const sample = makeMockAdr();
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-widget", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init = {}) => {
      seen.push({ url: String(url), method: init.method ?? "GET", headers: init.headers, body: init.body });
      if (String(url).endsWith("/decision")) {
        return new Response(JSON.stringify({ ...sample, status: "approved", revision: 3 }), { status: 200 });
      }
      return new Response(JSON.stringify(sample), { status: 200 });
    },
  });

  const detail = await client.getAdr("moadr-0048");
  assert.equal(detail.id, "moadr-0048");
  assert.equal(detail.body_markdown, sample.body_markdown);
  assert.equal(detail.inline_comments.length, 1);

  await assert.rejects(
    () => client.decideAdr("moadr-0048", { decision: "request_changes" }),
    (err) => err.code === "ADR_COMMENT_REQUIRED",
  );

  const reqChangesValid = validateAdrDecisionPayload({
    decision: "request_changes",
    inline_comments: [{ id: "c1", quote: "body", comment: "Tighten wording" }],
  });
  assert.equal(reqChangesValid.valid, true);

  await client.decideAdr("moadr-0048", {
    decision: "approve",
    comment: "Looks good",
    expected_revision: 2,
  });
  const decisionCall = seen.find((s) => s.url.endsWith("/api/v1/adrs/moadr-0048/decision"));
  assert.ok(decisionCall, "must POST to /api/v1/adrs/{id}/decision");
  assert.equal(decisionCall.method, "POST");
  assert.ok(decisionCall.headers["Idempotency-Key"] || decisionCall.headers["idempotency-key"], "must send Idempotency-Key");

  await client.patchAdr("moadr-0048", {
    body_markdown: "# ADR-48\n\nUpdated body.",
    expected_revision: 2,
  });
  const patchCall = seen.find((s) => s.method === "PATCH");
  assert.ok(patchCall, "must PATCH /api/v1/adrs/{id}");
  assert.ok(patchCall.headers["Idempotency-Key"] || patchCall.headers["idempotency-key"], "must send Idempotency-Key");
});

test("mo-5423ni: ADR refresh event helper and scope filter work accurately", () => {
  assert.equal(isAdrRefreshEvent({ type: "adr.created" }), true);
  assert.equal(isAdrRefreshEvent(null, "adr.decided"), true);
  assert.equal(isAdrRefreshEvent({ type: "question.created" }), false);

  const adrs = [
    normalizeAdrSummary(makeMockAdr({ id: "moadr-1", project: "org/alpha", status: "proposed" })),
    normalizeAdrSummary(makeMockAdr({ id: "moadr-2", project: "org/beta", status: "approved" })),
  ];
  assert.equal(filterAdrsByScope(adrs, { scope: "project", projectKey: "org/alpha" }).length, 1);
  assert.equal(filterAdrsByScope(adrs, { scope: "project", projectKey: "org/alpha" })[0].id, "moadr-1");
  assert.equal(filterAdrsByScope(adrs, { scope: "inbox", inboxProjectFilter: new Set(["org/alpha"]) }).length, 1);
  assert.equal(normalizeAdrDetail(makeMockAdr({ id: "moadr-d" })).body_sha256, "abc123");
});

test("mo-5423ni: Desktop bottom pill renders 4 separate buckets (icon + count only), enforces Owner UI Steer (no ADR icon on list rows), and follows list-first rule", () => {
  const prevDoc = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = {
    body: { nodeName: "BODY" },
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const host = makeMiniReact();
    const initialQuestions = [
      { id: "rft-1", kind: "sign_off", title: "RFT 1", status: "open", prompts: [{ id: "p1", prompt: "Check" }] },
      { id: "q-1", kind: "question", title: "Q 1", status: "open", prompts: [{ id: "p2", prompt: "Answer" }] },
      { id: "ap-1", kind: "approval", title: "AP 1", status: "open", approval: { action: "shell", title: "AP 1" }, prompts: [{ id: "p3", prompt: "Approve" }] },
    ];
    const initialAdrs = [makeMockAdr({ id: "moadr-0048", status: "proposed" })];

    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.example.test",
        context: { scope: "inbox" },
        initialQuestions,
        initialAdrs,
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    const getTabBtn = (tree, tab) => walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === tab)[0];
    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });

    let tree = render();
    const rftBtn = getTabBtn(tree, "ready_for_test");
    const qBtn = getTabBtn(tree, "input");
    const apBtn = getTabBtn(tree, "approval");
    const adrBtn = getTabBtn(tree, "adr");

    assert.ok(rftBtn && qBtn && apBtn && adrBtn, "All 4 buckets must render");
    assert.equal(textOf(rftBtn), "1");
    assert.equal(textOf(qBtn), "1");
    assert.equal(textOf(apBtn), "1");
    assert.equal(textOf(adrBtn), "1", "ADR pill bucket must show count ONLY, never 'ADR' text label");
    assert.doesNotMatch(textOf(adrBtn), /ADR/i);
    assert.equal(walkTree(rftBtn, (n) => n.props?.["data-t3-rft-glyph"] === "beaker").length, 1);
    assert.equal(walkTree(adrBtn, (n) => n.props?.["data-t3-adr-glyph"] === "scroll-seal").length, 1);

    // Universal list-first rule: even with 1 ADR, clicking ADR tab opens list view first.
    click(adrBtn);
    tree = render();
    const adrList = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-list"] === "true")[0];
    assert.ok(adrList, "Clicking ADR tab with 1 item must open list view first");
    const adrRows = walkTree(adrList, (n) => Boolean(n.props?.["data-t3-pill-adr-row"]));
    assert.equal(adrRows.length, 1);

    // Owner UI Steer: ADR icon in pop-up header ONLY, never repeated on individual ADR list rows.
    const adrHeader = walkTree(tree, (n) => n.props?.className?.includes?.("t3-np-inbox-filter-title") || n.props?.["data-t3-pill-tab-head"] === "adr")[0];
    assert.ok(adrHeader);
    assert.equal(walkTree(adrHeader, (n) => n.props?.["data-t3-adr-glyph"] === "scroll-seal").length, 1, "Header must show ADR scroll-seal icon");
    assert.equal(walkTree(adrRows[0], (n) => n.props?.["data-t3-adr-glyph"] === "scroll-seal").length, 0, "ADR list row must NOT repeat ADR type icon");

    // Open detail view and verify standardized buttons + rich metadata + Back control.
    click(adrRows[0]);
    tree = render();
    assert.ok(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-detail"] === "moadr-0048").length === 1);
    const backBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-back"] === "true")[0];
    assert.ok(backBtn);
    assert.match(textOf(backBtn), /All \(1\)/);

    const actionBtns = walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-adr-action"]));
    const approveBtn = actionBtns.find((b) => b.props["data-t3-pill-adr-action"] === "approve");
    const reqChangesBtn = actionBtns.find((b) => b.props["data-t3-pill-adr-action"] === "request_changes");
    const rejectBtn = actionBtns.find((b) => b.props["data-t3-pill-adr-action"] === "reject");
    assert.equal(approveBtn.props.className, "ast-btn is-primary");
    assert.equal(reqChangesBtn.props.className, "ast-btn");
    assert.equal(rejectBtn.props.className, "ast-btn is-ghost");

    const conflictsBox = walkTree(tree, (n) => n.props?.className === "mo-adr-conflicts")[0];
    assert.ok(conflictsBox, "Conflicts warning box must render");
    assert.match(textOf(conflictsBox), /moadr-0039/);

    // Clicking Back returns to list view.
    click(backBtn);
    tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-list"] === "true").length, 1);

    // Switching tab resets expanded ADR selection.
    click(walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-adr-row"]))[0]);
    tree = render();
    assert.equal(walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-adr-detail"])).length, 1);
    click(getTabBtn(tree, "input"));
    tree = render();
    click(getTabBtn(tree, "adr"));
    tree = render();
    assert.equal(walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-adr-list"])).length, 1, "Switching tabs must reset ADR detail back to list");
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocalStorage;
    globalThis.window = prevWindow;
  }
});

test("mo-5423ni: selectDefaultPillTab includes adrCount and respects unfiltered counts", () => {
  assert.equal(selectDefaultPillTab({ readyForTestCount: 0, questionCount: 0, approvalCount: 0, adrCount: 2 }), "adr");
  assert.equal(selectDefaultPillTab({ readyForTestCount: 1, questionCount: 0, approvalCount: 0, adrCount: 2 }), "adr");
  assert.equal(selectDefaultPillTab({ readyForTestCount: 1, questionCount: 0, approvalCount: 1, adrCount: 2 }), "approval");
});

test("mo-5423ni: en-GB and th ADR copy is complete and CSS bans thick left accent borders", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  for (const key of [
    "tabAdrs",
    "adrEmpty",
    "adrApprove",
    "adrRequestChanges",
    "adrReject",
    "adrSaveEdit",
    "adrConflictsTitle",
    "adrCommentRequired",
    "adrStatusProposed",
    "adrImplInProgress",
  ]) {
    assert.ok(en[key] && en[key].length > 0, `en-GB missing ${key}`);
    assert.ok(th[key] && th[key].length > 0, `th missing ${key}`);
    assert.notEqual(en[key], th[key], `th must differ from en-GB for ${key}`);
  }

  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(css, /--ast-purple:/);
  assert.match(css, /\.mo-adr-icon/);
  assert.match(css, /\.mo-adr-conflicts/);
  assert.doesNotMatch(css, /border-left:\s*[34]px\s+solid/);
});

test("mo-5423ni R1: filterAdrsByScope returns empty array when non-inbox thread has no project", () => {
  const adrs = [
    normalizeAdrSummary({ id: "adr-1", project: "dynacom/alpha", status: "proposed", title: "Alpha" }),
    normalizeAdrSummary({ id: "adr-2", project: "dynacom/beta", status: "proposed", title: "Beta" }),
  ];
  assert.deepEqual(filterAdrsByScope(adrs, { scope: "thread", projectKey: null }), []);
  assert.deepEqual(filterAdrsByScope(adrs, { scope: "project", projectKey: "" }), []);
  assert.equal(filterAdrsByScope(adrs, { scope: "inbox" }).length, 2);
});

test("mo-5423ni R1: MAX_ADR_CONTENT_BYTES allows 128 KiB and rejects larger edits", () => {
  assert.equal(MAX_ADR_CONTENT_BYTES, 131072);
  const okBody = "a".repeat(MAX_ADR_CONTENT_BYTES);
  const tooBigBody = "a".repeat(MAX_ADR_CONTENT_BYTES + 1);
  assert.equal(validateAdrDecisionPayload({ decision: "approve", edited_markdown: okBody }).valid, true);
  const bad = validateAdrDecisionPayload({ decision: "approve", edited_markdown: tooBigBody });
  assert.equal(bad.valid, false);
  assert.equal(bad.code, "MARKDOWN_REVIEW_CONTENT_TOO_LARGE");
});

test("mo-5423ni R1: Desktop loading gate disables decisions until body loads, hides buttons on non-proposed ADRs, and keeps linked-ADR error visible", async () => {
  const prevDoc = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = {
    body: { nodeName: "BODY" },
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const host = makeMiniReact();
    let getAdrReject = null;
    const mockClient = {
      listAdrs: async () => ({
        adrs: [
          {
            id: "moadr-summary-only",
            project: "ThomasMcFarlane/t3-infinity",
            adr_number: "0099",
            title: "Summary only ADR",
            status: "proposed",
            revision: 1,
            summary: "Short summary",
            supersedes: ["moadr-missing"],
          },
        ],
      }),
      getAdr: (id) => {
        if (id === "moadr-missing") {
          return Promise.reject(new Error("ADR not found"));
        }
        return new Promise((_resolve, reject) => {
          getAdrReject = reject;
        });
      },
      decideAdr: async () => { throw new Error("Must not decide while loading"); },
    };

    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.example.test",
        context: { scope: "inbox" },
        apiClient: mockClient,
        disableLiveUpdates: true,
        initialQuestions: [],
        initialAdrs: [
          {
            id: "moadr-summary-only",
            project: "ThomasMcFarlane/t3-infinity",
            adr_number: "0099",
            title: "Summary only ADR",
            status: "proposed",
            revision: 1,
            summary: "Short summary",
            supersedes: ["moadr-missing"],
          },
          {
            id: "moadr-approved",
            project: "ThomasMcFarlane/t3-infinity",
            adr_number: "0050",
            title: "Already approved",
            status: "approved",
            revision: 2,
            body_markdown: "# Approved body",
          },
        ],
      });
      host.flush();
      return tree;
    };

    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });

    let tree = render();
    const adrTabBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0];
    click(adrTabBtn);
    tree = render();
    const adrRow = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "moadr-summary-only")[0];
    assert.ok(adrRow);
    click(adrRow);
    tree = render();

    // Decision buttons MUST be disabled while body_markdown has not loaded.
    const approveBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "approve")[0];
    const reqChangesBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "request_changes")[0];
    const rejectBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "reject")[0];
    assert.equal(approveBtn.props.disabled, true, "Approve must be disabled before ADR body loads");
    assert.equal(reqChangesBtn.props.disabled, true, "Request changes must be disabled before ADR body loads");
    assert.equal(rejectBtn.props.disabled, true, "Reject must be disabled before ADR body loads");

    // Clicking a linked ADR that is not in the list and fails to fetch keeps an inline error visible.
    const refBtn = walkTree(tree, (n) => n.props?.className === "mo-adr-ref-btn")[0];
    assert.ok(refBtn);
    click(refBtn);
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    const detailHead = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-detail"] === "moadr-missing")[0];
    assert.ok(detailHead, "Must stay on linked ADR error view instead of silently dropping to list");
    const errBox = walkTree(tree, (n) => n.props?.className === "mo-adr-error")[0];
    assert.ok(errBox, "Must render inline error for failed linked ADR fetch");
    assert.match(textOf(errBox), /ADR not found/);

    if (getAdrReject) getAdrReject(new Error("cleanup"));

    // Verify source guards for R1 fixes: non-proposed hides buttons, after.adr_id, resolveProjectIconUrl, stalled listAdrs decoupled, en-GB+th error copy.
    const pillSrc = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
    assert.match(pillSrc, /void adrsPromise;\s*\[qResult, iResult\] = await Promise\.allSettled\(\[applyQuestions, feedPromise\]\);/);
    assert.match(pillSrc, /evt\?\.after\?\.adr_id/);
    assert.match(pillSrc, /const adrProjIcon = resolveProjectIconUrl\(adr\.project\);/);
    assert.match(pillSrc, /for \(const a of \(Array\.isArray\(rawAdrs\) \? rawAdrs : EMPTY_LIST\)\) collectProject\(a\?\.project \?\? a\?\.project_key\);/);
    assert.match(pillSrc, /isProposed \? jsx\("div", \{\s*className: "ast-foot mo-adr-actions"/);
    assert.match(pillSrc, /adrEditSaveError:/);
    assert.match(pillSrc, /adrDecisionError:/);
    assert.match(pillSrc, /adrEditUnavailable:/);
    assert.match(pillSrc, /adrDecisionUnavailable:/);
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocalStorage;
    globalThis.window = prevWindow;
  }
});

function withDomEnv(fn) {
  const prevDoc = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = {
    body: { nodeName: "BODY" },
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };
  return Promise.resolve()
    .then(() => fn({ storage }))
    .finally(() => {
      globalThis.document = prevDoc;
      globalThis.localStorage = prevLocalStorage;
      globalThis.window = prevWindow;
    });
}

test("mo-5423ni R2 B1+B3: Desktop ADR edit modal stays open across effect flushes and allows 100 KiB edits", async () => {
  await withDomEnv(() => {
    const host = makeMiniReact();
    const bigBody = "# ADR-48\n\n" + "x".repeat(100_000);
    assert.ok(Buffer.byteLength(bigBody, "utf8") > 65_536);
    assert.ok(Buffer.byteLength(bigBody, "utf8") < MAX_ADR_CONTENT_BYTES);

    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.example.test",
        context: { scope: "inbox" },
        initialQuestions: [],
        initialAdrs: [makeMockAdr({ id: "moadr-big", body_markdown: bigBody })],
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });
    let tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0]);
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "moadr-big")[0]);
    tree = render();

    const editBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-mdr-edit"] === "true")[0]
      ?? walkTree(tree, (n) => n.type === "button" && textOf(n).trim() === "Edit")[0];
    assert.ok(editBtn, "Edit button must render for proposed ADR");
    click(editBtn);

    // Multiple render + flush cycles must NOT close the ADR edit modal (B1).
    tree = render();
    tree = render();
    const modal = walkTree(tree, (n) => n.props?.["data-t3-pill-mdr-modal"] === "true")[0];
    assert.ok(modal, "ADR edit modal must remain open across effect flushes");

    // Edit a 100 KiB ADR and verify Done is enabled with no size error (B3).
    const textarea = walkTree(modal, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true")[0];
    assert.ok(textarea, "ADR edit modal textarea must render");
    textarea.props.onChange({ target: { value: `${bigBody}\n\nAppended line.` } });
    tree = render();

    const modalAfter = walkTree(tree, (n) => n.props?.["data-t3-pill-mdr-modal"] === "true")[0];
    assert.ok(modalAfter, "ADR edit modal must stay open after editing");
    assert.equal(walkTree(modalAfter, (n) => n.props?.["data-t3-pill-mdr-size-error"] === "true").length, 0, "100 KiB ADR must not trigger 64 KiB size error");
    const doneBtn = walkTree(modalAfter, (n) => n.props?.["data-t3-pill-mdr-edit-done"] === "true")[0];
    assert.ok(doneBtn, "Done button must render");
    assert.equal(doneBtn.props.disabled, false, "Done button must be enabled for 100 KiB ADR");
  });
});

test("mo-5423ni R2 B2: editing rev 2 -> 409 -> refetch rev 3 discards stale rev 2 draft and never submits stale text with expected_revision 3", async () => {
  await withDomEnv(async () => {
    const host = makeMiniReact();
    const decideCalls = [];
    const rev2 = makeMockAdr({ id: "moadr-conflict", revision: 2, body_markdown: "# Rev 2 body" });
    const rev3 = makeMockAdr({ id: "moadr-conflict", revision: 3, body_markdown: "# Rev 3 remote body", inline_comments: [{ id: "ic-r3", quote: "Rev 3", comment: "Remote note" }] });
    let patchCount = 0;

    const mockClient = {
      getAdr: async () => rev3,
      patchAdr: async () => {
        patchCount += 1;
        const err = new Error("Revision conflict");
        err.status = 409;
        throw err;
      },
      decideAdr: async (id, payload) => {
        decideCalls.push({ id, payload });
        return { ...rev3, status: "approved" };
      },
    };

    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.example.test",
        context: { scope: "inbox" },
        apiClient: mockClient,
        initialQuestions: [],
        initialAdrs: [rev2],
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });
    let tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0]);
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "moadr-conflict")[0]);
    tree = render();

    // Edit rev 2 body.
    const editBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-mdr-edit"] === "true")[0]
      ?? walkTree(tree, (n) => n.type === "button" && textOf(n).trim() === "Edit")[0];
    click(editBtn);
    tree = render();
    const textarea = walkTree(tree, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true")[0];
    textarea.props.onChange({ target: { value: "# STALE rev 2 edit" } });
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-mdr-edit-done"] === "true")[0]);
    tree = render();

    // Click Save edit -> receives 409 -> triggers refetch of rev 3.
    const saveBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "save-edit")[0];
    assert.ok(saveBtn, "Save edit button must appear for modified draft");
    click(saveBtn);
    await new Promise((r) => setTimeout(r, 30));
    tree = render();

    assert.equal(patchCount, 1);
    const notice = walkTree(tree, (n) => n.props?.className === "mo-adr-notice")[0];
    assert.ok(notice, "Must show remote update notice after 409 refetch to newer revision");
    assert.match(textOf(notice), /updated remotely/i);

    // Save edit button must disappear because stale rev 2 draft was discarded.
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "save-edit").length, 0, "Stale draft must be reset after rev 3 refetch");

    // Clicking Approve must submit expected_revision 3 WITHOUT stale rev 2 edited_markdown.
    const approveBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "approve")[0];
    assert.ok(approveBtn);
    click(approveBtn);
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(decideCalls.length, 1);
    assert.equal(decideCalls[0].payload.expected_revision, 3);
    assert.equal(decideCalls[0].payload.edited_markdown, undefined, "Must NEVER send stale rev 2 text with expected_revision 3");
    assert.deepEqual(decideCalls[0].payload.inline_comments, rev3.inline_comments);
  });
});

test("mo-5423ni R2 B4: opening a question via direct-open resets expandedAdrId and preserves list-first rule", async () => {
  await withDomEnv(() => {
    const host = makeMiniReact();
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.example.test",
        context: { scope: "inbox" },
        initialQuestions: [
          { id: "q-open-1", kind: "question", title: "Q1", status: "open", prompts: [{ id: "p1", prompt: "Pick one" }] },
        ],
        initialAdrs: [makeMockAdr({ id: "moadr-listfirst" })],
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });
    let tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0]);
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "moadr-listfirst")[0]);
    tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-detail"] === "moadr-listfirst").length, 1);

    // Direct-open a question -> must clear expandedAdrId.
    requestOpenPillItem({ kind: "question", questionId: "q-open-1", allowInboxMatch: true });
    tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-detail"] === "moadr-listfirst").length, 0);

    // Returning to ADR tab must render the list view, not the previously expanded ADR.
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0]);
    tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-list"] === "true").length, 1, "ADR tab must open list view after expandedAdrId was reset");
  });
});

test("mo-5423ni R2 401 auth loss clears rawAdrs and adrDetailById, and ADR tab renders filtered empty state", async () => {
  await withDomEnv(async () => {
    const host = makeMiniReact();
    const mockClient = {
      startLiveUpdates: () => () => {},
      listQuestions: async () => {
        const err = new Error("Unauthorized");
        err.status = 401;
        throw err;
      },
      listIssues: async () => ({ issues: [], waitingTasks: [] }),
      listAdrs: async () => ({ adrs: [makeMockAdr({ id: "moadr-401" })] }),
    };

    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.example.test",
        context: { scope: "inbox" },
        apiClient: mockClient,
        initialQuestions: [],
        initialAdrs: [makeMockAdr({ id: "moadr-401", project: "org/alpha" })],
        disableLiveUpdates: false,
      });
      host.flush();
      return tree;
    };

    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });
    let tree = render();
    // Wait for initial live refresh to return 401.
    await new Promise((r) => setTimeout(r, 40));
    tree = render();

    // Open ADR tab: should be empty because 401 cleared rawAdrs and adrDetailById.
    const adrTabBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0];
    if (adrTabBtn) {
      click(adrTabBtn);
      tree = render();
    }
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "moadr-401").length, 0, "401 must clear rawAdrs");
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-detail"] === "moadr-401").length, 0, "401 must clear expandedAdrId/adrDetailById");
  });

  // Also verify filtered empty state with clear-filter button (Item 7).
  const pillSrc = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(pillSrc, /inboxFilterStrings\.emptyAdrsFiltered/);
  assert.match(pillSrc, /"data-t3-pill-empty-state": "adr"/);
});
