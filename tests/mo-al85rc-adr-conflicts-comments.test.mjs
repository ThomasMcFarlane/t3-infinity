import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createMomentoApiClient,
  formatAdrConflictLabel,
  isAdrRefreshEvent,
  normalizeAdrComment,
  normalizeAdrConflictDetail,
  normalizeAdrConflicts,
  normalizeAdrDetail,
  normalizeAdrSummary,
} from "../src/momento-api-client.mjs";

import {
  getPillCopy,
  NativeBottomPill,
  renderQuestionMarkdown,
  safeQuestionLinkHref,
} from "../src/native-bottom-pill.mjs";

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
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (typeof node === "object" && node.props?.children) return textOf(node.props.children);
  return "";
}

async function withDomEnv(fn) {
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLocal = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.document = {
    documentElement: { lang: "en-GB", clientWidth: 1280, clientHeight: 800 },
    body: { appendChild() {}, removeChild() {} },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
  };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: globalThis.localStorage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    navigator: { language: "en-GB" },
    location: { origin: "https://t3.example.test", href: "https://t3.example.test/" },
  };
  try {
    return await fn();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocal;
  }
}

function makeJsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeClientWithRoutes(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = String(init.method || "GET").toUpperCase();
    const key = `${method} ${parsed.pathname}${parsed.search}`;
    calls.push({ url: String(url), path: `${parsed.pathname}${parsed.search}`, method, headers: init.headers || {}, body: init.body });
    if (parsed.pathname === "/api/v1/widget/tailscale-token") {
      return makeJsonResponse(200, { token: "tok-test", expires_in: 3600 });
    }
    const handler = routes[key] ?? routes[`${method} ${parsed.pathname}`];
    if (handler) {
      return typeof handler === "function" ? handler(parsed, init) : handler();
    }
    return makeJsonResponse(404, { error: "not found" });
  };
  const client = createMomentoApiClient({
    origin: "https://momento.example.com",
    fetchImpl,
    tokenExchangeImpl: async () => ({
      token: "tok-test",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
  });
  return { client, calls };
}

test("normalizeAdrConflictDetail handles structured and string entries", () => {
  assert.deepEqual(normalizeAdrConflictDetail("moadr-abc12345"), {
    adr_id: "moadr-abc12345",
    adr_number: null,
    title: "",
    status: null,
    project: "",
    reason: "",
  });
  assert.deepEqual(
    normalizeAdrConflictDetail({
      adr_id: "moadr-abc12345",
      adr_number: 67,
      title: "0067. Single-writer WAL coordination",
      status: "APPROVED",
      project: "DynacomSolutions/HoardDB",
      reason: "Both ADRs define competing write-lock ownership.",
    }),
    {
      adr_id: "moadr-abc12345",
      adr_number: 67,
      title: "0067. Single-writer WAL coordination",
      status: "approved",
      project: "DynacomSolutions/HoardDB",
      reason: "Both ADRs define competing write-lock ownership.",
    },
  );
  assert.equal(normalizeAdrConflictDetail(null), null);
  assert.equal(normalizeAdrConflictDetail(""), null);
  assert.equal(normalizeAdrConflictDetail({}), null);
});

test("formatAdrConflictLabel avoids duplicating ADR number prefix", () => {
  assert.equal(
    formatAdrConflictLabel({
      adr_id: "moadr-1",
      adr_number: 67,
      title: "0067. Single-writer WAL coordination",
    }),
    "0067. Single-writer WAL coordination",
  );
  assert.equal(
    formatAdrConflictLabel({
      adr_id: "moadr-2",
      adr_number: 67,
      title: "Single-writer WAL coordination",
    }),
    "ADR 0067 — Single-writer WAL coordination",
  );
  assert.equal(
    formatAdrConflictLabel({ adr_id: "moadr-3", adr_number: 12, title: "" }),
    "ADR 0012",
  );
  assert.equal(
    formatAdrConflictLabel({ adr_id: "moadr-4", adr_number: null, title: "" }),
    "moadr-4",
  );
});

test("normalizeAdrConflicts prefers conflict_details and flags cross-project targets", () => {
  const enriched = normalizeAdrConflicts({
    project: "DynacomSolutions/Momento",
    conflicts_with: [{ adr_id: "moadr-old", reason: "Legacy reason" }],
    conflict_details: [
      {
        adr_id: "moadr-cross",
        adr_number: 67,
        title: "0067. Single-writer WAL coordination",
        status: "approved",
        project: "DynacomSolutions/HoardDB",
        reason: "Both ADRs define competing write-lock ownership.",
      },
      {
        adr_id: "moadr-same",
        adr_number: 42,
        title: "Event stream ordering",
        status: "proposed",
        project: "DynacomSolutions/Momento",
        reason: "Overlapping ordering guarantee.",
      },
    ],
  });
  assert.equal(enriched.length, 2);
  assert.equal(enriched[0].adr_id, "moadr-cross");
  assert.equal(enriched[0].cross_project, true);
  assert.equal(enriched[0].label, "0067. Single-writer WAL coordination");
  assert.equal(enriched[1].adr_id, "moadr-same");
  assert.equal(enriched[1].cross_project, false);
  assert.equal(enriched[1].label, "ADR 0042 — Event stream ordering");

  const fallback = normalizeAdrConflicts({
    project: "DynacomSolutions/Momento",
    conflict_details: [],
    conflicts_with: [{ adr_id: "moadr-legacy", reason: "Competing lock policy." }],
  });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].adr_id, "moadr-legacy");
  assert.equal(fallback[0].label, "moadr-legacy");
  assert.equal(fallback[0].reason, "Competing lock policy.");

  assert.deepEqual(normalizeAdrConflicts(null), []);
  assert.deepEqual(normalizeAdrConflicts({}), []);
});

test("normalizeAdrSummary and normalizeAdrDetail preserve conflict_details, comments, and comment_count", () => {
  const detail = normalizeAdrDetail({
    id: "moadr-123",
    project: "ThomasMcFarlane/t3-infinity",
    title: "ADR detail test",
    status: "proposed",
    revision: 2,
    body_markdown: "# Hello",
    conflict_details: [
      {
        adr_id: "moadr-67",
        adr_number: 67,
        title: "0067. Single-writer WAL coordination",
        status: "approved",
        project: "DynacomSolutions/HoardDB",
        reason: "Lock ownership mismatch.",
      },
    ],
    comments: [
      {
        id: 1,
        adr_id: "moadr-123",
        author: "Thomas",
        author_kind: "human",
        author_is_human: true,
        kind: "question",
        reply_to: null,
        body: "Why not reuse the existing lease lock?",
        created_at: "2027-01-01T12:00:00Z",
      },
    ],
  });
  assert.equal(detail.conflict_details.length, 1);
  assert.equal(detail.comments.length, 1);
  assert.equal(detail.comment_count, 1);
  assert.equal(detail.comments[0].author_is_human, true);
  assert.equal(detail.comments[0].kind, "question");

  const summary = normalizeAdrSummary({
    id: "moadr-123",
    comment_count: 5,
    conflict_details: [{ adr_id: "moadr-67", reason: "Mismatch" }],
  });
  assert.equal(summary.comment_count, 5);
  assert.equal(summary.conflict_details.length, 1);
});

test("normalizeAdrComment validates malformed inputs", () => {
  assert.equal(normalizeAdrComment(null), null);
  assert.equal(normalizeAdrComment({}), null);
  const c = normalizeAdrComment({
    id: 42,
    adr_id: "moadr-1",
    author: "Agent",
    author_is_human: false,
    kind: "reply",
    reply_to: 41,
    body: "Because leases expire on network partition.",
    created_at: "2027-01-01T12:05:00Z",
  });
  assert.equal(c.id, 42);
  assert.equal(c.reply_to, 41);
  assert.equal(c.author_kind, "agent");
});

test("listAdrComments and addAdrComment use encoded URLs and Idempotency-Key", async () => {
  const { client, calls } = makeClientWithRoutes({
    "GET /api/v1/adrs/moadr%2F123/comments?limit=25&cursor=cur-1": () => makeJsonResponse(200, {
      comments: [
        {
          id: 1,
          adr_id: "moadr/123",
          author: "Thomas",
          author_kind: "human",
          author_is_human: true,
          kind: "question",
          reply_to: null,
          body: "How is failover handled?",
          created_at: "2027-01-01T12:00:00Z",
        },
      ],
      next_cursor: "cur-2",
    }),
    "POST /api/v1/adrs/moadr%2F123/comments": () => makeJsonResponse(201, {
      comment: {
        id: 2,
        adr_id: "moadr/123",
        author: "Thomas",
        author_kind: "human",
        author_is_human: true,
        kind: "question",
        reply_to: null,
        body: "Is this backwards compatible?",
        created_at: "2027-01-01T12:10:00Z",
      },
    }),
  });

  const listRes = await client.listAdrComments("moadr/123", { limit: 25, cursor: "cur-1" });
  assert.equal(listRes.comments.length, 1);
  assert.equal(listRes.next_cursor, "cur-2");

  const addRes = await client.addAdrComment("moadr/123", {
    body: "Is this backwards compatible?",
    kind: "question",
  });
  assert.equal(addRes.comment.id, 2);
  assert.equal(addRes.comment.kind, "question");

  const postCall = calls.find((c) => c.method === "POST");
  assert.ok(postCall);
  assert.equal(postCall.path, "/api/v1/adrs/moadr%2F123/comments");
  const idempotencyKey = postCall.headers["Idempotency-Key"] ?? postCall.headers["idempotency-key"];
  assert.ok(typeof idempotencyKey === "string" && idempotencyKey.startsWith("adr-comment-moadr/123-"));
  const sentBody = JSON.parse(postCall.body);
  assert.deepEqual(sentBody, { body: "Is this backwards compatible?", kind: "question" });

  await assert.rejects(() => client.addAdrComment("moadr/123", { body: "   " }), { code: "ADR_COMMENT_REQUIRED" });
  await assert.rejects(() => client.listAdrComments(""), /ADR ID is required/);
});

test("isAdrRefreshEvent matches adr.comment_added", () => {
  assert.equal(isAdrRefreshEvent({ kind: "adr.comment_added" }), true);
  assert.equal(isAdrRefreshEvent(null, "adr.comment_added"), true);
});

test("Desktop/Web pill and Mobile AdrDetail wire conflicts, Q&A, and SSE without thick left borders", () => {
  const pillSrc = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  const pillCss = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  const mobileSrc = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/AdrDetail.tsx"),
    "utf8",
  );

  assert.match(pillSrc, /normalizeAdrConflicts\(adr\)/);
  assert.match(pillSrc, /evtType === "adr\.comment_added"/);
  assert.match(pillSrc, /client\.addAdrComment/);
  assert.match(pillSrc, /data-t3-pill-adr-qa/);

  assert.match(pillCss, /\.mo-adr-conflict-item/);
  assert.match(pillCss, /\.mo-adr-qa-item/);
  assert.doesNotMatch(pillCss, /border-left\s*:\s*[34]px\s+solid/);

  // Flattened ADR detail: no bordered box around Q&A section, Q&A comment items, or conflict items,
  // and no double-bordered .mo-adr-comment-input inside .mo-unified-composer.
  const qaBlock = pillCss.match(/\.t3-native-bottom-pill \.mo-adr-qa \{[^}]*\}/)?.[0] ?? "";
  assert.match(qaBlock, /border:\s*0;/);
  assert.match(qaBlock, /background:\s*transparent;/);
  const qaItemBlock = pillCss.match(/\.t3-native-bottom-pill \.mo-adr-qa-item \{[^}]*\}/)?.[0] ?? "";
  assert.match(qaItemBlock, /border:\s*0;/);
  assert.match(qaItemBlock, /background:\s*transparent;/);
  const conflictItemBlock = pillCss.match(/\.t3-native-bottom-pill \.mo-adr-conflict-item \{[^}]*\}/)?.[0] ?? "";
  assert.match(conflictItemBlock, /border:\s*0;/);
  assert.match(conflictItemBlock, /background:\s*transparent;/);
  assert.match(pillCss, /\.t3-native-bottom-pill \.mo-unified-composer \.mo-composer-input \{[^}]*border:\s*0;/);
  assert.doesNotMatch(pillSrc, /inputClassName:\s*"mo-adr-comment-input/);
  assert.doesNotMatch(pillSrc, /inputClassName:\s*"mo-mdr-comment-input"/);
  assert.match(pillSrc, /className:\s*"mo-adr-qa-body",\s*children:\s*renderQuestionMarkdown\(/);
  assert.match(pillSrc, /resolveImageSrc:\s*resolveQuestionImageSrc/);
  assert.match(pillCss, /\.t3-native-bottom-pill \.mo-adr-detail \.mo-mdr \{[^}]*border:\s*0;/);
  assert.match(pillCss, /\.t3-native-bottom-pill \.mo-adr-detail \.mo-mdr-doc \{[^}]*border:\s*0;/);
  assert.match(pillCss, /\.t3-native-bottom-pill \.mo-adr-detail \.mo-mdr-comment \{[^}]*border:\s*0;/);
  assert.match(pillCss, /\.t3-native-bottom-pill \.mo-adr-qa-item\.is-human \.mo-adr-qa-author \{[^}]*color:\s*var\(--ast-blue\);/);

  assert.match(mobileSrc, /normalizeAdrConflicts\(active\)/);
  assert.match(mobileSrc, /subscribeMomentoAdrRefresh\(/);
  assert.match(mobileSrc, /client\.addAdrComment/);
  assert.doesNotMatch(mobileSrc, /borderLeftWidth\s*:\s*[34]/);
  assert.doesNotMatch(pillSrc, /const conflicts = Array\.isArray\(adr\.conflicts_with\)/);
});

test("mo-al85rc Web: pill copy localises relative comment times in en-GB and th", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  assert.equal(en.adrJustNow, "just now");
  assert.equal(en.adrMinutesAgo(5), "5m ago");
  assert.equal(en.adrHoursAgo(2), "2h ago");
  assert.equal(th.adrJustNow, "เมื่อสักครู่");
  assert.equal(th.adrMinutesAgo(5), "5 นาทีที่แล้ว");
  assert.equal(th.adrHoursAgo(2), "2 ชั่วโมงที่แล้ว");
});

test("mo-al85rc Web: renders enriched conflicts, reuses idempotencyKey across Q&A retries, rotates on draft change, and surfaces error/success", async () => {
  await withDomEnv(async () => {
    const host = makeMiniReact();
    const adr = {
      id: "moadr-qa-1",
      adr_number: 88,
      title: "Live Q&A ADR",
      project: "DynacomSolutions/Momento",
      status: "proposed",
      revision: 1,
      body_markdown: "# ADR 88\nBody text.",
      conflict_details: [
        {
          adr_id: "moadr-cross-67",
          adr_number: 67,
          title: "0067. Single-writer WAL coordination",
          status: "approved",
          project: "DynacomSolutions/HoardDB",
          reason: "Competing write-lock ownership.",
        },
      ],
      comments: [],
      comment_count: 0,
    };

    const addCalls = [];
    let shouldFail = true;
    const mockClient = {
      getAdr: async () => adr,
      addAdrComment: async (adrId, body, opts) => {
        addCalls.push({ adrId, body, idempotencyKey: opts?.idempotencyKey });
        if (shouldFail) {
          throw new Error("Temporary network error");
        }
        return {
          comment: {
            id: 101,
            adr_id: adrId,
            author: "Thomas",
            author_kind: "human",
            author_is_human: true,
            kind: body.kind,
            reply_to: null,
            body: body.body,
            created_at: new Date().toISOString(),
          },
        };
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
        initialAdrs: [adr],
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });
    let tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr")[0]);
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "moadr-qa-1")[0]);
    tree = render();

    // Enriched conflict target renders with cross-project badge and reason.
    const conflictItems = walkTree(tree, (n) => typeof n.props?.className === "string" && n.props.className.includes("mo-adr-conflict-item"));
    assert.equal(conflictItems.length, 1);
    const conflictText = textOf(conflictItems[0]);
    assert.match(conflictText, /0067\. Single-writer WAL coordination/);
    assert.match(conflictText, /DynacomSolutions\/HoardDB/);
    assert.match(conflictText, /Competing write-lock ownership\./);

    // First submit fails -> shows error and preserves draft.
    const textarea = walkTree(tree, (n) => n.props?.id === "mo-adr-ask-moadr-qa-1")[0];
    assert.ok(textarea, "Q&A textarea must render");
    textarea.props.onChange({ target: { value: "Why not reuse the lease?" } });
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-ask-submit"] === "true")[0]);
    await new Promise((r) => setTimeout(r, 20));
    tree = render();

    assert.equal(addCalls.length, 1);
    const firstKey = addCalls[0].idempotencyKey;
    assert.ok(typeof firstKey === "string" && firstKey.length > 0);
    const errNodes = walkTree(tree, (n) => n.props?.role === "alert" && /Temporary network error/.test(textOf(n)));
    assert.equal(errNodes.length, 1, "Must display submit error alert");

    // Retry same draft -> reuses exact same idempotencyKey and appends created comment.
    shouldFail = false;
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-ask-submit"] === "true")[0]);
    await new Promise((r) => setTimeout(r, 20));
    tree = render();

    assert.equal(addCalls.length, 2);
    assert.equal(addCalls[1].idempotencyKey, firstKey, "Retry must reuse identical idempotencyKey");
    const commentNodes = walkTree(tree, (n) => n.props?.["data-t3-pill-adr-comment-id"] === "101");
    assert.equal(commentNodes.length, 1, "Created comment must render in Q&A list");
    assert.match(textOf(commentNodes[0]), /Why not reuse the lease\?/);
    assert.match(textOf(commentNodes[0]), /just now/);

    // Subsequent draft -> rotates to a new idempotencyKey.
    const textareaAfter = walkTree(tree, (n) => n.props?.id === "mo-adr-ask-moadr-qa-1")[0];
    textareaAfter.props.onChange({ target: { value: "Follow-up question?" } });
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-adr-ask-submit"] === "true")[0]);
    await new Promise((r) => setTimeout(r, 20));
    tree = render();

    assert.equal(addCalls.length, 3);
    assert.notEqual(addCalls[2].idempotencyKey, firstKey, "New draft must rotate idempotencyKey");
  });
});

test("mo-al85rc Web: safeQuestionLinkHref and renderQuestionMarkdown support Momento attachment images and links", () => {
  const origin = "https://momento.example.test";
  assert.equal(
    safeQuestionLinkHref("/api/v1/projects/org/repo/attachments/att-2", origin),
    `${origin}/api/v1/projects/org/repo/attachments/att-2`,
  );
  assert.equal(safeQuestionLinkHref("/api/v1/projects/org/../repo/attachments/att-2", origin), null);
  assert.equal(safeQuestionLinkHref("/other/path", origin), null);

  const md = "See ![s.png](/api/v1/projects/org/repo/attachments/att-1) and [log.txt](/api/v1/projects/org/repo/attachments/att-2)";
  const tree = renderQuestionMarkdown(miniJsx, md, {
    momentoOrigin: origin,
    resolveImageSrc: (url) => (url === "/api/v1/projects/org/repo/attachments/att-1" ? "blob:att-1" : null),
  }, "qa-att");

  const imgs = walkTree(tree, (n) => n.type === "img");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].props.src, "blob:att-1");
  assert.equal(imgs[0].props.alt, "s.png");

  const links = walkTree(tree, (n) => n.type === "a");
  assert.equal(links.length, 1);
  assert.equal(links[0].props.href, `${origin}/api/v1/projects/org/repo/attachments/att-2`);
  assert.match(textOf(links[0]), /log\.txt/);
});
