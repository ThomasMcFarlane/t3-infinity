import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAX_MARKDOWN_REVIEW_COMMENT_CHARS,
  MAX_MARKDOWN_REVIEW_CONTENT_BYTES,
  MAX_MEDIA_DATA_URI_BYTES,
  MAX_PROMPT_MEDIA_ITEMS,
  MAX_QUESTION_MEDIA_ITEMS,
  buildApprovalAnswerBody,
  buildMarkdownReviewPayload,
  buildPromptDraftPayload,
  buildStructuredAnswers,
  collectAuthorizedMediaEntries,
  collectAuthorizedMediaUrls,
  computeTaskDurationMs,
  createAudioPlaybackCoordinator,
  createMomentoApiClient,
  DEFAULT_POLL_INTERVAL_MS,
  GET_RETRY_BASE_MS,
  filterIssuesByScope,
  filterQuestionsByScope,
  hasMarkdownReviewDraftContent,
  hydrateDraftsFromQuestion,
  isAllowedAttachmentMimeType,
  isApprovalQuestion,
  isMomentoAttachmentUrl,
  buildFeedItems,
  isMomentoBottomPillWidget,
  normalizeMomentoQuestion,
  parseSseChunk,
  partitionScopedIssues,
  promptHasMarkdownReview,
  publishHostQuestionSync,
  questionHasMarkdownReview,
  resolveApprovalOptions,
  sanitizeAspectRatio,
  sanitizeMarkdownReviewCommentOffsets,
  sanitizeMediaUrl,
  scopeItemsToThreadTree,
  sliceUnicodeChars,
  subscribeHostQuestionSync,
  unicodeCharCount,
  utf8ByteLength,
  validateMomentoOrigin,
  validateQuestionDrafts,
} from "../src/momento-api-client.mjs";
import {
  DEFAULT_DURATION_STOPS_SECS,
  NativeBottomPill,
  REFRESH_SILENT_RETRY_DELAYS_MS,
  REFRESH_SILENT_RETRY_MIN_GRACE_MS,
  REFRESH_SILENT_RETRY_HARD_CEILING_MS,
  buildCanonicalIssueUrl,
  buildQuestionAttentionItems,
  clearSharedMomentoApiClients,
  collectMarkdownImageUrls,
  createGlobalPillStateStore,
  computeSilentRetryDelayMs,
  createInlineAudioPlayerComponent,
  getPillCopy,
  doesTaskMatchThread,
  extractApprovalDetails,
  extractOptionPreview,
  formatActionBadge,
  formatDurationInput,
  formatDurationLabel,
  formatElapsedClock,
  formatExpiryCountdown,
  formatFallbackThreadLabel,
  formatQuestionAskedTime,
  formatGrantScope,
  isSyntheticProjectValue,
  mergeHydratedQuestions,
  nearestStopIndex,
  optionHasVisualPreview,
  parseCustomDurationInput,
  questionNeedsHydration,
  renderQuestionMarkdown,
  resolveActivityIconKind,
  resolveApprovalMetadata,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveMemoryControlSpec,
  resolvePromptOptionLayout,
  formatBytesAsGibInput,
  isResourceValueServerValid,
  parseCoresInputToMillis,
  parseGibInputToBytes,
  snapResourceValueToServerRule,
  safePreviewHtml,
  safeQuestionLinkHref,
  safeQuestionImageUrl,
  sanitizeApprovalLinkUrl,
  scanHiddenChars,
  STORAGE_KEY_UI_LOCALE,
  UI_LOCALE_CHANGE_EVENT,
  readPersistedUiLocale,
  selectDefaultPillTab,
  validateDurationValue,
  collectHostWork,
} from "../src/native-bottom-pill.mjs";
import {
  ComposerWidgetSlot,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
  handleEmbedWidgetMessage,
} from "../src/composer-widget-slot.mjs";
import { createHostApprovalsStore, serialiseHostApproval } from "../src/host-approvals.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";
import { executeOpenThreadRequest } from "../src/t3-composer-bridge.mjs";
import { renderSidebarAttentionIcons } from "../src/sidebar-sections.js";
import { createWidgetAttentionStore, WIDGET_PROTOCOL } from "../src/widget-attention.mjs";
import {
  cancelTranscriptJump,
  getPendingTranscriptJump,
  requestOpenPillItem,
  requestTranscriptJump,
} from "../src/transcript-cards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function makeStatefulReact() {
  const slots = [];
  const effects = [];
  let idx = 0;
  let effectIdx = 0;

  const React = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
        slots[i] = typeof next === "function" ? next(slots[i]) : next;
      };
      return [slots[i], setter];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { current: init };
      }
      return slots[i];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: true };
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
      idx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const e of effects) {
        if (e && e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const cleanup = e.fn();
          e.cleanup = typeof cleanup === "function" ? cleanup : null;
        }
      }
    },
    cleanup() {
      for (const e of effects) {
        e?.cleanup?.();
      }
    },
  };
}

function findNodes(tree, predicate, out = []) {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const child of tree) findNodes(child, predicate, out);
    return out;
  }
  if (predicate(tree)) out.push(tree);
  if (tree.props?.children !== undefined) {
    findNodes(tree.props.children, predicate, out);
  }
  return out;
}

function findOne(tree, predicate) {
  return findNodes(tree, predicate)[0] ?? null;
}

test("mo-o882kq: preserve structured created_at and format safe relative asked times", () => {
  const createdAt = "2026-12-28T03:00:00.000Z";
  const source = { id: "q-time", created_at: createdAt, title: "Question" };
  const normalized = normalizeMomentoQuestion(source);
  assert.notEqual(normalized, source);
  assert.equal(normalized.created_at, createdAt);
  assert.equal(normalized.id, source.id);

  const now = Date.parse("2026-12-28T04:00:00.000Z");
  assert.equal(formatQuestionAskedTime("2026-12-28T03:59:40.000Z", now)?.label, "just now");
  assert.equal(formatQuestionAskedTime("2026-12-28T03:59:00.000Z", now)?.label, "1m ago");
  assert.equal(formatQuestionAskedTime("2026-12-28T02:00:00.000Z", now)?.label, "2h ago");
  assert.equal(formatQuestionAskedTime("2026-12-25T04:00:00.000Z", now)?.label, "3d ago");
  assert.equal(formatQuestionAskedTime("2026-12-28T05:00:00.000Z", now)?.label, "just now");
  assert.equal(formatQuestionAskedTime("not-a-date", now), null);
  assert.equal(formatQuestionAskedTime(null, now), null);
  assert.match(formatQuestionAskedTime(createdAt, now)?.title ?? "", /ICT/);
  assert.match(formatQuestionAskedTime(createdAt, now)?.title ?? "", /UTC/);
});

test("mo-o882kq: reject calendar rollover before applying the timestamp offset", () => {
  for (const invalid of [
    "2026-2-30",
    "2026/02/30",
    "+002026-02-30T00:00:00Z",
    "2026-02-30",
    "2026-02-30T00:00:00Z",
    "2026-02-30T12:34:56Z",
    "2025-02-29T01:00:00+07:00",
    "2026-04-31",
  ]) {
    assert.equal(formatQuestionAskedTime(invalid), null, invalid);
  }
  assert.equal(formatQuestionAskedTime("2024-02-29T01:00:00+07:00")?.iso, "2024-02-28T18:00:00.000Z");
  assert.equal(formatQuestionAskedTime("2026-12-31T23:00:00-03:00")?.iso, "2027-01-01T02:00:00.000Z");
  assert.equal(formatQuestionAskedTime("2026-12-31")?.iso, "2026-12-31T00:00:00.000Z");
  assert.equal(formatQuestionAskedTime("2026-12-31 23:00+00:00")?.iso, "2026-12-31T23:00:00.000Z");
  assert.equal(formatQuestionAskedTime("2026-12-31T23:00:00.123456Z")?.iso, "2026-12-31T23:00:00.123Z");
});

test("mo-o882kq: invalid timestamps omit the asked-time label", () => {
  const now = Date.parse("2026-12-28T04:00:00.000Z");
  for (const createdAt of [8640000000000001, -8640000000000001, NaN, Infinity, "not-a-date"]) {
    assert.equal(formatQuestionAskedTime(createdAt, now), null, `invalid timestamp ${String(createdAt)} must be omitted`);
  }
});

test("mo-o882kq: parse fractional seconds, early years and the inclusive Date limits", () => {
  for (const [fraction, milliseconds] of [["1", "100"], ["09", "090"], ["003", "003"], ["999999", "999"]]) {
    assert.equal(formatQuestionAskedTime(`2024-02-29T23:59:59.${fraction}-01:00`)?.iso,
      `2024-03-01T00:59:59.${milliseconds}Z`);
  }
  assert.equal(formatQuestionAskedTime("0000-02-29")?.iso, "0000-02-29T00:00:00.000Z");
  assert.equal(formatQuestionAskedTime("0099-12-31T23:59Z")?.iso, "0099-12-31T23:59:00.000Z");
  for (const epoch of [-8.64e15, 0, 8.64e15]) {
    assert.equal(formatQuestionAskedTime(epoch)?.iso, new Date(epoch).toISOString());
  }
});

test("mo-o882kq: reject noncanonical dates, invalid clock fields and missing or malformed zones", () => {
  for (const invalid of [
    "2026-2-01", "2026-02-1", "2026/02/01", "-000001-01-01", "+002026-02-01",
    "2026-00-01", "2026-13-01", "2026-01-00", "1900-02-29", "2026-01-01Z", " 2026-01-01",
    "2026-01-01T00:00", "2026-01-01T24:00Z", "2026-01-01T00:60Z", "2026-01-01T00:00:60Z",
    "2026-01-01T00:00.1Z", "2026-01-01T00:00:00.Z", "2026-01-01T00:00:00.123xZ",
    "2026-01-01T00:00+24:00", "2026-01-01T00:00-00:60", "2026-01-01T00:00+0100",
    "2026-01-01T00:00Z ", "2026-01-01T0x:00Z", "2026-01-01T00:00:0", "0",
  ]) assert.equal(formatQuestionAskedTime(invalid), null, invalid);
});

test("mo-o882kq: reserve the full width of 100d ago and 1000d ago in question rows", () => {
  for (const days of [100, 1000]) {
    assert.equal(formatQuestionAskedTime(0, days * 86_400_000)?.label, days + "d ago");
  }
  const cssPath = path.join(__dirname, "../src/native-bottom-pill.css");
  const css = fs.readFileSync(cssPath, "utf8");
  assert.doesNotMatch(css, /\.ast-row\s+time\s*[,{}]/, "a descendant rule would also cap nested timestamps");
  assert.match(css, /\.ast-row-main\s*\{[^}]*min-width:\s*0;/, "title and project must be able to shrink");
  assert.match(
    css,
    /\.t3-native-bottom-pill \[data-t3-pill-question-row\] \.ast-row-meta\s*\{[^}]*flex-shrink:\s*0;[^}]*max-width:\s*none;/s,
    "question row metadata must keep its intrinsic width",
  );
  assert.match(
    css,
    /\.t3-native-bottom-pill \.ast-question-asked-time\s*\{[^}]*flex:\s*none;[^}]*max-width:\s*none;[^}]*white-space:\s*nowrap/s,
    "asked timestamps must stay unbroken and non-shrinking",
  );
});

function openApprovalRow(tree, renderFn, key) {
  const row = key
    ? findOne(tree, (n) => n.props?.["data-t3-pill-approval-row"] === key)
    : findOne(tree, (n) => Boolean(n.props?.["data-t3-pill-approval-row"]));
  assert.ok(row, `expected approval list row${key ? ` (${key})` : ""}`);
  row.props.onClick({ preventDefault() {}, stopPropagation() {} });
  return renderFn();
}

function openQuestionRow(tree, renderFn, id) {
  const row = id
    ? findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === id)
    : findOne(tree, (n) => Boolean(n.props?.["data-t3-pill-question-row"]));
  assert.ok(row, `expected question list row${id ? ` (${id})` : ""}`);
  row.props.onClick({ preventDefault() {}, stopPropagation() {} });
  return renderFn();
}

test("mo-mwg5oe: bare web links retain their text and leave punctuation outside the anchor", () => {
  const url = "https://artifacts.example.test/project/reports/deep-dive/";
  const example = renderQuestionMarkdown(jsx, "Report: " + url);
  const link = findOne(example, (node) => node.type === "a");
  assert.equal(link.props.href, url);
  assert.equal(link.props.target, "_blank");
  assert.equal(link.props.rel, "noopener noreferrer");
  assert.equal(collectText(link), url);

  for (const suffix of [".", ",", ";", ":", ")", "]", "!", "?", ".,)]!"]) {
    const path = "http://example.test/wiki/a_(b_(c))";
    const text = "See (" + path + suffix;
    const rendered = renderQuestionMarkdown(jsx, text, { inline: true });
    const anchor = findOne(rendered, (node) => node.type === "a");
    assert.equal(anchor.props.href, path);
    assert.equal(collectText(anchor), path);
    assert.equal(collectText(rendered), text);
  }
});

test("mo-mwg5oe: skip code and never create nested links in Markdown labels", () => {
  const source = [
    "`https://code.test/` and ``t3-thread://v2/hq0/code``",
    "```md", "https://fenced.test/", "```",
    "~~~", "http://example.test/", "~~~",
    "[**https://label.test/**](https://explicit.test/a_(b)) and https://live.test/?a=1&b=2.",
  ].join("\n");
  const tree = renderQuestionMarkdown(jsx, source);
  const links = findNodes(tree, (node) => node.type === "a");
  assert.deepEqual(links.map((node) => node.props.href), [
    "https://explicit.test/a_(b)", "https://live.test/?a=1&b=2",
  ]);
  assert.equal(collectText(links[0]), "https://label.test/");
});

test("mo-mwg5oe: reject unsafe schemes, credentials, and malformed thread links", () => {
  for (const url of [
    "javascript:alert(1)", "JaVaScRiPt://example.test", "data:text/html;base64,SGk=",
    "vbscript:msgbox(1)", "https://user:pass@example.test", "t3-thread://v2/hq0",
    "t3-thread://v2/hq0/%00", "t3-thread://v2/hq0/bad/path",
  ]) {
    assert.equal(safeQuestionLinkHref(url), null);
    const tree = renderQuestionMarkdown(jsx, `${url} [unsafe](${url})`);
    assert.equal(findOne(tree, (node) => node.type === "a"), null);
  }
});

test("mo-lsmwj9: validateMomentoOrigin and isMomentoBottomPillWidget enforce strict origin and widget routing", () => {
  assert.equal(validateMomentoOrigin("https://momento.dynacom.dev/embed/pinned-feed"), "https://momento.dynacom.dev");
  assert.equal(validateMomentoOrigin("http://localhost:8080/embed/pinned-feed"), "http://localhost:8080");
  assert.equal(validateMomentoOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.equal(validateMomentoOrigin("http://100.64.1.5:8080"), "http://100.64.1.5:8080");
  assert.equal(validateMomentoOrigin("http://momento.tailnet.ts.net:8080"), "http://momento.tailnet.ts.net:8080");
  assert.equal(validateMomentoOrigin("http://momento.example.com"), null);
  assert.equal(validateMomentoOrigin("javascript:alert(1)"), null);
  assert.equal(validateMomentoOrigin("https://user:pass@momento.dynacom.dev"), null);

  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "momento-dock",
      kind: "url",
      isDefault: true,
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope=thread",
    }),
    true,
  );
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "custom-id",
      kind: "url",
      isDefault: true,
      url: "https://momento.dynacom.dev/embed/v2/pinned-feed?scope=inbox",
    }),
    true,
  );
  // Generic non-Momento custom widgets MUST return false so they stay on EmbedWidgetFrame / PinnedWidgetCard.
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "custom-widget",
      kind: "url",
      isDefault: true,
      url: "https://widgets.example.com/embed/status-dock",
    }),
    false,
  );
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "momento-project-tree",
      kind: "url",
      isDefault: false,
      url: "https://momento.dynacom.dev/embed/pinned-feed",
    }),
    false,
  );
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "html-card",
      kind: "html",
      isDefault: true,
      html: "<p>Hello</p>",
    }),
    false,
  );
});

test("mo-lsmwj9: createMomentoApiClient keeps token strictly in memory, retries once on 401, refuses on 403, and parses SSE", async () => {
  const storageWrites = [];
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const fakeStorage = {
    setItem(k, v) { storageWrites.push({ k, v }); },
    getItem() { return null; },
    removeItem() {},
  };
  Object.defineProperty(globalThis, "localStorage", { value: fakeStorage, configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: fakeStorage, configurable: true });

  try {
    let tokenCalls = 0;
    let questionsCalls = 0;
    const seenAuthHeaders = [];
    const fetchImpl = async (url, init = {}) => {
      seenAuthHeaders.push({ url, method: init.method, auth: init.headers?.Authorization ?? null });
      if (url.includes("/api/v1/questions") && init.method === "GET") {
        questionsCalls += 1;
        if (questionsCalls === 1) {
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: "expired" }) };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ items: [{ id: "q-1", title: "Deploy?", status: "open" }] }),
        };
      }
      if (url.includes("/api/v1/questions/q-1/answer") && init.method === "POST") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    };

    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl,
      tokenExchangeImpl: async () => {
        tokenCalls += 1;
        return { token: `mem-token-${tokenCalls}`, expiresAt: new Date(Date.now() + 600_000).toISOString() };
      },
    });

    const items = await client.listQuestions({ status: "open" });
    assert.equal(items.length, 1);
    assert.equal(items[0].id, "q-1");
    assert.equal(tokenCalls, 2, "must exchange token once and refresh once on 401");
    assert.equal(seenAuthHeaders[0].auth, "Bearer mem-token-1");
    assert.equal(seenAuthHeaders[1].auth, "Bearer mem-token-2");
    assert.equal(storageWrites.length, 0, "token MUST NEVER be written to localStorage or sessionStorage");

    await client.answerQuestion("q-1", { answers: { p1: { selected_option_ids: ["yes"], selected_labels: ["Yes"] } } });
    assert.equal(tokenCalls, 2, "cached in-memory token reused without re-exchange");

    // 403/404 from token exchange uses bounded exponential backoff (NOT permanent refusal) and recovers after backoff.
    let nowMs = 1_000_000;
    let exchangeAttempts = 0;
    const backoffClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl,
      now: () => nowMs,
      tokenExchangeImpl: async () => {
        exchangeAttempts += 1;
        if (exchangeAttempts === 1) {
          const err = new Error("Forbidden");
          err.status = 403;
          throw err;
        }
        return { token: "recovered-token", expiresAt: new Date(nowMs + 600_000).toISOString() };
      },
    });
    await assert.rejects(() => backoffClient.ensureToken(), /Forbidden/);
    assert.equal(backoffClient.getAuthState().refused, false);
    assert.equal(backoffClient.getAuthState().backingOff, true);
    assert.equal(backoffClient.getAuthState().consecutiveFailures, 1);
    await assert.rejects(() => backoffClient.ensureToken(), (err) => err?.code === "auth_backoff");
    nowMs += 5_000;
    const recoveredToken = await backoffClient.ensureToken();
    assert.equal(recoveredToken, "recovered-token");
    assert.equal(backoffClient.getAuthState().consecutiveFailures, 0);

    // Shared in-flight token exchange is isolated from first caller's AbortSignal.
    let slowExchangeCalls = 0;
    const sharedClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ items: [] }) }),
      tokenExchangeImpl: async ({ signal }) => {
        slowExchangeCalls += 1;
        return new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve({ token: "shared-tok", expiresAt: null }), 25);
          signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      },
    });
    const ac = new AbortController();
    const firstCall = sharedClient.listQuestions({}, ac.signal).then(() => "ok", (e) => e.name);
    const secondCall = sharedClient.listQuestions({}).then(() => "ok", (e) => e.name);
    ac.abort();
    assert.equal(await firstCall, "AbortError");
    assert.equal(await secondCall, "ok");
    assert.equal(slowExchangeCalls, 1);
    assert.equal(sharedClient.getAuthState().consecutiveFailures, 0);

    // SSE chunk parsing handles split frames and event IDs
    const sseEvents = [];
    const sseState = { buffer: "", frameId: null, dataLines: [], lastEventId: null };
    parseSseChunk(": keepalive\nid: 42\ndata: {\"type\":\"question.created\"}\n\n", sseState, (evt, id) => {
      sseEvents.push({ evt, id });
    });
    assert.equal(sseEvents.length, 1);
    assert.equal(sseEvents[0].id, "42");
    assert.equal(sseEvents[0].evt.type, "question.created");
  } finally {
    Object.defineProperty(globalThis, "localStorage", { value: prevLocal, configurable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: prevSession, configurable: true });
  }
});

test("mo-lsmwj9: fail-closed scoping and approval/answer builders", () => {
  const questions = [
    { id: "q-inbox", project: null, thread_key: "hq0:inbox" },
    { id: "q-proj", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "q-other", project: "OtherOrg/Repo", thread_key: "hq0:t-2" },
    { id: "q-appr", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1", approval: { title: "SSH Lease", controls: [{ type: "duration_select", requested_secs: 900 }] } },
  ];

  // Inbox returns all
  assert.equal(filterQuestionsByScope(questions, { scope: "inbox" }).length, 4);
  // Project scope fails closed when unresolved and never leaks project:null
  assert.equal(filterQuestionsByScope(questions, { scope: "project", projectKey: "" }).length, 0);
  const projScoped = filterQuestionsByScope(questions, { scope: "project", projectKey: "ThomasMcFarlane/t3-infinity" });
  assert.deepEqual(projScoped.map((q) => q.id), ["q-proj", "q-appr"]);
  // Thread scope fails closed when unresolved
  assert.equal(filterQuestionsByScope(questions, { scope: "thread" }).length, 0);
  const threadScoped = filterQuestionsByScope(questions, { scope: "thread", chatKey: "hq0:t-1", threadId: "t-1" });
  assert.deepEqual(threadScoped.map((q) => q.id), ["q-proj", "q-appr"]);

  assert.equal(isApprovalQuestion(questions[3]), true);
  assert.equal(isApprovalQuestion(questions[1]), false);

  const approvalBody = buildApprovalAnswerBody(questions[3], { decision: "approved", reason: "Looks good" });
  assert.equal("decision" in approvalBody, false, "must NOT send unknown top-level 'decision' key");
  assert.equal(approvalBody.approval_decision.decision, "approved");
  assert.equal(approvalBody.approval_decision.granted.duration_seconds, 900);
  assert.equal(approvalBody.approval_decision.reason, "Looks good");

  // Security: ambiguous / multi-scope option sets MUST NOT be treated as binary approvals
  const multiScopeQ = {
    id: "q-multi-scope",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "always", label: "Always allow" },
        { id: "once", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(multiScopeQ), null);
  assert.equal(isApprovalQuestion(multiScopeQ), false, "multi-scope options must route to normal Question view");
  assert.throws(() => buildApprovalAnswerBody(multiScopeQ, { decision: "approved" }), /ambiguous/i);

  const durationChoiceQ = {
    id: "q-duration-choice",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "30d", label: "Allow for 30 days" },
        { id: "15m", label: "Allow 15 minutes" },
        { id: "deny", label: "Deny" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(durationChoiceQ), null);
  assert.equal(isApprovalQuestion(durationChoiceQ), false);

  const nonApprovalPairQ = {
    id: "q-continue-stop",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "c", label: "Continue" },
        { id: "s", label: "Stop" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(nonApprovalPairQ), null);
  assert.equal(isApprovalQuestion(nonApprovalPairQ), false);
  assert.throws(() => buildApprovalAnswerBody(nonApprovalPairQ, { decision: "approved" }), /ambiguous/i);

  const binaryApprovalQ = {
    id: "q-binary-appr",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    }],
  };
  assert.equal(isApprovalQuestion(binaryApprovalQ), true);
  const binaryBody = buildApprovalAnswerBody(binaryApprovalQ, { decision: "approved" });
  assert.deepEqual(binaryBody.answers.p.selected_option_ids, ["allow"]);

  // R2: "No limit" MUST NOT match as a deny option.
  const noLimitQ = {
    id: "q-no-limit",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "nolimit", label: "No limit" },
        { id: "15m", label: "Allow 15 minutes" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(noLimitQ), null);
  assert.equal(isApprovalQuestion(noLimitQ), false, "No limit must route to Questions view");
  assert.throws(() => buildApprovalAnswerBody(noLimitQ, { decision: "approved" }), /ambiguous/i);

  const allowBlockQ = {
    id: "q-allow-block",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "allow", label: "Allow" },
        { id: "block", label: "Block" },
      ],
    }],
  };
  assert.equal(isApprovalQuestion(allowBlockQ), true);
  assert.deepEqual(buildApprovalAnswerBody(allowBlockQ, { decision: "declined" }).answers.p.selected_option_ids, ["block"]);

  const allowNoThanksQ = {
    id: "q-allow-no-thanks",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "allow", label: "Allow" },
        { id: "no", label: "No thanks" },
      ],
    }],
  };
  assert.equal(isApprovalQuestion(allowNoThanksQ), true);
  assert.deepEqual(buildApprovalAnswerBody(allowNoThanksQ, { decision: "declined" }).answers.p.selected_option_ids, ["no"]);

  const issues = [
    { id: "mo-1", status: "in_progress", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-1r", status: "in_review", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-2", status: "blocked_on_owner", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-3", status: "in_progress", project_key: "OtherOrg/Repo", thread_key: "hq0:t-2" },
  ];
  const scopedIssues = filterIssuesByScope(issues, { scope: "thread", chatKey: "hq0:t-1" });
  const { active, waiting } = partitionScopedIssues(scopedIssues);
  assert.deepEqual(active.map((i) => i.id), ["mo-1", "mo-1r"]);
  assert.deepEqual(waiting.map((i) => i.id), ["mo-2"]);

  assert.equal(selectDefaultPillTab({ approvalCount: 1, questionCount: 2 }), "approval");
  assert.equal(selectDefaultPillTab({ approvalCount: 0, questionCount: 2 }), "input");
});

test("mo-lsmwj9 + mo-sgieg3: NativeBottomPill renders inline voice dock right of yellow Approvals and left of chevron in collapsed & expanded states", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-1", requestKind: "command", detail: "npm test", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );

  const initialQuestions = [
    {
      id: "q-1",
      title: "Choose rollout strategy",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p-1",
          prompt: "How should we roll out?",
          options: [
            { id: "canary", label: "Canary" },
            { id: "full", label: "Full" },
          ],
          allow_free_text: true,
        },
      ],
    },
  ];

  const renderPill = (overrides = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore,
      voiceDockActive: true,
      initialQuestions,
      disableLiveUpdates: true,
      ...overrides,
    });
    host.flush();
    return tree;
  };

  // The last two controls keep their places when the panel opens.
  const collapsedTree = renderPill();
  assert.equal(collapsedTree.props["data-expanded"], "false");
  assert.equal(collapsedTree.props["data-pill-kind"], "native");
  const collapsedBar = findOne(collapsedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(collapsedBar, "pill bar must render in collapsed state");
  assert.equal(collapsedBar.props.role, "tablist");
  const barChildren = collapsedBar.props.children;
  const approvalsBtn = barChildren.at(-2);
  assert.equal(approvalsBtn.props["data-t3-pill-tab"], "approval");
  assert.equal(approvalsBtn.props["data-t3-pill-approval-amber"], "true");
  assert.equal(barChildren.at(-1).props["data-t3-native-voice-dock"], "true");
  assert.equal(barChildren.at(-1).props["data-voice-dock-active"], "true");
  assert.equal(findOne(collapsedBar, (n) => n.props?.["data-t3-pill-toggle"] === "true"), null, "mo-xtph1x: no chevron while collapsed");

  // 2. Click Approvals tab -> expanded state, inline voice dock right of Approvals and left of collapse chevron!
  approvalsBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.equal(expandedTree.props["data-expanded"], "true");
  const expandedBar = findOne(expandedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  const expChildren = expandedBar.props.children;
  assert.ok(expChildren.length >= 3);
  assert.equal(expChildren[expChildren.length - 3].props["data-t3-pill-tab"], "approval");
  assert.equal(expChildren[expChildren.length - 2].props["data-t3-native-voice-dock"], "true");
  assert.equal(expChildren[expChildren.length - 1].props["data-t3-pill-toggle"], "true");

  assert.equal(expChildren.at(-1).props["aria-expanded"], "true");
  assert.deepEqual(expChildren.slice(0, -1).map(child => child.key), barChildren.map(child => child.key));
  // 3. Thread switch resets expanded -> false
  renderPill({ context: { chatKey: "hq0:t-2", threadId: "t-2", environmentId: "hq0", scope: "thread" } });
  const afterSwitch = renderPill({ context: { chatKey: "hq0:t-2", threadId: "t-2", environmentId: "hq0", scope: "thread" } });
  assert.equal(afterSwitch.props["data-expanded"], "false");

  host.cleanup();
});

test("mo-lsmwj9 + mo-pqkcym critical double-submit guard: compact multi-question list opens single detail view with step nav, stops propagation, and blocks in-flight double-submit", async () => {
  const host = makeStatefulReact();
  const submittedPayloads = [];
  let resolveAnswer;
  let answerCallCount = 0;
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion(id, body) {
      answerCallCount += 1;
      submittedPayloads.push({ id, body });
      await new Promise((r) => { resolveAnswer = r; });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };

  const questions = [
    {
      id: "q-multi",
      title: "First question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p-1",
          prompt: "Pick an option or write Other...",
          options: [
            { id: "opt-a", label: "Option A" },
            { id: "opt-b", label: "Option B" },
          ],
          allow_free_text: true,
        },
        {
          id: "p-2",
          prompt: "Second prompt",
          options: [{ id: "opt-c", label: "Option C" }],
          allow_free_text: true,
        },
      ],
    },
    {
      id: "q-second",
      title: "Second question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p-3",
          prompt: "Custom multi-line input",
          options: [],
          allow_free_text: true,
        },
      ],
    },
  ];

  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  // With >1 question, Questions tab opens compact list first (matching Momento /embed/pinned-feed)
  const listNode = findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true");
  assert.ok(listNode, "compact questions list container must render first");
  const questionRows = findNodes(listNode, (n) => Boolean(n.props?.["data-t3-pill-question-row"]));
  assert.deepEqual(
    questionRows.map((r) => r.props["data-t3-pill-question-row"]),
    ["q-multi", "q-second"],
    "ALL open questions must appear in the compact list",
  );
  // Click q-multi to open single detail view
  questionRows[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  const firstForm = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  assert.ok(firstForm, "clicking a list row opens single question detail view");
  assert.equal(firstForm.props["data-t3-pill-question-id"], "q-multi");
  assert.ok(findOne(firstForm, (n) => n.props?.["data-t3-pill-back-list"] === "true"), "< All (2) back button renders");
  assert.ok(findOne(firstForm, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-1"), "step 1 prompt renders");
  const nextBtn = findOne(firstForm, (n) => n.props?.["data-t3-pill-action"] === "next-step");
  assert.ok(nextBtn, "multi-prompt question renders Next button on step 1");
  assert.equal(nextBtn.props.disabled, true, "Next disabled until step 1 answered");

  // Select Option A on prompt 1, then click Next to step 2
  const optA = findOne(firstForm, (n) => n.props?.["data-t3-pill-option-id"] === "opt-a");
  let optStopped = false;
  optA.props.onClick({ preventDefault() {}, stopPropagation() { optStopped = true; } });
  assert.equal(optStopped, true);
  tree = renderPill();
  findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  // Type multi-line custom input in Other... textarea on prompt 2
  const p2Node = findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-2");
  assert.ok(p2Node, "step 2 prompt renders after clicking Next");
  const textarea = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.ok(textarea);
  textarea.props.onChange({ target: { value: "Line 1\nLine 2" } });
  tree = renderPill();

  // Shift+Enter inside textarea stops propagation to composer and inserts newline (does NOT submit)
  let shiftEnterStopped = false;
  let shiftEnterPrevented = false;
  findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.onKeyDown({
    key: "Enter",
    shiftKey: true,
    stopPropagation() { shiftEnterStopped = true; },
    preventDefault() { shiftEnterPrevented = true; },
  });
  assert.equal(shiftEnterStopped, true, "Shift+Enter in textarea must stop propagation to T3 composer");
  assert.equal(shiftEnterPrevented, false, "Shift+Enter inserts newline in multi-line textarea");
  assert.equal(answerCallCount, 0);

  // Rapid double-submit (plain Enter followed immediately by form onSubmit) MUST fire ONLY ONE POST
  let enterStopped = false;
  let enterPrevented = false;
  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-multi");
  const textareaAfter = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  textareaAfter.props.onKeyDown({
    key: "Enter",
    shiftKey: false,
    stopPropagation() { enterStopped = true; },
    preventDefault() { enterPrevented = true; },
  });
  // Second submit while first is still in-flight!
  form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });

  assert.equal(enterStopped, true);
  assert.equal(enterPrevented, true);
  assert.equal(answerCallCount, 1, "in-flight guard MUST block duplicate submit");
  assert.deepEqual(submittedPayloads[0], {
    id: "q-multi",
    body: {
      answers: {
        "p-1": { selected_option_ids: ["opt-a"], selected_labels: ["Option A"] },
        "p-2": { selected_option_ids: [], selected_labels: [], free_text: "Line 1\nLine 2" },
      },
      answer_source: null,
    },
  });

  // Root container stops click / keyDown / keyUp propagation to T3 composer underneath
  let rootClickStopped = false;
  let rootKeyUpStopped = false;
  tree.props.onClick({ stopPropagation() { rootClickStopped = true; } });
  tree.props.onKeyUp({ stopPropagation() { rootKeyUpStopped = true; } });
  assert.equal(rootClickStopped, true);
  assert.equal(rootKeyUpStopped, true);

  resolveAnswer();
  await new Promise((r) => setTimeout(r, 0));
  host.cleanup();
});

test("mo-lsmwj9 + stack-both-pills: ComposerWidgetSlot stacks original Momento iframe pill above NativeBottomPill while keeping generic non-Momento pinned widgets", () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  pinnedStore.pin("hq0:t-1", {
    id: "custom-html-card",
    title: "Status",
    html: "<div>OK</div>",
    height: 120,
  });
  pinnedStore.pin("hq0:t-1", {
    id: "custom-url-card",
    title: "External Tool",
    url: "https://tools.example.com/widget",
    height: 180,
  });
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope={scope}",
    }],
  };
  const embedStateCache = createEmbedWidgetStateCache();
  embedStateCache.set("hq0:t-1", "momento-dock", { visible: true, height: 40, expanded: false });
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: ["hq0:t-1"] }]);
  const voiceDockStore = createVoiceDockStore();
  voiceDockStore.setVoiceDockActive("hq0:t-1", true);
  const hostApprovalsStore = createHostApprovalsStore();
  const legacyPillStore = { subscribe: () => () => {}, getSnapshot: () => true };

  host.reset();
  const tree = ComposerWidgetSlot({
    React: host.React,
    jsx,
    chatKey: "hq0:t-1",
    environmentId: "hq0",
    threadId: "t-1",
    projectKey: "ThomasMcFarlane/t3-infinity",
    threadTitle: "Feature thread",
    themeStore,
    pinnedStore,
    runtimeConfigStore,
    embedStateCache,
    warmEmbedRegistry,
    voiceDockStore,
    hostApprovalsStore,
    legacyPillStore,
  });
  host.flush();

  assert.equal(tree.props.className, "t3-composer-widget-slot");
  assert.equal(tree.props["data-voice-join-mode"], "inline");
  // No separate external voice-dock div outside NativeBottomPill
  const externalVoiceDock = tree.props.children.find((c) => c?.key === "voice-dock");
  assert.equal(externalVoiceDock, undefined);
  // Warm embed registry receives the original Momento iframe widget and hosts the voice transcript popover when opened
  const registeredSlot = warmEmbedRegistry.getSlot("pane-1");
  assert.equal(registeredSlot.widgets.length, 1);
  assert.equal(registeredSlot.widgets[0].widgetId, "momento-dock");
  assert.equal(registeredSlot.transcriptOpen, false);

  const widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 4);
  // Legacy Momento iframe placeholder stacked ABOVE NativeBottomPill
  assert.equal(widgetChildren[0].key, "embed-placeholder:momento-dock");
  assert.equal(widgetChildren[0].props.className, "t3-composer-embed-placeholder");
  assert.equal(widgetChildren[0].props["data-pill-kind"], "legacy-iframe");
  assert.equal(widgetChildren[0].props["data-t3-pill-container"], "legacy-iframe:momento-dock");
  assert.equal(widgetChildren[0].props["data-visible"], "true");

  assert.equal(widgetChildren[1].key, "native-pill:momento-dock");
  assert.equal(widgetChildren[1].type, NativeBottomPill);
  assert.equal(widgetChildren[1].props.voiceDockActive, true);

  // Activating the voice dock opens the transcript in the warm overlay layer (above any expanded iframe)
  widgetChildren[1].props.onVoiceDockKeyDown({ key: "Enter", preventDefault() {} });
  host.reset();
  const treeOpen = ComposerWidgetSlot({
    React: host.React,
    jsx,
    chatKey: "hq0:t-1",
    environmentId: "hq0",
    threadId: "t-1",
    projectKey: "ThomasMcFarlane/t3-infinity",
    threadTitle: "Feature thread",
    themeStore,
    pinnedStore,
    runtimeConfigStore,
    embedStateCache,
    warmEmbedRegistry,
    voiceDockStore,
    hostApprovalsStore,
    legacyPillStore,
  });
  host.flush();
  assert.equal(warmEmbedRegistry.getSlot("pane-1").transcriptOpen, true);
  assert.equal(
    treeOpen.props.children.find((c) => c?.key === "voice-transcript-popover"),
    undefined,
    "hosted pane must render VoiceTranscriptPopover in warm overlay, not inside chat pane"
  );

  assert.equal(widgetChildren[2].key, "pinned:custom-html-card");
  assert.equal(widgetChildren[3].key, "embed:hq0:t-1:custom-url-card");

  host.cleanup();
});

test("stack-both-pills: non-hosted ComposerWidgetSlot renders both legacy EmbedWidgetFrame and NativeBottomPill with distinct containers and independent visibility/expand state", () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope={scope}",
    }],
  };
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  const voiceDockStore = createVoiceDockStore();
  const hostApprovalsStore = createHostApprovalsStore();
  const legacyPillStore = { subscribe: () => () => {}, getSnapshot: () => true };

  const renderSlot = () => {
    host.reset();
    const tree = ComposerWidgetSlot({
      React: host.React,
      jsx,
      chatKey: "hq0:t-stack",
      environmentId: "hq0",
      threadId: "t-stack",
      projectKey: "ThomasMcFarlane/t3-infinity",
      threadTitle: "Stacked pills test",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      voiceDockStore,
      hostApprovalsStore,
      legacyPillStore,
    });
    host.flush();
    return tree;
  };

  let tree = renderSlot();
  let widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 2);
  assert.equal(widgetChildren[0].key, "embed:default:momento-dock");
  assert.equal(widgetChildren[1].key, "native-pill:momento-dock");
  assert.equal(widgetChildren[1].type, NativeBottomPill);
  assert.notEqual(widgetChildren[0].props.onVisibilityChange, widgetChildren[1].props.onVisibilityChange);

  // Toggling native visibility does not clobber legacy visibility and vice versa
  widgetChildren[1].props.onVisibilityChange("momento-dock", true, "hq0:t-stack");
  tree = renderSlot();
  assert.equal(tree.props["data-has-visible"], "true");

  // Legacy iframe reports visible=false while native stays visible=true
  widgetChildren = tree.props.children[0].props.children;
  widgetChildren[0].props.onVisibilityChange("momento-dock", false, "hq0:t-stack");
  tree = renderSlot();
  assert.equal(tree.props["data-has-visible"], "true");

  // Render both pills independently and verify distinct data-pill-kind & independent expand state
  const nativeHost = makeStatefulReact();
  const initialQuestions = [
    {
      id: "moq-stack-1",
      title: "Compare stacked pills?",
      status: "open",
      thread_key: "hq0:t-stack",
      prompts: [
        {
          id: "p-stack-1",
          prompt: "Compare stacked pills?",
          options: [{ id: "yes", label: "Yes" }],
        },
      ],
    },
  ];
  const renderNative = () => {
    nativeHost.reset();
    const out = NativeBottomPill({
      React: nativeHost.React,
      jsx,
      widgetId: "momento-dock",
      momentoOrigin: "https://momento.dynacom.dev",
      context: {
        chatKey: "hq0:t-stack",
        environmentId: "hq0",
        threadId: "t-stack",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions,
      disableLiveUpdates: true,
      hostApprovalsStore,
    });
    nativeHost.flush();
    return out;
  };
  let nativeTree = renderNative();

  assert.equal(nativeTree.props.className.includes("t3-native-bottom-pill"), true);
  assert.equal(nativeTree.props["data-pill-kind"], "native");
  assert.equal(nativeTree.props["data-t3-pill-container"], "native:momento-dock");
  assert.equal(nativeTree.props["data-expanded"], "false");

  // Expanding legacy iframe in embedStateCache does NOT expand NativeBottomPill
  embedStateCache.set("hq0:t-stack", "momento-dock", { visible: true, height: 320, expanded: true });
  nativeTree = renderNative();
  assert.equal(nativeTree.props["data-expanded"], "false");

  // Expanding NativeBottomPill via Questions tab does NOT alter embedStateCache for the legacy iframe
  const tabBtn = findOne(nativeTree, (n) => n?.props?.["data-t3-pill-tab"] === "input");
  assert.ok(tabBtn);
  tabBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  nativeTree = renderNative();
  assert.equal(nativeTree.props["data-expanded"], "true");
  assert.equal(embedStateCache.get("hq0:t-stack", "momento-dock")?.expanded, true);

  // Collapsing legacy iframe in embedStateCache does NOT collapse NativeBottomPill
  embedStateCache.set("hq0:t-stack", "momento-dock", { visible: true, height: 40, expanded: false });
  nativeTree = renderNative();
  assert.equal(nativeTree.props["data-expanded"], "true");

  nativeHost.cleanup();
  host.cleanup();
});

test("mo-lsmwj9 + mo-h1d9zw: native-bottom-pill.css enforces min-width: 0, overflow-x: clip/hidden, dark/light Momento palette, compact widths, and animations", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /overflow-x:\s*(?:clip|hidden)/);
  assert.match(css, /var\(--background/);
  assert.match(css, /var\(--foreground/);
  assert.match(css, /var\(--border/);
  assert.match(css, /t3-np-voice-dock/);
  assert.match(css, /\.ast-tab\[data-t="approval"\]/);
  assert.match(css, /width:\s*min\(100%,\s*420px\)/);
  assert.match(css, /\.ast-shell\.is-wide\s*\{[\s\S]*?width:\s*min\(100%,\s*580px\)/);
  assert.match(css, /\.ast-shell\.is-closed\s*\{[\s\S]*?border-radius:\s*999px/);
  assert.match(css, /@keyframes\s+ast-spin\b/);
  assert.match(css, /@keyframes\s+ast-fade-in\b/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test("mo-lsmwj9 R1 fixes: host approvals invoke real responder with single-object signature, inbox snapshot is referentially stable, and thread_key/status queries are sent", async () => {
  // 1. Real-store host approval submission uses { owningChatKey, owningScope, targetChatKey, requestId, decision }
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const responderCalls = [];
  const appr = serialiseHostApproval(
    { requestId: "req-real-1", requestKind: "command", detail: "npm run build", responseCapability: "live" },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [appr],
    async (requestId, decision) => {
      responderCalls.push({ requestId, decision });
      return { _tag: "Success" };
    },
    "owner-1",
  );

  // 2. Inbox snapshot stability (useSyncExternalStore requirement)
  const snap1 = hostApprovalsStore.getApprovalsForScope("hq0:inbox", "inbox");
  const snap2 = hostApprovalsStore.getApprovalsForScope("hq0:inbox", "inbox");
  assert.strictEqual(snap1, snap2, "repeated getApprovalsForScope(inbox) calls MUST return the exact same reference");
  assert.equal(snap1.length, 1);

  const renderHost1 = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore,
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };
  const tree = openApprovalRow(renderHost1(), renderHost1, "host:req-real-1");

  const approveBtn = findOne(tree, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  assert.ok(approveBtn);
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(responderCalls, [{ requestId: "req-real-1", decision: "accept" }]);
  host.cleanup();

  // 3. Thread scope merges bare-key, full-chatKey, and host_context.chat_key questions from exact-match server,
  //    and sends a single comma-separated issue status query (in_progress,in_review,blocked,blocked_on_owner).
  const requestedUrls = [];
  const exactMatchRows = [
    { id: "q-bare", title: "Bare", status: "open", thread_key: "t-99", thread_link: "t3-thread://v2/hq0/t-99", prompts: [{ id: "p1", prompt: "?", options: [{ id: "a", label: "A" }] }] },
    { id: "q-ctx", title: "Ctx", status: "open", thread_key: "other", host_context: { chat_key: "hq0:t-99" }, prompts: [{ id: "p2", prompt: "?", options: [{ id: "a", label: "A" }] }] },
    { id: "q-pref", title: "Pref", status: "open", thread_key: "hq0:t-99", prompts: [{ id: "p3", prompt: "?", options: [{ id: "a", label: "A" }] }] },
    { id: "q-other", title: "Other", status: "open", thread_key: "hq0:t-other", prompts: [{ id: "p4", prompt: "?", options: [{ id: "a", label: "A" }] }] },
  ];
  const validStatuses = new Set(["todo", "in_progress", "in_review", "blocked", "blocked_on_owner"]);
  const apiClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/api/v1/questions")) {
        const k = parsed.searchParams.get("thread_key");
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ items: exactMatchRows.filter((r) => !k || r.thread_key === k) }),
        };
      }
      if (parsed.pathname === "/api/v1/projects") {
        return Response.json([{ key: "ThomasMcFarlane/t3-infinity" }]);
      }
      if (parsed.pathname.endsWith("/api/v1/issues")) {
        const rawStatus = parsed.searchParams.get("status") ?? "";
        const statuses = rawStatus.split(",").filter(Boolean);
        const allValid = statuses.length > 0 && statuses.every((s) => validStatuses.has(s));
        return {
          ok: allValid,
          status: allValid ? 200 : 400,
          text: async () => JSON.stringify(allValid
            ? { items: [{ id: "mo-rev", status: "in_review", project: "ThomasMcFarlane/t3-infinity", title: "R" }] }
            : { error: { message: "bad status" } }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ items: [] }) };
    },
  });
  const host2 = makeStatefulReact();
  const renderHost2 = () => {
    host2.reset();
    const tree2 = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient,
      context: {
        chatKey: "hq0:t-99",
        threadId: "t-99",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      hostApprovalsStore: null,
    });
    host2.flush();
    return tree2;
  };
  renderHost2();
  await new Promise((r) => setTimeout(r, 25));
  const afterFetchTree = renderHost2();
  const qBadge = findOne(afterFetchTree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  const qCountNode = findOne(qBadge, (n) => n.type === "b");
  assert.equal(qCountNode?.props?.children, "3", "bare-key, full-chatKey, and host_context.chat_key questions must all appear");
  host2.cleanup();

  const issueUrls = requestedUrls.filter((u) => u.includes("/api/v1/issues"));
  assert.equal(issueUrls.length, 1, `expected a single /api/v1/issues request, got: ${JSON.stringify(issueUrls)}`);
  assert.equal(new URL(issueUrls[0]).searchParams.get("limit"), "200", "Momento pinned-feed fetches full project issues with limit=200");
  assert.ok(
    requestedUrls.some((u) => u.includes("/orchestrator-status")),
    "Momento pinned-feed fetches /orchestrator-status alongside issues",
  );
});

test("mo-lsmwj9 R1 fixes: stale refresh cannot resurrect answered question, selected question stays by id on prepend, and structured approval details render", async () => {
  const host = makeStatefulReact();
  let triggerRefresh;
  let pendingRefreshResolve = null;
  let refreshMode = "immediate";
  let currentData = [
    {
      id: "q-1",
      title: "First",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        { id: "p-1", prompt: "Step 1", options: [{ id: "a", label: "A" }], allow_free_text: true },
        { id: "p-2", prompt: "Step 2", options: [{ id: "b", label: "B" }], allow_free_text: true },
      ],
    },
    {
      id: "q-2",
      title: "Second",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-2a", prompt: "Q2", options: [{ id: "x", label: "X" }], allow_free_text: true }],
    },
  ];
  const postedIds = [];
  const fakeClient = {
    listQuestions() {
      if (refreshMode === "gated") {
        return new Promise((r) => { pendingRefreshResolve = r; });
      }
      return Promise.resolve(currentData);
    },
    async listIssues() { return []; },
    startLiveUpdates({ onRefresh }) {
      triggerRefresh = onRefresh;
      return () => {};
    },
    async answerQuestion(id) {
      postedIds.push(id);
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };

  const renderPill = (extra = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      initialExpanded: true,
      initialTab: "input",
      ...extra,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();

  // Compact list shows both q-1 and q-2; click q-2 to open its detail view
  const q2Row = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-2");
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-1"));
  assert.ok(q2Row);
  q2Row.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  // Select option x on q-2, then prepend q-new -> q-2 stays selected by id with draft intact!
  const q2FormBefore = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2");
  assert.ok(q2FormBefore, "q-2 detail form opens");
  findOne(q2FormBefore, (n) => n.props?.["data-t3-pill-option-id"] === "x").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  currentData = [
    { id: "q-new", title: "New", status: "open", thread_key: "hq0:t-1", prompts: [{ id: "p-n", prompt: "?", options: [{ id: "y", label: "Y" }], allow_free_text: true }] },
    ...currentData,
  ];
  triggerRefresh();
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();
  const q2FormAfterPrepend = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2");
  assert.ok(q2FormAfterPrepend, "q-2 stays open in detail view after prepend");
  assert.match(
    findOne(q2FormAfterPrepend, (n) => n.props?.["data-t3-pill-option-id"] === "x")?.props?.className ?? "",
    /\bis-picked\b/,
    "prepend must preserve q-2 selection draft by question.id",
  );

  // Start a slow refresh BEFORE submitting q-2, then resolve it AFTER submit -> q-2 MUST NOT resurrect!
  const staleSnapshot = [...currentData];
  refreshMode = "gated";
  triggerRefresh();
  await q2FormAfterPrepend.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  assert.deepEqual(postedIds, ["q-2"]);

  pendingRefreshResolve(staleSnapshot);
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();
  const stillHasQ2 = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2");
  assert.equal(stillHasQ2, null, "stale refresh must not resurrect answered question q-2");
  host.cleanup();

  // Structured Momento approval details render before Approve/Deny buttons
  const host3 = makeStatefulReact();
  const renderHost3 = () => {
    host3.reset();
    const t = NativeBottomPill({
      React: host3.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: [{
        id: "qa-1",
        status: "open",
        thread_key: "hq0:t-1",
        title: "SSH Lease",
        approval: {
          title: "SSH lease",
          summary: "Temporary access",
          subject: { node: "hq0" },
          target: { host: "prod-db" },
          grant_scope: "thread_tree",
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          controls: [{ type: "duration_select", requested_secs: 86400 }],
        },
      }],
    });
    host3.flush();
    return t;
  };
  const apprTree = openApprovalRow(renderHost3(), renderHost3, "momento:qa-1");
  const detailsNode = findOne(apprTree, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(detailsNode, "structured approval details list must render");
  const detailsText = JSON.stringify(detailsNode);
  assert.match(detailsText, /prod-db/);
  assert.match(detailsText, /hq0/);
  assert.doesNotMatch(detailsText, /thread_tree/, "Scope belongs in .mo-ap-badges, not extra <dl> rows");
  const scopeBadge = findOne(apprTree, (n) => n.props?.["data-ap-scope"] === "1");
  assert.equal(scopeBadge?.props?.children, "This thread & children");
  const expiryBadge = findOne(apprTree, (n) => n.props?.["data-ap-expiry"] === "1");
  assert.ok(expiryBadge, "expiry countdown badge must render");
  const durBadge = findOne(apprTree, (n) => n.props?.["data-t3-duration-badge"] === "qa-1");
  assert.equal(durBadge?.props?.children, "24 hr");
  host3.cleanup();
});

test("mo-lsmwj9 R2 fixes: two-option approval card shows prompt & option descriptions, acceptForSession label is 'This session', and steady refreshes do not starve", async () => {
  // 1. Two-option non-structured approval card renders prompts[0].prompt and option descriptions
  const host = makeStatefulReact();
  const renderTwoOpt = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: [{
        id: "q-two-opt",
        status: "open",
        thread_key: "hq0:t-1",
        title: "Permission request",
        host_context: { kind: "permission" },
        prompts: [{
          id: "p",
          prompt: "Grant prod-db write access for 1 hour?",
          allow_free_text: false,
          options: [
            { id: "o0", label: "Approve", description: "Allows INSERT/UPDATE on prod-db" },
            { id: "o1", label: "Deny", description: "Keep read-only access" },
          ],
        }],
      }],
    });
    host.flush();
    return t;
  };
  const twoOptTree = openApprovalRow(renderTwoOpt(), renderTwoOpt, "momento:q-two-opt");
  const promptNode = findOne(twoOptTree, (n) => n.props?.["data-t3-approval-prompt"] === "true");
  assert.equal(collectText(promptNode), "Grant prod-db write access for 1 hour?");
  const optDescNode = findOne(twoOptTree, (n) => n.props?.["data-t3-approval-option-descriptions"] === "true");
  const optDescText = JSON.stringify(optDescNode);
  assert.match(optDescText, /Approve/);
  assert.match(optDescText, /Allows INSERT\/UPDATE on prod-db/);
  assert.match(optDescText, /Deny/);
  assert.match(optDescText, /Keep read-only access/);
  host.cleanup();

  // 2. Host approval button label: acceptForSession -> "This session", acceptAlways -> "Always"
  const hostStore = {
    subscribeApprovals: () => () => {},
    getApprovalsForScope: () => [
      {
        requestId: "req-sess",
        chatKey: "hq0:t-1",
        title: "Session command",
        detail: "echo session",
        canRespond: true,
        isResponding: false,
        decisions: ["accept", "acceptForSession", "decline"],
      },
      {
        requestId: "req-always",
        chatKey: "hq0:t-1",
        title: "Always command",
        detail: "echo always",
        canRespond: true,
        isResponding: false,
        decisions: ["accept", "acceptAlways", "decline"],
      },
    ],
  };
  const hostBtn = makeStatefulReact();
  const renderHostBtn = () => {
    hostBtn.reset();
    const t = NativeBottomPill({
      React: hostBtn.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: hostStore,
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
    });
    hostBtn.flush();
    return t;
  };
  const hostBtnListTree = renderHostBtn();
  const hostBtnSessTree = openApprovalRow(hostBtnListTree, renderHostBtn, "host:req-sess");
  const sessBtn = findOne(hostBtnSessTree, (n) => n.props?.["data-t3-approval-decision"] === "acceptForSession");
  assert.equal(sessBtn?.props?.children, "Always allow");
  const backBtn = findOne(hostBtnSessTree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(backBtn);
  backBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const hostBtnAlwaysTree = openApprovalRow(renderHostBtn(), renderHostBtn, "host:req-always");
  const alwaysBtn = findOne(hostBtnAlwaysTree, (n) => n.props?.["data-t3-approval-decision"] === "acceptAlways");
  assert.equal(alwaysBtn?.props?.children, "Always allow (global)");
  hostBtn.cleanup();

  // 3. Steady refreshes faster than server latency must NOT starve updates
  let onRefresh;
  const slowClient = {
    listQuestions: () => new Promise((resolve) => {
      setTimeout(() => resolve([{
        id: "LIVE",
        title: "Live question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-live", prompt: "?", options: [{ id: "a", label: "A" }], allow_free_text: true }],
      }]), 60);
    }),
    listIssues: async () => [],
    startLiveUpdates: (opts) => {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };
  const hostLive = makeStatefulReact();
  const renderLive = () => {
    hostLive.reset();
    const t = NativeBottomPill({
      React: hostLive.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: slowClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      initialExpanded: true,
      initialTab: "input",
    });
    hostLive.flush();
    return t;
  };
  renderLive();
  for (let i = 0; i < 6; i++) {
    onRefresh();
    await new Promise((r) => setTimeout(r, 35));
  }
  const liveTree = renderLive();
  assert.ok(
    findOne(liveTree, (n) => n.props?.["data-t3-pill-question-id"] === "LIVE"),
    "LIVE question must appear even while events arrive faster than server latency",
  );
  hostLive.cleanup();
});

function pausedReason(tree) {
  const tip = findOne(tree, (n) => n.props?.role === "tooltip");
  return findOne(tip, (n) => n.props?.className === "t3-np-paused-reason")?.props.children.replace(/^Reason: /, "");
}

test("mo-sempen: the rounded strip clips its contents and the fixed tooltip leaves the dock in flow", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.ast-shell\s*\{[^}]*border-radius:[^}]*overflow: hidden;/);
  assert.match(css, /\.ast-shell\.is-closed\s*\{[^}]*border-radius: 999px;/);
  assert.match(css, /\.ast-tabs-wrap\s*\{[^}]*overflow-x: hidden;/);
  assert.match(css, /\.ast-tabs\s*\{[^}]*overflow-x: clip;[^}]*overflow-y: hidden;/);
  assert.match(css, /\.t3-np-paused-tooltip\s*\{[^}]*position: fixed;[^}]*calc\(100vw - 16px\)/);
  assert.match(css, /\.t3-np-paused-control\s*\{[^}]*flex: none;[^}]*width: 28px;[^}]*height: 28px;/);
});

test("mo-z8aefy: paused circle uses the approval tint and solid, high-contrast bars and border", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  const rule = css.match(/\.t3-np-paused-button\s*\{([^}]+)\}/)[1];
  assert.match(rule, /border: 1px solid currentColor;/);
  assert.match(rule, /border-radius: 999px;/);
  assert.match(rule, /background: color-mix\(in srgb, var\(--ast-amber\) 14%, transparent\);/);
  assert.match(css, /\.t3-np-paused-button:hover:not\(:disabled\),\s*\.t3-native-bottom-pill \.t3-np-paused-button:focus-visible\s*\{\s*background: color-mix\(in srgb, var\(--ast-amber\) 18%, transparent\);/);
  assert.match(css, /\.t3-np-paused-button:focus-visible,[^{]*\{\s*outline: 2px solid var\(--ast-blue\);/);
  const [, light, dark] = rule.match(/color: light-dark\((#[\da-f]{6}), (#[\da-f]{6})\);/);
  const rgb = (hex) => hex.slice(1).match(/../g).map((pair) => parseInt(pair, 16));
  const luminance = (channels) => {
    const [r, g, b] = channels.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  // Composite the normal and interactive tints over the pill's fallback card colours.
  for (const [bars, amber, card] of [[light, "#d97706", "#ffffff"], [dark, "#d4b04a", "#18181b"]]) {
    const base = rgb(card);
    for (const alpha of [0.14, 0.18]) {
      const fill = rgb(amber).map((c, i) => c * alpha + base[i] * (1 - alpha));
      const a = luminance(rgb(bars));
      const b = luminance(fill);
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, `${bars} on ${card} at ${alpha}`);
    }
  }
});

test("mo-sempen: empty pill tooltip follows the anchor and clamps to both viewport edges", async () => {
  const host = makeStatefulReact();
  const view = Object.assign(new EventTarget(), {
    innerHeight: 844,
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  const doc = { defaultView: view, documentElement: { clientWidth: 390 } };
  const anchor = { left: 181, width: 24, top: 690, bottom: 714 };
  const button = Object.assign(new EventTarget(), {
    ownerDocument: doc, closest: () => ({}), getBoundingClientRect: () => anchor,
    contains: () => false, matches: () => false,
  });
  const tip = Object.assign(new EventTarget(), {
    hidden: true, style: {}, dataset: {}, getBoundingClientRect: () => ({ width: 238, height: 72 }),
    contains: () => false, matches: () => false,
  });
  const fail = async () => { throw new Error("Offline"); };
  const apiClient = { listQuestions: fail, listIssues: fail, startLiveUpdates: () => () => {} };
  const render = () => {
    host.reset();
    NativeBottomPill({
      React: host.React, apiClient, silentRetryDelays: [],
      momentoOrigin: "https://momento.example.test",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      jsx(type, props, key) {
        if (props?.["data-t3-pill-paused"]) props.ref.current = button;
        if (props?.["data-t3-pill-paused-tooltip"]) props.ref.current = tip;
        return jsx(type, props, key);
      },
    });
    host.flush();
  };
  render();
  await new Promise((resolve) => setImmediate(resolve));
  render();
  button.dispatchEvent(new Event("mouseenter"));
  assert.equal(tip.hidden, false);
  assert.deepEqual(tip.style, { left: "74px", top: "610px" });
  for (const width of [390, 1280]) {
    doc.documentElement.clientWidth = width;
    anchor.left = 0;
    view.dispatchEvent(new Event("resize"));
    assert.equal(tip.style.left, "8px");
    anchor.left = width - anchor.width;
    view.dispatchEvent(new Event("scroll"));
    assert.equal(parseFloat(tip.style.left) + 238, width - 8);
  }
  button.dispatchEvent(new Event("mouseleave"));
  assert.equal(tip.hidden, true);
  button.dispatchEvent(new Event("focus"));
  assert.equal(tip.hidden, false);
  host.cleanup();
  assert.equal(tip.hidden, true);
});

test("mo-1qcpsl: degraded-only mode hides 0-count tabs/chevron/popover, keeps inline voice dock, and Retry resets backoff and recovers", async () => {
  const host = makeStatefulReact();
  let shouldFail = true;
  let resetBackoffCalls = 0;
  const fakeClient = {
    resetAuthBackoff() {
      resetBackoffCalls += 1;
    },
    async listQuestions() {
      if (shouldFail) throw new Error("Failed to fetch");
      return [{
        id: "q-rec",
        title: "Recovered question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-1", prompt: "Ready?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      if (shouldFail) throw new Error("Failed to fetch");
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = (extra = {}) => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      voiceDockActive: true,
      initialExpanded: true,
      silentRetryDelays: [],
      ...extra,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const degradedTree = renderPill();

  assert.equal(degradedTree.props["data-expanded"], "false", "degraded-only pill must never expand");
  assert.match(degradedTree.props.className, /\bis-collapsed\b/);
  assert.doesNotMatch(degradedTree.props.className, /\bis-expanded\b/);
  assert.equal(findOne(degradedTree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
  assert.equal(findOne(degradedTree, (n) => n.props?.["data-t3-pill-toggle"] === "true"), null);
  assert.equal(findNodes(degradedTree, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 0);
  assert.equal(findOne(degradedTree, (n) => n.props?.className === "t3-np-load-error"), null, "no separate stacked error box");

  const bar = findOne(degradedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(bar);
  assert.match(bar.props.className, /\bis-degraded\b/);
  assert.equal(bar.props["data-t3-pill-degraded"], "true");

  const pausedControl = findOne(bar, (n) => n.props?.className === "t3-np-paused-control");
  assert.ok(pausedControl);
  assert.equal(pausedControl.props.role, "status");
  const pausedButton = findOne(pausedControl, (n) => n.props?.["data-t3-pill-paused"] === "true");
  assert.ok(pausedButton);
  assert.equal(findOne(pausedButton, (n) => n.type === "svg")?.props?.children?.length, 2);
  const pausedTooltip = findOne(degradedTree, (n) => n.props?.["data-t3-pill-paused-tooltip"] === "true");
  assert.ok(degradedTree.props.children.includes(pausedTooltip), "the empty pill tooltip is a sibling of the clipped shell");
  assert.equal(pausedTooltip.props.id, pausedButton.props["aria-describedby"]);
  assert.equal(pausedTooltip.props.popover, "manual");
  assert.equal(pausedTooltip.props.role, "tooltip");
  assert.equal(pausedButton.props.children.props.stroke, "currentColor");
  assert.equal(findOne(pausedTooltip, (n) => n.type === "strong")?.props?.children, "Momento sync paused");
  assert.equal(findOne(pausedTooltip, (n) => n.props?.className === "t3-np-paused-action")?.props?.children, "Click to retry");
  assert.equal(findOne(pausedTooltip, (n) => n.props?.className === "t3-np-paused-reason")?.props?.children, "Reason: Failed to fetch");

  const voiceDock = findOne(bar, (n) => n.props?.["data-t3-native-voice-dock"] === "true");
  assert.ok(voiceDock, "inline voice dock must remain mounted in degraded-only mode");
  assert.equal(voiceDock.props["data-voice-dock-active"], "true");

  const retryBtn = findOne(pausedControl, (n) => n.props?.["data-t3-pill-retry"] === "true");
  assert.ok(retryBtn);
  assert.equal(retryBtn.props["aria-label"], "Retry Momento sync");

  // Retry resets auth backoff and recovers to non-zero Momento tabs (Momento hides 0-count tabs).
  shouldFail = false;
  retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(resetBackoffCalls, 1, "Retry must call resetAuthBackoff()");
  await new Promise((r) => setTimeout(r, 10));
  const recoveredTree = renderPill();
  const recoveredTabs = findNodes(recoveredTree, (n) => Boolean(n.props?.["data-t3-pill-tab"]));
  assert.deepEqual(
    recoveredTabs.map((n) => n.props["data-t3-pill-tab"]),
    ["input"],
  );
  assert.equal(findOne(recoveredTree, (n) => n.props?.["data-t3-pill-degraded"] === "true"), null);
  // Clicking the recovered Questions tab expands the panel and renders the collapse chevron.
  recoveredTabs[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedRecoveredTree = renderPill();
  assert.ok(findOne(expandedRecoveredTree, (n) => n.props?.["data-t3-pill-toggle"] === "true"));

  host.cleanup();
});

test("mo-1qcpsl: mixed degraded + local T3 host approvals renders only Approvals tab, paused circle, voice dock, and chevron", async () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-local-1", requestKind: "command", detail: "git status", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  const failingClient = {
    resetAuthBackoff() {},
    async listQuestions() { throw new Error("Failed to fetch"); },
    async listIssues() { throw new Error("Failed to fetch"); },
    startLiveUpdates() { return () => {}; },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: failingClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
      silentRetryDelays: [],
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const mixedTree = renderPill();

  assert.equal(findOne(mixedTree, (n) => n.props?.className === "t3-np-load-error"), null, "no separate stacked error box");
  const bar = findOne(mixedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(bar);
  assert.equal(bar.props["data-t3-pill-degraded"], undefined);

  const tabs = findNodes(bar, (n) => Boolean(n.props?.["data-t3-pill-tab"]));
  assert.deepEqual(tabs.map((n) => n.props["data-t3-pill-tab"]), ["approval"], "0-count Momento tabs must be hidden");
  assert.equal(tabs[0].props["data-t3-pill-approval-amber"], "true");

  const pausedControl = findOne(bar, (n) => n.props?.className === "t3-np-paused-control");
  assert.ok(pausedControl);
  const retryBtn = findOne(pausedControl, (n) => n.props?.["data-t3-pill-retry"] === "true");
  assert.ok(retryBtn);
  assert.equal(retryBtn.props["data-t3-pill-load-error"], "true");
  assert.equal(retryBtn.props.children.type, "svg");
  assert.equal(findOne(mixedTree, (n) => n.props?.className === "t3-np-paused-reason")?.props?.children, "Reason: Failed to fetch");

  assert.ok(findOne(bar, (n) => n.props?.["data-t3-native-voice-dock"] === "true"));
  assert.equal(findOne(bar, (n) => n.props?.["data-t3-pill-toggle"] === "true"), null, "mo-xtph1x: chevron hidden while collapsed");

  const stripOrder = (tree) => findOne(tree, (n) => n.props?.["data-t3-pill-bar"]).props.children
    .map((n) => n.props["data-t3-pill-tab"] || n.props.className);
  assert.deepEqual(stripOrder(mixedTree), ["approval", "t3-np-paused-control", "t3-composer-voice-dock t3-np-voice-dock"]);
  assert.ok(mixedTree.props.children.some((n) => n.props.role === "tooltip"));

  // Expanding via Approvals tab opens the Approvals list first; clicking the row opens the local host approval card.
  tabs[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.deepEqual(stripOrder(expandedTree), [...stripOrder(mixedTree), "ast-chev"], "expansion keeps the same in-flow dock and reveals collapse chevron");
  assert.equal(expandedTree.props["data-expanded"], "true");
  assert.ok(findOne(expandedTree, (n) => n.props?.["data-t3-pill-toggle"] === "true"));
  const detailTree = openApprovalRow(expandedTree, renderPill, "host:req-local-1");
  assert.ok(findOne(detailTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-local-1"));

  host.cleanup();
});

test("mo-1qcpsl: refresh failure with cached Momento items keeps items visible and shows Momento sync paused bar", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let shouldFail = false;
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals("hq0:t-1", [
    serialiseHostApproval(
      { requestId: "pending-1", requestKind: "command", detail: "git status", responseCapability: "live" },
      { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
    ),
  ], async () => ({ _tag: "Success" }));
  const cachedClient = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (shouldFail) throw new Error("Network lost");
      return [{
        id: "q-cached",
        title: "Cached question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      if (shouldFail) throw new Error("Network lost");
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: cachedClient,
      hostApprovalsStore,
      voiceDockActive: true,
      silentRetryDelays: [15, 25],
      silentRetryRandom: () => 0,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  shouldFail = true;
  onRefresh();
  await new Promise((r) => setTimeout(r, 10));
  // First transient blip retries silently without flashing "Momento sync paused".
  const retryingTree = renderPill();
  assert.equal(
    findOne(retryingTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    null,
    "single transient failure must retry silently before showing Momento sync paused",
  );
  // Wait for silent retries to exhaust against persistent failure.
  await new Promise((r) => setTimeout(r, 120));
  const pausedTree = renderPill();

  const errBar = findOne(pausedTree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  assert.ok(errBar, "compact sync paused control must appear when cached items exist");
  const errTxt = findOne(pausedTree, (n) => n.props?.className?.includes("t3-np-load-error-text"));
  assert.equal(errTxt?.props?.children, "Momento sync paused");
  assert.equal(findOne(pausedTree, (n) => n.props?.className === "t3-np-paused-reason")?.props?.children, "Reason: Network lost");
  assert.ok(findOne(errBar, (n) => n.props?.["data-t3-pill-retry"] === "true"));

  const tabs = findNodes(pausedTree, (n) => Boolean(n.props?.["data-t3-pill-tab"]));
  assert.deepEqual(tabs.map((n) => n.props["data-t3-pill-tab"]), ["input", "approval"]);
  const bar = findOne(pausedTree, (n) => n.props?.["data-t3-pill-bar"]);
  assert.deepEqual(bar.props.children.map((n) => n.props["data-t3-pill-tab"] || n.props.className),
    ["input", "approval", "t3-np-paused-control", "t3-composer-voice-dock t3-np-voice-dock"],
    "mo-b2j0lj + mo-xtph1x: all attention controls precede pause and voice; chevron hidden while collapsed");
  host.cleanup();
});

test("mo-1qcpsl R1: Retry in flight stays degraded with disabled Retrying button (voice idle and active), no 0-count tabs or empty popover", async () => {
  for (const voiceDockActive of [false, true]) {
    const host = makeStatefulReact();
    let mode = "fail";
    let resolveInFlight = null;
    const fakeClient = {
      resetAuthBackoff() {},
      listQuestions() {
        if (mode === "fail") return Promise.reject(new Error("Failed to fetch"));
        if (mode === "hang") {
          return new Promise((resolve) => {
            resolveInFlight = resolve;
          });
        }
        return Promise.resolve([]);
      },
      listIssues() {
        if (mode === "fail") return Promise.reject(new Error("Failed to fetch"));
        return Promise.resolve([]);
      },
      startLiveUpdates() {
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
        voiceDockActive,
        silentRetryDelays: [],
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 10));
    const degradedTree = renderPill();
    assert.ok(degradedTree, `pill must render in degraded state (voice=${voiceDockActive})`);

    mode = "hang";
    const retryBtn = findOne(degradedTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
    retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });

    const inFlightTree = renderPill();
    assert.ok(inFlightTree, `pill must NOT vanish while Retry is in flight (voice=${voiceDockActive})`);
    assert.equal(inFlightTree.props["data-expanded"], "false");
    assert.equal(findOne(inFlightTree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
    assert.equal(findNodes(inFlightTree, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 0, "no 0-count tabs while Retry is in flight");
    const bar = findOne(inFlightTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
    assert.equal(bar?.props?.["data-t3-pill-degraded"], "true");
    const inFlightRetryBtn = findOne(inFlightTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
    assert.equal(inFlightRetryBtn?.props?.disabled, true);
    assert.equal(inFlightRetryBtn?.props?.["aria-label"], "Retrying Momento sync");
    assert.equal(inFlightRetryBtn?.props?.["aria-busy"], true);

    // Settle Retry with partial failure (questions succeed empty, issues fail) -> stale loadError clears.
    mode = "recover";
    resolveInFlight([]);
    await new Promise((r) => setTimeout(r, 10));
    const afterTree = renderPill();
    if (!voiceDockActive) {
      assert.equal(afterTree, null, "pill hides after recovering empty with voice idle");
    } else {
      assert.equal(findOne(afterTree, (n) => n.props?.["data-t3-pill-degraded"] === "true"), null);
    }
    host.cleanup();
  }
});

test("mo-1qcpsl R1: Approvals popover open -> approval resolves -> degrades -> Retry does NOT reopen empty popover", async () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-exp-1", requestKind: "command", detail: "echo hi", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  let mode = "fail";
  const fakeClient = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (mode === "fail") throw new Error("Failed to fetch");
      return [];
    },
    async listIssues() {
      if (mode === "fail") throw new Error("Failed to fetch");
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
      silentRetryDelays: [],
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const mixedTree = renderPill();

  // Open Approvals popover
  findOne(mixedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.equal(expandedTree.props["data-expanded"], "true");

  // Approval resolves -> drops to degraded-only mode
  hostApprovalsStore.publishThreadApprovals("hq0:t-1", [], async () => ({ _tag: "Success" }));
  renderPill();
  const degradedTree = renderPill();
  assert.equal(degradedTree.props["data-expanded"], "false");
  assert.equal(findOne(degradedTree, (n) => n.props?.["data-t3-pill-degraded"] === "true") !== null, true);

  // Retry succeeds -> popover MUST stay closed (never reopen empty)
  mode = "recover";
  const retryBtn = findOne(degradedTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
  await retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const recoveredTree = renderPill();
  assert.equal(recoveredTree.props["data-expanded"], "false", "popover must NOT reopen empty after Retry");
  assert.equal(findOne(recoveredTree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
  host.cleanup();
});

test("mo-1qcpsl R1: mixed-state Approve/Deny works while Momento is unavailable, and questions ok + issues fail clears stale loadError", async () => {
  const host = makeStatefulReact();
  const decisions = [];
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-mix-1", requestKind: "command", detail: "npm test", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async (requestId, decision) => {
      decisions.push({ requestId, decision });
      return { _tag: "Success" };
    },
  );
  let issuesFail = true;
  let questionsFail = true;
  const fakeClient = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (questionsFail) throw new Error("Momento down");
      return [];
    },
    async listIssues() {
      if (issuesFail) throw new Error("Issues down");
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
      silentRetryDelays: [],
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const mixedTree = renderPill();
  assert.ok(findOne(mixedTree, (n) => n.props?.["data-t3-pill-retry"] === "true"));

  // Expand Approvals, open the approval row, and click Approve while Momento is unavailable.
  findOne(mixedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = openApprovalRow(renderPill(), renderPill, "host:req-mix-1");
  const approveBtn = findOne(expandedTree, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  assert.ok(approveBtn);
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(decisions, [{ requestId: "req-mix-1", decision: "accept" }]);

  // Partial recovery: questions succeeds, issues still fails -> feed error remains visible (mo-ajjo9e R2-4).
  questionsFail = false;
  issuesFail = true;
  const retryBtn = findOne(renderPill(), (n) => n.props?.["data-t3-pill-retry"] === "true");
  await retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const partialTree = renderPill();
  assert.ok(findOne(partialTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"), "feed failure must remain visible when only questions succeed");

  // Full recovery: both questions and issues succeed -> loadError clears.
  issuesFail = false;
  const retryBtn2 = findOne(partialTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
  await retryBtn2.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const recoveredTree = renderPill();
  assert.equal(findOne(recoveredTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null, "loadError must clear when both questions and issues succeed");
  host.cleanup();
});

test("mo-004jkk: native T3 approvals stay collapsed in pill bar and render unified structured approval card when expanded", async () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const calls = [];
  const cmdApproval = serialiseHostApproval(
    {
      requestId: "req-cmd-1",
      requestKind: "command",
      detail: "rm -rf /home/Storage/Projects/repositories/.data/tmp/cache",
      reason: "Clean build cache before running tests",
      appName: "Bash",
      fullAccessOverride: true,
      supportsFeedback: true,
      options: [
        { decision: "accept", label: "Allow once" },
        { decision: "acceptForSession", label: "Allow for session" },
        { decision: "decline", label: "Deny" },
      ],
      responseCapability: "live",
    },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [cmdApproval],
    async (requestId, decision, feedback) => {
      calls.push({ requestId, decision, feedback });
      return { _tag: "Success" };
    },
    "owner-cmd",
  );

  const renderPill = (extra = {}) => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
      disableLiveUpdates: true,
      ...extra,
    });
    host.flush();
    return t;
  };

  // Collapsed pill bar must NOT render inline approval cards or decision buttons.
  const collapsedTree = renderPill({ initialExpanded: false });
  assert.equal(collapsedTree.props["data-expanded"], "false");
  assert.equal(findOne(collapsedTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-1"), null);
  assert.equal(findOne(collapsedTree, (n) => n.props?.["data-t3-approval-decision"]), null);
  const approvalChip = findOne(collapsedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval");
  assert.ok(approvalChip);
  assert.equal(approvalChip.props["data-t3-pill-approval-amber"], "true");

  // Expand via clicking the yellow Approvals chip (real user flow) -> list first -> click row for detail card.
  approvalChip.props.onClick({ preventDefault() {}, stopPropagation() {} });
  let expandedTree = openApprovalRow(renderPill(), renderPill, "host:req-cmd-1");
  const card = findOne(expandedTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-1");
  assert.ok(card);
  // Kind badge uses clean Momento label without circular dot icon.
  const kindBadge = findOne(card, (n) => n.props?.["data-t3-approval-kind-badge"] === "true");
  assert.equal(kindBadge?.props?.children, "Host approval");
  // Title renders kind title when no custom title is supplied; appName renders in .mo-host-ap-app.
  const titleNode = findOne(card, (n) => n.props?.className?.includes("mo-host-ap-title"));
  assert.equal(titleNode?.props?.children, "Command approval");
  const appNode = findOne(card, (n) => n.props?.className === "mo-host-ap-app");
  assert.equal(appNode?.props?.children, "Bash");
  // Command renders in Momento <pre class="ast-code mo-host-ap-command"> and reason in .mo-host-ap-reason.
  const cmdBlock = findOne(card, (n) => n.props?.["data-t3-host-approval-command"] === "true");
  assert.ok(cmdBlock);
  assert.equal(cmdBlock.props.children.props.children, "rm -rf /home/Storage/Projects/repositories/.data/tmp/cache");
  const reasonNode = findOne(card, (n) => n.props?.className?.includes("mo-host-ap-reason"));
  assert.equal(reasonNode?.props?.children, "Clean build cache before running tests");
  // Raw detail is NOT duplicated outside the command block when identical to command.
  assert.equal(findOne(card, (n) => n.props?.className?.includes("mo-host-ap-detail")), null);

  // Action buttons preserve item.options labels and Momento button variants.
  const acceptBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  const sessionBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "acceptForSession");
  const declineBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "decline");
  assert.equal(acceptBtn?.props?.children, "Allow once");
  assert.match(acceptBtn?.props?.className ?? "", /ast-btn is-primary/);
  assert.equal(sessionBtn?.props?.children, "Allow for session");
  assert.equal(sessionBtn?.props?.className, "ast-btn");
  assert.equal(declineBtn?.props?.children, "Deny");
  assert.match(declineBtn?.props?.className ?? "", /ast-btn is-danger/);

  // Clicking accept dispatches decision cleanly without extra feedback input (1:1 Momento HostApprovalCard parity).
  assert.equal(findOne(card, (n) => n.props?.["data-t3-approval-reason"] === "req-cmd-1"), null);
  await acceptBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, [{ requestId: "req-cmd-1", decision: "accept", feedback: undefined }]);

  // Re-publish a second approval and verify decline dispatches cleanly.
  const cmdApproval2 = serialiseHostApproval(
    {
      requestId: "req-cmd-2",
      requestKind: "command",
      detail: "rm -rf build",
      supportsFeedback: true,
      options: [
        { decision: "accept", label: "Allow once" },
        { decision: "decline", label: "Deny" },
      ],
      responseCapability: "live",
    },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [cmdApproval2],
    async (requestId, decision, feedback) => {
      calls.push({ requestId, decision, feedback });
      return { _tag: "Success" };
    },
    "owner-cmd",
  );
  expandedTree = renderPill({ initialExpanded: true, initialTab: "approval" });
  expandedTree = openApprovalRow(
    expandedTree,
    () => renderPill({ initialExpanded: true, initialTab: "approval" }),
    "host:req-cmd-2",
  );
  const declineBtn2 = findOne(expandedTree, (n) => n.props?.["data-t3-approval-decision"] === "decline");
  await declineBtn2.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, [
    { requestId: "req-cmd-1", decision: "accept", feedback: undefined },
    { requestId: "req-cmd-2", decision: "decline", feedback: undefined },
  ]);

  host.cleanup();
});

test("mo-004jkk R1: preserves option warning/scope and shows unavailable notice when provider process is gone", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const staleApproval = serialiseHostApproval(
    {
      requestId: "req-cmd-warn",
      requestKind: "command",
      detail: "git push --force",
      options: [
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always",
          scope: "project",
          warning: "Applies to all threads in this project.",
        },
        { decision: "decline", label: "Deny" },
      ],
      responseCapability: "not_resumable",
    },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [staleApproval],
    async () => ({ _tag: "Success" }),
    "owner-warn",
  );

  const renderWarn = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };
  const tree = openApprovalRow(renderWarn(), renderWarn, "host:req-cmd-warn");

  const card = findOne(tree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-warn");
  assert.ok(card);
  // Title renders kind title when no custom title is supplied.
  assert.equal(findOne(card, (n) => n.props?.className?.includes("mo-host-ap-title"))?.props?.children, "Command approval");
  // S1: Scope attribute, tooltip, and warning note rendered for acceptAlways (label stays clean without scope suffix).
  const alwaysBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "acceptAlways");
  assert.ok(alwaysBtn);
  assert.equal(alwaysBtn.props.children, "Always");
  assert.equal(alwaysBtn.props["data-t3-approval-scope"], "project");
  assert.equal(alwaysBtn.props.title, "Scope: project - Applies to all threads in this project.");
  assert.equal(alwaysBtn.props.disabled, true);
  const warningNode = findOne(card, (n) => n.props?.["data-t3-approval-warning-for"] === "acceptAlways");
  assert.equal(warningNode?.props?.children, "Always: Applies to all threads in this project.");
  // S2: Disabled card notice matches upstream message when canRespond === false.
  const noticeNode = findOne(card, (n) => n.props?.["data-t3-approval-unavailable"] === "true");
  assert.equal(noticeNode?.props?.children, "Provider process is gone. Interrupt or restart the run to respond.");

  host.cleanup();
});

test("mo-2qrref: duration_select helper parsing, formatting, stops, and no 60m ceiling", () => {
  assert.equal(formatDurationLabel(300), "5 min");
  assert.equal(formatDurationLabel(900), "15 min");
  assert.equal(formatDurationLabel(3600), "1 hr");
  assert.equal(formatDurationLabel(5400), "1.5 hr");
  assert.equal(formatDurationLabel(14400), "4 hr");
  assert.equal(formatDurationLabel(86400), "24 hr");
  assert.equal(formatDurationLabel(172800), "2d");
  assert.equal(formatDurationInput(900), "15m");
  assert.equal(formatDurationInput(3600), "1h");
  assert.equal(formatDurationInput(5400), "90m");
  assert.equal(formatDurationInput(86400), "24h");
  assert.equal(formatDurationInput(172800), "2d");

  assert.deepEqual(parseCustomDurationInput("45"), { ok: true, secs: 2700 });
  assert.deepEqual(parseCustomDurationInput("75"), { ok: true, secs: 4500 });
  assert.deepEqual(parseCustomDurationInput("90m"), { ok: true, secs: 5400 });
  assert.deepEqual(parseCustomDurationInput("2h"), { ok: true, secs: 7200 });
  assert.deepEqual(parseCustomDurationInput("1.5h"), { ok: true, secs: 5400 });
  assert.deepEqual(parseCustomDurationInput("1d"), { ok: true, secs: 86400 });
  assert.deepEqual(parseCustomDurationInput("30s", { minSecs: 10 }), { ok: true, secs: 30 });
  assert.equal(parseCustomDurationInput("").ok, false);
  assert.equal(parseCustomDurationInput("0").ok, false);
  assert.equal(parseCustomDurationInput("-10m").ok, false);
  assert.equal(parseCustomDurationInput("abc").ok, false);
  assert.equal(parseCustomDurationInput("10s", { minSecs: 60 }).ok, false);
  assert.equal(parseCustomDurationInput("4h", { maxSecs: 7200 }).ok, false);

  const spec = resolveDurationControlSpec({ type: "duration_select", requested_secs: 4500, allow_custom: true });
  assert.ok(spec);
  assert.equal(spec.requestedSecs, 4500);
  assert.ok(spec.stops.includes(300), "must include 5m stop");
  assert.ok(spec.stops.includes(4500), "must merge requested non-stop value 75m");
  assert.ok(spec.stops.includes(86400), "must allow sliding up to 24h (no 60m ceiling)");
  assert.equal(spec.sliderMaxSecs >= 86400, true);
  assert.equal(nearestStopIndex(spec.stops, 4500), spec.stops.indexOf(4500));

  const specMins = resolveDurationControlSpec({
    type: "duration_select",
    default_minutes: 120,
    max_minutes: 2880,
    min_minutes: 10,
    allow_custom: true,
    presets: [20, 45].map((m) => ({ minutes: m })),
  });
  assert.equal(specMins.requestedSecs, 7200);
  assert.equal(specMins.minSecs, 600);
  assert.equal(specMins.maxSecs, 172800);
  assert.ok(specMins.stops.includes(1200));
  assert.ok(specMins.stops.includes(172800));
  assert.ok(!specMins.stops.includes(300), "respects explicit min_minutes");
  assert.equal(DEFAULT_DURATION_STOPS_SECS.includes(86400), true);

  const q = {
    id: "q-dur-override",
    approval: { title: "SSH Lease", controls: [{ type: "duration_select", requested_secs: 900 }] },
  };
  const bodyDefault = buildApprovalAnswerBody(q, { decision: "approved" });
  assert.equal(bodyDefault.approval_decision.granted.duration_seconds, 900);
  const bodyOverride = buildApprovalAnswerBody(q, {
    decision: "approved",
    grantedOverrides: { duration_seconds: 14400 },
  });
  assert.equal(bodyOverride.approval_decision.granted.duration_seconds, 14400);
});

test("mo-2qrref: duration slider pre-positions, slides down and up past 60m, syncs bidirectionally with custom input, rejects invalid values, stops propagation, and submits exact duration", async () => {
  const host = makeStatefulReact();
  const submitted = [];
  const client = {
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  const baseQ = {
    id: "q-dur-1",
    status: "open",
    thread_key: "hq0:t-1",
    title: "SSH Lease",
    approval: {
      title: "SSH lease",
      summary: "Temporary SSH access",
      controls: [{ type: "duration_select", requested_secs: 4500, allow_custom: true }], // 75m (custom non-stop)
    },
  };

  let tree = openApprovalRow(renderWith([baseQ]), () => renderWith([baseQ]), "momento:q-dur-1");
  const spec = resolveDurationControlSpec(baseQ.approval.controls[0]);
  let slider = findOne(tree, (n) => n.props?.["data-t3-duration-slider"] === "q-dur-1");
  let customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  let badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.ok(slider, "duration slider must render");
  assert.ok(customInput, "custom duration input must render");
  assert.equal(slider.props.value, spec.stops.indexOf(4500), "pre-positioned at requested 75m");
  assert.equal(customInput.props.value, "75m");
  assert.equal(badge.props.children, "1h 15m");

  // Slide down below 60m (5m)
  slider.props.onChange({ target: { value: String(spec.stops.indexOf(300)) } });
  tree = renderWith([baseQ]);
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.equal(customInput.props.value, "5m");
  assert.equal(badge.props.children, "5 min");

  // Slide up past 60m (24h = 86400s) — no 60m ceiling!
  slider = findOne(tree, (n) => n.props?.["data-t3-duration-slider"] === "q-dur-1");
  slider.props.onChange({ target: { value: String(spec.stops.indexOf(86400)) } });
  tree = renderWith([baseQ]);
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.equal(customInput.props.value, "24h");
  assert.equal(badge.props.children, "24 hr");

  // Type invalid value -> shows error & disables Approve
  customInput.props.onChange({ target: { value: "bogus" } });
  tree = renderWith([baseQ]);
  const errNode = findOne(tree, (n) => n.props?.["data-t3-duration-error"] === "q-dur-1");
  let approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.ok(errNode, "invalid custom input shows inline error");
  assert.equal(approveBtn.props.disabled, true, "Approve disabled while duration input invalid");

  // Type exact non-stop custom duration (e.g. 95m = 5700s) -> clears error, updates badge & keeps exact value
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  customInput.props.onChange({ target: { value: "95m" } });
  tree = renderWith([baseQ]);
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-duration-error"] === "q-dur-1"), null);
  badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.equal(badge.props.children, "1h 35m");

  // Propagation stop check on control wrapper, slider, and custom input
  const control = findOne(tree, (n) => n.props?.["data-t3-duration-control"] === "q-dur-1");
  slider = findOne(tree, (n) => n.props?.["data-t3-duration-slider"] === "q-dur-1");
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  let stopped = 0;
  const fakeEvent = { stopPropagation() { stopped += 1; }, preventDefault() {} };
  control.props.onClick(fakeEvent);
  control.props.onKeyDown(fakeEvent);
  slider.props.onKeyDown(fakeEvent);
  customInput.props.onKeyDown(fakeEvent);
  assert.equal(stopped, 4);

  // Double-submit guard & exact submitted duration_seconds payload
  approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  await Promise.all([
    approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }),
    approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }),
  ]);
  assert.equal(submitted.length, 1, "double-submit guard prevents duplicate POST");
  assert.equal(submitted[0].id, "q-dur-1");
  assert.equal(submitted[0].body.approval_decision.decision, "approved");
  assert.equal(submitted[0].body.approval_decision.granted.duration_seconds, 5700);

  host.cleanup();
});

test("mo-f3t2jh: interactive memory_slider and cpu_slider controls render, stop propagation, and submit overrides", async () => {
  const gib = 1024 ** 3;
  const host = makeStatefulReact();
  const submitted = [];
  const fakeClient = {
    async listQuestions() { return []; },
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() { return () => {}; },
    async dismissQuestion() { return { ok: true }; },
    async saveQuestionDraft() { return { ok: true }; },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  const baseQ = {
    id: "q-res-ui-1",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Increase Pod Resources",
    approval: {
      title: "Increase pod resources",
      summary: "Bump memory and CPU for build pod",
      controls: [
        {
          type: "memory_slider",
          label: "Memory limit",
          requested_bytes: 4 * gib,
          min_bytes: 1 * gib,
          max_bytes: 16 * gib,
          step_bytes: 1 * gib,
        },
        {
          type: "cpu_slider",
          label: "CPU limit",
          requested_milli: 2000,
          min_milli: 500,
          max_milli: 8000,
          step_milli: 500,
        },
      ],
    },
  };

  const memSpec = resolveMemoryControlSpec(baseQ.approval.controls[0]);
  const cpuSpec = resolveCpuControlSpec(baseQ.approval.controls[1]);
  let tree = openApprovalRow(renderWith([baseQ]), () => renderWith([baseQ]), "momento:q-res-ui-1");

  let memSlider = findOne(tree, (n) => n.props?.["data-t3-memory-slider"] === "q-res-ui-1");
  let memBadge = findOne(tree, (n) => n.props?.["data-t3-memory-badge"] === "q-res-ui-1");
  let cpuSlider = findOne(tree, (n) => n.props?.["data-t3-cpu-slider"] === "q-res-ui-1");
  let cpuBadge = findOne(tree, (n) => n.props?.["data-t3-cpu-badge"] === "q-res-ui-1");

  assert.ok(memSlider, "memory slider must render");
  assert.ok(cpuSlider, "cpu slider must render");
  assert.equal(memSlider.props.value, memSpec.stops.indexOf(4 * gib));
  assert.equal(memBadge.props.children, "4 GiB");
  assert.equal(cpuSlider.props.value, cpuSpec.stops.indexOf(2000));
  assert.equal(cpuBadge.props.children, "2.0 cores");

  // Slide memory UP above requested (8 GiB) and CPU UP above requested (4.0 cores)
  memSlider.props.onChange({ target: { value: String(memSpec.stops.indexOf(8 * gib)) } });
  cpuSlider.props.onChange({ target: { value: String(cpuSpec.stops.indexOf(4000)) } });
  tree = renderWith([baseQ]);

  memBadge = findOne(tree, (n) => n.props?.["data-t3-memory-badge"] === "q-res-ui-1");
  cpuBadge = findOne(tree, (n) => n.props?.["data-t3-cpu-badge"] === "q-res-ui-1");
  assert.equal(memBadge.props.children, "8 GiB");
  assert.equal(memBadge.props["data-t3-memory-value"], String(8 * gib));
  assert.equal(cpuBadge.props.children, "4.0 cores");
  assert.equal(cpuBadge.props["data-t3-cpu-value"], "4000");

  // Keyboard / click propagation stop checks
  const memCtrl = findOne(tree, (n) => n.props?.["data-t3-memory-control"] === "q-res-ui-1");
  const cpuCtrl = findOne(tree, (n) => n.props?.["data-t3-cpu-control"] === "q-res-ui-1");
  memSlider = findOne(tree, (n) => n.props?.["data-t3-memory-slider"] === "q-res-ui-1");
  cpuSlider = findOne(tree, (n) => n.props?.["data-t3-cpu-slider"] === "q-res-ui-1");
  let memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  let cpuInput = findOne(tree, (n) => n.props?.["data-t3-cpu-input"] === "q-res-ui-1");
  assert.ok(memInput, "memory numeric input must render");
  assert.ok(cpuInput, "cpu numeric input must render");
  assert.equal(memInput.props.value, "8");
  assert.equal(cpuInput.props.value, "4");

  // Fine-step buttons sync slider + numeric input
  const memInc = findOne(tree, (n) => n.props?.["data-t3-memory-inc"] === "q-res-ui-1");
  const cpuDec = findOne(tree, (n) => n.props?.["data-t3-cpu-dec"] === "q-res-ui-1");
  assert.ok(memInc && cpuDec, "stepper buttons must render");
  memInc.props.onClick({ stopPropagation() {} });
  cpuDec.props.onClick({ stopPropagation() {} });
  tree = renderWith([baseQ]);
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  cpuInput = findOne(tree, (n) => n.props?.["data-t3-cpu-input"] === "q-res-ui-1");
  assert.equal(memInput.props.value, "9");
  assert.equal(cpuInput.props.value, "3.5");

  // Manual human-readable numeric entry snaps to server step (step_bytes = 1 GiB -> 12.5 snaps to 12)
  memInput.props.onChange({ target: { value: "12.5" } });
  cpuInput.props.onChange({ target: { value: "5.5" } });
  tree = renderWith([baseQ]);
  memBadge = findOne(tree, (n) => n.props?.["data-t3-memory-badge"] === "q-res-ui-1");
  cpuBadge = findOne(tree, (n) => n.props?.["data-t3-cpu-badge"] === "q-res-ui-1");
  assert.equal(memBadge.props["data-t3-memory-value"], String(12 * gib));
  assert.equal(cpuBadge.props["data-t3-cpu-value"], "5500");

  // Out-of-range typing disables Approve and clamps cleanly on blur
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  memInput.props.onChange({ target: { value: "64" } });
  tree = renderWith([baseQ]);
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-memory-error"] === "q-res-ui-1"), "out-of-range memory shows error");
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved").props.disabled,
    true,
    "Approve must be disabled when memory input has an error",
  );
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  memInput.props.onBlur({
    relatedTarget: {
      getAttribute: (attr) => (attr === "data-t3-momento-decision" ? "approved" : null),
    },
  });
  tree = renderWith([baseQ]);
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  assert.equal(memInput.props.value, "16");

  // First click on Approve after blur-clamp is suppressed so user confirms clamped value
  let approveBtnAfterClamp = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.equal(approveBtnAfterClamp.props.disabled, false);
  await approveBtnAfterClamp.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(submitted.length, 0, "first Approve click after clamp must not submit silently");

  // Malformed number 9.9.9 shows valid-number error (not range error)
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  memInput.props.onChange({ target: { value: "9.9.9" } });
  tree = renderWith([baseQ]);
  const malformedErr = findOne(tree, (n) => n.props?.["data-t3-memory-error"] === "q-res-ui-1");
  assert.ok(malformedErr);
  const malformedErrText = Array.isArray(malformedErr.props?.children)
    ? malformedErr.props.children.join("")
    : String(malformedErr.props?.children ?? "");
  assert.match(malformedErrText, /valid positive number/i);

  // Set back to 8 GiB / 4 cores via input for submission check
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  memInput.props.onChange({ target: { value: "8" } });
  cpuInput = findOne(tree, (n) => n.props?.["data-t3-cpu-input"] === "q-res-ui-1");
  cpuInput.props.onChange({ target: { value: "4" } });
  tree = renderWith([baseQ]);

  let stopped = 0;
  const fakeEvent = { stopPropagation() { stopped += 1; }, preventDefault() {} };
  memCtrl.props.onClick(fakeEvent);
  memCtrl.props.onKeyDown(fakeEvent);
  memSlider.props.onKeyDown(fakeEvent);
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-1");
  cpuInput = findOne(tree, (n) => n.props?.["data-t3-cpu-input"] === "q-res-ui-1");
  memInput.props.onKeyDown(fakeEvent);
  cpuInput.props.onKeyDown(fakeEvent);
  cpuCtrl.props.onClick(fakeEvent);
  cpuCtrl.props.onKeyDown(fakeEvent);
  cpuSlider.props.onKeyDown(fakeEvent);
  assert.equal(stopped, 8);

  // Submit Approve -> verifies grantedOverrides sent
  const approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].id, "q-res-ui-1");
  assert.equal(submitted[0].body.approval_decision.decision, "approved");
  assert.equal(submitted[0].body.approval_decision.granted.memory_bytes, 8 * gib);
  assert.equal(submitted[0].body.approval_decision.granted.cpu_millis, 4000);

  host.cleanup();

  // Exact bounds that round at 3 decimals (1000 MiB, 8,000,000,000 bytes) must not mutate or error on unedited focus/blur
  const exactHost = makeStatefulReact();
  const unalignedQ = {
    id: "q-res-ui-exact",
    status: "open",
    thread_key: "hq0:t-1",
    approval: {
      title: "Exact resource bounds",
      controls: [
        { type: "memory_slider", requested_bytes: 1000 * 1024 * 1024, min_bytes: 1000 * 1024 * 1024, max_bytes: 8_000_000_000, step_bytes: 1000 * 1024 * 1024 },
        { type: "cpu_slider", requested_milli: 2250, min_milli: 500, max_milli: 8000, step_milli: 500 },
      ],
    },
  };
  const renderExact = () => {
    exactHost.reset();
    const t = NativeBottomPill({
      React: exactHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: [unalignedQ],
    });
    exactHost.flush();
    return t;
  };
  let exactTree = openApprovalRow(renderExact(), renderExact, "momento:q-res-ui-exact");
  const exactMemInput = findOne(exactTree, (n) => n.props?.["data-t3-memory-input"] === "q-res-ui-exact");
  assert.ok(exactMemInput, "exact memory input must render");
  exactMemInput.props.onBlur();
  exactTree = renderExact();
  assert.equal(findOne(exactTree, (n) => n.props?.["data-t3-memory-error"] === "q-res-ui-exact"), null);
  assert.equal(
    findOne(exactTree, (n) => n.props?.["data-t3-memory-badge"] === "q-res-ui-exact").props["data-t3-memory-value"],
    String(1000 * 1024 * 1024),
  );
  exactHost.cleanup();
});

test("mo-tp7pn0, mo-2hpb78: interactive grant_scope_select segmented bar renders, switches scope, uses persisted locale, handles roving keys, avoids stale badge, validates stale choice, and clears on submit", async () => {
  const host = makeStatefulReact();
  const submitted = [];
  let triggerRefresh = null;
  let currentQuestions = [];
  const fakeClient = {
    async listQuestions() { return currentQuestions; },
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates({ onRefresh }) {
      triggerRefresh = onRefresh;
      return () => {};
    },
    async dismissQuestion() { return { ok: true }; },
    async saveQuestionDraft() { return { ok: true }; },
  };

  const listeners = new Map();
  const storageMap = new Map();
  const fakeStorage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); },
  };
  const fakeWindow = {
    localStorage: fakeStorage,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: false,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  const baseQ = {
    id: "q-gws-ui-1",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Allow Google Workspace Gmail read access?",
    approval: {
      action: "gws_token",
      grant_scope: "one_shot",
      title: "Allow Google Workspace Gmail read access?",
      summary: "Agent pod requested read-only Gmail access.",
      controls: [
        {
          type: "grant_scope_select",
          id: "grant_scope",
          label: "Grant scope",
          options: ["one_shot", "same_thread", "thread_tree"],
          default_scope: "same_thread",
        },
      ],
    },
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  try {
    // Keep document.documentElement.lang as upstream "en" throughout
    globalThis.document = { documentElement: { lang: "en" } };
    globalThis.window = fakeWindow;
    currentQuestions = [baseQ];
    let tree = openApprovalRow(renderWith([baseQ]), () => renderWith([baseQ]), "momento:q-gws-ui-1");

    let ctrl = findOne(tree, (n) => n.props?.["data-t3-grant-scope-control"] === "q-gws-ui-1");
    assert.ok(ctrl, "grant_scope_select control must render");
    let oneShot = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot");
    let sameThread = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "same_thread");
    let threadTree = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "thread_tree");
    assert.equal(oneShot.props["aria-checked"], "false");
    assert.equal(oneShot.props.tabIndex, -1);
    assert.equal(sameThread.props["aria-checked"], "true");
    assert.equal(sameThread.props.tabIndex, 0);
    assert.equal(threadTree.props["aria-checked"], "false");
    assert.equal(threadTree.props.tabIndex, -1);
    assert.equal(oneShot.props.children, "One-shot");
    assert.equal(sameThread.props.children, "This thread");
    assert.equal(threadTree.props.children, "This thread & children");

    // Static scope badge reflects live selected scope (not stale q.approval.grant_scope)
    let scopeBadge = findOne(tree, (n) => n.props?.["data-ap-scope"] === "1");
    assert.equal(scopeBadge.props.children, "This thread");

    let helper = findOne(tree, (n) => n.props?.["data-t3-grant-scope-helper"] != null);
    assert.equal(helper.props["data-t3-grant-scope-helper"], "same_thread");

    // Event propagation stopped on wrapper and option click
    let stopped = 0;
    const fakeEvent = { stopPropagation() { stopped += 1; }, preventDefault() {} };
    ctrl.props.onClick(fakeEvent);
    ctrl.props.onKeyDown(fakeEvent);
    threadTree.props.onClick(fakeEvent);
    assert.equal(stopped, 3);

    tree = renderWith([baseQ]);
    oneShot = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot");
    sameThread = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "same_thread");
    threadTree = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "thread_tree");
    assert.equal(oneShot.props["aria-checked"], "false");
    assert.equal(sameThread.props["aria-checked"], "false");
    assert.equal(threadTree.props["aria-checked"], "true");
    helper = findOne(tree, (n) => n.props?.["data-t3-grant-scope-helper"] != null);
    assert.equal(helper.props["data-t3-grant-scope-helper"], "thread_tree");
    scopeBadge = findOne(tree, (n) => n.props?.["data-ap-scope"] === "1");
    assert.equal(scopeBadge.props.children, "This thread & children");

    // ArrowRight wraps from thread_tree -> one_shot and focuses target button
    let focusedSelector = null;
    const fakeParent = {
      querySelector(sel) {
        focusedSelector = sel;
        return { focus() {} };
      },
    };
    let arrowPrevented = false;
    threadTree.props.onKeyDown({
      key: "ArrowRight",
      preventDefault() { arrowPrevented = true; },
      stopPropagation() {},
      currentTarget: { parentElement: fakeParent },
    });
    assert.equal(arrowPrevented, true);
    assert.equal(focusedSelector, '[data-t3-grant-scope-option="one_shot"]');
    tree = renderWith([baseQ]);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot").props["aria-checked"], "true");

    // ArrowLeft wraps back one_shot -> thread_tree
    oneShot = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot");
    oneShot.props.onKeyDown({
      key: "ArrowLeft",
      preventDefault() {},
      stopPropagation() {},
      currentTarget: { parentElement: fakeParent },
    });
    assert.equal(focusedSelector, '[data-t3-grant-scope-option="thread_tree"]');
    tree = renderWith([baseQ]);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "thread_tree").props["aria-checked"], "true");

    // Switch to Thai via persisted localStorage key + storage event (document.documentElement.lang stays "en")
    assert.equal(readPersistedUiLocale({ storage: fakeStorage, windowObj: fakeWindow, documentObj: globalThis.document }), "en-GB");
    fakeStorage.setItem(STORAGE_KEY_UI_LOCALE, "th");
    fakeWindow.dispatchEvent({ type: "storage", key: STORAGE_KEY_UI_LOCALE });
    tree = renderWith([baseQ]);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot").props.children, "ครั้งเดียว");
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "same_thread").props.children, "เธรดนี้");
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "thread_tree").props.children, "เธรดนี้และเธรดลูก");
    assert.equal(findOne(tree, (n) => n.props?.["data-ap-scope"] === "1").props.children, "เธรดนี้และเธรดลูก");

    // Switch back to en-GB via custom locale-change event
    fakeStorage.setItem(STORAGE_KEY_UI_LOCALE, "en-GB");
    fakeWindow.dispatchEvent({ type: UI_LOCALE_CHANGE_EVENT, detail: { locale: "en-GB" } });
    tree = renderWith([baseQ]);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot").props.children, "One-shot");

    // Stale stored selection: remove thread_tree from options -> falls back to default_scope ("same_thread")
    const narrowedQ = {
      ...baseQ,
      approval: {
        ...baseQ.approval,
        controls: [
          {
            type: "grant_scope_select",
            id: "grant_scope",
            label: "Grant scope",
            options: ["one_shot", "same_thread"],
            default_scope: "same_thread",
          },
        ],
      },
    };
    currentQuestions = [narrowedQ];
    assert.equal(typeof triggerRefresh, "function", "startLiveUpdates should register onRefresh");
    triggerRefresh();
    await new Promise((r) => setTimeout(r, 10));
    tree = renderWith([narrowedQ]);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "thread_tree"), null, "removed option must not render after refresh");
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "same_thread").props["aria-checked"], "true");
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-grant-scope-helper"] != null).props["data-t3-grant-scope-helper"], "same_thread");
    assert.equal(findOne(tree, (n) => n.props?.["data-ap-scope"] === "1").props.children, "This thread");

    // Submit Approve on narrowed question -> sends fallback "same_thread", never stale "thread_tree"
    const approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
    await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].id, "q-gws-ui-1");
    assert.equal(submitted[0].body.approval_decision.decision, "approved");
    assert.equal(submitted[0].body.approval_decision.granted.grant_scope, "same_thread");

    // Post-submit cleanup: confirm grantScopeById[q.id] is deleted in the submit handler
    const pillSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/native-bottom-pill.mjs"), "utf8");
    const submitIdx = pillSrc.indexOf("setCpuMillisById((prev) => {");
    const cleanupSlice = pillSrc.slice(submitIdx, submitIdx + 450);
    assert.match(cleanupSlice, /setGrantScopeById\(\(prev\) => \{\s*if \(!\(question\.id in prev\)\) return prev;\s*const next = \{ \.\.\.prev \};\s*delete next\[question\.id\];\s*return next;\s*\}\);/);
    host.cleanup();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("mo-2qrref R1: real Momento duration_select contract (allow_custom false/true), label, bounds, and safe integer checks", () => {
  // Nit: formatDurationLabel rounding never produces "60 min" or "1h 60m"
  assert.equal(formatDurationLabel(3599), "59m 59s");
  assert.notEqual(formatDurationLabel(3599), "60 min");
  assert.equal(formatDurationLabel(7199), "1h 59m 59s");
  assert.notEqual(formatDurationLabel(7199), "1h 60m");
  assert.equal(formatDurationLabel(86399), "23h 59m 59s");
  assert.equal(formatDurationLabel(172799), "1d 23h 59m 59s");

  // S2: Huge / non-safe-integer durations report out of range, NOT "greater than 0"
  const hugeDays = parseCustomDurationInput("99999999999999999999d");
  assert.equal(hugeDays.ok, false);
  assert.match(hugeDays.error, /out of range/i);
  assert.doesNotMatch(hugeDays.error, /greater than 0/i);

  const fourHundredDigits = parseCustomDurationInput(`${"9".repeat(400)}s`);
  assert.equal(fourHundredDigits.ok, false);
  assert.match(fourHundredDigits.error, /out of range/i);
  assert.doesNotMatch(fourHundredDigits.error, /greater than 0/i);

  // Compound duration parsing
  assert.deepEqual(parseCustomDurationInput("2h 30m"), { ok: true, secs: 9000 });
  assert.deepEqual(parseCustomDurationInput("1d 2h 15m"), { ok: true, secs: 94500 });
  assert.deepEqual(parseCustomDurationInput("1h30m"), { ok: true, secs: 5400 });
  assert.equal(parseCustomDurationInput("2h 30m", { maxSecs: 7200 }).ok, false);

  // B1: Real Momento contract with allow_custom: false
  const presetOnlyControl = {
    id: "lease_duration",
    type: "duration_select",
    label: "SSH lease duration",
    options_secs: [900, 1800, 3600],
    requested_secs: 900,
    min_secs: 60,
    max_secs: 3600,
    allow_custom: false,
  };
  const presetSpec = resolveDurationControlSpec(presetOnlyControl);
  assert.equal(presetSpec.label, "SSH lease duration");
  assert.equal(presetSpec.allowCustom, false);
  assert.deepEqual(presetSpec.stops, [900, 1800, 3600], "must use ONLY options_secs when allow_custom is false");
  assert.equal(
    parseCustomDurationInput("45m", {
      minSecs: presetSpec.minSecs,
      maxSecs: presetSpec.maxSecs,
      allowCustom: false,
      allowedSecs: presetSpec.stops,
    }).ok,
    false,
    "non-preset value must be rejected when allow_custom is false",
  );
  assert.equal(validateDurationValue(2700, presetSpec) !== null, true);
  assert.equal(validateDurationValue(1800, presetSpec), null);

  // B1: Real Momento contract with allow_custom: true
  const customAllowedControl = {
    id: "lease_duration",
    type: "duration_select",
    label: "Access window",
    options_secs: [900, 1800, 3600],
    requested_secs: 900,
    min_secs: 60,
    max_secs: 14400,
    allow_custom: true,
  };
  const customSpec = resolveDurationControlSpec(customAllowedControl);
  assert.equal(customSpec.label, "Access window");
  assert.equal(customSpec.allowCustom, true);
  assert.ok(customSpec.stops.includes(300), "merged defaults include 5m");
  assert.ok(customSpec.stops.includes(14400), "merged stops go up to max_secs");
  assert.ok(!customSpec.stops.includes(21600), "stops stay within max_secs");
  assert.deepEqual(
    parseCustomDurationInput("45m", { minSecs: customSpec.minSecs, maxSecs: customSpec.maxSecs }),
    { ok: true, secs: 2700 },
  );
  assert.deepEqual(
    parseCustomDurationInput("2h 30m", { minSecs: customSpec.minSecs, maxSecs: customSpec.maxSecs }),
    { ok: true, secs: 9000 },
  );
  assert.equal(
    parseCustomDurationInput("5h", { minSecs: customSpec.minSecs, maxSecs: customSpec.maxSecs }).ok,
    false,
  );

  // S1: buildApprovalAnswerBody uses resolveDurationControlSpec so non-requested_secs alias never silently drops duration_seconds
  const legacyAliasQ = {
    id: "q-legacy-alias",
    approval: {
      title: "Lease",
      controls: [{ type: "duration_select", default_minutes: 30, allow_custom: true }],
    },
  };
  const aliasBody = buildApprovalAnswerBody(legacyAliasQ, { decision: "approved" });
  assert.equal(aliasBody.approval_decision.granted.duration_seconds, 1800);
});

test("mo-2qrref R1 UI: allow_custom false hides input, initial out-of-bounds disables Approve, state isolated per card, maxSecs enforced, and Decline sends empty granted", async () => {
  const host = makeStatefulReact();
  const submitted = [];
  const client = {
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  // B1/B3: allow_custom: false hides custom input, renders control.label, only reaches options_secs
  const presetQ = {
    id: "q-preset-only",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Prod SSH",
    approval: {
      title: "Prod SSH",
      controls: [{
        id: "duration",
        type: "duration_select",
        label: "Lease window",
        options_secs: [900, 1800, 3600],
        requested_secs: 900,
        min_secs: 60,
        max_secs: 3600,
        allow_custom: false,
      }],
    },
  };
  const presetTree = openApprovalRow(renderWith([presetQ]), () => renderWith([presetQ]), "momento:q-preset-only");
  const presetControl = findOne(presetTree, (n) => n.props?.["data-t3-duration-control"] === "q-preset-only");
  assert.ok(presetControl);
  const labelNode = findOne(presetControl, (n) => n.props?.className === "mo-ap-control-label");
  assert.equal(labelNode?.props?.children, "Lease window");
  assert.equal(findOne(presetTree, (n) => n.props?.["data-t3-duration-input"] === "q-preset-only"), null, "custom input hidden when allow_custom is false");
  const presetSlider = findOne(presetTree, (n) => n.props?.["data-t3-duration-slider"] === "q-preset-only");
  assert.equal(presetSlider.props.min, 0);
  assert.equal(presetSlider.props.max, 2);

  // S3: Initial out-of-bounds requested_secs shows error and disables Approve immediately
  const hostOob = makeStatefulReact();
  const oobQ = {
    id: "q-oob",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Out of bounds",
    approval: {
      title: "Out of bounds",
      controls: [{
        id: "duration",
        type: "duration_select",
        label: "Lease",
        options_secs: [900, 1800, 3600],
        requested_secs: 7200,
        min_secs: 60,
        max_secs: 3600,
        allow_custom: true,
      }],
    },
  };
  const renderOob = () => {
    hostOob.reset();
    const t = NativeBottomPill({
      React: hostOob.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: [oobQ],
    });
    hostOob.flush();
    return t;
  };
  const oobTree = openApprovalRow(renderOob(), renderOob, "momento:q-oob");
  assert.ok(findOne(oobTree, (n) => n.props?.["data-t3-duration-error"] === "q-oob"));
  const oobApprove = findOne(oobTree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.equal(oobApprove.props.disabled, true, "Approve must be disabled for out-of-bounds initial requested_secs");
  hostOob.cleanup();

  // Mutation-caught cases 1, 2, 3: two cards, maxSecs enforced, Decline sends granted: {}
  const host2 = makeStatefulReact();
  const renderTwo = (questions) => {
    host2.reset();
    const tree = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host2.flush();
    return tree;
  };
  const cardA = {
    id: "q-card-a",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Card A",
    approval: {
      title: "Card A",
      controls: [{
        id: "d-a",
        type: "duration_select",
        label: "Duration A",
        options_secs: [900, 1800, 3600],
        requested_secs: 900,
        min_secs: 60,
        max_secs: 3600,
        allow_custom: true,
      }],
    },
  };
  const cardB = {
    id: "q-card-b",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Card B",
    approval: {
      title: "Card B",
      controls: [{
        id: "d-b",
        type: "duration_select",
        label: "Duration B",
        options_secs: [600, 1800, 7200],
        requested_secs: 1800,
        min_secs: 60,
        max_secs: 7200,
        allow_custom: true,
      }],
    },
  };

  let twoTree = openApprovalRow(renderTwo([cardA, cardB]), () => renderTwo([cardA, cardB]), "momento:q-card-a");
  // Mutation 2: typing value above max_secs (2h > 1h max) disables Card A Approve & shows error
  const inputA = findOne(twoTree, (n) => n.props?.["data-t3-duration-input"] === "q-card-a");
  inputA.props.onChange({ target: { value: "2h" } });
  twoTree = renderTwo([cardA, cardB]);
  const domA = findOne(twoTree, (n) => n.props?.["data-t3-momento-approval-id"] === "q-card-a");
  assert.ok(findOne(domA, (n) => n.props?.["data-t3-duration-error"] === "q-card-a"));
  assert.equal(findOne(domA, (n) => n.props?.["data-t3-momento-decision"] === "approved").props.disabled, true);
  // Navigate back to list and open Card B -> Card B is completely unaffected (keeps 30m, no error, Approve enabled)
  findOne(twoTree, (n) => n.props?.["data-t3-pill-back-list"] === "true").props.onClick({ preventDefault() {}, stopPropagation() {} });
  twoTree = openApprovalRow(renderTwo([cardA, cardB]), () => renderTwo([cardA, cardB]), "momento:q-card-b");
  const domB = findOne(twoTree, (n) => n.props?.["data-t3-momento-approval-id"] === "q-card-b");
  assert.equal(findOne(domB, (n) => n.props?.["data-t3-duration-error"] === "q-card-b"), null);
  assert.equal(findOne(domB, (n) => n.props?.["data-t3-duration-badge"] === "q-card-b").props.children, "30 min");
  assert.equal(findOne(domB, (n) => n.props?.["data-t3-momento-decision"] === "approved").props.disabled, false);

  // Mutation 3: Clicking Decline on Card B sends granted: {} (never duration_seconds)
  const declineB = findOne(domB, (n) => n.props?.["data-t3-momento-decision"] === "declined");
  await declineB.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].id, "q-card-b");
  assert.equal(submitted[0].body.approval_decision.decision, "declined");
  assert.deepEqual(submitted[0].body.approval_decision.granted, {});

  host.cleanup();
  host2.cleanup();
});

test("mo-h1d9zw: 1:1 Momento visual parity (inline SVG icons, zero innerHTML, compact shell widths, full scrollable questions list, and scanHiddenChars)", async () => {
  // 1. Zero innerHTML / dangerouslySetInnerHTML anywhere in src/native-bottom-pill.mjs
  const src = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.mjs"), "utf8");
  assert.doesNotMatch(src, /\.innerHTML\b/);
  assert.doesNotMatch(src, /\bdangerouslySetInnerHTML\b/);

  // 2. scanHiddenChars flags zero-width & BiDi control chars while keeping LF/TAB
  const clean = scanHiddenChars("npm test\n\tok");
  assert.equal(clean.hasHiddenChars, false);
  const sneaky = scanHiddenChars("rm -rf \u202Ebuild\u200B");
  assert.equal(sneaky.hasHiddenChars, true);
  assert.ok(sneaky.segments.some((s) => s.kind === "hidden" && s.code === "U+202E"));
  assert.ok(sneaky.segments.some((s) => s.kind === "hidden" && s.code === "U+200B"));

  // 3. Shell width classes (.is-closed / default 420px / .is-wide 580px) + inline SVG icons in all tabs
  const host = makeStatefulReact();
  const dismissedIds = [];
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion(id) {
      dismissedIds.push(id);
      return { ok: true };
    },
  };
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-hc", requestKind: "command", detail: "echo hi\u200Bworld", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
    "owner-hc",
  );
  const initialIssues = [
    { id: "mo-act-1", title: "Port widget", status: "in_progress", thread_key: "hq0:t-1", provider: "claude", model: "claude-opus-4-6" },
    { id: "mo-wait-1", title: "Deploy staging", status: "blocked_on_owner", thread_key: "hq0:t-1", provider: "gemini", model: "gemini-4-neon" },
  ];
  const initialQuestions = [
    {
      id: "q-list-1",
      title: "First question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-a", prompt: "Pick one", options: [{ id: "o1", label: "One" }], allow_free_text: true }],
    },
    {
      id: "q-list-2",
      title: "Second question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-b", prompt: "Pick two", options: [{ id: "o2", label: "Two" }], allow_free_text: true }],
    },
  ];

  const renderPill = (overrides = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", projectKey: "ThomasMcFarlane/t3-infinity" },
      initialIssues,
      initialQuestions,
      disableLiveUpdates: true,
      ...overrides,
    });
    host.flush();
    return tree;
  };

  // Collapsed -> .ast-shell.is-closed, all 4 non-zero tabs have inline SVG icons
  const closedTree = renderPill({ initialExpanded: false });
  assert.equal(closedTree.props["data-pill-kind"], "native");
  const closedShell = findOne(closedTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.match(closedShell.props.className, /\bis-closed\b/);
  for (const tabId of ["own", "waiting", "input", "approval"]) {
    const tabBtn = findOne(closedTree, (n) => n.props?.["data-t3-pill-tab"] === tabId);
    assert.ok(tabBtn, `tab ${tabId} must render when count > 0`);
    assert.ok(findOne(tabBtn, (n) => n.type === "svg"), `tab ${tabId} must render an inline SVG icon`);
  }

  // Click Active tab -> compact 420px shell (NOT .is-wide) + .is-fade animation + collapse SVG chevron
  findOne(closedTree, (n) => n.props?.["data-t3-pill-tab"] === "own").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const activeTree = renderPill();
  const activeShell = findOne(activeTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.doesNotMatch(activeShell.props.className, /\bis-closed\b/);
  assert.doesNotMatch(activeShell.props.className, /\bis-wide\b/);
  const activePanel = findOne(activeTree, (n) => n.props?.["data-t3-pill-popover"] === "true");
  assert.match(activePanel.props.className, /\bis-fade\b/);
  const chevBtn = findOne(activeTree, (n) => n.props?.["data-t3-pill-toggle"] === "true");
  assert.ok(findOne(chevBtn, (n) => n.type === "svg"), "collapse button must render inline SVG chevron");

  // Click Questions tab -> compact 420px list first (NOT .is-wide), clicking row widens to .is-wide (580px) detail view with Dismiss
  findOne(activeTree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
  let qTree = renderPill();
  const qListShell = findOne(qTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.doesNotMatch(qListShell.props.className, /\bis-wide\b/, "Questions compact list stays compact (420px)");
  const rows = findNodes(qTree, (n) => Boolean(n.props?.["data-t3-pill-question-row"]));
  assert.equal(rows.length, 2);
  rows[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  qTree = renderPill();
  const qDetailShell = findOne(qTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.match(qDetailShell.props.className, /\bis-wide\b/, "Question detail view widens to 580px");
  // Dismiss first question -> removes q-list-1 while q-list-2 stays visible
  const dismissFirst = findOne(qTree, (n) => n.props?.["data-t3-pill-action"] === "dismiss");
  assert.ok(dismissFirst);
  await dismissFirst.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(dismissedIds, ["q-list-1"]);

  // Click Approvals tab -> list first, then open row -> hidden-char warning & badge render on HostApprovalCard
  findOne(qTree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const apprTree = openApprovalRow(renderPill(), renderPill, "host:req-hc");
  const hcCard = findOne(apprTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-hc");
  assert.ok(hcCard);
  assert.ok(findOne(hcCard, (n) => n.props?.className?.includes("mo-host-ap-hidden-warning")), "hidden-char alert must render");
  assert.ok(findOne(hcCard, (n) => n.props?.["data-hidden-char"] === "U+200B"), "hidden-char badge must highlight U+200B");

  host.cleanup();
});

test("mo-h1d9zw R2 fixes (findings 2-8): canonical /p/ URLs, hidden-char scan on labels/project/thread, --ast-fill & light-on-dark-OS CSS, height animation, layout parity, and supportsFeedback gating", async () => {
  // Finding 2: canonical Momento issue URLs use /p/<owner>%2F<repo>/issues/<id> (never /projects/...)
  assert.equal(
    buildCanonicalIssueUrl("https://momento.dynacom.dev", "ThomasMcFarlane/t3-infinity", "mo-h1d9zw"),
    "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-h1d9zw",
  );
  assert.equal(
    buildCanonicalIssueUrl("https://momento.dynacom.dev/", "DynacomSolutions/Momento", "mo-123"),
    "https://momento.dynacom.dev/p/DynacomSolutions%2FMomento/issues/mo-123",
  );

  // Helper formatters match original Momento verbatim
  assert.equal(formatActionBadge("ssh_lease"), "SSH lease");
  assert.equal(formatGrantScope("same_thread"), "Same thread");
  assert.equal(formatGrantScope("one_shot"), "One-shot");
  assert.equal(formatGrantScope("thread_tree"), "This thread & children");
  const baseNow = Date.parse("2026-12-26T12:00:00Z");
  assert.equal(formatElapsedClock("2026-12-26T11:56:48Z", baseNow), "3m 12s");
  assert.equal(formatElapsedClock("2026-12-26T11:59:15Z", baseNow), "45s");
  const expLive = formatExpiryCountdown("2026-12-26T12:01:30Z", baseNow);
  assert.equal(expLive.label, "Expires in 1m 30s");
  assert.equal(expLive.urgent, true);
  assert.equal(expLive.expired, false);
  const expPast = formatExpiryCountdown("2026-12-26T11:59:00Z", baseNow);
  assert.equal(expPast.label, "Expired");
  assert.equal(expPast.expired, true);

  // Findings 4, 5, 6, 8: CSS checks (no prefers-color-scheme override, --ast-fill uses --accent not --popover, height animation, prompt weight 450)
  const cssPath = path.join(__dirname, "..", "src", "native-bottom-pill.css");
  const cssText = fs.readFileSync(cssPath, "utf8");
  assert.doesNotMatch(cssText, /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/, "CSS must NEVER override light T3 on dark OS via prefers-color-scheme");
  assert.match(cssText, /--ast-fill:\s*var\(--bg-hover,\s*var\(--accent,/);
  assert.doesNotMatch(cssText, /--ast-fill:[^\n;]*--popover/, "--ast-fill must NOT fall through to --popover");
  assert.doesNotMatch(cssText, /\.ast-shell\.is-height-anim/);
  assert.match(cssText, /\.ast-shell\.is-collapsing\s*>\s*\.ast-panel/);
  assert.match(cssText, /\.ast-qtitle[\s\S]*?font-weight:\s*450;/);

  // Findings 2, 3, 6, 7: Render NativeBottomPill in thread scope and verify every tab
  const host = makeStatefulReact();
  let answerCalls = 0;
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { answerCalls += 1; return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-r2",
    [
      serialiseHostApproval(
        {
          requestId: "req-bidi",
          requestKind: "command",
          detail: "echo ok",
          supportsFeedback: false,
          options: [
            { decision: "accept", label: "Allow" },
            { decision: "decline", label: "De\u202Eny\u200B" },
          ],
          responseCapability: "live",
        },
        {
          chatKey: "hq0:t-r2",
          environmentId: "hq0",
          threadId: "t-r2",
          projectName: "Repo\u200BName",
          threadTitle: "Thread\u202ETitle",
          canOperate: true,
        },
      ),
    ],
    async () => ({ _tag: "Success" }),
    "owner-r2",
  );

  const nowIsoMinus3m12s = new Date(Date.now() - (3 * 60 + 12) * 1000).toISOString();
  const futureExpiry = new Date(Date.now() + 90_000).toISOString();
  const expiredExpiry = new Date(Date.now() - 30_000).toISOString();

  const initialIssues = [
    {
      id: "mo-act-r2",
      title: "Implement parity",
      status: "in_progress",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      lease_thread_link: "t3-thread://v2/hq0/t-r2",
      started_at: nowIsoMinus3m12s,
      provider: "claude",
      model: "claude-opus-4-6",
    },
    {
      id: "mo-wait-r2",
      title: "Await review",
      status: "blocked_on_owner",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      lease_thread_link: "t3-thread://v2/hq0/t-r2",
      started_at: nowIsoMinus3m12s,
      provider: "gemini",
      model: "gemini-4-neon",
    },
  ];
  const initialQuestions = [
    {
      id: "q-r2-1",
      title: "Layout check",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      prompts: [
        {
          id: "p-r2-1",
          prompt: "Which strategy should we ship?",
          options: [
            { id: "opt-rec", label: "Direct port", description: "Matches Momento verbatim", recommended: true },
            { id: "opt-alt", label: "Hybrid", description: "Partial reuse" },
          ],
          allow_free_text: true,
        },
      ],
    },
    {
      id: "qa-live-r2",
      title: "SSH lease on prod-db",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      asked_by: "claude-opus-4-6",
      approval: {
        action: "ssh_lease",
        title: "SSH lease on prod-db",
        summary: "Inspect replication lag",
        reason: "Read-only diagnostic session",
        grant_scope: "same_thread",
        expires_at: futureExpiry,
        subject: { node: "hq0" },
        target: { host: "prod-db" },
        controls: [{ id: "dur", type: "duration_select", label: "Lease duration", requested_secs: 1800, min_secs: 300, max_secs: 7200, allow_custom: true }],
      },
    },
    {
      id: "qa-expired-r2",
      title: "Expired SSH lease",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      approval: {
        action: "ssh_lease",
        title: "Expired SSH lease",
        grant_scope: "one_shot",
        expires_at: expiredExpiry,
        target: { host: "eu3" },
        controls: [],
      },
    },
  ];

  const hosts = [host];
  const makePillRenderer = (overrides = {}) => {
    const localHost = makeStatefulReact();
    hosts.push(localHost);
    return () => {
      localHost.reset();
      const tree = NativeBottomPill({
        React: localHost.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        hostApprovalsStore,
        context: {
          chatKey: "hq0:t-r2",
          threadId: "t-r2",
          environmentId: "hq0",
          scope: "thread",
          projectKey: "ThomasMcFarlane/t3-infinity",
          threadTitle: "Fix R2 parity",
          threadTitles: { "hq0:t-r2": "Fix R2 parity" },
        },
        initialIssues,
        initialQuestions,
        disableLiveUpdates: true,
        ...overrides,
      });
      localHost.flush();
      return tree;
    };
  };
  const renderPill = (overrides = {}) => makePillRenderer(overrides)();

  // A. Questions tab: list-first -> click row -> description nested inside .ast-qopt-label, Recommended sibling in .ast-qopt-text, T3 link in thread scope
  const renderQ = makePillRenderer({ initialExpanded: true, initialTab: "input" });
  const qTree = openQuestionRow(renderQ(), renderQ, "q-r2-1");
  const recOpt = findOne(qTree, (n) => n.props?.["data-t3-pill-option-id"] === "opt-rec");
  assert.ok(recOpt);
  assert.equal(recOpt.props.role, "radio");
  const optText = findOne(recOpt, (n) => n.props?.className === "ast-qopt-text");
  const optLabel = findOne(optText, (n) => n.props?.className === "ast-qopt-label");
  assert.ok(findOne(optLabel, (n) => n.props?.className?.includes("ast-qopt-desc")), "option description MUST live inside .ast-qopt-label (under label)");
  assert.ok(findOne(optText, (n) => n.props?.className === "ast-qopt-rec"), "Recommended badge MUST be sibling inside .ast-qopt-text");
  assert.equal(findOne(optLabel, (n) => n.props?.className === "ast-qopt-rec"), null, "Recommended badge must not be inside .ast-qopt-label");
  assert.equal(findOne(qTree, (n) => n.props?.["data-t3-composer-attach"] === "true"), null, "Dead attach button must not be rendered");
  assert.equal(findOne(qTree, (n) => n.props?.["data-t3-composer-voice"] === "true"), null, "Dead voice button must not be rendered");
  assert.ok(findOne(qTree, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "T3 thread link must render in thread scope");

  // B. Approvals tab (list-first -> click each row to inspect detail card):
  const renderAppr = makePillRenderer({ initialExpanded: true, initialTab: "approval" });
  const apprBidiTree = openApprovalRow(renderAppr(), renderAppr, "host:req-bidi");
  // Finding 3: hidden chars scanned on button label, projectName, and threadTitle
  const bidiCard = findOne(apprBidiTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-bidi");
  assert.ok(bidiCard);
  assert.ok(findOne(bidiCard, (n) => n.props?.className?.includes("mo-host-ap-hidden-warning")), "hidden-char alert must fire for label/project/thread");
  const declineBtn = findOne(bidiCard, (n) => n.props?.["data-t3-approval-decision"] === "decline");
  assert.ok(findOne(declineBtn, (n) => n.props?.["data-hidden-char"] === "U+202E"), "button label must visibly flag U+202E");
  assert.ok(findOne(declineBtn, (n) => n.props?.["data-hidden-char"] === "U+200B"), "button label must visibly flag U+200B");
  const projectNameSpan = findOne(bidiCard, (n) => n.props?.className === "ast-meta-project-name");
  assert.ok(findOne(projectNameSpan, (n) => n.props?.["data-hidden-char"] === "U+200B"), "projectName must be scanned for hidden chars");
  const threadNameSpan = findOne(bidiCard, (n) => n.props?.className?.includes("mo-host-ap-thread"));
  assert.ok(findOne(threadNameSpan, (n) => n.props?.["data-hidden-char"] === "U+202E"), "threadTitle must be scanned for hidden chars");
  // Finding 7: supportsFeedback === false hides deny-reason box even with decline option present
  assert.equal(findOne(bidiCard, (n) => n.props?.["data-t3-approval-reason"] === "req-bidi"), null, "deny-reason input must be gated on supportsFeedback");
  // Finding 6: T3 thread link renders in thread scope on HostApprovalCard
  assert.ok(findOne(bidiCard, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "HostApprovalCard must show T3 thread link in thread scope");

  // Finding 6: Momento live SSH approval card
  findOne(apprBidiTree, (n) => n.props?.["data-t3-pill-back-list"] === "true").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const apprLiveTree = openApprovalRow(renderAppr(), renderAppr, "momento:qa-live-r2");
  const liveCard = findOne(apprLiveTree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-live-r2");
  assert.ok(liveCard);
  const metaTitle = findOne(liveCard, (n) => n.props?.className === "ast-qmeta-title");
  assert.equal(metaTitle?.props?.children, "SSH lease on prod-db", "header title must show card title, not badge");
  const actionBadge = findOne(liveCard, (n) => n.props?.className === "mo-ap-badge is-action");
  assert.equal(actionBadge?.props?.children, "SSH lease");
  const scopeBadge = findOne(liveCard, (n) => n.props?.["data-ap-scope"] === "1");
  assert.equal(scopeBadge?.props?.children, "Same thread");
  const expiryBadge = findOne(liveCard, (n) => n.props?.["data-ap-expiry"] === "1");
  assert.match(String(expiryBadge?.props?.children ?? ""), /^Expires in /);
  const dlNode = findOne(liveCard, (n) => n.props?.["data-t3-approval-details"] === "true");
  const dlLabels = dlNode.props.children.map((row) => row.props.children[0].props.children);
  assert.deepEqual(dlLabels, ["Asked by", "Node", "Host"], "metadata <dl> must NOT include extra Action/Scope/Duration/Expires rows");
  assert.ok(findOne(liveCard, (n) => n.props?.["data-t3-duration-slider"] === "qa-live-r2"), "mo-2qrref slider preserved");
  assert.ok(findOne(liveCard, (n) => n.props?.["data-t3-duration-input"] === "qa-live-r2"), "mo-2qrref custom input preserved");
  assert.ok(findOne(liveCard, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "Momento approval shows T3 link in thread scope");

  // Expired Momento approval is filtered out of the active Approvals counter and list
  findOne(apprLiveTree, (n) => n.props?.["data-t3-pill-back-list"] === "true").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const apprListAfterBack = renderAppr();
  assert.equal(
    findOne(apprListAfterBack, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:qa-expired-r2"),
    null,
    "expired Momento approval must be filtered out of the active Approvals list",
  );
  const approvalTabBtn = findOne(apprListAfterBack, (n) => n.props?.["data-t3-pill-tab"] === "approval");
  assert.equal(
    collectText(approvalTabBtn).trim(),
    "2",
    "Approvals counter must exclude expired approvals (1 host + 1 live Momento = 2)",
  );

  // C. Active tab: /p/ URLs (board link in header, issue link on row), project/thread line in thread scope, seconds in elapsed clock, T3 links
  const ownTree = renderPill({ initialExpanded: true, initialTab: "own" });
  const ownLinks = findNodes(ownTree, (n) => n.type === "a" && n.props?.className?.includes("mo-icon-link-momento"));
  assert.ok(ownLinks.length >= 2, "Active header and row must link to Momento");
  assert.equal(ownLinks[0].props.href, "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity");
  assert.equal(ownLinks[1].props.href, "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-act-r2");
  assert.ok(findOne(ownTree, (n) => n.props?.className?.includes("ast-step-meta-line")), "Active row must render project/thread meta line in thread scope");
  const ownT3Links = findNodes(ownTree, (n) => n.props?.["data-t3-pill-open-thread"] === "true");
  assert.ok(ownT3Links.length >= 2, "Active header and row must render T3 thread link in thread scope");
  const ownTime = findOne(ownTree, (n) => n.type === "time");
  assert.match(String(ownTime?.props?.children ?? ""), /^\d+m \d+s$|^\d+s$/, "elapsed time must include seconds");

  // D. Waiting tab: /p/ URL + T3 link in thread scope
  const waitTree = renderPill({ initialExpanded: true, initialTab: "waiting" });
  const waitMomentoLink = findOne(waitTree, (n) => n.type === "a" && n.props?.className?.includes("mo-icon-link-momento"));
  assert.equal(waitMomentoLink?.props?.href, "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-wait-r2");
  assert.ok(findOne(waitTree, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "Waiting row must render T3 thread link in thread scope");

  for (const h of hosts) h.cleanup();
});

test("mo-h1d9zw R2: pod_raise resource approval visibly displays Memory and CPU controls and deduplicates Pod/Namespace rows", () => {
  const localHost = makeStatefulReact();
  const podRaiseQuestion = {
    id: "qa-pod-raise",
    title: "Raise pod resources",
    asked_by: "worker-hq0",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-1",
    approval: {
      action: "pod_raise",
      title: "Raise pod resources",
      summary: "Raise memory and CPU limits for build pod",
      subject: { pod: "t3-agent-1", namespace: "agents" },
      target: { pod: "t3-agent-1", namespace: "agents" },
      controls: [
        { type: "memory_slider", requested_bytes: 17179869184 },
        { type: "cpu_slider", requested_milli: 4000 },
      ],
    },
  };
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [podRaiseQuestion]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderPodRaise = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: {
        chatKey: "hq0:t-1",
        threadId: "t-1",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialIssues: [],
      initialQuestions: [podRaiseQuestion],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };
  const tree = openApprovalRow(renderPodRaise(), renderPodRaise, "momento:qa-pod-raise");

  const card = findOne(tree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-pod-raise");
  assert.ok(card);
  const dlNode = findOne(card, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(dlNode);
  const pairs = dlNode.props.children.map((row) => [row.props.children[0].props.children, row.props.children[1].props.children]);
  assert.deepEqual(pairs, [
    ["Asked by", "worker-hq0"],
    ["Pod", "t3-agent-1"],
    ["Namespace", "agents"],
    ["Memory", "16 GiB"],
    ["CPU", "4 CPU"],
  ]);
  localHost.cleanup();
});

test("mo-h1d9zw R3: pod_exec preserves differing target.pod as Target pod and always shows granted controls Memory/CPU", () => {
  const localHost = makeStatefulReact();
  const podExecQuestion = {
    id: "qa-pod-exec",
    title: "Exec into postgres-primary-0",
    asked_by: "worker-hq0",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-1",
    approval: {
      action: "pod_exec",
      title: "Exec into postgres-primary-0",
      summary: "Run pg_isready on postgres-primary-0",
      subject: { pod: "agent-run-caller", namespace: "agents" },
      target: { pod: "postgres-primary-0", namespace: "databases", memory: "8 GiB" },
      controls: [
        { type: "memory_slider", requested_bytes: 68719476736 },
        { type: "cpu_slider", requested_milli: 8000 },
      ],
    },
  };
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [podExecQuestion]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderPodExec = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: {
        chatKey: "hq0:t-1",
        threadId: "t-1",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialIssues: [],
      initialQuestions: [podExecQuestion],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };
  const tree = openApprovalRow(renderPodExec(), renderPodExec, "momento:qa-pod-exec");

  const card = findOne(tree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-pod-exec");
  assert.ok(card);
  const dlNode = findOne(card, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(dlNode);
  const pairs = dlNode.props.children.map((row) => [row.props.children[0].props.children, row.props.children[1].props.children]);
  assert.deepEqual(pairs, [
    ["Asked by", "worker-hq0"],
    ["Pod", "agent-run-caller"],
    ["Namespace", "agents"],
    ["Target pod", "postgres-primary-0"],
    ["Target namespace", "databases"],
    ["Memory", "8 GiB"],
    ["Requested memory", "64 GiB"],
    ["CPU", "8 CPU"],
  ]);
  localHost.cleanup();
});

test("mo-pqkcym #1 & #2: Questions compact list -> detail view with < All (N), Right panel bridge, safe Markdown, multi-line composer, attachments, and voice dictation", async () => {
  const host = makeStatefulReact();
  const rightPanelCalls = [];
  const uploadedFiles = [];
  const deletedAttachments = [];
  const answeredPayloads = [];
  const voiceDockStore = createVoiceDockStore();
  let voiceStartCalls = 0;
  let voiceStopCalls = 0;
  let voicePhase = "idle";
  voiceDockStore.registerVoiceController("hq0:t-1", {
    getPhase: () => voicePhase,
    start: () => { voiceStartCalls += 1; voicePhase = "recording"; },
    stop: () => { voiceStopCalls += 1; voicePhase = "idle"; },
    cancel: () => { voicePhase = "idle"; },
  });

  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async uploadQuestionAttachment(questionId, file) {
      uploadedFiles.push({ questionId, name: file.name });
      return { id: "att-1", filename: file.name, content_type: "text/plain", size_bytes: 12 };
    },
    async deleteQuestionAttachment(questionId, attachmentId) {
      deletedAttachments.push({ questionId, attachmentId });
      return { ok: true };
    },
    async answerQuestion(id, body) {
      answeredPayloads.push({ id, body });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };

  const questions = [
    {
      id: "q-md-1",
      created_at: new Date(Date.now() - (2 * 60 * 60 * 1000)).toISOString(),
      title: "Install Python extras for mo-f38sfu with a deliberately long question title that must yield to the asked timestamp metadata without clipping the timestamp",
      status: "open",
      project: "DynacomSolutions/.cluster",
      issue_id: "mo-f38sfu",
      thread_key: "hq0:t-1",
      context: "### Background\nInstall `numpy`, `Pillow`, and `scipy` for `mo-f38sfu`.\nSee [docs](https://momento.dynacom.dev/docs) and [bad](javascript:alert(1)) <script>evil()</script>.",
      prompts: [
        {
          id: "p-1",
          prompt: "Approve installing **core_packages** (`numpy`, `Pillow`)?",
          options: [
            { id: "opt-yes", label: "Install all", description: "Adds `numpy` and `scipy` to `agent-runtime`" },
          ],
          allow_free_text: true,
        },
      ],
    },
    {
      id: "q-md-2",
      created_at: new Date(Date.now() - (3 * 24 * 60 * 60 * 1000)).toISOString(),
      title: "Second open question",
      status: "open",
      project: "DynacomSolutions/Momento",
      issue_id: "mo-abc123",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-2", prompt: "Proceed?", options: [{ id: "y", label: "Yes" }], allow_free_text: true }],
    },
  ];

  const renderPill = (overrides = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      voiceDockStore,
      rightPanelBridge: {
        isAvailable: () => true,
        open: (req) => {
          rightPanelCalls.push(req);
          return true;
        },
      },
      context: {
        chatKey: "hq0:t-1",
        threadId: "t-1",
        environmentId: "hq0",
        scope: "inbox",
        threadTitles: { "hq0:t-1": "Cluster Orchestrator" },
        projectIcons: { "DynacomSolutions/.cluster": "data:image/png;base64,CLUSTER" },
      },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
      ...overrides,
    });
    host.flush();
    return tree;
  };

  // 1. Compact list view renders first when >1 question
  let tree = renderPill();
  const listShell = findOne(tree, (n) => n.props?.className?.includes("ast-shell"));
  assert.doesNotMatch(listShell.props.className, /\bis-wide\b/, "Compact question list must NOT use .is-wide");
  const rows = findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-question-row"]));
  assert.equal(rows.length, 2);
  assert.ok(findOne(rows[0], (n) => n.type === "img" && n.props?.src === "data:image/png;base64,CLUSTER"), "Compact row renders real project favicon");
  assert.match(collectText(findOne(rows[0], (n) => n.type === "b")), /deliberately long question title/);
  const rowMeta = findOne(rows[0], (n) => n.props?.className === "ast-row-meta");
  assert.equal(rowMeta?.props?.children?.[0]?.props?.children, "2h ago", "question list row renders asked age");
  assert.equal(rowMeta?.props?.children?.[1], "1 question");
  assert.match(rowMeta?.props?.children?.[0]?.props?.title ?? "", /ICT/);

  // 2. Click first question -> opens wide single detail view with < All (2) and Right panel button
  rows[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  const detailShell = findOne(tree, (n) => n.props?.className?.includes("ast-shell"));
  assert.match(detailShell.props.className, /\bis-wide\b/, "Question detail view uses .is-wide");
  const backBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(backBtn);
  assert.match(JSON.stringify(backBtn), /All \(2\)/);
  const detailAskedTime = findOne(tree, (n) => n.type === "time" && n.props?.className?.includes("ast-question-asked-time-detail"));
  assert.equal(detailAskedTime?.props?.children, "2h ago", "question detail header renders asked age");

  const rpBtn = findOne(tree, (n) => n.props?.["data-t3-pill-right-panel"] === "true");
  assert.ok(rpBtn, "Right panel button must render in question detail view");
  rpBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(rightPanelCalls.length, 1);
  assert.equal(rightPanelCalls[0].chatKey, "hq0:t-1");
  assert.equal(rightPanelCalls[0].href, "https://momento.dynacom.dev/questions/q-md-1");

  // Back button (< All (2)) returns to compact list, then re-open q-md-1 and verify draft survives
  backBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"), "clicking < All (2) returns to compact list");
  findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-md-1").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  const detailForm = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  assert.ok(findOne(detailForm, (n) => n.type === "h3" && JSON.stringify(n.props.children).includes("Background")));
  const codeNodes = findNodes(detailForm, (n) => n.type === "code");
  const codeTexts = codeNodes.map((c) => c.props.children);
  assert.ok(codeTexts.includes("numpy"), "renders inline `numpy` code element");
  assert.ok(codeTexts.includes("Pillow"), "renders inline `Pillow` code element");
  assert.ok(codeTexts.includes("scipy"), "renders inline `scipy` code element");
  assert.ok(codeTexts.includes("mo-f38sfu"), "renders inline `mo-f38sfu` code element");
  assert.ok(findOne(detailForm, (n) => n.type === "strong" && JSON.stringify(n.props.children).includes("core_packages")));
  const safeDocLink = findOne(detailForm, (n) => n.type === "a" && n.props?.href === "https://momento.dynacom.dev/docs");
  assert.ok(safeDocLink, "renders safe https link");
  assert.equal(findOne(detailForm, (n) => n.type === "a" && String(n.props?.href ?? "").startsWith("javascript:")), null, "rejects javascript: links");
  assert.equal(findOne(detailForm, (n) => n.type === "script"), null, "never creates <script> elements");

  // 4. Multi-line .mo-composer textarea + Paperclip attach + Microphone dictation + Submit
  const ta = findOne(detailForm, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.equal(ta?.type, "textarea");
  assert.equal(ta?.props?.placeholder, "Add a note or custom answer…");
  const fileInput = findOne(detailForm, (n) => n.props?.["data-t3-pill-file-input"] === "true");
  assert.ok(fileInput, "hidden file input renders for Paperclip button");
  assert.ok(findOne(detailForm, (n) => n.props?.["data-t3-pill-attach"] === "true"), "Paperclip attach button renders");
  fileInput.props.onChange({ target: { files: [{ name: "trace.log" }], value: "trace.log" } });
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();
  assert.deepEqual(uploadedFiles, [{ questionId: "q-md-1", name: "trace.log" }]);
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-attachments"] === "true"), "attachment chip renders");

  const micBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mic"] === "true");
  assert.ok(micBtn, "Microphone dictation button renders");
  micBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(voiceStartCalls, 1, "clicking Mic starts registered voice controller via voiceDockStore.requestNativeVoice");
  assert.equal(voiceDockStore.routeTranscript("Also pin pillow", { chatKey: "hq0:t-1" }), true, "voiceDockStore routes transcript to native question composer");
  tree = renderPill();
  const taAfterVoice = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.equal(taAfterVoice?.props?.value, "Also pin pillow");

  // Submit sends free_text AND attachments (matching Momento answerQuestion schema)
  await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(answeredPayloads.length, 1);
  assert.deepEqual(
    answeredPayloads[0].body.attachments.map((a) => a.id),
    ["att-1"],
  );
  assert.equal(answeredPayloads[0].body.answers["p-1"].free_text, "Also pin pillow");
  host.cleanup();

  // 5. Single-question opens list first (universal list-first rule), then stays pinned in detail when 2nd question arrives
  const hostSingle = makeStatefulReact();
  let listRef = [questions[0]];
  const renderSingle = () => {
    hostSingle.reset();
    const t = NativeBottomPill({
      React: hostSingle.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: listRef,
      disableLiveUpdates: true,
    });
    hostSingle.flush();
    return t;
  };
  let singleTree = renderSingle();
  assert.ok(findOne(singleTree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"), "single question opens list first");
  assert.equal(findOne(singleTree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), null, "single question must NOT auto-open detail");
  singleTree = openQuestionRow(singleTree, renderSingle, "q-md-1");
  assert.ok(findOne(singleTree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), "clicking single question row opens detail");
  assert.ok(findOne(singleTree, (n) => n.props?.["data-t3-pill-back-list"] === "true"), "single question detail shows < All (1) back button");
  listRef = [questions[0], questions[1]];
  singleTree = renderSingle();
  assert.equal(
    findOne(singleTree, (n) => n.props?.["data-t3-pill-question-detail"] === "true")?.props?.["data-t3-pill-question-id"],
    "q-md-1",
    "selected question stays open in detail when a 2nd question arrives",
  );
  hostSingle.cleanup();
});

test("mo-pqkcym #3 & #4: voice capsule crescent CSS removed, bottom-bar ticker prevents overflow, and computeTaskDurationMs never fabricates elapsed time from updated_at", () => {
  const nativeCss = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  const slotCss = fs.readFileSync(path.join(__dirname, "../src/composer-widget-slot.css"), "utf8");

  // Fix #3: .t3-np-voice-dock has background: transparent; border: 0; and strips portaled inner pill borders/rings
  assert.match(nativeCss, /\.t3-np-voice-dock\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;/s);
  assert.match(nativeCss, /\.t3-np-voice-dock\s+\[data-slot="voice-input-pill"\]/);
  assert.match(slotCss, /\.t3-composer-voice-dock\[data-t3-native-voice-dock="true"\]\s+\[data-slot="voice-input-pill"\]/);

  // Only spacing can change with voice. Never resize, wrap or reorder the strip.
  const voiceStripRules = [...nativeCss.matchAll(/\.t3-native-bottom-pill\[data-voice-dock-active="true"\]\s+\.ast-(?:tabs|shell)[^{]*\{([^}]*)\}/g)];
  assert.deepEqual(voiceStripRules.map((rule) => rule[1].trim()), ["gap: 4px;"]);
  assert.match(nativeCss, /\.ast-tabs\s*\{[^}]*width:\s*fit-content;[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*clip;/s);

  // Fix #4: computeTaskDurationMs returns null when started_at/leaseStartedAt is missing (never falls back to updated_at!)
  const now = Date.parse("2026-12-27T01:00:00Z");
  assert.equal(
    computeTaskDurationMs({ id: "mo-old", status: "in_progress", updated_at: "2026-12-15T01:00:00Z" }, now),
    null,
    "missing started_at must NOT fall back to updated_at (eliminates bogus '1w 4d' ticker)",
  );
  assert.equal(
    computeTaskDurationMs({ id: "mo-live", status: "in_progress", started_at: "2026-12-27T00:58:30Z" }, now),
    90_000,
    "valid started_at computes exact elapsed ms",
  );
});

test("mo-pqkcym #5 & #6: inbox multi-project loadPinnedFeedData parity (Running across all projects, leased-only Waiting with issue ref) and Bearer-authed Momento project favicons with error fallback", async () => {
  const iconFetchUrls = [];
  const apiClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "secret-tok", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/v1/projects") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            items: [
              { key: "DynacomSolutions/.cluster", name: ".cluster", icon_url: "/api/v1/projects/DynacomSolutions%2F.cluster/icon" },
              { key: "DynacomSolutions/above-the-smoke", name: "above-the-smoke", icon_url: "/api/v1/projects/DynacomSolutions%2Fabove-the-smoke/icon" },
            ],
          }),
        };
      }
      if (parsed.pathname.includes("/orchestrator-status")) {
        if (parsed.pathname.includes(".cluster")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              project: "DynacomSolutions/.cluster",
              issues: [
                { issue_id: "mo-c1", title: "Deploy cluster ingress", status: "in_progress", started_at: new Date(Date.now() - 45_000).toISOString() },
                // Unleased blocked issue must NOT appear in Waiting (matches Momento's leased-only waiting rule!)
                { issue_id: "mo-c-unleased", title: "Unleased backlog blocked item", status: "blocked_on_owner" },
              ],
              workers: [],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            project: "DynacomSolutions/above-the-smoke",
            issues: [
              { issue_id: "mo-a1", title: "Render smoke shader", status: "in_progress" },
              {
                issue_id: "mo-w1",
                ref: "1.33",
                title: "Verify shader parity on Linux",
                status: "blocked_on_owner",
                lease: { principal: "worker-hq1", lease_id: "l-1" },
              },
            ],
            workers: [
              { issue_id: "mo-w1", principal: "worker-hq1", model: "claude-sonnet-5-5", provider: "claude" },
            ],
          }),
        };
      }
      if (parsed.pathname.endsWith("/icon")) {
        iconFetchUrls.push({ url, auth: init?.headers?.Authorization });
        return {
          ok: true,
          status: 200,
          headers: new Map([["content-type", "image/png"]]),
          arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71]).buffer,
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ items: [] }) };
    },
  });

  const host = makeStatefulReact();
  const renderInbox = (tab = "own") => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient,
      context: { chatKey: "hq0:inbox", threadId: "inbox", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: tab,
    });
    host.flush();
    return tree;
  };

  renderInbox("own");
  await new Promise((r) => setTimeout(r, 40));
  const runningTree = renderInbox("own");

  // Running header says "Running" + "2 active" across BOTH projects
  assert.equal(findOne(runningTree, (n) => n.props?.className === "ast-head-title")?.props?.children, "Running");
  assert.equal(findOne(runningTree, (n) => n.props?.className === "n")?.props?.children, "2 active");
  const runningRows = findNodes(runningTree, (n) => Boolean(n.props?.["data-t3-pill-issue-id"]));
  assert.deepEqual(runningRows.map((r) => r.props["data-t3-pill-issue-id"]).sort(), ["mo-a1", "mo-c1"]);

  // Waiting tab has ONLY the 1 leased waiting item (mo-w1), NOT the unleased mo-c-unleased, and displays ref "1.33"
  const waitingTabBtn = findOne(runningTree, (n) => n.props?.["data-t3-pill-tab"] === "waiting");
  assert.equal(findOne(waitingTabBtn, (n) => n.type === "b")?.props?.children, "1", "Waiting count matches Momento's leased-only rule");
  waitingTabBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const waitingTree = renderInbox("waiting");
  const waitRow = findOne(waitingTree, (n) => n.props?.["data-t3-pill-issue-id"] === "mo-w1");
  assert.ok(waitRow);
  assert.match(JSON.stringify(waitRow), /1\.33/, "Waiting row shows issue ref alongside project name");

  // Project favicons fetched with Bearer token into data:image/png;base64,... and rendered as <img>
  await new Promise((r) => setTimeout(r, 20));
  const withIconsTree = renderInbox("waiting");
  assert.ok(iconFetchUrls.length >= 1, "Momento API project icon fetched with Bearer auth");
  assert.equal(iconFetchUrls[0].auth, "Bearer secret-tok");
  const iconImg = findOne(withIconsTree, (n) => n.type === "img" && String(n.props?.src ?? "").startsWith("data:image/png;base64,"));
  assert.ok(iconImg, "Project favicon renders as real <img> data URI");

  // onError falls back cleanly to monogram badge
  iconImg.props.onError();
  const fallbackTree = renderInbox("waiting");
  assert.equal(findOne(fallbackTree, (n) => n.type === "img" && String(n.props?.src ?? "").startsWith("data:image/png;base64,")), null);
  assert.ok(findOne(fallbackTree, (n) => n.props?.className?.includes("entity-icon-glyph")), "onError falls back to monogram badge");

  host.cleanup();
});

test("mo-pqkcym Req 10: SSE question.* events immediately update NativeBottomPill and widget-attention sidebar state with clean teardown", () => {
  // 1. parseSseChunk parses SSE event: header alongside id: and data:
  const frames = [];
  const sseState = { buffer: "", frameId: null, frameEvent: null, dataLines: [], lastEventId: null };
  parseSseChunk(
    "id: 9\nevent: question.created\ndata: {\"question_id\":\"q-sse-1\"}\n\n",
    sseState,
    (evt, id, eventName) => frames.push({ evt, id, eventName }),
  );
  assert.deepEqual(frames, [
    { evt: { question_id: "q-sse-1" }, id: "9", eventName: "question.created" },
  ]);

  // 2. Wire NativeBottomPill to fake startLiveUpdates + widget-attention store
  let capturedOnEvent = null;
  let startCalls = 0;
  let stopCalls = 0;
  let refreshCalls = 0;
  const fakeClient = {
    async listQuestions() {
      refreshCalls += 1;
      return [];
    },
    async listIssues() { return []; },
    startLiveUpdates({ onEvent }) {
      startCalls += 1;
      capturedOnEvent = onEvent;
      return () => { stopCalls += 1; };
    },
  };

  const attentionStore = createWidgetAttentionStore({ storage: null });
  const host = makeStatefulReact();
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      widgetId: "native-pill-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: [],
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  assert.equal(typeof capturedOnEvent, "function", "startLiveUpdates must receive onEvent handler");
  assert.equal(attentionStore.getNeedsInputForChat("hq0:t-1").length, 0);

  // Simulate SSE question.created -> immediately adds question & marks sidebar needs_input
  capturedOnEvent(
    {
      type: "question.created",
      question: {
        id: "q-sse-new",
        title: "Approve rollout?",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-1", prompt: "Proceed?", options: [{ id: "yes", label: "Yes" }], allow_free_text: true }],
      },
      created_at: "2099-01-01T00:00:00.000Z",
    },
    "10",
    "question.created",
  );
  tree = renderPill();
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-sse-new"), "question.created adds question immediately");
  const sseAskedTime = findOne(tree, (n) => n.type === "time" && n.props?.className === "ast-question-asked-time");
  assert.equal(sseAskedTime?.props?.dateTime, "2099-01-01T00:00:00.000Z", "flat SSE created_at must survive nested question payload merging");
  const createdEntries = attentionStore.getNeedsInputForChat("hq0:t-1");
  assert.equal(createdEntries.length, 1);
  assert.equal(createdEntries[0].state, "needs_input");
  assert.equal(createdEntries[0].count, 1);

  // Simulate SSE question.answered -> immediately removes question & clears sidebar badge
  capturedOnEvent(
    { type: "question.answered", question_id: "q-sse-new" },
    "11",
    "question.answered",
  );
  tree = renderPill();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-sse-new"), null, "question.answered removes question immediately");
  assert.equal(attentionStore.getNeedsInputForChat("hq0:t-1").length, 0, "question.answered clears sidebar badge immediately");
  assert.ok(refreshCalls >= 2, "SSE lifecycle events also trigger background refresh");

  const flatEvent = {
    kind: "question.opened",
    question_id: "q-flat",
    title: "Choose a report",
    thread_key: "hq0:t-1",
    created_at: "2026-12-28T01:00:00.000Z",
  };
  capturedOnEvent(flatEvent, "12", "question.opened");
  const flatRow = findOne(renderPill(), (n) => n.props?.["data-t3-pill-question-row"] === "q-flat");
  assert.equal(findOne(flatRow, (n) => n.type === "time")?.props.dateTime, flatEvent.created_at);

  const after = { question_id: "q-nested", created_at: "2026-12-28T00:00:00.000Z" };
  capturedOnEvent({ ...flatEvent, question_id: after.question_id, after }, "13", "question.opened");
  const nestedRow = findOne(renderPill(), (n) => n.props?.["data-t3-pill-question-row"] === after.question_id);
  assert.equal(findOne(nestedRow, (n) => n.type === "time")?.props.dateTime, after.created_at);

  // No refresh can resolve during this synchronous sequence. Keep the hydrated
  // title and prompts even when the flat event only supplies a new timestamp.
  const existing = {
    id: "q-existing",
    title: "Original title",
    thread_key: flatEvent.thread_key,
    prompts: [{ id: "a", prompt: "First?" }, { id: "b", prompt: "Second?" }],
  };
  capturedOnEvent({ question: existing }, "14", "question.opened");
  const existingRow = () => {
    const rows = findNodes(renderPill(), (n) => n.props?.["data-t3-pill-question-row"] === existing.id);
    assert.equal(rows.length, 1);
    assert.match(collectText(rows[0]), /Original title/);
    assert.match(collectText(rows[0]), /2 questions/);
    return rows[0];
  };
  const currentStamp = () => findOne(existingRow(), (n) => n.type === "time")?.props.dateTime;
  assert.equal(currentStamp(), undefined);
  const update = { question_id: existing.id, title: "Partial event" };
  capturedOnEvent({ ...update, created_at: flatEvent.created_at }, "15", "question.opened");
  assert.equal(currentStamp(), flatEvent.created_at);
  capturedOnEvent({ ...update, created_at: after.created_at }, "16", "question.created");
  assert.equal(currentStamp(), after.created_at);
  capturedOnEvent(update, "17", "question.opened");
  capturedOnEvent({ ...update, created_at: "2026-02-30" }, "18", "question.created");
  capturedOnEvent({ ...update, created_at: 8640000000000001 }, "19", "question.opened");
  assert.equal(currentStamp(), after.created_at);

  // Unmount cleanly aborts and calls stopLive() for every startLiveUpdates() call (zero leaked streams)
  host.cleanup();
  assert.ok(startCalls >= 1);
  assert.equal(stopCalls, startCalls, "every SSE stream started by NativeBottomPill must be torn down on cleanup/unmount");
});

test("mo-pqkcym Req 10: answering and dismissing from NativeBottomPill immediately updates widget-attention sidebar state", async () => {
  const attentionStore = createWidgetAttentionStore({ storage: null });
  // Pre-populate sidebar attention from a DIFFERENT source (e.g. legacy iframe / global attention feed)
  attentionStore.applyMessage("global-attention-feed", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:t-1", state: "needs_input", count: 2, label: "First q" },
    ],
  });
  assert.equal(attentionStore.getNeedsInputForChat("hq0:t-1")[0]?.count, 2);

  const syncedEvents = [];
  const unsubSync = subscribeHostQuestionSync((evt) => syncedEvents.push(evt));

  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const questions = [
    {
      id: "q-ans-1",
      title: "First q",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-1", prompt: "Pick one", options: [{ id: "ok", label: "OK" }], allow_free_text: true }],
    },
    {
      id: "q-ans-2",
      title: "Second q",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-2", prompt: "Other", options: [{ id: "ok", label: "OK" }], allow_free_text: true }],
    },
  ];

  const host = makeStatefulReact();
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      widgetId: "native-pill-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  // Open first question detail and submit answer
  let tree = renderPill();
  const row1 = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-ans-1");
  assert.ok(row1);
  row1.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  const optOk = findOne(tree, (n) => n.props?.["data-t3-pill-option-id"] === "ok");
  optOk.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-ans-1");
  await form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });

  // Sidebar badge decremented immediately from 2 -> 1 across sources
  assert.equal(attentionStore.getNeedsInputForChat("hq0:t-1")[0]?.count, 1);
  assert.ok(syncedEvents.some((e) => e.kind === "answered" && e.questionId === "q-ans-1"));

  // Dismiss remaining question -> sidebar badge cleared immediately
  tree = renderPill();
  const dismissBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "dismiss");
  if (dismissBtn) {
    await dismissBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(attentionStore.getNeedsInputForChat("hq0:t-1").length, 0);
    assert.ok(syncedEvents.some((e) => e.kind === "dismissed" && e.questionId === "q-ans-2"));
  }

  unsubSync();
  host.cleanup();
});

test("mo-pqkcym Req 10: cross-frame and legacy-iframe sync immediately updates NativeBottomPill state", () => {
  const receivedFromBridge = [];
  const unsub = subscribeHostQuestionSync((evt) => receivedFromBridge.push(evt));

  const fakeIframeWindow = {};
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const origin = "https://momento.dynacom.dev";

  // 1. Legacy iframe t3:widget_state count change publishes sync event
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: fakeIframeWindow,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:widget_state", visible: true, height: 40, needsInputCount: 2 },
      },
      { iframeWindow: fakeIframeWindow, widgetOrigin: origin, widgetId: "momento-dock", chatKey: "hq0:t-1", store: attentionStore },
    ),
    true,
  );
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: fakeIframeWindow,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:widget_state", visible: true, height: 40, needsInputCount: 1 },
      },
      { iframeWindow: fakeIframeWindow, widgetOrigin: origin, widgetId: "momento-dock", chatKey: "hq0:t-1", store: attentionStore },
    ),
    true,
  );
  assert.ok(receivedFromBridge.some((e) => e.kind === "state" && e.source === "legacy-iframe" && e.needsInputCount === 1));

  // 2. Legacy iframe t3:widget_attention clear publishes refresh sync event
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: fakeIframeWindow,
        origin,
        data: { protocol: "t3.widget.v1", type: "t3:widget_attention", state: "none", chatKey: "hq0:t-1" },
      },
      { iframeWindow: fakeIframeWindow, widgetOrigin: origin, widgetId: "momento-dock", chatKey: "hq0:t-1", store: attentionStore },
    ),
    true,
  );
  assert.ok(receivedFromBridge.some((e) => e.kind === "refresh" && e.source === "legacy-iframe"));

  // 3. Cross-pill answered event immediately removes question from NativeBottomPill and triggers refresh
  let refreshCount = 0;
  const fakeClient = {
    async listQuestions() {
      refreshCount += 1;
      return [];
    },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const host = makeStatefulReact();
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: origin,
      apiClient: fakeClient,
      attentionStore,
      widgetId: "native-pill-2",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: [{
        id: "q-xframe-1",
        title: "Cross-frame question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-1", prompt: "?", options: [{ id: "yes", label: "Yes" }], allow_free_text: true }],
      }],
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-xframe-1"));

  publishHostQuestionSync({
    kind: "answered",
    questionId: "q-xframe-1",
    chatKey: "hq0:t-1",
    source: "legacy-iframe",
    senderId: "other-pill",
  });
  tree = renderPill();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-xframe-1"), null, "cross-frame answered immediately removes question");
  assert.ok(refreshCount >= 1, "cross-frame answered triggers background refresh");

  unsub();
  host.cleanup();
});

test("mo-pqkcym R1 fixes: hook order stable across hidden<->visible, real Momento SSE kind/after frames, multi-project Inbox attention clear, array tree keys, and voice phase state", async () => {
  const origin = "https://momento.example.com";

  // 1. Hook-count stability across hidden -> visible -> hidden (catches React #310)
  let hookCount = 0;
  const strictHost = makeStatefulReact();
  const baseReact = strictHost.React;
  const countingReact = {
    ...baseReact,
    useState(...args) { hookCount += 1; return baseReact.useState(...args); },
    useRef(...args) { hookCount += 1; return baseReact.useRef(...args); },
    useMemo(...args) { hookCount += 1; return baseReact.useMemo(...args); },
    useCallback(...args) { hookCount += 1; return baseReact.useCallback(...args); },
    useEffect(...args) { hookCount += 1; return baseReact.useEffect(...args); },
    useLayoutEffect(...args) { hookCount += 1; return baseReact.useLayoutEffect(...args); },
    useSyncExternalStore(...args) { hookCount += 1; return baseReact.useSyncExternalStore(...args); },
  };

  let capturedOnEvent = null;
  const attentionStore = createWidgetAttentionStore({ storage: null });
  let delayedQuestions = [];
  const fakeClient = {
    async listQuestions() { return delayedQuestions; },
    async loadPinnedFeedData() {
      return {
        project: "acme/widgets",
        projectThreadLink: null,
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [],
        waitingTasks: [],
        treeThreadKeys: ["hq0:child-1"],
        activeTreeIssueIds: ["mo-child1"],
      };
    },
    async listIssues() { return []; },
    async answerQuestion() { return { ok: true }; },
    startLiveUpdates({ onEvent }) {
      capturedOnEvent = onEvent;
      return () => {};
    },
  };

  const renderStrict = (extraProps = {}) => {
    hookCount = 0;
    strictHost.reset();
    const tree = NativeBottomPill({
      React: countingReact,
      jsx,
      momentoOrigin: origin,
      apiClient: fakeClient,
      attentionStore,
      widgetId: "native-pill-r1",
      context: { chatKey: "hq0:inbox", threadId: "inbox", environmentId: "hq0", scope: "inbox" },
      ...extraProps,
    });
    strictHost.flush();
    return { tree, hooks: hookCount };
  };

  // Initial render: hidden (0 items)
  const rHidden1 = renderStrict();
  assert.equal(rHidden1.tree, null, "pill starts hidden with 0 items");
  assert.ok(typeof capturedOnEvent === "function", "live SSE subscriber registered");

  // 2. Real Momento SSE frame (kind + after.question_id, NO eventName) updates pill & sidebar attention immediately
  capturedOnEvent({
    kind: "question.opened",
    project: "acme/widgets",
    after: {
      question_id: "moq-sse-1",
      title: "Widgets deploy?",
      thread_key: "hq0:inbox",
    },
  }, "evt-1", null);

  const rVisible = renderStrict();
  assert.notEqual(rVisible.tree, null, "pill becomes visible immediately on real Momento question.opened SSE");
  assert.equal(
    rVisible.hooks,
    rHidden1.hooks,
    `hook count MUST stay identical across hidden (${rHidden1.hooks}) -> visible (${rVisible.hooks})`,
  );
  assert.equal(
    attentionStore.getSnapshot().some((e) => e.chatKey === "hq0:inbox" && e.project === "acme/widgets" && e.state === "needs_input"),
    true,
    "real Momento question.opened SSE updates sidebar attention immediately",
  );

  // 3. Multi-project same-thread (Inbox): open a second project on the same thread, then answer acme/widgets
  capturedOnEvent({
    kind: "question.opened",
    project: "acme/other",
    after: {
      question_id: "moq-sse-2",
      title: "Other repo?",
      thread_key: "hq0:inbox",
    },
  }, "evt-2", null);
  renderStrict();

  capturedOnEvent({
    kind: "question.answered",
    project: "acme/widgets",
    before: { question_id: "moq-sse-1", thread_key: "hq0:inbox", project: "acme/widgets" },
    after: { question_id: "moq-sse-1", status: "answered" },
  }, "evt-3", null);
  renderStrict();

  const afterWidgetAnswer = attentionStore.getSnapshot();
  assert.equal(
    afterWidgetAnswer.some((e) => e.project === "acme/widgets" && e.state === "needs_input"),
    false,
    "answering acme/widgets clears acme/widgets attention even while acme/other remains open on same thread",
  );
  assert.equal(
    afterWidgetAnswer.some((e) => e.project === "acme/other" && e.state === "needs_input"),
    true,
    "acme/other remains badged on same thread",
  );

  // Answer remaining question -> transitions back to hidden with identical hook count
  capturedOnEvent({
    kind: "question.answered",
    project: "acme/other",
    before: { question_id: "moq-sse-2", thread_key: "hq0:inbox", project: "acme/other" },
    after: { question_id: "moq-sse-2", status: "answered" },
  }, "evt-4", null);
  const rHidden2 = renderStrict();
  assert.equal(rHidden2.tree, null, "pill hides again after last question answered");
  assert.equal(rHidden2.hooks, rHidden1.hooks, "hook count stays identical on visible -> hidden");

  strictHost.cleanup();

  // 4. Array treeThreadKeys/activeTreeIssueIds from listPinnedFeed include child-task questions in parent thread
  const treeHost = makeStatefulReact();
  const childQuestion = {
    id: "moq-child-1",
    issue_id: "mo-child1",
    title: "Child worker question",
    status: "open",
    thread_key: "hq0:child-1",
    prompts: [{ id: "p-c1", prompt: "Proceed?", options: [{ id: "yes", label: "Yes" }], allow_free_text: true }],
  };
  const treeClient = {
    async listQuestions() { return [childQuestion]; },
    async loadPinnedFeedData() {
      return {
        project: "acme/widgets",
        projectThreadLink: null,
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [],
        waitingTasks: [],
        treeThreadKeys: ["hq0:child-1"],
        activeTreeIssueIds: ["mo-child1"],
      };
    },
    startLiveUpdates() { return () => {}; },
  };
  const renderTree = () => {
    treeHost.reset();
    const out = NativeBottomPill({
      React: treeHost.React,
      jsx,
      momentoOrigin: origin,
      apiClient: treeClient,
      widgetId: "native-pill-tree",
      context: { chatKey: "hq0:parent-1", threadId: "parent-1", environmentId: "hq0", projectKey: "acme/widgets", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
    });
    treeHost.flush();
    return out;
  };
  renderTree();
  await new Promise((r) => setTimeout(r, 15));
  const treeOut = renderTree();
  assert.ok(
    findOne(treeOut, (n) => n.props?.["data-t3-pill-question-row"] === "moq-child-1"),
    "child question matched via array treeThreadKeys from listPinnedFeed",
  );
  treeHost.cleanup();

  // 5. Voice store { phase: "recording" } keeps mic button active; { phase: "idle" } clears it
  const voiceHost = makeStatefulReact();
  let capturedVoiceOnState = null;
  const fakeVoiceStore = {
    requestNativeVoice({ onState }) {
      if (typeof onState === "function") capturedVoiceOnState = onState;
      return true;
    },
  };
  const renderVoice = () => {
    voiceHost.reset();
    const out = NativeBottomPill({
      React: voiceHost.React,
      jsx,
      momentoOrigin: origin,
      apiClient: fakeClient,
      voiceDockStore: fakeVoiceStore,
      widgetId: "native-pill-voice",
      context: { chatKey: "hq0:t-v", threadId: "t-v", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: [{
        id: "moq-v1",
        title: "Voice question",
        status: "open",
        thread_key: "hq0:t-v",
        prompts: [{ id: "p-v1", prompt: "Say something", options: [], allow_free_text: true }],
      }],
      disableLiveUpdates: true,
    });
    voiceHost.flush();
    return out;
  };
  let vTree = openQuestionRow(renderVoice(), renderVoice, "moq-v1");
  const micBtn = findOne(vTree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.ok(micBtn, "voice mic button rendered");
  micBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  vTree = renderVoice();
  assert.ok(typeof capturedVoiceOnState === "function", "voice onState registered");

  capturedVoiceOnState({ phase: "recording" });
  vTree = renderVoice();
  const micActive = findOne(vTree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.equal(micActive.props["aria-pressed"], "true", "phase: recording keeps mic button active");

  capturedVoiceOnState({ phase: "idle" });
  vTree = renderVoice();
  const micIdle = findOne(vTree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.equal(micIdle.props["aria-pressed"], "false", "phase: idle clears mic button active state");
  voiceHost.cleanup();
});

test("NativeBottomPill voice stop works against real createVoiceDockStore and preserves transcript delivery", async () => {
  const { createVoiceDockStore } = await import("../src/voice-dock.mjs");
  const realVoiceStore = createVoiceDockStore();
  const chatKey = "hq0:t-real-voice";
  let phase = "idle";
  let startCalls = 0;
  let stopCalls = 0;
  realVoiceStore.registerVoiceController(chatKey, {
    getPhase: () => phase,
    start() {
      startCalls += 1;
      phase = "recording";
      realVoiceStore.notifyVoiceSessionState(chatKey, { phase: "recording" });
    },
    stop() {
      stopCalls += 1;
      phase = "transcribing";
      realVoiceStore.notifyVoiceSessionState(chatKey, { phase: "transcribing" });
    },
    cancel() {
      phase = "idle";
      realVoiceStore.notifyVoiceSessionState(chatKey, { phase: "idle" });
    },
  });

  const host = makeStatefulReact();
  const fakeClient = {
    listQuestions: async () => [],
    listPinnedFeed: async () => ({}),
    listAttentionFeed: async () => ({}),
    subscribeEvents: () => () => {},
  };
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example",
      apiClient: fakeClient,
      voiceDockStore: realVoiceStore,
      widgetId: "native-pill-real-voice",
      context: { chatKey, threadId: "t-real-voice", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: [{
        id: "moq-rv1",
        title: "Real voice question",
        status: "open",
        thread_key: chatKey,
        prompts: [{ id: "p-rv1", prompt: "Speak reply", options: [], allow_free_text: true }],
      }],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = openQuestionRow(render(), render, "moq-rv1");
  const micStart = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.ok(micStart, "mic button rendered");
  assert.equal(micStart.props["aria-pressed"], "false", "starts idle");

  // 1st click: start recording
  micStart.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.equal(startCalls, 1, "first click starts real voice controller");
  assert.equal(stopCalls, 0, "stop not called yet");
  const micRecording = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.equal(micRecording.props["aria-pressed"], "true", "mic button active while recording");

  // Streaming partials (final: false) must NOT duplicate into the textarea
  realVoiceStore.routeTranscript("ship", { chatKey, final: false });
  realVoiceStore.routeTranscript("ship the", { chatKey, final: false });
  tree = render();
  const textareaDuringPartials = findOne(tree, (n) => n.type === "textarea");
  assert.equal(textareaDuringPartials.props.value, "", "non-final streaming partials are not appended into answer");

  // 2nd click: stop recording (must actually stop controller and keep session target for transcript)
  micRecording.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.equal(stopCalls, 1, "second click stops real voice controller");
  const micStopped = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.equal(micStopped.props["aria-pressed"], "false", "mic button returns to idle once stop accepted");

  // Final transcript arrives after stop: must land cleanly without partial duplication
  const routed = realVoiceStore.routeTranscript("ship the fix", { chatKey, final: true });
  assert.equal(routed, true, "post-stop transcript still routes to active native voice target");
  tree = render();
  const textarea = findOne(tree, (n) => n.type === "textarea");
  assert.ok(textarea, "question free-text textarea rendered");
  assert.equal(textarea.props.value, "ship the fix", "post-stop final transcript inserted once without partial duplication");

  // Failed stop must NOT falsely clear mic active state
  const rejectHost = makeStatefulReact();
  const rejectStore = {
    requestNativeVoice({ action }) {
      if (action === "start") return { handled: true, ok: true, action };
      return { handled: true, ok: false, error: "Stop rejected" };
    },
  };
  const renderReject = () => {
    rejectHost.reset();
    const out = NativeBottomPill({
      React: rejectHost.React,
      jsx,
      momentoOrigin: "https://momento.example",
      apiClient: fakeClient,
      voiceDockStore: rejectStore,
      widgetId: "native-pill-reject-voice",
      context: { chatKey, threadId: "t-real-voice", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: [{
        id: "moq-rv2",
        title: "Reject stop question",
        status: "open",
        thread_key: chatKey,
        prompts: [{ id: "p-rv2", prompt: "Speak reply", options: [], allow_free_text: true }],
      }],
      disableLiveUpdates: true,
    });
    rejectHost.flush();
    return out;
  };
  let rTree = openQuestionRow(renderReject(), renderReject, "moq-rv2");
  findOne(rTree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true")
    .props.onClick({ preventDefault() {}, stopPropagation() {} });
  rTree = renderReject();
  const rMicActive = findOne(rTree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.equal(rMicActive.props["aria-pressed"], "true");
  rMicActive.props.onClick({ preventDefault() {}, stopPropagation() {} });
  rTree = renderReject();
  const rMicStillActive = findOne(rTree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
  assert.equal(rMicStillActive.props["aria-pressed"], "true", "rejected stop keeps mic active");

  host.cleanup();
  rejectHost.cleanup();
});

test("inline media URL validation enforces Momento attachment and raster data URI rules (mo-uecpqq)", () => {
  const origin = "https://momento.example";
  const relAtt = "/api/v1/projects/org/repo/attachments/att-123";
  const absAtt = `${origin}/api/v1/projects/org/repo/attachments/att-123`;
  const crossAtt = "https://evil.example/api/v1/projects/org/repo/attachments/att-123";
  const smallPng = "data:image/png;base64,iVBORw0KGgo=";
  const svgUri = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
  const htmlUri = "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==";
  const oversizedB64 = `data:image/png;base64,${"A".repeat(Math.ceil((MAX_MEDIA_DATA_URI_BYTES + 16) * 4 / 3))}`;

  assert.equal(isMomentoAttachmentUrl(relAtt, origin), true);
  assert.equal(isMomentoAttachmentUrl(absAtt, origin), true);
  assert.equal(isMomentoAttachmentUrl(crossAtt, origin), false);
  assert.equal(isMomentoAttachmentUrl("/api/v1/other", origin), false);

  assert.equal(sanitizeMediaUrl(relAtt, { allowedOrigin: origin, allowDataImage: true }), relAtt);
  assert.equal(sanitizeMediaUrl(absAtt, { allowedOrigin: origin, allowDataImage: false }), absAtt);
  assert.equal(sanitizeMediaUrl(smallPng, { allowedOrigin: origin, allowDataImage: true }), smallPng);
  assert.equal(sanitizeMediaUrl(smallPng, { allowedOrigin: origin, allowDataImage: false }), null);

  assert.equal(sanitizeMediaUrl(svgUri, { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl(htmlUri, { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl(oversizedB64, { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("javascript:alert(1)", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("vbscript:msgbox(1)", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl(crossAtt, { allowedOrigin: origin, allowDataImage: true }), null);

  assert.equal(sanitizeAspectRatio("16/9"), "16 / 9");
  assert.equal(sanitizeAspectRatio("4 / 3"), "4 / 3");
  assert.equal(sanitizeAspectRatio("1/1"), "1 / 1");
  assert.equal(sanitizeAspectRatio("32/32"), "32 / 32");
  assert.equal(sanitizeAspectRatio("0/9"), null);
  assert.equal(sanitizeAspectRatio("33/9"), null);
  assert.equal(sanitizeAspectRatio("16/33"), null);
  assert.equal(sanitizeAspectRatio("16.5/9"), null);
  assert.equal(sanitizeAspectRatio("16/9.2"), null);
  assert.equal(sanitizeAspectRatio("16/9; color:red"), null);
});

test("attachment URL validator rejects path traversal, encoded separators, and query/hash (mo-uecpqq)", () => {
  const origin = "https://momento.example";
  const badRelative = [
    "/api/v1/projects/../../attachments/x",
    "/api/v1/projects/o/r/attachments/%2e%2e",
    "/api/v1/projects/o/r/attachments/%2E%2E",
    "/api/v1/projects/o/r/attachments/a%2fb",
    "/api/v1/projects/o/r/attachments/a%2Fb",
    "/api/v1/projects/o/r/attachments/a%5cb",
    "/api/v1/projects/o/r/attachments/a%5Cb",
    "/api/v1/projects/o/r/attachments/..",
    "/api/v1/projects/o/r/attachments/.",
    "/api/v1/projects/o/r/attachments/att-1?foo=bar",
    "/api/v1/projects/o/r/attachments/att-1#frag",
  ];
  for (const bad of badRelative) {
    assert.equal(isMomentoAttachmentUrl(bad, origin), false, `expected reject for ${bad}`);
    assert.equal(sanitizeMediaUrl(bad, { allowedOrigin: origin, allowDataImage: true }), null, `expected null for ${bad}`);
    const abs = `${origin}${bad}`;
    assert.equal(isMomentoAttachmentUrl(abs, origin), false, `expected reject for ${abs}`);
    assert.equal(sanitizeMediaUrl(abs, { allowedOrigin: origin, allowDataImage: true }), null, `expected null for ${abs}`);
  }
});

test("fetchAttachmentBlob validates Content-Type and Blob MIME type strictly per kind (mo-uecpqq)", async () => {
  const origin = "https://momento.example";
  const att = "/api/v1/projects/o/r/attachments/1";

  const makeClient = (contentType, blobType) => createMomentoApiClient({
    origin,
    tokenExchangeImpl: async () => ({
      token: "test-token",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === "content-type" ? contentType : null) },
      blob: async () => new Blob(["data"], { type: blobType }),
    }),
  });

  // Allowed image & video types (including parameters & uppercase)
  assert.equal(isAllowedAttachmentMimeType("image/PNG; charset=utf-8", "image"), true);
  assert.equal(isAllowedAttachmentMimeType("video/webm; codecs=vp9", "video"), true);
  assert.equal(isAllowedAttachmentMimeType("image/svg+xml", "image"), false);
  assert.equal(isAllowedAttachmentMimeType("text/html", "image"), false);
  assert.equal(isAllowedAttachmentMimeType("image/png", "video"), false);

  const okImg = await makeClient("image/png; charset=binary", "image/png").fetchAttachmentBlob(att, { kind: "image" });
  assert.ok(okImg);
  const okVid = await makeClient("video/mp4; codecs=avc1", "video/mp4").fetchAttachmentBlob(att, { kind: "video" });
  assert.ok(okVid);

  // Disallowed responses throw Error and never return a blob
  for (const [ct, bt, kind] of [
    ["text/html", "text/html", "image"],
    ["image/svg+xml", "image/svg+xml", "image"],
    ["application/octet-stream", "application/octet-stream", "image"],
    ["", "", "image"],
    ["image/png", "text/html", "image"],
    ["text/html", "text/html", "video"],
    ["image/png", "image/png", "video"],
  ]) {
    await assert.rejects(
      () => makeClient(ct, bt).fetchAttachmentBlob(att, { kind }),
      /Disallowed/,
      `expected reject for ${ct} / ${bt} (${kind})`,
    );
  }
});

test("collectAuthorizedMediaUrls enforces both MAX_PROMPT_MEDIA_ITEMS and MAX_QUESTION_MEDIA_ITEMS (mo-uecpqq)", () => {
  const origin = "https://momento.example";
  const makeItems = (prefix, count) => Array.from({ length: count }, (_, i) => ({
    kind: "image",
    url: `/api/v1/projects/o/r/attachments/${prefix}-${i}`,
  }));
  const q = {
    prompts: [
      { id: "p1", media: makeItems("p1", 10) },
      { id: "p2", media: makeItems("p2", 10) },
      { id: "p3", media: makeItems("p3", 5) },
    ],
  };
  const all = collectAuthorizedMediaUrls(q, origin);
  assert.equal(all.length, MAX_QUESTION_MEDIA_ITEMS);
  assert.equal(collectAuthorizedMediaUrls(q, origin, { promptIndex: 0 }).length, MAX_PROMPT_MEDIA_ITEMS);
  assert.equal(collectAuthorizedMediaUrls(q, origin, { promptIndex: 1 }).length, MAX_PROMPT_MEDIA_ITEMS);
  assert.equal(collectAuthorizedMediaUrls(q, origin, { promptIndex: 2 }).length, 0);
});

test("NativeBottomPill renders inline prompt image, playable video, and option video preview with blob cleanup (mo-uecpqq)", async () => {
  const origin = "https://momento.example";
  const imgAtt = "/api/v1/projects/org/repo/attachments/img-1";
  const vidAtt = `${origin}/api/v1/projects/org/repo/attachments/vid-1`;
  const optVidAtt = "/api/v1/projects/org/repo/attachments/opt-vid-1";
  const posterUri = "data:image/png;base64,iVBORw0KGgo=";
  const crossOrigin = "https://evil.example/api/v1/projects/org/repo/attachments/secret";

  const created = [];
  const revoked = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    const u = `blob:test/${created.length + 1}`;
    created.push({ u, blob });
    return u;
  };
  URL.revokeObjectURL = (u) => {
    revoked.push(u);
  };

  try {
    const fetchedUrls = [];
    const fetchedKinds = {};
    const fakeClient = {
      origin,
      async fetchAttachmentBlob(url, options) {
        fetchedUrls.push(url);
        fetchedKinds[url] = options?.kind;
        const type = options?.kind === "video" ? "video/mp4" : "image/png";
        return new Blob(["media-bytes"], { type });
      },
      async loadPinnedFeedData() { return { questions: [], issues: [], projects: [] }; },
      startLiveUpdates() { return () => {}; },
    };

    const collected = collectAuthorizedMediaUrls({
      prompts: [{
        id: "p1",
        media: [
          { kind: "image", url: imgAtt, alt: "Chart", caption: "Before" },
          { kind: "video", url: vidAtt, poster_url: posterUri, caption: "Demo clip", aspect_ratio: "16/9" },
          { kind: "image", url: crossOrigin },
          { kind: "image", url: "javascript:alert(1)" },
        ],
        options: [{
          id: "o1",
          label: "Option A",
          preview: { video_url: optVidAtt, poster_url: posterUri, caption: "Hover clip" },
        }],
      }],
    }, origin);
    assert.deepEqual(collected, [imgAtt, vidAtt, optVidAtt]);

    const host = makeStatefulReact();
    const chatKey = "hq0:t-media";
    const question = {
      id: "moq-media-1",
      title: "Review clip",
      status: "open",
      thread_key: chatKey,
      prompts: [{
        id: "p-media-1",
        prompt: "Does the animation look right?",
        options: [
          {
            id: "opt-yes",
            label: "Yes",
            preview: { video_url: optVidAtt, poster_url: posterUri, caption: "Option preview" },
          },
          { id: "opt-no", label: "No" },
        ],
        media: [
          { kind: "image", url: imgAtt, alt: "Frame 1", caption: "Snapshot" },
          { kind: "video", url: vidAtt, poster_url: posterUri, caption: "Walkthrough", aspect_ratio: "16/9" },
          { kind: "image", url: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", alt: "Blocked SVG" },
        ],
      }],
    };

    const renderPill = (questions = [question]) => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-media-test",
        context: { chatKey, threadId: "t-media", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: questions,
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    const listTree = renderPill();
    assert.equal(fetchedUrls.length, 0, "list view on input tab must perform zero media fetches");
    openQuestionRow(listTree, renderPill, "moq-media-1");
    await new Promise((r) => setTimeout(r, 20));
    const tree = renderPill();

    assert.deepEqual(fetchedUrls.sort(), [imgAtt, optVidAtt, vidAtt].sort());
    assert.equal(fetchedKinds[imgAtt], "image");
    assert.equal(fetchedKinds[vidAtt], "video");
    assert.equal(fetchedKinds[optVidAtt], "video");
    assert.equal(created.length, 3);

    const imgNode = findOne(tree, (n) => n.type === "img" && n.props?.className === "ast-qmedia-img");
    assert.ok(imgNode, "prompt image should render");
    assert.equal(imgNode.props.alt, "Frame 1");
    assert.equal(imgNode.props.loading, "lazy");
    assert.match(imgNode.props.src, /^blob:test\//);

    const vidNode = findOne(tree, (n) => n.type === "video" && n.props?.className === "ast-qmedia-video");
    assert.ok(vidNode, "prompt video should render");
    assert.equal(vidNode.props.controls, true);
    assert.equal(vidNode.props.playsInline, true);
    assert.equal(vidNode.props.preload, "metadata");
    assert.equal(vidNode.props.poster, posterUri);
    assert.equal(vidNode.props.style?.aspectRatio, "16 / 9");
    assert.match(vidNode.props.src, /^blob:test\//);

    const optVidNode = findOne(tree, (n) => n.type === "video" && n.props?.className === "ast-qopt-preview-video");
    assert.ok(optVidNode, "option preview video should render");
    assert.equal(optVidNode.props.controls, true);
    assert.equal(optVidNode.props.playsInline, true);
    assert.equal(optVidNode.props.preload, "metadata");
    assert.match(optVidNode.props.src, /^blob:test\//);

    const captions = findNodes(tree, (n) => n.type === "figcaption").map((n) => n.props.children);
    assert.deepEqual(captions, ["Snapshot", "Walkthrough"]);

    // Unmount must revoke every created object URL
    host.cleanup();
    assert.equal(revoked.length, 3);
    assert.deepEqual(revoked.sort(), created.map((c) => c.u).sort());
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("fetchAttachmentBlob refuses cross-origin URLs without calling fetch (mo-uecpqq)", async () => {
  let fetchCalled = 0;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    fetchImpl: async () => {
      fetchCalled += 1;
      return new Response("ok", { status: 200 });
    },
  });
  const res = await client.fetchAttachmentBlob("https://evil.example/api/v1/projects/o/r/attachments/1", { kind: "image" });
  assert.equal(res, null);
  assert.equal(fetchCalled, 0);
});

test("NativeBottomPill skips media fetches while collapsed and renders loading/error placeholders (mo-uecpqq)", async () => {
  const origin = "https://momento.example";
  const imgOk = "/api/v1/projects/org/repo/attachments/img-load";
  const imgErr = "/api/v1/projects/org/repo/attachments/img-err";
  const created = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const u = `blob:ph/${created.length + 1}`;
    created.push(u);
    return u;
  };
  URL.revokeObjectURL = () => {};

  try {
    let fetchCount = 0;
    const resolvers = new Map();
    const fakeClient = {
      origin,
      fetchAttachmentBlob(url) {
        fetchCount += 1;
        return new Promise((resolve, reject) => {
          resolvers.set(url, { resolve, reject });
        });
      },
      async loadPinnedFeedData() { return { questions: [], issues: [], projects: [] }; },
      startLiveUpdates() { return () => {}; },
    };

    const host = makeStatefulReact();
    const chatKey = "hq0:t-ph";
    const question = {
      id: "moq-ph-1",
      title: "Placeholder test",
      status: "open",
      thread_key: chatKey,
      prompts: [{
        id: "p-ph-1",
        prompt: "Check media states",
        media: [
          { kind: "image", url: imgOk, alt: "Pending shot", caption: "Loading cap" },
          { kind: "image", url: imgErr, alt: "Broken shot", caption: "Error cap" },
        ],
      }],
    };

    const renderPill = (initialExpanded) => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-ph-test",
        context: { chatKey, threadId: "t-ph", environmentId: "hq0", scope: "thread" },
        initialExpanded,
        initialTab: "input",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    // Collapsed: zero media fetches fired
    renderPill(false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 0);
    host.cleanup();

    // Expanded: renders loading placeholders with alt & caption
    const loadingHost = makeStatefulReact();
    const renderExpanded = () => {
      loadingHost.reset();
      const out = NativeBottomPill({
        React: loadingHost.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-ph-test-2",
        context: { chatKey, threadId: "t-ph", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      loadingHost.flush();
      return out;
    };

    const expandedListTree = renderExpanded();
    assert.equal(fetchCount, 0, "input list view triggers zero media fetches before row click");
    openQuestionRow(expandedListTree, renderExpanded, "moq-ph-1");
    const loadingTree = renderExpanded();
    assert.equal(fetchCount, 2);
    const loadingPh = findNodes(loadingTree, (n) => n.props?.["data-t3-pill-media-state"] === "loading");
    assert.equal(loadingPh.length, 2);

    // Reject one with MIME error, resolve the other
    resolvers.get(imgErr).reject(new Error("Disallowed image attachment Content-Type: \"text/html\""));
    resolvers.get(imgOk).resolve(new Blob(["png"], { type: "image/png" }));
    await new Promise((r) => setTimeout(r, 20));
    const settledTree = renderExpanded();
    assert.equal(created.length, 1);

    const imgNode = findOne(settledTree, (n) => n.type === "img" && n.props?.className === "ast-qmedia-img");
    assert.ok(imgNode);
    const errNode = findOne(settledTree, (n) => n.props?.["data-t3-pill-media-state"] === "error");
    assert.ok(errNode);
    const errPh = findOne(errNode, (n) => n.props?.className === "ast-qmedia-placeholder");
    assert.match(String(errPh?.props?.children ?? ""), /Broken shot/);
    const errCap = findOne(errNode, (n) => n.type === "figcaption");
    assert.equal(errCap?.props?.children, "Error cap");
    loadingHost.cleanup();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("NativeBottomPill keeps in-flight media fetch alive when a second question arrives (mo-uecpqq)", async () => {
  const origin = "https://momento.example";
  const img1 = "/api/v1/projects/org/repo/attachments/q1-img";
  const img2 = "/api/v1/projects/org/repo/attachments/q2-img";
  const created = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const u = `blob:race/${created.length + 1}`;
    created.push(u);
    return u;
  };
  URL.revokeObjectURL = () => {};

  try {
    let q1Aborted = false;
    let resolveQ1 = null;
    const fetched = [];
    const fakeClient = {
      origin,
      fetchAttachmentBlob(url, { signal }) {
        fetched.push(url);
        if (url === img1) {
          signal?.addEventListener?.("abort", () => { q1Aborted = true; });
          return new Promise((resolve) => { resolveQ1 = resolve; });
        }
        return Promise.resolve(new Blob(["png"], { type: "image/png" }));
      },
      async loadPinnedFeedData() { return { questions: [], issues: [], projects: [] }; },
      startLiveUpdates() { return () => {}; },
    };

    const host = makeStatefulReact();
    const chatKey = "hq0:t-race";
    const q1 = {
      id: "moq-race-1",
      title: "First question",
      status: "open",
      thread_key: chatKey,
      prompts: [{ id: "p1", prompt: "First", media: [{ kind: "image", url: img1, alt: "Q1 image" }] }],
    };
    const q2 = {
      id: "moq-race-2",
      title: "Second question",
      status: "open",
      thread_key: chatKey,
      prompts: [{ id: "p2", prompt: "Second", media: [{ kind: "image", url: img2, alt: "Q2 image" }] }],
    };

    const renderPill = (questions) => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-race-test",
        context: { chatKey, threadId: "t-race", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: questions,
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    const listTree = renderPill([q1]);
    assert.deepEqual(fetched, [], "no media fetch while on input list view");
    openQuestionRow(listTree, () => renderPill([q1]), "moq-race-1");
    assert.deepEqual(fetched, [img1]);

    // Second question arrives while q1's media fetch is still pending.
    renderPill([q1, q2]);
    assert.equal(q1Aborted, false, "q1 media fetch must NOT be aborted when q2 arrives");
    // Only the expanded question's active prompt (q1) is fetched.
    assert.deepEqual(fetched, [img1]);

    // Resolve q1's fetch and verify it renders cleanly.
    resolveQ1(new Blob(["png"], { type: "image/png" }));
    await new Promise((r) => setTimeout(r, 20));
    const tree = renderPill([q1, q2]);
    const imgNode = findOne(tree, (n) => n.type === "img" && n.props?.className === "ast-qmedia-img");
    assert.ok(imgNode, "q1 image should render once resolved");
    assert.equal(imgNode.props.alt, "Q1 image");
    assert.equal(created.length, 1);

    host.cleanup();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("NativeBottomPill skips question media fetches when expanded on a non-input tab (mo-uecpqq)", async () => {
  const origin = "https://momento.example";
  const imgAtt = "/api/v1/projects/org/repo/attachments/hidden-tab-img";
  const chatKey = "hq0:t-hidden-tab";
  const question = {
    id: "moq-hidden-tab-1",
    title: "Open question behind Active tab",
    status: "open",
    thread_key: chatKey,
    prompts: [{
      id: "p1",
      prompt: "Check image",
      media: [{ kind: "image", url: imgAtt, alt: "Hidden shot" }],
    }],
  };
  const activeIssue = {
    id: "mo-active-1",
    title: "Running worker",
    status: "in_progress",
    thread_key: chatKey,
  };

  let fetchCount = 0;
  let aborted = false;
  const fakeClient = {
    origin,
    fetchAttachmentBlob(_url, { signal }) {
      fetchCount += 1;
      signal?.addEventListener?.("abort", () => { aborted = true; });
      return new Promise(() => {});
    },
    async loadPinnedFeedData() { return { questions: [], issues: [], projects: [] }; },
    startLiveUpdates() { return () => {}; },
  };

  const host = makeStatefulReact();
  const renderPill = (initialTab) => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: origin,
      apiClient: fakeClient,
      widgetId: "native-pill-hidden-tab-test",
      context: { chatKey, threadId: "t-hidden-tab", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab,
      initialQuestions: [question],
      initialIssues: [activeIssue],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  // Opening on Active/Running ("own") tab with an open question must trigger zero attachment fetches.
  const ownTree = renderPill("own");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 0);

  // Switching to Input tab shows list view (zero fetches); clicking the row starts the fetch; switching back to Active ("own") aborts it.
  const inputTabBtn = findOne(ownTree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  assert.ok(inputTabBtn, "input tab button should render");
  inputTabBtn.props.onClick?.();
  const inputListTree = renderPill("own");
  assert.equal(fetchCount, 0, "input list view performs zero media fetches");
  const inputTree = openQuestionRow(inputListTree, () => renderPill("own"), "moq-hidden-tab-1");
  const activeTabBtn = findOne(inputTree, (n) => n.props?.["data-t3-pill-tab"] === "own");
  assert.ok(activeTabBtn, "active tab button should render");
  assert.equal(fetchCount, 1);
  assert.equal(aborted, false);

  activeTabBtn.props.onClick?.();
  renderPill("own");
  assert.equal(aborted, true, "switching away from input tab must abort in-flight media fetch");
  host.cleanup();
});

test("NativeBottomPill keys media cache by kind:url across same prompt and question transitions (mo-uecpqq)", async () => {
  const origin = "https://momento.example";
  const sharedAtt = "/api/v1/projects/org/repo/attachments/shared-png";
  const fullUrl = `${origin}${sharedAtt}`;
  const chatKey = "hq0:t-kind-key";

  // collectAuthorizedMediaEntries must emit distinct entries for image and video of the same URL.
  const entries = collectAuthorizedMediaEntries({
    prompts: [{
      id: "p1",
      media: [
        { kind: "image", url: sharedAtt, alt: "As image" },
        { kind: "video", url: sharedAtt, alt: "As video" },
      ],
    }],
  }, origin);
  assert.deepEqual(entries, [
    { url: sharedAtt, kind: "image" },
    { url: sharedAtt, kind: "video" },
  ]);

  const created = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const u = `blob:kind/${created.length + 1}`;
    created.push(u);
    return u;
  };
  URL.revokeObjectURL = () => {};

  try {
    const fetchCalls = [];
    const client = createMomentoApiClient({
      origin,
      fetchImpl: async (url) => {
        const urlStr = String(url);
        if (urlStr.includes("/api/v1/auth/tailscale-widget-token")) {
          return new Response(JSON.stringify({ token: "test-tok", expires_in: 3600 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        fetchCalls.push(urlStr);
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      },
    });

    // Case 1: Same prompt references the same PNG attachment as both image and video.
    const samePromptQuestion = {
      id: "moq-kind-same",
      title: "Same prompt dual kind",
      status: "open",
      thread_key: chatKey,
      prompts: [{
        id: "p-dual",
        prompt: "Compare image and video",
        media: [
          { kind: "image", url: sharedAtt, alt: "Valid PNG", caption: "Image cap" },
          { kind: "video", url: sharedAtt, alt: "Wrong MIME video", caption: "Video cap" },
        ],
      }],
    };

    const host1 = makeStatefulReact();
    const renderSame = () => {
      host1.reset();
      const out = NativeBottomPill({
        React: host1.React,
        jsx,
        momentoOrigin: origin,
        apiClient: client,
        widgetId: "native-pill-kind-same",
        context: { chatKey, threadId: "t-kind-key", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [samePromptQuestion],
        disableLiveUpdates: true,
      });
      host1.flush();
      return out;
    };

    openQuestionRow(renderSame(), renderSame, "moq-kind-same");
    await new Promise((r) => setTimeout(r, 25));
    const tree1 = renderSame();

    assert.equal(fetchCalls.length, 2, "image and video must be fetched independently");
    const img1 = findOne(tree1, (n) => n.type === "img" && n.props?.className === "ast-qmedia-img");
    assert.ok(img1, "image entry should render as <img>");
    assert.equal(img1.props.alt, "Valid PNG");
    const vid1 = findOne(tree1, (n) => n.type === "video" && n.props?.className === "ast-qmedia-video");
    assert.equal(vid1, null, "video entry must not reuse cached PNG blob");
    const errFig1 = findOne(
      tree1,
      (n) => n.props?.["data-t3-pill-media-kind"] === "video" && n.props?.["data-t3-pill-media-state"] === "error",
    );
    assert.ok(errFig1, "video entry should render error placeholder");
    const errPh1 = findOne(errFig1, (n) => n.props?.className === "ast-qmedia-placeholder");
    assert.match(String(errPh1?.props?.children ?? ""), /Video unavailable — Wrong MIME video/);
    const errCap1 = findOne(errFig1, (n) => n.type === "figcaption");
    assert.equal(errCap1?.props?.children, "Video cap");
    assert.equal(created.length, 1);
    host1.cleanup();

    // Case 2: First prompt requests URL as image, next prompt requests same URL as video.
    fetchCalls.length = 0;
    const seqQuestion = {
      id: "moq-kind-seq",
      title: "Image then video",
      status: "open",
      thread_key: chatKey,
      prompts: [
        {
          id: "p1",
          prompt: "Image prompt",
          required: false,
          options: [{ id: "o1", label: "Continue" }],
          media: [{ kind: "image", url: sharedAtt, alt: "First PNG", caption: "First cap" }],
        },
        {
          id: "p2",
          prompt: "Video prompt",
          required: false,
          media: [{ kind: "video", url: sharedAtt, alt: "Second video", caption: "Second cap" }],
        },
      ],
    };

    const host2 = makeStatefulReact();
    const renderSeq = () => {
      host2.reset();
      const out = NativeBottomPill({
        React: host2.React,
        jsx,
        momentoOrigin: origin,
        apiClient: client,
        widgetId: "native-pill-kind-seq",
        context: { chatKey, threadId: "t-kind-key", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [seqQuestion],
        disableLiveUpdates: true,
      });
      host2.flush();
      return out;
    };

    openQuestionRow(renderSeq(), renderSeq, "moq-kind-seq");
    await new Promise((r) => setTimeout(r, 25));
    const treeImg = renderSeq();
    assert.ok(findOne(treeImg, (n) => n.type === "img" && n.props?.className === "ast-qmedia-img"));

    const optBtn = findOne(treeImg, (n) => n.props?.["data-t3-pill-option-id"] === "o1");
    if (optBtn) optBtn.props.onClick?.();
    const treeReady = renderSeq();
    const nextBtn = findOne(treeReady, (n) => n.type === "button" && n.props?.children === "Next");
    assert.ok(nextBtn, "Next button should render for multi-prompt question");
    nextBtn.props.onClick?.();

    renderSeq();
    await new Promise((r) => setTimeout(r, 25));
    const treeVid = renderSeq();
    assert.equal(fetchCalls.filter((u) => u.includes("/attachments/")).length, 2, "transition from image to video must refetch with video kind check");
    assert.equal(findOne(treeVid, (n) => n.type === "video" && n.props?.className === "ast-qmedia-video"), null);
    const errFig2 = findOne(
      treeVid,
      (n) => n.props?.["data-t3-pill-media-kind"] === "video" && n.props?.["data-t3-pill-media-state"] === "error",
    );
    assert.ok(errFig2, "second prompt video entry should render error placeholder");
    const errPh2 = findOne(errFig2, (n) => n.props?.className === "ast-qmedia-placeholder");
    assert.match(String(errPh2?.props?.children ?? ""), /Video unavailable — Second video/);
    const errCap2 = findOne(errFig2, (n) => n.type === "figcaption");
    assert.equal(errCap2?.props?.children, "Second cap");
    host2.cleanup();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

function collectText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "object" && node.props) return collectText(node.props.children);
  return "";
}

test("mo-ftoz84: safeQuestionImageUrl validates attachment/https/raster data URLs and blocks unsafe schemes and cross-origin auth", async () => {
  const origin = "https://momento.example";

  // Allowed relative Momento attachment path (needsAuth: true)
  const rel = safeQuestionImageUrl("/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/a2c14020", origin);
  assert.deepEqual(rel, {
    url: "/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/a2c14020",
    needsAuth: true,
    kind: "attachment",
  });

  // Allowed same-origin Momento attachment URL (needsAuth: true)
  const sameOrigin = safeQuestionImageUrl(`${origin}/api/v1/projects/org/repo/attachments/att-1`, origin);
  assert.equal(sameOrigin?.needsAuth, true);
  assert.equal(sameOrigin?.kind, "attachment");

  // Cross-origin https URL is allowed for display, NEVER needsAuth (no bearer token leak)
  const crossOrigin = safeQuestionImageUrl("https://cdn.other.example/api/v1/projects/org/repo/attachments/att-1", origin);
  assert.equal(crossOrigin?.needsAuth, false);
  assert.equal(crossOrigin?.kind, "external");

  // Raster data URIs allowed within 256 KiB
  const pngData = "data:image/png;base64,iVBORw0KGgo=";
  assert.deepEqual(safeQuestionImageUrl(pngData, origin), { url: pngData, needsAuth: false, kind: "data" });

  // Rejected unsafe schemes, SVG data URIs, traversal, credentials, oversized data URIs
  assert.equal(safeQuestionImageUrl("javascript:alert(1)", origin), null);
  assert.equal(safeQuestionImageUrl("vbscript:msgbox(1)", origin), null);
  assert.equal(safeQuestionImageUrl("data:text/html,<script>alert(1)</script>", origin), null);
  assert.equal(safeQuestionImageUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", origin), null);
  assert.equal(safeQuestionImageUrl("https://user:pass@example.com/a.png", origin), null);
  assert.equal(safeQuestionImageUrl("/api/v1/projects/org/repo/attachments/../secret", origin), null);
  assert.equal(safeQuestionImageUrl("//evil.example/a.png", origin), null);
  assert.equal(safeQuestionImageUrl(`data:image/png;base64,${"A".repeat(270_000)}`, origin), null);

  // extractOptionPreview supports both option.preview and top-level fallbacks
  assert.deepEqual(
    extractOptionPreview({
      id: "o1",
      label: "Approve",
      preview: { image_url: "/api/v1/projects/o/r/attachments/1", caption: "Grid preview", alt: "Grid alt" },
    }),
    {
      imageUrl: "/api/v1/projects/o/r/attachments/1",
      caption: "Grid preview",
      alt: "Grid alt",
      aspectRatio: null,
    },
  );
  assert.equal(extractOptionPreview({ id: "o2", label: "No preview" }), null);

  // collectMarkdownImageUrls only returns auth-needed Momento attachment paths
  assert.deepEqual(
    collectMarkdownImageUrls("Look:\n![A](/api/v1/projects/o/r/attachments/a1)\n![B](https://cdn.example/b.png)", origin),
    ["/api/v1/projects/o/r/attachments/a1"],
  );

  // fetchAttachmentBlob attaches Bearer token ONLY to same-origin Momento URLs
  const fetchCalls = [];
  const client = createMomentoApiClient({
    origin,
    tokenExchangeImpl: async () => ({
      token: "motw_test_token",
      expires_in_secs: 60,
    }),
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), headers: init?.headers ?? {} });
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? "image/png" : "") },
        blob: async () => ({ type: "image/png", size: 4 }),
      };
    },
  });

  // Cross-origin URL must be rejected without issuing any fetch
  const rejectedCross = await client.fetchAttachmentBlob("https://evil.example/api/v1/projects/o/r/attachments/x");
  assert.equal(rejectedCross, null);
  assert.equal(fetchCalls.length, 0, "must never send request or Bearer auth to cross-origin URL");

  // Path traversal and encoded traversal MUST be rejected
  assert.equal(safeQuestionImageUrl("/api/v1/projects/../../attachments/x", origin), null);
  assert.equal(safeQuestionImageUrl("/api/v1/projects/o/r/attachments/%2e%2e", origin), null);
  assert.equal(safeQuestionImageUrl("/api/v1/projects/o/r/attachments/foo%2fbar", origin), null);
  assert.equal(safeQuestionImageUrl("/api/v1/projects/o/r/attachments/foo%5cbar", origin), null);
  assert.equal(await client.fetchAttachmentBlob("/api/v1/projects/../../attachments/x"), null);
  assert.equal(await client.fetchAttachmentBlob("/api/v1/projects/o/r/attachments/%2e%2e"), null);
  assert.equal(await client.fetchAttachmentBlob("/api/v1/projects/o/r/attachments/foo%2fbar"), null);
  assert.equal(fetchCalls.length, 0, "traversal URLs must never trigger fetch");

  // Same-origin relative attachment URL fetches with Bearer auth
  const blob = await client.fetchAttachmentBlob("/api/v1/projects/o/r/attachments/ok-1", { kind: "image" });
  assert.ok(blob);
  const attCall = fetchCalls.find((c) => c.url.includes("/attachments/ok-1"));
  assert.ok(attCall);
  assert.equal(attCall.headers.Authorization, "Bearer motw_test_token");
});

test("mo-ftoz84: Markdown renders block & inline images (never raw !alt) and nested lists", () => {
  const origin = "https://momento.example";
  const md = [
    "Intro text",
    "![Contact Sheet](/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/a2c14020)",
    "Inline ![Mini](https://cdn.example/mini.png) here",
    "- **Key fixes:**",
    "  - Scene 1: Crawl toward Mjolnir",
    "  - Scene 2: Unmasked lift",
    "- Next top bullet",
  ].join("\n");

  const zoomEvents = [];
  const tree = renderQuestionMarkdown(jsx, md, {
    inline: false,
    momentoOrigin: origin,
    resolveImageSrc: (u) => (u.startsWith("/api/v1/") ? `blob:${u}` : u),
    onZoomImage: (payload) => zoomEvents.push(payload),
  });

  // Must NOT contain raw "!Contact Sheet" or "!Mini" text anywhere
  const texts = collectText(tree);
  assert.ok(!texts.includes("!Contact Sheet"), `must not render raw !alt text: ${texts}`);
  assert.ok(!texts.includes("!Mini"), `must not render raw inline !alt text: ${texts}`);

  // Both block and inline images render as <img>
  const imgs = findNodes(tree, (n) => n.type === "img");
  assert.equal(imgs.length, 2, "expected 2 rendered <img> elements");
  assert.equal(imgs[0].props.src, "blob:/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/a2c14020");
  assert.equal(imgs[0].props.alt, "Contact Sheet");
  assert.equal(imgs[1].props.src, "https://cdn.example/mini.png");
  assert.equal(imgs[1].props.alt, "Mini");

  // Zoom button on Markdown image opens lightbox payload
  const zoomBtns = findNodes(tree, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
  assert.equal(zoomBtns.length, 2);
  let stopped = false;
  zoomBtns[0].props.onClick({ stopPropagation() { stopped = true; }, preventDefault() {} });
  assert.equal(stopped, true);
  assert.equal(zoomEvents.length, 1);
  assert.equal(zoomEvents[0].src, "blob:/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/a2c14020");

  // Nested unordered list: top-level <ul> contains <li> with a nested <ul> for Scene 1 & Scene 2
  const topUl = findOne(tree, (n) => n.type === "ul");
  assert.ok(topUl, "expected top-level <ul>");
  const nestedUl = findOne(topUl.props.children, (n) => n.type === "ul");
  assert.ok(nestedUl, "expected nested <ul> inside parent <li>");
  const nestedItems = findNodes(nestedUl, (n) => n.type === "li");
  assert.equal(nestedItems.length, 2, "expected 2 nested sub-bullet <li> items");
  assert.match(collectText(nestedItems[0]), /Scene 1/);
  assert.match(collectText(nestedItems[1]), /Scene 2/);
});

test("mo-ftoz84: option preview image, caption, and zoom lightbox work without toggling selection and revoke blob URLs on unmount", async () => {
  const origin = "https://momento.example";
  const createdUrls = [];
  const revokedUrls = [];
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  globalThis.URL.createObjectURL = (blob) => {
    const id = `blob:mock-${createdUrls.length + 1}-${blob?.size ?? 0}`;
    createdUrls.push(id);
    return id;
  };
  globalThis.URL.revokeObjectURL = (url) => {
    revokedUrls.push(url);
  };

  try {
    const fetchedUrls = [];
    const fakeClient = {
      origin,
      fetchAttachmentBlob: async (url) => {
        fetchedUrls.push(url);
        return { type: "image/png", size: 42 };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
    };

    const question = {
      id: "moq-preview-1",
      title: "We Are Never Alone (v5)",
      context: "![Contact Sheet](/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/ctx-1)\n- Parent\n  - Child",
      status: "open",
      thread_key: "t3:preview",
      prompts: [
        {
          id: "p-prev",
          prompt: "How does the 3D blocking look?",
          multi_select: false,
          options: [
            {
              id: "opt-approve",
              label: "Approve Shooting Screenplay",
              description: "Lock all 8 scenes.",
              recommended: true,
              preview: {
                image_url: "/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/opt-1",
                caption: "Full 8-scene articulated 3D mannequin previs grid",
                alt: "8-scene previs grid",
              },
            },
            {
              id: "opt-revise",
              label: "Revise Act I-IV",
              description: "Need tweaks.",
            },
          ],
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-preview-test",
        context: { chatKey: "t3:preview", threadId: "t-prev", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = openQuestionRow(render(), render, "moq-preview-1");
    // Wait for async fetchAttachmentBlob promises to resolve
    await new Promise((r) => setTimeout(r, 10));
    tree = render();

    assert.ok(fetchedUrls.includes("/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/ctx-1"));
    assert.ok(fetchedUrls.includes("/api/v1/projects/ThomasMcFarlane/Kinetta/attachments/opt-1"));
    assert.equal(createdUrls.length, 2, "created blob object URLs for both markdown and option preview images");

    // Option preview image & caption rendered
    const previewWrap = findOne(tree, (n) => n.props?.["data-t3-pill-option-preview"] === "opt-approve");
    assert.ok(previewWrap, "expected option preview wrapper");
    const previewImg = findOne(previewWrap, (n) => n.type === "img" && n.props?.className === "ast-qopt-preview-img");
    assert.ok(previewImg, "expected option preview <img>");
    assert.ok(previewImg.props.src.startsWith("blob:mock-"));
    assert.match(collectText(previewWrap), /Full 8-scene articulated 3D mannequin previs grid/);

    // Clicking zoom opens lightbox and MUST NOT toggle option selection
    const zoomBtn = findOne(previewWrap, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
    assert.ok(zoomBtn, "expected zoom overlay button");
    let zoomStopped = false;
    zoomBtn.props.onClick({ stopPropagation() { zoomStopped = true; }, preventDefault() {} });
    assert.equal(zoomStopped, true);

    tree = render();
    const lightbox = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true");
    assert.ok(lightbox, "expected lightbox dialog to open");
    const optBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "opt-approve");
    assert.equal(optBtn.props["aria-checked"], "false", "clicking zoom must NOT select the option");

    // Clicking close button closes lightbox
    const closeBtn = findOne(lightbox, (n) => n.type === "button" && n.props?.className === "mo-preview-lightbox-close");
    closeBtn.props.onClick({ stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), null);

    // Reopen and close via Escape key on pill container
    const zoomBtn2 = findOne(
      findOne(tree, (n) => n.props?.["data-t3-pill-option-preview"] === "opt-approve"),
      (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn",
    );
    zoomBtn2.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"));
    tree.props.onKeyDown({ key: "Escape", stopPropagation() {}, preventDefault() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), null);

    // Unmount revokes all created blob object URLs
    host.cleanup();
    assert.equal(revokedUrls.length, 2, "unmount must revoke all created blob object URLs");
    for (const url of createdUrls) {
      assert.ok(revokedUrls.includes(url), `expected revoked URL ${url}`);
    }
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test("mo-ftoz84: lightbox traps Tab/Shift+Tab and Space/Enter, focuses close button, and restores previous focus", async () => {
  const origin = "https://momento.example";
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;

  let focusCountClose = 0;
  let focusCountPrev = 0;
  const prevBtn = { isConnected: true, focus() { focusCountPrev += 1; } };
  const closeEl = { focus() { focusCountClose += 1; } };
  const listeners = [];

  globalThis.document = {
    hidden: false,
    activeElement: prevBtn,
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture }); },
    removeEventListener(type, fn) {
      const idx = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };
  globalThis.window = {
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture }); },
    removeEventListener(type, fn) {
      const idx = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };
  globalThis.URL.createObjectURL = () => "blob:mock-trap-1";
  globalThis.URL.revokeObjectURL = () => {};

  try {
    const fakeClient = {
      origin,
      fetchAttachmentBlob: async () => ({ type: "image/png", size: 10 }),
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
    };
    const question = {
      id: "moq-trap-1",
      title: "Focus Trap",
      status: "open",
      thread_key: "t3:trap",
      prompts: [
        {
          id: "p-trap",
          prompt: "Pick one",
          multi_select: false,
          options: [
            {
              id: "opt-a",
              label: "Option A",
              preview: { image_url: "/api/v1/projects/o/r/attachments/trap-1", alt: "A" },
            },
          ],
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-trap-test",
        context: { chatKey: "t3:trap", threadId: "t-trap", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = openQuestionRow(render(), render, "moq-trap-1");
    await new Promise((r) => setTimeout(r, 10));
    tree = render();

    const zoomBtn = findOne(tree, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
    assert.ok(zoomBtn);
    zoomBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();

    const lightbox = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true");
    assert.ok(lightbox);
    const closeBtn = findOne(lightbox, (n) => n.type === "button" && n.props?.className === "mo-preview-lightbox-close");
    assert.ok(closeBtn?.props?.ref);
    // Attach simulated DOM node to ref and re-trigger render
    closeBtn.props.ref.current = closeEl;

    // Tab and Shift+Tab are intercepted and keep focus on close button
    let tabPrevented = 0;
    let tabStopped = 0;
    const keyListener = listeners.find((l) => l.type === "keydown");
    assert.ok(keyListener, "expected document/window keydown trap listener");
    keyListener.fn({
      key: "Tab",
      shiftKey: false,
      preventDefault() { tabPrevented += 1; },
      stopPropagation() { tabStopped += 1; },
    });
    keyListener.fn({
      key: "Tab",
      shiftKey: true,
      preventDefault() { tabPrevented += 1; },
      stopPropagation() { tabStopped += 1; },
    });
    assert.equal(tabPrevented, 2);
    assert.equal(tabStopped, 2);
    assert.equal(focusCountClose, 2);

    // Space / Enter on background target are blocked while lightbox is open
    let bgPrevented = 0;
    let bgStopped = 0;
    keyListener.fn({
      key: " ",
      target: prevBtn,
      preventDefault() { bgPrevented += 1; },
      stopPropagation() { bgStopped += 1; },
    });
    keyListener.fn({
      key: "Enter",
      target: prevBtn,
      preventDefault() { bgPrevented += 1; },
      stopPropagation() { bgStopped += 1; },
    });
    assert.equal(bgPrevented, 2);
    assert.equal(bgStopped, 2);

    // Space / Enter on the close button itself is allowed through
    let closePrevented = 0;
    keyListener.fn({
      key: "Enter",
      target: closeEl,
      preventDefault() { closePrevented += 1; },
      stopPropagation() {},
    });
    assert.equal(closePrevented, 0);

    // Closing lightbox restores focus to previous active element
    closeBtn.props.onClick({ stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), null);
    assert.equal(focusCountPrev, 1);

    host.cleanup();
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});

test("mo-ftoz84: failed image URL is cleared when inactive and retried cleanly when reused by a later question", async () => {
  const origin = "https://momento.example";
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  const createdUrls = [];
  globalThis.URL.createObjectURL = () => {
    const id = `blob:mock-retry-${createdUrls.length + 1}`;
    createdUrls.push(id);
    return id;
  };
  globalThis.URL.revokeObjectURL = () => {};

  try {
    const sharedUrl = "/api/v1/projects/o/r/attachments/flaky-1";
    let attempts = 0;
    let emitQuestions = () => {};
    let currentList = [];

    const q1 = {
      id: "moq-retry-1",
      title: "First",
      status: "open",
      thread_key: "t3:retry",
      prompts: [{ id: "p1", prompt: "Q1", options: [{ id: "o1", label: "Opt", preview: { image_url: sharedUrl } }] }],
    };
    const q2 = {
      id: "moq-retry-2",
      title: "Second",
      status: "open",
      thread_key: "t3:retry",
      prompts: [{ id: "p2", prompt: "Q2", options: [{ id: "o2", label: "Opt", preview: { image_url: sharedUrl } }] }],
    };
    currentList = [q1];

    const fakeClient = {
      origin,
      listQuestions: async () => currentList,
      listIssues: async () => [],
      fetchAttachmentBlob: async (url) => {
        if (url === sharedUrl) {
          attempts += 1;
          if (attempts === 1) return null; // fail first time
          return { type: "image/png", size: 99 }; // succeed on retry
        }
        return null;
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      startLiveUpdates: ({ onRefresh }) => {
        emitQuestions = (nextList) => {
          currentList = nextList;
          onRefresh?.();
        };
        return () => {};
      },
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-retry-test",
        context: { chatKey: "t3:retry", threadId: "t-retry", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [q1],
      });
      host.flush();
      return out;
    };

    // Initial load opens list first (zero fetches), then clicking row attempts and fails
    const listTree = render();
    assert.equal(attempts, 0, "list view performs zero attachment fetches");
    openQuestionRow(listTree, render, "moq-retry-1");
    await new Promise((r) => setTimeout(r, 15));
    let tree = render();
    assert.equal(attempts, 1);
    assert.equal(findOne(tree, (n) => n.type === "img" && n.props?.className === "ast-qopt-preview-img"), null);

    // Question leaves active list via SSE refresh -> failed URL cleared
    emitQuestions([]);
    await new Promise((r) => setTimeout(r, 15));
    render();

    // New question reusing same URL arrives -> open row -> retries cleanly and renders image
    emitQuestions([q2]);
    await new Promise((r) => setTimeout(r, 15));
    // The empty pill must stay collapsed when new questions arrive.
    const reopened = render();
    assert.equal(findOne(reopened, (n) => n.props?.["data-t3-pill-question-row"]), null);
    findOne(reopened, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
    openQuestionRow(render(), render, "moq-retry-2");
    await new Promise((r) => setTimeout(r, 15));
    tree = render();
    assert.equal(attempts, 2, "expected failed URL to be retried when reused by a later question");
    const retryImg = findOne(tree, (n) => n.type === "img" && n.props?.className === "ast-qopt-preview-img");
    assert.ok(retryImg, "expected retried option preview <img> to render");
    assert.ok(retryImg.props.src.startsWith("blob:mock-retry-"));

    host.cleanup();
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test("mo-ftoz84: removing or answering a question revokes its blob URL and closes an open lightbox", async () => {
  const origin = "https://momento.example";
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  const revokedUrls = [];
  globalThis.URL.createObjectURL = () => "blob:mock-stale-lb-1";
  globalThis.URL.revokeObjectURL = (url) => { revokedUrls.push(url); };

  try {
    let currentList = [];
    let emitQuestions = () => {};
    const q1 = {
      id: "moq-lb-1",
      title: "First",
      status: "open",
      thread_key: "t3:lb",
      prompts: [{ id: "p1", prompt: "Q1", options: [{ id: "o1", label: "Opt", preview: { image_url: "/api/v1/projects/o/r/attachments/lb-1" } }] }],
    };
    const q2 = {
      id: "moq-lb-2",
      title: "Second",
      status: "open",
      thread_key: "t3:lb",
      prompts: [{ id: "p2", prompt: "Q2", options: [{ id: "o2", label: "Opt 2" }] }],
    };
    currentList = [q1];

    const fakeClient = {
      origin,
      listQuestions: async () => currentList,
      listIssues: async () => [],
      fetchAttachmentBlob: async () => ({ type: "image/png", size: 22 }),
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      startLiveUpdates: ({ onRefresh }) => {
        emitQuestions = (nextList) => {
          currentList = nextList;
          onRefresh?.();
        };
        return () => {};
      },
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-stale-lb-test",
        context: { chatKey: "t3:lb", threadId: "t-lb", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [q1],
      });
      host.flush();
      return out;
    };

    let tree = openQuestionRow(render(), render, "moq-lb-1");
    await new Promise((r) => setTimeout(r, 15));
    tree = render();

    const zoomBtn = findOne(tree, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
    assert.ok(zoomBtn);
    zoomBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), "lightbox should be open");

    // SSE replaces q1 with q2 -> blob URL revoked and stale lightbox auto-closed
    emitQuestions([q2]);
    await new Promise((r) => setTimeout(r, 15));
    render();
    tree = render();
    assert.ok(revokedUrls.includes("blob:mock-stale-lb-1"), "blob URL should be revoked");
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), null, "stale lightbox must close when its blob URL is revoked");

    host.cleanup();
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test("mo-ftoz84: collapsed pill and non-input tab perform zero attachment image fetches", async () => {
  const origin = "https://momento.example";
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  globalThis.URL.createObjectURL = () => "blob:mock-lazy-1";
  globalThis.URL.revokeObjectURL = () => {};

  try {
    const fetchedUrls = [];
    const fakeClient = {
      origin,
      fetchAttachmentBlob: async (url) => {
        fetchedUrls.push(url);
        return { type: "image/png", size: 15 };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
    };
    const question = {
      id: "moq-lazy-1",
      title: "Lazy Check",
      context: "![Ctx](/api/v1/projects/o/r/attachments/lazy-ctx)",
      status: "open",
      thread_key: "t3:lazy",
      prompts: [
        {
          id: "p-lazy-1",
          prompt: "Step 1",
          options: [{ id: "o1", label: "Opt", preview: { image_url: "/api/v1/projects/o/r/attachments/lazy-p1" } }],
        },
        {
          id: "p-lazy-2",
          prompt: "Step 2",
          options: [{ id: "o2", label: "Opt 2", preview: { image_url: "/api/v1/projects/o/r/attachments/lazy-p2" } }],
        },
      ],
    };

    // 1. Collapsed pill triggers zero fetches
    const hostCollapsed = makeStatefulReact();
    const renderCollapsed = () => {
      hostCollapsed.reset();
      const out = NativeBottomPill({
        React: hostCollapsed.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-lazy-collapsed",
        context: { chatKey: "t3:lazy", threadId: "t-lazy", environmentId: "hq0", scope: "thread" },
        initialExpanded: false,
        initialTab: "input",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      hostCollapsed.flush();
      return out;
    };
    renderCollapsed();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchedUrls.length, 0, "collapsed pill must perform zero attachment image fetches");
    hostCollapsed.cleanup();

    // 2. Expanded pill on non-input tab ("own") triggers zero fetches
    const hostActiveTab = makeStatefulReact();
    const renderActiveTab = () => {
      hostActiveTab.reset();
      const out = NativeBottomPill({
        React: hostActiveTab.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-lazy-tab",
        context: { chatKey: "t3:lazy", threadId: "t-lazy", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "own",
        initialQuestions: [question],
        initialIssues: [{ id: "mo-act-1", title: "Running", status: "in_progress", scope: "thread", thread_key: "t3:lazy" }],
        disableLiveUpdates: true,
      });
      hostActiveTab.flush();
      return out;
    };
    renderActiveTab();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchedUrls.length, 0, "non-input tab must perform zero attachment image fetches");
    hostActiveTab.cleanup();

    // 3. Expanded pill on input tab stays at zero fetches in list view; clicking the row fetches only context + active prompt (not step 2)
    const hostInput = makeStatefulReact();
    const renderInput = () => {
      hostInput.reset();
      const out = NativeBottomPill({
        React: hostInput.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-lazy-input",
        context: { chatKey: "t3:lazy", threadId: "t-lazy", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      hostInput.flush();
      return out;
    };
    const inputListTree = renderInput();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchedUrls.length, 0, "input tab list view must perform zero attachment image fetches");
    openQuestionRow(inputListTree, renderInput, "moq-lazy-1");
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(fetchedUrls.includes("/api/v1/projects/o/r/attachments/lazy-ctx"));
    assert.ok(fetchedUrls.includes("/api/v1/projects/o/r/attachments/lazy-p1"));
    assert.ok(!fetchedUrls.includes("/api/v1/projects/o/r/attachments/lazy-p2"), "inactive prompt images must not be fetched eagerly");
    hostInput.cleanup();
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test("mo-ftoz84 R2: direct question transition retries failed URL and closes stale lightbox on shared image", async () => {
  const origin = "https://momento.example";
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  let seq = 0;
  globalThis.URL.createObjectURL = () => `blob:mock-r2-${++seq}`;
  globalThis.URL.revokeObjectURL = () => {};

  try {
    const sharedFailUrl = "/api/v1/projects/o/r/attachments/shared-fail";
    const sharedOkUrl = "/api/v1/projects/o/r/attachments/shared-ok";
    let failAttempts = 0;
    let currentList = [];
    let emitQuestions = () => {};

    const q1 = {
      id: "moq-r2-1",
      title: "Question 1",
      status: "open",
      thread_key: "t3:r2",
      prompts: [{
        id: "p1",
        prompt: "Pick one",
        options: [
          { id: "o1", label: "Opt 1", preview: { image_url: sharedFailUrl } },
          { id: "o2", label: "Opt 2", preview: { image_url: sharedOkUrl, caption: "Q1 caption" } },
        ],
      }],
    };
    const q2 = {
      id: "moq-r2-2",
      title: "Question 2",
      status: "open",
      thread_key: "t3:r2",
      prompts: [{
        id: "p2",
        prompt: "Pick two",
        options: [
          { id: "o3", label: "Opt 3", preview: { image_url: sharedFailUrl } },
          { id: "o4", label: "Opt 4", preview: { image_url: sharedOkUrl, caption: "Q2 caption" } },
        ],
      }],
    };
    currentList = [q1];

    const fakeClient = {
      origin,
      listQuestions: async () => currentList,
      listIssues: async () => [],
      fetchAttachmentBlob: async (url) => {
        if (url === sharedFailUrl) {
          failAttempts += 1;
          return failAttempts === 1 ? null : { type: "image/png", size: 33 };
        }
        return { type: "image/png", size: 44 };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      startLiveUpdates: ({ onRefresh }) => {
        emitQuestions = (nextList) => {
          currentList = nextList;
          onRefresh?.();
        };
        return () => {};
      },
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: origin,
        apiClient: fakeClient,
        widgetId: "native-pill-r2-shared-test",
        context: { chatKey: "t3:r2", threadId: "t-r2", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions: [q1],
      });
      host.flush();
      return out;
    };

    openQuestionRow(render(), render, "moq-r2-1");
    await new Promise((r) => setTimeout(r, 15));
    let tree = render();
    assert.equal(failAttempts, 1, "first question should attempt failed URL once");

    // Open lightbox on Q1's shared-ok image
    const zoomBtn = findOne(tree, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
    assert.ok(zoomBtn, "zoom button should exist for Q1 shared-ok image");
    zoomBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), "lightbox should open on Q1");

    // Direct transition q1 -> q2 (NO empty queue in between!) -> open q2 row
    emitQuestions([q2]);
    await new Promise((r) => setTimeout(r, 15));
    openQuestionRow(render(), render, "moq-r2-2");
    await new Promise((r) => setTimeout(r, 15));
    tree = render();

    assert.equal(failAttempts, 2, "failed URL must retry immediately on direct question transition");
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"),
      null,
      "lightbox must close on direct question transition even when Q2 shares the same image URL",
    );
    const imgs = findNodes(tree, (n) => n.type === "img" && n.props?.className === "ast-qopt-preview-img");
    assert.equal(imgs.length, 2, "both Q2 option images should now render");

    host.cleanup();
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test("mo-ug8ly5: approval list single vs multi-card scroll layout & GPU-composited shell expand/collapse animation", async () => {
  const cssPath = path.join(__dirname, "..", "src", "native-bottom-pill.css");
  const cssText = fs.readFileSync(cssPath, "utf8");

  // Single-card approval list pins header & footer while body scrolls cleanly.
  assert.match(cssText, /\.t3-native-bottom-pill\s+\.ast-qlist\.is-single\s*\{[^}]*overflow-y:\s*hidden;/s);
  assert.match(cssText, /\.t3-native-bottom-pill\s+\.ast-qlist\.is-single\s+\.ast-qbody\s*\{[^}]*max-height:\s*none;[^}]*overflow-y:\s*auto;/s);

  // Multi-card approval stack uses single outer .ast-qlist scroller and never traps scroll inside .ast-qbody.
  assert.match(cssText, /\.t3-native-bottom-pill\s+\.ast-qlist:not\(\.is-single\)\s+\.ast-qbody\s*\{[^}]*max-height:\s*none;[^}]*overflow-y:\s*visible;[^}]*overscroll-behavior:\s*auto;/s);

  // Only the panel animates. Transforming the shell also moves every control.
  assert.doesNotMatch(cssText, /\.ast-shell(?:\.is-collapsing)?\s*\{[^}]*(?:transform:|transition:[^;]*transform)/s);
  const collapsePanelBlock = cssText.match(/\.t3-native-bottom-pill\s+\.ast-shell\.is-collapsing\s*>\s*\.ast-panel\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(collapsePanelBlock, /animation:\s*none;/, ".ast-shell.is-collapsing > .ast-panel must disable open animation");

  // Render 1 and 2 Momento ADR 0031 approvals -> compact list first, then clicking a row opens .ast-qlist.is-single detail card with < All (N) back button
  const makeApproval = (id, title) => ({
    id,
    title,
    status: "open",
    project: "DynacomSolutions/ContractFinder",
    thread_id: "t-ap-1",
    approval: {
      action: "access_grant",
      grant_scope: "one_shot",
      title,
      summary: "Temporary read-only database access to contractfinder for 60 minutes.",
      controls: [
        { type: "duration_select", label: "Lease duration", requested_seconds: 3600, min_seconds: 300, max_seconds: 7200 },
      ],
    },
  });

  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const makeApprovalsHost = (questions) => {
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-approval-scroll-test",
        context: { chatKey: "hq0:t-ap-1", threadId: "t-ap-1", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: questions,
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };
    return { host, render };
  };

  // 1 item: opens compact list first (no detail), clicking row opens .ast-qlist.is-single with < All (1)
  const singleRunner = makeApprovalsHost([makeApproval("q-ap-1", "Read database contractfinder")]);
  const singleListTree = singleRunner.render();
  const singleCompactList = findOne(singleListTree, (n) => n.props?.["data-t3-pill-approvals-list"] === "true");
  assert.ok(singleCompactList, "single approval compact list should render first");
  assert.match(singleCompactList.props.className, /\bast-list\b/, "1-item approval tab renders compact .ast-list first");
  assert.equal(findOne(singleListTree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), null, "1-item approval tab must NOT auto-open detail");
  const singleDetailTree = openApprovalRow(singleListTree, singleRunner.render, "momento:q-ap-1");
  const singleDetail = findOne(singleDetailTree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true");
  assert.ok(singleDetail, "clicking approval row opens detail view");
  assert.match(singleDetail.props.className, /\bast-qlist\b.*\bis-single\b/, "approval detail renders inside .ast-qlist.is-single");
  const singleBackBtn = findOne(singleDetailTree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(singleBackBtn, "1-item approval detail shows Back-to-list button");
  assert.match(collectText(singleBackBtn), /All \(1\)/);
  singleRunner.host.cleanup();

  // 2 items: opens compact list first with 2 rows, clicking a row opens .ast-qlist.is-single with < All (2)
  const multiRunner = makeApprovalsHost([
    makeApproval("q-ap-1", "Read database contractfinder"),
    makeApproval("q-ap-2", "Read database momento"),
  ]);
  const multiListTree = multiRunner.render();
  const multiCompactList = findOne(multiListTree, (n) => n.props?.["data-t3-pill-approvals-list"] === "true");
  assert.ok(multiCompactList, "multi approval compact list should render");
  assert.match(multiCompactList.props.className, /\bast-list\b/, "2-item approval tab renders compact .ast-list first");
  assert.equal(findNodes(multiListTree, (n) => Boolean(n.props?.["data-t3-pill-approval-row"])).length, 2);
  const multiDetailTree = openApprovalRow(multiListTree, multiRunner.render, "momento:q-ap-2");
  const multiDetail = findOne(multiDetailTree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true");
  assert.ok(multiDetail, "clicking 2nd approval row opens detail view");
  assert.match(multiDetail.props.className, /\bast-qlist\b.*\bis-single\b/, "selected approval renders inside .ast-qlist.is-single");
  const multiBackBtn = findOne(multiDetailTree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(multiBackBtn, "2-item approval detail shows Back-to-list button");
  assert.match(collectText(multiBackBtn), /All \(2\)/);
  multiRunner.host.cleanup();
});

test("mo-5kqpo9: buildPromptDraftPayload and hydrateDraftsFromQuestion normalize and filter drafts", () => {
  const question = {
    id: "moq-draft-1",
    prompts: [
      {
        id: "p1",
        prompt: "Pick one",
        multi_select: false,
        allow_free_text: true,
        options: [
          { id: "opt-a", label: "Alpha" },
          { id: "opt-b", label: "Beta" },
        ],
      },
      {
        id: "p2",
        prompt: "Pick many",
        multi_select: true,
        allow_free_text: false,
        options: [
          { id: "opt-x", label: "X" },
          { id: "opt-y", label: "Y" },
        ],
      },
      {
        id: "p3",
        prompt: "No free text and no options",
        multi_select: false,
        allow_free_text: false,
        options: [],
      },
    ],
    draft_answers: {
      p1: {
        selected_option_ids: ["opt-a", "opt-b", "stale-opt"],
        selected_labels: ["Alpha", "Beta"],
        free_text: "hello world",
      },
      p2: {
        selected_option_ids: ["opt-x", "opt-y", "opt-x", "unknown"],
        free_text: "keep choice note",
      },
      p3: {
        selected_option_ids: [],
        free_text: "should be ignored",
      },
    },
  };

  const hydrated = hydrateDraftsFromQuestion(question);
  assert.deepEqual(hydrated, {
    p1: { selectedOptionIds: ["opt-a"], freeText: "hello world" },
    p2: { selectedOptionIds: ["opt-x", "opt-y"], freeText: "keep choice note" },
    p3: { selectedOptionIds: [], freeText: "" },
  });

  assert.deepEqual(buildPromptDraftPayload(question.prompts[0], hydrated.p1), {
    selected_option_ids: ["opt-a"],
    selected_labels: ["Alpha"],
    free_text: "hello world",
  });
  assert.deepEqual(buildPromptDraftPayload(question.prompts[1], { selectedOptionIds: ["opt-y"], freeText: "keep choice note" }), {
    selected_option_ids: ["opt-y"],
    selected_labels: ["Y"],
    free_text: "keep choice note",
  });
  assert.equal(buildPromptDraftPayload(question.prompts[2], { selectedOptionIds: [], freeText: "ignored" }), null);
  assert.equal(buildPromptDraftPayload(question.prompts[0], { selectedOptionIds: [], freeText: "   " }), null);
});

test("mo-5kqpo9: saveQuestionDraft sends PUT with bearer auth, merge flag, and handles 409 cleanly", async () => {
  const requests = [];
  let nextStatus = 200;
  let nextBody = {
    id: "moq-draft-api",
    draft_answers: {
      p1: { selected_option_ids: ["opt-a"], selected_labels: ["Alpha"] },
    },
  };

  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "motw_test_token", ttl_seconds: 3600 }),
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(nextBody), {
        status: nextStatus,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  const saved = await client.saveQuestionDraft(
    "moq-draft-api",
    { p1: { selected_option_ids: ["opt-a"], selected_labels: ["Alpha"] } },
    { merge: true },
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://momento.example/api/v1/questions/moq-draft-api/draft");
  assert.equal(requests[0].init.method, "PUT");
  assert.equal(requests[0].init.headers.Authorization, "Bearer motw_test_token");
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    draft_answers: {
      p1: { selected_option_ids: ["opt-a"], selected_labels: ["Alpha"] },
    },
    merge: true,
  });
  assert.deepEqual(saved, nextBody);

  // 409 Conflict (terminal question) resolves to null without throwing.
  nextStatus = 409;
  nextBody = { error: "Question is already answered." };
  const terminalResult = await client.saveQuestionDraft("moq-draft-api", { p1: null }, { merge: true });
  assert.equal(terminalResult, null);

  // Non-409 failure throws with HTTP status attached.
  nextStatus = 500;
  nextBody = { error: "Internal server error" };
  await assert.rejects(
    () => client.saveQuestionDraft("moq-draft-api", { p1: null }, { merge: true }),
    (err) => err.status === 500 && /Internal server error/.test(err.message),
  );
});

test("mo-5kqpo9: NativeBottomPill hydrates Q1 draft on reload, persists option clicks, syncs SSE draft updates, and submits full answer", async () => {
  const savedDraftCalls = [];
  const answeredCalls = [];
  let sseOnEvent = null;
  let listCalls = 0;

  const baseQuestion = {
    id: "moq-multi-draft",
    title: "Multi-step draft test",
    status: "open",
    thread_key: "hq0:t-draft",
    prompts: [
      {
        id: "q1",
        prompt: "First step",
        multi_select: false,
        allow_free_text: true,
        options: [
          { id: "q1-a", label: "Option A" },
          { id: "q1-b", label: "Option B" },
        ],
      },
      {
        id: "q2",
        prompt: "Second step",
        multi_select: false,
        allow_free_text: true,
        options: [
          { id: "q2-a", label: "Choice A" },
          { id: "q2-b", label: "Choice B" },
        ],
      },
    ],
  };

  let serverDraftAnswers = {
    q1: {
      selected_option_ids: ["q1-a"],
      selected_labels: ["Option A"],
      free_text: "persisted note",
    },
  };

  const fakeClient = {
    async listQuestionsForThread() {
      listCalls += 1;
      return [{
        ...baseQuestion,
        draft_answers: serverDraftAnswers,
      }];
    },
    async listIssues() { return []; },
    async saveQuestionDraft(id, draftAnswers, opts) {
      savedDraftCalls.push({ id, draftAnswers, opts });
      serverDraftAnswers = opts?.merge ? { ...serverDraftAnswers, ...draftAnswers } : draftAnswers;
      return {
        ...baseQuestion,
        draft_answers: serverDraftAnswers,
      };
    },
    async answerQuestion(id, body) {
      answeredCalls.push({ id, body });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
    startLiveUpdates({ onEvent }) {
      sseOnEvent = onEvent;
      return () => {};
    },
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example",
      apiClient: fakeClient,
      widgetId: "native-pill-draft-test",
      context: { chatKey: "hq0:t-draft", threadId: "t-draft", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
    });
    host.flush();
    return out;
  };

  render();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(listCalls >= 1, "initial refresh loads questions from server");
  let tree = openQuestionRow(render(), render, "moq-multi-draft");

  // Q1 should be hydrated from server draft_answers.
  const q1OptA = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a");
  assert.ok(q1OptA, "Q1 option A rendered");
  assert.equal(q1OptA.props["aria-checked"], "true", "Q1 option A hydrated as checked");
  const q1Ta = findOne(tree, (n) => n.type === "textarea");
  assert.equal(q1Ta.props.value, "persisted note", "Q1 free text hydrated from server draft");

  // Toggle Q1 option B -> should persist immediately via saveQuestionDraft with merge: true.
  const q1OptB = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b");
  q1OptB.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(savedDraftCalls.length, 1, "option click saves draft immediately");
  assert.equal(savedDraftCalls[0].id, "moq-multi-draft");
  assert.equal(savedDraftCalls[0].opts.merge, true);
  assert.deepEqual(savedDraftCalls[0].draftAnswers, {
    q1: {
      selected_option_ids: ["q1-b"],
      selected_labels: ["Option B"],
      free_text: "persisted note",
    },
  });

  // SSE question.draft_updated arrives from another tab: updates Q2 draft while preserving focused Q1 typing.
  tree = render();
  const activeTa = findOne(tree, (n) => n.type === "textarea");
  activeTa.props.onFocus();
  assert.equal(typeof sseOnEvent, "function", "SSE onEvent wired");
  sseOnEvent({
    kind: "question.draft_updated",
    question_id: "moq-multi-draft",
    draft_answers: {
      q1: { selected_option_ids: ["q1-a"], selected_labels: ["Option A"], free_text: "remote overwrite" },
      q2: { selected_option_ids: ["q2-b"], selected_labels: ["Choice B"], free_text: "from other tab" },
    },
  });
  activeTa.props.onBlur();
  tree = render();

  // Q1 keeps local value (was focused when SSE arrived).
  const q1OptBAfterSse = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b");
  assert.equal(q1OptBAfterSse.props["aria-checked"], "true", "focused Q1 selection was not clobbered by SSE");
  assert.equal(findOne(tree, (n) => n.type === "textarea").props.value, "persisted note", "focused Q1 text was not clobbered by SSE");

  // Advance to Q2 -> should have remote SSE draft hydrated and submit full multi-question answer.
  const nextBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-action"] === "next-step");
  assert.ok(nextBtn, "Next button rendered on Q1");
  nextBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();

  const q2OptB = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q2-b");
  assert.ok(q2OptB, "Q2 option B rendered");
  assert.equal(q2OptB.props["aria-checked"], "true", "Q2 option B hydrated via SSE draft_updated");
  assert.equal(findOne(tree, (n) => n.type === "textarea").props.value, "from other tab", "Q2 text hydrated via SSE draft_updated");

  // Submit full multi-question answer.
  const form = findOne(tree, (n) => n.type === "form");
  assert.ok(form, "question form rendered");
  await form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(answeredCalls.length, 1, "answerQuestion called once");
  assert.deepEqual(answeredCalls[0].body.answers, {
    q1: {
      selected_option_ids: ["q1-b"],
      selected_labels: ["Option B"],
      free_text: "persisted note",
    },
    q2: {
      selected_option_ids: ["q2-b"],
      selected_labels: ["Choice B"],
      free_text: "from other tab",
    },
  });

  host.cleanup();
});

test("NativeBottomPill: serialized draft queue, stale refresh guard, failed submit recovery, Enter focus handoff, and metadata-only SSE clear (mo-5kqpo9 R1)", async () => {
  let sseOnEvent = null;
  let serverDraftAnswers = {
    q1: { selected_option_ids: ["q1-a"], selected_labels: ["Option A"], free_text: "" },
  };
  const saveLog = [];
  let inFlightSaves = 0;
  let maxConcurrentSaves = 0;
  let failNextSave = false;
  let failNextSubmit = false;
  let delayedListResolve = null;

  const baseQuestion = {
    id: "moq-r1-races",
    title: "Race safety test",
    status: "open",
    project: "ThomasMcFarlane/t3-custom-frontend",
    thread_key: "hq0:t-r1",
    prompts: [
      {
        id: "q1",
        prompt: "Step 1",
        multi_select: true,
        allow_free_text: true,
        options: [
          { id: "q1-a", label: "Option A" },
          { id: "q1-b", label: "Option B" },
          { id: "q1-c", label: "Option C" },
        ],
      },
      {
        id: "q2",
        prompt: "Step 2",
        multi_select: false,
        allow_free_text: true,
        options: [
          { id: "q2-a", label: "Choice A" },
        ],
      },
    ],
  };

  let holdListOnce = false;
  const fakeClient = {
    async listQuestionsForThread() {
      const snapshot = JSON.parse(JSON.stringify(serverDraftAnswers));
      if (holdListOnce) {
        holdListOnce = false;
        await new Promise((resolve) => { delayedListResolve = resolve; });
      }
      return [{ ...baseQuestion, draft_answers: snapshot }];
    },
    async listIssues() { return []; },
    async saveQuestionDraft(id, draftAnswers, opts) {
      inFlightSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, inFlightSaves);
      saveLog.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)), opts });
      await new Promise((r) => setTimeout(r, 25));
      inFlightSaves -= 1;
      if (failNextSave) {
        failNextSave = false;
        const err = new Error("HTTP 500");
        err.status = 500;
        throw err;
      }
      if (opts?.merge) {
        const next = { ...(serverDraftAnswers ?? {}) };
        for (const [k, v] of Object.entries(draftAnswers ?? {})) {
          if (v === null) delete next[k];
          else next[k] = v;
        }
        serverDraftAnswers = Object.keys(next).length > 0 ? next : null;
      } else {
        serverDraftAnswers = draftAnswers;
      }
      return { ...baseQuestion, draft_answers: serverDraftAnswers };
    },
    async answerQuestion() {
      if (failNextSubmit) {
        failNextSubmit = false;
        throw new Error("HTTP 500 submit failed");
      }
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
    startLiveUpdates({ onEvent }) {
      sseOnEvent = onEvent;
      return () => {};
    },
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example",
      apiClient: fakeClient,
      widgetId: "native-pill-r1-test",
      context: { chatKey: "hq0:t-r1", threadId: "t-r1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
    });
    host.flush();
    return out;
  };

  render();
  await new Promise((r) => setTimeout(r, 15));
  let tree = openQuestionRow(render(), render, "moq-r1-races");

  // 1 & 2. Rapid multi-select toggles (B then C) while a stale refresh is in flight.
  holdListOnce = true;
  sseOnEvent({ kind: "question.draft_updated", question_id: "moq-r1-races" }); // metadata-only SSE triggers refresh
  await new Promise((r) => setTimeout(r, 5));
  const optB = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b");
  optB.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  const optC = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-c");
  optC.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(maxConcurrentSaves, 1, "at most one draft PUT in flight per question (serialized queue)");
  // Resolve stale refresh that started before B & C saves completed.
  delayedListResolve?.();
  await new Promise((r) => setTimeout(r, 15));
  tree = render();
  assert.deepEqual(serverDraftAnswers?.q1?.selected_option_ids, ["q1-a", "q1-b", "q1-c"], "all three options preserved on server");
  assert.equal(findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b").props["aria-checked"], "true", "stale refresh did not overwrite B");
  assert.equal(findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-c").props["aria-checked"], "true", "stale refresh did not overwrite C");

  // 4. Enter-advance from Q1 to Q2 preserves focus protection on Q2.
  const q1Ta = findOne(tree, (n) => n.type === "textarea");
  q1Ta.props.onFocus();
  q1Ta.props.onKeyDown({ key: "Enter", shiftKey: false, isComposing: false, preventDefault() {}, stopPropagation() {} });
  tree = render();
  const q2Ta = findOne(tree, (n) => n.type === "textarea");
  assert.equal(q2Ta.props["data-t3-pill-prompt-id"], "q2", "textarea now targets q2");
  q2Ta.props.onChange({ target: { value: "hello " } });
  // Simulate server returning trimmed "hello" via SSE while user is still typing Q2.
  serverDraftAnswers = { ...serverDraftAnswers, q2: { selected_option_ids: [], selected_labels: [], free_text: "hello" } };
  sseOnEvent({ kind: "question.draft_updated", question_id: "moq-r1-races" });
  await new Promise((r) => setTimeout(r, 15));
  tree = render();
  assert.equal(findOne(tree, (n) => n.type === "textarea").props.value, "hello ", "focused Q2 text with trailing space is not clobbered");

  // 3. Failed submit (500) before debounce fires must restore dirty protection and persist draft.
  failNextSubmit = true;
  const form = findOne(tree, (n) => n.type === "form");
  await form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 50));
  tree = render();
  assert.equal(findOne(tree, (n) => n.type === "textarea").props.value, "hello ", "failed submit kept typed Q2 text");
  assert.equal(serverDraftAnswers?.q2?.free_text, "hello", "failed submit re-persisted Q2 draft to server");
  findOne(tree, (n) => n.type === "textarea").props.onBlur();

  // 5. Metadata-only SSE question.draft_updated clears local draft when server has draft_answers: null.
  serverDraftAnswers = null;
  sseOnEvent({ kind: "question.draft_updated", question_id: "moq-r1-races" });
  await new Promise((r) => setTimeout(r, 20));
  tree = render();
  assert.equal(findOne(tree, (n) => n.type === "textarea").props.value, "", "metadata-only SSE clear wiped clean unfocused Q2 draft");

  // 6. Failed save (500) automatically retries and succeeds.
  failNextSave = true;
  const beforeRetryCount = saveLog.length;
  const q2OptA = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q2-a");
  q2OptA.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 650));
  assert.ok(saveLog.length >= beforeRetryCount + 2, "failed 500 draft save automatically retried");
  assert.deepEqual(serverDraftAnswers?.q2?.selected_option_ids, ["q2-a"], "retried draft save landed on server");

  host.cleanup();
});

test("NativeBottomPill: bounded draft retries (no tight loop on permanent/repeated errors) and keepalive unload flush behind in-flight save (mo-5kqpo9 R2)", async () => {
  const baseQuestion = {
    id: "moq-r2-retry-cap",
    title: "Retry cap test",
    status: "open",
    project: "ThomasMcFarlane/t3-custom-frontend",
    thread_key: "hq0:t-r2",
    prompts: [
      {
        id: "q1",
        prompt: "Step 1",
        multi_select: true,
        allow_free_text: true,
        options: [
          { id: "q1-a", label: "Option A" },
          { id: "q1-b", label: "Option B" },
        ],
      },
    ],
  };

  // Case 1: Permanent 404/405 must NOT retry at all (1 PUT only).
  let permCalls = 0;
  const permClient = {
    async listQuestionsForThread() { return [baseQuestion]; },
    async listIssues() { return []; },
    async saveQuestionDraft() {
      permCalls += 1;
      const err = new Error("HTTP 404");
      err.status = 404;
      throw err;
    },
    startLiveUpdates() { return () => {}; },
  };
  const host1 = makeStatefulReact();
  const render1 = () => {
    host1.reset();
    const out = NativeBottomPill({
      React: host1.React,
      jsx,
      momentoOrigin: "https://momento.example",
      apiClient: permClient,
      widgetId: "native-pill-r2-perm",
      context: { chatKey: "hq0:t-r2", threadId: "t-r2", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
    });
    host1.flush();
    return out;
  };
  render1();
  await new Promise((r) => setTimeout(r, 15));
  let tree1 = openQuestionRow(render1(), render1, "moq-r2-retry-cap");
  findOne(tree1, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
    .props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 650));
  assert.equal(permCalls, 1, "permanent 404 stops after 1 attempt with zero retries");
  host1.cleanup();

  // Case 2: Immediate auth_backoff rejection must NOT spin in a tight microtask loop.
  let authCalls = 0;
  const authClient = {
    async listQuestionsForThread() { return [baseQuestion]; },
    async listIssues() { return []; },
    saveQuestionDraft() {
      authCalls += 1;
      const err = new Error("auth_backoff");
      err.code = "auth_backoff";
      err.retryAfterMs = 2000;
      return Promise.reject(err);
    },
    startLiveUpdates() { return () => {}; },
  };
  const host2 = makeStatefulReact();
  const render2 = () => {
    host2.reset();
    const out = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.example",
      apiClient: authClient,
      widgetId: "native-pill-r2-auth",
      context: { chatKey: "hq0:t-r2", threadId: "t-r2", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
    });
    host2.flush();
    return out;
  };
  render2();
  await new Promise((r) => setTimeout(r, 15));
  let tree2 = openQuestionRow(render2(), render2, "moq-r2-retry-cap");
  findOne(tree2, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
    .props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(authCalls, 1, "immediate auth_backoff rejection waits for backoff timer instead of spinning");
  host2.cleanup();

  // Case 3: Unload (pagehide) flushes pendingPrompts queued behind an in-flight save with keepalive: true.
  const unloadCalls = [];
  let releaseFirstSave = null;
  const unloadClient = {
    async listQuestionsForThread() { return [baseQuestion]; },
    async listIssues() { return []; },
    saveQuestionDraft(id, draftAnswers, opts) {
      unloadCalls.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)), opts });
      if (unloadCalls.length === 1) {
        return new Promise((resolve) => { releaseFirstSave = resolve; });
      }
      return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
    },
    startLiveUpdates() { return () => {}; },
  };
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
  };
  try {
    const host3 = makeStatefulReact();
    const render3 = () => {
      host3.reset();
      const out = NativeBottomPill({
        React: host3.React,
        jsx,
        momentoOrigin: "https://momento.example",
        apiClient: unloadClient,
        widgetId: "native-pill-r2-unload",
        context: { chatKey: "hq0:t-r2", threadId: "t-r2", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
      });
      host3.flush();
      return out;
    };
    render3();
    await new Promise((r) => setTimeout(r, 15));
    let tree3 = openQuestionRow(render3(), render3, "moq-r2-retry-cap");
    // First click starts slow in-flight save.
    findOne(tree3, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree3 = render3();
    // Second click queues behind in-flight save.
    findOne(tree3, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(unloadCalls.length, 1, "second click queued behind in-flight save");
    // Fire pagehide while first save is still in flight.
    listeners.get("pagehide")?.();
    assert.equal(unloadCalls.length, 2, "pagehide immediately flushed queued pendingPrompts");
    assert.equal(unloadCalls[1].opts?.keepalive, true, "unload flush used keepalive: true");
    assert.deepEqual(unloadCalls[1].draftAnswers?.q1?.selected_option_ids, ["q1-a", "q1-b"], "unload flush sent latest combined selection");
    releaseFirstSave?.({ ...baseQuestion, draft_answers: null });
    host3.cleanup();
  } finally {
    globalThis.window = prevWindow;
  }
});

test("NativeBottomPill: R3 review fixes — abort on unload, newer edit survives 4xx, no auth_backoff retry timer, visibilitychange flush, terminal 409 halt (mo-5kqpo9 R3)", async () => {
  const baseQuestion = {
    id: "moq-r3-fixes",
    title: "R3 draft persistence fixes",
    status: "open",
    project: "ThomasMcFarlane/t3-custom-frontend",
    thread_key: "hq0:t-r3",
    prompts: [
      {
        id: "q1",
        prompt: "Step 1",
        multi_select: true,
        allow_free_text: true,
        options: [
          { id: "q1-a", label: "Option A" },
          { id: "q1-b", label: "Option B" },
        ],
      },
      {
        id: "q2",
        prompt: "Step 2",
        multi_select: false,
        allow_free_text: true,
        options: [{ id: "q2-a", label: "Two A" }],
      },
    ],
  };

  const mountPill = (apiClient, widgetId) => {
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example",
        apiClient,
        widgetId,
        context: { chatKey: "hq0:t-r3", threadId: "t-r3", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
      });
      host.flush();
      return out;
    };
    return { host, render };
  };

  // 1. Unload flush aborts an in-flight draft PUT before sending the keepalive: true PUT.
  {
    const calls = [];
    const windowListeners = new Map();
    const prevWindow = globalThis.window;
    globalThis.window = {
      addEventListener(name, fn) { windowListeners.set(name, fn); },
      removeEventListener(name) { windowListeners.delete(name); },
    };
    try {
      const client = {
        async listQuestionsForThread() { return [baseQuestion]; },
        async listIssues() { return []; },
        saveQuestionDraft(id, draftAnswers, opts) {
          const entry = {
            id,
            draftAnswers: JSON.parse(JSON.stringify(draftAnswers)),
            opts,
            abortedBeforeNext: false,
          };
          calls.push(entry);
          if (calls.length === 1) {
            return new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener?.("abort", () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              });
            });
          }
          entry.abortedBeforeNext = Boolean(calls[0].opts?.signal?.aborted);
          return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
        },
        startLiveUpdates() { return () => {}; },
      };
      const { host, render } = mountPill(client, "native-pill-r3-abort");
      render();
      await new Promise((r) => setTimeout(r, 15));
      let tree = openQuestionRow(render(), render, "moq-r3-fixes");
      findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
        .props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
      findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
        .props.onClick({ preventDefault() {}, stopPropagation() {} });
      assert.equal(calls.length, 1, "second click queued behind in-flight save");
      assert.equal(calls[0].opts?.signal?.aborted, false, "in-flight save not aborted before pagehide");
      windowListeners.get("pagehide")?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls.length, 2, "pagehide sent keepalive PUT");
      assert.equal(calls[0].opts?.signal?.aborted, true, "pagehide aborted the older in-flight PUT");
      assert.equal(calls[1].abortedBeforeNext, true, "older PUT was aborted before keepalive PUT was called");
      assert.equal(calls[1].opts?.keepalive, true, "unload PUT used keepalive: true");
      host.cleanup();
    } finally {
      globalThis.window = prevWindow;
    }
  }

  // 2. Delayed 400/422 does not prevent a newer queued edit from saving.
  {
    const calls = [];
    let rejectFirst = null;
    const client = {
      async listQuestionsForThread() { return [baseQuestion]; },
      async listIssues() { return []; },
      saveQuestionDraft(id, draftAnswers, opts) {
        calls.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)), opts });
        if (calls.length === 1) {
          return new Promise((_resolve, reject) => { rejectFirst = reject; });
        }
        return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
      },
      startLiveUpdates() { return () => {}; },
    };
    const { host, render } = mountPill(client, "native-pill-r3-422");
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r3-fixes");
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(calls.length, 1, "newer edit queued behind first request");
    const err422 = new Error("Unprocessable Entity");
    err422.status = 422;
    rejectFirst?.(err422);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.length, 2, "newer queued edit still saved after delayed 422");
    assert.deepEqual(calls[1].draftAnswers?.q1?.selected_option_ids, ["q1-a", "q1-b"]);
    host.cleanup();
  }

  // 3. auth_backoff does not schedule an automatic retry timer without new input.
  {
    let calls = 0;
    const client = {
      async listQuestionsForThread() { return [baseQuestion]; },
      async listIssues() { return []; },
      saveQuestionDraft() {
        calls += 1;
        const err = new Error("auth_backoff");
        err.code = "auth_backoff";
        err.retryAfterMs = 20;
        return Promise.reject(err);
      },
      startLiveUpdates() { return () => {}; },
    };
    const { host, render } = mountPill(client, "native-pill-r3-auth-no-retry");
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r3-fixes");
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(calls, 1, "auth_backoff does not auto-retry without new user input");
    // New user input triggers a fresh save attempt.
    tree = render();
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls, 2, "new user input resumes saving after auth_backoff");
    host.cleanup();
  }

  // 4. document visibilitychange (hidden) flushes both debounced and queued edits with keepalive: true.
  {
    const calls = [];
    let releaseFirst = null;
    const docListeners = new Map();
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.document = {
      visibilityState: "visible",
      addEventListener(name, fn) { docListeners.set(name, fn); },
      removeEventListener(name) { docListeners.delete(name); },
    };
    try {
      const client = {
        async listQuestionsForThread() { return [baseQuestion]; },
        async listIssues() { return []; },
        saveQuestionDraft(id, draftAnswers, opts) {
          calls.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)), opts });
          if (calls.length === 1) {
            return new Promise((resolve) => { releaseFirst = resolve; });
          }
          return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
        },
        startLiveUpdates() { return () => {}; },
      };
      const { host, render } = mountPill(client, "native-pill-r3-visibility");
      render();
      await new Promise((r) => setTimeout(r, 15));
      let tree = openQuestionRow(render(), render, "moq-r3-fixes");
      // Start in-flight save on q1.
      findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
        .props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
      // Queue another option edit on q1.
      findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
        .props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
      // Schedule a debounced free-text edit on q1.
      const ta = findOne(tree, (n) => n.type === "textarea");
      ta.props.onChange({ target: { value: "unsaved typing" } });
      assert.equal(calls.length, 1, "queued edit and debounced typing not flushed yet");
      // Visible visibilitychange does not flush.
      globalThis.document.visibilityState = "visible";
      docListeners.get("visibilitychange")?.();
      assert.equal(calls.length, 1, "visibilitychange while visible does not flush");
      // Hidden visibilitychange moves debounced edits into the serialized queue without aborting an in-flight PUT.
      globalThis.document.visibilityState = "hidden";
      docListeners.get("visibilitychange")?.();
      assert.equal(calls.length, 1, "visibilitychange does not race an already in-flight PUT");
      assert.equal(calls[0].opts?.signal?.aborted, false, "visibilitychange keeps in-flight PUT serialized");
      // Completing the first PUT immediately drains the queued + debounced edits with keepalive: true.
      releaseFirst?.({ ...baseQuestion, draft_answers: null });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls.length, 2, "serialized queue drained hidden-tab edits after in-flight PUT settled");
      assert.equal(calls[1].opts?.keepalive, true, "visibilitychange flush used keepalive: true");
      assert.deepEqual(calls[1].draftAnswers?.q1?.selected_option_ids, ["q1-a", "q1-b"]);
      assert.equal(calls[1].draftAnswers?.q1?.free_text, "unsaved typing");
      host.cleanup();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  }

  // 5. Terminal 409 Conflict clears queued edits and blocks further PUTs for that question.
  {
    let calls = 0;
    let resolveFirst = null;
    const client = {
      async listQuestionsForThread() { return [baseQuestion]; },
      async listIssues() { return []; },
      saveQuestionDraft() {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => { resolveFirst = resolve; });
        }
        return Promise.resolve({ ...baseQuestion, draft_answers: null });
      },
      startLiveUpdates() { return () => {}; },
    };
    const { host, render } = mountPill(client, "native-pill-r3-409");
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r3-fixes");
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    // Queue a second edit while the first is in flight.
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(calls, 1, "second edit queued behind first request");
    // Resolve first request with null (momento-api-client return value for HTTP 409 Conflict).
    resolveFirst?.(null);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls, 1, "409 Conflict cleared queued edit without sending a second PUT");
    // Further user edits must NOT send any more draft PUTs for the terminal question.
    tree = render();
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls, 1, "subsequent edits blocked after terminal 409 Conflict");
    host.cleanup();
  }
});

test("NativeBottomPill R4: auth_backoff recovery drains unsaved edits, hidden keepalive clears dirty state, and success clears stale 400 error", async () => {
  const baseQuestion = {
    id: "moq-r4-test",
    title: "R4 draft recovery & cleanup",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-r4",
    prompts: [
      {
        id: "q1",
        prompt: "Pick options",
        multi_select: true,
        allow_free_text: true,
        options: [
          { id: "q1-a", label: "Alpha" },
          { id: "q1-b", label: "Beta" },
        ],
      },
    ],
  };

  const mountPill = (apiClient, widgetId) => {
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example",
        apiClient,
        widgetId,
        context: { chatKey: "hq0:t-r4", threadId: "t-r4", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
      });
      host.flush();
      return out;
    };
    return { host, render };
  };

  // 1. Edit during auth_backoff is preserved and flushed automatically when refreshData recovers.
  {
    const saved = [];
    let failWithBackoff = true;
    let triggerRefresh = null;
    const client = {
      async listQuestionsForThread() { return [baseQuestion]; },
      async listIssues() { return []; },
      saveQuestionDraft(id, draftAnswers) {
        saved.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)) });
        if (failWithBackoff) {
          const err = new Error("Auth backoff active");
          err.code = "auth_backoff";
          return Promise.reject(err);
        }
        return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
      },
      startLiveUpdates({ onRefresh }) {
        triggerRefresh = onRefresh;
        return () => {};
      },
    };
    const { host, render } = mountPill(client, "native-pill-r4-auth-recover");
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r4-test");
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(saved.length, 1, "first attempt hit auth_backoff");
    // Auth recovers and a refresh completes -> queued edit drains automatically without needing a third click.
    failWithBackoff = false;
    triggerRefresh?.();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(saved.length, 2, "auth_backoff queued edit drained automatically on refresh recovery");
    assert.deepEqual(saved[1].draftAnswers?.q1?.selected_option_ids, ["q1-a"]);
    host.cleanup();
  }

  // 2. Successful hidden-tab keepalive clears dirty state so subsequent remote updates apply.
  {
    const docListeners = new Map();
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    globalThis.document = {
      visibilityState: "visible",
      addEventListener(name, fn) { docListeners.set(name, fn); },
      removeEventListener(name) { docListeners.delete(name); },
    };
    try {
      let currentQuestion = { ...baseQuestion };
      let triggerRefresh = null;
      const client = {
        async listQuestionsForThread() { return [currentQuestion]; },
        async listIssues() { return []; },
        saveQuestionDraft(_id, draftAnswers) {
          return Promise.resolve({ ...currentQuestion, draft_answers: draftAnswers });
        },
        startLiveUpdates({ onRefresh }) {
          triggerRefresh = onRefresh;
          return () => {};
        },
      };
      const { host, render } = mountPill(client, "native-pill-r4-hidden-dirty");
      render();
      await new Promise((r) => setTimeout(r, 15));
      let tree = openQuestionRow(render(), render, "moq-r4-test");
      const ta = findOne(tree, (n) => n.type === "textarea");
      ta.props.onChange({ target: { value: "local hidden draft" } });
      globalThis.document.visibilityState = "hidden";
      docListeners.get("visibilitychange")?.();
      ta.props.onBlur();
      await new Promise((r) => setTimeout(r, 30));
      // Now a remote update changes the server draft -> must be visible immediately without reload.
      currentQuestion = {
        ...baseQuestion,
        draft_answers: { q1: { selected_option_ids: ["q1-b"], free_text: "remote update" } },
      };
      triggerRefresh?.();
      await new Promise((r) => setTimeout(r, 30));
      render();
      tree = render();
      const taAfter = findOne(tree, (n) => n.type === "textarea");
      assert.equal(taAfter.props.value, "remote update", "dirty state cleared after hidden keepalive so remote update rendered");
      host.cleanup();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  }

  // 3. Delayed 400 error is cleared once the newer queued edit saves successfully.
  {
    let rejectFirst = null;
    let callCount = 0;
    const client = {
      async listQuestionsForThread() { return [baseQuestion]; },
      async listIssues() { return []; },
      saveQuestionDraft(_id, draftAnswers) {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((_resolve, reject) => { rejectFirst = reject; });
        }
        return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
      },
      startLiveUpdates() { return () => {}; },
    };
    const { host, render } = mountPill(client, "native-pill-r4-clear-400");
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r4-test");
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    const err400 = new Error("Bad draft payload");
    err400.status = 400;
    rejectFirst?.(err400);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(callCount, 2, "newer queued edit drained after delayed 400");
    tree = render();
    const errNode = findOne(tree, (n) => String(n.props?.className ?? "").includes("ast-qerr"));
    assert.equal(errNode, null, "stale 400 error cleared after newer queued edit succeeded");
    host.cleanup();
  }
});

test("NativeBottomPill & MomentoApiClient: sends stable client_id and strictly monotonic client_seq across queued and pagehide keepalive draft PUTs (mo-5kqpo9 / mo-kl1hjh)", async () => {
  // 1. Client serialization & validation of client_id / client_seq.
  const bodies = [];
  const apiClient = createMomentoApiClient({
    origin: "https://momento.example",
    fetchImpl: async (url, init) => {
      if (String(url).includes("/api/v1/auth/tailscale-widget-token")) {
        return new Response(JSON.stringify({ token: "tok", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ id: "moq-seq", status: "open" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  await apiClient.saveQuestionDraft("moq-seq", { q1: { free_text: "a" } }, { merge: true });
  await apiClient.saveQuestionDraft("moq-seq", { q1: { free_text: "b" } }, { merge: true, clientId: "tab-1", clientSeq: 1 });
  assert.equal("client_id" in bodies[0], false, "omits client_id when not provided");
  assert.equal("client_seq" in bodies[0], false, "omits client_seq when not provided");
  assert.equal(bodies[1].client_id, "tab-1");
  assert.equal(bodies[1].client_seq, 1);

  await apiClient.saveQuestionDraft("moq-seq", { q1: { free_text: "bad1" } }, { clientId: "tab-1" });
  await apiClient.saveQuestionDraft("moq-seq", { q1: { free_text: "bad2" } }, { clientId: "tab-1", clientSeq: 0 });
  assert.equal("client_id" in bodies[2], false, "omits client_id when clientSeq is missing");
  assert.equal("client_seq" in bodies[2], false, "omits client_seq when clientSeq is missing");
  assert.equal("client_id" in bodies[3], false, "omits client_id when clientSeq is invalid (0)");
  assert.equal("client_seq" in bodies[3], false, "omits client_seq when clientSeq is invalid (0)");

  // 2. NativeBottomPill sends a stable valid clientId and strictly increasing clientSeq including pagehide abort -> keepalive flush.
  const winListeners = new Map();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    addEventListener(name, fn) { winListeners.set(name, fn); },
    removeEventListener(name) { winListeners.delete(name); },
  };
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  try {
    const calls = [];
    const baseQuestion = {
      id: "moq-seq-pill",
      title: "Monotonic seq test",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-seq",
      prompts: [
        {
          id: "q1",
          prompt: "Pick options",
          multi_select: true,
          options: [
            { id: "q1-a", label: "Alpha" },
            { id: "q1-b", label: "Beta" },
          ],
        },
      ],
    };
    const fakeClient = {
      async listQuestionsForThread() { return [baseQuestion]; },
      async listIssues() { return []; },
      saveQuestionDraft(id, draftAnswers, opts) {
        calls.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)), opts });
        if (calls.length === 1) {
          return new Promise(() => {});
        }
        return Promise.resolve({ ...baseQuestion, draft_answers: draftAnswers });
      },
      startLiveUpdates() { return () => {}; },
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example",
        apiClient: fakeClient,
        widgetId: "native-pill-seq-test",
        context: { chatKey: "hq0:t-seq", threadId: "t-seq", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
      });
      host.flush();
      return out;
    };
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-seq-pill");
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-b")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(calls.length, 1);
    winListeners.get("pagehide")?.();
    assert.equal(calls.length, 2, "pagehide flushed newer queued edit with keepalive");
    assert.equal(calls[0].opts?.signal?.aborted, true, "older in-flight request aborted");
    assert.equal(calls[1].opts?.keepalive, true, "pagehide flush used keepalive");
    assert.match(String(calls[0].opts?.clientId ?? ""), /^[A-Za-z0-9._:-]{1,128}$/);
    assert.equal(calls[1].opts?.clientId, calls[0].opts?.clientId, "clientId stays stable across requests");
    assert.equal(typeof calls[0].opts?.clientSeq, "number");
    assert.equal(typeof calls[1].opts?.clientSeq, "number");
    assert.ok(calls[1].opts.clientSeq > calls[0].opts.clientSeq, "keepalive PUT carries strictly higher clientSeq than aborted in-flight PUT");
    host.cleanup();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test("NativeBottomPill R5: multi-prompt pagehide keeps in-flight Q1, UTF-8 byte cap blocks >32KiB Unicode, and draft success preserves action errors (mo-5kqpo9)", async () => {
  const twoPromptQuestion = {
    id: "moq-r5-multi",
    title: "Multi-prompt R5",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-r5",
    prompts: [
      {
        id: "q1",
        prompt: "First question",
        multi_select: false,
        allow_free_text: true,
        options: [{ id: "q1-a", label: "Choice 1" }],
      },
      {
        id: "q2",
        prompt: "Second question",
        multi_select: false,
        allow_free_text: true,
        options: [{ id: "q2-a", label: "Choice 2" }],
      },
    ],
  };

  // 1. Multi-prompt reload: Q1 is in-flight, user moves to Q2 and types, pagehide sends BOTH q1 and q2.
  {
    const winListeners = new Map();
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = {
      addEventListener(name, fn) { winListeners.set(name, fn); },
      removeEventListener(name) { winListeners.delete(name); },
    };
    globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
    try {
      const calls = [];
      const client = {
        async listQuestionsForThread() { return [twoPromptQuestion]; },
        async listIssues() { return []; },
        saveQuestionDraft(id, draftAnswers, opts) {
          calls.push({ id, draftAnswers: JSON.parse(JSON.stringify(draftAnswers)), opts });
          if (calls.length === 1) return new Promise(() => {});
          return Promise.resolve({ ...twoPromptQuestion, draft_answers: draftAnswers });
        },
        startLiveUpdates() { return () => {}; },
      };
      const host = makeStatefulReact();
      const render = () => {
        host.reset();
        const out = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.example",
          apiClient: client,
          widgetId: "native-pill-r5-multi",
          context: { chatKey: "hq0:t-r5", threadId: "t-r5", environmentId: "hq0", scope: "thread" },
          initialExpanded: true,
          initialTab: "input",
        });
        host.flush();
        return out;
      };
      render();
      await new Promise((r) => setTimeout(r, 15));
      let tree = openQuestionRow(render(), render, "moq-r5-multi");
      // Select Q1 option -> starts in-flight PUT for q1.
      findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
        .props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
      assert.equal(calls.length, 1, "Q1 PUT is in flight");
      // Advance to Q2 and type free text (debounced).
      const nextBtn = findOne(tree, (n) => n.type === "button" && n.props?.children === "Next");
      assert.ok(nextBtn, "Next button should render");
      nextBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
      const ta2 = findOne(tree, (n) => n.type === "textarea");
      assert.ok(ta2, "Q2 textarea should render");
      ta2.props.onChange({ target: { value: "Q2 text before reload" } });
      // Trigger pagehide while Q1 PUT is still in flight.
      winListeners.get("pagehide")?.();
      assert.equal(calls.length, 2, "pagehide sent replacement keepalive PUT");
      assert.equal(calls[0].opts?.signal?.aborted, true, "older Q1 PUT aborted");
      assert.equal(calls[1].opts?.keepalive, true, "replacement PUT used keepalive");
      assert.ok(calls[1].opts.clientSeq > calls[0].opts.clientSeq, "replacement PUT has higher clientSeq");
      assert.deepEqual(calls[1].draftAnswers?.q1?.selected_option_ids, ["q1-a"], "replacement PUT includes unacknowledged Q1");
      assert.equal(calls[1].draftAnswers?.q2?.free_text, "Q2 text before reload", "replacement PUT includes new Q2");
      host.cleanup();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  }

  // 2. UTF-8 byte length check blocks multi-byte Unicode > 32 KiB in both normal and keepalive paths.
  {
    const winListeners = new Map();
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = {
      addEventListener(name, fn) { winListeners.set(name, fn); },
      removeEventListener(name) { winListeners.delete(name); },
    };
    globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
    try {
      const calls = [];
      const client = {
        async listQuestionsForThread() { return [twoPromptQuestion]; },
        async listIssues() { return []; },
        saveQuestionDraft(id, draftAnswers, opts) {
          calls.push({ id, draftAnswers, opts });
          return Promise.resolve({ ...twoPromptQuestion, draft_answers: draftAnswers });
        },
        startLiveUpdates() { return () => {}; },
      };
      const host = makeStatefulReact();
      const render = () => {
        host.reset();
        const out = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.example",
          apiClient: client,
          widgetId: "native-pill-r5-utf8",
          context: { chatKey: "hq0:t-r5", threadId: "t-r5", environmentId: "hq0", scope: "thread" },
          initialExpanded: true,
          initialTab: "input",
        });
        host.flush();
        return out;
      };
      render();
      await new Promise((r) => setTimeout(r, 15));
      let tree = openQuestionRow(render(), render, "moq-r5-multi");
      // 11,500 "é" (2-byte UTF-8) or 11,500 "€" (3-byte UTF-8 = 34,500 bytes, only 11,500 UTF-16 code units!)
      const unicodeOver32k = "€".repeat(11500);
      assert.ok(unicodeOver32k.length < 32768, "UTF-16 length is under 32 KiB");
      assert.ok(Buffer.byteLength(unicodeOver32k, "utf8") > 32768, "UTF-8 byte length exceeds 32 KiB");
      const ta = findOne(tree, (n) => n.type === "textarea");
      ta.props.onChange({ target: { value: unicodeOver32k } });
      tree = render();
      // Test keepalive path first (while debounced).
      winListeners.get("pagehide")?.();
      assert.equal(calls.length, 0, "keepalive path blocked >32 KiB UTF-8 Unicode payload");
      // Test normal blur flush path (fresh edit -> pending debounce timer -> onBlur flushes).
      const taAfter = findOne(tree, (n) => n.type === "textarea");
      taAfter.props.onChange({ target: { value: `${unicodeOver32k}€` } });
      tree = render();
      findOne(tree, (n) => n.type === "textarea").props.onBlur();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(calls.length, 0, "normal path blocked >32 KiB UTF-8 Unicode payload");
      tree = render();
      const errNode = findOne(tree, (n) => String(n.props?.className ?? "").includes("ast-qerr"));
      assert.ok(errNode, "32 KiB error banner shown for oversized Unicode draft");
      host.cleanup();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  }

  // 3. Background draft save completion preserves a failed Dismiss/Submit action error.
  {
    let resolveDraft = null;
    const client = {
      async listQuestionsForThread() { return [twoPromptQuestion]; },
      async listIssues() { return []; },
      async dismissQuestion() { throw new Error("Dismiss rejected by server"); },
      saveQuestionDraft(_id, draftAnswers) {
        return new Promise((resolve) => {
          resolveDraft = () => resolve({ ...twoPromptQuestion, draft_answers: draftAnswers });
        });
      },
      startLiveUpdates() { return () => {}; },
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example",
        apiClient: client,
        widgetId: "native-pill-r5-action-err",
        context: { chatKey: "hq0:t-r5", threadId: "t-r5", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
      });
      host.flush();
      return out;
    };
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r5-multi");
    // Start an in-flight draft save first.
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(typeof resolveDraft, "function", "draft PUT is in flight");
    // Now Dismiss fails and shows an action error.
    const dismissBtn = findOne(tree, (n) => n.type === "button" && n.props?.children === "Dismiss");
    assert.ok(dismissBtn, "Dismiss button should render");
    dismissBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    let errNode = findOne(tree, (n) => String(n.props?.className ?? "").includes("ast-qerr"));
    assert.match(collectText(errNode), /Dismiss rejected by server/);
    // Now the background draft save resolves -> must NOT wipe out the Dismiss error.
    resolveDraft();
    await new Promise((r) => setTimeout(r, 25));
    tree = render();
    errNode = findOne(tree, (n) => String(n.props?.className ?? "").includes("ast-qerr"));
    assert.match(collectText(errNode), /Dismiss rejected by server/, "background draft save completion preserved failed Dismiss error");
    host.cleanup();
  }

  // 4. R6: delayed draft 400 followed by successful draft retry NEVER overwrites or clears a failed Dismiss action error.
  {
    let rejectFirstDraft = null;
    let draftCall = 0;
    const client = {
      async listQuestionsForThread() { return [twoPromptQuestion]; },
      async listIssues() { return []; },
      async dismissQuestion() { throw new Error("Dismiss failed permanently"); },
      saveQuestionDraft(_id, draftAnswers) {
        draftCall += 1;
        if (draftCall === 1) {
          return new Promise((_resolve, reject) => { rejectFirstDraft = reject; });
        }
        return Promise.resolve({ ...twoPromptQuestion, draft_answers: draftAnswers });
      },
      startLiveUpdates() { return () => {}; },
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example",
        apiClient: client,
        widgetId: "native-pill-r6-delayed-400-action-err",
        context: { chatKey: "hq0:t-r5", threadId: "t-r5", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
      });
      host.flush();
      return out;
    };
    render();
    await new Promise((r) => setTimeout(r, 15));
    let tree = openQuestionRow(render(), render, "moq-r5-multi");
    // Queue two draft edits so the first is in flight and the second is queued.
    findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-option-id"] === "q1-a")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    findOne(tree, (n) => n.type === "textarea").props.onChange({ target: { value: "queued draft" } });
    tree = render();
    findOne(tree, (n) => n.type === "textarea").props.onBlur();
    // Now Dismiss fails and sets the action error.
    findOne(tree, (n) => n.type === "button" && n.props?.children === "Dismiss")
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    let errNode = findOne(tree, (n) => String(n.props?.className ?? "").includes("ast-qerr"));
    assert.match(collectText(errNode), /Dismiss failed permanently/);
    // Now the first draft PUT rejects with 400, and the queued second draft PUT immediately succeeds!
    const err400 = new Error("Delayed draft 400");
    err400.status = 400;
    rejectFirstDraft?.(err400);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(draftCall, 2, "queued draft retried and succeeded after delayed 400");
    tree = render();
    errNode = findOne(tree, (n) => String(n.props?.className ?? "").includes("ast-qerr"));
    assert.match(collectText(errNode), /Dismiss failed permanently/, "action error preserved through delayed draft 400 and subsequent draft success");
    host.cleanup();
  }
});

test("mo-tda0su: expanded native bottom pill opens out of document flow as an upward overlay with reserved collapsed height and no vertical clipping", () => {
  const pillCss = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  const slotCss = fs.readFileSync(path.join(__dirname, "../src/composer-widget-slot.css"), "utf8");

  // 1. .t3-native-bottom-pill reserves only the collapsed pill footprint and never clips vertically.
  const rootMatch = pillCss.match(/\.t3-native-bottom-pill\s*\{([^}]*)\}/);
  assert.ok(rootMatch, ".t3-native-bottom-pill rule must exist");
  const rootBody = rootMatch[1];
  assert.match(rootBody, /--t3-np-collapsed-h:\s*38px/);
  assert.match(rootBody, /--t3-np-pad-top:\s*6px/);
  assert.match(rootBody, /--t3-np-pad-bottom:\s*8px/);
  assert.match(rootBody, /min-height:\s*calc\(var\(--t3-np-collapsed-h\)\s*\+\s*var\(--t3-np-pad-top\)\s*\+\s*var\(--t3-np-pad-bottom\)\)/);
  assert.match(rootBody, /overflow-x:\s*clip/);
  assert.match(rootBody, /overflow-y:\s*visible/);

  // 2. Expanded / animating .ast-shell opens out of document flow anchored to bottom of pill footprint.
  const openShellMatch = pillCss.match(/\.t3-native-bottom-pill\s+\.ast-shell:not\(\.is-closed\)\s*\{([^}]*)\}/);
  assert.ok(openShellMatch, ".ast-shell:not(.is-closed) overlay rule must exist");
  const openShellBody = openShellMatch[1];
  assert.match(openShellBody, /position:\s*absolute/);
  assert.match(openShellBody, /bottom:\s*var\(--t3-np-pad-bottom\)/);
  assert.match(openShellBody, /z-index:\s*30/);
  assert.match(openShellBody, /left:\s*0/);
  assert.match(openShellBody, /right:\s*0/);
  assert.match(openShellBody, /margin-inline:\s*auto/);
  assert.match(openShellBody, /max-height:\s*min\(\s*72vh,\s*calc\(100dvh\s*-\s*180px\),\s*var\(--t3-pill-shell-available-height,/);
  assert.doesNotMatch(openShellBody, /max-height:\s*100%/);

  // The overlay retains its open bounds throughout the exit animation.
  assert.doesNotMatch(pillCss, /\.ast-shell\.is-height-anim/);

  // 4. Collapsed .ast-shell stays in normal flow so stale banners still fit cleanly.
  const closedShellMatch = pillCss.match(/\.t3-native-bottom-pill\s+\.ast-shell\.is-closed\s*\{([^}]*)\}/);
  assert.ok(closedShellMatch, ".ast-shell.is-closed rule must exist");
  assert.match(closedShellMatch[1], /position:\s*relative/);

  // 5. Lightbox remains above the expanded overlay.
  const lightboxMatch = pillCss.match(/\.t3-native-bottom-pill\s+\.mo-preview-lightbox\s*\{([^}]*)\}/);
  assert.ok(lightboxMatch, ".mo-preview-lightbox rule must exist");
  assert.match(lightboxMatch[1], /position:\s*fixed/);
  assert.match(lightboxMatch[1], /z-index:\s*9999/);

  // 6. Ancestors do not clip vertically.
  const stackMatch = slotCss.match(/\[data-chat-composer-stack="true"\]\s*\{([^}]*)\}/);
  assert.ok(stackMatch, "[data-chat-composer-stack=\"true\"] rule must exist");
  assert.match(stackMatch[1], /overflow-y:\s*visible/);

  const slotMatch = slotCss.match(/\.t3-composer-widget-slot\s*\{([^}]*)\}/);
  assert.ok(slotMatch, ".t3-composer-widget-slot rule must exist");
  assert.match(slotMatch[1], /overflow-x:\s*clip/);
  assert.match(slotMatch[1], /overflow-y:\s*visible/);

  const widgetsMatch = slotCss.match(/\.t3-composer-pill-widgets\s*\{([^}]*)\}/);
  assert.ok(widgetsMatch, ".t3-composer-pill-widgets rule must exist");
  assert.match(widgetsMatch[1], /overflow-x:\s*clip/);
  assert.match(widgetsMatch[1], /overflow-y:\s*visible/);

  // 7. Mobile (<=400px) updates padding variables consistently so overlay bottom stays locked.
  assert.match(pillCss, /@media\s*\(max-width:\s*400px\)\s*\{[\s\S]*?--t3-np-pad-top:\s*4px;[\s\S]*?--t3-np-pad-x:\s*4px;[\s\S]*?--t3-np-pad-bottom:\s*6px;/);
});

test("mo-ug8ly5 / mo-z8aefy / mo-o882kq: all tabs open lists first with one or multiple items and precede paused sync, voice and chevron", async () => {
  const makeQuestion = (id, title) => ({
    id,
    title,
    created_at: "2026-12-28T01:00:00.000Z",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-lf",
    context: "[Thread](t3-thread://v2/hq0/t-1)",
    prompts: [{
      id: `p-${id}`, prompt: "Report: https://example.test/report",
      options: [{ id: "yes", label: "Yes", description: "See http://example.test/ or t3-thread://v2/hq0/t-2." }],
      allow_free_text: true,
    }],
  });

  const makeMomentoApproval = (id, title) => ({
    id,
    title,
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-lf",
    approval: {
      action: "ssh_lease",
      title,
      summary: `Summary for ${id}`,
      grant_scope: "one_shot",
      controls: [{ type: "duration_select", requested_secs: 900 }],
    },
  });

  const makeHostApproval = (requestId, detail) => serialiseHostApproval(
    { requestId, requestKind: "command", detail, responseCapability: "live" },
    { chatKey: "hq0:t-lf", environmentId: "hq0", threadId: "t-lf", canOperate: true },
  );

  const makeIssue = (id, status, title) => ({
    id,
    title,
    status,
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-lf",
    lease: status === "blocked_on_owner" ? { principal: "worker-hq0", lease_id: `l-${id}` } : undefined,
  });

  const runScenario = async ({ label, questions, hostApprovals, issues, expectedApprovalCount, expectedQuestionCount }) => {
    const host = makeStatefulReact();
    let live;
    const client = {
      async listQuestions() { return questions; },
      async listIssues() { return issues; },
      startLiveUpdates(opts) { live = opts; return () => {}; },
    };
    const hostApprovalsStore = createHostApprovalsStore();
    if (hostApprovals.length > 0) {
      hostApprovalsStore.publishThreadApprovals(
        "hq0:t-lf",
        hostApprovals,
        async () => ({ _tag: "Success" }),
        `owner-${label}`,
      );
    }
    const opened = [];
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: client,
        voiceDockActive: true,
        hostApprovalsStore,
        openThread: (target) => opened.push(target),
        widgetId: `native-pill-list-first-${label}`,
        context: { chatKey: "hq0:t-lf", threadId: "t-lf", environmentId: "hq0", projectKey: "ThomasMcFarlane/t3-infinity", scope: "thread", currentActivity: "Working..." },
        initialExpanded: false,
      });
      host.flush();
      return out;
    };

    render();
    await new Promise(setImmediate);
    live.onError(Object.assign(new Error("SSE HTTP 403"), { status: 403 }));
    let tree = render();
    assert.equal(tree.props["data-expanded"], "false", `${label}: starts collapsed`);
    const bar = findOne(tree, (n) => n.props?.["data-t3-pill-bar"]);
    const order = bar.props.children.map((child) =>
      findOne(child, (n) => n.props?.["data-t3-pill-tab"])?.props["data-t3-pill-tab"] ?? child.props.className);
    assert.deepEqual(order, [
      "own", "ast-div", "waiting", "input", "approval",
      "t3-np-paused-control", "t3-composer-voice-dock t3-np-voice-dock",
    ], label);
    assert.equal(collectText(findOne(bar, (n) => n.props?.className === "lbl")), "Working...");

    // Exercise each counter from a fresh collapse before testing detail navigation.
    for (const [tab, list] of [["approval", "approvals"], ["input", "questions"], ["own", "tasks"], ["waiting", "tasks"]]) {
      const clickTab = () => {
        findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === tab).props.onClick({ preventDefault() {}, stopPropagation() {} });
        tree = render();
      };
      clickTab();
      assert.ok(findOne(tree, (n) => n.props?.[`data-t3-pill-${list}-list`]), `${label}: ${tab} opens its list`);
      if (tab === "input") {
        assert.equal(findNodes(tree, (n) => n.props?.className === "ast-question-asked-time").length, expectedQuestionCount);
        live.onEvent({ question_id: questions[0].id, created_at: "2026-12-27T10:00:00Z" }, "1", "question.opened");
        tree = render();
        assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"]), "timestamp updates keep the list open");
        const firstTime = () => {
          const row = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === questions[0].id);
          return findOne(row, (n) => n.type === "time")?.props.dateTime;
        };
        assert.equal(firstTime(), "2026-12-27T10:00:00.000Z");
        const invalidDates = ["2026-2-30", "2026/02/30", "+002026-02-30T00:00:00Z", "2026-02-30T00:00:00Z"];
        for (const [index, created_at] of invalidDates.entries()) {
          live.onEvent({ kind: "question.opened", question_id: questions[0].id, created_at }, String(index + 2), null);
          tree = render();
          assert.equal(firstTime(), "2026-12-27T10:00:00.000Z", `${label}: flat SSE must ignore ${created_at}`);
        }
      }
      assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-back-list"]), null, "no detail was selected");
      for (const detail of ["approval", "question", "task"]) {
        assert.equal(findOne(tree, (n) => n.props?.[`data-t3-pill-${detail}-detail`]), null,
          `${label}: ${tab} never auto-selects a ${detail}`);
      }
      clickTab();
      assert.equal(tree.props["data-expanded"], "false");
    }

    live.onOpen();
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-paused"]), null);

    // 1. Click Approvals tab -> ALWAYS renders list view first, NEVER detail
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-approvals-list"] === "true"), `${label}: approval tab opens list view`);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), null, `${label}: approval tab NEVER auto-opens detail`);
    const apRows = findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-approval-row"]));
    assert.equal(apRows.length, expectedApprovalCount, `${label}: approval list renders ${expectedApprovalCount} row(s)`);

    // Click first approval row -> opens detail with < All (N) Back-to-list button (even when N === 1)
    apRows[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), `${label}: clicking approval row opens detail`);
    const apBackBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
    assert.ok(apBackBtn, `${label}: approval detail shows Back-to-list button`);
    assert.match(collectText(apBackBtn), new RegExp(`All \\(${expectedApprovalCount}\\)`));

    // Clicking Back-to-list returns to approval list view
    apBackBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), null, `${label}: approval Back-to-list closes detail`);
    assert.equal(findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-approval-row"])).length, expectedApprovalCount);

    // Re-open approval detail, then switch to Questions tab -> resets approval detail and opens Questions list view first
    findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-approval-row"]))[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"));

    // 2. Click Questions tab -> ALWAYS renders list view first, NEVER detail
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"), `${label}: input tab opens list view`);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), null, `${label}: input tab NEVER auto-opens detail`);
    const qRows = findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-question-row"]));
    assert.equal(qRows.length, expectedQuestionCount, `${label}: input list renders ${expectedQuestionCount} row(s)`);

    // mo-mwg5oe: links must only appear after the user selects a question.
    const reportLink = (n) => n.type === "a" && n.props.href === "https://example.test/report";
    assert.equal(findOne(tree, reportLink), null);

    // Click first question row -> opens detail with < All (N) Back-to-list button (even when N === 1)
    qRows[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), `${label}: clicking question row opens detail`);
    const qBackBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
    assert.ok(qBackBtn, `${label}: question detail shows Back-to-list button`);
    assert.match(collectText(qBackBtn), new RegExp(`All \\(${expectedQuestionCount}\\)`));

    assert.ok(findOne(tree, reportLink));
    const option = findOne(tree, (n) => n.props?.["data-t3-pill-option-id"] === "yes");
    let stopped = false;
    findOne(option, (n) => n.props?.href === "http://example.test/").props.onClick({
      stopPropagation() { stopped = true; },
    });
    assert.ok(stopped, "external link does not select the option");
    for (const id of ["t-1", "t-2"]) {
      const anchor = findOne(tree, (n) => n.props?.href === `t3-thread://v2/hq0/${id}`);
      assert.equal(anchor.props.target, undefined);
      let prevented = false;
      anchor.props.onClick({ preventDefault() { prevented = true; }, stopPropagation() {} });
      assert.ok(prevented);
      assert.deepEqual(opened.pop(), { environmentId: "hq0", threadId: id });
    }

    // Clicking Back-to-list returns to question list view
    qBackBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), null, `${label}: question Back-to-list closes detail`);
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"));

    // Re-open question detail, then collapse via toggle and reopen input -> resets back to list view
    findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-question-row"]))[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"));
    findOne(tree, (n) => n.props?.["data-t3-pill-toggle"] === "true").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(tree.props["data-expanded"], "false", `${label}: collapsed via chevron`);
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), null, `${label}: reopening input after collapse resets to list view`);
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"));

    // Also verify switching back to Approvals after tab switch starts on list view (not previous detail)
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), null, `${label}: switching back to approval resets to list view`);
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-approvals-list"] === "true"));

    // Re-open approval detail, collapse via clicking active approval tab, reopen -> resets back to list view
    findNodes(tree, (n) => Boolean(n.props?.["data-t3-pill-approval-row"]))[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"));
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(tree.props["data-expanded"], "false", `${label}: collapsed via active approval tab`);
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), null, `${label}: reopening approval after collapse resets to list view`);

    // Check all visible children, including nested spans, independently of aria labels.
    const perTab = issues.length / 2;
    for (const [name, count] of [["input", expectedQuestionCount], ["approval", expectedApprovalCount], ["waiting", perTab]]) {
      const button = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === name);
      assert.ok(button.props["aria-label"]);
      assert.ok(findOne(button, (n) => n.type === "svg"));
      assert.equal(collectText(button).trim(), String(count), name);
    }

    const click = (node) => {
      node.props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
    };
    const select = (tab) => click(findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === tab));
    const rows = () => findNodes(tree, (n) => n.props?.["data-t3-pill-task-row"]);
    const open = () => {
      assert.equal(rows().length, perTab);
      assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-task-detail"]), null);
      const row = rows().at(-1);
      click(row);
      assert.equal(rows().length, 0);
      assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-task-detail"] === row.props["data-t3-pill-task-row"]));
    };
    for (const tab of ["own", "waiting"]) {
      select(tab);
      open();
      const back = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"]);
      assert.equal(collectText(back), `All (${perTab})`);
      click(back);
      open();
      select("input");
      select(tab);
      open();
      select(tab);
      assert.equal(tree.props["data-expanded"], "false");
      select(tab);
      assert.equal(rows().length, perTab);
      assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-task-detail"]), null,
        `${label}: reopening ${tab} after collapse shows only the list`);
    }

    host.cleanup();
  };

  // Scenario A: 1 item per tab (host approval)
  await runScenario({
    label: "1-item-host",
    questions: [makeQuestion("q-single-1", "Single question")],
    hostApprovals: [makeHostApproval("req-single-1", "npm test")],
    issues: [
      makeIssue("mo-own-1", "in_progress", "Active task 1"),
      makeIssue("mo-wait-1", "blocked_on_owner", "Waiting task 1"),
    ],
    expectedApprovalCount: 1,
    expectedQuestionCount: 1,
  });

  // Scenario B: 1 item per tab (Momento approval)
  await runScenario({
    label: "1-item-momento",
    questions: [
      makeQuestion("q-single-m1", "Single question M"),
      makeMomentoApproval("qa-single-m1", "Single SSH lease"),
    ],
    hostApprovals: [],
    issues: [
      makeIssue("mo-own-m1", "in_progress", "Active task M1"),
      makeIssue("mo-wait-m1", "blocked_on_owner", "Waiting task M1"),
    ],
    expectedApprovalCount: 1,
    expectedQuestionCount: 1,
  });

  // Scenario C: 2+ items per tab (mixed host + Momento approvals)
  await runScenario({
    label: "multi-item-mixed",
    questions: [
      makeQuestion("q-multi-1", "Question 1"),
      makeQuestion("q-multi-2", "Question 2"),
      makeMomentoApproval("qa-multi-1", "SSH lease 1"),
    ],
    hostApprovals: [makeHostApproval("req-multi-1", "git status")],
    issues: [
      makeIssue("mo-own-1", "in_progress", "Active task 1"),
      makeIssue("mo-own-2", "in_progress", "Active task 2"),
      makeIssue("mo-wait-1", "blocked_on_owner", "Waiting task 1"),
      makeIssue("mo-wait-2", "blocked_on_owner", "Waiting task 2"),
    ],
    expectedApprovalCount: 2,
    expectedQuestionCount: 2,
  });
});

test("mo-ug8ly5: filters expired approvals (expires_at <= now or status === 'expired') out of Approvals counter and list", () => {
  const now = Date.now();
  const pastIso = new Date(now - 60_000).toISOString();
  const futureIso = new Date(now + 600_000).toISOString();

  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const questions = [
    {
      id: "qa-live-exp-test",
      title: "Live DB lease",
      status: "open",
      project: "DynacomSolutions/ContractFinder",
      thread_id: "t-exp-1",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Live DB lease",
        expires_at: futureIso,
      },
    },
    {
      id: "qa-past-exp-test",
      title: "Expired by timestamp",
      status: "open",
      project: "DynacomSolutions/ContractFinder",
      thread_id: "t-exp-1",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Expired by timestamp",
        expires_at: pastIso,
      },
    },
    {
      id: "qa-status-exp-test",
      title: "Expired by status",
      status: "expired",
      project: "DynacomSolutions/ContractFinder",
      thread_id: "t-exp-1",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Expired by status",
        expires_at: futureIso,
      },
    },
  ];

  // Mixed: 1 live + 2 expired -> counter shows 1, only live row renders
  const host1 = makeStatefulReact();
  host1.reset();
  const mixedTree = NativeBottomPill({
    React: host1.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-expired-filter-mixed",
    context: { chatKey: "hq0:t-exp-1", threadId: "t-exp-1", environmentId: "hq0", scope: "inbox" },
    initialExpanded: true,
    initialTab: "approval",
    initialQuestions: questions,
    disableLiveUpdates: true,
  });
  host1.flush();
  host1.cleanup();

  const apTab = findOne(mixedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval");
  assert.ok(apTab, "Approvals tab should render when 1 live approval exists");
  assert.equal(collectText(apTab).trim(), "1", "Approvals counter must only count non-expired approvals");
  const rows = findNodes(mixedTree, (n) => typeof n.props?.["data-t3-pill-approval-row"] === "string");
  assert.equal(rows.length, 1, "only non-expired approval row must render");
  assert.equal(rows[0].props["data-t3-pill-approval-row"], "momento:qa-live-exp-test");

  // Only expired approvals -> pill hides completely (returns null)
  const host2 = makeStatefulReact();
  host2.reset();
  const expiredOnlyTree = NativeBottomPill({
    React: host2.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-expired-filter-only",
    context: { chatKey: "hq0:t-exp-1", threadId: "t-exp-1", environmentId: "hq0", scope: "inbox" },
    initialExpanded: true,
    initialTab: "approval",
    initialQuestions: questions.slice(1),
    disableLiveUpdates: true,
  });
  host2.flush();
  host2.cleanup();
  assert.equal(expiredOnlyTree, null, "pill must hide when all approvals are expired and no other items exist");

  // Finding 2 (R2): After idle period with only a regular question (no live tick),
  // a refresh delivering an approval that expired after mount must be filtered immediately.
  const origDateNow = Date.now;
  let fakeNow = now;
  Date.now = () => fakeNow;
  try {
    let refreshQuestions = [
      { id: "q-idle-1", title: "Regular question", status: "open", project: "ThomasMcFarlane/t3-infinity", thread_id: "t-exp-idle", prompts: [{ id: "p1", prompt: "Choose", options: [{ id: "a", label: "A" }] }] },
    ];
    let liveCb = null;
    const idleClient = {
      async listQuestions() { return refreshQuestions; },
      async listIssues() { return []; },
      startLiveUpdates(cb) { liveCb = cb; return () => {}; },
    };
    const host3 = makeStatefulReact();
    const renderIdle = () => {
      host3.reset();
      const t = NativeBottomPill({
        React: host3.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: idleClient,
        widgetId: "native-pill-expired-after-idle",
        context: { chatKey: "hq0:t-exp-idle", threadId: "t-exp-idle", environmentId: "hq0", scope: "inbox" },
        initialExpanded: false,
        initialQuestions: refreshQuestions,
        disableLiveUpdates: true,
      });
      host3.flush();
      return t;
    };
    renderIdle();
    // Advance wall clock 1200ms while idle; arrival has approval expired 500ms ago (still > mount time!)
    fakeNow = now + 1200;
    refreshQuestions = [
      ...refreshQuestions,
      {
        id: "qa-expired-after-mount",
        title: "Stale arrival",
        status: "open",
        project: "ThomasMcFarlane/t3-infinity",
        thread_id: "t-exp-idle",
        approval: {
          action: "access_grant",
          grant_scope: "one_shot",
          title: "Stale arrival",
          expires_at: new Date(now + 700).toISOString(),
        },
      },
    ];
    // Re-render with updated initialQuestions won't change state, so simulate via hostApprovalsStore with expiry metadata (Finding 3)
    const expHostStore = createHostApprovalsStore();
    expHostStore.publishThreadApprovals(
      "hq0:t-exp-idle",
      [
        serialiseHostApproval(
          {
            requestId: "req-host-expired",
            requestKind: "command",
            title: "Expired host cmd",
            command: "echo hi",
            expiresAt: new Date(now + 700).toISOString(),
          },
          { chatKey: "hq0:t-exp-idle", threadId: "t-exp-idle", environmentId: "hq0", canOperate: true },
        ),
      ],
      async () => ({ _tag: "Success" }),
      "owner-exp",
    );
    const host4 = makeStatefulReact();
    host4.reset();
    const idleHostTree = NativeBottomPill({
      React: host4.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: idleClient,
      hostApprovalsStore: expHostStore,
      widgetId: "native-pill-expired-host-check",
      context: { chatKey: "hq0:t-exp-idle", threadId: "t-exp-idle", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "approval",
      initialQuestions: refreshQuestions,
      disableLiveUpdates: true,
    });
    host4.flush();
    host4.cleanup();
    host3.cleanup();
    assert.equal(
      findOne(idleHostTree, (n) => n.props?.["data-t3-pill-tab"] === "approval"),
      null,
      "both Momento and host approvals expired after mount must be filtered immediately without waiting for a tick",
    );
  } finally {
    Date.now = origDateNow;
  }

  // Finding 4 (R2): .ast-row-meta truncates cleanly with max-width and ellipsis to prevent row overflow
  const cssText = fs.readFileSync(path.join(__dirname, "..", "src", "native-bottom-pill.css"), "utf8");
  assert.match(
    cssText,
    /\.t3-native-bottom-pill\s+\.ast-row-meta\s*\{[^}]*max-width:\s*45%;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s,
    ".ast-row-meta must clamp width and ellipsis-truncate long action labels",
  );
});

test("mo-ug8ly5 R3: exact-boundary expiry timeout evicts approval at expires_at and countdowns use fresh clock", () => {
  const origDateNow = Date.now;
  const origWindow = globalThis.window;
  let now = Date.parse("2026-12-27T09:00:00.000Z");
  const scheduledTimeouts = [];
  let nextTimerId = 1;
  Date.now = () => now;
  globalThis.window = {
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      scheduledTimeouts.push({ id, fn, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const entry = scheduledTimeouts.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    setInterval() {
      return 9999;
    },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const host = makeStatefulReact();
    const fakeClient = {
      loadPinnedFeedData: async () => ({ questions: [], issues: [], project: null }),
      startLiveUpdates: () => () => {},
      subscribeEvents: () => () => {},
    };
    const expiresAt = new Date(now + 240).toISOString();
    const qExpiring = {
      id: "moq-r3-boundary",
      title: "Boundary approval",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-r3-bound",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Boundary approval",
        expires_at: expiresAt,
      },
    };

    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-r3-boundary",
        context: { chatKey: "hq0:t-r3-bound", threadId: "t-r3-bound", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: [qExpiring],
        disableLiveUpdates: false,
      });
      host.flush();
      return out;
    };

    let tree = render();
    assert.ok(
      findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r3-boundary"),
      "approval should be visible before expires_at",
    );

    // Must schedule an exact-boundary timeout (~240ms), not wait 1000ms for setInterval
    const boundaryTimer = scheduledTimeouts.find((t) => !t.cleared && t.delay === 240);
    assert.ok(boundaryTimer, "must schedule exact-boundary setTimeout for nextApprovalExpiryMs");

    // Advance clock to expires_at and fire the boundary timeout
    now += 240;
    boundaryTimer.fn();
    tree = render();
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r3-boundary"),
      null,
      "approval must be evicted immediately when exact-boundary timeout fires at expires_at",
    );

    // Verify countdown text uses fresh effectiveNowMs even if nowMs state was stale
    const host2 = makeStatefulReact();
    let now2 = Date.parse("2026-12-27T09:10:00.000Z");
    Date.now = () => now2;
    const render2 = (questions) => {
      host2.reset();
      const out = NativeBottomPill({
        React: host2.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-r3-fresh-clock",
        context: { chatKey: "hq0:t-r3-clock", threadId: "t-r3-clock", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: questions,
        disableLiveUpdates: true,
      });
      host2.flush();
      return out;
    };
    const qClock = {
      id: "moq-r3-clock",
      title: "Fresh clock approval",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-r3-clock",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Fresh clock approval",
        expires_at: new Date(now2 + 7000).toISOString(),
      },
    };
    const initialTree2 = render2([qClock]); // mounts with nowMs = 09:10:00 (7s remaining)
    const row2 = findOne(initialTree2, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r3-clock");
    assert.ok(row2, "approval row should render in list-first view");
    row2.props.onClick({ stopPropagation() {}, preventDefault() {} });
    now2 += 5500; // 1.5s remaining, without setInterval firing
    const tree2 = render2([qClock]);
    const text = collectText(tree2);
    assert.match(text, /Expires in 2s/, `expected fresh countdown (Expires in 2s), got: ${text}`);
    assert.doesNotMatch(text, /7s/, `countdown must not show stale 7s: ${text}`);

    host2.cleanup();
    host.cleanup();
  } finally {
    Date.now = origDateNow;
    globalThis.window = origWindow;
  }
});

test("NativeBottomPill: numeric expires_at, top-level expiry, and clamped 32-bit timer re-arm (R4)", () => {
  const origDateNow = Date.now;
  const origWindow = globalThis.window;
  let now = Date.parse("2026-12-27T10:00:00.000Z");
  Date.now = () => now;
  const scheduledTimeouts = [];
  let nextTimerId = 1;
  globalThis.window = {
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      scheduledTimeouts.push({ id, fn, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const entry = scheduledTimeouts.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    setInterval() {
      return 9999;
    },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const fakeClient = {
      loadPinnedFeedData: async () => ({ questions: [], issues: [], project: null }),
      startLiveUpdates: () => () => {},
      subscribeEvents: () => () => {},
    };

    // 1. Numeric expires_at on Momento approval + top-level q.expiry
    const host = makeStatefulReact();
    const qNumeric = {
      id: "moq-r4-numeric",
      title: "Numeric approval",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-r4-num",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Numeric approval",
        expires_at: now + 310,
      },
    };
    const qTopExpiry = {
      id: "moq-r4-top-expiry",
      title: "Top-level expiry approval",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-r4-top",
      expiry: new Date(now + 620).toISOString(),
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Top-level expiry approval",
      },
    };
    const render = (questions) => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-r4-expiry",
        context: { chatKey: "hq0:t-r4", threadId: "t-r4", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: questions,
        disableLiveUpdates: false,
      });
      host.flush();
      return out;
    };

    let tree = render([qNumeric, qTopExpiry]);
    const numericTimer = scheduledTimeouts.find((t) => !t.cleared && t.delay === 310);
    assert.ok(numericTimer, "numeric expires_at must schedule exact-boundary setTimeout (310ms)");

    // Open qTopExpiry detail and verify countdown is shown (not "No expiry")
    const topRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r4-top-expiry");
    assert.ok(topRow, "top-level expiry approval must be visible in list");
    topRow.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render([qNumeric, qTopExpiry]);
    const topDetailText = collectText(tree);
    assert.match(topDetailText, /Expires in 1s/, `top-level expiry must render countdown, got: ${topDetailText}`);
    assert.doesNotMatch(topDetailText, /No expiry/, `top-level expiry must not render No expiry: ${topDetailText}`);

    // Advance to 310ms -> numeric approval evicts and next timer is armed for top-level expiry (310ms remaining)
    now += 310;
    numericTimer.fn();
    tree = render([qNumeric, qTopExpiry]);
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r4-numeric"),
      null,
      "numeric expires_at approval must evict at boundary",
    );
    const topExpiryTimer = scheduledTimeouts.find((t) => !t.cleared && t.id > numericTimer.id && t.delay === 310);
    assert.ok(topExpiryTimer, "top-level item.expiry must schedule exact-boundary setTimeout for remaining 310ms");

    now += 310;
    topExpiryTimer.fn();
    tree = render([qNumeric, qTopExpiry]);
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r4-top-expiry"),
      null,
      "top-level item.expiry approval must evict at boundary",
    );
    host.cleanup();

    // 2. Clamped > 2^31-1 ms deadline must re-arm follow-up timer until actual deadline
    scheduledTimeouts.length = 0;
    const maxTimeoutMs = 2_147_483_647;
    const extraMs = 5000;
    const hostLong = makeStatefulReact();
    const qLong = {
      id: "moq-r4-long",
      title: "Long deadline approval",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-r4-long",
      approval: {
        action: "access_grant",
        grant_scope: "one_shot",
        title: "Long deadline approval",
        expires_at: now + maxTimeoutMs + extraMs,
      },
    };
    const renderLong = () => {
      hostLong.reset();
      const out = NativeBottomPill({
        React: hostLong.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-r4-long",
        context: { chatKey: "hq0:t-r4-long", threadId: "t-r4-long", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: [qLong],
        disableLiveUpdates: false,
      });
      hostLong.flush();
      return out;
    };

    let longTree = renderLong();
    assert.ok(
      findOne(longTree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r4-long"),
      "long deadline approval should be visible",
    );
    const clampedTimer = scheduledTimeouts.find((t) => !t.cleared && t.delay === maxTimeoutMs);
    assert.ok(clampedTimer, "long deadline must schedule clamped 2,147,483,647ms timer");

    // Advance clock by maxTimeoutMs and fire the clamped timer -> must re-arm for extraMs (5000ms)
    now += maxTimeoutMs;
    clampedTimer.fn();
    const rearmedTimer = scheduledTimeouts.find((t) => !t.cleared && t.id > clampedTimer.id && t.delay === extraMs);
    assert.ok(rearmedTimer, "clamped timer callback must re-arm follow-up timer for remaining 5000ms");

    longTree = renderLong();
    assert.ok(
      findOne(longTree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r4-long"),
      "long deadline approval must remain visible until final re-armed timer fires",
    );

    // Advance remaining 5000ms and fire re-armed timer -> must evict
    now += extraMs;
    rearmedTimer.fn();
    longTree = renderLong();
    assert.equal(
      findOne(longTree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r4-long"),
      null,
      "long deadline approval must evict once re-armed timer fires at deadline",
    );
    hostLong.cleanup();
  } finally {
    Date.now = origDateNow;
    globalThis.window = origWindow;
  }
});

test("NativeBottomPill R5: option-based approval with top-level expiry shows countdown and blocks approve at deadline", async () => {
  const origDateNow = Date.now;
  let now = Date.parse("2026-12-27T11:00:00.000Z");
  Date.now = () => now;
  const answerCalls = [];
  const fakeClient = {
    listQuestions: async () => [],
    answerQuestion: async (...args) => {
      answerCalls.push(args);
      return { status: "answered" };
    },
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };

  try {
    const host = makeStatefulReact();
    const qOptionOnly = {
      id: "moq-r5-opt",
      kind: "approval",
      title: "Option-based top-level expiry approval",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-r5-opt",
      expires_at: new Date(now + 2000).toISOString(),
      prompts: [
        {
          id: "decision",
          text: "Approve action?",
          options: [
            { id: "approved", label: "Approve" },
            { id: "declined", label: "Decline" },
          ],
        },
      ],
    };

    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-r5-opt",
        context: { chatKey: "hq0:t-r5-opt", threadId: "t-r5-opt", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: [qOptionOnly],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    const row = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-r5-opt");
    assert.ok(row, "option-based approval must render in list");

    row.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    assert.match(collectText(tree), /Expires in 2s/, "detail card must show countdown for top-level expiry");

    // Advance to exact deadline before any timer eviction and click Approve
    now += 2000;
    const approveBtn = findOne(tree, (n) => n.type === "button" && collectText(n).trim() === "Approve");
    assert.ok(approveBtn, "Approve button should exist in stale tree before timer eviction");
    await approveBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
    assert.equal(answerCalls.length, 0, "Approve click at exact deadline must be blocked and never submit");

    host.cleanup();
  } finally {
    Date.now = origDateNow;
  }
});

test("markdown_review (ADR 0041): schema helpers, payload building, draft hydration and validation", () => {
  const original = "# Plan\n\nStep one.\nStep two.\n";
  const edited = "# Plan\n\nStep one (updated).\nStep two.\n";
  const question = {
    id: "moq-mdr-1",
    status: "open",
    title: "Review deployment plan",
    prompts: [
      {
        id: "review-doc",
        prompt: "Please review this plan.",
        options: [],
        allow_free_text: true,
        markdown_review: {
          title: "Deploy plan",
          filename: "docs/deploy.md",
          content: original,
          allow_edit: true,
          allow_comments: true,
        },
      },
    ],
  };

  assert.equal(promptHasMarkdownReview(question.prompts[0]), true);
  assert.equal(questionHasMarkdownReview(question), true);
  assert.equal(promptHasMarkdownReview({ id: "plain", options: [] }), false);

  // Empty draft fails validation even when options is empty.
  const emptyDrafts = hydrateDraftsFromQuestion(question);
  assert.equal(validateQuestionDrafts(question, emptyDrafts).valid, false);
  assert.equal(buildPromptDraftPayload(question.prompts[0], emptyDrafts["review-doc"]), null);
  assert.equal(hasMarkdownReviewDraftContent(question.prompts[0], emptyDrafts["review-doc"]), false);

  // Inline comment alone satisfies validation (options may be empty and free_text empty).
  const commentItem = {
    id: "c-1",
    quote: "Step one.",
    comment: "Add rollback check.",
    prefix: "# Plan\n\n",
    suffix: "\nStep two.\n",
    start_offset: original.indexOf("Step one."),
    end_offset: original.indexOf("Step one.") + "Step one.".length,
  };
  const commentDrafts = {
    "review-doc": {
      selectedOptionIds: [],
      freeText: "",
      markdownReview: { comments: [commentItem] },
    },
  };
  assert.equal(validateQuestionDrafts(question, commentDrafts).valid, true);
  const draftPatch = buildPromptDraftPayload(question.prompts[0], commentDrafts["review-doc"]);
  assert.deepEqual(draftPatch, {
    selected_option_ids: [],
    selected_labels: [],
    markdown_review: { comments: [commentItem] },
  });

  // Edited content + comment + overall free_text builds exact ADR 0041 wire payload.
  const fullDrafts = {
    "review-doc": {
      selectedOptionIds: [],
      freeText: "Looks good with one tweak.",
      markdownReview: {
        editedContent: edited,
        comments: [commentItem],
      },
    },
  };
  assert.deepEqual(buildStructuredAnswers(question, fullDrafts), {
    "review-doc": {
      selected_option_ids: [],
      selected_labels: [],
      free_text: "Looks good with one tweak.",
      markdown_review: {
        edited_content: edited,
        comments: [commentItem],
      },
    },
  });

  // Round-trip hydration from server draft_answers preserves edited_content and comments.
  const hydrated = hydrateDraftsFromQuestion({
    ...question,
    draft_answers: {
      "review-doc": {
        selected_option_ids: [],
        selected_labels: [],
        free_text: "Saved note",
        markdown_review: {
          edited_content: edited,
          comments: [commentItem],
        },
      },
    },
  });
  assert.equal(hydrated["review-doc"].freeText, "Saved note");
  assert.equal(hydrated["review-doc"].markdownReview.editedContent, edited);
  assert.deepEqual(hydrated["review-doc"].markdownReview.comments, [commentItem]);

  // Out-of-bounds offsets are stripped cleanly while preserving quote/comment/context.
  const sanitized = sanitizeMarkdownReviewCommentOffsets(
    [{ ...commentItem, start_offset: 9999, end_offset: 10010 }],
    original.length,
  );
  assert.equal(sanitized[0].start_offset, undefined);
  assert.equal(sanitized[0].end_offset, undefined);
  assert.equal(sanitized[0].quote, "Step one.");
  assert.equal(sanitized[0].prefix, commentItem.prefix);
  assert.equal(sanitized[0].suffix, commentItem.suffix);

  // Disallowed edit/comment flags suppress disallowed fields in wire payload.
  const readOnlyPrompt = {
    ...question.prompts[0],
    markdown_review: { ...question.prompts[0].markdown_review, allow_edit: false, allow_comments: false },
  };
  assert.equal(
    buildMarkdownReviewPayload(readOnlyPrompt, fullDrafts["review-doc"]),
    undefined,
  );
});

test("markdown_review (ADR 0041): NativeBottomPill renders Review/Edit/Diff, adds/removes comments, saves draft and submits", async () => {
  const original = "# ADR Draft\n\nKeep this line.\nChange this line.\n";
  const edited = "# ADR Draft\n\nKeep this line.\nUpdated line.\n";
  const savedDrafts = [];
  const answerCalls = [];
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => {
      savedDrafts.push({ id, patch });
      return { id, status: "open", draft_answers: patch };
    },
    answerQuestion: async (id, body) => {
      answerCalls.push({ id, body });
      return { status: "answered" };
    },
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };

  const qMdr = {
    id: "moq-mdr-ui",
    status: "open",
    title: "Review ADR draft",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-ui",
    prompts: [
      {
        id: "doc",
        prompt: "Review the Markdown document.",
        options: [],
        allow_free_text: true,
        markdown_review: {
          title: "ADR 0041 draft",
          filename: "docs/adr/0041.md",
          content: original,
          allow_edit: true,
          allow_comments: true,
        },
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-ui",
      context: { chatKey: "hq0:t-mdr-ui", threadId: "t-mdr-ui", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [qMdr],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  // Universal list-first rule: pill opens on the Questions list, then drills into detail.
  let tree = render();
  const listRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-ui");
  assert.ok(listRow, "markdown_review question must render in list view first");
  listRow.props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true"), "mdr root rendered");
  assert.match(collectText(tree), /ADR 0041 draft/);
  assert.match(collectText(tree), /docs\/adr\/0041\.md/);
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "diff"), null, "Diff tab hidden before edits");

  // Add a comment via "Add comment" flow.
  const addCommentBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true");
  assert.ok(addCommentBtn, "Add comment button visible");
  addCommentBtn.props.onClick();
  tree = render();

  const quoteInput = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-quote-input"] === "true");
  const commentInput = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true");
  assert.ok(quoteInput && commentInput, "comment composer rendered");
  quoteInput.props.onChange({ target: { value: "Change this line." } });
  commentInput.props.onChange({ target: { value: "Please clarify wording." } });
  tree = render();

  const saveCommentBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true");
  saveCommentBtn.props.onClick();
  tree = render();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(savedDrafts.length >= 1, true, "adding comment triggers immediate draft save");
  const commentDraft = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments;
  assert.equal(commentDraft.length, 1);
  assert.equal(commentDraft[0].quote, "Change this line.");
  assert.equal(commentDraft[0].comment, "Please clarify wording.");
  assert.match(collectText(tree), /1 comment/);

  // Switch to Edit modal and modify markdown.
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true"), null, "No inline textarea mounted in review mode");
  const editTab = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit");
  assert.ok(editTab, "Edit tab visible when allow_edit is true");
  editTab.props.onClick();
  tree = render();

  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-modal"] === "true"), "Edit modal dialog opened");
  const editor = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true");
  assert.ok(editor, "Markdown editor textarea rendered inside modal");

  // Cancel discards session edits and closes the modal without modifying the draft.
  editor.props.onChange({ target: { value: "DISCARD ME" } });
  tree = render();
  const cancelBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-edit-cancel"] === "true");
  assert.ok(cancelBtn, "Cancel button rendered in edit modal");
  cancelBtn.props.onClick();
  tree = render();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-modal"] === "true"), null, "Cancel closes edit modal");
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "diff"), null, "Cancel does not commit draft");

  // Re-open Edit modal, edit content, and click Done to commit.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true").props.onChange({ target: { value: edited } });
  tree = render();
  const doneBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-edit-done"] === "true");
  assert.ok(doneBtn, "Done button rendered in edit modal");
  doneBtn.props.onClick();
  tree = render();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-modal"] === "true"), null, "Done closes edit modal");

  assert.match(collectText(tree), /Edited/);
  const diffTab = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "diff");
  assert.ok(diffTab, "Diff tab appears after edits");
  diffTab.props.onClick();
  tree = render();
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-diff"] === "true"), "Diff panel rendered");
  assert.match(collectText(tree), /Updated line\./);

  // Submit question and confirm answer payload matches ADR 0041.
  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  await form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.equal(answerCalls.length, 1, "form submitted once");
  assert.equal(answerCalls[0].id, "moq-mdr-ui");
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.edited_content, edited);
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments.length, 1);

  host.cleanup();
});

test("markdown_review (ADR 0041): comment removal clears draft and hides Edit tab when allow_edit=false", async () => {
  const original = "# Read-only\n\nSingle line.\n";
  const savedDrafts = [];
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => {
      savedDrafts.push({ id, patch });
      return { id, status: "open", draft_answers: patch };
    },
    answerQuestion: async () => ({ status: "answered" }),
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const qReadOnly = {
    id: "moq-mdr-ro",
    status: "open",
    title: "Comment-only doc",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-ro",
    draft_answers: {
      doc: {
        selected_option_ids: [],
        selected_labels: [],
        markdown_review: {
          comments: [{ id: "c-rm", quote: "Single line.", comment: "Initial note" }],
        },
      },
    },
    prompts: [
      {
        id: "doc",
        prompt: "Add comments only.",
        options: [],
        allow_free_text: false,
        markdown_review: {
          content: original,
          allow_edit: false,
          allow_comments: true,
        },
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-ro",
      context: { chatKey: "hq0:t-mdr-ro", threadId: "t-mdr-ro", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [qReadOnly],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  const listRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-ro");
  listRow.props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit"), null, "Edit tab hidden when allow_edit=false");
  const removeBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-delete"] === "c-rm");
  assert.ok(removeBtn, "Remove button rendered for hydrated comment");
  removeBtn.props.onClick();
  tree = render();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-id"] === "c-rm"), null, "comment removed from DOM");
  assert.equal(savedDrafts[savedDrafts.length - 1].patch.doc, null, "empty draft sends null patch to clear server draft");

  host.cleanup();
});

test("mo-d4mbwz: Desktop markdown preview renders read-only by default, Esc cancels modal, and en-GB/th i18n strings exist", () => {
  const host = makeStatefulReact();
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const fakeBody = { nodeName: "BODY" };
  const keyListeners = [];
  const fakeTarget = {
    addEventListener(type, fn, capture) {
      if (type === "keydown") keyListeners.push({ fn, capture });
    },
    removeEventListener(type, fn, capture) {
      const idx = keyListeners.findIndex((l) => l.fn === fn && l.capture === capture);
      if (idx >= 0) keyListeners.splice(idx, 1);
    },
  };
  let focusLog = [];
  const triggerBtn = { focus: () => focusLog.push("trigger") };
  const cancelBtn = { focus: () => focusLog.push("cancel") };
  const doneBtn = { focus: () => focusLog.push("done") };
  const editorEl = { focus: () => focusLog.push("editor") };
  const fakeDocument = {
    body: fakeBody,
    documentElement: { lang: "en-GB" },
    activeElement: triggerBtn,
    addEventListener: fakeTarget.addEventListener,
    removeEventListener: fakeTarget.removeEventListener,
  };
  globalThis.document = fakeDocument;
  globalThis.window = fakeTarget;

  const portalCalls = [];
  const createPortal = (node, container) => {
    portalCalls.push({ node, container });
    return { type: "__PORTAL__", props: { node, container } };
  };

  try {
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async () => ({ status: "open" }),
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const qEmpty = {
      id: "moq-mdr-empty",
      status: "open",
      title: "Empty markdown draft",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-empty",
      prompts: [
        {
          id: "doc",
          prompt: "Add notes.",
          options: [],
          allow_free_text: true,
          markdown_review: {
            title: "Draft notes",
            content: "",
            allow_edit: true,
            allow_comments: false,
            max_content_bytes: 16,
          },
        },
      ],
    };

    const render = () => {
      portalCalls.length = 0;
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        createPortal,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-empty",
        context: { chatKey: "hq0:t-mdr-empty", threadId: "t-mdr-empty", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [qEmpty],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-empty").props.onClick({
      stopPropagation() {},
      preventDefault() {},
    });
    tree = render();

    // Default state: no inline textarea, empty preview copy shown.
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true"), null);
    assert.match(collectText(tree), /No content yet\. Click Edit to add text\./);
    assert.equal(portalCalls.length, 0);

    // Open modal -> must portal to document.body, NOT render inside .mo-mdr.
    fakeDocument.activeElement = triggerBtn;
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick({ currentTarget: triggerBtn });
    tree = render();
    assert.equal(portalCalls.length, 1, "markdown editor modal must be rendered via createPortal");
    assert.equal(portalCalls[0].container, fakeBody, "markdown editor modal portal target must be document.body");
    const modal = portalCalls[0].node;
    assert.equal(modal.props?.["data-t3-pill-mdr-modal"], "true");
    assert.equal(
      findOne(findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true"), (n) => n.props?.["data-t3-pill-mdr-modal"] === "true"),
      null,
      "markdown editor modal must not sit inside .mo-mdr DOM subtree",
    );

    // Simulate attached refs & verify Tab / Shift+Tab focus trap + Escape capture-phase handling.
    const modalEl = {
      querySelectorAll: () => [cancelBtn, doneBtn, editorEl],
      focus: () => focusLog.push("modal"),
    };
    if (modal.props.ref) modal.props.ref.current = modalEl;
    const editorNode = findOne(modal, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true");
    assert.ok(editorNode, "modal textarea exists");
    assert.equal(editorNode.props.autoFocus, true);
    if (editorNode.props.ref) editorNode.props.ref.current = editorEl;

    // Re-render won't re-fire open effect, so verify capture listener is registered.
    assert.ok(keyListeners.some((l) => l.capture === true), "capture-phase keydown listener registered");

    // Tab forward from last focusable wraps to first focusable.
    focusLog = [];
    fakeDocument.activeElement = editorEl;
    let tabPrevented = false;
    let tabStopped = false;
    modal.props.onKeyDown({
      key: "Tab",
      shiftKey: false,
      preventDefault() { tabPrevented = true; },
      stopPropagation() { tabStopped = true; },
    });
    assert.equal(tabPrevented, true);
    assert.equal(tabStopped, true);
    assert.deepEqual(focusLog, ["cancel"]);

    // Shift+Tab backward from first focusable wraps to last focusable.
    focusLog = [];
    fakeDocument.activeElement = cancelBtn;
    tabPrevented = false;
    modal.props.onKeyDown({
      key: "Tab",
      shiftKey: true,
      preventDefault() { tabPrevented = true; },
      stopPropagation() {},
    });
    assert.equal(tabPrevented, true);
    assert.deepEqual(focusLog, ["editor"]);

    // Edit text and trigger Escape via capture-phase window listener -> cancels modal ONLY, pill stays expanded, focus restores to trigger.
    editorNode.props.onChange({ target: { value: "Should be discarded" } });
    tree = render();
    focusLog = [];
    let escPrevented = false;
    let escStopped = false;
    const captureListener = keyListeners.find((l) => l.capture === true);
    captureListener.fn({
      key: "Escape",
      preventDefault() { escPrevented = true; },
      stopPropagation() { escStopped = true; },
    });
    tree = render();
    assert.equal(escPrevented, true);
    assert.equal(escStopped, true);
    assert.equal(portalCalls.length, 0, "Escape closed the markdown editor modal");
    assert.equal(tree.props?.["data-expanded"], "true", "Escape must NOT collapse the bottom pill");
    assert.deepEqual(focusLog, ["trigger"], "focus restored to Edit trigger on close");
    assert.match(collectText(tree), /No content yet\. Click Edit to add text\./);

    // Re-open and commit via Done -> focus restores to Edit trigger.
    fakeDocument.activeElement = triggerBtn;
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick({ currentTarget: triggerBtn });
    tree = render();
    const openModal = portalCalls[0].node;
    const openEditor = findOne(openModal, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true");
    if (openEditor.props.ref) openEditor.props.ref.current = editorEl;
    openEditor.props.onChange({ target: { value: "Saved text" } });
    tree = render();
    focusLog = [];
    findOne(portalCalls[0].node, (n) => n.props?.["data-t3-pill-mdr-edit-done"] === "true").props.onClick();
    tree = render();
    assert.equal(portalCalls.length, 0);
    assert.deepEqual(focusLog, ["trigger"], "focus restored to Edit trigger on Done");

    // Verify Thai mode renders localised modal strings (no hardcoded English in modal).
    const thHost = makeStatefulReact();
    fakeDocument.documentElement.lang = "th";
    const renderTh = () => {
      portalCalls.length = 0;
      thHost.reset();
      const out = NativeBottomPill({
        React: thHost.React,
        jsx,
        createPortal,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-empty-th",
        context: { chatKey: "hq0:t-mdr-empty", threadId: "t-mdr-empty", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [qEmpty],
        disableLiveUpdates: true,
      });
      thHost.flush();
      return out;
    };
    let thTree = renderTh();
    findOne(thTree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-empty").props.onClick({
      stopPropagation() {},
      preventDefault() {},
    });
    thTree = renderTh();
    findOne(thTree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick({ currentTarget: triggerBtn });
    thTree = renderTh();
    const thModal = portalCalls[0].node;
    const thEditor = findOne(thModal, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true");
    assert.equal(thEditor.props.placeholder, "พิมพ์ข้อความ Markdown...");
    thEditor.props.onChange({ target: { value: "ข้อความยาวเกินสิบหกไบต์แน่นอน" } });
    thTree = renderTh();
    const thModalText = collectText(portalCalls[0].node);
    assert.match(thModalText, /ยกเลิก/);
    assert.match(thModalText, /เสร็จสิ้น/);
    assert.match(thModalText, /เอกสารถูกแก้ไขจากต้นฉบับแล้ว/);
    assert.match(thModalText, /รีเซ็ตการแก้ไข/);
    assert.match(thModalText, /เกินขีดจำกัด/);
    assert.doesNotMatch(thModalText, /Document edited from original|Reset edits|Edited markdown exceeds/);
    thHost.cleanup();

    // Verify CSS stacks the portaled modal above split panes and pill without requiring .t3-native-bottom-pill ancestor.
    const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
    assert.match(css, /\.mo-mdr-modal-backdrop,\s*\.t3-native-bottom-pill \.mo-mdr-modal-backdrop/);
    assert.match(css, /\.mo-mdr-modal-backdrop[\s\S]*?z-index:\s*2147483001;/);

    // Verify en-GB and th i18n helper strings.
    const en = getPillCopy("en-GB");
    assert.equal(en.mdrEdit, "Edit");
    assert.equal(en.mdrEdited, "Edited");
    assert.equal(en.mdrDone, "Done");
    assert.equal(en.mdrCancel, "Cancel");
    assert.equal(en.mdrEditedFromOriginal, "Document edited from original.");
    assert.equal(en.mdrResetEdits, "Reset edits");
    assert.match(en.mdrEmptyPreview, /No content yet/);
    assert.match(en.mdrSizeError(100, 120), /exceeds/);

    const th = getPillCopy("th");
    assert.equal(th.mdrEdit, "แก้ไข");
    assert.equal(th.mdrEdited, "แก้ไขแล้ว");
    assert.equal(th.mdrDone, "เสร็จสิ้น");
    assert.equal(th.mdrCancel, "ยกเลิก");
    assert.equal(th.mdrEditedFromOriginal, "เอกสารถูกแก้ไขจากต้นฉบับแล้ว");
    assert.equal(th.mdrResetEdits, "รีเซ็ตการแก้ไข");
    assert.match(th.mdrEmptyPreview, /ยังไม่มีเนื้อหา/);
    assert.match(th.mdrSizeError(100, 120), /เกินขีดจำกัด/);
  } finally {
    host.cleanup();
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});

test("mo-plsitt: optional note input renders on single-choice and multi-choice prompts regardless of allow_free_text, enforces validation, and persists/submits free_text alongside selected_option_ids", async () => {
  const host = makeStatefulReact();
  const submittedPayloads = [];
  const draftCalls = [];
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async saveQuestionDraft(id, draftAnswers, options) {
      draftCalls.push({ id, draftAnswers, options });
      return { id, draft_answers: draftAnswers };
    },
    async answerQuestion(id, body) {
      submittedPayloads.push({ id, body });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };

  // Case 1: single-choice with allow_free_text: false
  const singleNoFree = {
    id: "moq-plsitt-1",
    title: "Choose deployment target",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [
      {
        id: "p-single",
        prompt: "Where should we deploy?",
        multi_select: false,
        allow_free_text: false,
        options: [
          { id: "staging", label: "Staging" },
          { id: "prod", label: "Production" },
        ],
      },
    ],
  };

  // Case 2: multi-choice with allow_free_text: false + restored draft
  const multiNoFreeRestored = {
    id: "moq-plsitt-2",
    title: "Select checks",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [
      {
        id: "p-multi",
        prompt: "Which checks to run?",
        multi_select: true,
        allow_free_text: false,
        options: [
          { id: "lint", label: "Lint" },
          { id: "unit", label: "Unit tests" },
          { id: "e2e", label: "E2E" },
        ],
      },
    ],
    draft_answers: {
      "p-multi": {
        selected_option_ids: ["lint", "unit"],
        selected_labels: ["Lint", "Unit tests"],
        free_text: "restored multi note",
      },
    },
  };

  // Case 3: single-choice with allow_free_text: true
  const singleWithFree = {
    id: "moq-plsitt-3",
    title: "Pick strategy",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [
      {
        id: "p-free",
        prompt: "Rollout strategy?",
        multi_select: false,
        allow_free_text: true,
        options: [
          { id: "canary", label: "Canary" },
          { id: "blue-green", label: "Blue/Green" },
        ],
      },
    ],
  };

  const makeRenderer = (questions) => () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  // --- Test Case 1: single-choice, allow_free_text: false ---
  const render1 = makeRenderer([singleNoFree]);
  let tree = render1();
  tree = openQuestionRow(tree, render1, "moq-plsitt-1");
  let noteInput = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.ok(noteInput, "note textarea must render even when allow_free_text is false");
  assert.equal(noteInput.props.placeholder, "Optional note (sent with your selection)…");
  let composer = findOne(tree, (n) => n.props?.["data-t3-pill-composer"] === "true");
  assert.equal(composer.props["data-t3-pill-note-mode"], "note-only");

  // Type a note WITHOUT selecting any option -> submit MUST remain disabled and validation invalid
  noteInput.props.onChange({ target: { value: "deploy after QA" } });
  tree = render1();
  let submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
  assert.equal(submitBtn.props.disabled, true, "note-only submit must be blocked when allow_free_text is false");
  assert.equal(validateQuestionDrafts(singleNoFree, { "p-single": { selectedOptionIds: [], freeText: "deploy after QA" } }).valid, false);

  // Select an option -> note MUST NOT be wiped, submit becomes enabled
  const stagingBtn = findOne(tree, (n) => n.props?.["data-t3-pill-option-id"] === "staging");
  stagingBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render1();
  noteInput = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.equal(noteInput.props.value, "deploy after QA", "selecting an option must not wipe the typed note");
  submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
  assert.equal(submitBtn.props.disabled, false, "submit enabled once option is selected");

  // Draft save on option toggle persisted BOTH selected_option_ids and free_text
  await new Promise((r) => setTimeout(r, 0));
  const lastDraft1 = draftCalls.at(-1);
  assert.ok(lastDraft1, "expected PUT draft call after selecting option");
  assert.deepEqual(lastDraft1.draftAnswers["p-single"], {
    selected_option_ids: ["staging"],
    selected_labels: ["Staging"],
    free_text: "deploy after QA",
  });

  // Switch option from staging to prod -> note stays intact
  findOne(tree, (n) => n.props?.["data-t3-pill-option-id"] === "prod").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render1();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.value, "deploy after QA");

  // Edit note -> selected option stays intact
  findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.onChange({ target: { value: "prod after freeze" } });
  tree = render1();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-option-id"] === "prod").props["aria-checked"],
    "true",
    "typing a note must not clear selected option",
  );

  // Submit sends BOTH selected_option_ids and free_text
  const form1 = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-plsitt-1");
  form1.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(submittedPayloads.length, 1);
  assert.deepEqual(submittedPayloads[0], {
    id: "moq-plsitt-1",
    body: {
      answers: {
        "p-single": {
          selected_option_ids: ["prod"],
          selected_labels: ["Production"],
          free_text: "prod after freeze",
        },
      },
      answer_source: null,
    },
  });
  host.cleanup();

  // --- Test Case 2: multi-choice, allow_free_text: false, draft restored from server ---
  const host2 = makeStatefulReact();
  const fakeClient2 = {
    ...fakeClient,
    async listQuestionsForThread() { return [multiNoFreeRestored]; },
  };
  const render2 = () => {
    host2.reset();
    const t = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient2,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
    });
    host2.flush();
    return t;
  };
  render2();
  await new Promise((r) => setTimeout(r, 15));
  let tree2 = openQuestionRow(render2(), render2, "moq-plsitt-2");
  assert.equal(findOne(tree2, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.value, "restored multi note");
  assert.equal(findOne(tree2, (n) => n.props?.["data-t3-pill-option-id"] === "lint").props["aria-checked"], "true");
  assert.equal(findOne(tree2, (n) => n.props?.["data-t3-pill-option-id"] === "unit").props["aria-checked"], "true");

  // Toggle E2E on -> note preserved, submit sends all three options + note
  findOne(tree2, (n) => n.props?.["data-t3-pill-option-id"] === "e2e").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree2 = render2();
  assert.equal(findOne(tree2, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.value, "restored multi note");
  findOne(tree2, (n) => n.props?.["data-t3-pill-question-id"] === "moq-plsitt-2").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(submittedPayloads[1], {
    id: "moq-plsitt-2",
    body: {
      answers: {
        "p-multi": {
          selected_option_ids: ["lint", "unit", "e2e"],
          selected_labels: ["Lint", "Unit tests", "E2E"],
          free_text: "restored multi note",
        },
      },
      answer_source: null,
    },
  });
  host2.cleanup();

  // --- Test Case 3: single-choice, allow_free_text: true (placeholder + note-only OR option+note) ---
  const host3 = makeStatefulReact();
  const render3 = () => {
    host3.reset();
    const t = NativeBottomPill({
      React: host3.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: [singleWithFree],
      disableLiveUpdates: true,
    });
    host3.flush();
    return t;
  };
  let tree3 = render3();
  tree3 = openQuestionRow(tree3, render3, "moq-plsitt-3");
  const ta3 = findOne(tree3, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.equal(ta3.props.placeholder, "Add a note or custom answer…");
  assert.equal(findOne(tree3, (n) => n.props?.["data-t3-pill-composer"] === "true").props["data-t3-pill-note-mode"], "free-text-or-note");
  ta3.props.onChange({ target: { value: "custom answer alone" } });
  tree3 = render3();
  assert.equal(findOne(tree3, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled, false, "free_text alone allowed when allow_free_text is true");
  // Now also select Canary -> both sent together
  findOne(tree3, (n) => n.props?.["data-t3-pill-option-id"] === "canary").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree3 = render3();
  findOne(tree3, (n) => n.props?.["data-t3-pill-question-id"] === "moq-plsitt-3").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(submittedPayloads[2], {
    id: "moq-plsitt-3",
    body: {
      answers: {
        "p-free": {
          selected_option_ids: ["canary"],
          selected_labels: ["Canary"],
          free_text: "custom answer alone",
        },
      },
      answer_source: null,
    },
  });
  host3.cleanup();
});

test("mo-ehbysv R1: split-pane chatKey scoping opens only the clicked pane pill", () => {
  const hostA = makeStatefulReact();
  const hostB = makeStatefulReact();
  const qA = {
    id: "moq-pane-a",
    status: "open",
    title: "Pane A question",
    chat_key: "hq0:thread-a",
    thread_key: "hq0:thread-a",
    prompts: [{ id: "p-a", question: "Pick A?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const qB = {
    id: "moq-pane-b",
    status: "open",
    title: "Pane B question",
    chat_key: "hq0:thread-b",
    thread_key: "hq0:thread-b",
    prompts: [{ id: "p-b", question: "Pick B?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const renderA = () => {
    hostA.reset();
    const t = NativeBottomPill({
      React: hostA.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-a", threadId: "thread-a", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [qA],
      disableLiveUpdates: true,
    });
    hostA.flush();
    return t;
  };
  const renderB = () => {
    hostB.reset();
    const t = NativeBottomPill({
      React: hostB.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-b", threadId: "thread-b", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [qB],
      disableLiveUpdates: true,
    });
    hostB.flush();
    return t;
  };

  let treeA = renderA();
  let treeB = renderB();
  assert.equal(treeA.props["data-expanded"], "false");
  assert.equal(treeB.props["data-expanded"], "false");
  assert.equal(treeA.props["data-t3-chat-key"], "hq0:thread-a");
  assert.equal(treeB.props["data-t3-chat-key"], "hq0:thread-b");

  requestOpenPillItem({
    kind: "question",
    id: "moq-pane-a",
    chatKey: "hq0:thread-a",
    title: "Pane A question",
  });
  treeA = renderA();
  treeB = renderB();
  assert.equal(treeA.props["data-expanded"], "true");
  assert.equal(treeB.props["data-expanded"], "false", "unrelated split pane pill must stay collapsed");

  hostA.cleanup();
  hostB.cleanup();
});

test("mo-ehbysv R1: moq- approval opens Approvals tab detail view even if event kind is question", () => {
  const host = makeStatefulReact();
  const moqApproval = {
    id: "moq-appr-tab",
    status: "open",
    title: "Approve staging secret",
    chat_key: "hq0:thread-appr",
    thread_key: "hq0:thread-appr",
    approval: {
      action: "grant_secret",
      summary: "Grant staging token",
      options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
    },
    prompts: [],
  };
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-appr", threadId: "thread-appr", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [moqApproval],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  let tree = render();
  requestOpenPillItem({
    kind: "question",
    id: "moq-appr-tab",
    chatKey: "hq0:thread-appr",
    title: "Approve staging secret",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "true");
  const popover = findOne(tree, (n) => n.props?.["data-t3-pill-popover"] === "true");
  assert.ok(popover);
  assert.equal(popover.props["data-t3-pill-active-tab"], "approval");
  host.cleanup();
});

test("mo-064j5y: desktop notification tap opens exact item on Inbox pill regardless of sourceThreadId", () => {
  const host = makeStatefulReact();
  const qInbox = {
    id: "moq-inbox-tap",
    title: "Choose deployment window",
    status: "open",
    prompts: [{ id: "p1", prompt: "When?", options: [{ id: "o1", label: "Now" }] }],
  };
  const fakeClient = {
    async listQuestions() { return [qInbox]; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:inbox-main", threadId: "inbox-main", environmentId: "hq0", scope: "inbox" },
      initialExpanded: false,
      initialQuestions: [qInbox],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  let tree = render();
  requestOpenPillItem({
    questionId: "moq-inbox-tap",
    tab: "questions",
    itemKind: "question",
    sourceThreadId: "other-worker-thread",
    environmentId: "hq1",
    title: "Choose deployment window",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "true");
  const popover = findOne(tree, (n) => n.props?.["data-t3-pill-popover"] === "true");
  assert.ok(popover);
  assert.equal(popover.props["data-t3-pill-active-tab"], "input");
  host.cleanup();
});

test("mo-064j5y: desktop notification tap ignores mismatched sourceThreadId on non-Inbox pill", () => {
  const host = makeStatefulReact();
  const qThread = {
    id: "moq-thread-tap",
    title: "Confirm migration",
    status: "open",
    chat_key: "hq0:thread-a",
    thread_key: "hq0:thread-a",
    prompts: [{ id: "p1", prompt: "Proceed?", options: [{ id: "o1", label: "Yes" }] }],
  };
  const fakeClient = {
    async listQuestions() { return [qThread]; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-a", threadId: "thread-a", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [qThread],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  let tree = render();
  requestOpenPillItem({
    questionId: "moq-thread-tap",
    tab: "questions",
    itemKind: "question",
    sourceThreadId: "thread-b",
    environmentId: "hq0",
    title: "Confirm migration",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "false");
  host.cleanup();
});

test("mo-064j5y (R2-B2): desktop Inbox pill preserves cross-thread deferred tap until questions load", async () => {
  const host = makeStatefulReact();
  let resolveQuestions;
  const qDeferred = {
    id: "moq-deferred-inbox",
    title: "Deferred cross-thread question",
    status: "open",
    chat_key: "hq1:worker-b",
    thread_key: "hq1:worker-b",
    prompts: [{ id: "p1", prompt: "Ship it?", options: [{ id: "o1", label: "Yes" }] }],
  };
  const fakeClient = {
    listQuestions() {
      return new Promise((resolve) => {
        resolveQuestions = resolve;
      });
    },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:inbox-main", threadId: "inbox-main", environmentId: "hq0", scope: "inbox" },
      initialExpanded: false,
      disableLiveUpdates: false,
    });
    host.flush();
    return t;
  };

  let tree = render();
  // Cross-thread tap fires BEFORE questions have loaded.
  requestOpenPillItem({
    questionId: "moq-deferred-inbox",
    chatKey: "hq1:worker-b",
    tab: "questions",
    itemKind: "question",
    sourceThreadId: "worker-b",
    environmentId: "hq1",
    title: "Deferred cross-thread question",
  });
  tree = render();
  assert.equal(tree ? tree.props["data-expanded"] : "false", "false", "must wait silently while questions load");

  // Questions finish loading asynchronously -> Inbox pill MUST open the deferred target.
  resolveQuestions([qDeferred]);
  await new Promise((r) => setTimeout(r, 10));
  tree = render();
  tree = render();
  assert.ok(tree, "Inbox pill must render after deferred question loads");
  assert.equal(tree.props["data-expanded"], "true", "Inbox pill must open deferred cross-thread item after load");
  const popover = findOne(tree, (n) => n.props?.["data-t3-pill-popover"] === "true");
  assert.ok(popover, "popover must be rendered");
  assert.equal(popover.props["data-t3-pill-active-tab"], "input");
  host.cleanup();
});

test("mo-ehbysv R1/R2: current-thread sidebar jump opens item detail, waits for late-mount highlight, and persists highlight across re-renders", () => {
  cancelTranscriptJump();
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  let observerCb = null;
  class FakeMO {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
  }
  const mountedCards = [];
  const fakeCard = {
    _attrs: new Map([
      ["data-t3-transcript-card", "question"],
      ["data-t3-card-id", "moq-curr-jump"],
      ["data-t3-card-status", "Open"],
    ]),
    _classes: new Set(),
    getAttribute(k) { return this._attrs.get(k) ?? null; },
    setAttribute(k, v) { this._attrs.set(k, String(v)); },
    removeAttribute(k) { this._attrs.delete(k); },
    classList: {
      add(c) { fakeCard._classes.add(c); },
      remove(c) { fakeCard._classes.delete(c); },
      contains(c) { return fakeCard._classes.has(c); },
    },
    scrollIntoView(opts) { fakeCard._scrolled = opts; },
  };
  globalThis.MutationObserver = FakeMO;
  globalThis.document = {
    body: {
      querySelectorAll(sel) {
        if (sel === "[data-t3-transcript-card]") return mountedCards;
        return [];
      },
    },
  };
  const host = makeStatefulReact();
  const q = {
    id: "moq-curr-jump",
    status: "open",
    title: "Current thread jump item",
    chat_key: "hq0:thread-curr",
    thread_key: "hq0:thread-curr",
    prompts: [{ id: "p-curr", question: "Proceed?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-curr", threadId: "thread-curr", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [q],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  try {
    let tree = render();
    assert.equal(tree.props["data-expanded"], "false");

    // Trigger jump targeting the CURRENT thread BEFORE its transcript card mounts.
    requestTranscriptJump({
      environmentId: "hq0",
      threadId: "thread-curr",
      chatKey: "hq0:thread-curr",
      kind: "question",
      id: "moq-curr-jump",
      label: "Current thread jump item",
    });

    // Pending jump must NOT be cleared before the target card mounts and receives highlight.
    assert.ok(getPendingTranscriptJump(), "pending jump must remain until late-mounted card is highlighted");

    // Re-rendering the pill (e.g. expanding) must NOT tear down the running jump observer!
    tree = render();
    assert.equal(tree.props["data-expanded"], "true");
    const popover = findOne(tree, (n) => n.props?.["data-t3-pill-popover"] === "true");
    assert.equal(popover.props["data-t3-pill-active-tab"], "input");
    const backBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
    assert.ok(backBtn, "opened detail view must preserve Back-to-list control");

    // Now mount the target card late and fire the MutationObserver callback.
    mountedCards.push(fakeCard);
    assert.equal(typeof observerCb, "function", "jump observer must stay active after pill re-render");
    observerCb();

    assert.equal(fakeCard.getAttribute("data-t3-card-highlighted"), "true");
    assert.equal(fakeCard.classList.contains("t3-transcript-card--highlight"), true);
    assert.deepEqual(fakeCard._scrolled, { behavior: "smooth", block: "start", inline: "nearest" });
    assert.equal(getPendingTranscriptJump(), null, "pending jump must clear AFTER highlight is applied");

    // Subsequent re-renders must NOT clear the active highlight early.
    tree = render();
    assert.equal(fakeCard.getAttribute("data-t3-card-highlighted"), "true");
    assert.equal(fakeCard.classList.contains("t3-transcript-card--highlight"), true);
  } finally {
    host.cleanup();
    cancelTranscriptJump();
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
  }
});

test("mo-ehbysv R3 #1 / mo-v9mt61 R9: null-ID question openPillItem does not expand or open an unrelated list/approval", () => {
  const host = makeStatefulReact();
  const unrelatedApproval = {
    id: "moq-appr-unrelated",
    status: "open",
    title: "Approve unrelated secret",
    chat_key: "hq0:thread-null-id",
    thread_key: "hq0:thread-null-id",
    approval: {
      action: "grant_secret",
      summary: "Unrelated approval",
      options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
    },
    prompts: [],
  };
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-null-id", threadId: "thread-null-id", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [unrelatedApproval],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  let tree = render();
  requestOpenPillItem({
    kind: "question",
    id: null,
    chatKey: "hq0:thread-null-id",
    title: "Collapsed question without ID",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "false", "null-ID question openPillItem must never expand into an unrelated list or approval");
  const backBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.equal(backBtn, null);
  host.cleanup();
});

test("mo-v9mt61: missing or ID-less approval openPillItem does NOT open unrelated Questions list when 0 approvals exist", () => {
  const host = makeStatefulReact();
  const unrelatedQuestion = {
    id: "moq-unrelated-q",
    status: "open",
    title: "Railway · Senior Infrastructure Engineer",
    chat_key: "hq0:thread-no-appr",
    thread_key: "hq0:thread-no-appr",
    prompts: [{ id: "p1", kind: "text", question: "Continue?" }],
  };
  const fakeClient = {
    async listQuestions() { return [unrelatedQuestion]; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-no-appr", threadId: "thread-no-appr", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [unrelatedQuestion],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  let tree = render();
  assert.equal(tree.props["data-expanded"], "false");

  // 1. Missing/expired approval ID with 0 approvals -> must NOT open unrelated Questions list.
  requestOpenPillItem({
    kind: "approval",
    id: "req_expired_missing",
    entryKey: "host:req_expired_missing",
    chatKey: "hq0:thread-no-appr",
    title: "Expired approval",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "false", "missing/expired approval must not expand unrelated Questions list");

  // 2. Null-ID approval with 0 approvals -> must NOT open unrelated Questions list.
  requestOpenPillItem({
    kind: "approval",
    id: null,
    entryKey: null,
    chatKey: "hq0:thread-no-appr",
    title: "Phantom approval",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "false", "ID-less approval must not expand unrelated Questions list");

  host.cleanup();
});

test("mo-v9mt61 R6 #3: answered/stale question openPillItem does NOT open unrelated Questions list", async () => {
  const chatKey = "hq0:thread-r6-stale-q";
  const unrelatedQuestion = {
    id: "moq-unrelated-open-q",
    status: "open",
    title: "Unrelated open question",
    chat_key: chatKey,
    thread_key: chatKey,
    prompts: [{ id: "p1", question: "Unrelated question prompt?", input_type: "text" }],
  };
  const syncClient = {
    async listQuestions() { return [unrelatedQuestion]; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };

  // 1. Loaded state: clicking a missing/answered question ID must NOT expand unrelated Questions list.
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: syncClient,
      context: { chatKey, threadId: "thread-r6-stale-q", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [unrelatedQuestion],
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = render();
  assert.equal(tree.props["data-expanded"], "false");

  requestOpenPillItem({
    kind: "question",
    id: "moq-already-answered",
    entryKey: null,
    chatKey,
    title: "Already answered question",
  });
  tree = render();
  assert.equal(tree.props["data-expanded"], "false", "answered/stale question must not open unrelated Questions list");
  host.cleanup();

  // 2. Async load: clicking a missing/answered question while loading must stay collapsed after load finishes.
  let resolveQuestions;
  const questionsPromise = new Promise((resolve) => { resolveQuestions = resolve; });
  const fakeClient = {
    listQuestionsForThread() { return questionsPromise; },
    listQuestions() { return questionsPromise; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const asyncHost = makeStatefulReact();
  const renderAsync = () => {
    asyncHost.reset();
    const t = NativeBottomPill({
      React: asyncHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey, threadId: "thread-r6-stale-q", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [],
      disableLiveUpdates: false,
    });
    asyncHost.flush();
    return t;
  };

  try {
    renderAsync();
    requestOpenPillItem({
      kind: "question",
      id: "moq-stale-async",
      entryKey: null,
      chatKey,
      title: "Stale async question",
    });
    const whileLoading = renderAsync();
    assert.equal(whileLoading, null, "must stay hidden/collapsed while resolving target question with no items loaded");

    resolveQuestions([unrelatedQuestion]);
    await new Promise((r) => setTimeout(r, 0));
    renderAsync();
    const afterLoad = renderAsync();
    assert.equal(afterLoad.props["data-expanded"], "false", "must stay collapsed when target question is missing/answered after load");
  } finally {
    asyncHost.cleanup();
  }
});

test("mo-v9mt61 R1 #2: async deferred approval open never flashes Questions or unrelated approval list when missing", async () => {
  const runScenario = async ({ loadedItems, targetId, expectOpen, expectedMatch, forbiddenMatch }) => {
    let resolveQuestions;
    const questionsPromise = new Promise((resolve) => { resolveQuestions = resolve; });
    const fakeClient = {
      listQuestionsForThread() { return questionsPromise; },
      listQuestions() { return questionsPromise; },
      async listIssues() { return []; },
      startLiveUpdates() { return () => {}; },
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        context: { chatKey: "hq0:thread-r1-defer", threadId: "thread-r1-defer", environmentId: "hq0", scope: "thread" },
        initialExpanded: false,
        initialQuestions: [],
        disableLiveUpdates: false,
      });
      host.flush();
      return t;
    };

    try {
      render();
      requestOpenPillItem({
        kind: "approval",
        id: targetId,
        entryKey: `momento:${targetId}`,
        chatKey: "hq0:thread-r1-defer",
        title: "Deferred approval",
      });
      const whileLoading = render();
      if (whileLoading) {
        assert.equal(
          whileLoading.props["data-expanded"],
          "false",
          `must NOT expand/flash popover before async load verifies ${targetId}`,
        );
      }

      resolveQuestions(loadedItems);
      await new Promise((r) => setTimeout(r, 0));
      render();
      const afterLoad = render();
      assert.equal(afterLoad.props["data-expanded"], expectOpen ? "true" : "false");
      if (expectOpen && expectedMatch) {
        const text = collectText(afterLoad);
        assert.match(text, expectedMatch);
        if (forbiddenMatch) {
          assert.doesNotMatch(text, forbiddenMatch);
        }
      }
    } finally {
      host.cleanup();
    }
  };

  // Case 1: missing/expired approval, only an unrelated question exists -> stay collapsed.
  await runScenario({
    targetId: "moa-missing-q-only",
    loadedItems: [
      {
        id: "moq-unrelated-q",
        status: "open",
        title: "Unrelated question",
        chat_key: "hq0:thread-r1-defer",
        thread_key: "hq0:thread-r1-defer",
        prompts: [{ id: "p1", kind: "text", question: "Continue?" }],
      },
    ],
    expectOpen: false,
  });

  // Case 2: missing/expired approval, another unrelated approval exists -> stay collapsed.
  await runScenario({
    targetId: "moa-missing-other-appr",
    loadedItems: [
      {
        id: "moq-other-appr",
        status: "open",
        title: "Unrelated approval",
        chat_key: "hq0:thread-r1-defer",
        thread_key: "hq0:thread-r1-defer",
        approval: {
          action: "grant_secret",
          summary: "Do not open this unrelated approval",
          options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
        },
        prompts: [],
      },
    ],
    expectOpen: false,
  });

  // Case 3: exact target approval arrives alongside another approval -> open exact target detail.
  await runScenario({
    targetId: "moq-target-appr",
    loadedItems: [
      {
        id: "moq-other-appr",
        status: "open",
        title: "Unrelated approval",
        chat_key: "hq0:thread-r1-defer",
        thread_key: "hq0:thread-r1-defer",
        approval: {
          action: "grant_secret",
          summary: "Wrong approval summary",
          options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
        },
        prompts: [],
      },
      {
        id: "moq-target-appr",
        status: "open",
        title: "Target approval",
        chat_key: "hq0:thread-r1-defer",
        thread_key: "hq0:thread-r1-defer",
        approval: {
          action: "grant_secret",
          summary: "Exact target approval summary",
          options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
        },
        prompts: [],
      },
    ],
    expectOpen: true,
    expectedMatch: /Exact target approval summary/,
    forbiddenMatch: /Wrong approval summary/,
  });
});

test("mo-v9mt61 R2: missing or expired approval click during loading clears an already-open unrelated approval detail", async () => {
  const chatKey = "hq0:thread-r2-clear";
  const unrelatedApproval = {
    id: "moq-unrelated-open",
    status: "open",
    title: "Unrelated open approval",
    chat_key: chatKey,
    thread_key: chatKey,
    approval: {
      action: "grant_secret",
      summary: "Unrelated already-open approval summary",
      options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
    },
    prompts: [],
  };

  let resolveQuestions;
  const questionsPromise = new Promise((resolve) => { resolveQuestions = resolve; });
  const fakeClient = {
    listQuestionsForThread() { return questionsPromise; },
    listQuestions() { return questionsPromise; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey, threadId: "thread-r2-clear", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [unrelatedApproval],
      disableLiveUpdates: false,
    });
    host.flush();
    return t;
  };

  try {
    render();
    // Precondition: an unrelated approval detail is ALREADY OPEN in the pill while loading.
    requestOpenPillItem({
      kind: "approval",
      id: unrelatedApproval.id,
      entryKey: `momento:${unrelatedApproval.id}`,
      chatKey,
      title: unrelatedApproval.title,
    });
    const initiallyOpen = render();
    assert.equal(initiallyOpen.props["data-expanded"], "true", "precondition: unrelated approval detail must be open");
    assert.match(collectText(initiallyOpen), /Unrelated already-open approval summary/);

    // Click [Open] on a missing/expired approval while questionsPromise is still pending.
    requestOpenPillItem({
      kind: "approval",
      id: "moa-missing-while-open",
      entryKey: "momento:moa-missing-while-open",
      chatKey,
      title: "Missing approval",
    });
    const whileLoading = render();
    assert.equal(whileLoading.props["data-expanded"], "false", "must clear and collapse immediately while loading");
    assert.doesNotMatch(collectText(whileLoading), /Unrelated already-open approval summary/);

    // Resolve load with only the unrelated approval present (target stays missing/expired).
    resolveQuestions([unrelatedApproval]);
    await new Promise((r) => setTimeout(r, 0));
    render();
    const afterLoad = render();
    assert.equal(afterLoad.props["data-expanded"], "false", "must remain collapsed after missing/expired approval resolves");
    assert.doesNotMatch(
      collectText(afterLoad),
      /Unrelated already-open approval summary/,
      "must not leave the unrelated approval detail open after loading completes",
    );
  } finally {
    host.cleanup();
  }
});

test("mo-ehbysv R3 #4: sidebar jump preserves detail selection while pill data loads asynchronously", async () => {
  cancelTranscriptJump();
  let resolveQuestions;
  const questionsPromise = new Promise((resolve) => { resolveQuestions = resolve; });
  const fakeClient = {
    listQuestionsForThread() { return questionsPromise; },
    listQuestions() { return questionsPromise; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-async-load", threadId: "thread-async-load", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [],
      disableLiveUpdates: false,
    });
    host.flush();
    return t;
  };

  try {
    // Initial render starts async refresh; data has NOT arrived yet.
    render();
    // Sidebar jump fires before pill data loads.
    requestOpenPillItem({
      kind: "question",
      id: "moq-async-detail",
      chatKey: "hq0:thread-async-load",
      title: "Async loaded question",
    });
    // Re-render while still loading -> must NOT drop the pending detail selection!
    render();

    // Now pill data arrives with the target question (and another question).
    resolveQuestions([
      {
        id: "moq-other",
        status: "open",
        title: "Other question",
        chat_key: "hq0:thread-async-load",
        thread_key: "hq0:thread-async-load",
        prompts: [{ id: "p-other", question: "Other?", options: [{ id: "a", label: "A" }] }],
      },
      {
        id: "moq-async-detail",
        status: "open",
        title: "Async loaded question",
        chat_key: "hq0:thread-async-load",
        thread_key: "hq0:thread-async-load",
        prompts: [{ id: "p-target", question: "Target?", options: [{ id: "yes", label: "Yes" }] }],
      },
    ]);
    await new Promise((r) => setTimeout(r, 0));
    render();
    const tree = render();
    assert.equal(tree.props["data-expanded"], "true");
    const backBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
    assert.ok(backBtn, "detail view must remain open once async pill data arrives");
    const text = collectText(tree);
    assert.match(text, /Yes/, "must render the targeted question's option");
    assert.doesNotMatch(text, /Other question/, "must not fall back to the other question");
  } finally {
    host.cleanup();
    cancelTranscriptJump();
  }
});

test("mo-ehbysv R3 #6: expired Momento approval in pill updates transcript card badge to Expired", () => {
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  const cardAttrs = new Map([
    ["data-t3-transcript-card", "approval"],
    ["data-t3-card-id", "moq-exp-live"],
    ["data-t3-card-entry-key", "momento:moq-exp-live"],
    ["data-t3-card-status", "Open"],
    ["aria-label", "Approval requested: Expiring key (Open)"],
  ]);
  const badgeEl = { textContent: "Open", className: "t3-transcript-card-status t3-transcript-card-status--open" };
  const titleEl = { textContent: "Approval requested: Expiring key" };
  const fakeCardEl = {
    getAttribute(k) { return cardAttrs.get(k) ?? null; },
    setAttribute(k, v) { cardAttrs.set(k, String(v)); },
    querySelector(sel) {
      if (sel === "[data-t3-card-status-badge]") return badgeEl;
      if (sel === ".t3-transcript-card-title") return titleEl;
      return null;
    },
  };
  globalThis.MutationObserver = undefined;
  globalThis.document = {
    body: {
      querySelectorAll(sel) {
        if (sel === "[data-t3-transcript-card]") return [fakeCardEl];
        return [];
      },
    },
  };

  const host = makeStatefulReact();
  const expiredApproval = {
    id: "moq-exp-live",
    status: "open",
    title: "Expiring key",
    chat_key: "hq0:thread-exp",
    thread_key: "hq0:thread-exp",
    approval: {
      action: "grant_secret",
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      options: [{ id: "approved", label: "Approve" }, { id: "declined", label: "Decline" }],
    },
    prompts: [],
  };
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:thread-exp", threadId: "thread-exp", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [expiredApproval],
      disableLiveUpdates: true,
    });
    host.flush();
    return t;
  };

  try {
    render();
    assert.equal(cardAttrs.get("data-t3-card-status"), "Expired");
    assert.equal(badgeEl.textContent, "Expired");
    assert.equal(cardAttrs.get("aria-label"), "Approval requested: Expiring key (Expired)");
  } finally {
    host.cleanup();
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
  }
});

test("markdown_review R1 fix 1: 40 KiB draft survives pagehide unload handler", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const listeners = new Map();
  const fakeWindow = {
    addEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      listeners.set(name, list.filter((f) => f !== fn));
    },
    getSelection: () => null,
  };
  const fakeDocument = {
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  try {
    const original = "# Big Doc\n\nInitial content.\n";
    const bigEdit = `# Big Doc\n\n${"x".repeat(40 * 1024)}\n`;
    const savedDrafts = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch, opts) => {
        savedDrafts.push({ id, patch, opts });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-40k",
      status: "open",
      title: "Large markdown edit",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-40k",
      prompts: [
        {
          id: "doc",
          prompt: "Review large doc.",
          options: [],
          allow_free_text: true,
          markdown_review: {
            content: original,
            allow_edit: true,
            allow_comments: true,
          },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-40k",
        context: { chatKey: "hq0:t-mdr-40k", threadId: "t-mdr-40k", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    const row = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-40k");
    row.props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick();
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true").props.onChange({ target: { value: bigEdit } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-edit-done"] === "true").props.onClick();
    tree = render();

    // Fire pagehide immediately while the debounced draft save is still pending.
    const pageHideHandlers = listeners.get("pagehide") ?? [];
    assert.ok(pageHideHandlers.length > 0, "pagehide listener registered");
    for (const fn of pageHideHandlers) fn();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(savedDrafts.length >= 1, true, "40 KiB markdown_review draft must be flushed on pagehide");
    assert.equal(savedDrafts[savedDrafts.length - 1].opts.keepalive, true);
    assert.equal(savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.edited_content.length, bigEdit.length);
    host.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R1 fix 2: selecting the second occurrence anchors at its true offset", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const source = "Intro section to confirm totals before shipping. Summary step to confirm totals after review.";
  const firstIdx = source.indexOf("confirm totals");
  const secondIdx = source.indexOf("confirm totals", firstIdx + 1);
  assert.ok(firstIdx >= 0 && secondIdx > firstIdx);

  const textNode = { nodeType: 3, textContent: source };
  const fakeContainer = {
    textContent: source,
    childNodes: [textNode],
    contains: (node) => node === fakeContainer || node === textNode,
  };
  globalThis.document = {
    createRange: () => ({
      startOffset: 0,
      selectNodeContents: () => {},
      setEnd: (_node, off) => {
        globalThis.__lastRangeEnd = off;
      },
      toString: () => source.slice(0, globalThis.__lastRangeEnd),
    }),
  };
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "confirm totals",
      getRangeAt: () => ({
        startContainer: textNode,
        startOffset: secondIdx,
        endContainer: textNode,
        endOffset: secondIdx + "confirm totals".length,
      }),
      removeAllRanges: () => {},
    }),
  };

  try {
    const savedDrafts = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-dup",
      status: "open",
      title: "Duplicate selection test",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-dup",
      prompts: [
        {
          id: "doc",
          prompt: "Select repeated phrase.",
          options: [],
          allow_free_text: true,
          markdown_review: {
            content: source,
            allow_edit: true,
            allow_comments: true,
          },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-dup",
        context: { chatKey: "hq0:t-mdr-dup", threadId: "t-mdr-dup", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-dup").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    const docDiv = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true");
    docDiv.props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();

    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Second occurrence note" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const savedComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(savedComment.quote, "confirm totals");
    assert.equal(savedComment.start_offset, secondIdx, "must anchor at the second occurrence start offset");
    assert.equal(savedComment.end_offset, secondIdx + "confirm totals".length, "must anchor at the second occurrence end offset");
    host.cleanup();
  } finally {
    delete globalThis.__lastRangeEnd;
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R1 fix 3: submitting with overall note auto-commits open unsaved inline comment draft", async () => {
  const original = "# Plan\n\nCheck totals.\n";
  const answerCalls = [];
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => ({ id, status: "open", draft_answers: patch }),
    answerQuestion: async (id, body) => {
      answerCalls.push({ id, body });
      return { status: "answered" };
    },
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const question = {
    id: "moq-mdr-unsaved",
    status: "open",
    title: "Unsaved inline comment test",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-unsaved",
    prompts: [
      {
        id: "doc",
        prompt: "Review doc.",
        options: [],
        allow_free_text: true,
        markdown_review: {
          content: original,
          allow_edit: true,
          allow_comments: true,
        },
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-unsaved",
      context: { chatKey: "hq0:t-mdr-unsaved", threadId: "t-mdr-unsaved", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [question],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-unsaved").props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  // Type an overall note so Submit becomes enabled.
  findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.onChange({ target: { value: "Overall LGTM" } });
  tree = render();

  // Open an inline comment draft and type text WITHOUT clicking Save comment.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-quote-input"] === "true").props.onChange({ target: { value: "Check totals." } });
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Double check tax row" } });
  tree = render();

  // Submit directly; the open inline comment draft must be included.
  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  await form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.equal(answerCalls.length, 1);
  assert.equal(answerCalls[0].body.answers.doc.free_text, "Overall LGTM");
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments.length, 1);
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments[0].quote, "Check totals.");
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments[0].comment, "Double check tax row");
  host.cleanup();
});

test("markdown_review R1 fix 4: comment limit counts Unicode scalar values (emoji surrogate pairs)", () => {
  const commentWithEmoji = `${"a".repeat(3999)}🚀`;
  assert.equal(commentWithEmoji.length, 4001, "UTF-16 length is 4001");
  assert.equal(unicodeCharCount(commentWithEmoji), MAX_MARKDOWN_REVIEW_COMMENT_CHARS, "Unicode scalar count is 4000");
  assert.equal(sliceUnicodeChars(commentWithEmoji, MAX_MARKDOWN_REVIEW_COMMENT_CHARS), commentWithEmoji, "must preserve final emoji");

  const overLimit = `${"a".repeat(3999)}🚀🚀`;
  const clamped = sliceUnicodeChars(overLimit, MAX_MARKDOWN_REVIEW_COMMENT_CHARS);
  assert.equal(unicodeCharCount(clamped), MAX_MARKDOWN_REVIEW_COMMENT_CHARS);
  assert.equal(clamped.endsWith("🚀"), true, "must not split surrogate pair");
});

test("markdown_review R1 fix 5: validates 65,536-byte limit and rejects 65,538-byte edited_content in UI and API client", async () => {
  const original = "# Size check\n";
  const exact65536 = "a".repeat(MAX_MARKDOWN_REVIEW_CONTENT_BYTES);
  const over65538 = "a".repeat(MAX_MARKDOWN_REVIEW_CONTENT_BYTES + 2);
  assert.equal(utf8ByteLength(exact65536), 65536);
  assert.equal(utf8ByteLength(over65538), 65538);

  const question = {
    id: "moq-mdr-size",
    status: "open",
    title: "Size validation test",
    prompts: [
      {
        id: "doc",
        prompt: "Check size limit.",
        options: [],
        allow_free_text: true,
        markdown_review: {
          content: original,
          allow_edit: true,
          allow_comments: true,
        },
      },
    ],
  };

  assert.equal(
    validateQuestionDrafts(question, {
      doc: { selectedOptionIds: [], freeText: "", markdownReview: { editedContent: exact65536, comments: [] } },
    }).valid,
    true,
    "65,536 bytes must pass validation",
  );
  const overRes = validateQuestionDrafts(question, {
    doc: { selectedOptionIds: [], freeText: "", markdownReview: { editedContent: over65538, comments: [] } },
  });
  assert.equal(overRes.valid, false, "65,538 bytes must fail validation");
  assert.match(overRes.error, /65,536/);

  let fetchCalls = 0;
  const apiClient = createMomentoApiClient({
    origin: "https://momento.example.test",
    fetchImpl: async (url) => {
      if (String(url).includes("widget-token") || String(url).includes("/auth/")) {
        return new Response(JSON.stringify({ token: "tok", expires_at: new Date(Date.now() + 300_000).toISOString() }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      fetchCalls += 1;
      return new Response(JSON.stringify({ id: "moq-mdr-size", status: "open" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  await apiClient.saveQuestionDraft("moq-mdr-size", {
    doc: { selected_option_ids: [], selected_labels: [], markdown_review: { edited_content: exact65536 } },
  });
  assert.equal(fetchCalls, 1, "65,536-byte draft passes API client");

  await assert.rejects(
    () => apiClient.saveQuestionDraft("moq-mdr-size", {
      doc: { selected_option_ids: [], selected_labels: [], markdown_review: { edited_content: over65538 } },
    }),
    (err) => err?.code === "MARKDOWN_REVIEW_CONTENT_TOO_LARGE",
  );
  await assert.rejects(
    () => apiClient.answerQuestion("moq-mdr-size", {
      answers: {
        doc: { selected_option_ids: [], selected_labels: [], markdown_review: { edited_content: over65538 } },
      },
    }),
    (err) => err?.code === "MARKDOWN_REVIEW_CONTENT_TOO_LARGE",
  );
  assert.equal(fetchCalls, 1, "oversized payloads must be rejected client-side before fetch");
});

test("markdown_review R1 fix 6: CSS wraps long fenced code lines inside markdown review preview", () => {
  const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/native-bottom-pill.css");
  const css = fs.readFileSync(cssPath, "utf8");
  assert.match(
    css,
    /\.t3-native-bottom-pill\s+\.mo-mdr-doc\s+\.question-markdown\s+pre[\s\S]*?white-space:\s*pre-wrap;[\s\S]*?overflow-wrap:\s*anywhere;[\s\S]*?word-break:\s*break-word;/,
  );
});

test("markdown_review R2 fix 1: 65,536-byte draft drops keepalive (>64 KiB body) and survives unload + reload via storage fallback", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const storageMap = new Map();
  const fakeStorage = {
    get length() {
      return storageMap.size;
    },
    key: (idx) => [...storageMap.keys()][idx] ?? null,
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(String(k), String(v));
    },
    removeItem: (k) => {
      storageMap.delete(String(k));
    },
  };
  const listeners = new Map();
  globalThis.window = {
    sessionStorage: fakeStorage,
    addEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      listeners.set(name, list.filter((f) => f !== fn));
    },
    getSelection: () => null,
  };
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  try {
    // 1. Verify API client never passes keepalive: true when serialized JSON body > 65,536 bytes.
    const exact65536 = "b".repeat(MAX_MARKDOWN_REVIEW_CONTENT_BYTES);
    const seenKeepalives = [];
    const apiClient = createMomentoApiClient({
      origin: "https://momento.example.test",
      fetchImpl: async (url, init) => {
        if (String(url).includes("widget-token") || String(url).includes("/auth/")) {
          return new Response(JSON.stringify({ token: "tok", expires_at: new Date(Date.now() + 300_000).toISOString() }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        seenKeepalives.push({ keepalive: Boolean(init?.keepalive), bytes: utf8ByteLength(String(init?.body ?? "")) });
        return new Response(JSON.stringify({ id: "moq-mdr-64k", status: "open" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await apiClient.saveQuestionDraft(
      "moq-mdr-64k",
      { doc: { selected_option_ids: [], selected_labels: [], markdown_review: { edited_content: exact65536 } } },
      { keepalive: true },
    );
    assert.equal(seenKeepalives.length, 1);
    assert.ok(seenKeepalives[0].bytes > 65536, "serialized JSON envelope exceeds 65,536 bytes");
    assert.equal(seenKeepalives[0].keepalive, false, "must NOT pass keepalive: true when body > 65,536 bytes");

    // 2. Verify NativeBottomPill pagehide writes fallback to sessionStorage and reloads cleanly.
    const original = "# Full 64 KiB Doc\n";
    const unloadCalls = [];
    const question = {
      id: "moq-mdr-64k-reload",
      status: "open",
      title: "64 KiB reload test",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-64k",
      prompts: [
        {
          id: "doc",
          prompt: "Edit full 64 KiB doc.",
          options: [],
          allow_free_text: true,
          markdown_review: {
            content: original,
            allow_edit: true,
            allow_comments: true,
          },
        },
      ],
    };
    const unloadClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch, opts) => {
        unloadCalls.push({ id, patch, opts });
        // Simulate browser aborting non-keepalive fetch during page navigation.
        return new Promise(() => {});
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };

    const host1 = makeStatefulReact();
    const render1 = () => {
      host1.reset();
      const out = NativeBottomPill({
        React: host1.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: unloadClient,
        widgetId: "native-pill-mdr-64k-1",
        context: { chatKey: "hq0:t-mdr-64k", threadId: "t-mdr-64k", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host1.flush();
      return out;
    };

    let tree1 = render1();
    findOne(tree1, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-64k-reload").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree1 = render1();
    findOne(tree1, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick();
    tree1 = render1();
    findOne(tree1, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true").props.onChange({ target: { value: exact65536 } });
    tree1 = render1();
    findOne(tree1, (n) => n.props?.["data-t3-pill-mdr-edit-done"] === "true").props.onClick();
    tree1 = render1();

    for (const fn of listeners.get("pagehide") ?? []) fn();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(unloadCalls.length >= 1, true, "pagehide must still attempt non-keepalive save");
    assert.equal(unloadCalls[unloadCalls.length - 1].opts.keepalive, false, "pagehide must not set keepalive: true for >64 KiB body");
    assert.equal(storageMap.size, 1, "local fallback must be persisted in sessionStorage for >64 KiB unload");
    host1.cleanup();

    // 3. Simulate reload with empty server draft_answers; pill must restore from fallback, flush to server, and clear fallback.
    const reloadSaves = [];
    const reloadClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch, opts) => {
        reloadSaves.push({ id, patch, opts });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const host2 = makeStatefulReact();
    const render2 = () => {
      host2.reset();
      const out = NativeBottomPill({
        React: host2.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: reloadClient,
        widgetId: "native-pill-mdr-64k-2",
        context: { chatKey: "hq0:t-mdr-64k", threadId: "t-mdr-64k", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host2.flush();
      return out;
    };

    let tree2 = render2();
    await new Promise((r) => setTimeout(r, 15));
    tree2 = render2();
    findOne(tree2, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-64k-reload").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree2 = render2();
    findOne(tree2, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick();
    tree2 = render2();
    const restoredEditor = findOne(tree2, (n) => n.props?.["data-t3-pill-mdr-editor"] === "true");
    assert.equal(restoredEditor.props.value.length, exact65536.length, "65,536-byte draft must be restored after reload");
    assert.equal(reloadSaves.length, 1, "restored local fallback must be flushed to server");
    assert.equal(reloadSaves[0].patch.doc.markdown_review.edited_content.length, exact65536.length);
    assert.equal(storageMap.size, 0, "local fallback must be cleared once server save succeeds");
    host2.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R2 fix 2: repeated text after link destination [label](https://example.com/totals) anchors at exact second visible occurrence", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const source = "[see docs](https://example.com/totals)\n\nMonday totals\n\nFriday totals";
  const rendered = "see docs\n\nMonday totals\n\nFriday totals";
  const expectedStart = source.indexOf("Friday totals") + "Friday ".length;
  const expectedEnd = expectedStart + "totals".length;
  const renderedFridayTotalsStart = rendered.indexOf("Friday totals") + "Friday ".length;

  const textNode = { nodeType: 3, textContent: rendered };
  const fakeContainer = {
    textContent: rendered,
    childNodes: [textNode],
    contains: (node) => node === fakeContainer || node === textNode,
  };
  globalThis.document = {
    createRange: () => ({
      selectNodeContents: () => {},
      setEnd: (_node, off) => {
        globalThis.__lastR2RangeEnd = off;
      },
      toString: () => rendered.slice(0, globalThis.__lastR2RangeEnd),
    }),
  };
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "totals",
      getRangeAt: () => ({
        startContainer: textNode,
        startOffset: renderedFridayTotalsStart,
        endContainer: textNode,
        endOffset: renderedFridayTotalsStart + "totals".length,
      }),
      removeAllRanges: () => {},
    }),
  };

  try {
    const savedDrafts = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-link-url",
      status: "open",
      title: "Link destination anchor test",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-link",
      prompts: [
        {
          id: "doc",
          prompt: "Select Friday totals.",
          options: [],
          allow_free_text: true,
          markdown_review: {
            content: source,
            allow_edit: true,
            allow_comments: true,
          },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-link",
        context: { chatKey: "hq0:t-mdr-link", threadId: "t-mdr-link", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-link-url").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Friday note" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const savedComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(savedComment.quote, "totals");
    assert.equal(savedComment.start_offset, expectedStart, "must anchor at Friday's totals, not Monday's");
    assert.equal(savedComment.end_offset, expectedEnd);
    host.cleanup();
  } finally {
    delete globalThis.__lastR2RangeEnd;
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R2 fix 3: context slicing around surrogate-pair emojis never produces unpaired surrogates", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  // Place emoji 🚀 (2 UTF-16 code units) so mdIdx - 120 lands on the low surrogate
  // and end_offset + 120 lands right between the high and low surrogate.
  const preLead = `prefix 🚀${"x".repeat(119)}`;
  const quote = "target phrase";
  const postTail = `${"y".repeat(119)}🚀 suffix`;
  const source = `${preLead}${quote}${postTail}`;
  const quoteStart = source.indexOf(quote);
  // Sanity check that naive slice WOULD split surrogates:
  assert.equal(source.charCodeAt(quoteStart - 120) >= 0xdc00 && source.charCodeAt(quoteStart - 120) <= 0xdfff, true);
  assert.equal(source.charCodeAt(quoteStart + quote.length + 120 - 1) >= 0xd800 && source.charCodeAt(quoteStart + quote.length + 120 - 1) <= 0xdbff, true);

  const textNode = { nodeType: 3, textContent: source };
  const fakeContainer = {
    textContent: source,
    childNodes: [textNode],
    contains: (node) => node === fakeContainer || node === textNode,
  };
  globalThis.document = {
    createRange: () => ({
      selectNodeContents: () => {},
      setEnd: (_node, off) => {
        globalThis.__lastR2SurrEnd = off;
      },
      toString: () => source.slice(0, globalThis.__lastR2SurrEnd),
    }),
  };
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => quote,
      getRangeAt: () => ({
        startContainer: textNode,
        startOffset: quoteStart,
        endContainer: textNode,
        endOffset: quoteStart + quote.length,
      }),
      removeAllRanges: () => {},
    }),
  };

  const hasLoneSurrogate = (s) => {
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) return true;
        i += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  };

  try {
    const savedDrafts = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-surr",
      status: "open",
      title: "Surrogate context test",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-surr",
      prompts: [
        {
          id: "doc",
          prompt: "Select target phrase.",
          options: [],
          allow_free_text: true,
          markdown_review: {
            content: source,
            allow_edit: true,
            allow_comments: true,
          },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-surr",
        context: { chatKey: "hq0:t-mdr-surr", threadId: "t-mdr-surr", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-surr").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Emoji safe" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const savedComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(hasLoneSurrogate(savedComment.prefix), false, "prefix must contain zero unpaired surrogates");
    assert.equal(hasLoneSurrogate(savedComment.suffix), false, "suffix must contain zero unpaired surrogates");
    assert.doesNotMatch(JSON.stringify(savedComment), /\\ud[89a-f][0-9a-f]{2}/i, "serialized JSON must not contain lone surrogate escapes");
    host.cleanup();
  } finally {
    delete globalThis.__lastR2SurrEnd;
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R2 fix 4: 4,001-character comment shows validation error and blocks save/submit without silent truncation", async () => {
  const original = "# Comment length check\n\nBody text.\n";
  const over4001 = "c".repeat(MAX_MARKDOWN_REVIEW_COMMENT_CHARS + 1);
  const exact4000 = `${"c".repeat(MAX_MARKDOWN_REVIEW_COMMENT_CHARS - 1)}🚀`;
  assert.equal(unicodeCharCount(over4001), 4001);
  assert.equal(unicodeCharCount(exact4000), 4000);

  const savedDrafts = [];
  const answerCalls = [];
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => {
      savedDrafts.push({ id, patch });
      return { id, status: "open", draft_answers: patch };
    },
    answerQuestion: async (id, body) => {
      answerCalls.push({ id, body });
      return { status: "answered" };
    },
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const question = {
    id: "moq-mdr-4001",
    status: "open",
    title: "Comment length validation",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-4001",
    prompts: [
      {
        id: "doc",
        prompt: "Review doc.",
        options: [],
        allow_free_text: true,
        markdown_review: {
          content: original,
          allow_edit: true,
          allow_comments: true,
        },
      },
    ],
  };

  // Validate helper & API client guard directly.
  const overValidation = validateQuestionDrafts(question, {
    doc: {
      selectedOptionIds: [],
      freeText: "",
      markdownReview: {
        comments: [{ id: "c-1", quote: "Body text.", comment: over4001 }],
      },
    },
  });
  assert.equal(overValidation.valid, false);
  assert.match(overValidation.error, /4,000/);

  const exactValidation = validateQuestionDrafts(question, {
    doc: {
      selectedOptionIds: [],
      freeText: "",
      markdownReview: {
        comments: [{ id: "c-1", quote: "Body text.", comment: exact4000 }],
      },
    },
  });
  assert.equal(exactValidation.valid, true);

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-4001",
      context: { chatKey: "hq0:t-mdr-4001", threadId: "t-mdr-4001", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [question],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-4001").props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  // Open general comment composer and enter 4,001 characters.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: over4001 } });
  tree = render();

  const errNode = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-error"] === "true");
  assert.ok(errNode, "inline validation error must render for 4,001-char comment");
  assert.match(String(errNode.props.children), /4,000/);

  const saveBtn = findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true");
  assert.equal(saveBtn.props.disabled, true, "Save comment button must be disabled when over 4,000 chars");
  saveBtn.props.onClick();
  tree = render();
  assert.equal(savedDrafts.length, 0, "oversized comment must not be saved or silently truncated");

  // Also test submitting the form directly with the 4,001-char open draft.
  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  await form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.equal(answerCalls.length, 0, "form submit must block 4,001-char comment without silent truncation");
  const formErr = findOne(tree, (n) => n.props?.className === "ast-qerror");
  assert.ok(formErr, "form error must be displayed when blocking oversized comment");
  assert.match(String(formErr.props.children), /4,000/);

  // Shortening to exact 4,000 chars (including emoji) clears the error and submits cleanly.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: exact4000 } });
  tree = render();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-error"] === "true"), null);
  await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.equal(answerCalls.length, 1);
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments[0].comment, exact4000);
  host.cleanup();
});

test("markdown_review R3 fix 1: re-selecting the same passage preserves unsaved comment text; selecting a different passage clears it", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const source = "Monday totals\n\nFriday totals";
  const textNode = { nodeType: 3, textContent: source };
  const fakeContainer = {
    textContent: source,
    childNodes: [textNode],
    contains: (node) => node === fakeContainer || node === textNode,
  };
  let activeQuote = "Friday totals";
  let activeStart = source.indexOf("Friday totals");

  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => activeQuote,
      getRangeAt: () => ({
        startContainer: textNode,
        startOffset: activeStart,
        endContainer: textNode,
        endOffset: activeStart + activeQuote.length,
      }),
      removeAllRanges: () => {},
    }),
  };

  try {
    const answerCalls = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => ({ id, status: "open", draft_answers: patch }),
      answerQuestion: async (id, body) => {
        answerCalls.push({ id, body });
        return { status: "answered" };
      },
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-r3-reselect",
      status: "open",
      title: "Re-select preservation",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-r3-1",
      prompts: [
        {
          id: "doc",
          prompt: "Review doc.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: source, allow_edit: true, allow_comments: true },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-r3-1",
        context: { chatKey: "hq0:t-mdr-r3-1", threadId: "t-mdr-r3-1", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r3-reselect").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();

    // Select Friday totals and type an unsaved comment.
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Verify Friday numbers" } });
    tree = render();

    // Trigger selection capture again on the exact same passage.
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.value,
      "Verify Friday numbers",
      "re-selecting the same passage must preserve the unsaved comment text",
    );

    // Selecting a different passage clears the previous unsaved comment.
    activeQuote = "Monday totals";
    activeStart = source.indexOf("Monday totals");
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.value,
      "",
      "selecting a different passage should reset the comment composer input",
    );

    // Re-type on Monday totals, re-select Monday totals, and submit directly.
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Check Monday too" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    assert.equal(answerCalls.length, 1);
    assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments.length, 1);
    assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments[0].comment, "Check Monday too");
    host.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R3 fix 2: formatted api/v1 on Friday never anchors inside an earlier link or image URL", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  // Formatted `**api**/v1` does not appear literally in raw markdown outside the earlier link URL.
  const source = "[see reference](https://example.com/api/v1)\n\n![badge](https://img.example.com/api/v1.png)\n\nFriday **api**/v1";
  const rendered = "see reference\n\n\n\nFriday api/v1";
  const renderedApiStart = rendered.indexOf("Friday api/v1") + "Friday ".length;
  const linkUrlApiStart = source.indexOf("https://example.com/api/v1") + "https://example.com/".length;
  assert.equal(linkUrlApiStart, 36);

  const textNode = { nodeType: 3, textContent: rendered };
  const fakeContainer = {
    textContent: rendered,
    childNodes: [textNode],
    contains: (node) => node === fakeContainer || node === textNode,
  };
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "api/v1",
      getRangeAt: () => ({
        startContainer: textNode,
        startOffset: renderedApiStart,
        endContainer: textNode,
        endOffset: renderedApiStart + "api/v1".length,
      }),
      removeAllRanges: () => {},
    }),
  };

  try {
    const savedDrafts = [];
    const answerCalls = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async (id, body) => {
        answerCalls.push({ id, body });
        return { status: "answered" };
      },
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-r3-url-anchor",
      status: "open",
      title: "Formatted api/v1 anchor test",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-r3-2",
      prompts: [
        {
          id: "doc",
          prompt: "Select Friday api/v1.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: source, allow_edit: true, allow_comments: true },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-r3-2",
        context: { chatKey: "hq0:t-mdr-r3-2", threadId: "t-mdr-r3-2", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r3-url-anchor").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Check endpoint" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const draftComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(draftComment.quote, "api/v1");
    assert.equal(draftComment.start_offset, undefined, "PUT draft must never anchor inside hidden link/image URL");
    assert.equal(draftComment.end_offset, undefined);
    assert.match(draftComment.prefix, /Friday $/);

    await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    const postComment = answerCalls[0].body.answers.doc.markdown_review.comments[0];
    assert.equal(postComment.start_offset, undefined, "POST answer must never anchor inside hidden link/image URL");
    assert.equal(postComment.end_offset, undefined);
    host.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R3 fix 3: preceding ```json fence and rendered code header do not shift Friday json anchor to Monday", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const source = "```json\n{\"env\": \"prod\"}\n```\n\nMonday uses json for config.\n\nFriday uses json for logs.";
  const expectedStart = source.indexOf("Friday uses json") + "Friday uses ".length;
  const expectedEnd = expectedStart + "json".length;

  // Build a realistic DOM tree mirroring renderQuestionMarkdown's .qm-code-header chrome.
  const langTextNode = { nodeType: 3, textContent: "json" };
  const copyTextNode = { nodeType: 3, textContent: "Copy" };
  const codeHeader = {
    nodeType: 1,
    className: "qm-code-header",
    getAttribute: (name) => (name === "data-t3-pill-md-chrome" ? "true" : null),
    childNodes: [
      { nodeType: 1, className: "qm-code-lang", childNodes: [langTextNode] },
      { nodeType: 1, className: "qm-code-copy", childNodes: [copyTextNode] },
    ],
  };
  langTextNode.parentNode = codeHeader.childNodes[0];
  codeHeader.childNodes[0].parentNode = codeHeader;
  copyTextNode.parentNode = codeHeader.childNodes[1];
  codeHeader.childNodes[1].parentNode = codeHeader;

  const codeBodyTextNode = { nodeType: 3, textContent: "{\"env\": \"prod\"}" };
  const codeBlock = {
    nodeType: 1,
    className: "qm-code-block",
    childNodes: [
      codeHeader,
      { nodeType: 1, className: "", childNodes: [codeBodyTextNode] },
    ],
  };
  codeHeader.parentNode = codeBlock;
  codeBodyTextNode.parentNode = codeBlock.childNodes[1];
  codeBlock.childNodes[1].parentNode = codeBlock;

  const mondayTextNode = { nodeType: 3, textContent: "Monday uses json for config." };
  const fridayTextNode = { nodeType: 3, textContent: "Friday uses json for logs." };
  const fakeContainer = {
    nodeType: 1,
    textContent: "jsonCopy{\"env\": \"prod\"}Monday uses json for config.Friday uses json for logs.",
    childNodes: [codeBlock, mondayTextNode, fridayTextNode],
    contains: (node) => node === fakeContainer || node === fridayTextNode || node === mondayTextNode || node === codeBodyTextNode || node === langTextNode,
  };
  codeBlock.parentNode = fakeContainer;
  mondayTextNode.parentNode = fakeContainer;
  fridayTextNode.parentNode = fakeContainer;

  const fridayJsonOffset = fridayTextNode.textContent.indexOf("json");
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "json",
      getRangeAt: () => ({
        startContainer: fridayTextNode,
        startOffset: fridayJsonOffset,
        endContainer: fridayTextNode,
        endOffset: fridayJsonOffset + "json".length,
      }),
      removeAllRanges: () => {},
    }),
  };

  try {
    const savedDrafts = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-r3-fence-json",
      status: "open",
      title: "Code fence info-string anchor test",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-r3-3",
      prompts: [
        {
          id: "doc",
          prompt: "Select Friday json.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: source, allow_edit: true, allow_comments: true },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-r3-3",
        context: { chatKey: "hq0:t-mdr-r3-3", threadId: "t-mdr-r3-3", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r3-fence-json").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Use NDJSON on Friday" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const savedComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(savedComment.quote, "json");
    assert.equal(savedComment.start_offset, expectedStart, "must anchor at Friday's json, not Monday's");
    assert.equal(savedComment.end_offset, expectedEnd);
    host.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R3 fix 4: valid pending comment alone enables Submit; oversized pending comment keeps Submit disabled", async () => {
  const answerCalls = [];
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => ({ id, status: "open", draft_answers: patch }),
    answerQuestion: async (id, body) => {
      answerCalls.push({ id, body });
      return { status: "answered" };
    },
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const question = {
    id: "moq-mdr-r3-pending-submit",
    status: "open",
    title: "Pending comment enables submit",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-r3-4",
    prompts: [
      {
        id: "doc",
        prompt: "Review doc.",
        options: [],
        allow_free_text: true,
        markdown_review: { content: "# Plan\n\nShip Friday.", allow_edit: true, allow_comments: true },
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-r3-4",
      context: { chatKey: "hq0:t-mdr-r3-4", threadId: "t-mdr-r3-4", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [question],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r3-pending-submit").props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  // Initially Submit is disabled (no saved comment, no edit, no overall note).
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled, true);

  // Open general comment composer and type an oversized (4,001-char) comment -> Submit stays disabled.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({
    target: { value: "x".repeat(MAX_MARKDOWN_REVIEW_COMMENT_CHARS + 1) },
  });
  tree = render();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled, true);

  // Type a valid pending comment without clicking Save -> Submit must be enabled.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({
    target: { value: "Move release to Monday" },
  });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled,
    false,
    "valid pending comment alone must enable Submit button",
  );

  // Submitting auto-commits and sends the pending comment.
  await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.equal(answerCalls.length, 1);
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments.length, 1);
  assert.equal(answerCalls[0].body.answers.doc.markdown_review.comments[0].comment, "Move release to Monday");
  host.cleanup();
});

test("markdown_review R3 fix 5: 4,001-char submission warning clears when comment is shortened or composer is cancelled", async () => {
  const over4001 = "z".repeat(MAX_MARKDOWN_REVIEW_COMMENT_CHARS + 1);
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => ({ id, status: "open", draft_answers: patch }),
    answerQuestion: async () => ({ status: "answered" }),
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const question = {
    id: "moq-mdr-r3-clear-err",
    status: "open",
    title: "Clear 4001 submission warning",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-r3-5",
    prompts: [
      {
        id: "doc",
        prompt: "Review doc.",
        options: [],
        allow_free_text: true,
        markdown_review: { content: "# Notes\n\nBody.", allow_edit: true, allow_comments: true },
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-r3-5",
      context: { chatKey: "hq0:t-mdr-r3-5", threadId: "t-mdr-r3-5", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [question],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r3-clear-err").props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  // Case A: Trigger 4,001-char submission error, then shorten into valid range -> .ast-qerror clears.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: over4001 } });
  tree = render();
  await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.ok(findOne(tree, (n) => n.props?.className === "ast-qerror"), "submission warning should appear");

  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Short valid comment" } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.className === "ast-qerror"),
    null,
    "submission warning must clear when comment is shortened into valid range",
  );

  // Case B: Trigger 4,001-char submission error again, then cancel composer -> .ast-qerror clears.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: over4001 } });
  tree = render();
  await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.ok(findOne(tree, (n) => n.props?.className === "ast-qerror"), "submission warning should appear again");

  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-cancel"] === "true").props.onClick();
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.className === "ast-qerror"),
    null,
    "submission warning must clear when comment composer is cancelled",
  );
  host.cleanup();
});

test("markdown_review R4 fix 1: image and link quoted titles containing '(' still mask destination URLs and omit unproven offsets", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  const cases = [
    {
      name: "imageTitle",
      source: '![badge](https://img.example.invalid/api/v1.png "Badge (preview")\n\nFriday **api**/v1',
      rendered: "\n\nFriday api/v1",
    },
    {
      name: "linkTitle",
      source: '[link](https://example.invalid/api/v1 "Title (preview")\n\nFriday **api**/v1',
      rendered: "link\n\nFriday api/v1",
    },
  ];

  try {
    for (const tc of cases) {
      const renderedApiStart = tc.rendered.indexOf("Friday api/v1") + "Friday ".length;
      const textNode = { nodeType: 3, textContent: tc.rendered };
      const fakeContainer = {
        textContent: tc.rendered,
        childNodes: [textNode],
        contains: (node) => node === fakeContainer || node === textNode,
      };
      globalThis.window = {
        getSelection: () => ({
          isCollapsed: false,
          rangeCount: 1,
          toString: () => "api/v1",
          getRangeAt: () => ({
            startContainer: textNode,
            startOffset: renderedApiStart,
            endContainer: textNode,
            endOffset: renderedApiStart + "api/v1".length,
          }),
          removeAllRanges: () => {},
        }),
      };

      const savedDrafts = [];
      const answerCalls = [];
      const fakeClient = {
        listQuestions: async () => [],
        saveQuestionDraft: async (id, patch) => {
          savedDrafts.push({ id, patch });
          return { id, status: "open", draft_answers: patch };
        },
        answerQuestion: async (id, body) => {
          answerCalls.push({ id, body });
          return { status: "answered" };
        },
        dismissQuestion: async () => ({ status: "dismissed" }),
        openStream: () => () => {},
        getToken: async () => "tok",
        resetBackoff: () => {},
      };
      const question = {
        id: `moq-mdr-r4-${tc.name}`,
        status: "open",
        title: `Quoted title paren ${tc.name}`,
        project: "ThomasMcFarlane/t3-infinity",
        thread_id: `t-mdr-r4-${tc.name}`,
        prompts: [
          {
            id: "doc",
            prompt: "Review doc.",
            options: [],
            allow_free_text: true,
            markdown_review: { content: tc.source, allow_edit: true, allow_comments: true },
          },
        ],
      };

      const host = makeStatefulReact();
      const render = () => {
        host.reset();
        const out = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.example.test",
          apiClient: fakeClient,
          widgetId: `native-pill-mdr-r4-${tc.name}`,
          context: { chatKey: `hq0:t-mdr-r4-${tc.name}`, threadId: `t-mdr-r4-${tc.name}`, environmentId: "hq0", scope: "inbox" },
          initialExpanded: true,
          initialTab: "question",
          initialQuestions: [question],
          disableLiveUpdates: true,
        });
        host.flush();
        return out;
      };

      let tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id).props.onClick({ stopPropagation() {}, preventDefault() {} });
      tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
      tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Friday note" } });
      tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
      tree = render();
      await new Promise((r) => setTimeout(r, 10));

      const draftComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
      assert.equal(draftComment.quote, "api/v1", `${tc.name}: PUT quote`);
      assert.equal(draftComment.start_offset, undefined, `${tc.name}: PUT must omit unproven start_offset inside URL`);
      assert.equal(draftComment.end_offset, undefined, `${tc.name}: PUT must omit unproven end_offset inside URL`);
      assert.match(draftComment.prefix, /Friday $/, `${tc.name}: PUT must preserve rendered prefix`);

      await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
      const postComment = answerCalls[0].body.answers.doc.markdown_review.comments[0];
      assert.equal(postComment.quote, "api/v1", `${tc.name}: POST quote`);
      assert.equal(postComment.start_offset, undefined, `${tc.name}: POST must omit unproven start_offset inside URL`);
      assert.equal(postComment.end_offset, undefined, `${tc.name}: POST must omit unproven end_offset inside URL`);
      assert.match(postComment.prefix, /Friday $/, `${tc.name}: POST must preserve rendered prefix`);
      host.cleanup();
    }
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R4 fix 2: selecting Monday api/v1 then Friday **api**/v1 resets composer and omits Monday offsets", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const source = "Intro section.\n\nMonday api/v1 rollout.\n\nFriday **api**/v1 cutover.";
  const rendered = "Intro section.\n\nMonday api/v1 rollout.\n\nFriday api/v1 cutover.";
  const mondayStart = rendered.indexOf("Monday api/v1") + "Monday ".length;
  const fridayStart = rendered.indexOf("Friday api/v1") + "Friday ".length;

  const textNode = { nodeType: 3, textContent: rendered };
  const fakeContainer = {
    textContent: rendered,
    childNodes: [textNode],
    contains: (node) => node === fakeContainer || node === textNode,
  };
  let activeStart = mondayStart;
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "api/v1",
      getRangeAt: () => ({
        startContainer: textNode,
        startOffset: activeStart,
        endContainer: textNode,
        endOffset: activeStart + "api/v1".length,
      }),
      removeAllRanges: () => {},
    }),
  };

  try {
    const savedDrafts = [];
    const answerCalls = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async (id, body) => {
        answerCalls.push({ id, body });
        return { status: "answered" };
      },
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-r4-mixed",
      status: "open",
      title: "Mixed plain and formatted api/v1",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-r4-mixed",
      prompts: [
        {
          id: "doc",
          prompt: "Review doc.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: source, allow_edit: true, allow_comments: true },
        },
      ],
    };

    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-r4-mixed",
        context: { chatKey: "hq0:t-mdr-r4-mixed", threadId: "t-mdr-r4-mixed", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };

    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r4-mixed").props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();

    // Select plain Monday api/v1 and type an unsaved note.
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Monday unsaved note" } });
    tree = render();

    // Now select formatted Friday **api**/v1 -> composer must reset because it is a distinct rendered selection.
    activeStart = fridayStart;
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    assert.equal(
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.value,
      "",
      "selecting Friday **api**/v1 after Monday api/v1 must reset composer input",
    );

    // Save Friday note and submit; neither PUT nor POST may reuse Monday's offsets.
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Friday cutover note" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const draftComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(draftComment.quote, "api/v1");
    assert.equal(draftComment.comment, "Friday cutover note");
    assert.equal(draftComment.start_offset, undefined, "PUT must not fall back to Monday offsets");
    assert.equal(draftComment.end_offset, undefined, "PUT must not fall back to Monday offsets");
    assert.match(draftComment.prefix, /Friday $/);
    assert.match(draftComment.suffix, /^ cutover\./);

    await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    const postComment = answerCalls[0].body.answers.doc.markdown_review.comments[0];
    assert.equal(postComment.start_offset, undefined, "POST must not fall back to Monday offsets");
    assert.equal(postComment.end_offset, undefined, "POST must not fall back to Monday offsets");
    assert.match(postComment.prefix, /Friday $/);
    assert.match(postComment.suffix, /^ cutover\./);
    host.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R4 fix 3: 4,001-char new or edited comment disables Next and Submit even with overall note or saved comment", async () => {
  const over4001 = "x".repeat(MAX_MARKDOWN_REVIEW_COMMENT_CHARS + 1);
  const exact4000 = "x".repeat(MAX_MARKDOWN_REVIEW_COMMENT_CHARS);
  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async (id, patch) => ({ id, status: "open", draft_answers: patch }),
    answerQuestion: async () => ({ status: "answered" }),
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };

  // Multi-prompt question to verify BOTH Next (prompt 1) and Submit (single-prompt & final step).
  const multiQuestion = {
    id: "moq-mdr-r4-multi-4001",
    status: "open",
    title: "Multi-prompt 4001 gating",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-r4-4001",
    prompts: [
      {
        id: "doc1",
        prompt: "Review doc 1.",
        options: [],
        allow_free_text: true,
        markdown_review: { content: "# Doc 1\n\nBody 1.", allow_edit: true, allow_comments: true },
      },
      {
        id: "doc2",
        prompt: "Review doc 2.",
        options: [],
        allow_free_text: true,
        markdown_review: { content: "# Doc 2\n\nBody 2.", allow_edit: true, allow_comments: true },
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-r4-4001",
      context: { chatKey: "hq0:t-mdr-r4-4001", threadId: "t-mdr-r4-4001", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [multiQuestion],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r4-multi-4001").props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  // Add an overall note on prompt 1 so prompt 1 already has valid draft content -> Next is enabled.
  findOne(tree, (n) => n.type === "textarea" && String(n.props?.placeholder ?? "").includes("Overall review note")).props.onChange({ target: { value: "Overall note present" } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step").props.disabled,
    false,
    "Next should be enabled with valid overall note",
  );

  // Type a 4,001-char new pending comment on prompt 1 -> Next must be disabled despite the overall note.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: over4001 } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step").props.disabled,
    true,
    "Next must be disabled when new pending comment exceeds 4,000 chars even with overall note",
  );

  // Shorten to 4,000 chars and save the comment -> Next re-enables.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: exact4000 } });
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step").props.disabled,
    false,
    "Next should re-enable once comment is valid and saved",
  );

  // Edit the saved comment to 4,001 chars -> Next must be disabled despite overall note + saved comment.
  const editBtn = findOne(tree, (n) => Boolean(n.props?.["data-t3-pill-mdr-comment-edit"]));
  const savedCommentId = editBtn.props["data-t3-pill-mdr-comment-edit"];
  editBtn.props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-edit-input"] === savedCommentId).props.onChange({ target: { value: over4001 } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step").props.disabled,
    true,
    "Next must be disabled when edited comment exceeds 4,000 chars even with overall note and saved comment",
  );

  // Restore edited comment to valid text and advance to prompt 2.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-edit-input"] === savedCommentId).props.onChange({ target: { value: "Valid edited comment" } });
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-edit-save"] === savedCommentId).props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step").props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  // On prompt 2 (last step), add an overall note -> Submit is enabled.
  findOne(tree, (n) => n.type === "textarea" && String(n.props?.placeholder ?? "").includes("Overall review note")).props.onChange({ target: { value: "Prompt 2 note" } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled,
    false,
    "Submit should be enabled when both prompts have valid content",
  );

  // Type a 4,001-char new comment on prompt 2 -> Submit must be disabled despite overall note.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: over4001 } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled,
    true,
    "Submit must be disabled when new pending comment exceeds 4,000 chars even with overall note",
  );

  // Save a valid comment on prompt 2, then edit it to 4,001 chars -> Submit must be disabled.
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Prompt 2 saved" } });
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled,
    false,
    "Submit should re-enable after saving valid comment",
  );

  const editBtn2 = findOne(tree, (n) => Boolean(n.props?.["data-t3-pill-mdr-comment-edit"]));
  const savedCommentId2 = editBtn2.props["data-t3-pill-mdr-comment-edit"];
  editBtn2.props.onClick();
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-edit-input"] === savedCommentId2).props.onChange({ target: { value: over4001 } });
  tree = render();
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit").props.disabled,
    true,
    "Submit must be disabled when edited comment exceeds 4,000 chars even with overall note and saved comment",
  );
  host.cleanup();
});

test("mo-c00mpg R2-1: automatic/project scope with thread context fetches unfiltered questions so project:null lineage approvals surface", async () => {
  const host = makeStatefulReact();
  const listQuestionsCalls = [];
  const orchId = "mcp:launch:borderbreak-orch";
  const childId = "thread:delegated-task:bb-worker";
  const nullProjectApproval = {
    id: "moq-broker-appr-1",
    title: "Allow pod memory raise",
    status: "open",
    project: null,
    approval: {
      title: "Allow pod memory raise",
      action: "resource_raise",
      subject: {
        thread: childId,
        lineage: [`hq0:${orchId}`],
      },
    },
  };
  const unrelatedNullProjectApproval = {
    id: "moq-other-broker-appr",
    title: "Unrelated approval",
    status: "open",
    project: null,
    approval: {
      title: "Unrelated approval",
      action: "resource_raise",
      subject: {
        thread: "thread:delegated-task:other-worker",
        lineage: ["hq0:mcp:launch:other-orch"],
      },
    },
  };
  const allServerQuestions = [nullProjectApproval, unrelatedNullProjectApproval];

  const fakeClient = {
    async listQuestions(params = {}) {
      listQuestionsCalls.push(params);
      // Simulate real Momento API behavior: passing a `project` filter drops `project: null` rows!
      if (params.project) {
        return allServerQuestions.filter((q) => q.project === params.project);
      }
      return allServerQuestions;
    },
    async loadPinnedFeedData() {
      return {
        project: "PsychoZone/Borderbreak",
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [],
        waitingTasks: [],
        treeThreadKeys: [],
        activeTreeIssueIds: [],
      };
    },
    startLiveUpdates() { return () => {}; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: {
        scope: "project",
        projectKey: "PsychoZone/Borderbreak",
        chatKey: `hq0:${orchId}`,
        threadId: orchId,
        environmentId: "hq0",
      },
      initialExpanded: true,
      initialTab: "approvals",
      disableLiveUpdates: false,
    });
    host.flush();
    return tree;
  };

  let tree = render();
  await new Promise((r) => setTimeout(r, 10));
  tree = render();

  assert.ok(listQuestionsCalls.length >= 1, "listQuestions must be called");
  assert.equal(listQuestionsCalls[0].project, null, "project scope with thread context must omit server-side project filter so project:null approvals reach lineage matching");

  const approvalRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-broker-appr-1");
  assert.ok(approvalRow, "project:null approval matching approval.subject.lineage must surface in automatic/project scope");
  const unrelatedRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-other-broker-appr");
  assert.equal(unrelatedRow, null, "unrelated project:null approval must stay filtered out");

  host.cleanup();
});

test("mo-c00mpg R2-4b: updating thread-chain keys causes subsequent refreshes to use the latest keys", async () => {
  const host = makeStatefulReact();
  const pinnedFeedCalls = [];
  let triggerLiveRefresh = null;

  const fakeClient = {
    async listQuestionsForThread() { return []; },
    async listQuestions() { return []; },
    async loadPinnedFeedData(params) {
      pinnedFeedCalls.push(params);
      return {
        project: "Org/Repo",
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [],
        waitingTasks: [],
        treeThreadKeys: [],
        activeTreeIssueIds: [],
      };
    },
    startLiveUpdates({ onRefresh }) {
      triggerLiveRefresh = onRefresh;
      return () => {};
    },
  };

  let currentContext = {
    scope: "thread",
    projectKey: "Org/Repo",
    chatKey: "hq0:mcp:launch:root",
    threadId: "mcp:launch:root",
    environmentId: "hq0",
    threadChainKeys: ["hq0:child-1"],
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: currentContext,
      disableLiveUpdates: false,
    });
    host.flush();
    return tree;
  };

  render();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pinnedFeedCalls.length, 1);
  assert.deepEqual(pinnedFeedCalls[0].subtaskThreadKeys, ["hq0:child-1"]);

  // Update context with newly discovered sibling/descendant/ancestor keys
  currentContext = {
    ...currentContext,
    threadChainKeys: ["hq0:child-1", "hq0:child-2"],
    ancestorThreadKeys: ["hq0:grandparent-0"],
    siblingThreadKeys: ["hq0:sibling-3"],
  };
  render();
  await new Promise((r) => setTimeout(r, 10));

  // Trigger a live refresh and verify it carries the updated thread-chain keys (not stale ["hq0:child-1"])
  assert.equal(typeof triggerLiveRefresh, "function");
  triggerLiveRefresh();
  await new Promise((r) => setTimeout(r, 10));

  const latestCall = pinnedFeedCalls[pinnedFeedCalls.length - 1];
  assert.deepEqual(
    [...latestCall.subtaskThreadKeys].sort(),
    ["hq0:child-1", "hq0:child-2", "hq0:grandparent-0", "hq0:sibling-3"],
  );
  host.cleanup();
});

test("markdown_review R5 fix: selecting formatted Friday **api**/v1 never maps to later Sunday or Monday plain api/v1", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  const cases = [
    {
      name: "triple-monday-friday-sunday",
      source: "Monday api/v1 is deferred.\n\nFriday **api**/v1 is scheduled.\n\nSunday api/v1 is cancelled.",
      rendered: "Monday api/v1 is deferred.Friday api/v1 is scheduled.Sunday api/v1 is cancelled.",
      expectedSuffix: /^ is scheduled\./,
      forbiddenContext: /Sunday/,
    },
    {
      name: "reversed-friday-monday",
      source: "Friday **api**/v1 is scheduled.\n\nMonday api/v1 is deferred.",
      rendered: "Friday api/v1 is scheduled.Monday api/v1 is deferred.",
      expectedSuffix: /^ is scheduled\./,
      forbiddenContext: /Monday/,
    },
  ];

  try {
    for (const tc of cases) {
      const fridayStart = tc.rendered.indexOf("Friday api/v1") + "Friday ".length;
      const textNode = { nodeType: 3, textContent: tc.rendered };
      const fakeContainer = {
        textContent: tc.rendered,
        childNodes: [textNode],
        contains: (node) => node === fakeContainer || node === textNode,
      };
      globalThis.window = {
        getSelection: () => ({
          isCollapsed: false,
          rangeCount: 1,
          toString: () => "api/v1",
          getRangeAt: () => ({
            startContainer: textNode,
            startOffset: fridayStart,
            endContainer: textNode,
            endOffset: fridayStart + "api/v1".length,
          }),
          removeAllRanges: () => {},
        }),
      };

      const savedDrafts = [];
      const answerCalls = [];
      const fakeClient = {
        listQuestions: async () => [],
        saveQuestionDraft: async (id, patch) => {
          savedDrafts.push({ id, patch });
          return { id, status: "open", draft_answers: patch };
        },
        answerQuestion: async (id, body) => {
          answerCalls.push({ id, body });
          return { status: "answered" };
        },
        dismissQuestion: async () => ({ status: "dismissed" }),
        openStream: () => () => {},
        getToken: async () => "tok",
        resetBackoff: () => {},
      };
      const question = {
        id: `moq-mdr-r5-${tc.name}`,
        status: "open",
        title: `R5 selection anchor ${tc.name}`,
        project: "ThomasMcFarlane/t3-infinity",
        thread_id: `t-mdr-r5-${tc.name}`,
        prompts: [
          {
            id: "doc",
            prompt: "Review doc.",
            options: [],
            allow_free_text: true,
            markdown_review: { content: tc.source, allow_edit: true, allow_comments: true },
          },
        ],
      };

      const host = makeStatefulReact();
      const render = () => {
        host.reset();
        const out = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.example.test",
          apiClient: fakeClient,
          widgetId: `native-pill-mdr-r5-${tc.name}`,
          context: { chatKey: `hq0:t-mdr-r5-${tc.name}`, threadId: `t-mdr-r5-${tc.name}`, environmentId: "hq0", scope: "inbox" },
          initialExpanded: true,
          initialTab: "question",
          initialQuestions: [question],
          disableLiveUpdates: true,
        });
        host.flush();
        return out;
      };

      let tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id).props.onClick({ stopPropagation() {}, preventDefault() {} });
      tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
      tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Friday note" } });
      tree = render();
      findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
      tree = render();
      await new Promise((r) => setTimeout(r, 10));

      const draftComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
      assert.equal(draftComment.quote, "api/v1", `${tc.name}: PUT quote`);
      assert.equal(draftComment.start_offset, undefined, `${tc.name}: PUT must omit unproven start_offset`);
      assert.equal(draftComment.end_offset, undefined, `${tc.name}: PUT must omit unproven end_offset`);
      assert.match(draftComment.prefix, /Friday $/, `${tc.name}: PUT must preserve Friday rendered prefix`);
      assert.doesNotMatch(draftComment.prefix, tc.forbiddenContext, `${tc.name}: PUT prefix must not end in later plain occurrence`);
      assert.match(draftComment.suffix, tc.expectedSuffix, `${tc.name}: PUT must preserve Friday rendered suffix`);

      await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
      const postComment = answerCalls[0].body.answers.doc.markdown_review.comments[0];
      assert.equal(postComment.quote, "api/v1", `${tc.name}: POST quote`);
      assert.equal(postComment.start_offset, undefined, `${tc.name}: POST must omit unproven start_offset`);
      assert.equal(postComment.end_offset, undefined, `${tc.name}: POST must omit unproven end_offset`);
      assert.match(postComment.prefix, /Friday $/, `${tc.name}: POST must preserve Friday rendered prefix`);
      assert.doesNotMatch(postComment.prefix, tc.forbiddenContext, `${tc.name}: POST prefix must not end in later plain occurrence`);
      assert.match(postComment.suffix, tc.expectedSuffix, `${tc.name}: POST must preserve Friday rendered suffix`);
      host.cleanup();
    }

    // Also verify selecting plain Sunday api/v1 after formatted Friday **api**/v1 still anchors to Sunday's exact raw offset.
    const tripleSource = "Monday api/v1 is deferred.\n\nFriday **api**/v1 is scheduled.\n\nSunday api/v1 is cancelled.";
    const tripleRendered = "Monday api/v1 is deferred.Friday api/v1 is scheduled.Sunday api/v1 is cancelled.";
    const sundayRenderedStart = tripleRendered.indexOf("Sunday api/v1") + "Sunday ".length;
    const expectedSundayRawStart = tripleSource.indexOf("Sunday api/v1") + "Sunday ".length;
    const textNode = { nodeType: 3, textContent: tripleRendered };
    const fakeContainer = {
      textContent: tripleRendered,
      childNodes: [textNode],
      contains: (node) => node === fakeContainer || node === textNode,
    };
    globalThis.window = {
      getSelection: () => ({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => "api/v1",
        getRangeAt: () => ({
          startContainer: textNode,
          startOffset: sundayRenderedStart,
          endContainer: textNode,
          endOffset: sundayRenderedStart + "api/v1".length,
        }),
        removeAllRanges: () => {},
      }),
    };
    const savedDrafts = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async () => ({ status: "answered" }),
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: "moq-mdr-r5-sunday-exact",
      status: "open",
      title: "R5 Sunday exact anchor",
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: "t-mdr-r5-sunday",
      prompts: [
        {
          id: "doc",
          prompt: "Review doc.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: tripleSource, allow_edit: true, allow_comments: true },
        },
      ],
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: "native-pill-mdr-r5-sunday",
        context: { chatKey: "hq0:t-mdr-r5-sunday", threadId: "t-mdr-r5-sunday", environmentId: "hq0", scope: "inbox" },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };
    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id).props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Sunday note" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));

    const sundayComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    assert.equal(sundayComment.start_offset, expectedSundayRawStart, "plain Sunday api/v1 after formatted Friday must still anchor to Sunday's raw offset");
    assert.equal(sundayComment.end_offset, expectedSundayRawStart + "api/v1".length);
    assert.match(sundayComment.prefix, /Sunday $/);
    assert.match(sundayComment.suffix, /^ is cancelled\./);
    host.cleanup();
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R6 fix 1: long repeated checklist with formatted Friday **api**/v1 never maps to Sunday raw offsets", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  const source = [
    "Monday api/v1 is deferred.",
    "",
    "### Friday",
    "",
    "Before the release starts, verify the migration plan, review the deployment checklist with the on-call engineer, and confirm that the previous version remains available for a rollback.",
    "",
    "Check **api**/v1 before deployment.",
    "",
    "After the release, compare request latency against the baseline, confirm that the error rate is acceptable and record the result in the release log before leaving the maintenance window.",
    "",
    "### Sunday",
    "",
    "Before the release starts, verify the migration plan, review the deployment checklist with the on-call engineer, and confirm that the previous version remains available for a rollback.",
    "",
    "Check api/v1 before deployment.",
    "",
    "After the release, compare request latency against the baseline, confirm that the error rate is acceptable and record the result in the release log before leaving the maintenance window.",
  ].join("\n");
  const rendered = [
    "Monday api/v1 is deferred.",
    "Friday",
    "Before the release starts, verify the migration plan, review the deployment checklist with the on-call engineer, and confirm that the previous version remains available for a rollback.",
    "Check api/v1 before deployment.",
    "After the release, compare request latency against the baseline, confirm that the error rate is acceptable and record the result in the release log before leaving the maintenance window.",
    "Sunday",
    "Before the release starts, verify the migration plan, review the deployment checklist with the on-call engineer, and confirm that the previous version remains available for a rollback.",
    "Check api/v1 before deployment.",
    "After the release, compare request latency against the baseline, confirm that the error rate is acceptable and record the result in the release log before leaving the maintenance window.",
  ].join("");

  const mondayRenderedStart = rendered.indexOf("Monday api/v1") + "Monday ".length;
  const fridayRenderedStart = rendered.indexOf("Check api/v1") + "Check ".length;
  const sundayRenderedStart = rendered.lastIndexOf("Check api/v1") + "Check ".length;
  const expectedMondayRawStart = source.indexOf("Monday api/v1") + "Monday ".length;
  const expectedSundayRawStart = source.indexOf("Check api/v1") + "Check ".length;
  assert.equal(expectedSundayRawStart, 655, "fixture should match R6 Sunday raw offset 655");

  const runSelectionCase = async (caseName, renderedOffset, noteText) => {
    const textNode = { nodeType: 3, textContent: rendered };
    const fakeContainer = {
      textContent: rendered,
      childNodes: [textNode],
      contains: (node) => node === fakeContainer || node === textNode,
    };
    globalThis.window = {
      getSelection: () => ({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => "api/v1",
        getRangeAt: () => ({
          startContainer: textNode,
          startOffset: renderedOffset,
          endContainer: textNode,
          endOffset: renderedOffset + "api/v1".length,
        }),
        removeAllRanges: () => {},
      }),
    };
    const savedDrafts = [];
    const answerCalls = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async (id, body) => {
        answerCalls.push({ id, body });
        return { status: "answered" };
      },
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: `moq-mdr-r6-repeat-${caseName}`,
      status: "open",
      title: `R6 repeated checklist ${caseName}`,
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: `t-mdr-r6-repeat-${caseName}`,
      prompts: [
        {
          id: "doc",
          prompt: "Review checklist.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: source, allow_edit: true, allow_comments: true },
        },
      ],
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: `native-pill-mdr-r6-repeat-${caseName}`,
        context: {
          chatKey: `hq0:t-mdr-r6-repeat-${caseName}`,
          threadId: `t-mdr-r6-repeat-${caseName}`,
          environmentId: "hq0",
          scope: "inbox",
        },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };
    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id).props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: noteText } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));
    await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    const putComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    const postComment = answerCalls[0].body.answers.doc.markdown_review.comments[0];
    host.cleanup();
    return { putComment, postComment };
  };

  try {
    // 1. Formatted Friday **api**/v1 inside long repeated checklist must omit offsets and keep rendered context on both PUT and POST.
    const friday = await runSelectionCase("friday", fridayRenderedStart, "Review this Friday occurrence");
    for (const [label, comment] of [["PUT", friday.putComment], ["POST", friday.postComment]]) {
      assert.equal(comment.quote, "api/v1", `Friday ${label} quote`);
      assert.equal(comment.start_offset, undefined, `Friday ${label} must omit unproven start_offset`);
      assert.equal(comment.end_offset, undefined, `Friday ${label} must omit unproven end_offset`);
      assert.equal(
        comment.prefix,
        rendered.slice(fridayRenderedStart - 120, fridayRenderedStart),
        `Friday ${label} must retain Friday rendered prefix (not Sunday raw prefix with newlines)`,
      );
      assert.equal(
        comment.suffix,
        rendered.slice(fridayRenderedStart + "api/v1".length, fridayRenderedStart + "api/v1".length + 120),
        `Friday ${label} must retain Friday rendered suffix`,
      );
    }

    // 2. Plain Sunday api/v1 in the same repeated checklist still anchors to Sunday's raw [655, 661).
    const sunday = await runSelectionCase("sunday", sundayRenderedStart, "Review this Sunday occurrence");
    assert.equal(sunday.putComment.start_offset, expectedSundayRawStart, "Sunday PUT start_offset");
    assert.equal(sunday.putComment.end_offset, expectedSundayRawStart + "api/v1".length, "Sunday PUT end_offset");
    assert.equal(sunday.postComment.start_offset, expectedSundayRawStart, "Sunday POST start_offset");
    assert.equal(sunday.postComment.end_offset, expectedSundayRawStart + "api/v1".length, "Sunday POST end_offset");

    // 3. Plain Monday api/v1 still anchors to Monday's raw [7, 13).
    const monday = await runSelectionCase("monday", mondayRenderedStart, "Review this Monday occurrence");
    assert.equal(monday.putComment.start_offset, expectedMondayRawStart, "Monday PUT start_offset");
    assert.equal(monday.putComment.end_offset, expectedMondayRawStart + "api/v1".length, "Monday PUT end_offset");
    assert.equal(monday.postComment.start_offset, expectedMondayRawStart, "Monday POST start_offset");
    assert.equal(monday.postComment.end_offset, expectedMondayRawStart + "api/v1".length, "Monday POST end_offset");
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("markdown_review R6 fix 2: selecting second overlapping api/api in Friday api/api/api anchors to [11, 18)", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const source = "Friday api/api/api is scheduled.";
  const rendered = source;

  const runOverlapCase = async (caseName, startOffset) => {
    const textNode = { nodeType: 3, textContent: rendered };
    const fakeContainer = {
      textContent: rendered,
      childNodes: [textNode],
      contains: (node) => node === fakeContainer || node === textNode,
    };
    globalThis.window = {
      getSelection: () => ({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => "api/api",
        getRangeAt: () => ({
          startContainer: textNode,
          startOffset,
          endContainer: textNode,
          endOffset: startOffset + "api/api".length,
        }),
        removeAllRanges: () => {},
      }),
    };
    const savedDrafts = [];
    const answerCalls = [];
    const fakeClient = {
      listQuestions: async () => [],
      saveQuestionDraft: async (id, patch) => {
        savedDrafts.push({ id, patch });
        return { id, status: "open", draft_answers: patch };
      },
      answerQuestion: async (id, body) => {
        answerCalls.push({ id, body });
        return { status: "answered" };
      },
      dismissQuestion: async () => ({ status: "dismissed" }),
      openStream: () => () => {},
      getToken: async () => "tok",
      resetBackoff: () => {},
    };
    const question = {
      id: `moq-mdr-r6-overlap-${caseName}`,
      status: "open",
      title: `R6 overlap ${caseName}`,
      project: "ThomasMcFarlane/t3-infinity",
      thread_id: `t-mdr-r6-overlap-${caseName}`,
      prompts: [
        {
          id: "doc",
          prompt: "Review overlap.",
          options: [],
          allow_free_text: true,
          markdown_review: { content: source, allow_edit: true, allow_comments: true },
        },
      ],
    };
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const out = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient: fakeClient,
        widgetId: `native-pill-mdr-r6-overlap-${caseName}`,
        context: {
          chatKey: `hq0:t-mdr-r6-overlap-${caseName}`,
          threadId: `t-mdr-r6-overlap-${caseName}`,
          environmentId: "hq0",
          scope: "inbox",
        },
        initialExpanded: true,
        initialTab: "question",
        initialQuestions: [question],
        disableLiveUpdates: true,
      });
      host.flush();
      return out;
    };
    let tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id).props.onClick({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-doc"] === "true").props.onMouseUp({ currentTarget: fakeContainer });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "Review this Friday occurrence" } });
    tree = render();
    findOne(tree, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
    tree = render();
    await new Promise((r) => setTimeout(r, 10));
    await findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true").props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    const putComment = savedDrafts[savedDrafts.length - 1].patch.doc.markdown_review.comments[0];
    const postComment = answerCalls[0].body.answers.doc.markdown_review.comments[0];
    host.cleanup();
    return { putComment, postComment };
  };

  try {
    // Second overlapping occurrence: [11, 18) with prefix "Friday api/" and suffix " is scheduled."
    const second = await runOverlapCase("second", 11);
    for (const [label, comment] of [["PUT", second.putComment], ["POST", second.postComment]]) {
      assert.equal(comment.quote, "api/api", `second ${label} quote`);
      assert.equal(comment.start_offset, 11, `second ${label} start_offset must be 11`);
      assert.equal(comment.end_offset, 18, `second ${label} end_offset must be 18`);
      assert.equal(comment.prefix, "Friday api/", `second ${label} prefix`);
      assert.equal(comment.suffix, " is scheduled.", `second ${label} suffix`);
    }

    // First overlapping occurrence: [7, 14) with prefix "Friday " and suffix "/api is scheduled."
    const first = await runOverlapCase("first", 7);
    for (const [label, comment] of [["PUT", first.putComment], ["POST", first.postComment]]) {
      assert.equal(comment.quote, "api/api", `first ${label} quote`);
      assert.equal(comment.start_offset, 7, `first ${label} start_offset must be 7`);
      assert.equal(comment.end_offset, 14, `first ${label} end_offset must be 14`);
      assert.equal(comment.prefix, "Friday ", `first ${label} prefix`);
      assert.equal(comment.suffix, "/api is scheduled.", `first ${label} suffix`);
    }
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test("mo-eij00q: resolveActivityIconKind maps live tool/activity metadata across all categories and defaults to idle", () => {
  assert.equal(resolveActivityIconKind(null), "idle");
  assert.equal(resolveActivityIconKind({ title: "General status" }), "idle");
  assert.equal(resolveActivityIconKind({ toolName: "run_command", title: "Running something" }), "terminal");
  assert.equal(resolveActivityIconKind({ title: "npm test" }), "terminal");
  assert.equal(resolveActivityIconKind({ toolName: "edit_file", title: "Fix CSS" }), "edit");
  assert.equal(resolveActivityIconKind({ action: "write_file" }), "edit");
  assert.equal(resolveActivityIconKind({ toolName: "read_file", title: "Inspect header" }), "read");
  assert.equal(resolveActivityIconKind({ activity: "grep codebase" }), "read");
  assert.equal(resolveActivityIconKind({ title: "Review PR #142" }), "review");
  assert.equal(resolveActivityIconKind({ phase: "audit" }), "review");
  assert.equal(resolveActivityIconKind({ toolName: "invoke_subagent", title: "Helper" }), "subagent");
  assert.equal(resolveActivityIconKind({ activity: "Delegating worker task" }), "subagent");
  assert.equal(resolveActivityIconKind({ toolName: "search_web", title: "Check docs" }), "web");
  assert.equal(resolveActivityIconKind({ activity: "browser screenshot check" }), "web");
});

test("mo-eij00q: Running tab NEVER shows active count (collapsed or expanded) and distinguishes thread-active vs fleet-only states", () => {
  const issues = [
    {
      id: "mo-fleet-1",
      title: "Fix deploy script",
      status: "in_progress",
      thread_id: "t-other-1",
      project_key: "DynacomSolutions/foo",
      started_at: new Date(Date.now() - 45_000).toISOString(),
    },
    {
      id: "mo-fleet-2",
      title: "Edit CSS layout",
      status: "in_progress",
      thread_id: "t-other-2",
      project_key: "DynacomSolutions/bar",
      started_at: new Date(Date.now() - 20_000).toISOString(),
    },
  ];
  const fakeClient = {
    getOrigin: () => "https://momento.example.test",
    subscribe: () => () => {},
    loadPinnedFeedData: async () => ({
      activeTasks: issues,
      waitingTasks: [],
      questions: [],
      hasCompleteCounts: true,
    }),
  };

  // Case 1: Idle current thread with fleet-only active tasks (collapsed AND expanded)
  for (const expanded of [false, true]) {
    const hostIdle = makeStatefulReact();
    hostIdle.reset();
    const tree = NativeBottomPill({
      React: hostIdle.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: `native-pill-idle-fleet-${expanded}`,
      context: { chatKey: "hq1:t-idle", threadId: "t-idle", environmentId: "hq1", scope: "inbox", isThreadRunning: false },
      initialExpanded: expanded,
      initialTab: "own",
      initialIssues: issues,
      disableLiveUpdates: true,
    });
    hostIdle.flush();
    const ownTab = findOne(tree, (n) => n.props?.["data-t"] === "own");
    assert.ok(ownTab, `own tab must render when expanded=${expanded}`);
    assert.equal(ownTab.props["data-t3-pill-spinning"], "false", "idle fleet-only tab must NOT spin");
    assert.equal(ownTab.props["data-t3-pill-active-state"], "fleet-active");
    assert.equal(ownTab.props["data-t3-pill-fleet-count"], undefined, "fleet count data attribute removed");
    assert.equal(collectText(ownTab).trim(), "", "idle fleet-only tab must show ONLY quiet icon with no count or text");
    assert.equal(findOne(ownTab, (n) => n.type === "b"), null, "Running tab must never render <b> count");
    assert.equal(findOne(ownTab, (n) => n.props?.["data-t3-activity-icon"] !== undefined), null, "idle fleet-only tab must NOT render bash/activity icon");
    assert.equal(findOne(ownTab, (n) => n.props?.className === "ast-ring is-static") !== null, true, "quiet static ring must render");
    assert.equal(findOne(ownTab, (n) => n.props?.className === "ast-ring-arc"), null, "spinning arc must NOT render when idle");
    if (expanded) {
      assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-tasks-list"] === "own"), "expanded panel still shows fleet list");
      assert.match(collectText(tree), /Fix deploy script/, "expanded panel shows fleet item title");
    }
    hostIdle.cleanup();
  }

  // Case 2: Active current thread (collapsed AND expanded) shows spinning ring + dynamic activity icon + truncated label, NO count
  const activeIssues = [
    {
      id: "mo-cur-1",
      title: "Edit native pill CSS layout",
      status: "in_progress",
      thread_id: "t-cur",
      project_key: "ThomasMcFarlane/t3-infinity",
      started_at: new Date(Date.now() - 30_000).toISOString(),
    },
    ...issues,
  ];
  for (const expanded of [false, true]) {
    const hostActive = makeStatefulReact();
    hostActive.reset();
    const tree = NativeBottomPill({
      React: hostActive.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: `native-pill-active-thread-${expanded}`,
      context: { chatKey: "hq1:t-cur", threadId: "t-cur", environmentId: "hq1", scope: "inbox", isThreadRunning: true },
      initialExpanded: expanded,
      initialTab: "own",
      initialIssues: activeIssues,
      disableLiveUpdates: true,
    });
    hostActive.flush();
    const ownTab = findOne(tree, (n) => n.props?.["data-t"] === "own");
    assert.ok(ownTab, `own tab must render when expanded=${expanded}`);
    assert.equal(ownTab.props["data-t3-pill-spinning"], "true", "active thread tab must spin");
    assert.equal(ownTab.props["data-t3-pill-active-state"], "thread-running");
    assert.equal(findOne(ownTab, (n) => n.type === "b"), null, "active thread tab must NEVER render count");
    assert.equal(findOne(ownTab, (n) => n.props?.className === "ast-ring-arc") !== null, true, "spinning arc must render");
    const actIco = findOne(ownTab, (n) => n.props?.["data-t3-activity-icon"] !== undefined);
    assert.ok(actIco, "dynamic activity icon must render");
    assert.equal(actIco.props["data-t3-activity-icon"], "edit", "icon matches edit activity (not hardcoded bash >_)");
    const lbl = findOne(ownTab, (n) => n.props?.className === "lbl");
    assert.ok(lbl, `truncated activity label must render when expanded=${expanded}`);
    assert.match(collectText(lbl), /Edit native pill CSS layout/);
    hostActive.cleanup();
  }
});

test("mo-eij00q & mo-1j2mzu: voice-active CSS keeps open pill shell and working tab strictly bounded with overflow-x clip", () => {
  const nativeCss = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  assert.doesNotMatch(
    nativeCss,
    /\.t3-native-bottom-pill\[data-voice-dock-active="true"\]\s+\.ast-tabs\s*\{[^}]*520px/s,
    "must not squeeze .ast-tabs to min(100%, 520px) when voice dock is active",
  );
  assert.doesNotMatch(
    nativeCss,
    /\.t3-native-bottom-pill\[data-voice-dock-active="true"\]\s+\.ast-shell:not\(\.is-closed\)\s*\{[^}]*720px/s,
    "must not expand open pill shell to 720px when voice dock is active (mo-1j2mzu)",
  );
  assert.match(nativeCss, /\.ast-shell\s*\{[^}]*width:\s*min\(100%,\s*420px\)/);
  assert.match(nativeCss, /\.ast-shell\.is-wide\s*\{[^}]*width:\s*min\(100%,\s*580px\)/);
  assert.match(
    nativeCss,
    /\.t3-native-bottom-pill\s+\.ast-tab-group\.is-own:not\(\.is-fleet-static\)\s*\{[^}]*max-width:\s*240px;/s,
    "active working tab group stays capped at 240px (mo-1j2mzu)",
  );
  assert.match(
    nativeCss,
    /\.t3-native-bottom-pill\s+\.ast-shell:not\(\.is-closed\)\s+\.ast-tab\.is-own:not\(\.is-fleet-static\)\s*\{[^}]*max-width:\s*240px;/s,
    "active working tab button stays capped at 240px when pill is open (mo-1j2mzu)",
  );
  assert.doesNotMatch(
    nativeCss,
    /\.t3-native-bottom-pill\s+\.ast-shell:not\(\.is-closed\)\s+\.ast-tab\.is-own:not\(\.is-fleet-static\)\s*\{[^}]*max-width:\s*none;/s,
    "open pill must not remove max-width cap on active working tab (mo-1j2mzu)",
  );
  assert.match(
    nativeCss,
    /\.t3-native-bottom-pill\s+\.ast-tab\.is-own\.is-fleet-static[\s\S]*?flex:\s*0\s+0\s+auto;/,
    "idle fleet-only static icon stays compact",
  );
  const dock = nativeCss.match(/\.t3-native-bottom-pill \.t3-np-voice-dock\s*\{([^}]*)\}/)?.[1];
  assert.match(dock, /flex:\s*1\s+1\s+0;/);
  assert.doesNotMatch(dock, /(?:^|\s)(?:order:|width:\s*100%)/);
  assert.doesNotMatch(nativeCss, /\.t3-np-voice-dock\s*\{[^}]*order:\s*-1/);
  assert.match(nativeCss, /\[data-chat-composer-dictation-pill="true"\] canvas\s*\{[^}]*flex-shrink:\s*1;/);
});

test("mo-eij00q: current thread active NEVER falls back to another thread task title/elapsed time and stays visible with empty activeTasks", () => {
  const fakeClient = {
    listQuestions: async () => [],
    listIssues: async () => [],
    listWaitingIssues: async () => [],
    listProjects: async () => [],
    listFleetStatus: async () => ({ active_tasks: [], waiting_tasks: [] }),
    subscribe: () => () => {},
  };

  // (a) current thread active + unrelated fleet tasks in activeTasks
  const unrelatedFleetIssues = [
    {
      id: "mo-other-1",
      title: "Deploy unrelated backend service",
      status: "in_progress",
      priority: "p0",
      project: "other-proj",
      started_at: new Date(Date.now() - 125_000).toISOString(),
      updated_at: new Date().toISOString(),
      agent_session_id: "thread-other-999",
      lease: {
        principal: "agent-other",
        t3_thread_link: "t3-thread://thread-other-999",
        agent_session_id: "thread-other-999",
      },
    },
  ];

  const hostUnrelated = makeStatefulReact();
  hostUnrelated.reset();
  const treeUnrelated = NativeBottomPill({
    React: hostUnrelated.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-unrelated-fleet",
    context: {
      chatKey: "thread-mine-123",
      threadId: "thread-mine-123",
      projectKey: "t3-infinity",
      scope: "all",
      isThreadRunning: true,
    },
    initialIssues: unrelatedFleetIssues,
    disableLiveUpdates: true,
  });
  hostUnrelated.flush();
  const ownTabUnrelated = findOne(treeUnrelated, (n) => n.props?.["data-t"] === "own");
  assert.ok(ownTabUnrelated, "own tab must render when current thread is active");
  assert.equal(ownTabUnrelated.props["data-t3-pill-spinning"], "true");
  assert.equal(ownTabUnrelated.props["data-t3-pill-active-state"], "thread-running");
  const lblUnrelated = findOne(ownTabUnrelated, (n) => n.props?.className === "lbl");
  assert.ok(lblUnrelated, "label must render for current thread");
  assert.doesNotMatch(collectText(lblUnrelated), /Deploy unrelated backend service/, "must NOT show unrelated thread task title");
  assert.equal(collectText(lblUnrelated).trim(), "Working...", "falls back to generic current-thread label");
  assert.equal(findOne(ownTabUnrelated, (n) => n.type === "time"), null, "must NOT show unrelated thread elapsed time");
  hostUnrelated.cleanup();

  // (b) current thread active + activeTasks = []
  const hostEmpty = makeStatefulReact();
  hostEmpty.reset();
  const treeEmpty = NativeBottomPill({
    React: hostEmpty.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-empty-active",
    context: {
      chatKey: "thread-mine-456",
      threadId: "thread-mine-456",
      projectKey: "t3-infinity",
      scope: "all",
      isThreadRunning: true,
      currentActivity: { toolName: "edit_file", label: "Updating native pill CSS" },
    },
    initialIssues: [],
    disableLiveUpdates: true,
  });
  hostEmpty.flush();
  const ownTabEmpty = findOne(treeEmpty, (n) => n.props?.["data-t"] === "own");
  assert.ok(ownTabEmpty, "own tab must remain visible when current thread is active even with empty activeTasks");
  assert.equal(ownTabEmpty.props["data-t3-pill-spinning"], "true");
  assert.equal(ownTabEmpty.props["data-t3-pill-active-state"], "thread-running");
  const actIcoEmpty = findOne(ownTabEmpty, (n) => n.props?.["data-t3-activity-icon"] !== undefined);
  assert.equal(actIcoEmpty?.props?.["data-t3-activity-icon"], "edit");
  const lblEmpty = findOne(ownTabEmpty, (n) => n.props?.className === "lbl");
  assert.equal(collectText(lblEmpty).trim(), "Updating native pill CSS");
  hostEmpty.cleanup();
});

test("mo-eij00q: momento-api-client buildFeedItems preserves live activity metadata and resolveActivityIconKind prioritizes live tool over review title", async () => {
  const { buildFeedItems } = await import("../src/momento-api-client.mjs");
  const items = buildFeedItems(
    [
      {
        issue_id: "mo-act-1",
        title: "Review PR #147 native pill",
        status: "in_progress",
        priority: "p1",
        tool_name: "edit_file",
        command: "npm test",
        current_activity: "Editing stylesheet",
        phase: "implementation",
        status_detail: "patching css",
        lease: { principal: "agent-1", tool: "read_file" },
      },
    ],
    [
      {
        id: "mo-act-2",
        title: "Review security docs",
        status: "in_progress",
        priority: "p1",
        activity: "browsing docs",
        tool: "search_web",
      },
    ],
    [
      {
        issue_id: "mo-act-3",
        issue_title: "Review worker flow",
        issue_status: "in_progress",
        principal: "agent-worker",
        tool_name: "invoke_subagent",
        current_activity: "Delegating check",
      },
    ],
    "t3-infinity",
  );
  const byId = new Map(items.map((it) => [it.id, it]));
  assert.equal(byId.get("mo-act-1")?.toolName, "edit_file");
  assert.equal(byId.get("mo-act-1")?.tool, "read_file");
  assert.equal(byId.get("mo-act-1")?.command, "npm test");
  assert.equal(byId.get("mo-act-1")?.currentActivity, "Editing stylesheet");
  assert.equal(byId.get("mo-act-1")?.phase, "implementation");
  assert.equal(byId.get("mo-act-1")?.statusDetail, "patching css");
  assert.equal(byId.get("mo-act-2")?.tool, "search_web");
  assert.equal(byId.get("mo-act-2")?.activity, "browsing docs");
  assert.equal(byId.get("mo-act-3")?.toolName, "invoke_subagent");
  assert.equal(byId.get("mo-act-3")?.currentActivity, "Delegating check");

  // Dynamic tool changes MUST update icon even when static issue title contains "review".
  const cases = [
    ["read_file", "read"],
    ["tool_search", "read"],
    ["edit_file", "edit"],
    ["run_command", "terminal"],
    ["exec_command", "terminal"],
    ["search_web", "web"],
    ["web_search", "web"],
    ["invoke_subagent", "subagent"],
    ["delegate_task", "subagent"],
  ];
  for (const [toolName, expectedKind] of cases) {
    assert.equal(
      resolveActivityIconKind({ toolName, title: "Review PR #147 native pill" }),
      expectedKind,
      `toolName=${toolName} must override static review title`,
    );
  }
});

test("mo-eij00q R2: clicking Running with currentThreadRunning=true, activeTasks=[], and pending approvals opens Running (never Approvals)", () => {
  // Pure helper regression
  assert.equal(
    selectDefaultPillTab({
      currentTab: "own",
      approvalCount: 2,
      questionCount: 1,
      activeCount: 0,
      waitingCount: 0,
      currentThreadRunning: true,
    }),
    "own",
    "selecting Running tab must stay on 'own' when currentThreadRunning=true even with activeCount=0 and pending approvals",
  );
  assert.equal(
    selectDefaultPillTab({
      currentTab: null,
      approvalCount: 0,
      questionCount: 0,
      activeCount: 0,
      waitingCount: 0,
      currentThreadRunning: true,
    }),
    "own",
    "default tab resolves to 'own' when only currentThreadRunning=true",
  );

  // Full component click test: pending host approval + currentThreadRunning + activeTasks=[]
  const approvalsStore = createHostApprovalsStore();
  approvalsStore.publishThreadApprovals(
    "hq0:t-r2-running",
    [
      serialiseHostApproval(
        { requestId: "req-r2-1", requestKind: "command", detail: "echo hi", responseCapability: "live" },
        { chatKey: "hq0:t-r2-running", environmentId: "hq0", threadId: "t-r2-running", canOperate: true },
      ),
    ],
  );
  const fakeClient = {
    listQuestions: async () => [],
    listIssues: async () => [],
    listWaitingIssues: async () => [],
    listProjects: async () => [],
    listFleetStatus: async () => ({ active_tasks: [], waiting_tasks: [] }),
    subscribe: () => () => {},
  };
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      hostApprovalsStore: approvalsStore,
      widgetId: "native-pill-r2-click-running",
      context: {
        chatKey: "hq0:t-r2-running",
        threadId: "t-r2-running",
        environmentId: "hq0",
        projectKey: "t3-infinity",
        scope: "thread",
        isThreadRunning: true,
        currentActivity: { toolName: "exec_command", label: "Running test suite" },
      },
      initialIssues: [],
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = render();
  const ownTab = findOne(tree, (n) => n.props?.["data-t"] === "own");
  assert.ok(ownTab, "Running tab must render");
  // Click Running tab while collapsed with pending approvals and 0 fleet activeTasks
  ownTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();

  const popover = findOne(tree, (n) => n.props?.["data-t3-pill-popover"] === "true");
  assert.ok(popover, "popover must open after clicking Running");
  assert.equal(popover.props["data-t3-pill-active-tab"], "own", "popover must open Running ('own'), NOT Approvals");
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-current-thread"] === "true"),
    "Running panel must render the current thread live row",
  );
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-approvals-list"] === "true"),
    null,
    "Approvals list must NOT render when Running was clicked",
  );
  host.cleanup();
});

test("mo-eij00q R2: doesTaskMatchThread enforces environment scoping and parses canonical t3-thread://v2/<env>/<tid> links", () => {
  const ctxEnvA = { threadId: "t-shared-1", chatKey: "envA:t-shared-1", environmentId: "envA" };

  // Canonical v2 link in same environment matches
  assert.equal(
    doesTaskMatchThread({ thread_link: "t3-thread://v2/envA/t-shared-1" }, ctxEnvA),
    true,
    "canonical t3-thread://v2/envA/t-shared-1 matches envA",
  );
  assert.equal(
    doesTaskMatchThread({ lease: { t3_thread_link: "t3-thread://v2/envA/t-shared-1" } }, ctxEnvA),
    true,
    "lease t3-thread://v2/envA/t-shared-1 matches envA",
  );

  // Cross-environment same bare thread ID MUST be rejected across all field shapes
  assert.equal(
    doesTaskMatchThread({ thread_link: "t3-thread://v2/envB/t-shared-1" }, ctxEnvA),
    false,
    "canonical v2 link from envB must NOT match envA",
  );
  assert.equal(
    doesTaskMatchThread({ chat_key: "envB:t-shared-1" }, ctxEnvA),
    false,
    "chat_key envB:t-shared-1 must NOT match envA",
  );
  assert.equal(
    doesTaskMatchThread({ thread_id: "t-shared-1", environment_id: "envB" }, ctxEnvA),
    false,
    "bare thread_id with environment_id=envB must NOT match envA",
  );
  assert.equal(
    doesTaskMatchThread({ thread_id: "t-shared-1", thread_link: "t3-thread://v2/envB/t-shared-1" }, ctxEnvA),
    false,
    "task with bare thread_id AND envB thread_link must NOT match envA",
  );

  // Bare thread ID matches when task has no environmentId or context has no environmentId
  assert.equal(
    doesTaskMatchThread({ thread_id: "t-shared-1" }, ctxEnvA),
    true,
    "bare task thread_id without env matches when bare ID matches",
  );
  assert.equal(
    doesTaskMatchThread({ thread_link: "t3-thread://v2/envA/t-shared-1" }, { threadId: "t-shared-1" }),
    true,
    "scoped task matches bare context without env",
  );

  // Component-level check: cross-env task with same bare thread ID does NOT leak title/elapsed time
  const fakeClient = {
    listQuestions: async () => [],
    listIssues: async () => [],
    listWaitingIssues: async () => [],
    listProjects: async () => [],
    listFleetStatus: async () => ({ active_tasks: [], waiting_tasks: [] }),
    subscribe: () => () => {},
  };
  const host = makeStatefulReact();
  host.reset();
  const tree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-r2-cross-env",
    context: {
      chatKey: "envA:t-shared-1",
      threadId: "t-shared-1",
      environmentId: "envA",
      projectKey: "t3-infinity",
      scope: "all",
      isThreadRunning: true,
    },
    initialIssues: [
      {
        id: "mo-envb-task",
        title: "EnvB secret task title",
        status: "in_progress",
        started_at: new Date(Date.now() - 90_000).toISOString(),
        thread_link: "t3-thread://v2/envB/t-shared-1",
        chat_key: "envB:t-shared-1",
      },
    ],
    disableLiveUpdates: true,
  });
  host.flush();
  const ownTab = findOne(tree, (n) => n.props?.["data-t"] === "own");
  const lbl = findOne(ownTab, (n) => n.props?.className === "lbl");
  assert.ok(lbl);
  assert.doesNotMatch(collectText(lbl), /EnvB secret task title/, "must NOT attribute EnvB task to EnvA thread");
  assert.equal(collectText(lbl).trim(), "Working...");
  assert.equal(findOne(ownTab, (n) => n.type === "time"), null, "must NOT show EnvB elapsed time");
  host.cleanup();
});

test("mo-eij00q R2: resolveActivityIconKind classifies exec_command, web_search, delegate_task and renders distinct SVG icons", () => {
  assert.equal(resolveActivityIconKind({ toolName: "exec_command", title: "Review PR #147" }), "terminal");
  assert.equal(resolveActivityIconKind({ toolName: "web_search", title: "Review PR #147" }), "web");
  assert.equal(resolveActivityIconKind({ toolName: "delegate_task", title: "Review PR #147" }), "subagent");
  assert.equal(resolveActivityIconKind({ toolName: "tool_search", title: "Review PR #147" }), "read");
  assert.equal(resolveActivityIconKind({ toolName: "preview_open", title: "Review PR #147" }), "web");
  assert.equal(resolveActivityIconKind({ toolName: "run_shell_command", title: "Review PR #147" }), "terminal");

  const fakeClient = {
    listQuestions: async () => [],
    listIssues: async () => [],
    listWaitingIssues: async () => [],
    listProjects: async () => [],
    listFleetStatus: async () => ({ active_tasks: [], waiting_tasks: [] }),
    subscribe: () => () => {},
  };
  for (const [toolName, expectedKind] of [
    ["exec_command", "terminal"],
    ["web_search", "web"],
    ["delegate_task", "subagent"],
  ]) {
    const host = makeStatefulReact();
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: `native-pill-r2-ico-${toolName}`,
      context: {
        chatKey: "hq0:t-ico",
        threadId: "t-ico",
        environmentId: "hq0",
        scope: "all",
        isThreadRunning: true,
        currentActivity: { toolName, label: `Running ${toolName}` },
      },
      initialIssues: [
        {
          id: `mo-ico-${toolName}`,
          title: "Review PR #147",
          status: "in_progress",
          chat_key: "hq0:t-ico",
        },
      ],
      disableLiveUpdates: true,
    });
    host.flush();
    const ownTab = findOne(tree, (n) => n.props?.["data-t"] === "own");
    const ico = findOne(ownTab, (n) => n.props?.["data-t3-activity-icon"] !== undefined);
    assert.ok(ico, `activity icon must render for ${toolName}`);
    assert.equal(ico.props["data-t3-activity-icon"], expectedKind, `${toolName} must render ${expectedKind} icon`);
    host.cleanup();
  }
});

test("mo-eij00q R3: buildFeedItems preserves environmentId, doesTaskMatchThread rejects conflicting envs, scopeItemsToThreadTree isolates envs, and delegated thread IDs match", () => {
  // 1. buildFeedItems preserves environment metadata from lease/worker/issue
  const merged = buildFeedItems(
    [
      {
        issue_id: "mo-env-1",
        title: "HQ0 task",
        status: "in_progress",
        lease: {
          principal: "worker-hq0",
          environment_id: "hq0",
          agent_session_id: "t-shared",
          t3_thread_link: "t3-thread://v2/hq0/t-shared",
        },
      },
    ],
    [],
    [
      {
        agent_session_id: "t-shared-worker",
        principal: "worker-hq0-only",
        environment_id: "hq0",
        t3_thread_link: "t3-thread://v2/hq0/t-shared-worker",
      },
    ],
    "ThomasMcFarlane/t3-infinity",
  );
  assert.equal(merged[0].environmentId, "hq0");
  assert.equal(merged[0].environment_id, "hq0");
  assert.equal(merged[1].environmentId, "hq0");

  // 2. Conflicting identifiers on the same task are rejected
  assert.equal(
    doesTaskMatchThread(
      {
        id: "mo-conflict",
        environmentId: "hq1",
        chat_key: "hq1:t-shared",
        leaseThreadLink: "t3-thread://v2/hq0/t-shared",
      },
      { environmentId: "hq1", threadId: "t-shared", chatKey: "hq1:t-shared" },
    ),
    false,
    "task with conflicting environment identifiers must be rejected",
  );
  assert.equal(
    doesTaskMatchThread(
      merged[0],
      { environmentId: "hq1", threadId: "t-shared", chatKey: "hq1:t-shared" },
    ),
    false,
    "hq0 merged item must never match hq1 context with same bare threadId",
  );

  // 3. scopeItemsToThreadTree rejects foreign-environment canonical links with same bare threadId
  const scopedHq1 = scopeItemsToThreadTree(
    [
      {
        id: "mo-hq0-task",
        title: "Foreign HQ0 task",
        status: "in_progress",
        leaseThreadLink: "t3-thread://v2/hq0/t-shared",
        agentSessionId: "t-shared",
      },
      {
        id: "mo-hq1-task",
        title: "Local HQ1 task",
        status: "in_progress",
        leaseThreadLink: "t3-thread://v2/hq1/t-shared",
        agentSessionId: "t-shared",
      },
    ],
    { environmentId: "hq1", threadId: "t-shared", chatKey: "hq1:t-shared" },
  );
  assert.deepEqual(
    scopedHq1.items.map((i) => i.id),
    ["mo-hq1-task"],
    "scopeItemsToThreadTree must admit only same-environment items",
  );

  // 4. Delegated thread IDs (`thread:delegated-task:...`) are NOT misparsed as env="thread"
  const delegatedTid = "thread:delegated-task:command%3Amcp%3A123%3Adelegate-task%3Aabc";
  assert.equal(
    doesTaskMatchThread(
      {
        id: "mo-delegated",
        agentSessionId: delegatedTid,
        leaseThreadLink: `t3-thread://v2/hq0/${encodeURIComponent(delegatedTid)}`,
      },
      {
        environmentId: "hq0",
        threadId: delegatedTid,
        chatKey: `hq0:${delegatedTid}`,
      },
    ),
    true,
    "delegated thread IDs must match their local environment without misparsing 'thread:' as envId",
  );
  assert.equal(
    doesTaskMatchThread(
      {
        id: "mo-delegated-bare",
        agentSessionId: delegatedTid,
      },
      {
        environmentId: "hq0",
        threadId: delegatedTid,
        chatKey: `hq0:${delegatedTid}`,
      },
    ),
    true,
    "bare delegated thread ID without env must match local thread context",
  );
  assert.equal(
    doesTaskMatchThread(
      {
        id: "mo-delegated-foreign",
        leaseThreadLink: `t3-thread://v2/hq1/${encodeURIComponent(delegatedTid)}`,
      },
      {
        environmentId: "hq0",
        threadId: delegatedTid,
        chatKey: `hq0:${delegatedTid}`,
      },
    ),
    false,
    "foreign-env delegated thread link must still be rejected",
  );
});

test("mo-eij00q R4: conflicting envs, HTTPS thread links, foreign descendants, and unencoded delegated IDs in NativeBottomPill", () => {
  const fakeClient = {
    getOrigin: () => "https://momento.example.test",
    subscribe: () => () => {},
    loadPinnedFeedData: async () => ({
      activeTasks: [],
      waitingTasks: [],
      questions: [],
      hasCompleteCounts: true,
    }),
  };

  // 1. Conflicting environments (hq1 lease + hq0 worker/issue) never attribute hq0 task title/icon/duration to hq1
  const conflictingMerged = buildFeedItems(
    [
      {
        issue_id: "mo-r4-conflict",
        title: "HQ0 Secret Deploy",
        status: "in_progress",
        priority: "p0",
        lease: {
          principal: "codex-hq1",
          environment_id: "hq1",
          t3_thread_link: "t3-thread://v2/hq1/t-shared",
          agent_session_id: "t-shared",
        },
      },
    ],
    [
      {
        id: "mo-r4-conflict",
        title: "HQ0 Secret Deploy",
        status: "in_progress",
        environment_id: "hq0",
        started_at: new Date(Date.now() - 95_000).toISOString(),
        tool_name: "exec_command",
      },
    ],
    [
      {
        issue_id: "mo-r4-conflict",
        principal: "codex-hq0",
        environment_id: "hq0",
        t3_thread_link: "t3-thread://v2/hq0/t-shared",
      },
    ],
    "ThomasMcFarlane/t3-infinity",
  );
  assert.equal(
    doesTaskMatchThread(conflictingMerged[0], {
      environmentId: "hq1",
      threadId: "t-shared",
      chatKey: "hq1:t-shared",
    }),
    false,
    "conflicting hq1-lease/hq0-issue task must not match hq1",
  );

  const hostConflict = makeStatefulReact();
  hostConflict.reset();
  const conflictTree = NativeBottomPill({
    React: hostConflict.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-r4-conflict",
    context: {
      chatKey: "hq1:t-shared",
      threadId: "t-shared",
      environmentId: "hq1",
      scope: "inbox",
      isThreadRunning: true,
    },
    initialIssues: conflictingMerged,
    disableLiveUpdates: true,
  });
  hostConflict.flush();
  const conflictOwnTab = findOne(conflictTree, (n) => n.props?.["data-t"] === "own");
  assert.ok(conflictOwnTab, "own tab should render for running hq1 thread");
  assert.doesNotMatch(collectText(conflictOwnTab), /HQ0 Secret Deploy/, "hq0 task title must never leak onto hq1");
  assert.equal(findOne(conflictOwnTab, (n) => n.type === "time"), null, "hq0 task duration must never leak onto hq1");
  assert.equal(
    findOne(conflictOwnTab, (n) => n.props?.["data-t3-activity-icon"] === "terminal"),
    null,
    "hq0 task activity icon must never leak onto hq1",
  );
  hostConflict.cleanup();

  // 2. Supported HTTPS thread links preserve environmentId in doesTaskMatchThread
  for (const foreignHttpsLink of [
    "https://t3.dynacom.dev/t3/hq0/t-https",
    "https://t3.dynacom.dev/v2/hq0/t-https",
    "https://t3.dynacom.dev/hq0/t-https",
    "https://t3.hq0.dynacom.dev/t-https",
    "https://t3.hq0.dynacom.dev/threads/t-https",
  ]) {
    assert.equal(
      doesTaskMatchThread(
        { id: "mo-https-foreign", leaseThreadLink: foreignHttpsLink },
        { environmentId: "hq1", threadId: "t-https", chatKey: "hq1:t-https" },
      ),
      false,
      `foreign HTTPS link ${foreignHttpsLink} must be rejected on hq1`,
    );
    assert.equal(
      doesTaskMatchThread(
        { id: "mo-https-local", leaseThreadLink: foreignHttpsLink },
        { environmentId: "hq0", threadId: "t-https", chatKey: "hq0:t-https" },
      ),
      true,
      `matching HTTPS link ${foreignHttpsLink} must match on hq0`,
    );
  }

  // 3. Unencoded opaque delegated thread IDs containing %3A preserve exact ID and render live activity (not "Working...")
  const delegatedTid = "thread:delegated-task:command%3Amcp%3A123%3Adelegate-task%3Aabc";
  const [delegatedTask] = buildFeedItems(
    [
      {
        issue_id: "mo-r4-delegated",
        title: "Run unit tests in delegated worker",
        status: "in_progress",
        priority: "p1",
        lease: {
          principal: "codex-hq0",
          t3_thread_link: `t3-thread://v2/hq0/${delegatedTid}`,
        },
      },
    ],
    [
      {
        id: "mo-r4-delegated",
        title: "Run unit tests in delegated worker",
        status: "in_progress",
        tool_name: "exec_command",
        started_at: new Date(Date.now() - 42_000).toISOString(),
      },
    ],
    [],
    "ThomasMcFarlane/t3-infinity",
  );
  assert.equal(
    doesTaskMatchThread(delegatedTask, {
      environmentId: "hq0",
      threadId: delegatedTid,
      chatKey: `hq0:${delegatedTid}`,
    }),
    true,
    "unencoded delegated thread ID with embedded %3A must match in doesTaskMatchThread",
  );

  const hostDelegated = makeStatefulReact();
  hostDelegated.reset();
  const delegatedTree = NativeBottomPill({
    React: hostDelegated.React,
    jsx,
    momentoOrigin: "https://momento.example.test",
    apiClient: fakeClient,
    widgetId: "native-pill-r4-delegated",
    context: {
      chatKey: `hq0:${delegatedTid}`,
      threadId: delegatedTid,
      environmentId: "hq0",
      scope: "inbox",
      isThreadRunning: true,
    },
    initialIssues: [delegatedTask],
    disableLiveUpdates: true,
  });
  hostDelegated.flush();
  const delegatedOwnTab = findOne(delegatedTree, (n) => n.props?.["data-t"] === "own");
  assert.ok(delegatedOwnTab, "own tab should render for delegated thread");
  const delegatedLbl = findOne(delegatedOwnTab, (n) => n.props?.className === "lbl");
  assert.ok(delegatedLbl, "activity label should render");
  assert.match(
    collectText(delegatedLbl),
    /Run unit tests in delegated worker/,
    "delegated thread must show live task title instead of falling back to Working...",
  );
  assert.equal(
    findOne(delegatedOwnTab, (n) => n.props?.["data-t3-activity-icon"] !== undefined)?.props?.["data-t3-activity-icon"],
    "terminal",
    "delegated thread must show live activity icon",
  );
  hostDelegated.cleanup();
});

test("mo-ra0rim: HTML preview helpers, auto-grid layout, and question hydration helpers", () => {
  // safePreviewHtml rejects empty, whitespace, NUL bytes, and >64 KiB payloads
  assert.equal(safePreviewHtml(""), null);
  assert.equal(safePreviewHtml("   "), null);
  assert.equal(safePreviewHtml("<div>bad\0byte</div>"), null);
  assert.equal(safePreviewHtml("a".repeat(65_537)), null);
  assert.equal(safePreviewHtml("<!doctype html><div>Card A</div>"), "<!doctype html><div>Card A</div>");

  // optionHasVisualPreview detects image, video, and html previews
  assert.equal(optionHasVisualPreview({ id: "a", label: "Plain" }, "https://momento.example.test"), false);
  assert.equal(optionHasVisualPreview({ id: "b", label: "HTML", preview: { html: "<div>Preview</div>" } }, "https://momento.example.test"), true);
  assert.equal(optionHasVisualPreview({ id: "c", label: "Img", preview: { image_url: "https://cdn.example.test/a.png" } }, "https://momento.example.test"), true);

  // resolvePromptOptionLayout auto-selects grid for >=2 visual preview options unless explicit "list"
  const previewPrompt = {
    id: "p1",
    prompt: "Pick card",
    options: [
      { id: "a", label: "A", preview: { html: "<div>A</div>" } },
      { id: "b", label: "B", preview: { html: "<div>B</div>" } },
    ],
  };
  assert.equal(resolvePromptOptionLayout(previewPrompt, "https://momento.example.test"), "grid");
  assert.equal(resolvePromptOptionLayout({ ...previewPrompt, layout: "list" }, "https://momento.example.test"), "list");
  assert.equal(resolvePromptOptionLayout({ id: "p2", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }), "list");

  // questionNeedsHydration detects unhydrated regular questions (SSE stub / empty prompts) but not approvals
  assert.equal(questionNeedsHydration({ id: "moq-1", prompts: [] }), true);
  assert.equal(questionNeedsHydration({ id: "moq-1" }), true);
  assert.equal(questionNeedsHydration({ id: "moq-1", prompts: [{ id: "p1", prompt: "Hi" }] }), false);
  assert.equal(questionNeedsHydration({ id: "moa-1", prompts: [], approval: { action: "ssh_lease" } }), false);

  // mergeHydratedQuestions preserves already-hydrated prompts across partial list refreshes
  const hydrated = { id: "moq-1", title: "Choose", prompts: [{ id: "p1", prompt: "Which one?" }] };
  const partial = { id: "moq-1", title: "Choose", prompts: [] };
  const merged = mergeHydratedQuestions([partial], [hydrated]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].prompts.length, 1);
  assert.equal(merged[0].prompts[0].id, "p1");
});

test("mo-ra0rim: moq-9anlj4ty HTML preview cards render sandboxed iframes in 2-col grid with lightbox zoom and prompt media", () => {
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const question = {
    id: "moq-9anlj4ty",
    issue_id: "mo-mbo3gd",
    title: "Select inline option preview card layout",
    status: "open",
    project: "DynacomSolutions/agent-foundry",
    thread_key: "hq0:t-af",
    prompts: [
      {
        id: "p-layout",
        prompt: "Pick the preferred card preview layout for Agent Foundry.",
        allow_free_text: true,
        media: [
          {
            kind: "image",
            url: "https://cdn.example.test/foundry-overview.png",
            alt: "Agent Foundry overview",
            caption: "Current dashboard",
          },
        ],
        options: [
          {
            id: "compact",
            label: "Compact card",
            description: "Dense metrics",
            preview: {
              html: "<!doctype html><html><body style='margin:0;padding:8px'><h3>Compact</h3></body></html>",
              aspect_ratio: "16/10",
              caption: "Compact card HTML preview",
            },
          },
          {
            id: "expanded",
            label: "Expanded card",
            description: "Spacious metrics",
            preview: {
              html: "<!doctype html><html><body style='margin:0;padding:8px'><h3>Expanded</h3></body></html>",
              caption: "Expanded card HTML preview",
            },
          },
        ],
      },
    ],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-moq-9anlj4ty",
      context: { chatKey: "hq0:t-af", threadId: "t-af", environmentId: "hq0", projectKey: "DynacomSolutions/agent-foundry", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [question],
      initialIssues: [],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  // Open Input tab (list-first) -> click question row
  findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  const row = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-9anlj4ty");
  assert.ok(row, "question row should render in list view");
  row.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();

  // Shell widens for preview grid, options use is-grid, and HTML previews render sandboxed iframes
  const shell = findOne(tree, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-shell"));
  assert.match(shell.props.className, /\bis-wide\b/);
  assert.match(shell.props.className, /\bis-preview-wide\b/);

  const optsGroup = findOne(tree, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-qopts"));
  assert.ok(optsGroup, "options group must render");
  assert.match(optsGroup.props.className, /\bis-grid\b/, "2 HTML preview options must auto-select grid layout");

  const previewIframes = findNodes(tree, (n) => n.type === "iframe" && n.props?.className === "mo-preview-iframe");
  assert.equal(previewIframes.length, 2, "both HTML preview options must render sandboxed iframes");
  assert.equal(previewIframes[0].props.sandbox, "");
  assert.match(previewIframes[0].props.srcDoc, /Compact/);
  assert.equal(previewIframes[1].props.sandbox, "");
  assert.match(previewIframes[1].props.srcDoc, /Expanded/);

  // Prompt external media image renders visibly
  const mediaImgs = findNodes(tree, (n) => n.type === "img" && n.props?.src === "https://cdn.example.test/foundry-overview.png");
  assert.equal(mediaImgs.length, 1, "external HTTPS prompt media image must render");

  // Zoom button on first HTML preview opens lightbox with sandboxed lightbox iframe
  const compactItem = findOne(tree, (n) => n.props?.["data-t3-pill-option-preview"] === "compact");
  assert.ok(compactItem, "compact preview item wrapper must exist");
  const htmlZoomBtn = findOne(compactItem, (n) => n.props?.className === "mo-preview-zoom-btn");
  assert.ok(htmlZoomBtn, "HTML option zoom button must exist");
  htmlZoomBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  const lightboxDialog = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true");
  assert.ok(lightboxDialog, "lightbox dialog must exist");
  assert.equal(lightboxDialog.type, "dialog", "lightbox must render as native <dialog> for top-layer stacking above sidebar");
  assert.equal(typeof lightboxDialog.props.onCancel, "function", "lightbox <dialog> must handle native cancel event");
  const lightboxIframe = findOne(tree, (n) => n.type === "iframe" && n.props?.className === "mo-preview-lightbox-iframe");
  assert.ok(lightboxIframe, "lightbox must render sandboxed iframe for HTML preview");
  assert.equal(lightboxIframe.props.sandbox, "");
  assert.match(lightboxIframe.props.srcDoc, /Compact/);

  // Native cancel closes lightbox cleanly
  let cancelPrevented = false;
  lightboxDialog.props.onCancel({ preventDefault() { cancelPrevented = true; }, stopPropagation() {} });
  assert.equal(cancelPrevented, true);
  tree = render();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true"), null);

  host.cleanup();
});

test("mo-ra0rim: unhydrated question stub (prompts: []) shows loading status, auto-hydrates via getQuestion, and retries cleanly on error", async () => {
  let attempt = 0;
  let resolveSecond = null;
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async getQuestion(id) {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("Transient 503");
      }
      return new Promise((resolve) => {
        resolveSecond = () => resolve({
          id,
          issue_id: "mo-mbo3gd",
          title: "Hydrated question",
          status: "open",
          project: "DynacomSolutions/agent-foundry",
          thread_key: "hq0:t-hyd",
          prompts: [
            {
              id: "p-hydrated",
              prompt: "Choose the visual direction.",
              allow_free_text: true,
              options: [
                { id: "opt-a", label: "Direction A" },
                { id: "opt-b", label: "Direction B" },
              ],
            },
          ],
        });
      });
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const stubQuestion = {
    id: "moq-stub-mbo3gd",
    issue_id: "mo-mbo3gd",
    title: "Hydrated question",
    status: "open",
    project: "DynacomSolutions/agent-foundry",
    thread_key: "hq0:t-hyd",
    prompts: [],
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mo-ra0rim-hydrate",
      context: { chatKey: "hq0:t-hyd", threadId: "t-hyd", environmentId: "hq0", projectKey: "DynacomSolutions/agent-foundry", scope: "thread" },
      initialExpanded: false,
      initialQuestions: [stubQuestion],
      initialIssues: [],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-stub-mbo3gd").props.onClick({ preventDefault() {}, stopPropagation() {} });

  // Frame 0 on opening stub: renders loading status immediately (never blank void) and triggers getQuestion
  tree = render();
  const loadingStatus = findOne(tree, (n) => n.props?.["data-t3-pill-question-body-fallback"] !== undefined);
  assert.ok(loadingStatus, "body status fallback must render instead of blank void");
  assert.match(collectText(loadingStatus), /Loading question details/);
  assert.equal(attempt, 1, "first getQuestion attempt must have started");

  // Wait for first attempt rejection -> renders error message + Retry button
  await new Promise((r) => setTimeout(r, 15));
  tree = render();
  const errorStatus = findOne(tree, (n) => n.props?.["data-t3-pill-question-body-fallback"] !== undefined);
  assert.ok(errorStatus);
  assert.match(collectText(errorStatus), /Unable to load question details/);
  const retryBtn = findOne(tree, (n) => n.props?.["data-t3-pill-hydrate-retry"] === "true");
  assert.ok(retryBtn, "Retry button must render after failed hydration");

  // Click Retry -> triggers second getQuestion attempt
  retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.equal(attempt, 2, "clicking Retry must trigger a fresh getQuestion call");
  assert.ok(typeof resolveSecond === "function", "second getQuestion promise should be pending");

  // Resolve hydrated payload -> prompts & options render visibly
  resolveSecond();
  await new Promise((r) => setTimeout(r, 15));
  tree = render();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-question-body-fallback"] !== undefined), null);
  const hydratedPrompt = findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-hydrated");
  assert.ok(hydratedPrompt, "hydrated prompt must render visibly");
  assert.match(collectText(hydratedPrompt), /Choose the visual direction/);
  assert.match(collectText(hydratedPrompt), /Direction A/);

  host.cleanup();
});

test("mo-c00mpg R2-1: automatic/project scope with thread context fetches unfiltered questions so project:null lineage approvals surface", async () => {
  const host = makeStatefulReact();
  const listQuestionsCalls = [];
  const orchId = "mcp:launch:borderbreak-orch";
  const childId = "thread:delegated-task:bb-worker";
  const nullProjectApproval = {
    id: "moq-broker-appr-1",
    title: "Allow pod memory raise",
    status: "open",
    project: null,
    approval: {
      title: "Allow pod memory raise",
      action: "resource_raise",
      subject: {
        thread: childId,
        lineage: [`hq0:${orchId}`],
      },
    },
  };
  const unrelatedNullProjectApproval = {
    id: "moq-other-broker-appr",
    title: "Unrelated approval",
    status: "open",
    project: null,
    approval: {
      title: "Unrelated approval",
      action: "resource_raise",
      subject: {
        thread: "thread:delegated-task:other-worker",
        lineage: ["hq0:mcp:launch:other-orch"],
      },
    },
  };
  const allServerQuestions = [nullProjectApproval, unrelatedNullProjectApproval];

  const fakeClient = {
    async listQuestions(params = {}) {
      listQuestionsCalls.push(params);
      // Simulate real Momento API behavior: passing a `project` filter drops `project: null` rows!
      if (params.project) {
        return allServerQuestions.filter((q) => q.project === params.project);
      }
      return allServerQuestions;
    },
    async loadPinnedFeedData() {
      return {
        project: "PsychoZone/Borderbreak",
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [],
        waitingTasks: [],
        treeThreadKeys: [],
        activeTreeIssueIds: [],
      };
    },
    startLiveUpdates() { return () => {}; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: {
        scope: "project",
        projectKey: "PsychoZone/Borderbreak",
        chatKey: `hq0:${orchId}`,
        threadId: orchId,
        environmentId: "hq0",
      },
      initialExpanded: true,
      initialTab: "approvals",
      disableLiveUpdates: false,
    });
    host.flush();
    return tree;
  };

  let tree = render();
  await new Promise((r) => setTimeout(r, 10));
  tree = render();

  assert.ok(listQuestionsCalls.length >= 1, "listQuestions must be called");
  assert.equal(listQuestionsCalls[0].project, null, "project scope with thread context must omit server-side project filter so project:null approvals reach lineage matching");

  const approvalRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-broker-appr-1");
  assert.ok(approvalRow, "project:null approval matching approval.subject.lineage must surface in automatic/project scope");
  const unrelatedRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-other-broker-appr");
  assert.equal(unrelatedRow, null, "unrelated project:null approval must stay filtered out");

  host.cleanup();
});

test("mo-c00mpg R2-4b: updating thread-chain keys causes subsequent refreshes to use the latest keys", async () => {
  const host = makeStatefulReact();
  const pinnedFeedCalls = [];
  let triggerLiveRefresh = null;

  const fakeClient = {
    async listQuestionsForThread() { return []; },
    async listQuestions() { return []; },
    async loadPinnedFeedData(params) {
      pinnedFeedCalls.push(params);
      return {
        project: "Org/Repo",
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [],
        waitingTasks: [],
        treeThreadKeys: [],
        activeTreeIssueIds: [],
      };
    },
    startLiveUpdates({ onRefresh }) {
      triggerLiveRefresh = onRefresh;
      return () => {};
    },
  };

  let currentContext = {
    scope: "thread",
    projectKey: "Org/Repo",
    chatKey: "hq0:mcp:launch:root",
    threadId: "mcp:launch:root",
    environmentId: "hq0",
    threadChainKeys: ["hq0:child-1"],
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: currentContext,
      disableLiveUpdates: false,
    });
    host.flush();
    return tree;
  };

  render();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pinnedFeedCalls.length, 1);
  assert.deepEqual(pinnedFeedCalls[0].subtaskThreadKeys, ["hq0:child-1"]);

  // Update context with newly discovered sibling/descendant/ancestor keys
  currentContext = {
    ...currentContext,
    threadChainKeys: ["hq0:child-1", "hq0:child-2"],
    ancestorThreadKeys: ["hq0:grandparent-0"],
    siblingThreadKeys: ["hq0:sibling-3"],
  };
  render();
  await new Promise((r) => setTimeout(r, 10));

  // Trigger a live refresh and verify it carries the updated thread-chain keys (not stale ["hq0:child-1"])
  assert.equal(typeof triggerLiveRefresh, "function");
  triggerLiveRefresh();
  await new Promise((r) => setTimeout(r, 10));

  const latestCall = pinnedFeedCalls[pinnedFeedCalls.length - 1];
  assert.deepEqual(
    [...latestCall.subtaskThreadKeys].sort(),
    ["hq0:child-1", "hq0:child-2", "hq0:grandparent-0", "hq0:sibling-3"],
  );

  host.cleanup();
});

test("mo-waz2ge/mo-rr0n3q: single transient 503/network blip retries silently and never flashes Momento sync paused", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let calls = 0;
  let failRemaining = 0;
  const cachedQuestion = {
    id: "q-cached-retry",
    title: "Cached question",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (failRemaining > 0) {
        failRemaining -= 1;
        const err = new Error("Service Unavailable");
        err.status = 503;
        throw err;
      }
      return [cachedQuestion];
    },
    async listIssues() {
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls, 1);

  // Trigger a single transient 503 blip -> silent retry after ~500ms succeeds with no banner ever shown.
  failRemaining = 1;
  onRefresh();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 2);
  const midTree = renderPill();
  assert.equal(findOne(midTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  await new Promise((r) => setTimeout(r, 650));
  const recoveredTree = renderPill();
  assert.ok(calls >= 3, "silent retry must have fired and recovered");
  assert.equal(findOne(recoveredTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
  assert.equal(findNodes(recoveredTree, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 1);

  host.cleanup();
});

test("mo-waz2ge/mo-rr0n3q: persistent transient failure exhausts silent retries and surfaces Momento sync paused", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let calls = 0;
  let shouldFail = false;
  const cachedQuestion = {
    id: "q-cached-persist",
    title: "Cached question",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (shouldFail) {
        const err = new Error("Bad Gateway");
        err.status = 502;
        throw err;
      }
      return [cachedQuestion];
    },
    async listIssues() {
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      silentRetryDelays: [15, 25, 35, 45, 55, 65],
      silentRetryRandom: () => 0,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls, 1);

  shouldFail = true;
  onRefresh();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 2);
  // Wait for all 6 silent retries (15+25+35+45+55+65 = 240ms) to exhaust without re-rendering mid-flight
  // (makeStatefulReact returns a fresh useCallback ref on render).
  await new Promise((r) => setTimeout(r, 420));
  assert.equal(calls, 8, "initial failed refresh + 6 silent retries");
  const pausedTree = renderPill();
  const errBar = findOne(pausedTree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  assert.ok(errBar);
  assert.equal(findOne(pausedTree, (n) => n.props?.className?.includes("t3-np-load-error-text"))?.props?.children, "Momento sync paused");

  // Recovery clears both the banner and the retry counter.
  shouldFail = false;
  onRefresh();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  host.cleanup();
});

test("mo-waz2ge/mo-rr0n3q: auth errors (401/403) surface immediately without silent retry", async () => {
  for (const status of [401, 403]) {
    const host = makeStatefulReact();
    let onRefresh;
    let calls = 0;
    let shouldFail = false;
    const cachedQuestion = {
      id: `q-cached-auth-${status}`,
      title: "Cached question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
    };
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        calls += 1;
        if (shouldFail) {
          const err = new Error(`HTTP ${status}`);
          err.status = status;
          throw err;
        }
        return [cachedQuestion];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls, 1);

    shouldFail = true;
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, 2, `${status} must not trigger silent retry`);
    const pausedTree = renderPill();
    const errBar = findOne(pausedTree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBar, `${status} must surface Momento sync paused immediately`);
    assert.equal(pausedReason(pausedTree), `HTTP ${status}`);

    host.cleanup();
  }
});

test("mo-waz2ge/mo-rr0n3q: unmount cancels pending silent retry timer cleanly", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let calls = 0;
  let shouldFail = false;
  const cachedQuestion = {
    id: "q-cached-unmount",
    title: "Cached question",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (shouldFail) {
        const err = new Error("Gateway Timeout");
        err.status = 504;
        throw err;
      }
      return [cachedQuestion];
    },
    async listIssues() {
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls, 1);

  shouldFail = true;
  onRefresh();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 2);

  // Unmount before the 500ms silent retry timer fires.
  host.cleanup();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(calls, 2, "unmount must cancel pending silent retry timer");
});

test("mo-rr0n3q R1-1: feed auth failure (401/403/auth_backoff) is never masked by questions 503 or 200 (auto or manual retry)", async () => {
  // Case A: questions 503 + feed 403 -> immediate banner, no silent retry.
  {
    const host = makeStatefulReact();
    let onRefresh;
    let qCalls = 0;
    let failMode = "ok";
    const cachedQuestion = {
      id: "q-r1-1a",
      title: "Cached question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
    };
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        qCalls += 1;
        if (failMode === "q503_f403") {
          const err = new Error("Questions HTTP 503");
          err.status = 503;
          throw err;
        }
        return [cachedQuestion];
      },
      async listIssues() {
        if (failMode === "q503_f403") {
          const err = new Error("Feed HTTP 403");
          err.status = 403;
          throw err;
        }
        return [];
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        return () => {};
      },
    };
    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(qCalls, 1);

    failMode = "q503_f403";
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(qCalls, 2);
    const tree = renderPill();
    const errBar = findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBar, "questions 503 + feed 403 must immediately surface auth banner");
    assert.equal(pausedReason(tree), "Feed HTTP 403");
    await new Promise((r) => setTimeout(r, 20));
    const callsAfterRender = qCalls;
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(qCalls, callsAfterRender, "auth error on feed must not schedule silent retry");
    host.cleanup();
  }

  // Case B: questions 200 + feed 401 (auto) and questions 200 + feed 403 (manual Retry) -> immediate banner.
  {
    const host = makeStatefulReact();
    let onRefresh;
    let feedErr = null;
    const cachedQuestion = {
      id: "q-r1-1b",
      title: "Cached question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
    };
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        return [cachedQuestion];
      },
      async listIssues() {
        if (feedErr) throw feedErr;
        return [];
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        return () => {};
      },
    };
    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));

    const err401 = new Error("Feed HTTP 401");
    err401.status = 401;
    feedErr = err401;
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    const tree401 = renderPill();
    const errBar401 = findOne(tree401, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBar401, "questions 200 + feed 401 must surface auth banner");
    assert.equal(pausedReason(tree401), "Feed HTTP 401");

    // Click manual Retry while feed returns 403 and questions returns 200.
    const err403 = new Error("Feed HTTP 403");
    err403.status = 403;
    feedErr = err403;
    const retryBtn = findOne(errBar401, (n) => n.type === "button" && typeof n.props?.onClick === "function");
    assert.ok(retryBtn, "retry button must be present");
    await retryBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    const tree403 = renderPill();
    const errBar403 = findOne(tree403, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBar403, "manual Retry with questions 200 + feed 403 must keep auth banner visible");
    assert.equal(pausedReason(tree403), "Feed HTTP 403");
    // Also verify feed auth_backoff with questions 200 surfaces immediately.
    // Wait for any re-render-triggered fetch from non-memoized makeStatefulReact to settle first.
    await new Promise((r) => setTimeout(r, 20));
    const errBackoff = new Error("auth_backoff");
    errBackoff.code = "auth_backoff";
    feedErr = errBackoff;
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    const treeBackoff = renderPill();
    const errBarBackoff = findOne(treeBackoff, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBarBackoff, "questions 200 + feed auth_backoff must surface auth banner immediately");
    assert.equal(pausedReason(treeBackoff), "auth_backoff");
    host.cleanup();
  }
});

test("mo-rr0n3q R1-2: overlapping refresh race where older 503 finishes before slow newer 403 never spawns a retry that masks 403", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let calls = 0;
  let resolveSlow403 = null;
  const cachedQuestion = {
    id: "q-r1-2",
    title: "Cached question",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (calls === 1) return [cachedQuestion];
      if (calls === 2) {
        // Older 503 finishes quickly while call 3 is already in flight.
        await new Promise((r) => setTimeout(r, 10));
        const err = new Error("Questions HTTP 503");
        err.status = 503;
        throw err;
      }
      if (calls === 3) {
        // Newer 403 finishes slowly (~650ms later, past the 500ms retry window).
        await new Promise((r) => {
          resolveSlow403 = r;
        });
        const err = new Error("Questions HTTP 403");
        err.status = 403;
        throw err;
      }
      // If a stale retry were spawned, it would return 200 and mask the 403!
      return [cachedQuestion];
    },
    async listIssues() {
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls, 1);

  // Start older 503 refresh, then verify R5-1 coalescing prevents a competing SSE refresh
  // from superseding it while in-flight.
  onRefresh();
  onRefresh();
  assert.equal(calls, 2, "R5-1: back-to-back SSE onRefresh calls must coalesce while a refresh is in-flight");

  // Wait for the older 503 refresh to settle and enter silent retry grace, then trigger a
  // superseding manual Retry that returns a slow 403.
  await new Promise((r) => setTimeout(r, 30));
  const retryTree = renderPill();
  const retryBtn = findOne(retryTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
  if (retryBtn) {
    void retryBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
  } else {
    // Still inside silent grace window — wait until the 3rd request fires on retry timer.
    await new Promise((r) => setTimeout(r, 550));
  }
  assert.equal(calls, 3, "slow 403 refresh must start after coalesced 503 settles");

  // Wait past the 500ms silent retry window so any leaked retry from call 2 would have fired.
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(calls, 3, "older 503 must be ignored and must not spawn a 4th retry refresh");

  // Complete the newer 403 refresh.
  resolveSlow403();
  await new Promise((r) => setTimeout(r, 20));
  const tree = renderPill();
  const errBar = findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  assert.ok(errBar, "newer 403 must surface Momento sync paused banner");
  assert.equal(pausedReason(tree), "Questions HTTP 403");
  host.cleanup();
});

test("mo-rr0n3q R1-3: aborting a pending silent retry cancels timer immediately and resets retry delay to 250ms", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let calls = 0;
  let shouldFail = false;
  let liveDisabled = false;
  const scheduledDelays = [];
  const clearedIds = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const cachedQuestion = {
    id: "q-r1-3",
    title: "Cached question",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (shouldFail) {
        const err = new Error("Questions HTTP 503");
        err.status = 503;
        throw err;
      }
      return [cachedQuestion];
    },
    async listIssues() {
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      disableLiveUpdates: liveDisabled,
      silentRetryRandom: () => 0,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  try {
    renderPill();
    await new Promise((r) => origSetTimeout(r, 15));
    assert.equal(calls, 1);

    globalThis.setTimeout = (fn, ms, ...args) => {
      const id = origSetTimeout(fn, ms, ...args);
      if (ms === 250 || ms === 500 || ms === 1000) {
        scheduledDelays.push({ id, ms });
      }
      return id;
    };
    globalThis.clearTimeout = (id) => {
      clearedIds.push(id);
      return origClearTimeout(id);
    };

    // Trigger 503 -> schedules 250ms silent retry.
    shouldFail = true;
    onRefresh();
    await new Promise((r) => origSetTimeout(r, 20));
    assert.equal(scheduledDelays.length, 1);
    assert.equal(scheduledDelays[0].ms, 250);

    // Abort the live-update effect (simulating live updates teardown / abort).
    liveDisabled = true;
    renderPill();
    assert.ok(
      clearedIds.includes(scheduledDelays[0].id),
      "aborting must cancel the pending 250ms retry timer immediately",
    );

    // Re-enable live updates while still failing -> must restart at 250ms, not 500ms.
    liveDisabled = false;
    renderPill();
    await new Promise((r) => origSetTimeout(r, 20));
    assert.equal(scheduledDelays.length, 2);
    assert.equal(
      scheduledDelays[1].ms,
      250,
      "retry delay after abort must reset to 250ms rather than inheriting 500ms",
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    host.cleanup();
  }
});

test("mo-ajjo9e (supersedes mo-rr0n3q R1-4): uncached Thread B silently retries on transient 503 without flashing Momento unavailable or leaking Thread A items", async () => {
  const host = makeStatefulReact();
  let calls = 0;
  let currentThread = "t-A";
  let threadBFailRemaining = 2;
  const threadAQuestion = {
    id: "q-thread-a",
    title: "Thread A question",
    status: "open",
    thread_key: "hq0:t-A",
    prompts: [{ id: "p-a", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
  };
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (currentThread === "t-A") {
        return [threadAQuestion];
      }
      if (threadBFailRemaining > 0) {
        threadBFailRemaining -= 1;
        const err = new Error("Questions HTTP 503");
        err.status = 503;
        throw err;
      }
      return [];
    },
    async listIssues() {
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      silentRetryDelays: [20, 30, 40],
      silentRetryRandom: () => 0,
      context: {
        chatKey: `hq0:${currentThread}`,
        threadId: currentThread,
        environmentId: "hq0",
        scope: "thread",
      },
    });
    host.flush();
    return t;
  };

  // Warm cache on Thread A.
  renderPill();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1);
  const treeA = renderPill();
  assert.equal(findNodes(treeA, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 1);
  await new Promise((r) => setTimeout(r, 20));

  // Switch to uncached Thread B whose initial refresh returns 503 twice then recovers with 0 items.
  currentThread = "t-B";
  renderPill();
  await new Promise((r) => setTimeout(r, 15));
  const midTreeB = renderPill();
  assert.equal(findOne(midTreeB, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null, "Thread B must NOT flash load error during grace window");
  assert.equal(findNodes(midTreeB, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 0, "Thread A items must NEVER leak into Thread B");

  // Wait for silent retries to recover cleanly.
  await new Promise((r) => setTimeout(r, 160));
  const recoveredTreeB = renderPill();
  assert.equal(findOne(recoveredTreeB, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
  assert.equal(threadBFailRemaining, 0, "silent retries should have recovered Thread B");
  host.cleanup();
});

test("mo-ajjo9e: default silent retry schedule covers 8-10s grace window with fast jittered backoff", () => {
  assert.equal(REFRESH_SILENT_RETRY_DELAYS_MS[0], 250);
  const minTotal = REFRESH_SILENT_RETRY_DELAYS_MS.reduce(
    (sum, _, i) => sum + computeSilentRetryDelayMs(i, { random: () => 0 }),
    0,
  );
  const maxTotal = REFRESH_SILENT_RETRY_DELAYS_MS.reduce(
    (sum, _, i) => sum + computeSilentRetryDelayMs(i, { random: () => 1 }),
    0,
  );
  assert.equal(minTotal, 7750);
  assert.ok(maxTotal >= 8500 && maxTotal <= 10_000, `expected maxTotal in 8.5s..10s, got ${maxTotal}`);
  assert.equal(computeSilentRetryDelayMs(REFRESH_SILENT_RETRY_DELAYS_MS.length, { random: () => 0.5 }), null);
});

test("mo-ajjo9e: 0-item scope silently retries transient 502/503/network errors and only pauses after grace window exhaustion", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let calls = 0;
  let failErr = null;
  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (failErr) throw failErr;
      return [];
    },
    async listIssues() {
      if (failErr) throw failErr;
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      silentRetryDelays: [15, 20, 25],
      silentRetryRandom: () => 0,
      context: { chatKey: "hq0:t-empty", threadId: "t-empty", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  // Initial clean load with 0 items.
  renderPill();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls, 1);

  // Persistent transient 503 stays silent mid-window, then surfaces Momento unavailable after exhaustion.
  const err503 = new Error("Service Unavailable");
  err503.status = 503;
  failErr = err503;
  onRefresh();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  await new Promise((r) => setTimeout(r, 160));
  assert.ok(calls >= 5, `expected initial + 3 silent retries, got ${calls}`);
  const exhaustedTree = renderPill();
  const errBar = findOne(exhaustedTree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  assert.ok(errBar, "exhausted retries on 0-item scope must surface load error");

  // Network recovery clears the error immediately.
  failErr = null;
  onRefresh();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
  host.cleanup();
});

test("mo-ajjo9e: non-transient 4xx errors (400/404/422) surface immediately without silent retry", async () => {
  for (const status of [400, 404, 422]) {
    const host = makeStatefulReact();
    let onRefresh;
    let calls = 0;
    let shouldFail = false;
    const cachedQuestion = {
      id: `q-4xx-${status}`,
      title: "Cached question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
    };
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        calls += 1;
        if (shouldFail) {
          const err = new Error(`HTTP ${status}`);
          err.status = status;
          throw err;
        }
        return [cachedQuestion];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        silentRetryDelays: [20, 30, 40],
        silentRetryRandom: () => 0,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls, 1);

    shouldFail = true;
    onRefresh();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls, 2, `${status} must not trigger silent retry`);
    const tree = renderPill();
    const errBar = findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBar, `${status} must surface Momento sync paused immediately`);
    assert.equal(pausedReason(tree), `HTTP ${status}`);
    const callsAfterErr = calls;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, callsAfterErr, `${status} must not schedule delayed retries`);
    host.cleanup();
  }
});

test("mo-ajjo9e R1-2: incoming SSE event does NOT clear active 403/503 loadError until data refresh succeeds", async () => {
  // Case A: continuing 403 must stay visible when unrelated SSE events arrive, then clear on refresh success.
  {
    const host = makeStatefulReact();
    let onRefresh;
    let onEvent;
    let shouldFail = false;
    const cachedQuestion = {
      id: "q-sse-keep-403",
      title: "Cached question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
    };
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        if (shouldFail) {
          const err = new Error("HTTP 403");
          err.status = 403;
          throw err;
        }
        return [cachedQuestion];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        onEvent = opts.onEvent;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));

    shouldFail = true;
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), "403 must surface banner");

    // Unrelated SSE event must NOT hide active 403 loadError.
    onEvent({ kind: "issue.updated" }, "evt-1", "issue.updated");
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      "SSE event must not clear active 403 loadError",
    );

    // Only a succeeding data refresh clears loadError.
    // Wait for any re-render-triggered fetch from non-memoized makeStatefulReact to settle first.
    await new Promise((r) => setTimeout(r, 20));
    shouldFail = false;
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      "successful data refresh must clear loadError",
    );
    host.cleanup();
  }

  // Case B: regular SSE events during persistent 503 outage must NOT reset silent retry attempts.
  {
    const host = makeStatefulReact();
    let onRefresh;
    let onEvent;
    let calls = 0;
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        calls += 1;
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      },
      async listIssues() {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        onEvent = opts.onEvent;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        silentRetryDelays: [15, 15],
        silentRetryJitterMs: 0,
        context: { chatKey: "hq0:t-503", threadId: "t-503", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 10));
    onEvent({ kind: "issue.updated" }, "evt-503-1", "issue.updated");
    await new Promise((r) => setTimeout(r, 20));
    onEvent({ kind: "issue.updated" }, "evt-503-2", "issue.updated");
    await new Promise((r) => setTimeout(r, 60));

    assert.ok(calls >= 3, `expected silent retries to exhaust despite SSE events, got ${calls} calls`);
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      "persistent 503 outage must surface even when regular SSE events arrive",
    );
    host.cleanup();
  }
});

test("mo-ajjo9e R1-3: switching projects clears previous project's cached questions and tasks during outage", async () => {
  const host = makeStatefulReact();
  let currentProject = "org/project-a";
  let shouldFail = false;

  const client = {
    resetAuthBackoff() {},
    async listQuestions({ project }) {
      if (shouldFail) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      if (project === "org/project-a" || !project) {
        return [{
          id: "q-proj-a",
          title: "Project A secret question",
          project: "org/project-a",
          status: "open",
          prompts: [{ id: "p-1", prompt: "Proceed?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      }
      return [];
    },
    async listIssues({ project }) {
      if (shouldFail) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      if (project === "org/project-a") {
        return [{
          id: "mo-proj-a",
          title: "Project A active task",
          project: "org/project-a",
          status: "in_progress",
        }];
      }
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      silentRetryDelays: [100, 100],
      silentRetryJitterMs: 0,
      context: { scope: "project", projectKey: currentProject, chatKey: "" },
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 25));
  const treeA = renderPill();
  assert.ok(treeA, "project A pill should render with cached items");
  assert.equal(findOne(treeA, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  // Switch to project B during a 503 outage (silent retry active).
  shouldFail = true;
  currentProject = "org/project-b";
  const treeBImmediate = renderPill();
  assert.equal(treeBImmediate, null, "project B must NOT show project A cached items immediately on switch");

  await new Promise((r) => setTimeout(r, 30));
  const treeBDuringRetry = renderPill();
  assert.equal(treeBDuringRetry, null, "project B must NOT show project A cached items during silent retry outage");
  host.cleanup();
});

test("mo-ajjo9e R1-4: SSE-only 401/403/404/422 errors surface promptly and feed-only 404 is not swallowed", async () => {
  for (const status of [401, 403, 404, 422]) {
    const host = makeStatefulReact();
    let onError;
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        return [{
          id: `q-sse-${status}`,
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-1",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onError = opts.onError;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

    const err = new Error(`SSE HTTP ${status}`);
    err.status = status;
    onError(err);
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      `SSE-only HTTP ${status} must surface Momento sync paused promptly`,
    );
    host.cleanup();
  }

  // Feed-only 404 must NOT be masked by a successful questions request.
  {
    const host = makeStatefulReact();
    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        return [{
          id: "q-feed-404",
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-feed",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      },
      async listIssues() {
        const err = new Error("Feed Not Found");
        err.status = 404;
        throw err;
      },
      startLiveUpdates() {
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-feed", threadId: "t-feed", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      "feed-only HTTP 404 must surface Momento sync paused even when questions succeed",
    );
    host.cleanup();
  }
});

test("mo-ajjo9e R2-1: switching projectName without projectKey clears previous project's cached items during outage", async () => {
  const host = makeStatefulReact();
  let currentProjectName = "alpha";
  let failOutage = false;

  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (failOutage) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      return [{
        id: "q-alpha-name",
        title: "Alpha question",
        status: "open",
        project: "alpha",
        prompts: [{ id: "p-1", prompt: "Ship?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async loadPinnedFeedData() {
      if (failOutage) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      return {
        project: currentProjectName,
        hasCompleteCounts: true,
        scopedItems: [{ id: "mo-alpha-1", title: "Alpha task", status: "in_progress", project: "alpha" }],
        activeTasks: [{ id: "mo-alpha-1", title: "Alpha task", status: "in_progress", project: "alpha" }],
        waitingTasks: [],
      };
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { scope: "project", projectName: currentProjectName },
      silentRetryDelays: [20],
      silentRetryJitterMs: 0,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 20));
  const alphaTree = renderPill();
  assert.ok(alphaTree, "alpha project pill should render with loaded items");
  assert.equal(findOne(alphaTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  // Switch projectName only (no explicit projectKey) during a 503 outage.
  failOutage = true;
  currentProjectName = "beta";
  assert.equal(renderPill(), null, "previous project's cached items must NOT leak immediately when projectName changes");
  await new Promise((r) => setTimeout(r, 15));
  const betaTree = renderPill();
  assert.equal(betaTree, null, "previous project's cached items must NOT leak when projectName changes during outage");
  host.cleanup();
});

test("mo-ajjo9e R2-2: persistent 503 outage surfaces warning even when unrelated onRefresh events arrive", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
  };
  const host = makeStatefulReact();
  t.after(() => host.cleanup());
  let onRefresh;
  let shouldFail = false;
  let calls = 0;

  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      calls += 1;
      if (shouldFail) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      return [{
        id: "q-r2-2",
        title: "Cached question",
        status: "open",
        thread_key: "hq0:t-r2-2",
        prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      if (shouldFail) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const retryDelays = [80, 80];
  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-r2-2", threadId: "t-r2-2", environmentId: "hq0", scope: "thread" },
      silentRetryDelays: retryDelays,
      silentRetryJitterMs: 0,
    });
    host.flush();
    return t;
  };

  renderPill();
  await advance(0);
  assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  shouldFail = true;
  const callsBeforeOutage = calls;
  onRefresh();
  await advance(0);
  // Deliver unrelated events strictly inside backoff, even on a busy runner.
  for (const [attempt, delay] of retryDelays.entries()) {
    for (let i = 0; i < 3; i++) {
      await advance(delay / 4);
      onRefresh();
      await advance(0);
      assert.equal(calls - callsBeforeOutage, attempt + 1, "no read before the retry deadline");
    }
    await advance(delay / 4);
  }
  const callsDuringOutage = calls - callsBeforeOutage;

  assert.ok(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    "persistent 503 outage must surface Momento sync paused despite unrelated onRefresh events",
  );
  assert.equal(
    callsDuringOutage,
    3,
    `expected initial + 2 silent retries during active backoff window, got ${callsDuringOutage}`,
  );
});

test("mo-ajjo9e R2-3 (updated mo-0zt8p0 R1 #2): non-auth SSE 400/404/422 clear on REST sync while SSE 401/403 persist until SSE open", async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const isAuthStatus = status === 401 || status === 403;
    const host = makeStatefulReact();
    let onError;
    let onOpen;
    let onRefresh;

    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        return [{
          id: `q-r2-3-${status}`,
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-r2-3",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onError = opts.onError;
        onOpen = opts.onOpen;
        onRefresh = opts.onRefresh;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-r2-3", threadId: "t-r2-3", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));

    const err = new Error(`SSE HTTP ${status}`);
    err.status = status;
    onError(err);
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      `SSE HTTP ${status} must surface warning`,
    );

    // Successful REST polling clears non-auth streamError, but preserves SSE auth errors (401/403).
    onRefresh();
    await new Promise((r) => setTimeout(r, 20));
    if (isAuthStatus) {
      assert.ok(
        findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
        `successful REST polling must preserve SSE HTTP ${status} auth warning until stream opens`,
      );
      onOpen();
      assert.equal(
        findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
        null,
        `SSE onOpen must clear SSE HTTP ${status} auth warning`,
      );
    } else {
      assert.equal(
        findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
        null,
        `successful REST polling must clear stuck SSE HTTP ${status} warning`,
      );
    }

    // Transient / token_backoff SSE errors must never set streamError.
    const transientErr = new Error("Momento token exchange temporarily unavailable");
    transientErr.code = "token_backoff";
    transientErr.transient = true;
    onError(transientErr);
    assert.equal(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      "transient token_backoff SSE error must not surface warning",
    );

    // Healthy SSE open also clears the stream error.
    onError(err);
    onOpen();
    assert.equal(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      `healthy SSE open must clear SSE HTTP ${status} warning`,
    );
    host.cleanup();
  }
});

test("mo-ajjo9e R2-4: feed-only 503 failures silently retry and surface warning even when questions succeed", async () => {
  const host = makeStatefulReact();
  let feedCalls = 0;

  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      return [{
        id: "q-feed-503",
        title: "Open question",
        status: "open",
        thread_key: "hq0:t-feed-503",
        prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      feedCalls += 1;
      const err = new Error("Feed Service Unavailable");
      err.status = 503;
      throw err;
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-feed-503", threadId: "t-feed-503", environmentId: "hq0", scope: "thread" },
      silentRetryDelays: [15, 15],
      silentRetryJitterMs: 0,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    null,
    "feed-only 503 should stay silent during retry grace window",
  );

  await new Promise((r) => setTimeout(r, 70));
  assert.ok(feedCalls >= 3, `expected initial + 2 silent retries for feed-only 503, got ${feedCalls}`);
  assert.ok(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    "feed-only 503 must surface Momento sync paused after silent retries are exhausted",
  );
  host.cleanup();
});

test("mo-ajjo9e R3-1: grace-period timing ignores unrelated SSE onRefresh during in-flight retry and enforces wall-clock 8s min / 10s max bounds", async () => {
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let fakeNow = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();

  Date.now = () => fakeNow;
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { fn, at: fakeNow + Math.max(0, ms) });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  const flushMicrotasks = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  };
  const advanceToNextTimer = async () => {
    let nextId = null;
    let nextTimer = null;
    for (const [id, t] of timers.entries()) {
      if (!nextTimer || t.at < nextTimer.at) {
        nextId = id;
        nextTimer = t;
      }
    }
    if (!nextTimer) return false;
    timers.delete(nextId);
    fakeNow = Math.max(fakeNow, nextTimer.at);
    nextTimer.fn();
    await flushMicrotasks();
    return true;
  };

  const makeMemoStatefulReact = () => {
    const host = makeStatefulReact();
    const cbSlots = [];
    let cbIdx = 0;
    const origReset = host.reset;
    host.reset = () => {
      cbIdx = 0;
      origReset();
    };
    host.React.useCallback = (fn, deps) => {
      const i = cbIdx++;
      const prev = cbSlots[i];
      if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
        && deps.length === prev.deps.length
        && deps.every((d, j) => Object.is(d, prev.deps[j]))) {
        return prev.fn;
      }
      cbSlots[i] = { fn, deps };
      return fn;
    };
    return host;
  };

  try {
    // Part A: 6.2s outage with unrelated onRefresh while a retry is in-flight must NOT trigger warning early.
    const hostA = makeMemoStatefulReact();
    let onRefreshA;
    let shouldFailA = false;
    let callsA = 0;
    let deferredResolve = null;

    const clientA = {
      resetAuthBackoff() {},
      listQuestions() {
        callsA += 1;
        if (deferredResolve) {
          return new Promise((resolve, reject) => {
            deferredResolve = { resolve, reject };
          });
        }
        if (shouldFailA) {
          const err = new Error("HTTP 503");
          err.status = 503;
          return Promise.reject(err);
        }
        return Promise.resolve([{
          id: "q-r3-1a",
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-r3-1a",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }]);
      },
      listIssues() {
        return Promise.resolve([]);
      },
      startLiveUpdates(opts) {
        onRefreshA = opts.onRefresh;
        return () => {};
      },
    };

    const fixedRandom = () => 0;
    const renderA = () => {
      hostA.reset();
      const t = NativeBottomPill({
        React: hostA.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: clientA,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-r3-1a", threadId: "t-r3-1a", environmentId: "hq0", scope: "thread" },
        silentRetryRandom: fixedRandom,
      });
      hostA.flush();
      return t;
    };

    renderA();
    await flushMicrotasks();
    assert.equal(findOne(renderA(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

    // Start 6.2s outage.
    shouldFailA = true;
    onRefreshA();
    await flushMicrotasks();
    const callsAtStart = callsA;

    // Advance retries while keeping wall-clock <= 6200ms, firing onRefresh during in-flight retry.
    const outageStart = fakeNow;
    await advanceToNextTimer(); // ~250ms
    // Make the next retry stay in-flight while unrelated SSE onRefresh events arrive.
    deferredResolve = true;
    await advanceToNextTimer(); // ~750ms
    const inFlight = deferredResolve;
    assert.equal(typeof inFlight?.reject, "function");
    const callsBeforeNoise = callsA;
    onRefreshA();
    onRefreshA();
    onRefreshA();
    await flushMicrotasks();
    assert.equal(callsA, callsBeforeNoise, "unrelated onRefresh during in-flight retry must be ignored");
    // Resolve in-flight retry with 503 at t=3010ms.
    fakeNow = outageStart + 3010;
    deferredResolve = null;
    const err3010 = new Error("HTTP 503");
    err3010.status = 503;
    inFlight.reject(err3010);
    await flushMicrotasks();
    assert.equal(
      findOne(renderA(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      "transient outage must NOT surface warning at 3.01s",
    );
    // Recover at 6.2s.
    fakeNow = outageStart + 6200;
    shouldFailA = false;
    assert.ok(await advanceToNextTimer());
    assert.equal(
      findOne(renderA(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      "outage recovering at 6.2s must never surface warning",
    );
    assert.ok(callsA > callsAtStart);
    hostA.cleanup();

    // Part B: Slow failing responses exceeding 10s wall-clock must surface warning even with retries remaining.
    timers.clear();
    const hostB = makeMemoStatefulReact();
    let onRefreshB;
    let shouldFailB = false;
    let slowCallsB = 0;

    const clientB = {
      resetAuthBackoff() {},
      listQuestions() {
        if (shouldFailB) {
          slowCallsB += 1;
          fakeNow += 5500; // simulate slow 5.5s response
          const err = new Error("HTTP 503");
          err.status = 503;
          return Promise.reject(err);
        }
        return Promise.resolve([{
          id: "q-r3-1b",
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-r3-1b",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }]);
      },
      listIssues() {
        return Promise.resolve([]);
      },
      startLiveUpdates(opts) {
        onRefreshB = opts.onRefresh;
        return () => {};
      },
    };

    const fixedRandomB = () => 0;
    const renderB = () => {
      hostB.reset();
      const t = NativeBottomPill({
        React: hostB.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: clientB,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-r3-1b", threadId: "t-r3-1b", environmentId: "hq0", scope: "thread" },
        silentRetryRandom: fixedRandomB,
      });
      hostB.flush();
      return t;
    };

    renderB();
    await flushMicrotasks();
    shouldFailB = true;
    onRefreshB(); // 1st slow failure (started t=0, fails t=5.5s => elapsed=5.5s < 9.5s ceiling, deadline armed at +4s)
    await flushMicrotasks();
    assert.equal(findOne(renderB(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
    assert.ok(await advanceToNextTimer()); // 2nd slow failure (started t=5.75s, fails t=11.25s >= 9.5s ceiling)
    assert.ok(
      findOne(renderB(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      "slow responses past hard grace ceiling must surface warning immediately from request start",
    );
    assert.equal(slowCallsB, 2, `expected warning after 2 slow attempts (elapsed from start >= 9.5s), got ${slowCallsB}`);
    hostB.cleanup();
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
});

test("mo-ajjo9e R3-2: workspace-only switch (projectId/workspaceRoot/projectCwd/cwd) clears previous project's cached items during outage", async () => {
  const cases = [
    { name: "projectId", alpha: { projectId: "proj-alpha" }, beta: { projectId: "proj-beta" } },
    { name: "workspaceRoot", alpha: { workspaceRoot: "/work/alpha" }, beta: { workspaceRoot: "/work/beta" } },
    { name: "projectCwd", alpha: { projectCwd: "/cwd/alpha" }, beta: { projectCwd: "/cwd/beta" } },
    { name: "cwd", alpha: { cwd: "/dir/alpha" }, beta: { cwd: "/dir/beta" } },
  ];

  for (const tc of cases) {
    const host = makeStatefulReact();
    let currentCtx = { scope: "project", ...tc.alpha };
    let failOutage = false;

    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        if (failOutage) {
          const err = new Error("HTTP 503");
          err.status = 503;
          throw err;
        }
        return [{
          id: `q-${tc.name}-alpha`,
          title: "Alpha question",
          status: "open",
          prompts: [{ id: "p-1", prompt: "Ship?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      },
      async loadPinnedFeedData() {
        if (failOutage) {
          const err = new Error("HTTP 503");
          err.status = 503;
          throw err;
        }
        return {
          project: "alpha",
          hasCompleteCounts: true,
          scopedItems: [{ id: `mo-${tc.name}-1`, title: "Alpha task", status: "in_progress", project: "alpha" }],
          activeTasks: [{ id: `mo-${tc.name}-1`, title: "Alpha task", status: "in_progress", project: "alpha" }],
          waitingTasks: [],
        };
      },
      startLiveUpdates() {
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: currentCtx,
        silentRetryDelays: [20],
        silentRetryJitterMs: 0,
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(renderPill(), `${tc.name}: alpha should render with loaded items`);

    failOutage = true;
    currentCtx = { scope: "project", ...tc.beta };
    assert.equal(renderPill(), null, `${tc.name}: switching workspace must clear alpha's cached items immediately`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(renderPill(), null, `${tc.name}: alpha's cached items must NOT reappear while beta requests fail`);
    host.cleanup();
  }
});

test("mo-ajjo9e R3-3: loadPinnedFeedData propagates inbox 403/503 and project lookup 403/503 errors", async () => {
  for (const status of [403, 503]) {
    // Inbox scope: orchestrator-status failure must propagate.
    const inboxClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/v1/projects") {
          return new Response(JSON.stringify({ items: [{ key: "org/alpha", name: "alpha" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (parsed.pathname.includes("/orchestrator-status")) {
          return new Response(JSON.stringify({ error: `HTTP ${status}` }), {
            status,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      },
    });
    await assert.rejects(
      () => inboxClient.loadPinnedFeedData({ scope: "inbox" }),
      (err) => err?.status === status,
      `inbox loadPinnedFeedData must propagate HTTP ${status}`,
    );

    // Project scope: listProjects lookup failure must propagate.
    const projectClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/v1/projects") {
          return new Response(JSON.stringify({ error: `HTTP ${status}` }), {
            status,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      },
    });
    await assert.rejects(
      () => projectClient.loadPinnedFeedData({ scope: "project", projectName: "org/alpha" }),
      (err) => err?.status === status,
      `project lookup loadPinnedFeedData must propagate HTTP ${status}`,
    );
  }
});

test("mo-ajjo9e R3-4 (updated mo-0zt8p0): SSE 410 and other non-transient 4xx (except 408/429) surface immediately and clear on successful REST sync", async () => {
  for (const status of [405, 409, 410, 413, 415, 451]) {
    const host = makeStatefulReact();
    let onError;
    let onOpen;
    let onRefresh;

    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        return [{
          id: `q-r3-4-${status}`,
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-r3-4",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onError = opts.onError;
        onOpen = opts.onOpen;
        onRefresh = opts.onRefresh;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-r3-4", threadId: "t-r3-4", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 10));

    const err = new Error(`SSE HTTP ${status}`);
    err.status = status;
    onError(err);
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      `SSE HTTP ${status} must surface warning immediately`,
    );

    // Successful REST polling refresh clears stuck streamError (mo-0zt8p0).
    onRefresh();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      `successful polling must clear stuck SSE HTTP ${status} warning`,
    );

    onError(err);
    onOpen();
    assert.equal(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      `healthy SSE open must clear SSE HTTP ${status} warning`,
    );
    host.cleanup();
  }

  // Transient 408/429 SSE errors must NOT immediately surface streamError.
  for (const status of [408, 429]) {
    const host = makeStatefulReact();
    let onError;

    const client = {
      resetAuthBackoff() {},
      async listQuestions() {
        return [{
          id: `q-r3-4-transient-${status}`,
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-r3-4-t",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }];
      },
      async listIssues() {
        return [];
      },
      startLiveUpdates(opts) {
        onError = opts.onError;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-r3-4-t", threadId: "t-r3-4-t", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 10));

    const err = new Error(`SSE HTTP ${status}`);
    err.status = status;
    onError(err);
    assert.equal(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      null,
      `transient SSE HTTP ${status} must NOT immediately surface streamError`,
    );
    host.cleanup();
  }
});

test("mo-rr0n3q R2: listQuestionsForThread prioritizes auth and non-transient 4xx errors over earlier 503 without silent retry", async () => {
  const cases = [
    {
      name: "scoped 503 + bare 403 + global 503 -> immediate HTTP 403",
      statusByKey: new Map([["hq0:t-mix", 503], ["t-mix", 403], [null, 503]]),
      expectedStatus: 403,
    },
    {
      name: "scoped 503 + bare 503 + global 401 -> immediate HTTP 401",
      statusByKey: new Map([["hq0:t-mix", 503], ["t-mix", 503], [null, 401]]),
      expectedStatus: 401,
    },
    {
      name: "scoped 503 + bare 503 + global 400 -> immediate HTTP 400",
      statusByKey: new Map([["hq0:t-mix", 503], ["t-mix", 503], [null, 400]]),
      expectedStatus: 400,
    },
    {
      name: "scoped 200 + bare 403 + global 503 -> auth error never masked by partial success",
      statusByKey: new Map([["hq0:t-mix", 200], ["t-mix", 403], [null, 503]]),
      expectedStatus: 403,
    },
  ];

  for (const tc of cases) {
    const host = makeStatefulReact();
    let onRefresh;
    let shouldFail = false;
    let failRequests = 0;
    const cachedQuestion = {
      id: `q-r2-${tc.expectedStatus}`,
      title: "Cached question",
      status: "open",
      thread_key: "hq0:t-mix",
      prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
    };

    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname.startsWith("/api/v1/questions")) {
          if (!shouldFail) {
            return new Response(JSON.stringify({ items: [cachedQuestion] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          failRequests += 1;
          const tk = parsed.searchParams.get("thread_key");
          const code = tc.statusByKey.get(tk) ?? 503;
          if (code === 200) {
            return new Response(JSON.stringify({ items: [cachedQuestion] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ error: `HTTP ${code}` }), {
            status: code,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const origStartLive = client.startLiveUpdates;
    client.startLiveUpdates = (opts) => {
      onRefresh = opts.onRefresh;
      return () => {};
    };
    assert.equal(typeof origStartLive, "function");

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-mix", threadId: "t-mix", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    // Warm the cache for this thread.
    renderPill();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(failRequests, 0);

    // Trigger mixed-target failure refresh.
    // Auth errors abort sibling 503 retries and surface immediately; non-auth 4xx (e.g. 400)
    // settles once sibling GET transient retries (150ms + 300ms) complete (mo-0zt8p0 #1/#4).
    shouldFail = true;
    onRefresh();
    await new Promise((r) => setTimeout(r, tc.expectedStatus === 400 ? 600 : 30));
    const pausedTree = renderPill();
    const errBar = findOne(pausedTree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
    assert.ok(errBar, `${tc.name}: must surface banner immediately`);
    assert.equal(pausedReason(pausedTree), `HTTP ${tc.expectedStatus}`, `${tc.name}: expected HTTP ${tc.expectedStatus}`);

    // Flush any effect triggered by renderPill() (makeStatefulReact returns a fresh useCallback ref),
    // then verify no 500ms silent retry timer fires afterward.
    await new Promise((r) => setTimeout(r, tc.expectedStatus === 400 ? 600 : 30));
    const failRequestsBeforeWait = failRequests;
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(failRequests, failRequestsBeforeWait, `${tc.name}: must not schedule silent retry timer`);

    host.cleanup();
  }
});

test("mo-58bvcr: selectDefaultPillTab keeps open detail tab even when approvalCount increases or counts fluctuate", () => {
  assert.equal(
    selectDefaultPillTab({
      currentTab: "input",
      approvalCount: 2,
      questionCount: 1,
      hasOpenDetail: true,
    }),
    "input",
    "open question detail must stay on 'input' when approvals arrive",
  );
  assert.equal(
    selectDefaultPillTab({
      currentTab: "input",
      approvalCount: 2,
      questionCount: 0,
      hasOpenDetail: true,
    }),
    "input",
    "open question detail must stay on 'input' even during transient 0 count with hasOpenDetail=true",
  );
  assert.equal(
    selectDefaultPillTab({
      currentTab: "approval",
      approvalCount: 1,
      questionCount: 3,
      hasOpenDetail: true,
    }),
    "approval",
    "open approval detail must stay on 'approval' when new questions arrive",
  );
});

test("mo-58bvcr: incoming host approval while question detail is open does not switch tab, close question, or clear draft", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const initialQuestions = [
    {
      id: "q-focus-1",
      title: "Pick rollout strategy",
      status: "open",
      thread_key: "hq0:t-focus-1",
      prompts: [
        {
          id: "p-1",
          prompt: "Explain your choice",
          type: "text",
        },
      ],
    },
  ];
  const fakeClient = {
    listQuestions: async () => initialQuestions,
    listIssues: async () => [],
    listWaitingIssues: async () => [],
    listProjects: async () => [],
    startLiveUpdates: () => () => {},
  };

  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-focus-1", threadId: "t-focus-1", environmentId: "hq0", scope: "thread" },
      initialQuestions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  // Start collapsed with 1 question and 0 approvals; initialTab is null.
  let tree = renderPill();
  const inputTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  assert.ok(inputTab, "expected collapsed pill input tab");
  inputTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  // Open the question detail row from the list.
  const qRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-focus-1");
  assert.ok(qRow, "expected question row in open list");
  qRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  const detailBefore = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  assert.ok(detailBefore, "expected open question detail");
  assert.equal(detailBefore.props["data-t3-pill-question-id"], "q-focus-1");

  // Type a draft answer in the textarea.
  const textareaBefore = findOne(detailBefore, (n) => n.type === "textarea");
  assert.ok(textareaBefore, "expected textarea in open question detail");
  textareaBefore.props.onChange({ target: { value: "Canary first with auto-rollback" } });
  tree = renderPill();

  // Incoming host approval arrives (0 -> 1).
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-focus-1",
    [
      serialiseHostApproval(
        { requestId: "req-steal-1", requestKind: "command", detail: "rm -rf build", responseCapability: "live" },
        { chatKey: "hq0:t-focus-1", environmentId: "hq0", threadId: "t-focus-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  tree = renderPill();

  // Must stay on the open question detail with draft intact, while approval badge updates.
  const detailAfter = findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true");
  assert.ok(detailAfter, "incoming approval must NOT switch away from open question detail");
  assert.equal(detailAfter.props["data-t3-pill-question-id"], "q-focus-1");
  const textareaAfter = findOne(detailAfter, (n) => n.type === "textarea");
  assert.equal(textareaAfter?.props?.value, "Canary first with auto-rollback", "draft answer must stay intact");
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-approval-list"] === "true" || n.props?.["data-t3-pill-approval-detail"] === "true"),
    null,
    "approvals panel must not replace the open question",
  );
  const approvalTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval");
  assert.ok(approvalTab, "approval tab badge should appear when approval arrives");

  // Explicit user click on the Approvals tab STILL switches immediately.
  approvalTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-approval-row"] === "host:req-steal-1"),
    "explicit click on Approvals tab must switch immediately to Approvals list",
  );

  host.cleanup();
});

test("mo-58bvcr: open popover on Questions list (initialTab=null) does not auto-switch when approval arrives", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const initialQuestions = [
    {
      id: "q-list-1",
      title: "Confirm deployment window",
      status: "open",
      thread_key: "hq0:t-list-1",
      prompts: [{ id: "p-1", prompt: "When?", type: "text" }],
    },
  ];
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        listQuestions: async () => initialQuestions,
        listIssues: async () => [],
        listWaitingIssues: async () => [],
        listProjects: async () => [],
        startLiveUpdates: () => () => {},
      },
      hostApprovalsStore,
      context: { chatKey: "hq0:t-list-1", threadId: "t-list-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: null,
      initialQuestions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"),
    "popover opens on Questions list",
  );

  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-list-1",
    [
      serialiseHostApproval(
        { requestId: "req-list-1", requestKind: "command", detail: "echo test", responseCapability: "live" },
        { chatKey: "hq0:t-list-1", environmentId: "hq0", threadId: "t-list-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  tree = renderPill();

  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"),
    "incoming approval must NOT switch open Questions list to Approvals",
  );
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-approval-list"] === "true"),
    null,
    "Approvals list must not replace open Questions list",
  );

  host.cleanup();
});

test("mo-58bvcr: open approval detail (initialTab=null) does not auto-switch when new question arrives", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-ap-1",
    [
      serialiseHostApproval(
        { requestId: "req-ap-1", requestKind: "command", detail: "ls -la", responseCapability: "live" },
        { chatKey: "hq0:t-ap-1", environmentId: "hq0", threadId: "t-ap-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  let questions = [];
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        listQuestions: async () => questions,
        listIssues: async () => [],
        listWaitingIssues: async () => [],
        listProjects: async () => [],
        startLiveUpdates: () => () => {},
      },
      hostApprovalsStore,
      context: { chatKey: "hq0:t-ap-1", threadId: "t-ap-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: null,
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  const apRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-row"] === "host:req-ap-1");
  assert.ok(apRow, "expected approval row");
  apRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"),
    "expected open approval detail",
  );

  // Incoming question arrives via store/refresh.
  questions = [
    {
      id: "q-ap-1",
      title: "New question arrives",
      status: "open",
      thread_key: "hq0:t-ap-1",
      prompts: [{ id: "p-1", prompt: "Answer?", type: "text" }],
    },
  ];
  tree = renderPill();

  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"),
    "incoming question must NOT switch away from open approval detail",
  );

  host.cleanup();
});

test("mo-58bvcr: collapsed pill stays collapsed when approval arrives (badge updates without popping open)", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const initialQuestions = [
    {
      id: "q-col-1",
      title: "Select region",
      status: "open",
      thread_key: "hq0:t-col-1",
      prompts: [{ id: "p-1", prompt: "Region?", type: "text" }],
    },
  ];
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        listQuestions: async () => initialQuestions,
        listIssues: async () => [],
        listWaitingIssues: async () => [],
        listProjects: async () => [],
        startLiveUpdates: () => () => {},
      },
      hostApprovalsStore,
      context: { chatKey: "hq0:t-col-1", threadId: "t-col-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: false,
      initialTab: null,
      initialQuestions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-panel"] === "true"), null, "starts collapsed");

  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-col-1",
    [
      serialiseHostApproval(
        { requestId: "req-col-1", requestKind: "command", detail: "npm run deploy", responseCapability: "live" },
        { chatKey: "hq0:t-col-1", environmentId: "hq0", threadId: "t-col-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  tree = renderPill();

  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-panel"] === "true"), null, "must stay collapsed");
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval"), "approval tab badge appears on collapsed pill");

  host.cleanup();
});

test("mo-xhe8u7: sanitizeApprovalLinkUrl allows safe schemes and rejects javascript/data/vbscript/protocol-relative", () => {
  assert.equal(sanitizeApprovalLinkUrl("t3-thread://hq0/thread-1"), "t3-thread://hq0/thread-1");
  assert.equal(sanitizeApprovalLinkUrl("https://momento.dynacom.dev/q/1"), "https://momento.dynacom.dev/q/1");
  assert.equal(sanitizeApprovalLinkUrl("http://localhost:3000/test"), "http://localhost:3000/test");
  assert.equal(sanitizeApprovalLinkUrl("/threads/123"), "/threads/123");
  assert.equal(sanitizeApprovalLinkUrl("//evil.example/phish"), null);
  assert.equal(sanitizeApprovalLinkUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeApprovalLinkUrl("JAVASCRIPT:alert(1)"), null);
  assert.equal(sanitizeApprovalLinkUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeApprovalLinkUrl("vbscript:msgbox(1)"), null);
  assert.equal(sanitizeApprovalLinkUrl("t3-thread://"), null);
  assert.equal(sanitizeApprovalLinkUrl("https://ok.example/\u0000bad"), null);
});

test("mo-xhe8u7: formatFallbackThreadLabel produces short readable labels instead of raw encoded IDs", () => {
  const delegated = "thread:delegated-task:command%3Amcp%3Afe418156-047e-40de-a47f-505f44107a1b%3Adelegate-task%3Asec-review-pr-1004-r2-opus56-v1";
  assert.equal(formatFallbackThreadLabel(delegated), "sec-review-pr-1004-r2-opus56-v1");
  assert.equal(formatFallbackThreadLabel("mcp:launch:31ae622edd10490a9f1698d775fcbd020ece5d36b169d8390d0d70f23c99d2e9"), "Thread 31ae622e");
  assert.equal(formatFallbackThreadLabel("hq0:551bb669-1111-2222-3333-444455556666"), "Thread 551bb669");
  assert.ok(formatFallbackThreadLabel(delegated).length <= 42);
});

test("mo-xhe8u7: approval card resolves Project/Thread/Lineage titles + links, formats GiB/CPU pairs, and hides raw IDs in collapsed Technical details", () => {
  const childId = "thread:delegated-task:command%3Amcp%3Afe418156-047e-40de-a47f-505f44107a1b%3Adelegate-task%3Asec-review-pr-1004-r2-opus56-v1";
  const parentId = "mcp:launch:31ae622edd10490a9f1698d775fcbd020ece5d36b169d8390d0d70f23c99d2e9";
  const podUid = "551bb669-aaaa-bbbb-cccc-ddddeeeeffff";
  const openedTargets = [];

  const question = {
    id: "q-mo-xhe8u7",
    title: "Raise pod resources for agent-run-cf27525d23",
    asked_by: "agent-resource-broker",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: childId,
    approval: {
      action: "pod_raise",
      title: "Raise pod resources for agent-run-cf27525d23",
      summary: "Needs 16 GiB RAM to finish build",
      subject: {
        pod: "agent-run-cf27525d23",
        namespace: "agents",
        pod_uid: podUid,
        session_id: "sess-raw-9988",
        thread: childId,
        lineage: [childId, parentId],
        lineage_links: {
          [parentId]: "t3-thread://v2/hq0/parent-orchestrator",
        },
        current_memory_bytes: 4294967296,
        requested_memory_bytes: 17179869184,
        current_cpu_milli: 2000,
        requested_cpu_milli: 4000,
      },
    },
  };

  const localHost = makeStatefulReact();
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [question]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderCard = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      openThread: (target) => openedTargets.push(target),
      context: {
        chatKey: `hq0:${childId}`,
        threadId: childId,
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        projectName: "T3 Infinity",
        scope: "thread",
        threadTitles: {
          [childId]: "Security review PR #1004",
          [parentId]: "Momento Orchestrator",
        },
      },
      initialIssues: [],
      initialQuestions: [question],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };

  // Universal list-first rule: even with 1 approval, list view opens first
  const listTree = renderCard();
  assert.ok(findOne(listTree, (n) => n.props?.["data-t3-pill-approvals-list"] === "true"), "opens approvals list first");
  assert.equal(findOne(listTree, (n) => n.props?.["data-t3-pill-approval-detail"] === "true"), null, "never auto-opens detail");

  // Open detail view
  const tree = openApprovalRow(listTree, renderCard, "momento:q-mo-xhe8u7");
  const card = findOne(tree, (n) => n.props?.["data-t3-momento-approval-id"] === "q-mo-xhe8u7");
  assert.ok(card);

  // Primary context grid renders human-readable Project, Thread, Lineage with clickable links
  const ctxNode = findOne(card, (n) => n.props?.["data-t3-approval-context"] === "true");
  assert.ok(ctxNode, "context grid renders");
  const ctxText = JSON.stringify(ctxNode);
  assert.match(ctxText, /T3 Infinity/);
  assert.match(ctxText, /Security review PR #1004/);
  assert.match(ctxText, /Momento Orchestrator/);
  assert.doesNotMatch(ctxText, /command%3Amcp%3A/, "no raw URL-encoded delegated ID in visible context");
  assert.doesNotMatch(ctxText, /31ae622edd10490a9f1698d775fcbd02/, "no raw mcp:launch hex in visible context");

  // Clickable lineage link uses validated t3-thread:// URL
  const lineageRow = findOne(ctxNode, (n) => n.props?.["data-t3-approval-lineage"] === "true");
  const lineageLink = findOne(lineageRow, (n) => n.props?.["data-t3-approval-thread-link"] === "true");
  assert.ok(lineageLink);
  assert.equal(lineageLink.props.href, "t3-thread://v2/hq0/parent-orchestrator");
  lineageLink.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(openedTargets, [{ environmentId: "hq0", threadId: "parent-orchestrator" }]);

  // Primary details grid formats Memory & CPU pairs cleanly without raw byte integers
  const dlNode = findOne(card, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(dlNode);
  const pairs = dlNode.props.children.map((row) => [row.props.children[0].props.children, row.props.children[1].props.children]);
  assert.deepEqual(pairs, [
    ["Asked by", "agent-resource-broker"],
    ["Pod", "agent-run-cf27525d23"],
    ["Namespace", "agents"],
    ["Memory", "4 GiB -> 16 GiB"],
    ["CPU", "2 CPU -> 4 CPU"],
  ]);
  const dlText = JSON.stringify(dlNode);
  assert.doesNotMatch(dlText, /4294967296|17179869184|551bb669|sess-raw-9988/);

  // Raw technical IDs are hidden inside a collapsed <details> disclosure
  const techDetails = findOne(card, (n) => n.props?.["data-t3-approval-technical-details"] === "true");
  assert.ok(techDetails, "Technical details disclosure renders");
  assert.equal(techDetails.type, "details");
  assert.ok(!techDetails.props.open, "Technical details disclosure must be collapsed by default");
  const summaryNode = findOne(techDetails, (n) => n.type === "summary");
  assert.equal(summaryNode?.props?.children, "Technical details");
  const techText = JSON.stringify(techDetails);
  assert.match(techText, /551bb669-aaaa-bbbb-cccc-ddddeeeeffff/);
  assert.match(techText, /sess-raw-9988/);
  assert.match(techText, /q-mo-xhe8u7/);
  assert.match(techText, /31ae622edd10490a9f1698d775fcbd020ece5d36b169d8390d0d70f23c99d2e9/);

  localHost.cleanup();
});

test("mo-xhe8u7: resolveApprovalMetadata honors payload metadata and drops unsafe javascript: links", () => {
  const meta = resolveApprovalMetadata({
    id: "q-unsafe",
    approval: {
      subject: {
        project_name: "Momento Core",
        thread: "mcp:launch:abcdef0123456789abcdef0123456789",
        thread_title: "Fix broker labels",
        thread_link: "javascript:alert(1)",
        lineage_entries: [
          {
            id: "parent-1",
            title: "Root Coordinator",
            link: "data:text/html,boom",
          },
          {
            id: "child-2",
            title: "Worker Task",
            link: "t3-thread://hq0/child-2",
          },
        ],
      },
    },
  });

  assert.equal(meta.project?.displayLabel, "Momento Core");
  assert.equal(meta.thread?.label, "Fix broker labels");
  assert.equal(meta.thread?.href, null, "javascript: thread_link rejected");
  assert.equal(meta.lineage.length, 2);
  assert.equal(meta.lineage[0].label, "Root Coordinator");
  assert.equal(meta.lineage[0].href, null, "data: lineage link rejected");
  assert.equal(meta.lineage[1].label, "Worker Task");
  assert.equal(meta.lineage[1].href, "t3-thread://hq0/child-2");
});

test("mo-xhe8u7 R1: ID-only navigation targets omit invalid chatKey and resolve via executeOpenThreadRequest", async () => {
  const { executeOpenThreadRequest } = await import("../src/t3-composer-bridge.mjs");
  const bareId = "mcp:launch:abcdef0123456789abcdef0123456789";
  const scopedId = "hq0:mcp:launch:11111111222222223333333344444444";
  const meta = resolveApprovalMetadata({
    id: "q-id-only-nav",
    approval: {
      subject: {
        thread: bareId,
        lineage_entries: [{ id: scopedId, title: "Parent" }],
      },
    },
  });

  assert.equal(meta.thread?.target?.chatKey, undefined, "bare ID must not be placed in chatKey");
  assert.equal(meta.thread?.target?.threadId, bareId);
  assert.equal(meta.lineage[0]?.target?.chatKey, scopedId);
  assert.equal(meta.lineage[0]?.target?.environmentId, "hq0");

  const opened = [];
  const resBare = await executeOpenThreadRequest(
    meta.thread.target,
    (payload) => opened.push(payload),
    { resolveThreadId: (id) => (id === bareId ? `hq1:${id}` : null) },
  );
  assert.equal(resBare.ok, true);
  assert.deepEqual(opened[0], { environmentId: "hq1", threadId: bareId });

  const resScoped = await executeOpenThreadRequest(
    meta.lineage[0].target,
    (payload) => opened.push(payload),
  );
  assert.equal(resScoped.ok, true);
  assert.deepEqual(opened[1], {
    environmentId: "hq0",
    threadId: "mcp:launch:11111111222222223333333344444444",
  });
});

test("mo-xhe8u7 R1: cross-project approval with missing metadata never falls back to active project", () => {
  const meta = resolveApprovalMetadata(
    {
      id: "q-other-proj",
      approval: {
        subject: {
          thread: "hq1:mcp:launch:deadbeef0123456789abcdef01234567",
        },
      },
    },
    {
      chatKey: "hq0:active-thread",
      threadId: "active-thread",
      projectKey: "ThomasMcFarlane/t3-infinity",
      projectName: "T3 Infinity",
    },
  );
  assert.equal(meta.project, null);
});

test("mo-xhe8u7 P0: synthetic _questions project is never rendered and resolves real project from metadata", () => {
  assert.equal(isSyntheticProjectValue("_questions"), true);
  assert.equal(isSyntheticProjectValue(" _QUESTIONS "), true);
  assert.equal(isSyntheticProjectValue("org/_questions"), true);
  assert.equal(isSyntheticProjectValue("Clickway"), false);

  const threadProjectMeta = new Map([
    ["hq0:clickway-orch", { projectKey: "DynacomSolutions/Clickway", projectName: "Clickway" }],
  ]);

  const metaWithReal = resolveApprovalMetadata(
    {
      id: "q-clickway",
      project: "_questions",
      project_name: " _QUESTIONS ",
      approval: {
        subject: {
          project: "_questions",
          thread: "hq0:clickway-child",
          lineage_entries: ["hq0:clickway-orch"],
        },
      },
    },
    {
      chatKey: "hq0:other",
      projectKey: "ThomasMcFarlane/t3-infinity",
      projectName: "T3 Infinity",
      threadProjectMeta,
    },
  );
  assert.equal(metaWithReal.project?.displayLabel, "Clickway");

  const metaNoReal = resolveApprovalMetadata(
    {
      id: "q-synth-only",
      project: "_questions",
      project_name: "_questions",
      approval: { subject: { thread: "hq0:unknown-thread" } },
    },
    {
      chatKey: "hq0:active",
      projectKey: "_questions",
      projectName: "_questions",
    },
  );
  assert.equal(metaNoReal.project, null);
});

test("mo-xhe8u7 R1: extractApprovalDetails deduplicates slider Memory/CPU rows and formats 4000m as 4 CPU", () => {
  const pairedAndSliders = extractApprovalDetails({
    target: {
      current_memory_bytes: 2 * 1024 ** 3,
      requested_memory_bytes: 4 * 1024 ** 3,
      current_cpu_milli: 2000,
      requested_cpu_milli: 4000,
    },
    controls: [
      { type: "memory_slider", requested_bytes: 4 * 1024 ** 3 },
      { type: "cpu_slider", requested_milli: 4000 },
    ],
  });
  const memRows = pairedAndSliders.filter((r) => r.label === "Memory");
  const cpuRows = pairedAndSliders.filter((r) => r.label === "CPU");
  assert.equal(memRows.length, 1);
  assert.equal(memRows[0].value, "2 GiB -> 4 GiB");
  assert.equal(cpuRows.length, 1);
  assert.equal(cpuRows[0].value, "2 CPU -> 4 CPU");

  const slidersOnly = extractApprovalDetails({
    controls: [
      { type: "memory_slider", requested_bytes: 8 * 1024 ** 3 },
      { type: "cpu_slider", requested_milli: 4000 },
    ],
  });
  assert.deepEqual(slidersOnly, [
    { label: "Memory", value: "8 GiB" },
    { label: "CPU", value: "4 CPU" },
  ]);
});

test("mo-xhe8u7 R1: lineage_entries raw IDs appear in Technical details and scoped/unscoped leaf IDs dedupe", () => {
  const meta = resolveApprovalMetadata({
    id: "q-lineage-dedupe",
    approval: {
      subject: {
        thread: "hq0:mcp:launch:11111111222222223333333344444444",
        lineage_entries: [
          { id: "mcp:launch:11111111222222223333333344444444", title: "Leaf Worker" },
          { id: "hq0:mcp:launch:99999999888888887777777766666666", title: "Root Coord" },
        ],
      },
    },
  });

  assert.equal(meta.lineage.length, 1);
  assert.equal(meta.lineage[0].label, "Root Coord");

  const lineageTech = meta.technicalDetails.find((r) => r.label === "Lineage");
  assert.ok(lineageTech, "Technical details must include Lineage from lineage_entries");
  assert.match(lineageTech.value, /mcp:launch:11111111222222223333333344444444/);
  assert.match(lineageTech.value, /hq0:mcp:launch:99999999888888887777777766666666/);
});

test("mo-xhe8u7 R2-1: inbox and all scopes never show active checkout project in approval list or detail headers", () => {
  for (const scope of ["inbox", "all"]) {
    const qOther = {
      id: `q-${scope}-other`,
      title: "Raise pod memory",
      approval: {
        action: "pod_raise",
        title: "Raise pod memory",
        subject: {
          project_key: "billing",
          thread: "hq1:billing-worker",
        },
      },
    };
    const qMissing = {
      id: `q-${scope}-missing`,
      title: "Missing project approval",
      approval: {
        action: "pod_raise",
        title: "Missing project approval",
        subject: {
          thread: "hq1:unknown-worker",
        },
      },
    };
    const localHost = makeStatefulReact();
    const fakeClient = {
      async listIssues() { return []; },
      async listQuestions() { return [qOther, qMissing]; },
      async answerQuestion() { return { ok: true }; },
      async dismissQuestion() { return { ok: true }; },
    };
    const renderScope = () => {
      localHost.reset();
      const t = NativeBottomPill({
        React: localHost.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        context: {
          chatKey: "hq0:active-thread",
          threadId: "active-thread",
          environmentId: "hq0",
          projectKey: "ThomasMcFarlane/t3-infinity",
          projectName: "T3 Infinity",
          scope,
        },
        initialIssues: [],
        initialQuestions: [qOther, qMissing],
        disableLiveUpdates: true,
        initialExpanded: true,
        initialTab: "approval",
      });
      localHost.flush();
      return t;
    };

    const listTree = renderScope();
    const otherRow = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:q-${scope}-other`);
    const missingRow = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:q-${scope}-missing`);
    assert.ok(otherRow);
    assert.ok(missingRow);
    assert.match(JSON.stringify(otherRow), /billing/);
    assert.doesNotMatch(JSON.stringify(otherRow), /T3 Infinity|t3-infinity/);
    assert.doesNotMatch(JSON.stringify(missingRow), /T3 Infinity|t3-infinity/);

    const otherDetailTree = openApprovalRow(listTree, renderScope, `momento:q-${scope}-other`);
    const otherMeta = findOne(otherDetailTree, (n) => n.props?.className === "ast-qmeta");
    assert.ok(otherMeta);
    assert.match(JSON.stringify(otherMeta), /billing/);
    assert.doesNotMatch(JSON.stringify(otherMeta), /T3 Infinity|t3-infinity/);

    const backBtn = findOne(otherDetailTree, (n) => n.props?.["data-ap-back-list"] === "1");
    assert.ok(backBtn);
    backBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    const backList = renderScope();
    const missingDetailTree = openApprovalRow(backList, renderScope, `momento:q-${scope}-missing`);
    const missingMeta = findOne(missingDetailTree, (n) => n.props?.className === "ast-qmeta");
    assert.ok(missingMeta);
    assert.doesNotMatch(JSON.stringify(missingMeta), /T3 Infinity|t3-infinity/);
  }
});

test("mo-xhe8u7 R2-2: explicit billing project key does not inherit unrelated parent project display name", () => {
  const threadProjectMeta = new Map([
    ["hq0:parent-orch", { projectKey: "DynacomSolutions/orchestrator-console", projectName: "Orchestrator console" }],
  ]);

  const metaMismatch = resolveApprovalMetadata(
    {
      id: "q-billing",
      approval: {
        subject: {
          project_key: "billing",
          thread: "hq0:child-worker",
          lineage_entries: ["hq0:parent-orch"],
        },
      },
    },
    { threadProjectMeta },
  );
  assert.equal(metaMismatch.project?.projectKey, "billing");
  assert.equal(metaMismatch.project?.projectName, null);
  assert.equal(metaMismatch.project?.displayLabel, "billing");

  const metaNoExplicitKey = resolveApprovalMetadata(
    {
      id: "q-inherit",
      approval: {
        subject: {
          thread: "hq0:child-worker",
          lineage_entries: ["hq0:parent-orch"],
        },
      },
    },
    { threadProjectMeta },
  );
  assert.equal(metaNoExplicitKey.project?.projectKey, "DynacomSolutions/orchestrator-console");
  assert.equal(metaNoExplicitKey.project?.displayLabel, "Orchestrator console");

  const metaMatchingKey = resolveApprovalMetadata(
    {
      id: "q-match",
      approval: {
        subject: {
          project_key: "DynacomSolutions/orchestrator-console",
          thread: "hq0:child-worker",
          lineage_entries: ["hq0:parent-orch"],
        },
      },
    },
    { threadProjectMeta },
  );
  assert.equal(metaMatchingKey.project?.displayLabel, "Orchestrator console");
});

test("mo-xhe8u7 R2-3: slider deduplication preserves differing requested memory/CPU values", () => {
  const mismatch = extractApprovalDetails({
    target: {
      memory_bytes: 8 * 1024 ** 3,
      cpu_milli: 2000,
    },
    controls: [
      { type: "memory_slider", requested_bytes: 64 * 1024 ** 3 },
      { type: "cpu_slider", requested_milli: 8000 },
    ],
  });
  assert.deepEqual(mismatch, [
    { label: "Memory", value: "8 GiB" },
    { label: "CPU", value: "2 CPU" },
    { label: "Requested memory", value: "64 GiB" },
    { label: "Requested CPU", value: "8 CPU" },
  ]);

  const matching = extractApprovalDetails({
    target: {
      current_memory_bytes: 2 * 1024 ** 3,
      requested_memory_bytes: 8 * 1024 ** 3,
      current_cpu_milli: 1000,
      requested_cpu_milli: 4000,
    },
    controls: [
      { type: "memory_slider", requested_bytes: 8 * 1024 ** 3 },
      { type: "cpu_slider", requested_milli: 4000 },
    ],
  });
  assert.deepEqual(matching, [
    { label: "Memory", value: "2 GiB -> 8 GiB" },
    { label: "CPU", value: "1 CPU -> 4 CPU" },
  ]);
});

test("mo-xhe8u7 R2-4: lineage dedup preserves environment identity when hq1 parent shares local ID with hq0 leaf", () => {
  const sharedLocalId = "mcp:launch:aaaa1111bbbb2222cccc3333dddd4444";
  const meta = resolveApprovalMetadata({
    id: "q-cross-env-lineage",
    approval: {
      subject: {
        thread: `hq0:${sharedLocalId}`,
        lineage_entries: [
          { id: `hq1:${sharedLocalId}`, title: "HQ1 Parent" },
          { id: `hq0:${sharedLocalId}`, title: "HQ0 Leaf" },
        ],
      },
    },
  });

  assert.equal(meta.lineage.length, 1, "hq1 parent sharing local ID with hq0 leaf must be preserved");
  assert.equal(meta.lineage[0].label, "HQ1 Parent");
  assert.equal(meta.lineage[0].target?.environmentId, "hq1");
});

test("mo-xhe8u7 R2-5: CPU formatting preserves up to 2 decimal places trimmed", () => {
  const details = extractApprovalDetails({
    controls: [
      { type: "cpu_slider", requested_milli: 1250 },
    ],
  });
  assert.deepEqual(details, [{ label: "CPU", value: "1.25 CPU" }]);

  assert.deepEqual(
    extractApprovalDetails({ target: { cpu_milli: 4000 } }),
    [{ label: "CPU", value: "4 CPU" }],
  );
  assert.deepEqual(
    extractApprovalDetails({ target: { cpu_milli: 500 } }),
    [{ label: "CPU", value: "0.5 CPU" }],
  );
  assert.deepEqual(
    extractApprovalDetails({ target: { cpu_milli: 1500 } }),
    [{ label: "CPU", value: "1.5 CPU" }],
  );
});

test("mo-xhe8u7 R3-1: target project is surfaced when it differs from requester project", () => {
  const fromTarget = extractApprovalDetails({
    subject: { project: "org/requester" },
    target: { project: "org/billing", scope: "read" },
  });
  assert.deepEqual(fromTarget, [
    { label: "Target project", value: "org/billing" },
    { label: "Scope", value: "read" },
  ]);

  const fromTargetProjectField = extractApprovalDetails({
    project: "org/requester",
    target_project: "org/billing",
  });
  assert.deepEqual(fromTargetProjectField, [
    { label: "Target project", value: "org/billing" },
  ]);

  const fromResourceProject = extractApprovalDetails({
    subject: { project_key: "org/requester" },
    resource: { project: "org/billing" },
  });
  assert.deepEqual(fromResourceProject, [
    { label: "Target project", value: "org/billing" },
  ]);

  const sameProject = extractApprovalDetails({
    subject: { project: "org/requester" },
    target: { project: "org/requester", scope: "write" },
  });
  assert.deepEqual(sameProject, [{ label: "Scope", value: "write" }]);
});

test("mo-xhe8u7 R3-2: current memory/CPU never hide target single-key values", () => {
  const details = extractApprovalDetails({
    subject: {
      current_memory_bytes: 4 * 1024 ** 3,
      current_cpu_milli: 1000,
    },
    target: {
      memory_bytes: 16 * 1024 ** 3,
      cpu_milli: 4000,
    },
  });
  assert.deepEqual(details, [
    { label: "Memory", value: "4 GiB -> 16 GiB" },
    { label: "CPU", value: "1 CPU -> 4 CPU" },
  ]);
});

test("mo-xhe8u7 R3-3: bare subject thread ID never overrides scoped hq0 question key", () => {
  const sharedLocalId = "mcp:launch:1111aaaa2222bbbb3333cccc4444dddd";
  const meta = resolveApprovalMetadata({
    id: "q-scoped-env",
    thread_key: `hq0:${sharedLocalId}`,
    approval: {
      subject: {
        thread: sharedLocalId,
        lineage_entries: [
          { id: `hq1:${sharedLocalId}`, title: "HQ1 Parent" },
          { id: `hq0:${sharedLocalId}`, title: "HQ0 Leaf" },
        ],
      },
    },
  });

  assert.equal(meta.thread?.rawId, `hq0:${sharedLocalId}`);
  assert.equal(meta.thread?.target?.environmentId, "hq0");
  assert.equal(meta.thread?.target?.chatKey, `hq0:${sharedLocalId}`);
  assert.equal(meta.lineage.length, 1, "hq1 parent must not be dropped when subject.thread is bare");
  assert.equal(meta.lineage[0].target?.environmentId, "hq1");
  assert.equal(meta.lineage[0].label, "HQ1 Parent");
});

test("mo-xhe8u7 R3-4: exact numeric deduplication and non-rounding formatting distinguish 1000m vs 1004m and 1 GiB vs 1025 MiB", () => {
  const cpuDetails = extractApprovalDetails({
    target: { cpu_milli: 1000 },
    controls: [{ type: "cpu_slider", requested_milli: 1004 }],
  });
  assert.deepEqual(cpuDetails, [
    { label: "CPU", value: "1 CPU" },
    { label: "Requested CPU", value: "1.004 CPU" },
  ]);

  const cpuExactDup = extractApprovalDetails({
    target: { cpu_milli: 1004 },
    controls: [{ type: "cpu_slider", requested_milli: 1004 }],
  });
  assert.deepEqual(cpuExactDup, [{ label: "CPU", value: "1.004 CPU" }]);

  const memDetails = extractApprovalDetails({
    target: { memory_bytes: 1024 ** 3 },
    controls: [{ type: "memory_slider", requested_bytes: 1024 ** 3 + 1024 ** 2 }],
  });
  assert.deepEqual(memDetails, [
    { label: "Memory", value: "1 GiB" },
    { label: "Requested memory", value: "1025 MiB" },
  ]);
});

test("mo-xhe8u7 R3-5: both approval headers filter opaque thread_title values", () => {
  const opaqueId = "mcp:launch:deadbeef00112233445566778899aabb";
  const qOpaque = {
    id: "q-opaque-header",
    title: "Approve billing access",
    thread_key: `hq0:${opaqueId}`,
    thread_title: opaqueId,
    asked_by: opaqueId,
    approval: {
      action: "secret_access",
      title: "Approve billing access",
      subject: {
        project_key: "org/requester",
      },
      target: {
        project: "org/billing",
      },
    },
  };
  const localHost = makeStatefulReact();
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [qOpaque]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderCard = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: {
        chatKey: "hq0:active-thread",
        threadId: "active-thread",
        environmentId: "hq0",
        scope: "inbox",
      },
      initialIssues: [],
      initialQuestions: [qOpaque],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };

  const listTree = renderCard();
  const rowNode = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:q-opaque-header");
  const rowText = collectText(rowNode);
  assert.match(rowText, /Approve billing access/);
  assert.doesNotMatch(rowText, new RegExp(opaqueId));

  const detailTree = openApprovalRow(listTree, renderCard, "momento:q-opaque-header");
  const cardHeader = findOne(detailTree, (n) => n.props?.className === "ast-qmeta");
  const headerText = collectText(cardHeader);
  assert.match(headerText, /Approve billing access/);
  assert.doesNotMatch(headerText, new RegExp(opaqueId));
});

test("mo-xhe8u7 R4-1: explicit hq0 thread target never falls back to loaded hq1 parent with same local ID", async () => {
  const { executeOpenThreadRequest } = await import("../src/t3-composer-bridge.mjs");
  const sharedLocalId = "mcp:launch:5555aaaa6666bbbb7777cccc8888dddd";
  const opened = [];
  const res = executeOpenThreadRequest(
    {
      environmentId: "hq0",
      threadId: sharedLocalId,
      chatKey: `hq0:${sharedLocalId}`,
    },
    (payload) => {
      opened.push(payload);
      return { ok: true };
    },
    {
      strictEnvironment: true,
      // Only the hq1 parent is loaded locally.
      resolveThreadId: (id) => {
        if (id === `hq1:${sharedLocalId}` || id === sharedLocalId) {
          return `hq1:${sharedLocalId}`;
        }
        return null;
      },
    },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: sharedLocalId }]);
});

test("mo-xhe8u7 R4-2: distinct requested values never conceal target values", () => {
  const withoutCurrent = extractApprovalDetails({
    target: {
      memory_bytes: 16 * 1024 ** 3,
      cpu_milli: 4000,
      requested_memory_bytes: 8 * 1024 ** 3,
      requested_cpu_milli: 2000,
    },
  });
  assert.deepEqual(withoutCurrent, [
    { label: "Memory", value: "16 GiB" },
    { label: "Requested memory", value: "8 GiB" },
    { label: "CPU", value: "4 CPU" },
    { label: "Requested CPU", value: "2 CPU" },
  ]);

  const withCurrent = extractApprovalDetails({
    subject: {
      current_memory_bytes: 4 * 1024 ** 3,
      current_cpu_milli: 1000,
    },
    target: {
      memory_bytes: 16 * 1024 ** 3,
      cpu_milli: 4000,
      requested_memory_bytes: 8 * 1024 ** 3,
      requested_cpu_milli: 2000,
    },
  });
  assert.deepEqual(withCurrent, [
    { label: "Memory", value: "4 GiB -> 8 GiB" },
    { label: "Target memory", value: "16 GiB" },
    { label: "CPU", value: "1 CPU -> 2 CPU" },
    { label: "Target CPU", value: "4 CPU" },
  ]);
});

test("mo-xhe8u7 R4-3: nested target.resource excludes _questions, routes pod/session IDs to Technical details, and formats bytes/millicores", () => {
  const qNested = {
    id: "q-nested-resource",
    title: "Scale worker pool",
    approval: {
      action: "resource_raise",
      title: "Scale worker pool",
      subject: {
        project_key: "org/requester",
      },
      target: {
        resource: {
          project: "_questions",
          name: "worker-pool",
          pod_uid: "pod-uid-9999",
          session_id: "sess-abcdef",
          memory_bytes: 16 * 1024 ** 3,
          cpu_milli: 4000,
          cache_bytes: 512 * 1024 ** 2,
          burst_milli: 1500,
        },
        requested_memory_bytes: 8 * 1024 ** 3,
        requested_cpu_milli: 2000,
      },
    },
  };

  const details = extractApprovalDetails(qNested.approval);
  const inlineText = details.map((r) => `${r.label}: ${r.value}`).join("\n");
  assert.doesNotMatch(inlineText, /_questions/);
  assert.doesNotMatch(inlineText, /pod-uid-9999/);
  assert.doesNotMatch(inlineText, /sess-abcdef/);
  assert.doesNotMatch(inlineText, /17179869184/);
  assert.doesNotMatch(inlineText, /536870912/);
  assert.deepEqual(details, [
    { label: "Name", value: "worker-pool" },
    { label: "Cache bytes", value: "512 MiB" },
    { label: "Burst milli", value: "1.5 CPU" },
    { label: "Memory", value: "16 GiB" },
    { label: "Requested memory", value: "8 GiB" },
    { label: "CPU", value: "4 CPU" },
    { label: "Requested CPU", value: "2 CPU" },
  ]);

  const meta = resolveApprovalMetadata(qNested);
  const techText = meta.technicalDetails.map((r) => `${r.label}: ${r.value}`).join("\n");
  assert.match(techText, /pod-uid-9999/);
  assert.match(techText, /sess-abcdef/);
});

test("mo-xhe8u7 R4-4: relative lineage link without separate thread ID preserves browser navigation", () => {
  const qRelLineage = {
    id: "q-rel-lineage",
    title: "Approve deploy",
    approval: {
      action: "deploy",
      title: "Approve deploy",
      subject: {
        lineage_entries: [
          { title: "Parent review", href: "/threads/hq1/parent-review" },
        ],
      },
    },
  };

  const meta = resolveApprovalMetadata(qRelLineage);
  assert.equal(meta.lineage.length, 1);
  assert.equal(meta.lineage[0].href, "/threads/hq1/parent-review");
  assert.equal(meta.lineage[0].target, null);

  const opened = [];
  const localHost = makeStatefulReact();
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [qRelLineage]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderCard = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      openThread: (target) => opened.push(target),
      context: {
        chatKey: "hq0:active-thread",
        threadId: "active-thread",
        environmentId: "hq0",
        scope: "inbox",
      },
      initialIssues: [],
      initialQuestions: [qRelLineage],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };

  const listTree = renderCard();
  const detailTree = openApprovalRow(listTree, renderCard, "momento:q-rel-lineage");
  const lineageLink = findOne(
    detailTree,
    (n) => n.type === "a" && n.props?.href === "/threads/hq1/parent-review",
  );
  assert.ok(lineageLink, "expected relative lineage anchor to render");
  let prevented = false;
  let stopped = false;
  lineageLink.props.onClick({
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, false, "relative lineage link without thread ID must not cancel browser navigation");
  assert.equal(stopped, true, "click should still stop propagation inside the card");
  assert.equal(opened.length, 0, "openThread must not be called for relative href without thread ID");
});

test("mo-xhe8u7 R5-1: explicit environmentId prevents leaking hq1 title and project onto hq0 approval", () => {
  const sharedId = "shared-parent-42";
  const qHq0 = {
    id: "q-hq0-isolated",
    title: "Approve hq0 action",
    approval: {
      action: "restart",
      title: "Approve hq0 action",
      subject: {
        thread_id: `hq0:${sharedId}`,
        lineage_entries: [`hq0:${sharedId}`],
      },
    },
  };
  const qHq0BareWithEnv = {
    id: "q-hq0-bare-env",
    environment_id: "hq0",
    title: "Approve hq0 bare action",
    approval: {
      action: "restart",
      title: "Approve hq0 bare action",
      subject: {
        thread_id: sharedId,
      },
    },
  };
  const contextOnlyHq1 = {
    chatKey: `hq1:${sharedId}`,
    threadId: sharedId,
    environmentId: "hq1",
    projectKey: "DynacomSolutions/hq1-only-proj",
    projectName: "HQ1 Only Project",
    threadTitle: "HQ1 Parent Title",
    threadTitles: {
      [`hq1:${sharedId}`]: "HQ1 Parent Title",
      [sharedId]: "HQ1 Parent Title",
    },
    threadProjectMeta: new Map([
      [`hq1:${sharedId}`, { projectKey: "DynacomSolutions/hq1-only-proj", projectName: "HQ1 Only Project" }],
      [sharedId, { projectKey: "DynacomSolutions/hq1-only-proj", projectName: "HQ1 Only Project" }],
    ]),
  };

  for (const q of [qHq0, qHq0BareWithEnv]) {
    const meta = resolveApprovalMetadata(q, contextOnlyHq1);
    assert.notEqual(meta.thread?.label, "HQ1 Parent Title", "hq0 approval must not show hq1 thread title");
    assert.equal(meta.thread?.isFallback, true, "hq0 approval should fall back to safe ID label when only hq1 shell is loaded");
    assert.equal(meta.project, null, "hq0 approval must not show hq1 project metadata");
  }

  // Also verify card header/context rendering when only hq1 shell is loaded.
  const localHost = makeStatefulReact();
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [qHq0]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderCard = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { ...contextOnlyHq1, scope: "inbox" },
      initialIssues: [],
      initialQuestions: [qHq0],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };
  const listTree = renderCard();
  const detailTree = openApprovalRow(listTree, renderCard, "momento:q-hq0-isolated");
  const allText = collectText(detailTree);
  assert.doesNotMatch(allText, /HQ1 Parent Title/);
  assert.doesNotMatch(allText, /HQ1 Only Project/);
  assert.doesNotMatch(allText, /hq1-only-proj/);
});

test("mo-xhe8u7 R5-2: subject.resource excludes _questions, formats bytes/millicores, and routes IDs to Technical details", () => {
  const qSubjectNested = {
    id: "q-subject-nested-resource",
    title: "Approve resource resize",
    approval: {
      action: "resize",
      title: "Approve resource resize",
      subject: {
        resource: {
          project_key: "_questions",
          project: "_questions",
          pod_uid: "pod-uid-subj-777",
          session_id: "sess-subj-888",
          memory_bytes: 17179869184,
          requested_memory_bytes: 8589934592,
          cpu_milli: 4000,
          requested_cpu_milli: 2000,
          cache_bytes: 1073741824,
          burst_milli: 1500,
          workload: "agent-runtime",
        },
      },
    },
  };

  const rows = extractApprovalDetails(qSubjectNested.approval);
  const inlineText = rows.map((r) => `${r.label}: ${r.value}`).join("\n");
  assert.doesNotMatch(inlineText, /_questions/);
  assert.doesNotMatch(inlineText, /pod-uid-subj-777/);
  assert.doesNotMatch(inlineText, /sess-subj-888/);
  assert.doesNotMatch(inlineText, /17179869184/);
  assert.doesNotMatch(inlineText, /8589934592/);
  assert.doesNotMatch(inlineText, /1073741824/);
  assert.doesNotMatch(inlineText, /\b1500\b/);
  assert.deepEqual(rows, [
    { label: "Cache bytes", value: "1 GiB" },
    { label: "Burst milli", value: "1.5 CPU" },
    { label: "Workload", value: "agent-runtime" },
    { label: "Memory", value: "16 GiB" },
    { label: "Requested memory", value: "8 GiB" },
    { label: "CPU", value: "4 CPU" },
    { label: "Requested CPU", value: "2 CPU" },
  ]);

  const meta = resolveApprovalMetadata(qSubjectNested);
  const techText = meta.technicalDetails.map((r) => `${r.label}: ${r.value}`).join("\n");
  assert.match(techText, /pod-uid-subj-777/);
  assert.match(techText, /sess-subj-888/);
});

test("mo-xhe8u7 R5-3: relative lineage link with unresolved bare thread ID allows native browser navigation", () => {
  const qRelBare = {
    id: "q-rel-bare-lineage",
    title: "Approve deploy",
    approval: {
      action: "deploy",
      title: "Approve deploy",
      subject: {
        lineage_entries: [
          { id: "unresolved-bare-99", title: "Unresolved parent", href: "/threads/unresolved-bare-99" },
        ],
      },
    },
  };

  const opened = [];
  const localHost = makeStatefulReact();
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [qRelBare]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderCard = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      openThread: (target) => opened.push(target),
      resolveThreadId: () => null,
      context: {
        chatKey: "hq0:active-thread",
        threadId: "active-thread",
        environmentId: "hq0",
        scope: "inbox",
      },
      initialIssues: [],
      initialQuestions: [qRelBare],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };

  const listTree = renderCard();
  const detailTree = openApprovalRow(listTree, renderCard, "momento:q-rel-bare-lineage");
  const lineageLink = findOne(
    detailTree,
    (n) => n.type === "a" && n.props?.href === "/threads/unresolved-bare-99",
  );
  assert.ok(lineageLink, "expected relative lineage anchor to render");
  let prevented = false;
  let stopped = false;
  lineageLink.props.onClick({
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, false, "unresolved bare thread ID on relative href must allow native browser navigation");
  assert.equal(stopped, true, "click should still stop propagation inside the card");
  assert.equal(opened.length, 0, "openThread must not be called when bare thread ID cannot be resolved");
});

test("mo-xhe8u7 R5-5: lineage deduplication preserves distinct destinations sharing identical captions", () => {
  const qDupCaptions = {
    id: "q-dup-captions",
    title: "Approve rollout",
    approval: {
      action: "deploy",
      title: "Approve rollout",
      subject: {
        lineage_entries: [
          { title: "Deploy Review", href: "/threads/hq0/deploy-a" },
          { title: "Deploy Review", href: "/threads/hq1/deploy-b" },
          { title: "Deploy Review", href: "/threads/hq0/deploy-a" },
        ],
      },
    },
  };

  const meta = resolveApprovalMetadata(qDupCaptions);
  assert.equal(meta.lineage.length, 2, "two distinct URLs with the same caption must not collapse");
  assert.deepEqual(
    meta.lineage.map((e) => e.href),
    ["/threads/hq0/deploy-a", "/threads/hq1/deploy-b"],
  );
});

test("mo-xhe8u7 R6-1 (v2Env): t3-thread://v2/hq0, host_context, thread_key, and parent_thread_key block hq1 label/project leakage", () => {
  const sharedId = "shared-r6-parent";
  const cases = [
    {
      name: "v2 thread_link",
      question: {
        id: "q-r6-v2-link",
        title: "Approve v2 link action",
        thread_link: `t3-thread://v2/hq0/${sharedId}`,
        approval: {
          action: "restart",
          title: "Approve v2 link action",
          subject: { thread_id: sharedId },
        },
      },
    },
    {
      name: "host_context.environment_id",
      question: {
        id: "q-r6-host-env",
        title: "Approve host env action",
        host_context: { environment_id: "hq0" },
        thread_key: sharedId,
        approval: {
          action: "restart",
          title: "Approve host env action",
          subject: { thread_id: sharedId },
        },
      },
    },
    {
      name: "parent_thread_key",
      question: {
        id: "q-r6-parent-key",
        title: "Approve parent key action",
        parent_thread_key: `hq0:${sharedId}`,
        thread_key: sharedId,
        approval: {
          action: "restart",
          title: "Approve parent key action",
          subject: { thread_id: sharedId },
        },
      },
    },
    {
      name: "thread_key scoped to hq0",
      question: {
        id: "q-r6-thread-key",
        title: "Approve thread key action",
        thread_key: `hq0:${sharedId}`,
        approval: {
          action: "restart",
          title: "Approve thread key action",
          subject: { thread_id: sharedId },
        },
      },
    },
  ];

  const contextOnlyHq1 = {
    chatKey: `hq1:${sharedId}`,
    threadId: sharedId,
    environmentId: "hq1",
    projectKey: "DynacomSolutions/hq1-only-proj",
    projectName: "HQ1 Only Project",
    threadTitle: "HQ1 Parent Title",
    threadTitles: {
      [`hq1:${sharedId}`]: "HQ1 Parent Title",
      [sharedId]: "HQ1 Parent Title",
    },
    threadProjectMeta: new Map([
      [`hq1:${sharedId}`, { projectKey: "DynacomSolutions/hq1-only-proj", projectName: "HQ1 Only Project" }],
      [sharedId, { projectKey: "DynacomSolutions/hq1-only-proj", projectName: "HQ1 Only Project" }],
    ]),
  };

  for (const tc of cases) {
    const meta = resolveApprovalMetadata(tc.question, contextOnlyHq1);
    assert.notEqual(meta.thread?.label, "HQ1 Parent Title", `${tc.name}: must not leak hq1 thread title`);
    assert.equal(meta.thread?.isFallback, true, `${tc.name}: must fall back to safe label`);
    assert.equal(meta.project, null, `${tc.name}: must not leak hq1 project`);

    const localHost = makeStatefulReact();
    const fakeClient = {
      async listIssues() { return []; },
      async listQuestions() { return [tc.question]; },
      async answerQuestion() { return { ok: true }; },
      async dismissQuestion() { return { ok: true }; },
    };
    const renderCard = () => {
      localHost.reset();
      const t = NativeBottomPill({
        React: localHost.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        context: { ...contextOnlyHq1, scope: "inbox" },
        initialIssues: [],
        initialQuestions: [tc.question],
        disableLiveUpdates: true,
        initialExpanded: true,
        initialTab: "approval",
      });
      localHost.flush();
      return t;
    };
    const listTree = renderCard();
    const detailTree = openApprovalRow(listTree, renderCard, `momento:${tc.question.id}`);
    const allText = `${collectText(listTree)}\n${collectText(detailTree)}`;
    assert.doesNotMatch(allText, /HQ1 Parent Title/, `${tc.name}: rendered card must not show hq1 title`);
    assert.doesNotMatch(allText, /HQ1 Only Project/, `${tc.name}: rendered card must not show hq1 project name`);
    assert.doesNotMatch(allText, /hq1-only-proj/, `${tc.name}: rendered card must not show hq1 project key`);
  }
});

test("mo-xhe8u7 R7: hq0 approval never inherits hq1 parent project from lineage with matching bare thread ID", () => {
  const sharedId = "shared-r7-parent";
  const contextOnlyHq1 = {
    scope: "inbox",
    environmentId: "hq1",
    projectKey: "DynacomSolutions/hq1-parent-proj",
    projectName: "HQ1 Parent Project",
    threadTitles: {
      [`hq1:${sharedId}`]: "HQ1 Parent Title",
      [sharedId]: "HQ1 Parent Title",
    },
    threadProjectMeta: new Map([
      [`hq1:${sharedId}`, { projectKey: "DynacomSolutions/hq1-parent-proj", projectName: "HQ1 Parent Project" }],
      [sharedId, { projectKey: "DynacomSolutions/hq1-parent-proj", projectName: "HQ1 Parent Project" }],
    ]),
  };

  const cases = [
    {
      name: "v2Parent",
      question: {
        id: "q-r7-v2-parent",
        title: "Approve hq0 leaf with v2 hq1 parent",
        environment_id: "hq0",
        thread_key: "hq0:leaf-thread-1",
        approval: {
          action: "deploy",
          title: "Approve hq0 leaf",
          subject: {
            thread_id: "hq0:leaf-thread-1",
            lineage_entries: [
              { id: `t3-thread://v2/hq1/${sharedId}`, title: "HQ1 Parent Title" },
              { id: "hq0:leaf-thread-1", title: "HQ0 Leaf" },
            ],
          },
        },
      },
    },
    {
      name: "v2Leaf",
      question: {
        id: "q-r7-v2-leaf",
        title: "Approve v2 hq0 leaf with hq1 parent",
        thread_link: "t3-thread://v2/hq0/leaf-thread-2",
        approval: {
          action: "deploy",
          title: "Approve v2 hq0 leaf",
          subject: {
            thread_id: "leaf-thread-2",
            lineage_entries: [
              { id: sharedId, link: `t3-thread://v2/hq1/${sharedId}` },
              { id: "t3-thread://v2/hq0/leaf-thread-2" },
            ],
          },
        },
      },
    },
    {
      name: "distinctEnvParent",
      question: {
        id: "q-r7-distinct-env-parent",
        title: "Approve hq0 task with explicit hq1 parent",
        environment_id: "hq0",
        approval: {
          action: "deploy",
          title: "Approve hq0 task",
          subject: {
            thread_id: sharedId,
            lineage: [sharedId],
            lineage_links: { [sharedId]: `t3-thread://v2/hq1/${sharedId}` },
          },
        },
      },
    },
  ];

  for (const tc of cases) {
    const meta = resolveApprovalMetadata(tc.question, contextOnlyHq1);
    assert.equal(meta.project, null, `${tc.name}: hq0 approval must not inherit hq1 parent project`);
    assert.equal(meta.thread?.target?.environmentId, "hq0", `${tc.name}: navigation must still target hq0`);
  }
});

test("mo-xhe8u7 R6-2 (extra): explicit hq0 env and relative lineage links never open hq1 when only hq1 bare ID is loaded", () => {
  const sharedId = "shared-r6-nav";
  const qHq0Nav = {
    id: "q-r6-nav",
    title: "Approve hq0 nav action",
    environment_id: "hq0",
    thread_key: sharedId,
    approval: {
      action: "restart",
      title: "Approve hq0 nav action",
      subject: {
        thread_id: `hq0:child-thread`,
        lineage_entries: [
          { id: sharedId, title: "HQ0 Relative Parent", href: `/threads/${sharedId}` },
          { id: "scoped-path-parent", title: "HQ0 Scoped Path Parent", href: "/threads/hq0/scoped-path-parent" },
        ],
      },
    },
  };

  const opened = [];
  const resolveOnlyHq1 = (key) => {
    if (key === sharedId || key === "scoped-path-parent") return `hq1:${key}`;
    if (key === `hq1:${sharedId}`) return `hq1:${sharedId}`;
    return null;
  };

  const localHost = makeStatefulReact();
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [qHq0Nav]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const renderCard = () => {
    localHost.reset();
    const t = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      openThread: (target) => {
        opened.push(target);
        return { ok: true };
      },
      resolveThreadId: resolveOnlyHq1,
      context: {
        chatKey: `hq1:${sharedId}`,
        threadId: sharedId,
        environmentId: "hq1",
        scope: "inbox",
      },
      initialIssues: [],
      initialQuestions: [qHq0Nav],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    localHost.flush();
    return t;
  };

  const listTree = renderCard();
  const detailTree = openApprovalRow(listTree, renderCard, "momento:q-r6-nav");

  const relLink = findOne(detailTree, (n) => n.type === "a" && n.props?.href === `/threads/${sharedId}`);
  assert.ok(relLink, "expected relative lineage link");
  relLink.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(opened.at(-1), { environmentId: "hq0", threadId: sharedId });

  const scopedPathLink = findOne(
    detailTree,
    (n) => n.type === "a" && n.props?.href === "/threads/hq0/scoped-path-parent",
  );
  assert.ok(scopedPathLink, "expected scoped relative lineage link");
  scopedPathLink.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(opened.at(-1), { environmentId: "hq0", threadId: "scoped-path-parent" });

  const headerThreadBtn = findOne(
    detailTree,
    (n) => n.type === "button" && n.props?.["aria-label"] === "Open thread in T3",
  );
  assert.ok(headerThreadBtn, "expected header Open thread in T3 button");
  headerThreadBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(opened.at(-1), { environmentId: "hq0", threadId: "child-thread" });

  // Direct bridge test: explicit environmentId with threadKey must preserve hq0.
  const bridgeOpened = [];
  const bridgeRes = executeOpenThreadRequest(
    { environmentId: "hq0", threadKey: sharedId },
    (target) => {
      bridgeOpened.push(target);
      return { ok: true };
    },
    { resolveThreadId: resolveOnlyHq1, strictEnvironment: true },
  );
  assert.equal(bridgeRes.ok, true);
  assert.deepEqual(bridgeOpened, [{ environmentId: "hq0", threadId: sharedId }]);

  // Direct bridge test: invalid explicit environmentId must never fall back to bare thread resolution.
  const invalidOpened = [];
  const invalidRes = executeOpenThreadRequest(
    { environmentId: "bad/env", threadKey: sharedId },
    (target) => {
      invalidOpened.push(target);
      return { ok: true };
    },
    { resolveThreadId: resolveOnlyHq1, strictEnvironment: true },
  );
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidOpened.length, 0);
});

test("mo-xhe8u7 R6-3 (subjectTarget): extracts and renders target project from subject and subject.resource", () => {
  const cases = [
    {
      name: "subject.target_project",
      approval: {
        action: "grant_access",
        title: "Grant cross-project access",
        subject: {
          project: "DynacomSolutions/requester-proj",
          target_project: "DynacomSolutions/target-alpha",
        },
      },
      expected: "DynacomSolutions/target-alpha",
    },
    {
      name: "subject.targetProject",
      approval: {
        action: "grant_access",
        title: "Grant cross-project access",
        subject: {
          project: "DynacomSolutions/requester-proj",
          targetProject: "DynacomSolutions/target-beta",
        },
      },
      expected: "DynacomSolutions/target-beta",
    },
    {
      name: "subject.resource.target_project",
      approval: {
        action: "grant_access",
        title: "Grant cross-project access",
        subject: {
          project: "DynacomSolutions/requester-proj",
          resource: {
            target_project: "DynacomSolutions/target-gamma",
          },
        },
      },
      expected: "DynacomSolutions/target-gamma",
    },
    {
      name: "subject.resource.targetProject",
      approval: {
        action: "grant_access",
        title: "Grant cross-project access",
        subject: {
          project: "DynacomSolutions/requester-proj",
          resource: {
            targetProject: "DynacomSolutions/target-delta",
          },
        },
      },
      expected: "DynacomSolutions/target-delta",
    },
  ];

  for (const tc of cases) {
    const rows = extractApprovalDetails(tc.approval);
    assert.deepEqual(
      rows.filter((r) => r.label === "Target project"),
      [{ label: "Target project", value: tc.expected }],
      `${tc.name}: expected Target project row`,
    );
    assert.equal(
      rows.some((r) => /targetproject/i.test(r.label)),
      false,
      `${tc.name}: must not leak raw camelCase key`,
    );

    const q = { id: `q-${tc.name}`, title: tc.approval.title, approval: tc.approval };
    const localHost = makeStatefulReact();
    const fakeClient = {
      async listIssues() { return []; },
      async listQuestions() { return [q]; },
      async answerQuestion() { return { ok: true }; },
      async dismissQuestion() { return { ok: true }; },
    };
    const renderCard = () => {
      localHost.reset();
      const t = NativeBottomPill({
        React: localHost.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        context: { scope: "inbox" },
        initialIssues: [],
        initialQuestions: [q],
        disableLiveUpdates: true,
        initialExpanded: true,
        initialTab: "approval",
      });
      localHost.flush();
      return t;
    };
    const listTree = renderCard();
    const detailTree = openApprovalRow(listTree, renderCard, `momento:${q.id}`);
    const detailText = collectText(detailTree);
    assert.match(detailText, /requester-proj/, `${tc.name}: requester project must remain visible`);
    assert.match(detailText, /Target project/, `${tc.name}: Target project label must render`);
    assert.ok(detailText.includes(tc.expected), `${tc.name}: target project value must render`);
    localHost.cleanup();
  }
});

test("mo-io70lm R1: running tab stays expanded when only the current thread is active", async () => {
  const host = makeStatefulReact();
  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        listQuestions: async () => [],
        listIssues: async () => [],
        listWaitingIssues: async () => [],
        listProjects: async () => [],
        startLiveUpdates: () => () => {},
      },
      context: {
        chatKey: "hq0:t-live-only",
        threadId: "t-live-only",
        environmentId: "hq0",
        scope: "thread",
        isThreadRunning: true,
      },
      initialExpanded: false,
      initialTab: null,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  // Let initial refresh resolve so questionsLoaded becomes true with totalCount === 0.
  await new Promise((resolve) => setTimeout(resolve, 10));
  tree = renderPill();

  const ownTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "own");
  assert.ok(ownTab, "running tab is rendered when only the current thread is active");
  ownTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  // Re-render to verify the auto-collapse effect does not close it.
  tree = renderPill();

  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-tasks-list"] === "own"),
    "running panel must stay expanded when only the current thread is active",
  );
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-current-thread"] === "true"),
    "current thread live row is displayed inside expanded running tab",
  );

  host.cleanup();
});

test("mo-io70lm R1: older in-flight refresh resolving after question.opened SSE does not lose the new question", async () => {
  const host = makeStatefulReact();
  let capturedOnEvent = null;
  const deferredResolvers = [];

  const apiClient = {
    listQuestions: () => new Promise((resolve) => {
      deferredResolvers.push(resolve);
    }),
    listIssues: async () => [],
    listWaitingIssues: async () => [],
    listProjects: async () => [],
    startLiveUpdates: ({ onEvent }) => {
      capturedOnEvent = onEvent;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient,
      context: {
        chatKey: "hq0:t-sse-race",
        threadId: "t-sse-race",
        environmentId: "hq0",
        scope: "thread",
      },
      initialExpanded: false,
      initialTab: null,
      disableLiveUpdates: false,
    });
    host.flush();
    return tree;
  };

  // 1. Initial mount kicks off stale in-flight refresh(es).
  renderPill();
  assert.ok(typeof capturedOnEvent === "function", "SSE listener registered");
  const preEventCount = deferredResolvers.length;
  assert.ok(preEventCount >= 1, "initial refresh is in flight");

  // 2. SSE question.opened arrives while initial refresh is still in flight; triggers follow-up refresh.
  capturedOnEvent({
    kind: "question.opened",
    after: {
      question_id: "moq-sse-race-1",
      title: "Race question?",
      thread_key: "hq0:t-sse-race",
    },
  }, "evt-race-1", null);
  let tree = renderPill();
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input"),
    "new question tab appears immediately on question.opened SSE",
  );
  // 3. Stale in-flight refresh(es) resolve with [] AFTER question.opened arrived.
  // The coalesced follow-up refresh kicks off once the in-flight refresh settles.
  for (let i = 0; i < preEventCount; i += 1) {
    deferredResolvers[i]([]);
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
  tree = renderPill();

  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input"),
    "stale Refresh A must NOT overwrite or drop the newly opened SSE question",
  );
  assert.ok(deferredResolvers.length > preEventCount, "coalesced follow-up refresh triggered after stale refresh settles");

  // 4. Newer follow-up refresh resolves with the authoritative question.
  for (let i = preEventCount; i < deferredResolvers.length; i += 1) {
    deferredResolvers[i]([
      {
        id: "moq-sse-race-1",
        title: "Race question?",
        status: "open",
        thread_key: "hq0:t-sse-race",
        prompts: [{ id: "p-1", prompt: "Answer?", type: "text" }],
      },
    ]);
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
  tree = renderPill();

  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input"),
    "authoritative Refresh B preserves the newly opened question",
  );

  host.cleanup();
});

test("mo-ra0rim R8: lightbox saves opener focus before showModal, closes retained dialog ref on teardown, and restores focus to opener", () => {
  const origDocument = globalThis.document;
  const host = makeStatefulReact();
  const focusCalls = [];
  const openerEl = {
    tagName: "BUTTON",
    isConnected: true,
    focus() {
      focusCalls.push("opener");
      fakeDoc.activeElement = openerEl;
    },
  };
  const closeBtnEl = {
    tagName: "BUTTON",
    isConnected: true,
    focus() {
      focusCalls.push("close");
      fakeDoc.activeElement = closeBtnEl;
    },
  };
  const bodyEl = { tagName: "BODY", isConnected: true };
  const fakeDoc = { activeElement: openerEl, body: bodyEl };
  globalThis.document = fakeDoc;

  let showModalCalls = 0;
  let dialogCloseCalls = 0;
  const dialogEl = {
    open: false,
    showModal() {
      showModalCalls += 1;
      this.open = true;
      // Simulate real browser showModal() moving activeElement before JS continues.
      fakeDoc.activeElement = closeBtnEl;
    },
    close() {
      dialogCloseCalls += 1;
      this.open = false;
      fakeDoc.activeElement = bodyEl;
    },
  };

  try {
    const initialQuestions = [
      {
        id: "moq-r8-focus",
        title: "Inspect HTML preview",
        status: "open",
        thread_key: "hq0:t-r8-focus",
        prompts: [
          {
            id: "p1",
            prompt: "Review mockup",
            required: false,
            options: [
              {
                id: "opt-html",
                label: "Option HTML",
                preview: { html: "<p>Hello preview</p>" },
              },
            ],
          },
        ],
      },
    ];
    let dialogRefObj = null;
    const renderPill = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: {
          listQuestions: async () => initialQuestions,
          listIssues: async () => [],
          listWaitingIssues: async () => [],
          listProjects: async () => [],
          startLiveUpdates: () => () => {},
        },
        context: { chatKey: "hq0:t-r8-focus", threadId: "t-r8-focus", environmentId: "hq0", scope: "thread" },
        initialExpanded: true,
        initialTab: "input",
        initialQuestions,
        disableLiveUpdates: true,
      });
      const dlgNode = findOne(tree, (n) => n.type === "dialog" && n.props?.["data-t3-pill-lightbox"] === "true");
      if (dlgNode?.props?.ref) {
        dialogRefObj = dlgNode.props.ref;
        dialogRefObj.current = dialogEl;
      } else if (dialogRefObj) {
        // Simulate React detaching the ref when the <dialog> unmounts.
        dialogRefObj.current = null;
      }
      const closeBtnNode = findOne(tree, (n) => n.type === "button" && n.props?.className === "mo-preview-lightbox-close");
      if (closeBtnNode?.props?.ref) {
        closeBtnNode.props.ref.current = closeBtnEl;
      }
      host.flush();
      return tree;
    };

    openQuestionRow(renderPill(), renderPill, "moq-r8-focus");
    const detailTree = renderPill();
    const zoomBtn = findOne(detailTree, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
    assert.ok(zoomBtn, "Zoom button should render for HTML preview");

    // Focus is on the Zoom opener button right before clicking it.
    fakeDoc.activeElement = openerEl;
    zoomBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });

    const openTree = renderPill();
    assert.equal(showModalCalls, 1, "dialog.showModal() should be called once");
    assert.equal(fakeDoc.activeElement, closeBtnEl, "close button should hold focus while lightbox is open");

    const closeBtn = findOne(openTree, (n) => n.type === "button" && n.props?.className === "mo-preview-lightbox-close");
    assert.ok(closeBtn, "lightbox close button should render");
    closeBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });

    renderPill();
    assert.ok(dialogCloseCalls >= 1, "retained dialog ref must be closed during teardown even after ref detaches");
    assert.equal(fakeDoc.activeElement, openerEl, "focus must be restored to the Zoom opener button, not BODY");
    assert.equal(focusCalls.at(-1), "opener");
  } finally {
    host.cleanup();
    globalThis.document = origDocument;
  }
});

test("mo-ajjo9e R4-1: hard grace deadline timer surfaces warning at <=9.5s despite frequent SSE events and hanging slow requests", async () => {
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let fakeNow = 2_000_000;
  let nextTimerId = 1;
  const timers = new Map();

  Date.now = () => fakeNow;
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { fn, runAt: fakeNow + Math.max(0, Number(ms) || 0) });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  const runNextTimer = async () => {
    let bestId = null;
    let bestRunAt = Infinity;
    for (const [id, entry] of timers.entries()) {
      if (entry.runAt < bestRunAt) {
        bestRunAt = entry.runAt;
        bestId = id;
      }
    }
    if (bestId === null) return null;
    const entry = timers.get(bestId);
    timers.delete(bestId);
    fakeNow = entry.runAt;
    entry.fn();
    await flushMicrotasks();
    return entry.runAt;
  };

  try {
    const makeMemoStatefulReact = () => {
      const host = makeStatefulReact();
      const cbSlots = [];
      let cbIdx = 0;
      const origReset = host.reset;
      host.reset = () => {
        cbIdx = 0;
        origReset();
      };
      host.React.useCallback = (fn, deps) => {
        const i = cbIdx++;
        const prev = cbSlots[i];
        if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
          && deps.length === prev.deps.length
          && deps.every((d, j) => Object.is(d, prev.deps[j]))) {
          return prev.fn;
        }
        cbSlots[i] = { fn, deps };
        return fn;
      };
      return host;
    };
    const host = makeMemoStatefulReact();
    let onRefresh;
    let onEvent;
    let shouldFail = false;
    let hangForever = false;
    let failCalls = 0;

    const client = {
      resetAuthBackoff() {},
      listQuestions() {
        if (hangForever) {
          failCalls += 1;
          return new Promise(() => {}); // Simulate slow hanging HTTP response past grace ceiling
        }
        if (shouldFail) {
          failCalls += 1;
          const err = new Error("HTTP 503");
          err.status = 503;
          return Promise.reject(err);
        }
        return Promise.resolve([{
          id: "q-r4-1",
          title: "Open question",
          status: "open",
          thread_key: "hq0:t-r4-1",
          prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
        }]);
      },
      listIssues() {
        return Promise.resolve([]);
      },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        onEvent = opts.onEvent;
        return () => {};
      },
    };

    const fixedRandom = () => 0;
    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-r4-1", threadId: "t-r4-1", environmentId: "hq0", scope: "thread" },
        silentRetryRandom: fixedRandom,
      });
      host.flush();
      return t;
    };

    renderPill();
    await flushMicrotasks();
    const outageStart = fakeNow;
    shouldFail = true;
    onRefresh(); // 1st failure starts outage window at outageStart
    await flushMicrotasks();
    assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

    // Next retry hangs indefinitely while frequent SSE events keep arriving.
    hangForever = true;
    const retryAt = await runNextTimer();
    assert.ok(retryAt !== null);
    for (let i = 0; i < 10; i += 1) {
      fakeNow += 1200;
      onRefresh();
      onEvent({ kind: "question.created", question_id: `noise-${i}` }, `evt-${i}`, "question.created");
      await flushMicrotasks();
      if (findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true")) break;
    }

    // Fire deadline timer if not yet fired.
    while (!findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true")) {
      const firedAt = await runNextTimer();
      assert.ok(firedAt !== null, "hard grace deadline timer must be scheduled and surface warning");
    }

    const elapsedMs = fakeNow - outageStart;
    assert.ok(elapsedMs <= 10_000, `warning must surface within 10s (got ${elapsedMs}ms)`);
    assert.equal(failCalls, 2, "SSE bursts must not interrupt active grace window or trigger extra failing requests");
    host.cleanup();
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
});

test("mo-ajjo9e R4-2: inbox multi-project fetch preserves healthy projects on 503 and prioritizes 401/403 over 503", async () => {
  // Case A: project A returns 503, project B returns healthy task -> preserve project B's task.
  {
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expiresAt: Date.now() + 60_000,
      }),
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/v1/projects") {
          return new Response(JSON.stringify({
            items: [{ key: "org/proj-a", name: "Alpha" }, { key: "org/proj-b", name: "Beta" }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (parsed.pathname === "/api/v1/projects/org/proj-a/orchestrator-status") {
          return new Response(JSON.stringify({ error: "Service unavailable" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        if (parsed.pathname === "/api/v1/projects/org/proj-b/orchestrator-status") {
          return new Response(JSON.stringify({
            project: "org/proj-b",
            issues: [{ id: "mo-beta1", title: "Beta task", status: "in_progress", project: "org/proj-b" }],
            workers: [{ issue_id: "mo-beta1", status: "running", thread_key: "hq0:t-beta1" }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const feed = await client.loadPinnedFeedData({ scope: "inbox" });
    assert.ok(
      feed.activeTasks.some((item) => item.id === "mo-beta1" || item.issue_id === "mo-beta1" || item.title === "Beta task"),
      "healthy project B tasks must be preserved when project A returns 503",
    );
  }

  // Case B: project A returns 503, project B returns 401/403 -> auth error must surface (never masked by 503).
  for (const authStatus of [401, 403]) {
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expiresAt: Date.now() + 60_000,
      }),
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/v1/projects") {
          return new Response(JSON.stringify({
            items: [{ key: "org/proj-a", name: "Alpha" }, { key: "org/proj-b", name: "Beta" }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (parsed.pathname === "/api/v1/projects/org/proj-a/orchestrator-status") {
          return new Response(JSON.stringify({ error: "Service unavailable" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        if (parsed.pathname === "/api/v1/projects/org/proj-b/orchestrator-status") {
          return new Response(JSON.stringify({ error: `HTTP ${authStatus}` }), {
            status: authStatus,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await assert.rejects(
      () => client.loadPinnedFeedData({ scope: "inbox" }),
      (err) => err?.status === authStatus,
      `inbox loadPinnedFeedData must prioritize HTTP ${authStatus} over HTTP 503`,
    );
  }

  // Case C: all projects fail with 503 -> throw 503.
  {
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({
        token: "tok-test",
        expiresAt: Date.now() + 60_000,
      }),
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/v1/projects") {
          return new Response(JSON.stringify({
            items: [{ key: "org/proj-a", name: "Alpha" }, { key: "org/proj-b", name: "Beta" }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ error: "Service unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await assert.rejects(
      () => client.loadPinnedFeedData({ scope: "inbox" }),
      (err) => err?.status === 503,
      "inbox loadPinnedFeedData must throw 503 when all projects fail with 503",
    );
  }
});

test("mo-ajjo9e R4-3: fixed workspaceRoot with changed workspacePath clears Alpha's cached items during Beta failure", async () => {
  const host = makeStatefulReact();
  let failOutage = false;
  let activeContext = {
    scope: "project",
    workspaceRoot: "/work/shared-root",
    workspacePath: "/work/shared-root/alpha",
  };

  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (failOutage) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      return [{
        id: "q-r4-alpha",
        title: "Alpha question",
        status: "open",
        prompts: [{ id: "p-1", prompt: "Ship?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async loadPinnedFeedData() {
      if (failOutage) {
        const err = new Error("HTTP 503");
        err.status = 503;
        throw err;
      }
      return {
        project: "alpha",
        hasCompleteCounts: true,
        scopedItems: [],
        activeTasks: [{ id: "t-r4-alpha", title: "Alpha task", status: "in_progress", project: "alpha" }],
        waitingTasks: [],
      };
    },
    startLiveUpdates: () => () => {},
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: activeContext,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(
    renderPill(),
    "Alpha's cached items load initially under shared workspaceRoot",
  );

  // Keep workspaceRoot fixed, switch workspacePath to beta while backend returns 503.
  failOutage = true;
  activeContext = {
    scope: "project",
    workspaceRoot: "/work/shared-root",
    workspacePath: "/work/shared-root/beta",
  };
  assert.equal(
    renderPill(),
    null,
    "Alpha's cached items must clear immediately when workspacePath changes even with fixed workspaceRoot",
  );
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    renderPill(),
    null,
    "Alpha's cached items must NOT reappear while beta requests fail",
  );
  host.cleanup();
});

test("mo-ajjo9e R5-1: SSE events every 300ms with 650ms HTTP responses do not suppress 403 or 503 warnings", async () => {
  const createFakeClock = () => {
    let fakeNow = 3_000_000;
    let nextTimerId = 1;
    const timers = new Map();
    const realNow = Date.now;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    Date.now = () => fakeNow;
    globalThis.setTimeout = (fn, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: fakeNow + Math.max(0, Number(ms) || 0) });
      return id;
    };
    globalThis.clearTimeout = (id) => {
      timers.delete(id);
    };
    const flushMicrotasks = async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };
    const advanceBy = async (deltaMs) => {
      const target = fakeNow + deltaMs;
      while (true) {
        let bestId = null;
        let bestRunAt = Infinity;
        for (const [id, entry] of timers.entries()) {
          if (entry.runAt <= target && entry.runAt < bestRunAt) {
            bestId = id;
            bestRunAt = entry.runAt;
          }
        }
        if (bestId === null) break;
        const entry = timers.get(bestId);
        timers.delete(bestId);
        fakeNow = entry.runAt;
        entry.fn();
        await flushMicrotasks();
      }
      fakeNow = target;
      await flushMicrotasks();
    };
    return {
      now: () => fakeNow,
      advanceBy,
      flushMicrotasks,
      restore() {
        Date.now = realNow;
        globalThis.setTimeout = realSetTimeout;
        globalThis.clearTimeout = realClearTimeout;
      },
    };
  };

  for (const status of [403, 503]) {
    const clock = createFakeClock();
    try {
      const host = makeStatefulReact();
      const cbSlots = [];
      let cbIdx = 0;
      const origReset = host.reset;
      host.reset = () => {
        cbIdx = 0;
        origReset();
      };
      host.React.useCallback = (fn, deps) => {
        const i = cbIdx++;
        const prev = cbSlots[i];
        if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
          && deps.length === prev.deps.length
          && deps.every((d, j) => Object.is(d, prev.deps[j]))) {
          return prev.fn;
        }
        cbSlots[i] = { fn, deps };
        return fn;
      };
      let onRefresh;
      let onEvent;
      let callCount = 0;

      const client = {
        resetAuthBackoff() {},
        listQuestions() {
          callCount += 1;
          return new Promise((_resolve, reject) => {
            setTimeout(() => {
              const err = new Error(`HTTP ${status}`);
              err.status = status;
              reject(err);
            }, 650);
          });
        },
        listIssues() {
          return new Promise((resolve) => {
            setTimeout(() => resolve([]), 650);
          });
        },
        startLiveUpdates(opts) {
          onRefresh = opts.onRefresh;
          onEvent = opts.onEvent;
          return () => {};
        },
      };

      const fixedRandom = () => 0;
      const renderPill = () => {
        host.reset();
        const t = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.dynacom.dev",
          apiClient: client,
          hostApprovalsStore: null,
          context: { chatKey: `hq0:t-r5-1-${status}`, threadId: `t-r5-1-${status}`, environmentId: "hq0", scope: "thread" },
          silentRetryRandom: fixedRandom,
        });
        host.flush();
        return t;
      };

      const startMs = clock.now();
      renderPill();
      await clock.flushMicrotasks();

      let surfacedAtMs = null;
      // Fire SSE events every 300ms for up to 15s (HTTP takes 650ms each).
      for (let t = 300; t <= 15_000; t += 300) {
        await clock.advanceBy(300);
        if (findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true")) {
          surfacedAtMs = clock.now() - startMs;
          break;
        }
        onRefresh?.();
        onEvent?.({ kind: "question.created", question_id: `sse-${t}` }, `e-${t}`, "question.created");
        await clock.flushMicrotasks();
        if (findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true")) {
          surfacedAtMs = clock.now() - startMs;
          break;
        }
      }

      assert.ok(surfacedAtMs !== null, `HTTP ${status} warning must surface even with 300ms SSE bursts and 650ms HTTP`);
      if (status === 403) {
        assert.ok(
          surfacedAtMs <= 1000,
          `HTTP 403 must surface immediately on first settlement (~650ms), got ${surfacedAtMs}ms (calls=${callCount})`,
        );
        assert.equal(callCount, 1, "HTTP 403 must not be superseded by competing SSE refreshes before settling");
      } else {
        assert.ok(
          surfacedAtMs >= 8000 && surfacedAtMs <= 10_000,
          `HTTP 503 must surface within 8-10s grace window, got ${surfacedAtMs}ms (calls=${callCount})`,
        );
      }
      host.cleanup();
    } finally {
      clock.restore();
    }
  }
});

test("mo-ajjo9e R5-2: slow 12s sibling requests do not delay 503 grace ceiling or inbox 401/403 auth errors", async () => {
  const createFakeClock = () => {
    let fakeNow = 4_000_000;
    let nextTimerId = 1;
    const timers = new Map();
    const realNow = Date.now;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    Date.now = () => fakeNow;
    globalThis.setTimeout = (fn, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: fakeNow + Math.max(0, Number(ms) || 0) });
      return id;
    };
    globalThis.clearTimeout = (id) => {
      timers.delete(id);
    };
    const flushMicrotasks = async () => {
      for (let i = 0; i < 60; i += 1) await Promise.resolve();
    };
    const advanceBy = async (deltaMs) => {
      const target = fakeNow + deltaMs;
      while (true) {
        let bestId = null;
        let bestRunAt = Infinity;
        for (const [id, entry] of timers.entries()) {
          if (entry.runAt <= target && entry.runAt < bestRunAt) {
            bestId = id;
            bestRunAt = entry.runAt;
          }
        }
        if (bestId === null) break;
        const entry = timers.get(bestId);
        timers.delete(bestId);
        fakeNow = entry.runAt;
        entry.fn();
        await flushMicrotasks();
      }
      fakeNow = target;
      await flushMicrotasks();
    };
    return {
      now: () => fakeNow,
      advanceBy,
      flushMicrotasks,
      restore() {
        Date.now = realNow;
        globalThis.setTimeout = realSetTimeout;
        globalThis.clearTimeout = realClearTimeout;
      },
    };
  };

  // Case A: listQuestions returns immediate 503 while loadPinnedFeedData takes 12s.
  {
    const clock = createFakeClock();
    try {
      const host = makeStatefulReact();
      const cbSlots = [];
      let cbIdx = 0;
      const origReset = host.reset;
      host.reset = () => {
        cbIdx = 0;
        origReset();
      };
      host.React.useCallback = (fn, deps) => {
        const i = cbIdx++;
        const prev = cbSlots[i];
        if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
          && deps.length === prev.deps.length
          && deps.every((d, j) => Object.is(d, prev.deps[j]))) {
          return prev.fn;
        }
        cbSlots[i] = { fn, deps };
        return fn;
      };
      const client = {
        resetAuthBackoff() {},
        listQuestions() {
          const err = new Error("HTTP 503");
          err.status = 503;
          return Promise.reject(err);
        },
        loadPinnedFeedData() {
          return new Promise((resolve) => {
            setTimeout(() => resolve({
              project: null,
              projectThreadLink: null,
              allItems: [],
              scopedItems: [],
              runningTasks: [],
              activeTasks: [],
              waitingTasks: [],
              projectIconUrls: {},
              treeIssueIds: [],
              activeTreeIssueIds: [],
              treeThreadKeys: [],
              hasCompleteCounts: false,
            }), 12_000);
          });
        },
        startLiveUpdates() {
          return () => {};
        },
      };

      const fixedRandom = () => 0;
      const renderPill = () => {
        host.reset();
        const t = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.dynacom.dev",
          apiClient: client,
          hostApprovalsStore: null,
          context: { chatKey: "hq0:t-r5-2a", threadId: "t-r5-2a", environmentId: "hq0", scope: "thread" },
          silentRetryRandom: fixedRandom,
        });
        host.flush();
        return t;
      };

      const startMs = clock.now();
      renderPill();
      await clock.flushMicrotasks();
      assert.equal(
        findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
        null,
        "immediate 503 must stay silent inside grace window",
      );

      let surfacedAtMs = null;
      for (let t = 500; t <= 12_000; t += 500) {
        await clock.advanceBy(500);
        if (findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true")) {
          surfacedAtMs = clock.now() - startMs;
          break;
        }
      }
      assert.ok(surfacedAtMs !== null, "503 warning must surface before 12s sibling completes");
      assert.ok(
        surfacedAtMs >= 8000 && surfacedAtMs <= 10_000,
        `503 warning must surface within 8-10s grace ceiling (not 12s), got ${surfacedAtMs}ms`,
      );
      host.cleanup();
    } finally {
      clock.restore();
    }
  }

  // Case B: Inbox multi-project where project A returns immediate 401/403 while project B takes 12s.
  for (const authStatus of [401, 403]) {
    const clock = createFakeClock();
    try {
      const host = makeStatefulReact();
      const cbSlots = [];
      let cbIdx = 0;
      const origReset = host.reset;
      host.reset = () => {
        cbIdx = 0;
        origReset();
      };
      host.React.useCallback = (fn, deps) => {
        const i = cbIdx++;
        const prev = cbSlots[i];
        if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
          && deps.length === prev.deps.length
          && deps.every((d, j) => Object.is(d, prev.deps[j]))) {
          return prev.fn;
        }
        cbSlots[i] = { fn, deps };
        return fn;
      };
      const apiClient = createMomentoApiClient({
        origin: "https://momento.dynacom.dev",
        tokenExchangeImpl: async () => ({
          token: "tok-test",
          expiresAt: clock.now() + 60_000,
        }),
        fetchImpl: async (url) => {
          const parsed = new URL(url);
          if (parsed.pathname === "/api/v1/projects") {
            return new Response(JSON.stringify({
              items: [{ key: "org/proj-a", name: "Alpha" }, { key: "org/proj-b", name: "Beta" }],
            }), { status: 200, headers: { "content-type": "application/json" } });
          }
          if (parsed.pathname === "/api/v1/projects/org/proj-a/orchestrator-status") {
            return new Response(JSON.stringify({ error: `HTTP ${authStatus}` }), {
              status: authStatus,
              headers: { "content-type": "application/json" },
            });
          }
          if (parsed.pathname === "/api/v1/projects/org/proj-b/orchestrator-status") {
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve(new Response(JSON.stringify({
                  project: "org/proj-b",
                  issues: [],
                  workers: [],
                }), { status: 200, headers: { "content-type": "application/json" } }));
              }, 12_000);
            });
          }
          return new Response(JSON.stringify({ items: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      });
      const wrappedClient = {
        ...apiClient,
        startLiveUpdates() {
          return () => {};
        },
      };

      const renderPill = () => {
        host.reset();
        const t = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.dynacom.dev",
          apiClient: wrappedClient,
          hostApprovalsStore: null,
          context: { scope: "inbox" },
        });
        host.flush();
        return t;
      };

      const startMs = clock.now();
      renderPill();
      await clock.flushMicrotasks();
      assert.equal(clock.now(), startMs, `Inbox HTTP ${authStatus} check must stay at t=0ms`);
      assert.ok(
        findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
        `Inbox HTTP ${authStatus} from project A must surface immediately without waiting 12s for project B`,
      );
      host.cleanup();
    } finally {
      clock.restore();
    }
  }
});

test("mo-xhe8u7 R8: preserves literal %3A in delegated thread IDs and retains distinct parent sharing leaf bare ID while inheriting leaf title", () => {
  const bareDelegatedId = "thread:delegated-task:command%3Amcp%3Aabc-123%3Adelegate-task%3Aworker-1";
  const scopedDelegatedId = `hq0:${bareDelegatedId}`;

  // 1. Bare and scoped delegated thread IDs with literal %3A must preserve %3A verbatim in navigation target and title lookup.
  const bareMeta = resolveApprovalMetadata(
    {
      id: "moq-r8-bare",
      approval: {
        subject: {
          thread_id: bareDelegatedId,
        },
      },
    },
    {
      threadTitles: {
        [bareDelegatedId]: "Delegated Worker 1",
      },
    },
  );
  assert.equal(bareMeta.thread?.target?.threadId, bareDelegatedId, "bare delegated ID must not decode %3A");
  assert.equal(bareMeta.thread?.label, "Delegated Worker 1");

  const scopedMeta = resolveApprovalMetadata(
    {
      id: "moq-r8-scoped",
      approval: {
        subject: {
          thread_key: scopedDelegatedId,
        },
      },
    },
    {
      threadTitles: {
        [scopedDelegatedId]: "Scoped Delegated Worker 1",
      },
    },
  );
  assert.equal(scopedMeta.thread?.target?.environmentId, "hq0");
  assert.equal(scopedMeta.thread?.target?.threadId, bareDelegatedId, "scoped delegated ID must not decode %3A");
  assert.equal(scopedMeta.thread?.target?.chatKey, scopedDelegatedId);
  assert.equal(scopedMeta.thread?.label, "Scoped Delegated Worker 1");

  // 2. Distinct parent on hq1 sharing the leaf's bare ID on hq0 must stay in lineage, and matching leaf title must be inherited.
  const lineageMeta = resolveApprovalMetadata(
    {
      id: "moq-r8-lineage",
      environment_id: "hq0",
      thread_id: "thr-shared-99",
      approval: {
        subject: {
          lineage_entries: [
            { id: "hq1:thr-shared-99", title: "HQ1 Parent Orchestrator" },
            { id: "hq0:thr-shared-99", title: "HQ0 Leaf Worker" },
          ],
        },
      },
    },
    {},
  );
  assert.equal(lineageMeta.thread?.label, "HQ0 Leaf Worker", "leaf thread should inherit title from matching leaf lineage entry");
  assert.equal(lineageMeta.thread?.isFallback, false);
  assert.equal(lineageMeta.lineage.length, 1, "distinct hq1 parent sharing bare ID must not be filtered out");
  assert.equal(lineageMeta.lineage[0].label, "HQ1 Parent Orchestrator");
  assert.equal(lineageMeta.lineage[0].target?.environmentId, "hq1");
});

test("mo-xhe8u7 R9: literal %3A delegated ID never picks wrong env title regardless of load order, and link-only v2 thread/lineage resolve metadata", () => {
  const bareDelegatedId = "thread:delegated-task:command%3Amcp%3A999%3Adelegate-task%3Aworker-r9";

  // 1. hq1 loaded before hq0: bare key holds hq1's title, while scoped keys hold both hq1 and hq0.
  const threadTitlesHq1First = {
    [`hq1:${bareDelegatedId}`]: "HQ1 Delegated Title",
    [bareDelegatedId]: "HQ1 Delegated Title",
    [`hq0:${bareDelegatedId}`]: "HQ0 Delegated Title",
  };
  const hq0Meta = resolveApprovalMetadata(
    {
      id: "moq-r9-env-title",
      environment_id: "hq0",
      approval: {
        subject: {
          thread_id: bareDelegatedId,
        },
      },
    },
    {
      environmentId: "hq0",
      chatKey: `hq0:${bareDelegatedId}`,
      threadTitles: threadTitlesHq1First,
    },
  );
  assert.equal(hq0Meta.thread?.label, "HQ0 Delegated Title", "must resolve hq0 title, never hq1");
  assert.equal(hq0Meta.thread?.target?.environmentId, "hq0");

  // Also when hq0's scoped key is absent and only hq1's scoped + bare keys exist, never leak hq1's bare title to hq0.
  const hq0MissingMeta = resolveApprovalMetadata(
    {
      id: "moq-r9-env-title-missing",
      environment_id: "hq0",
      approval: {
        subject: {
          thread_id: bareDelegatedId,
        },
      },
    },
    {
      environmentId: "hq0",
      chatKey: "hq0:other-thread",
      threadTitles: {
        [`hq1:${bareDelegatedId}`]: "HQ1 Delegated Title",
        [bareDelegatedId]: "HQ1 Delegated Title",
      },
    },
  );
  assert.notEqual(hq0MissingMeta.thread?.label, "HQ1 Delegated Title", "must never fall back to conflicting hq1 bare title");

  // 2. Link-only v2 thread_link and lineage_entries (without duplicate ID fields) must resolve title, project, and parent lineage.
  const projectMap = new Map([
    ["hq0:thr-link-leaf", { projectKey: "org/link-project", projectName: "Link Project" }],
  ]);
  const linkOnlyMeta = resolveApprovalMetadata(
    {
      id: "moq-r9-links-only",
      approval: {
        subject: {
          thread_link: "https://t3.dynacom.dev/v2/hq0/thr-link-leaf",
          lineage_entries: [
            { thread_link: "https://t3.dynacom.dev/v2/hq0/thr-link-parent" },
          ],
        },
      },
    },
    {
      threadTitles: {
        "hq0:thr-link-leaf": "Leaf From Link",
        "hq0:thr-link-parent": "Parent From Link",
      },
      threadProjectMeta: projectMap,
    },
  );
  assert.equal(linkOnlyMeta.thread?.label, "Leaf From Link");
  assert.equal(linkOnlyMeta.thread?.target?.chatKey, "hq0:thr-link-leaf");
  assert.equal(linkOnlyMeta.project?.projectKey, "org/link-project");
  assert.equal(linkOnlyMeta.lineage.length, 1);
  assert.equal(linkOnlyMeta.lineage[0].label, "Parent From Link");
  assert.equal(linkOnlyMeta.lineage[0].target?.chatKey, "hq0:thr-link-parent");
});

test("mo-xhe8u7 R10: link-only v2 approvals resolve target title in list header, detail header, and Thread row, including /threads/v2/<env>/<id>", () => {
  const cases = [
    {
      name: "t3-thread://v2",
      id: "moq-r10-t3-v2",
      threadLink: "t3-thread://v2/hq0/thr-r10-t3",
      expectedChatKey: "hq0:thr-r10-t3",
      expectedEnv: "hq0",
      expectedThreadId: "thr-r10-t3",
      expectedTitle: "Target T3 V2 Thread",
      askedBy: "broker-bot-t3",
    },
    {
      name: "relative /v2",
      id: "moq-r10-rel-v2",
      threadLink: "/v2/hq0/thr-r10-rel",
      expectedChatKey: "hq0:thr-r10-rel",
      expectedEnv: "hq0",
      expectedThreadId: "thr-r10-rel",
      expectedTitle: "Target Rel V2 Thread",
      askedBy: "broker-bot-rel",
    },
    {
      name: "relative /threads/v2",
      id: "moq-r10-threads-v2",
      threadLink: "/threads/v2/hq0/thr-r10-threads-v2",
      expectedChatKey: "hq0:thr-r10-threads-v2",
      expectedEnv: "hq0",
      expectedThreadId: "thr-r10-threads-v2",
      expectedTitle: "Target Threads V2 Thread",
      askedBy: "broker-bot-tv2",
    },
    {
      name: "https /threads/v2",
      id: "moq-r10-https-threads-v2",
      threadLink: "https://t3.dynacom.dev/threads/v2/hq0/thr-r10-https-tv2",
      expectedChatKey: "hq0:thr-r10-https-tv2",
      expectedEnv: "hq0",
      expectedThreadId: "thr-r10-https-tv2",
      expectedTitle: "Target HTTPS Threads V2 Thread",
      askedBy: "broker-bot-htv2",
    },
  ];

  const threadTitles = Object.fromEntries(cases.map((c) => [c.expectedChatKey, c.expectedTitle]));
  const threadProjectMeta = new Map(
    cases.map((c) => [c.expectedChatKey, { projectKey: "org/r10-project", projectName: "R10 Project" }]),
  );

  for (const tc of cases) {
    const q = {
      id: tc.id,
      title: `Approve ${tc.name}`,
      asked_by: tc.askedBy,
      approval: {
        action: "deploy",
        title: `Approve ${tc.name}`,
        subject: {
          thread_link: tc.threadLink,
        },
      },
    };

    const meta = resolveApprovalMetadata(q, { threadTitles, threadProjectMeta });
    assert.equal(meta.thread?.label, tc.expectedTitle, `${tc.name}: Thread row label must match target title`);
    assert.equal(meta.thread?.target?.chatKey, tc.expectedChatKey, `${tc.name}: navigation chatKey`);
    assert.equal(meta.thread?.target?.environmentId, tc.expectedEnv, `${tc.name}: navigation environmentId`);
    assert.equal(meta.thread?.target?.threadId, tc.expectedThreadId, `${tc.name}: navigation threadId`);
    assert.equal(meta.project?.projectKey, "org/r10-project", `${tc.name}: project key`);

    const opened = [];
    const localHost = makeStatefulReact();
    const fakeClient = {
      async listIssues() { return []; },
      async listQuestions() { return [q]; },
      async answerQuestion() { return { ok: true }; },
      async dismissQuestion() { return { ok: true }; },
    };
    const renderCard = () => {
      localHost.reset();
      const t = NativeBottomPill({
        React: localHost.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        openThread: (target) => opened.push(target),
        context: {
          chatKey: "hq0:active-r10",
          threadId: "active-r10",
          environmentId: "hq0",
          scope: "inbox",
          threadTitles,
          threadProjectMeta,
        },
        initialIssues: [],
        initialQuestions: [q],
        disableLiveUpdates: true,
        initialExpanded: true,
        initialTab: "approval",
      });
      localHost.flush();
      return t;
    };

    const listTree = renderCard();
    const listRow = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:${tc.id}`);
    assert.ok(listRow, `${tc.name}: expected approval list row`);
    const listRowText = collectText(listRow);
    assert.match(listRowText, new RegExp(tc.expectedTitle), `${tc.name}: list header must show target thread title`);
    assert.doesNotMatch(listRowText, new RegExp(tc.askedBy), `${tc.name}: list header must not fall back to asked_by`);

    const detailTree = openApprovalRow(listTree, renderCard, `momento:${tc.id}`);
    const detailHeader = findOne(detailTree, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-qmeta"));
    assert.ok(detailHeader, `${tc.name}: expected approval detail header`);
    const detailHeaderText = collectText(detailHeader);
    assert.match(detailHeaderText, new RegExp(tc.expectedTitle), `${tc.name}: detail header must show target thread title`);
    assert.doesNotMatch(detailHeaderText, new RegExp(tc.askedBy), `${tc.name}: detail header must not fall back to asked_by`);

    const threadLink = findOne(detailTree, (n) => n.type === "a" && n.props?.href === tc.threadLink);
    assert.ok(threadLink, `${tc.name}: expected Thread row link`);
    threadLink.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(opened.length, 1, `${tc.name}: clicking Thread row link should navigate`);
    assert.equal(opened[0]?.environmentId, tc.expectedEnv, `${tc.name}: navigated environmentId`);
    assert.equal(opened[0]?.threadId, tc.expectedThreadId, `${tc.name}: navigated threadId`);
  }

  // Foreign-env conflict: explicit environment_id=hq0 must not leak hq1 title from a conflicting thread_link.
  const qForeign = {
    id: "moq-r10-foreign-env",
    environment_id: "hq0",
    title: "Approve foreign env",
    asked_by: "broker-bot-foreign",
    approval: {
      action: "deploy",
      title: "Approve foreign env",
      subject: {
        thread_link: "/threads/v2/hq1/thr-r10-foreign",
      },
    },
  };
  const foreignTitles = { "hq1:thr-r10-foreign": "HQ1 Secret Title" };
  const foreignHost = makeStatefulReact();
  const renderForeign = () => {
    foreignHost.reset();
    const t = NativeBottomPill({
      React: foreignHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return [qForeign]; },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      },
      context: {
        chatKey: "hq0:active-r10",
        threadId: "active-r10",
        environmentId: "hq0",
        scope: "inbox",
        threadTitles: foreignTitles,
      },
      initialIssues: [],
      initialQuestions: [qForeign],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    foreignHost.flush();
    return t;
  };
  const foreignListTree = renderForeign();
  const foreignRow = findOne(foreignListTree, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:moq-r10-foreign-env");
  // With mo-8dwwz6 (PR #154) fail-closed env parity + relative /threads/v2/ parsing,
  // contradictory-env approvals (hq0 + /threads/v2/hq1/...) are dropped fail-closed in Inbox.
  assert.equal(foreignRow, null, "contradictory-env approval is dropped fail-closed in Inbox");
  assert.doesNotMatch(collectText(foreignListTree), /HQ1 Secret Title/, "list header must never leak foreign-env title");

  // Non-v2 /threads/<bareId> relative browser link must remain non-v2 (R4-4).
  const nonV2Meta = resolveApprovalMetadata({
    id: "moq-r10-non-v2-bare",
    approval: {
      subject: {
        thread_link: "/threads/bare-legacy-id",
      },
    },
  });
  assert.equal(nonV2Meta.thread?.rawId, null, "non-v2 /threads/<bareId> must not be parsed as v2 thread identity");
  assert.equal(nonV2Meta.thread?.href, "/threads/bare-legacy-id");
  assert.equal(nonV2Meta.thread?.target, null, "non-v2 /threads/<bareId> must preserve relative browser navigation");
});

test("mo-xhe8u7 R11: rejects conflicting hq1 thread_link on explicit hq0 approval across metadata, project, titles, and both navigation controls", () => {
  const foreignHref = "/threads/v2/hq1/thr-r11-foreign";
  const threadTitles = {
    "hq1:thr-r11-foreign": "HQ1 Secret Foreign Thread",
    "hq0:thr-r11-local": "HQ0 Local Thread",
  };
  const threadProjectMeta = new Map([
    ["hq1:thr-r11-foreign", { projectKey: "org/hq1-secret-project", projectName: "HQ1 Secret Project" }],
    ["hq0:thr-r11-local", { projectKey: "org/hq0-local-project", projectName: "HQ0 Local Project" }],
  ]);

  const conflictVariants = [
    {
      name: "explicit environment_id",
      question: {
        id: "moq-r11-env-id",
        environment_id: "hq0",
        title: "Approve env_id conflict",
        asked_by: "agent-resource-broker",
        approval: {
          action: "deploy",
          title: "Approve env_id conflict",
          subject: { thread_link: foreignHref },
        },
      },
      expectAnyThread: false,
      expectProjectKey: null,
    },
    {
      name: "host_context.environment_id",
      question: {
        id: "moq-r11-host-env",
        host_context: { environment_id: "hq0" },
        title: "Approve host env conflict",
        asked_by: "agent-resource-broker",
        approval: {
          action: "deploy",
          title: "Approve host env conflict",
          subject: { thread_link: foreignHref },
        },
      },
      expectAnyThread: false,
      expectProjectKey: null,
    },
    {
      name: "host_context.chat_key",
      question: {
        id: "moq-r11-host-chat-key",
        host_context: { chat_key: "hq0:thr-r11-local" },
        title: "Approve host chat_key conflict",
        asked_by: "agent-resource-broker",
        approval: {
          action: "deploy",
          title: "Approve host chat_key conflict",
          subject: { thread_link: foreignHref },
        },
      },
      expectAnyThread: false,
      expectProjectKey: null,
    },
    {
      name: "explicit environment_id with local bare subject.thread_id",
      question: {
        id: "moq-r11-local-id-foreign-link",
        environment_id: "hq0",
        title: "Approve local id foreign link",
        asked_by: "agent-resource-broker",
        approval: {
          action: "deploy",
          title: "Approve local id foreign link",
          subject: {
            thread_id: "thr-r11-local",
            thread_link: foreignHref,
          },
        },
      },
      expectAnyThread: true,
      expectThreadLabel: "HQ0 Local Thread",
      expectProjectKey: "org/hq0-local-project",
      expectTargetEnv: "hq0",
    },
  ];

  for (const tc of conflictVariants) {
    const meta = resolveApprovalMetadata(tc.question, { threadTitles, threadProjectMeta });
    assert.notEqual(meta.project?.projectKey, "org/hq1-secret-project", `${tc.name}: must not adopt hq1 projectKey`);
    assert.notEqual(meta.project?.projectName, "HQ1 Secret Project", `${tc.name}: must not adopt hq1 projectName`);
    assert.equal(meta.project?.projectKey ?? null, tc.expectProjectKey, `${tc.name}: unexpected projectKey`);

    if (!tc.expectAnyThread) {
      assert.equal(meta.thread, null, `${tc.name}: conflicting hq1 thread_link must be rejected completely`);
    } else {
      assert.equal(meta.thread?.label, tc.expectThreadLabel, `${tc.name}: must keep hq0 thread label`);
      assert.equal(meta.thread?.href, null, `${tc.name}: must strip conflicting hq1 href`);
      assert.equal(meta.thread?.target?.environmentId, tc.expectTargetEnv, `${tc.name}: target must stay on hq0`);
      assert.equal(meta.thread?.target?.href, undefined, `${tc.name}: target href must not point to hq1`);
    }

    const opened = [];
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: {
          async listIssues() { return []; },
          async listQuestions() { return [tc.question]; },
          async answerQuestion() { return { ok: true }; },
          async dismissQuestion() { return { ok: true }; },
        },
        openThread: (target) => opened.push(target),
        context: {
          chatKey: "hq0:active-r11",
          threadId: "active-r11",
          environmentId: "hq0",
          scope: "inbox",
          threadTitles,
          threadProjectMeta,
        },
        initialIssues: [],
        initialQuestions: [tc.question],
        disableLiveUpdates: true,
        initialExpanded: true,
        initialTab: "approval",
      });
      host.flush();
      return t;
    };

    const listTree = render();
    const listRow = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:${tc.question.id}`);
    // With mo-8dwwz6 (PR #154) fail-closed env parity + relative /threads/v2/ parsing,
    // contradictory-env approvals (hq0 + /threads/v2/hq1/...) are dropped fail-closed in Inbox,
    // while resolveApprovalMetadata above still provides hq0-safe defense-in-depth.
    assert.equal(listRow, null, `${tc.name}: contradictory-env approval dropped fail-closed in Inbox`);
    assert.doesNotMatch(collectText(listTree), /HQ1 Secret Foreign Thread/, `${tc.name}: list must not leak hq1 title`);
    assert.doesNotMatch(collectText(listTree), /HQ1 Secret Project/, `${tc.name}: list must not leak hq1 project`);
  }
});

test("mo-xhe8u7 R11: subject-only thread_id approval resolves thread title in list header, detail header, and Thread row instead of asked_by", () => {
  const targetTitle = "Target Subject Worker Thread";
  const threadTitles = {
    "hq0:thr-r11-subj": targetTitle,
    "hq1:thr-r11-subj": "HQ1 Conflicting Subject Title",
  };
  const question = {
    id: "moq-r11-subject-only",
    environment_id: "hq0",
    title: "Approve resource raise",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      title: "Approve resource raise",
      subject: {
        thread_id: "thr-r11-subj",
      },
    },
  };

  const meta = resolveApprovalMetadata(question, { threadTitles });
  assert.equal(meta.thread?.label, targetTitle, "Thread row metadata must resolve hq0 target title");
  assert.equal(meta.thread?.target?.environmentId, "hq0");

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return [question]; },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      },
      context: {
        chatKey: "hq0:active-r11-subj",
        threadId: "active-r11-subj",
        environmentId: "hq0",
        scope: "inbox",
        threadTitles,
      },
      initialIssues: [],
      initialQuestions: [question],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    host.flush();
    return t;
  };

  const listTree = render();
  const listRow = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:${question.id}`);
  assert.ok(listRow, "expected approval list row");
  const listText = collectText(listRow);
  assert.match(listText, new RegExp(targetTitle), "list header must show resolved subject thread title");
  assert.doesNotMatch(listText, /agent-resource-broker/, "list header must not fall back to asked_by");
  assert.doesNotMatch(listText, /HQ1 Conflicting Subject Title/, "list header must never leak hq1 title");

  const detailTree = openApprovalRow(listTree, render, `momento:${question.id}`);
  const detailHeader = findOne(detailTree, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-qmeta"));
  assert.ok(detailHeader, "expected approval detail header");
  const detailHeaderText = collectText(detailHeader);
  assert.match(detailHeaderText, new RegExp(targetTitle), "detail header must show resolved subject thread title");
  assert.doesNotMatch(detailHeaderText, /agent-resource-broker/, "detail header must not fall back to asked_by");
  assert.doesNotMatch(detailHeaderText, /HQ1 Conflicting Subject Title/, "detail header must never leak hq1 title");

  const detailText = collectText(detailTree);
  assert.match(detailText, new RegExp(targetTitle), "Thread row must show resolved subject thread title");
  assert.doesNotMatch(detailText, /HQ1 Conflicting Subject Title/, "Thread row must never leak hq1 title");

  // Strict env isolation: subject.thread_id explicitly scoped to hq1 on an hq0 approval must not leak hq1 title.
  const conflictingSubject = {
    id: "moq-r11-subject-conflict",
    environment_id: "hq0",
    title: "Approve conflicting subject",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      title: "Approve conflicting subject",
      subject: {
        thread_id: "hq1:thr-r11-subj",
      },
    },
  };
  const conflictHost = makeStatefulReact();
  conflictHost.reset();
  const conflictTree = NativeBottomPill({
    React: conflictHost.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: {
      async listIssues() { return []; },
      async listQuestions() { return [conflictingSubject]; },
      async answerQuestion() { return { ok: true }; },
      async dismissQuestion() { return { ok: true }; },
    },
    context: {
      chatKey: "hq0:active-r11-subj",
      threadId: "active-r11-subj",
      environmentId: "hq0",
      scope: "inbox",
      threadTitles,
    },
    initialIssues: [],
    initialQuestions: [conflictingSubject],
    disableLiveUpdates: true,
    initialExpanded: true,
    initialTab: "approval",
  });
  conflictHost.flush();
  // With mo-8dwwz6 (PR #154) fail-closed env parity, contradictory-env approvals
  // (hq0 + hq1) are dropped at scope filtering and never leak hq1 titles in Inbox.
  const conflictRow = findOne(conflictTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:${conflictingSubject.id}`);
  assert.equal(conflictRow, null, "contradictory-env approval is dropped fail-closed by Inbox scope");
  assert.doesNotMatch(collectText(conflictTree), /HQ1 Conflicting Subject Title/, "conflicting hq1 subject.thread_id must never leak into hq0 header");
});

test("Android tabs always open lists and a feed refresh never selects a new detail", async () => {
  const { selectTab, reconcile } = await import("../mobile/overlay/apps/mobile/src/features/infinity/attention.ts");
  for (const tab of ["own", "waiting", "input", "approval"]) {
    for (const count of [1, 3]) {
      const rows = Array.from({ length: count }, (_, i) => ({ id: String(i), tab }));
      const list = selectTab(null, tab);
      assert.deepEqual(list, { tab });
      assert.equal(reconcile(list, rows), list);
      const detail = { tab, selected: "0" };
      assert.deepEqual(selectTab(detail, tab), { tab });
      assert.equal(selectTab(list, tab), null);
      const other = tab === "waiting" ? "input" : "waiting";
      assert.deepEqual(selectTab(detail, other), { tab: other });
      assert.equal(reconcile(detail, [{ tab, id: "late" }, ...rows]), detail);
      assert.equal(reconcile(detail, [{ tab, id: "late" }]).selected, undefined);
      assert.equal(reconcile(detail, []), null);
    }
  }
});

test("Android counter tabs render only the icon and number, with labels for screen readers", () => {
  const bar = fs.readFileSync(new URL("../mobile/overlay/apps/mobile/src/features/infinity/PillBar.tsx", import.meta.url), "utf8");
  const counters = bar.slice(bar.indexOf("{segments.map"));
  assert.match(counters, /accessibilityLabel=\{label\}/);
  assert.match(counters, /tabTitle\(tab\)/);
  assert.match(bar, /if \(tab === "ready_for_test"\)\s*\{\s*return <ReadyForTestIcon/);
  assert.match(counters, /<SymbolIcon tab=\{tab\}/);
  assert.deepEqual([...counters.matchAll(/<Text\b[^>]*>(.*?)<\/Text>/gs)].map(m => m[1].trim()), [
    "{displayCount}",
  ]);
  assert.match(bar, /activity \|\| "Working"/);
});

test("mo-xhe8u7 R12: bare subject.thread_id with hq0 lineage/thread_id rejects conflicting hq1 thread_link and subject.chat_key populates Thread row + navigation", () => {
  const threadTitles = {
    "hq0:thr-same-local": "HQ0 Local Same-ID Thread",
    "hq1:thr-same-local": "HQ1 Foreign Same-ID Thread",
    "hq0:thr-chatkey-only": "HQ0 ChatKey Only Thread",
  };
  const threadProjectMeta = new Map([
    ["hq0:thr-same-local", { projectKey: "ThomasMcFarlane/local-app", projectName: "Local App" }],
    ["hq1:thr-same-local", { projectKey: "ThomasMcFarlane/foreign-app", projectName: "Foreign App" }],
    ["hq0:thr-chatkey-only", { projectKey: "ThomasMcFarlane/local-app", projectName: "Local App" }],
  ]);

  // 1. Bare subject.thread_id with hq0 lineage / question.thread_id and conflicting hq1 thread_link
  const localSameIdQuestion = {
    id: "q-r12-same-local",
    title: "Approve local bare thread",
    asked_by: "agent-resource-broker",
    thread_id: "hq0:parent-r12",
    approval: {
      action: "resource.raise",
      title: "Approve local bare thread",
      subject: {
        thread_id: "thr-same-local",
        thread_link: "t3-thread://v2/hq1/thr-same-local",
      },
    },
  };
  const ctx = {
    chatKey: "hq0:active-r12",
    threadId: "active-r12",
    environmentId: "hq0",
    scope: "inbox",
    threadTitles,
    threadProjectMeta,
  };
  const meta1 = resolveApprovalMetadata(localSameIdQuestion, ctx);
  assert.equal(meta1.thread?.label, "HQ0 Local Same-ID Thread");
  assert.equal(meta1.thread?.href, null, "conflicting hq1 thread_link must be dropped");
  assert.equal(meta1.thread?.target?.environmentId, "hq0");
  assert.equal(meta1.thread?.target?.threadId, "thr-same-local");
  assert.equal(meta1.project?.projectName, "Local App");

  // Also verify lineage-only hq0 scoping rejects conflicting hq1 thread_link
  const lineageSameIdQuestion = {
    id: "q-r12-lineage-same-local",
    title: "Approve lineage bare thread",
    asked_by: "agent-resource-broker",
    lineage: ["hq0:thr-same-local"],
    approval: {
      action: "resource.raise",
      title: "Approve lineage bare thread",
      subject: {
        thread_id: "thr-same-local",
        thread_link: "t3-thread://v2/hq1/thr-same-local",
      },
    },
  };
  const metaLineage = resolveApprovalMetadata(lineageSameIdQuestion, ctx);
  assert.equal(metaLineage.thread?.label, "HQ0 Local Same-ID Thread");
  assert.equal(metaLineage.thread?.href, null);
  assert.equal(metaLineage.thread?.target?.environmentId, "hq0");

  // Render in NativeBottomPill and verify both header and Thread row click navigate to hq0, never hq1
  const opened1 = [];
  const host1 = makeStatefulReact();
  const render1 = () => {
    host1.reset();
    const t = NativeBottomPill({
      React: host1.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return [localSameIdQuestion]; },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      },
      openThread: (target) => opened1.push(target),
      context: ctx,
      initialIssues: [],
      initialQuestions: [localSameIdQuestion],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    host1.flush();
    return t;
  };
  const listTree1 = render1();
  // With mo-8dwwz6 (PR #154) fail-closed env parity, contradictory-env approvals
  // (hq0 lineage + hq1 link) are dropped at Inbox scope filtering (zero hq1 leakage),
  // while resolveApprovalMetadata above still provides hq0-safe defense-in-depth.
  const row1 = findOne(listTree1, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:q-r12-same-local");
  assert.equal(row1, null);
  assert.doesNotMatch(collectText(listTree1), /HQ1 Foreign Same-ID Thread|Foreign App/);
  host1.cleanup();

  // 2. subject.chat_key-only approval populates Thread row and navigation
  const chatKeyOnlyQuestion = {
    id: "q-r12-chatkey-only",
    title: "Approve chat_key only",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      title: "Approve chat_key only",
      subject: {
        chat_key: "hq0:thr-chatkey-only",
      },
    },
  };
  const meta2 = resolveApprovalMetadata(chatKeyOnlyQuestion, ctx);
  assert.equal(meta2.thread?.label, "HQ0 ChatKey Only Thread");
  assert.equal(meta2.thread?.target?.environmentId, "hq0");
  assert.equal(meta2.thread?.target?.threadId, "thr-chatkey-only");
  assert.equal(meta2.project?.projectName, "Local App");
});

test("mo-xhe8u7 R13: explicit env beats conflicting scoped subject/host_context, mismatched link IDs agree, lineage order is invariant, and all non-link scope fields extract", () => {
  const threadTitles = {
    "hq0:worker-7": "Review memory on hq0",
    "hq1:worker-7": "Plan deployment on hq1",
    "hq1:worker-8": "Other thread on hq1",
    "hq1:thr-r11-subj": "HQ1 Conflicting Subject Title",
    "hq0:thr-local": "HQ0 Local Thread",
  };
  const threadProjectMeta = new Map([
    ["hq0:worker-7", { projectKey: "team/billing", projectName: "Billing" }],
    ["hq1:worker-7", { projectKey: "team/release", projectName: "Releases" }],
  ]);
  const ctx = {
    chatKey: "hq0:current",
    environmentId: "hq0",
    scope: "inbox",
    threadId: "current",
    threadTitles,
    threadProjectMeta,
  };

  // 1a. Explicit environment_id: "hq0" rejects conflicting scoped subject.thread_id: "hq1:thr-r11-subj" in Thread row & navigation
  const conflictingSubject = {
    id: "moq-r13-explicit-env",
    environment_id: "hq0",
    title: "Approve conflicting subject",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      title: "Approve conflicting subject",
      subject: { thread_id: "hq1:thr-r11-subj" },
    },
  };
  const metaConflict = resolveApprovalMetadata(conflictingSubject, ctx);
  assert.equal(metaConflict.thread, null, "conflicting hq1 subject.thread_id must be rejected when environment_id is hq0");

  // 1b. Explicit environment_id: "hq0" with conflicting host_context.chat_key: "hq1:thr-r11-subj" and bare subject.thread_id: "thr-local"
  const conflictingHostCtx = {
    id: "moq-r13-host-conflict",
    environment_id: "hq0",
    host_context: { chat_key: "hq1:thr-r11-subj" },
    title: "Approve host conflict",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      title: "Approve host conflict",
      subject: { thread_id: "thr-local" },
    },
  };
  const openedHost = [];
  const hostA = makeStatefulReact();
  const renderHostA = () => {
    hostA.reset();
    const t = NativeBottomPill({
      React: hostA.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return [conflictingHostCtx]; },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      },
      openThread: (target) => openedHost.push(target),
      context: ctx,
      initialIssues: [],
      initialQuestions: [conflictingHostCtx],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    hostA.flush();
    return t;
  };
  const metaHostA = resolveApprovalMetadata(conflictingHostCtx, ctx);
  assert.equal(metaHostA.thread?.target?.environmentId, "hq0");
  assert.equal(metaHostA.thread?.target?.threadId, "thr-local");
  const listHostA = renderHostA();
  assert.equal(
    findOne(listHostA, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:moq-r13-host-conflict"),
    null,
    "contradictory-env approval is dropped fail-closed at Inbox scope",
  );
  assert.doesNotMatch(collectText(listHostA), /HQ1 Conflicting Subject Title/);
  hostA.cleanup();

  // 2. Conflicting thread IDs (thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-8") navigate identically
  const mismatchedLinkQ = {
    id: "moq-r13-mismatch",
    title: "Review resources",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      title: "Review resources",
      subject: {
        thread_id: "worker-7",
        thread_link: "/threads/v2/hq1/worker-8",
      },
    },
  };
  const openedMismatch = [];
  const hostB = makeStatefulReact();
  const renderHostB = () => {
    hostB.reset();
    const t = NativeBottomPill({
      React: hostB.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return [mismatchedLinkQ]; },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      },
      openThread: (target) => openedMismatch.push(target),
      context: ctx,
      initialIssues: [],
      initialQuestions: [mismatchedLinkQ],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    hostB.flush();
    return t;
  };
  const detailHostB = openApprovalRow(renderHostB(), renderHostB, "momento:moq-r13-mismatch");
  for (const btn of findNodes(detailHostB, (n) => n.props?.["data-t3-approval-thread-link"] === "true" || n.props?.["aria-label"] === "Open thread in T3")) {
    btn.props.onClick?.({ preventDefault() {}, stopPropagation() {} });
  }
  assert.ok(openedMismatch.length >= 2, "expected both header and Thread row nav clicks");
  assert.equal(openedMismatch[0].chatKey, openedMismatch[1].chatKey, "header and Thread row must open identical chatKey");
  assert.equal(openedMismatch[0].threadId, openedMismatch[1].threadId, "header and Thread row must open identical threadId");
  assert.equal(openedMismatch[0].environmentId, "hq1");
  hostB.cleanup();

  // 3. Lineage order invariance: [{"thread_id":"hq0:parent"},{"thread_id":"hq1:worker-7"}] and reverse select same env (hq1)
  const makeLineageQ = (entries) => ({
    id: "moq-r13-lineage-order",
    title: "Review resources",
    asked_by: "agent-resource-broker",
    lineage_entries: entries,
    approval: {
      action: "resource.raise",
      title: "Review resources",
      subject: {
        thread_id: "worker-7",
        thread_link: "/threads/v2/hq1/worker-7",
      },
    },
  });
  const metaOrder1 = resolveApprovalMetadata(makeLineageQ([{ thread_id: "hq0:parent" }, { thread_id: "hq1:worker-7" }]), ctx);
  const metaOrder2 = resolveApprovalMetadata(makeLineageQ([{ thread_id: "hq1:worker-7" }, { thread_id: "hq0:parent" }]), ctx);
  assert.equal(metaOrder1.thread?.target?.environmentId, metaOrder2.thread?.target?.environmentId);
  assert.equal(metaOrder1.project?.projectName, metaOrder2.project?.projectName);
  assert.equal(metaOrder1.thread?.target?.environmentId, "hq1");
  assert.equal(metaOrder1.project?.projectName, "Releases");

  // 4. All 4 additional non-link scope fields extract hq0 and reject conflicting hq1 link
  const scopeVariants = [
    {
      name: "approval.thread",
      q: {
        id: "moq-r13-s1",
        approval: { action: "resource.raise", thread: "hq0:worker-7", subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-7" } },
      },
    },
    {
      name: "host_context.lineage",
      q: {
        id: "moq-r13-s2",
        host_context: { lineage: ["hq0:worker-7"] },
        approval: { action: "resource.raise", subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-7" } },
      },
    },
    {
      name: "approval.target.lineage_entries",
      q: {
        id: "moq-r13-s3",
        approval: { action: "resource.raise", target: { lineage_entries: [{ thread_id: "hq0:worker-7" }] }, subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-7" } },
      },
    },
    {
      name: "approval.subject.lineage_entries[].id",
      q: {
        id: "moq-r13-s4",
        approval: { action: "resource.raise", subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-7", lineage_entries: [{ id: "hq0:worker-7" }] } },
      },
    },
  ];
  for (const v of scopeVariants) {
    const m = resolveApprovalMetadata(v.q, ctx);
    assert.equal(m.thread?.target?.environmentId, "hq0", `${v.name}: must resolve hq0`);
    assert.equal(m.project?.projectName, "Billing", `${v.name}: must resolve Billing`);
    assert.equal(m.thread?.href, null, `${v.name}: must drop conflicting hq1 link`);
  }
});

test("mo-xhe8u7 R14: header label, Thread row, project metadata, and both navigation buttons agree across lineage conflict, mismatched v2 link, and conflicting parent thread_key/host_context", () => {
  const threadTitles = {
    "hq0:worker-7": "HQ0 Worker Seven",
    "hq1:worker-7": "HQ1 Worker Seven",
    "hq1:worker-8": "HQ1 Worker Eight",
    "hq0:parent": "HQ0 Parent Thread",
  };
  const threadProjectMeta = new Map([
    ["hq0:worker-7", { projectKey: "org/billing", projectName: "Billing" }],
    ["hq1:worker-7", { projectKey: "org/releases", projectName: "Releases" }],
    ["hq1:worker-8", { projectKey: "org/compliance", projectName: "Compliance" }],
    ["hq0:parent", { projectKey: "org/parent", projectName: "Parent" }],
  ]);

  const cases = [
    {
      name: "host_context.lineage beats conflicting hq1 thread_link in both headers",
      question: {
        id: "moq-r14-1",
        title: "Host lineage vs link",
        asked_by: "agent-resource-broker",
        host_context: { lineage: ["hq0:worker-7"] },
        approval: {
          action: "resource.raise",
          subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-7" },
        },
      },
      expectTitle: "HQ0 Worker Seven",
      expectProject: "Billing",
      expectEnv: "hq0",
      expectThreadId: "worker-7",
      expectFilteredByParity: true,
    },
    {
      name: "mismatched bare thread_id + v2 thread_link aligns displayed title, project, and navigation on worker-8",
      question: {
        id: "moq-r14-2",
        title: "Mismatched v2 link",
        asked_by: "agent-resource-broker",
        approval: {
          action: "resource.raise",
          subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-8" },
        },
      },
      expectTitle: "HQ1 Worker Eight",
      expectProject: "Compliance",
      expectEnv: "hq1",
      expectThreadId: "worker-8",
    },
    {
      name: "subject.thread_id aligns header and Thread row over parent question.thread_key",
      question: {
        id: "moq-r14-3",
        title: "Parent thread_key vs subject",
        asked_by: "agent-resource-broker",
        thread_key: "hq0:parent",
        approval: {
          action: "resource.raise",
          subject: { thread_id: "hq1:worker-7" },
        },
      },
      expectTitle: "HQ1 Worker Seven",
      expectProject: "Releases",
      expectEnv: "hq1",
      expectThreadId: "worker-7",
      expectFilteredByParity: true,
    },
    {
      name: "subject.thread_id aligns header and Thread row over conflicting host_context.chat_key",
      question: {
        id: "moq-r14-4",
        title: "Host chat_key vs subject",
        asked_by: "agent-resource-broker",
        host_context: { chat_key: "hq0:parent" },
        approval: {
          action: "resource.raise",
          subject: { thread_id: "hq1:worker-7" },
        },
      },
      expectTitle: "HQ1 Worker Seven",
      expectProject: "Releases",
      expectEnv: "hq1",
      expectThreadId: "worker-7",
      expectFilteredByParity: true,
    },
  ];

  for (const tc of cases) {
    const meta = resolveApprovalMetadata(tc.question, { threadTitles, threadProjectMeta });
    assert.equal(meta.thread?.label, tc.expectTitle, `${tc.name}: Thread row label`);
    assert.equal(meta.project?.projectName, tc.expectProject, `${tc.name}: Project name`);
    assert.equal(meta.thread?.target?.environmentId, tc.expectEnv, `${tc.name}: Thread row target env`);
    assert.equal(meta.thread?.target?.threadId, tc.expectThreadId, `${tc.name}: Thread row target threadId`);

    const opened = [];
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: {
          async listIssues() { return []; },
          async listQuestions() { return [tc.question]; },
          async answerQuestion() { return { ok: true }; },
          async dismissQuestion() { return { ok: true }; },
        },
        openThread: (target) => opened.push(target),
        context: {
          chatKey: "hq0:active-r14",
          threadId: "active-r14",
          environmentId: "hq0",
          scope: "inbox",
          threadTitles,
          threadProjectMeta,
        },
        initialIssues: [],
        initialQuestions: [tc.question],
        disableLiveUpdates: true,
        initialExpanded: true,
        initialTab: "approval",
      });
      host.flush();
      return t;
    };

    const listTree = render();
    const listRow = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === `momento:${tc.question.id}`);
    if (tc.expectFilteredByParity) {
      assert.equal(listRow, null, `${tc.name}: contradictory-env approval dropped fail-closed in Inbox scope`);
      continue;
    }
    assert.ok(listRow, `${tc.name}: list row`);
    assert.match(collectText(listRow), new RegExp(tc.expectTitle), `${tc.name}: list header title`);

    const detailTree = openApprovalRow(listTree, render, `momento:${tc.question.id}`);
    const detailText = collectText(detailTree);
    assert.match(detailText, new RegExp(tc.expectTitle), `${tc.name}: detail header title`);
    assert.match(detailText, new RegExp(tc.expectProject), `${tc.name}: detail project name`);
    const headerBtn = findOne(detailTree, (n) => n.type === "button" && n.props?.["aria-label"] === "Open thread in T3");
    assert.ok(headerBtn, `${tc.name}: header Open thread button`);
    headerBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(opened.at(-1)?.environmentId, tc.expectEnv, `${tc.name}: header click env`);
    assert.equal(opened.at(-1)?.threadId, tc.expectThreadId, `${tc.name}: header click threadId`);

    const threadRowBtn = findOne(
      detailTree,
      (n) => (n.type === "button" || n.type === "a") && collectText(n).includes(tc.expectTitle) && n !== headerBtn,
    );
    assert.ok(threadRowBtn, `${tc.name}: Thread row button`);
    threadRowBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(opened.at(-1)?.environmentId, tc.expectEnv, `${tc.name}: Thread row click env`);
    assert.equal(opened.at(-1)?.threadId, tc.expectThreadId, `${tc.name}: Thread row click threadId`);
  }
});

test("mo-xhe8u7 R15: live title beats stale thread_title, conflicting same-env link drops href fallback, and relative delegated links stay visible in Inbox", () => {
  const threadTitles = {
    "hq1:worker-7": "HQ1 Worker Seven",
    "hq1:worker-8": "HQ1 Worker Eight",
    "hq0:thread:delegated-task:command%3Amcp%3Aabc": "HQ0 Delegated Worker",
  };
  const threadProjectMeta = new Map([
    ["hq1:worker-7", { projectKey: "org/releases", projectName: "Releases" }],
    ["hq0:thread:delegated-task:command%3Amcp%3Aabc", { projectKey: "org/billing", projectName: "Billing" }],
  ]);

  // 1. Supplied thread_title must not override live threadTitles in Thread row;
  //    and conflicting same-env thread_link (/threads/v2/hq1/worker-8) must drop href fallback.
  const mismatchQ = {
    id: "moq-r15-mismatch",
    title: "Same-env link mismatch",
    asked_by: "agent-resource-broker",
    approval: {
      action: "resource.raise",
      subject: {
        thread_id: "hq1:worker-7",
        thread_title: "Stale Supplied Title",
        thread_link: "/threads/v2/hq1/worker-8",
      },
    },
  };
  const meta1 = resolveApprovalMetadata(mismatchQ, { threadTitles, threadProjectMeta });
  assert.equal(meta1.thread?.label, "HQ1 Worker Seven", "Thread row must prefer live resolved worker title over stale thread_title");
  assert.equal(meta1.thread?.href, null, "conflicting same-env thread_link must drop href so browser cannot fall back to worker-8");
  assert.equal(meta1.thread?.target?.environmentId, "hq1");
  assert.equal(meta1.thread?.target?.threadId, "worker-7");
  assert.equal(meta1.thread?.target?.href, undefined);

  // 2. Valid relative delegated-thread link must NOT derive a bogus env in parseThreadRef
  //    and must stay visible in Inbox scope.
  const delegatedId = "thread:delegated-task:command%3Amcp%3Aabc";
  const delegatedQ = {
    id: "moq-r15-rel-delegated",
    title: "Relative delegated link",
    asked_by: "agent-resource-broker",
    host_context: { environment_id: "hq0" },
    approval: {
      action: "resource.raise",
      subject: {
        thread_id: `hq0:${delegatedId}`,
        thread_link: `/threads/v2/hq0/${delegatedId}`,
      },
    },
  };
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return [delegatedQ]; },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      },
      context: {
        chatKey: "hq0:active-r15",
        threadId: "active-r15",
        environmentId: "hq0",
        scope: "inbox",
        threadTitles,
        threadProjectMeta,
      },
      initialIssues: [],
      initialQuestions: [delegatedQ],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "approval",
    });
    host.flush();
    return t;
  };
  const listTree = render();
  const row = findOne(listTree, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:moq-r15-rel-delegated");
  assert.ok(row, "valid relative delegated-thread link must remain visible in Inbox scope");
  assert.match(collectText(row), /HQ0 Delegated Worker/);
});

test("mo-0zt8p0 #3/#5: surfaced outage clears loadError and non-auth streamError on recovery while preserving SSE auth errors until onOpen", async () => {
  const host = makeStatefulReact();
  let mode = "ok";
  let onRefresh;
  let onError;
  let onOpen;
  let qCalls = 0;

  const client = {
    resetAuthBackoff() {},
    async listQuestions() {
      qCalls += 1;
      if (mode === "outage") {
        const err = new Error("Service Unavailable");
        err.status = 503;
        throw err;
      }
      if (mode === "token_backoff") {
        const err = new Error("Momento token exchange temporarily unavailable (backing off).");
        err.code = "token_backoff";
        err.transient = true;
        throw err;
      }
      return [{
        id: "q-recover",
        title: "Recoverable question",
        status: "open",
        thread_key: "hq0:t-recover",
        prompts: [{ id: "p-1", prompt: "Ok?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      if (mode === "outage") {
        const err = new Error("Service Unavailable");
        err.status = 503;
        throw err;
      }
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      onError = opts.onError;
      onOpen = opts.onOpen;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      silentRetryDelays: [15],
      silentRetryJitterMs: 0,
      context: { chatKey: "hq0:t-recover", threadId: "t-recover", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  // Initial healthy load.
  renderPill();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

  // Trigger persistent transient outage -> exhausts silent retry and surfaces banner.
  mode = "outage";
  onRefresh();
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    "exhausted transient outage must surface Momento sync paused",
  );

  // Also set streamError via terminal 403 SSE error.
  const sse403 = new Error("SSE HTTP 403");
  sse403.status = 403;
  onError(sse403);
  assert.ok(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"));

  // Next REST poll succeeds -> clears loadError, MUST preserve SSE 403 streamError until onOpen.
  mode = "ok";
  onRefresh();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    "healthy REST poll must preserve active SSE 403 auth error until stream authorization succeeds",
  );

  // Once SSE authorization succeeds (onOpen), streamError clears.
  onOpen();
  assert.equal(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    null,
    "SSE onOpen must clear active SSE auth error",
  );

  // Subsequent single transient token_backoff blip must retry silently (NOT surface immediately).
  const callsBeforeBlip = qCalls;
  mode = "token_backoff";
  onRefresh();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(
    findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
    null,
    "transient token_backoff after recovery must retry silently without flashing Momento sync paused",
  );
  // Let the silent retry recover.
  mode = "ok";
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(qCalls > callsBeforeBlip + 1, "expected silent retry to re-query after token_backoff");
  assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
  host.cleanup();
});

test("mo-0zt8p0 R2: SSE 401/403/auth_backoff survives 410, 503 and healthy REST until onOpen", async () => {
  const authErrors = [
    Object.assign(new Error("SSE HTTP 401"), { status: 401 }),
    Object.assign(new Error("SSE HTTP 403"), { status: 403 }),
    Object.assign(new Error("Auth backoff"), { code: "auth_backoff" }),
  ];

  for (const err of authErrors) {
    const host = makeStatefulReact();
    let onRefresh;
    let onError;
    let onOpen;
    let onEvent;

    const client = {
      resetAuthBackoff() {},
      async listQuestions() { return []; },
      async listIssues() { return []; },
      startLiveUpdates(opts) {
        onRefresh = opts.onRefresh;
        onError = opts.onError;
        onOpen = opts.onOpen;
        onEvent = opts.onEvent;
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: client,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-sse-auth", threadId: "t-sse-auth", environmentId: "hq0", scope: "thread" },
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise(setImmediate);
    assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);

    onError(err);
    assert.ok(
      findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"),
      `${err.message}: SSE auth error must surface immediately`,
    );

    for (const status of [410, 503]) {
      onError(Object.assign(new Error(`SSE HTTP ${status}`), { status }));
      onRefresh();
      await new Promise(setImmediate);
      assert.equal(pausedReason(renderPill()), err.message,
        `SSE ${status} and healthy REST must preserve the original ${err.message}`);
    }

    onOpen();
    assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
    onError(err);
    onEvent({ kind: "heartbeat" });
    assert.equal(findOne(renderPill(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
    host.cleanup();
  }
});

for (const scope of ["inbox", "project"]) {
  test(`mo-0zt8p0 R2: stalled ${scope} retry warns within grace and recovers on the default poll`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
    const origin = "https://momento.dynacom.dev";
    let attempts = 0;
    let finishStalled;
    const client = createMomentoApiClient({
      origin,
      tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/events/stream")) return new Promise(() => {});
        if (path.endsWith("/projects")) return Response.json([{ key: "org/Alpha" }]);
        if (path.endsWith(scope === "inbox" ? "/questions" : "/orchestrator-status")) {
          if (++attempts === 1) return new Response(null, { status: 503 });
          if (attempts === 2) return new Promise((resolve) => { finishStalled = resolve; });
        }
        return Response.json({ items: [], issues: [] });
      },
    });
    const mount = () => {
      const host = makeStatefulReact();
      t.after(() => host.cleanup());
      const render = (mounting = false) => {
        host.reset();
        const tree = NativeBottomPill({
          React: host.React, jsx, momentoOrigin: origin, apiClient: client,
          hostApprovalsStore: null, context: { scope, projectKey: scope === "project" ? "org/Alpha" : null },
        });
        if (mounting) host.flush();
        return findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
      };
      assert.equal(render(true), null);
      return render;
    };
    const advance = async (ms) => {
      t.mock.timers.tick(ms);
      await new Promise(setImmediate);
    };
    const first = mount();
    await advance(0);
    await advance(REFRESH_SILENT_RETRY_MIN_GRACE_MS - 1);
    assert.equal(attempts, 2);
    assert.equal(first(), null);
    const late = scope === "inbox" ? mount() : null;
    await advance(0);
    await advance(REFRESH_SILENT_RETRY_HARD_CEILING_MS - REFRESH_SILENT_RETRY_MIN_GRACE_MS + 1);
    assert.ok(first(), "the second fetch is still pending at the deadline");
    if (late) {
      assert.ok(late(), "a second pane must inherit the first pane's deadline");
      assert.equal(attempts, 2);
    }
    await advance(DEFAULT_POLL_INTERVAL_MS - REFRESH_SILENT_RETRY_HARD_CEILING_MS);
    assert.equal(first(), null, "the healthy poll clears the warning");
    if (late) assert.equal(late(), null, "the healthy poll also clears the second pane");
    assert.equal(attempts, 3, "all panes share the healthy replacement read");
    finishStalled(new Response(null, { status: 500 }));
    await advance(0);
    await advance(REFRESH_SILENT_RETRY_HARD_CEILING_MS);
    assert.equal(first(), null, "late failure of a superseded retry cannot restore the banner");
  });
}

for (const { before, newOutage = false } of [
  { before: true },
  { before: false },
  { before: false, newOutage: true },
]) {
  const scenario = before ? "before 503, stalled retry" : newOutage ? "after 503, new outage" : "after 503, healthy retry";
  test(`mo-0zt8p0 R3: question.answered ${scenario}`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
    const first = Promise.withResolvers();
    const retry = Promise.withResolvers();
    const origin = "https://momento.dynacom.dev";
    let attempts = 0;
    let onEvent;
    const core = createMomentoApiClient({
      origin,
      tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/events/stream")) return new Promise(() => {});
        if (path.endsWith("/questions")) {
          attempts++;
          if (attempts === 1) return first.promise;
          if (attempts === 2) return retry.promise;
          if (newOutage && attempts === 3) return new Response(null, { status: 503 });
          if (newOutage && attempts === 4) return new Promise(() => {});
        }
        return Response.json({ items: [] });
      },
    });
    const apiClient = {
      ...core,
      startLiveUpdates(opts) {
        onEvent = opts.onEvent;
        return core.startLiveUpdates(opts);
      },
    };
    const host = makeStatefulReact();
    t.after(() => host.cleanup());
    const warning = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React, jsx, momentoOrigin: origin, apiClient,
        hostApprovalsStore: null, context: { scope: "inbox" },
      });
      return Boolean(findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true"));
    };
    const advance = async (ms) => {
      t.mock.timers.tick(ms);
      await new Promise(setImmediate);
    };
    const answer = () => onEvent({ kind: "question.answered", question_id: "q-race" });
    assert.equal(warning(), false);
    host.flush();
    await advance(0);
    assert.equal(attempts, 1);
    if (before) answer();
    first.resolve(new Response(null, { status: 503 }));
    await advance(0);
    await advance(GET_RETRY_BASE_MS);
    assert.equal(attempts, 2);
    if (!before) {
      answer();
      retry.resolve(Response.json({ items: [] }));
      await advance(0);
      assert.equal(attempts, 3, "recovery triggers one fresh snapshot after the answer");
    }
    await advance(REFRESH_SILENT_RETRY_HARD_CEILING_MS - GET_RETRY_BASE_MS - 1);
    assert.equal(warning(), false);
    await advance(1);
    assert.equal(warning(), before, "only the original stalled read should warn at its deadline");
    await advance(GET_RETRY_BASE_MS);
    assert.equal(warning(), before || newOutage, "a fresh 503 has its own deadline");
    await advance(DEFAULT_POLL_INTERVAL_MS - REFRESH_SILENT_RETRY_HARD_CEILING_MS - GET_RETRY_BASE_MS);
    assert.equal(warning(), false, "the default poll can replace a stalled retry");
  });
}

test("mo-xhe8u7 R16: short relative link filtering, relative delegated worker badge, sidebar/card worker alignment, and lineage href conflict fallback", () => {
  // 1. Short relative link (/v2/hq1/worker-7) with hq0 host is dropped fail-closed in Inbox scope.
  const shortRelConflict = {
    id: "moq-r16-short-rel",
    title: "Short relative link conflict",
    host_context: { environment_id: "hq0", chat_key: "hq0:worker-7" },
    approval: {
      action: "resource.raise",
      subject: { thread_id: "worker-7", thread_link: "/v2/hq1/worker-7" },
    },
  };
  assert.equal(
    filterQuestionsByScope([shortRelConflict], { scope: "inbox", environmentId: "hq0" }).length,
    0,
    "short relative conflicting-env link /v2/hq1/worker-7 must be omitted in Inbox scope",
  );

  // 2. Valid relative delegated link produces a worker badge chatKey in buildQuestionAttentionItems.
  const delegatedId = "thread:delegated-task:command%3Amcp%3Aabc";
  const relDelegatedOnly = {
    id: "moq-r16-rel-badge",
    title: "Relative delegated link only",
    approval: {
      action: "resource.raise",
      subject: { thread_link: `/threads/v2/hq0/${delegatedId}` },
    },
  };
  const relBadgeItems = buildQuestionAttentionItems([relDelegatedOnly]);
  assert.equal(relBadgeItems.length, 1);
  assert.equal(relBadgeItems[0].chatKey, `hq0:${delegatedId}`, "relative delegated link must assign worker badge chatKey");

  // 3. Approval card and sidebar badge target the exact same worker for subject bare-id + v2 link.
  const barePlusV2Link = {
    id: "moq-r16-worker-align-2",
    title: "Bare id + v2 link",
    approval: {
      action: "resource.raise",
      subject: { thread_id: "worker-7", thread_link: "/threads/v2/hq1/worker-8" },
    },
  };
  const badge2 = buildQuestionAttentionItems([barePlusV2Link]);
  assert.equal(badge2.length, 1);
  assert.equal(badge2[0].chatKey, "hq1:worker-8", "sidebar badge must target hq1:worker-8 matching approval card");

  // 4. Lineage entry with conflicting href drops href so Firefox cannot fall back to another thread.
  const lineageConflictQ = {
    id: "moq-r16-lineage-href",
    title: "Lineage conflicting link",
    approval: {
      action: "resource.raise",
      subject: {
        thread_id: "hq1:leaf-9",
        lineage: [
          { id: "hq1:worker-7", title: "Worker Seven", link: "/threads/v2/hq1/worker-8" },
          { id: "hq0:parent-1", title: "Parent One", link: "/threads/v2/hq1/parent-1" },
        ],
      },
    },
  };
  const meta = resolveApprovalMetadata(lineageConflictQ);
  assert.equal(meta.lineage.length, 2);
  assert.equal(meta.lineage[0].target?.environmentId, "hq1");
  assert.equal(meta.lineage[0].target?.threadId, "worker-7");
  assert.equal(meta.lineage[0].href, null, "lineage entry with conflicting threadId link must drop href");
  assert.equal(meta.lineage[1].target?.environmentId, "hq0");
  assert.equal(meta.lineage[1].target?.threadId, "parent-1");
  assert.equal(meta.lineage[1].href, null, "lineage entry with conflicting envId link must drop href");
});

test("bottom pill host work list includes active delegated subagents and background tasks", () => {
  const rows = collectHostWork({
    environmentId: "hq0",
    threadId: "parent",
    runningSubagentCount: 1,
    projectedSubagents: [{ id: "delegate-1", title: "Fleet audit", status: "running", childThreadId: "child-1", remoteChild: { environmentId: "hq1", threadId: "child-1" } }],
    pendingBackgroundTasks: [{ taskId: "command-1", kind: "command", description: "Collect logs" }],
  });
  assert.deepEqual(rows.map((row) => row.title), ["Fleet audit", "Collect logs"]);
  assert.deepEqual(rows[0].hostWork.target, { environmentId: "hq1", threadId: "child-1" });
  assert.match(rows[1].hostWork.meta, /Command/);
});

test("bottom pill host work falls back for an active count and de-duplicates child shells", () => {
  const rows = collectHostWork({
    environmentId: "hq0",
    runningSubagentCount: 2,
    projectedSubagents: [{ id: "delegate-1", title: "Fleet audit", status: "running", childThreadId: "child-1" }],
    childSubagentShells: [{ id: "child-1", title: "Fleet audit", status: "running", environmentId: "hq0" }],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "host:child:hq0:child-1");
  assert.equal(rows[1].title, "1 active subagent");
});

test("bottom pill CSS keeps compact centred tab width and working rows bounded", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.ast-shell\.is-closed\s*\{[^}]*width:\s*fit-content;/s);
  assert.match(css, /\.ast-tabs\s*\{[^}]*width:\s*fit-content;/s);
  assert.match(css, /\.ast-shell\.is-working-list\s*\{[^}]*max-width:\s*min\(420px,\s*calc\(100%\s*-\s*\(var\(--t3-np-pad-x\)\s*\*\s*2\)\)\);/s);
  assert.match(css, /\.ast-tabs-wrap\s*\{[^}]*justify-content:\s*center;/s);
});

test("Working opens the Inbox list first for a delegated child alone, a turn alone, or both with a command", () => {
  const agent = { id: "agent", title: "Fleet audit", status: "running", childThreadId: "child" };
  const queue = [
    { taskId: "agent", kind: "subagent", childThreadId: "child" },
    { taskId: "command", kind: "command", description: "Check report" },
  ];
  for (const [running, delegates, pending, expected] of [
    [false, [agent], [], ["Fleet audit"]],
    [true, [], [], ["Inbox"]],
    [true, [agent], queue, ["Fleet audit", "Check report", "Inbox"]],
  ]) {
    const host = makeStatefulReact();
    const targets = [];
    const props = {
      React: host.React, jsx, momentoOrigin: "https://momento.example.test",
      apiClient: { listQuestions: async () => [], listIssues: async () => [] },
      context: {
        scope: "inbox", environmentId: "hq0", threadId: "parent", chatKey: "hq0:parent", threadTitle: "Inbox",
        isThreadRunning: running, projectedSubagents: delegates, pendingBackgroundTasks: pending,
      },
      initialQuestions: [], initialIssues: [], disableLiveUpdates: true,
      openThread: (target) => targets.push(target),
    };
    const render = () => {
      host.reset();
      const tree = NativeBottomPill(props);
      host.flush();
      return tree;
    };
    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });
    const rows = (tree) => findNodes(tree, (n) => n.props?.["data-t3-pill-task-row"]);
    click(findOne(render(), (n) => n.props?.["data-t"] === "own"));
    let tree = render();
    assert.deepEqual(rows(tree).map((n) => collectText(n.props.children[0])), expected);
    assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-task-detail"]), null);
    click(rows(tree)[0]);
    tree = render();
    assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-task-detail"]));
    click(findOne(tree, (n) => n.props?.["data-t3-pill-back-list"]));
    tree = render();
    assert.equal(rows(tree).length, expected.length);
    click(findOne(tree, (n) => n.props?.["data-t3-pill-open-thread"]));
    assert.deepEqual(targets, [{ environmentId: "hq0", threadId: delegates.length ? "child" : "parent" }]);
    host.cleanup();
  }
});

test("mo-b2j0lj: mobile pill tabs always open lists, reset on switch and reopen after collapse", async () => {
  const { reconcile, selectTab } = await import("../mobile/overlay/apps/mobile/src/features/infinity/attention.ts");
  const tabs = ["input", "approval", "own", "waiting"];
  for (const count of [1, 3]) {
    const rows = tabs.flatMap((tab) => Array.from({ length: count }, (_, i) => ({ tab, id: tab + i })));
    for (const tab of tabs) {
      const list = { tab };
      assert.deepEqual(reconcile(selectTab(null, tab), rows), list);
      const detail = { tab, selected: tab + "0" };
      assert.deepEqual(selectTab(detail, tab), list);
      for (const next of tabs) assert.deepEqual(selectTab(detail, next), { tab: next });
      assert.equal(selectTab(list, tab), null);
      assert.deepEqual(selectTab(selectTab(list, tab), tab), list);
      assert.deepEqual(reconcile(detail, rows.filter((row) => row.id !== detail.selected)),
        count === 1 ? null : { tab, all: undefined });
    }
  }
});

test("mo-okc1oe: a poll coalesces slow status reads and a cancelled refresh never pauses healthy questions", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const origin = "https://momento.example.test";
  const calls = [];
  const client = createMomentoApiClient({
    origin,
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url, { signal }) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/events/stream")) return new Promise(() => {});
      if (path.endsWith("/projects")) return Response.json([{ key: "org/repo" }]);
      if (path.endsWith("/orchestrator-status")) {
        if (!calls.length) return new Promise((resolve, reject) => calls.push({ signal, resolve, reject }));
        calls.push({ signal });
        return Response.json({ issues: [] });
      }
      return Response.json({ items: [] });
    },
  });
  const host = makeStatefulReact();
  t.after(() => host.cleanup());
  const warning = (mount = false) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React, jsx, apiClient: client, momentoOrigin: origin, hostApprovalsStore: null,
      context: { scope: "project", projectKey: "org/repo" },
    });
    if (mount) host.flush();
    return findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  };
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
    assert.equal(warning(), null);
  };
  assert.equal(warning(true), null);
  await advance(0);
  await advance(DEFAULT_POLL_INTERVAL_MS);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false, "the default poll must not reset an active read");
  calls[0].reject(new DOMException("Cancelled by the browser", "AbortError"));
  await advance(0);
  await advance(REFRESH_SILENT_RETRY_HARD_CEILING_MS);
  await advance(DEFAULT_POLL_INTERVAL_MS);
  assert.ok(calls.length >= 2, "polling resumes after cancellation");
});

test("mo-okc1oe: a cancelled sibling does not mask a genuine question failure or start its own outage", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  for (const status of [null, 403]) {
    const host = makeStatefulReact();
    const client = {
      async listQuestions() {
        if (status) throw Object.assign(new Error("Access denied"), { status });
        return [];
      },
      async loadPinnedFeedData({ onEarlyError }) {
        onEarlyError(Object.assign(new Error("Retry"), { status: 503 }));
        throw new DOMException("Cancelled", "AbortError");
      },
      startLiveUpdates() { return () => {}; },
    };
    const warning = (mount = false) => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React, jsx, apiClient: client, momentoOrigin: "https://momento.example.test",
        hostApprovalsStore: null, context: { scope: "inbox", projectName: "No project" },
      });
      if (mount) host.flush();
      return Boolean(findOne(tree, (n) => n.props?.["data-t3-pill-load-error"] === "true"));
    };
    warning(true);
    await new Promise(setImmediate);
    assert.equal(warning(), status === 403);
    t.mock.timers.tick(REFRESH_SILENT_RETRY_HARD_CEILING_MS);
    assert.equal(warning(), status === 403);
    host.cleanup();
  }
});

test("mo-okc1oe: an opaque status failure cannot arm a global deadline while the Inbox fan-out is pending", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10_000 });
  const origin = "https://momento.example.test";
  const pending = [];
  const client = createMomentoApiClient({
    origin,
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url, { signal }) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/events/stream")) return new Promise(() => {});
      if (path.endsWith("/projects")) {
        return Response.json(["No-project", "phoenix-court-group", "org/a", "org/b", "org/c", "org/d"].map((key) => ({ key })));
      }
      if (path.endsWith("/org/a/orchestrator-status")) throw new TypeError("Failed to fetch");
      if (path.endsWith("/orchestrator-status")) {
        return new Promise((resolve) => pending.push({ signal, resolve, path }));
      }
      return Response.json({ items: [] });
    },
  });
  const host = makeStatefulReact();
  t.after(() => host.cleanup());
  const render = () => {
    host.reset();
    return NativeBottomPill({
      React: host.React, jsx, apiClient: client, momentoOrigin: origin, hostApprovalsStore: null,
      context: { scope: "inbox", projectKey: "No-project" },
    });
  };
  render();
  host.flush();
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
    assert.equal(findOne(render(), (n) => n.props?.["data-t3-pill-load-error"] === "true"), null);
  };
  await advance(0);
  await advance(REFRESH_SILENT_RETRY_HARD_CEILING_MS);
  await advance(DEFAULT_POLL_INTERVAL_MS - REFRESH_SILENT_RETRY_HARD_CEILING_MS);
  assert.deepEqual(pending.map(({ path }) => path).sort(), ["b", "c", "d"].map((k) => `/api/v1/projects/org/${k}/orchestrator-status`));
  for (const { signal, resolve } of pending) {
    assert.equal(signal.aborted, false, "the next poll must not supersede a healthy sibling");
    resolve(Response.json({ issues: [] }));
  }
  await advance(0);
  await advance(REFRESH_SILENT_RETRY_HARD_CEILING_MS);
});

test("grouped attention retains individual IDs even without expiry or distinct sources", () => {
  const base = { thread_key: "one:a", status: "open" };
  const [entry] = buildQuestionAttentionItems([
    { ...base, id: "first", title: "First" },
    { ...base, id: "second", title: "Second" },
  ]);
  assert.deepEqual(entry.members.map(m => m.itemId), ["first", "second"]);
});

for (const via of ["submit", "question.answered"]) {
  for (const [first, last] of [["A", "C"], ["C", "A"]]) {
    for (const [primary, approval] of [
      ["A", null], ["C", null], // two questions
      ["A", "A"], ["C", "C"], // approval is primary
      ["A", "C"], ["C", "A"], // question is primary
    ]) {
      const group = approval ? `approval ${approval} and question` : "questions";
      test(`legacy ${group}, primary ${primary}: ${via} of ${first} leaves ${last}`, async t => {
        const chatKey = "env-alpha:work";
        // The previous client saved only the primary request and a sorted ID map.
        const label = `${primary === approval ? "Approval" : "Question"} ${primary}`;
        let saved = JSON.stringify({ v: 1, items: [{
          sourceId: "feed", chatKey, state: approval ? "both" : "needs_input", count: 2, label,
          itemId: primary, questionId: primary, itemSourceThreadKeys: { A: null, C: null },
          ...(primary === approval ? { itemKind: "approval", approvalId: primary } : { itemKind: "question" }),
        }] });
        const storage = {
          getItem: () => saved,
          setItem: (_, value) => { saved = value; },
          removeItem: () => { saved = null; },
        };
        const attentionStore = createWidgetAttentionStore({ storage });
        const [grouped] = attentionStore.getSnapshot();
        assert.equal(grouped.count, 2);
        assert.deepEqual(grouped.members.map(m => [m.itemId, m.count, m.label]), [
          ["A", 1, primary === "A" ? label : undefined],
          ["C", 1, primary === "C" ? label : undefined],
        ]);
        const id = first;
        const host = makeStatefulReact();
        t.after(() => host.cleanup());
        const question = {
          id, title: `Question ${id}`, thread_key: chatKey, status: "open",
          ...(id === approval ? { kind: "approval", approval: { action: "permission" } } : {}),
          prompts: [{ id: "p", prompt: "Choose", options: [{ id: "ok", label: "OK" }] }],
        };
        let receive, submitted;
        const apiClient = {
          listQuestions: () => new Promise(() => {}),
          listIssues: async () => [],
          startLiveUpdates({ onEvent }) { receive = onEvent; return () => {}; },
          async answerQuestion(questionId) { submitted = questionId; return { ok: true }; },
        };
        const render = () => {
          host.reset();
          const tree = NativeBottomPill({
            React: host.React, jsx, apiClient, attentionStore, momentoOrigin: "https://example.test",
            context: { environmentId: "env-alpha", threadId: "work", chatKey, scope: "thread" },
            initialQuestions: [question], initialExpanded: true, initialTab: id === approval ? "approval" : "input",
          });
          host.flush();
          return tree;
        };
        const tree = render();
        if (via === "submit") {
          const event = { preventDefault() {}, stopPropagation() {} };
          if (id === approval) {
            const detail = openApprovalRow(tree, render, `momento:${id}`);
            findOne(detail, n => n.props?.["data-t3-momento-decision"] === "approved").props.onClick(event);
          } else {
            const detail = openQuestionRow(tree, render, id);
            findOne(detail, n => n.props?.["data-t3-pill-option-id"] === "ok").props.onClick(event);
            findOne(render(), n => n.props?.["data-t3-pill-question-id"] === id).props.onSubmit(event);
          }
          await new Promise(setImmediate);
          assert.equal(submitted, id);
        } else {
          receive({ type: via, question_id: id, thread_key: chatKey }, "2", via);
        }
        const remaining = attentionStore.getSnapshot();
        assert.deepEqual(createWidgetAttentionStore({ storage }).getSnapshot(), remaining);
        const [entry] = remaining;
        assert.equal(remaining.length, 1);
        const isApproval = last === approval;
        assert.deepEqual([entry.itemId, entry.questionId, entry.count, entry.itemSourceThreadKeys],
          [last, last, 1, { [last]: null }]);
        assert.equal(entry.label, last === primary ? label : null);
        assert.equal(entry.itemKind, isApproval ? "approval" : "question");
        assert.equal(entry.approvalId, isApproval ? last : null);
        assert.equal(entry.state, isApproval ? "needs_approval" : "needs_input");
        const icons = renderSidebarAttentionIcons(jsx, {
          hasApproval: entry.state === "needs_approval", hasInput: entry.state === "needs_input",
        });
        assert.equal(icons.props["data-t3-attention-kind"], isApproval ? "approval" : "input");
        assert.match(icons.props.children[0].props.className, isApproval ? /text-warning-foreground/ : /text-indigo-600/);
        attentionStore.applyMessage("feed", {
          protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", mode: "patch",
          items: [{ chatKey, itemId: last, state: "none" }],
        });
        assert.deepEqual(attentionStore.getSnapshot(), []);
        assert.equal(saved, null);
      });
    }
  }

  for (const replacement of ["sibling approval", "new question"]) {
    test(`late ${via} preserves a ${replacement} missing from the pill's local list`, async t => {
      const host = makeStatefulReact();
      t.after(() => host.cleanup());
      const chatKey = "env-alpha:work";
      const attentionStore = createWidgetAttentionStore({ storage: null });
      const replace = items => attentionStore.applyMessage("feed", {
        protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", mode: "replace", items,
      });
      const a = { chatKey, state: "needs_input", questionId: "a" };
      const b = { chatKey, state: "needs_approval", approvalId: "b" };
      const c = { ...a, questionId: "c" };
      const question = {
        id: "a", title: "Question", thread_key: chatKey, status: "open",
        prompts: [{ id: "p", prompt: "Choose", options: [{ id: "ok", label: "OK" }], allow_free_text: true }],
      };
      const answer = Promise.withResolvers();
      let receive;
      const apiClient = {
        listQuestions: () => new Promise(() => {}),
        listIssues: async () => [],
        startLiveUpdates({ onEvent }) { receive = onEvent; return () => {}; },
        answerQuestion(id) { assert.equal(id, "a"); return answer.promise; },
      };
      const render = () => {
        host.reset();
        const tree = NativeBottomPill({
          React: host.React, jsx, apiClient, attentionStore, momentoOrigin: "https://example.test",
          context: { environmentId: "env-alpha", threadId: "work", chatKey, scope: "thread" },
          initialQuestions: [question], initialExpanded: true, initialTab: "input",
        });
        host.flush();
        return tree;
      };
      replace([a]);
      const row = findOne(render(), n => n.props?.["data-t3-pill-question-row"] === "a");
      assert.ok(row);
      const event = { preventDefault() {}, stopPropagation() {} };
      let submitted;
      if (via === "submit") {
        row.props.onClick(event);
        findOne(render(), n => n.props?.["data-t3-pill-option-id"] === "ok").props.onClick(event);
        submitted = findOne(render(), n => n.props?.["data-t3-pill-question-id"] === "a").props.onSubmit(event);
      }
      const sibling = replacement === "sibling approval";
      replace(sibling ? [a, b] : [c]);
      if (via === "submit") {
        answer.resolve({ ok: true });
        await submitted;
      } else {
        receive({ type: via, question_id: "a", thread_key: chatKey }, "2", via);
      }
      assert.deepEqual(attentionStore.getSnapshot().map(r => [r.itemId, r.state, r.count]),
        [sibling ? ["b", "needs_approval", 1] : ["c", "needs_input", 1]]);
    });
  }
}

test("mo-bbms69: Working pill renders real provider logo and persists across transient metadata drops", (t) => {
  const makeApi = () => ({
    listQuestions: async () => [],
    loadPinnedFeedData: async () => ({
      activeTasks: [], waitingTasks: [], scopedIssues: [], unavailable: false, hasCompleteCounts: true,
    }),
    startLiveUpdates: () => () => {},
  });
  const cases = [
    { provider: "antigravity", model: "gemini-4-neon", expected: "antigravity" },
    { provider: "claude", model: "claude-opus-5-5", expected: "claude" },
    { provider: "codex", model: "gpt-6.2-sol", expected: "codex" },
  ];
  for (const { provider, model, expected } of cases) {
    const host = makeStatefulReact();
    t.after(() => host.cleanup());
    const apiClient = makeApi();
    const render = (ctx) => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        apiClient,
        momentoOrigin: "https://example.test",
        disableLiveUpdates: true,
        context: {
          environmentId: "hq0",
          threadId: `thr-${expected}`,
          chatKey: `hq0:thr-${expected}`,
          scope: "thread",
          isThreadRunning: true,
          ...ctx,
        },
        initialQuestions: [],
        initialExpanded: false,
      });
      host.flush();
      return tree;
    };
    const first = render({ provider, model });
    const icon1 = findOne(first, (n) => n.props?.["data-provider-icon"] === expected);
    assert.ok(icon1, `expected data-provider-icon="${expected}" in initial Working pill`);
    assert.equal(findOne(first, (n) => n.props?.["data-ico"] === "agent"), null);

    // Simulate a subsequent stream/state update where provider & model transiently clear.
    const second = render({ provider: null, model: null });
    const icon2 = findOne(second, (n) => n.props?.["data-provider-icon"] === expected);
    assert.ok(icon2, `expected data-provider-icon="${expected}" to persist while working`);
    assert.equal(findOne(second, (n) => n.props?.["data-ico"] === "agent"), null);
  }

  // Unknown provider uses the clean unknown fallback, never the diamond/sparkle data-ico="agent".
  const unknownHost = makeStatefulReact();
  t.after(() => unknownHost.cleanup());
  unknownHost.reset();
  const unknownTree = NativeBottomPill({
    React: unknownHost.React,
    jsx,
    apiClient: makeApi(),
    momentoOrigin: "https://example.test",
    disableLiveUpdates: true,
    context: {
      environmentId: "hq0",
      threadId: "thr-unknown",
      chatKey: "hq0:thr-unknown",
      scope: "thread",
      isThreadRunning: true,
    },
    initialQuestions: [],
    initialExpanded: false,
  });
  unknownHost.flush();
  assert.ok(findOne(unknownTree, (n) => n.props?.["data-provider-icon"] === "unknown"));
  assert.equal(findOne(unknownTree, (n) => n.props?.["data-ico"] === "agent"), null);
});

test("mo-iljuv3: NativeBottomPill portals lightbox dialog to document.body and validates image URLs", (t) => {
  const pillCss = fs.readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  assert.match(
    pillCss,
    /\.mo-preview-lightbox,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?inset:\s*0;[\s\S]*?z-index:\s*9999;[\s\S]*?width:\s*100vw;[\s\S]*?height:\s*100vh;/,
    "standalone .mo-preview-lightbox must remain full-viewport when portaled onto document.body",
  );
  assert.match(pillCss, /:root\.dark\s+\.mo-preview-lightbox/, "portaled lightbox must define dark theme tokens");
  assert.match(pillCss, /\.mo-preview-lightbox-card,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card/);
  assert.match(pillCss, /\.mo-preview-lightbox-close,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-close/);
  assert.match(pillCss, /\.mo-preview-lightbox-img,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-img/);
  assert.match(pillCss, /\.mo-preview-lightbox-iframe,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-iframe/);

  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const fakeBody = { nodeName: "BODY", nodeType: 1 };
  const keyListeners = new Map();
  globalThis.document = { body: fakeBody, activeElement: null };
  globalThis.window = {
    addEventListener(type, fn) { keyListeners.set(type, fn); },
    removeEventListener(type, fn) {
      if (keyListeners.get(type) === fn) keyListeners.delete(type);
    },
  };

  const portalCalls = [];
  const createPortal = (node, container) => {
    portalCalls.push({ node, container });
    return { type: "__PORTAL__", props: { node, container } };
  };

  const host = makeStatefulReact();
  t.after(() => {
    host.cleanup();
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  });
  const apiClient = {
    listQuestions: async () => [],
    loadPinnedFeedData: async () => ({
      activeTasks: [], waitingTasks: [], scopedIssues: [], unavailable: false, hasCompleteCounts: true,
    }),
    startLiveUpdates: () => () => {},
  };
  const question = {
    id: "q-portal-lightbox",
    status: "open",
    thread_id: "thr-portal",
    prompts: [{
      id: "p1",
      type: "single",
      prompt: "Pick a layout",
      options: [{
        id: "opt-a",
        label: "Option A",
        preview: {
          html: "<div>Preview</div>",
          aspect_ratio: "16 / 9",
          alt: "Layout A",
        },
      }],
    }],
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      createPortal,
      apiClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-portal", chatKey: "hq0:thr-portal", scope: "thread" },
      initialQuestions: [question],
      initialExpanded: true,
      initialTab: "questions",
    });
    host.flush();
    return tree;
  };

  let tree = render();
  const qRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-portal-lightbox");
  assert.ok(qRow, "expected question row in list-first view");
  qRow.props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  const zoomBtn = findOne(tree, (n) => n.type === "button" && n.props?.className === "mo-preview-zoom-btn");
  assert.ok(zoomBtn, "expected preview zoom button");
  zoomBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = render();

  assert.equal(portalCalls.length, 1, "lightbox must be rendered via createPortal");
  assert.equal(portalCalls[0].container, fakeBody, "lightbox portal target must be document.body");
  const dlg = portalCalls[0].node;
  assert.equal(dlg.type, "dialog");
  assert.equal(dlg.props["data-t3-pill-lightbox"], "true");
  assert.equal(dlg.props["aria-modal"], "true");
  const sandboxFrame = findOne(dlg, (n) => n.type === "iframe" && n.props?.className === "mo-preview-lightbox-iframe");
  assert.ok(sandboxFrame, "HTML preview must render inside iframe");
  assert.equal(sandboxFrame.props.sandbox, "", "HTML preview iframe must be fully sandboxed");

  // Escape dismisses the portaled lightbox.
  const onKeyDown = keyListeners.get("keydown");
  assert.equal(typeof onKeyDown, "function", "expected Escape keydown listener while lightbox open");
  onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  tree = render();
  assert.equal(findOne(tree, (n) => n.type === "__PORTAL__"), null, "Escape must close portaled lightbox");
});

test("mo-tp7pn0 R1: Desktop grant_scope submits one_shot with memoised callbacks, renders all duration stops, Thai copy, and RFT pill icon", async (t) => {
  const answerCalls = [];
  const fakeClient = {
    listQuestions: async () => [],
    loadPinnedFeedData: async () => ({
      activeTasks: [], waitingTasks: [], scopedIssues: [], unavailable: false, hasCompleteCounts: true,
    }),
    startLiveUpdates: () => () => {},
    answerQuestion: async (id, body) => {
      answerCalls.push({ id, body });
      return { ok: true };
    },
  };

  // 1. Grant scope selection submits "one_shot" when default is "thread_tree" (memoised callbacks)
  const host = makeStatefulReact();
  t.after(() => host.cleanup());
  const approvalQ = {
    id: "moq-scope-memo",
    status: "open",
    thread_id: "thr-scope",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Allow Gmail access",
    approval: {
      action: "gws_token",
      title: "Allow Gmail access",
      controls: [
        {
          type: "grant_scope_select",
          id: "grant_scope",
          label: "Grant scope",
          options: ["one_shot", "same_thread", "thread_tree"],
          default_scope: "thread_tree",
        },
        {
          type: "duration_select",
          id: "duration",
          label: "Duration",
          options_secs: [60, 300, 900, 1800, 3600, 14400, 28800, 86400],
          requested_secs: 900,
          min_secs: 60,
          max_secs: 86400,
          allow_custom: true,
        },
      ],
    },
  };
  const renderApproval = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-scope", chatKey: "hq0:thr-scope", scope: "inbox" },
      initialQuestions: [approvalQ],
      initialExpanded: true,
      initialTab: "approval",
    });
    host.flush();
    return out;
  };
  let tree = renderApproval();
  const apRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-scope-memo");
  assert.ok(apRow, "expected approval row in list-first view");
  apRow.props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = renderApproval();

  // All 8 duration stops must be rendered (no .slice(0, 6) cap)
  const durPills = new Set(
    findNodes(tree, (n) => n.type === "button" && n.props?.["data-t3-duration-pill"] !== undefined)
      .map((n) => n.props["data-t3-duration-pill"]),
  );
  for (const expectedSec of ["60", "300", "900", "1800", "3600", "14400", "28800", "86400"]) {
    assert.ok(durPills.has(expectedSec), `expected duration shortcut ${expectedSec}s to be rendered, got: ${[...durPills].join(",")}`);
  }
  assert.ok(durPills.size >= 8, `expected at least 8 duration shortcuts (no 6-item cap), got ${durPills.size}`);

  const oneShotBtn = findOne(tree, (n) => n.props?.["data-t3-grant-scope-option"] === "one_shot");
  assert.ok(oneShotBtn, "expected one_shot scope button");
  oneShotBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
  tree = renderApproval();

  const approveBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-momento-decision"] === "approved");
  assert.ok(approveBtn, "expected Approve button");
  await approveBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
  assert.equal(answerCalls.length, 1);
  assert.equal(answerCalls[0].body.approval_decision.granted.grant_scope, "one_shot");

  // 2. Switching persisted locale to "th" renders Thai text on Desktop
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const origDocument = globalThis.document;
  t.after(() => {
    if (origLocalStorageDesc) {
      Object.defineProperty(globalThis, "localStorage", origLocalStorageDesc);
    } else {
      delete globalThis.localStorage;
    }
    globalThis.document = origDocument;
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key) => (key === "t3-infinity:locale" ? "th" : null),
    },
  });
  globalThis.document = { documentElement: { lang: "th" } };
  const thHost = makeStatefulReact();
  t.after(() => thHost.cleanup());
  const renderTh = () => {
    thHost.reset();
    const out = NativeBottomPill({
      React: thHost.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-th", chatKey: "hq0:thr-th", scope: "inbox" },
      initialQuestions: [approvalQ],
      initialExpanded: true,
      initialTab: "approval",
    });
    thHost.flush();
    return out;
  };
  let thTree = renderTh();
  const thRow = findOne(thTree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-scope-memo");
  thRow.props.onClick({ stopPropagation() {}, preventDefault() {} });
  thTree = renderTh();
  const thText = collectText(thTree);
  assert.match(thText, /ขอบเขตสิทธิ์/, `expected Thai grant scope heading, got: ${thText}`);
  assert.match(thText, /ครั้งเดียว/, `expected Thai one_shot label, got: ${thText}`);
  assert.match(thText, /เธรดนี้และเธรดลูก · thread_tree — อนุญาตในเธรดนี้และเธรดลูกตามระยะเวลาที่เลือก/, `expected Thai thread_tree helper copy, got: ${thText}`);

  // 2b. Scope-only approval card (no duration_select, e.g. gws_token) omits time-limit wording in both en-GB and th.
  const scopeOnlyQ = {
    id: "moq-scope-only",
    status: "open",
    title: "Grant Gmail scope",
    approval: {
      action: "gws_token",
      title: "Grant Gmail scope",
      controls: [
        {
          type: "grant_scope_select",
          id: "grant_scope",
          label: "Grant scope",
          options: ["one_shot", "same_thread", "thread_tree"],
          default_scope: "thread_tree",
        },
      ],
    },
  };
  const thScopeOnlyHost = makeStatefulReact();
  t.after(() => thScopeOnlyHost.cleanup());
  const renderThScopeOnly = () => {
    thScopeOnlyHost.reset();
    const out = NativeBottomPill({
      React: thScopeOnlyHost.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-th", chatKey: "hq0:thr-th", scope: "inbox" },
      initialQuestions: [scopeOnlyQ],
      initialExpanded: true,
      initialTab: "approval",
    });
    thScopeOnlyHost.flush();
    return out;
  };
  let thScopeOnlyTree = renderThScopeOnly();
  findOne(thScopeOnlyTree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-scope-only")
    .props.onClick({ stopPropagation() {}, preventDefault() {} });
  thScopeOnlyTree = renderThScopeOnly();
  const thScopeOnlyText = collectText(thScopeOnlyTree);
  assert.match(thScopeOnlyText, /เธรดนี้และเธรดลูก · thread_tree — อนุญาตในเธรดนี้และเธรดลูก/);
  assert.doesNotMatch(thScopeOnlyText, /ระยะเวลาที่เลือก/);

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key) => (key === "t3-infinity:locale" ? "en-GB" : null),
    },
  });
  globalThis.document = { documentElement: { lang: "en-GB" } };
  const enScopeOnlyHost = makeStatefulReact();
  t.after(() => enScopeOnlyHost.cleanup());
  const renderEnScopeOnly = () => {
    enScopeOnlyHost.reset();
    const out = NativeBottomPill({
      React: enScopeOnlyHost.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-en", chatKey: "hq0:thr-en", scope: "inbox" },
      initialQuestions: [scopeOnlyQ],
      initialExpanded: true,
      initialTab: "approval",
    });
    enScopeOnlyHost.flush();
    return out;
  };
  let enScopeOnlyTree = renderEnScopeOnly();
  findOne(enScopeOnlyTree, (n) => n.props?.["data-t3-pill-approval-id"] === "moq-scope-only")
    .props.onClick({ stopPropagation() {}, preventDefault() {} });
  enScopeOnlyTree = renderEnScopeOnly();
  const enScopeOnlyText = collectText(enScopeOnlyTree);
  assert.match(enScopeOnlyText, /This thread & children · thread_tree — allows access in this thread and child threads\./);
  assert.doesNotMatch(enScopeOnlyText, /time limit/i);

  // 3. Collapsed pill bar shows dedicated Ready-for-Test clipboard-check icon when RFT items are queued
  const rftHost = makeStatefulReact();
  t.after(() => rftHost.cleanup());
  const rftQ = {
    id: "moq-rft-bar",
    status: "open",
    kind: "sign_off",
    thread_id: "thr-rft",
    title: "Sign off PR #242",
    prompts: [{ id: "p1", prompt: "Verify UI", options: [{ id: "ok", label: "Approve" }] }],
  };
  rftHost.reset();
  const rftTree = NativeBottomPill({
    React: rftHost.React,
    jsx,
    apiClient: fakeClient,
    momentoOrigin: "https://example.test",
    disableLiveUpdates: true,
    context: { environmentId: "hq0", threadId: "thr-rft", chatKey: "hq0:thr-rft", scope: "inbox" },
    initialQuestions: [rftQ],
    initialExpanded: false,
  });
  rftHost.flush();
  const rftTab = findOne(rftTree, (n) => n.props?.["data-t3-pill-tab"] === "ready_for_test");
  assert.ok(rftTab, "expected separate ready_for_test tab in collapsed pill bar");
  assert.equal(rftTab.props["data-t3-pill-rft-count"], "1");
  assert.ok(
    findOne(rftTab, (n) => n.props?.["data-t3-rft-icon"] === "true"),
    "collapsed pill bar must render dedicated clipboard-check Ready-for-Test icon when RFT items are queued",
  );
  assert.equal(
    findOne(rftTree, (n) => n.props?.["data-t3-pill-tab"] === "input"),
    null,
    "collapsed pill bar must not show Questions tab when only RFT items are queued",
  );
});

test("mo-w3xi0z R2: Desktop min=0 lattice snapping, 3-decimal boundary rounding, and blur-click guard notice", () => {
  const GIB = 1024 ** 3;

  // Blocker 1: min = 0 counts steps from real min (0), excludes 0 output
  const zeroMinCpuSpec = { min: 0, max: 8000, step: 500, requested: 1000 };
  assert.equal(isResourceValueServerValid(0, zeroMinCpuSpec), false);
  assert.equal(isResourceValueServerValid(3000, zeroMinCpuSpec), true);
  assert.equal(isResourceValueServerValid(3001, zeroMinCpuSpec), false);
  assert.equal(snapResourceValueToServerRule(3000, zeroMinCpuSpec), 3000);
  assert.equal(snapResourceValueToServerRule(100, zeroMinCpuSpec), 500);
  assert.deepEqual(
    parseCoresInputToMillis(
      "3",
      { minMilli: 0, maxMilli: 8000, stepMilli: 500, requestedMilli: 1000 },
      { snap: true },
    ),
    { ok: true, value: 3000, clamped: false, snapped: false },
  );
  assert.deepEqual(
    parseCoresInputToMillis(
      "0.1",
      { minMilli: 0, maxMilli: 8000, stepMilli: 500, requestedMilli: 1000 },
      { clamp: true, snap: true },
    ),
    { ok: true, value: 500, clamped: false, snapped: true },
  );

  const zeroMinMemSpec = { min: 0, max: 16 * GIB, step: 1 * GIB, requested: 4 * GIB };
  assert.equal(isResourceValueServerValid(0, zeroMinMemSpec), false);
  assert.equal(isResourceValueServerValid(9 * GIB, zeroMinMemSpec), true);
  assert.equal(isResourceValueServerValid(9 * GIB + 1, zeroMinMemSpec), false);
  assert.equal(snapResourceValueToServerRule(9 * GIB, zeroMinMemSpec), 9 * GIB);
  assert.deepEqual(
    parseGibInputToBytes(
      "9",
      { minBytes: 0, maxBytes: 16 * GIB, stepBytes: 1 * GIB, requestedBytes: 4 * GIB },
      { snap: true },
    ),
    { ok: true, value: 9 * GIB, clamped: false, snapped: false },
  );

  // Medium 5: retyping exact 3-decimal displayed min/max strings maps directly to min/max
  assert.equal(formatBytesAsGibInput(8_000_000_000), "7.451");
  assert.equal(formatBytesAsGibInput(1_000_000_000), "0.931");
  const decBounds = {
    minBytes: 1_000_000_000,
    maxBytes: 8_000_000_000,
    stepBytes: 1_000_000_000,
    requestedBytes: 4_000_000_000,
  };
  assert.deepEqual(parseGibInputToBytes("7.451", decBounds), {
    ok: true,
    value: 8_000_000_000,
    clamped: false,
    snapped: false,
  });
  assert.deepEqual(parseGibInputToBytes("0.931", decBounds), {
    ok: true,
    value: 1_000_000_000,
    clamped: false,
    snapped: false,
  });
  assert.deepEqual(parseGibInputToBytes("7.452", decBounds), { ok: false, reason: "range" });
  assert.deepEqual(parseGibInputToBytes("0.930", decBounds), { ok: false, reason: "range" });

  // Medium 4: blur-click guard ties to Approve press/relatedTarget (no 400ms timer) and shows localized notice
  const src = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/native-bottom-pill.mjs"),
    "utf8",
  );
  assert.match(src, /const suppressNextApproveRef = useRef\(new Set\(\)\);/);
  assert.match(src, /const approvePointerDownRef = useRef\(new Set\(\)\);/);
  assert.doesNotMatch(src, /suppressNextApproveRef\.current\.set\(q\.id,\s*Date\.now\(\)\s*\+\s*400\);/);
  assert.match(src, /pillCopy\.resourceAdjustedNotice/);
});

test("mo-w3xi0z R3: slow Approve click (>500ms) after snap-blur requires second click and min=0 CPU range message formats 0", async () => {
  const gib = 1024 ** 3;
  const host = makeStatefulReact();
  const submitted = [];
  const fakeClient = {
    async listQuestions() { return []; },
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() { return () => {}; },
    async dismissQuestion() { return { ok: true }; },
    async saveQuestionDraft() { return { ok: true }; },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-r3", threadId: "t-r3", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  const q = {
    id: "q-r3-1",
    status: "open",
    thread_key: "hq0:t-r3",
    title: "Raise pod resources",
    approval: {
      title: "Raise pod resources",
      summary: "Test slow Approve after snap-blur and min=0 CPU range",
      controls: [
        {
          type: "memory_slider",
          label: "Memory limit",
          requested_bytes: 4 * gib,
          min_bytes: 1 * gib,
          max_bytes: 16 * gib,
          step_bytes: 1 * gib,
        },
        {
          type: "cpu_slider",
          label: "CPU limit",
          requested_milli: 1000,
          min_milli: 0,
          max_milli: 4000,
          step_milli: 500,
        },
      ],
    },
  };

  let tree = openApprovalRow(renderWith([q]), () => renderWith([q]), "momento:q-r3-1");

  // 1) CPU min=0 range error must format "0 cores", never "  cores"
  let cpuInput = findOne(tree, (n) => n.props?.["data-t3-cpu-input"] === "q-r3-1");
  cpuInput.props.onChange({ target: { value: "10" } });
  tree = renderWith([q]);
  const cpuErr = findOne(tree, (n) => n.props?.["data-t3-cpu-error"] === "q-r3-1");
  assert.ok(cpuErr, "out-of-range CPU input must show error");
  const cpuErrText = Array.isArray(cpuErr.props?.children)
    ? cpuErr.props.children.join("")
    : String(cpuErr.props?.children ?? "");
  assert.equal(cpuErrText, "Enter a value between 0 cores and 4 cores.");

  // Clear CPU input error by entering valid value
  cpuInput = findOne(tree, (n) => n.props?.["data-t3-cpu-input"] === "q-r3-1");
  cpuInput.props.onChange({ target: { value: "1" } });
  tree = renderWith([q]);

  // 2) Memory snap-blur on slow Approve press (>500ms hold) must NOT submit on first click
  let memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r3-1");
  memInput.props.onChange({ target: { value: "12.5" } });
  tree = renderWith([q]);

  let approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.equal(approveBtn.props.disabled, false);

  const realDateNow = Date.now;
  let fakeNow = realDateNow();
  Date.now = () => fakeNow;
  try {
    // Pointer presses Approve -> input blurs and snaps 12.5 GiB -> 12 GiB
    approveBtn.props.onPointerDown();
    approveBtn.props.onMouseDown();
    memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r3-1");
    memInput.props.onBlur({});
    tree = renderWith([q]);

    // Hold mouse button for 650ms (>500ms) before releasing and clicking
    fakeNow += 650;
    approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
    approveBtn.props.onPointerUp();
    approveBtn.props.onMouseUp();
    await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = renderWith([q]);

    assert.equal(submitted.length, 0, "first Approve click after >500ms hold on snap-blur must not submit");
    memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r3-1");
    assert.equal(memInput.props.value, "12", "memory input must reflect snapped value 12 GiB");

    // Second explicit click submits the snapped 12 GiB value
    approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
    await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(submitted.length, 1, "second Approve click must submit");
    assert.equal(submitted[0].body.approval_decision.granted.memory_bytes, 12 * gib);
    assert.equal(submitted[0].body.approval_decision.granted.cpu_millis, 1000);
  } finally {
    Date.now = realDateNow;
  }
});

test("mo-w3xi0z R4: drag-off/drag-back/release still suppresses first Approve click after snap-blur, and fresh click after release-outside submits", async () => {
  const gib = 1024 ** 3;
  const host = makeStatefulReact();
  const submitted = [];
  const fakeClient = {
    async listQuestions() { return []; },
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() { return () => {}; },
    async dismissQuestion() { return { ok: true }; },
    async saveQuestionDraft() { return { ok: true }; },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-r4", threadId: "t-r4", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  const q = {
    id: "q-r4-1",
    status: "open",
    thread_key: "hq0:t-r4",
    title: "Raise pod resources",
    approval: {
      title: "Raise pod resources",
      summary: "Test drag-off/drag-back and release-outside after snap-blur",
      controls: [
        {
          type: "memory_slider",
          label: "Memory limit",
          requested_bytes: 4 * gib,
          min_bytes: 1 * gib,
          max_bytes: 16 * gib,
          step_bytes: 1 * gib,
        },
        {
          type: "cpu_slider",
          label: "CPU limit",
          requested_milli: 1000,
          min_milli: 0,
          max_milli: 4000,
          step_milli: 500,
        },
      ],
    },
  };

  // Case 1: drag-off -> drag-back -> release must STILL suppress the first click
  let tree = openApprovalRow(renderWith([q]), () => renderWith([q]), "momento:q-r4-1");
  let memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r4-1");
  memInput.props.onChange({ target: { value: "12.5" } });
  tree = renderWith([q]);

  let approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  approveBtn.props.onPointerDown();
  approveBtn.props.onMouseDown();
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r4-1");
  memInput.props.onBlur({});
  tree = renderWith([q]);

  approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  approveBtn.props.onPointerLeave();
  approveBtn.props.onMouseLeave();
  approveBtn.props.onPointerUp();
  approveBtn.props.onMouseUp();
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderWith([q]);

  assert.equal(submitted.length, 0, "drag-off/drag-back/release click after snap-blur must be suppressed");
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r4-1");
  assert.equal(memInput.props.value, "12", "memory input must reflect snapped value 12 GiB");

  // Case 2: fresh click after release-outside clears suppression in onPointerDown and submits cleanly
  const host2 = makeStatefulReact();
  const renderWith2 = (questions) => {
    host2.reset();
    const tree2 = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-r4", threadId: "t-r4", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host2.flush();
    return tree2;
  };
  const q2 = {
    ...q,
    id: "q-r4-2",
  };
  tree = openApprovalRow(renderWith2([q2]), () => renderWith2([q2]), "momento:q-r4-2");
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r4-2");
  memInput.props.onChange({ target: { value: "12.5" } });
  tree = renderWith2([q2]);

  approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  approveBtn.props.onPointerDown();
  approveBtn.props.onMouseDown();
  memInput = findOne(tree, (n) => n.props?.["data-t3-memory-input"] === "q-r4-2");
  memInput.props.onBlur({});
  tree = renderWith2([q2]);

  // User drags off and releases outside (no onClick for the first press)
  approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  approveBtn.props.onPointerLeave();
  approveBtn.props.onMouseLeave();
  approveBtn.props.onPointerUp();
  approveBtn.props.onMouseUp();
  assert.equal(submitted.length, 0, "release outside must not submit");

  // Subsequent fresh press & click must submit cleanly on the first fresh click
  approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  approveBtn.props.onPointerDown();
  approveBtn.props.onMouseDown();
  approveBtn.props.onPointerUp();
  approveBtn.props.onMouseUp();
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(submitted.length, 1, "subsequent fresh click after release-outside must submit cleanly");
  assert.equal(submitted[0].id, "q-r4-2");
  assert.equal(submitted[0].body.approval_decision.granted.memory_bytes, 12 * gib);
});

test("mo-7idu9g: desktop pill localises audio controls in en-GB and th and isolates option click propagation", () => {
  const en = getPillCopy("en-GB");
  assert.equal(en.playAudio, "Play audio");
  assert.equal(en.pauseAudio, "Pause audio");
  assert.equal(en.audioUnavailable, "Audio unavailable");
  assert.equal(en.retryAudio, "Retry");

  const th = getPillCopy("th");
  assert.equal(th.playAudio, "เล่นเสียง");
  assert.equal(th.pauseAudio, "หยุดเสียงชั่วคราว");
  assert.equal(th.audioUnavailable, "ไม่สามารถเล่นเสียงได้");
  assert.equal(th.retryAudio, "ลองอีกครั้ง");

  assert.equal(
    optionHasVisualPreview({ preview: { audio_url: "https://cdn.example.com/a.mp3" } }, "https://momento.dynacom.dev"),
    true,
  );
  assert.equal(
    optionHasVisualPreview({ preview: { audio_url: "javascript:alert(1)" } }, "https://momento.dynacom.dev"),
    false,
  );

  // Render InlineAudioPlayer directly and confirm stopPropagation on click/seek/play
  const stateValues = [];
  const refs = [];
  const ReactMock = {
    useState(initial) {
      const idx = stateValues.length;
      stateValues.push(typeof initial === "function" ? initial() : initial);
      return [stateValues[idx], (v) => { stateValues[idx] = typeof v === "function" ? v(stateValues[idx]) : v; }];
    },
    useRef(initial) {
      const ref = { current: initial };
      refs.push(ref);
      return ref;
    },
    useEffect() {},
  };
  const jsxMock = (type, props, key) => ({ type, props, key });
  const Player = createInlineAudioPlayerComponent(ReactMock, jsxMock);
  const paused = [];
  const coord = {
    requestPlay(id, pauseFn) {
      paused.push({ id, pauseFn });
    },
    notifyStopped() {},
  };
  const tree = Player({
    id: "q1:p1:opt:miles",
    audio: {
      url: "https://cdn.example.com/miles.mp3",
      needsAuth: false,
      sourceKind: "external",
      label: "Miles — Warm baritone",
      durationSeconds: 12,
      caption: "Sample line",
    },
    src: "https://cdn.example.com/miles.mp3",
    mediaState: "ready",
    copy: th,
    coordinator: coord,
  });

  let stoppedCount = 0;
  const fakeEvent = {
    stopPropagation() { stoppedCount += 1; },
    preventDefault() {},
    currentTarget: { value: "4" },
  };
  tree.props.onClick(fakeEvent);
  const btn = findOne(tree, (n) => n.props?.["data-t3-pill-audio-toggle"] === "q1:p1:opt:miles");
  assert.ok(btn, "expected audio play/pause button");
  assert.equal(btn.props["aria-label"], "เล่นเสียง");
  const seek = findOne(tree, (n) => n.props?.className === "ast-qaudio-seek");
  assert.ok(seek, "expected scrubbable seek range input");
  seek.props.onClick(fakeEvent);
  seek.props.onChange(fakeEvent);
  assert.equal(stoppedCount, 3, "audio container and seek controls must stop propagation");
  const timeEl = findOne(tree, (n) => n.props?.["data-t3-pill-audio-time"] === "q1:p1:opt:miles");
  assert.equal(timeEl.props.children, "0:00 / 0:12");
});

test("mo-7idu9g: desktop InlineAudioPlayer handles play/pause AbortError and superseded attempt races", async (t) => {
  const makeMockAudioElement = () => {
    let pendingPlay = null;
    const el = {
      pauseCalls: 0,
      playCalls: 0,
      play() {
        el.playCalls += 1;
        return new Promise((resolve, reject) => {
          pendingPlay = { resolve, reject };
        });
      },
      pause() {
        el.pauseCalls += 1;
        if (pendingPlay) {
          const p = pendingPlay;
          pendingPlay = null;
          const err = new Error("The play() request was interrupted by a call to pause().");
          err.name = "AbortError";
          p.reject(err);
        }
      },
      resolvePlay() {
        if (pendingPlay) {
          const p = pendingPlay;
          pendingPlay = null;
          p.resolve();
        }
      },
      rejectPlay(err) {
        if (pendingPlay) {
          const p = pendingPlay;
          pendingPlay = null;
          p.reject(err);
        }
      },
      hasPendingPlay() {
        return pendingPlay !== null;
      },
    };
    return el;
  };

  const makePlayerHarness = (id, src, coord) => {
    const host = makeStatefulReact();
    const audioEl = makeMockAudioElement();
    const Player = createInlineAudioPlayerComponent(host.React, jsx);
    const render = () => {
      host.reset();
      const tree = Player({
        id,
        audio: { url: src, needsAuth: false, sourceKind: "external", durationSeconds: 10 },
        src,
        mediaState: "ready",
        copy: getPillCopy("en-GB"),
        coordinator: coord,
      });
      host.flush();
      const audioNode = findOne(tree, (n) => n.type === "audio");
      if (audioNode?.props?.ref) {
        audioNode.props.ref.current = audioEl;
      }
      return tree;
    };
    return { host, audioEl, render, cleanup: () => host.cleanup() };
  };

  const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));
  const evt = () => ({ stopPropagation() {}, preventDefault() {} });

  // Case 1: Click A, then click B while A is still loading -> A pauses cleanly with NO error, B plays.
  {
    const coord = createAudioPlaybackCoordinator();
    const a = makePlayerHarness("clip-a", "https://cdn.example.com/a.mp3", coord);
    const b = makePlayerHarness("clip-b", "https://cdn.example.com/b.mp3", coord);
    t.after(() => { a.cleanup(); b.cleanup(); });

    let treeA = a.render();
    let treeB = b.render();
    findOne(treeA, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-a").props.onClick(evt());
    assert.equal(coord.getActiveId(), "clip-a");
    assert.equal(a.audioEl.hasPendingPlay(), true);

    findOne(treeB, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-b").props.onClick(evt());
    assert.equal(coord.getActiveId(), "clip-b");
    assert.equal(a.audioEl.pauseCalls, 1);

    b.audioEl.resolvePlay();
    await flushMicrotasks();

    treeA = a.render();
    treeB = b.render();
    assert.notEqual(treeA.props["data-t3-pill-audio-state"], "error", "A must not show Audio unavailable after being interrupted by B");
    assert.equal(treeB.props["data-t3-pill-audio-state"], "playing", "B must transition to playing");
    assert.equal(coord.getActiveId(), "clip-b");
  }

  // Case 2: Click A, then pause A while A is still loading -> no error.
  {
    const coord = createAudioPlaybackCoordinator();
    const a = makePlayerHarness("clip-a2", "https://cdn.example.com/a2.mp3", coord);
    t.after(() => a.cleanup());

    let treeA = a.render();
    findOne(treeA, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-a2").props.onClick(evt());
    assert.equal(coord.getActiveId(), "clip-a2");
    treeA = a.render(); // now buffering === true

    findOne(treeA, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-a2").props.onClick(evt());
    assert.equal(a.audioEl.pauseCalls, 1);
    assert.equal(coord.getActiveId(), null);
    await flushMicrotasks();

    treeA = a.render();
    assert.notEqual(treeA.props["data-t3-pill-audio-state"], "error", "pausing while loading must not show Audio unavailable");
    assert.equal(treeA.props["data-t3-pill-audio-state"], "ready");
  }

  // Case 3: Rapid Play -> Pause -> Play A -> then Play B -> A is paused properly and stale rejection does not clear B or A's newer attempt.
  {
    const coord = createAudioPlaybackCoordinator();
    const a = makePlayerHarness("clip-a3", "https://cdn.example.com/a3.mp3", coord);
    const b = makePlayerHarness("clip-b3", "https://cdn.example.com/b3.mp3", coord);
    t.after(() => { a.cleanup(); b.cleanup(); });

    let treeA = a.render();
    findOne(treeA, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-a3").props.onClick(evt());
    treeA = a.render();
    // Pause A (attempt 1 rejects with AbortError)
    findOne(treeA, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-a3").props.onClick(evt());
    treeA = a.render();
    // Play A again (attempt 2)
    findOne(treeA, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-a3").props.onClick(evt());
    assert.equal(coord.getActiveId(), "clip-a3");
    assert.equal(a.audioEl.playCalls, 2);

    // Switch to B while A's attempt 2 is pending
    const treeB = b.render();
    findOne(treeB, (n) => n.props?.["data-t3-pill-audio-toggle"] === "clip-b3").props.onClick(evt());
    assert.equal(coord.getActiveId(), "clip-b3");
    assert.equal(a.audioEl.pauseCalls, 2);

    b.audioEl.resolvePlay();
    await flushMicrotasks();

    treeA = a.render();
    const treeBAfter = b.render();
    assert.notEqual(treeA.props["data-t3-pill-audio-state"], "error", "A must not show error after rapid play/pause/play/switch");
    assert.equal(treeBAfter.props["data-t3-pill-audio-state"], "playing", "B must stay playing");
    assert.equal(coord.getActiveId(), "clip-b3", "stale A rejection must never clear B registration");
  }
});

test("mo-2lajwd: ready_for_test tab is list-first for 1 item and several items, with Back to All (1)", (t) => {
  const fakeClient = {
    async listQuestions() { return []; },
    async listFeed() { return []; },
    async getStatus() { return { ok: true }; },
    subscribe() { return () => {}; },
  };
  const evt = () => ({ stopPropagation() {}, preventDefault() {} });

  // 1. Single Ready for test item: clicking tab opens list-first, opening detail + Back returns to list with All (1).
  const singleHost = makeStatefulReact();
  t.after(() => singleHost.cleanup());
  const rftOne = {
    id: "moq-rft-1",
    status: "open",
    kind: "sign_off",
    thread_id: "thr-rft-1",
    title: "Sign off single UI fix",
    prompts: [{ id: "p1", prompt: "Verify single fix", options: [{ id: "ok", label: "Approve" }] }],
  };
  const renderSingle = () => {
    singleHost.reset();
    const out = NativeBottomPill({
      React: singleHost.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-rft-1", chatKey: "hq0:thr-rft-1", scope: "inbox" },
      initialQuestions: [rftOne],
      initialExpanded: false,
    });
    singleHost.flush();
    return out;
  };
  let tree = renderSingle();
  const singleRftTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "ready_for_test");
  assert.ok(singleRftTab, "expected ready_for_test pill tab for 1 item");
  singleRftTab.props.onClick(evt());
  tree = renderSingle();
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-rft-1"),
    "clicking ready_for_test with 1 item must open list-first showing the row",
  );
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"),
    null,
    "clicking ready_for_test with 1 item must not jump straight into detail",
  );
  const openRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-rft-1");
  openRow.props.onClick(evt());
  tree = renderSingle();
  assert.ok(
    findOne(
      tree,
      (n) => n.props?.["data-t3-pill-question-detail"] === "true"
        && n.props?.["data-t3-pill-question-id"] === "moq-rft-1",
    ),
    "clicking the single row must open its detail view",
  );
  const backBtn = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(backBtn, "detail view must show Back button");
  assert.match(collectText(backBtn), /All \(1\)/);
  backBtn.props.onClick(evt());
  tree = renderSingle();
  assert.ok(
    findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-rft-1"),
    "clicking Back must return to list-first view",
  );
  assert.equal(
    findOne(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"),
    null,
    "clicking Back must close detail view",
  );

  // 2. Several Ready for test items mixed with regular questions: ready_for_test lists all RFT items and zero regular questions.
  const multiHost = makeStatefulReact();
  t.after(() => multiHost.cleanup());
  const rftA = {
    id: "moq-rft-a",
    status: "open",
    kind: "sign_off",
    thread_id: "thr-rft-a",
    title: "Sign off feature A",
    prompts: [{ id: "pa", prompt: "Verify A", options: [{ id: "ok", label: "Approve" }] }],
  };
  const rftB = {
    id: "moq-rft-b",
    status: "open",
    kind: "ready_for_test",
    thread_id: "thr-rft-b",
    title: "Verify feature B",
    prompts: [{ id: "pb", prompt: "Verify B", options: [{ id: "ok", label: "Approve" }] }],
  };
  const regularQ = {
    id: "moq-reg-1",
    status: "open",
    kind: "question",
    thread_id: "thr-reg-1",
    title: "Pick a colour scheme",
    prompts: [{ id: "pq", prompt: "Which theme?", options: [{ id: "dark", label: "Dark" }] }],
  };
  const renderMulti = () => {
    multiHost.reset();
    const out = NativeBottomPill({
      React: multiHost.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-rft-a", chatKey: "hq0:thr-rft-a", scope: "inbox" },
      initialQuestions: [rftA, rftB, regularQ],
      initialExpanded: false,
    });
    multiHost.flush();
    return out;
  };
  let mTree = renderMulti();
  const multiRftTab = findOne(mTree, (n) => n.props?.["data-t3-pill-tab"] === "ready_for_test");
  assert.ok(multiRftTab, "expected ready_for_test tab for multiple items");
  multiRftTab.props.onClick(evt());
  mTree = renderMulti();
  assert.ok(findOne(mTree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-rft-a"));
  assert.ok(findOne(mTree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-rft-b"));
  assert.equal(findOne(mTree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-reg-1"), null);
  assert.equal(findOne(mTree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), null);
});

test("mo-2lajwd: switching Inbox Projects popover language to Thai updates Questions and Ready for test list headers", (t) => {
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const origDocument = globalThis.document;
  const store = new Map();
  t.after(() => {
    if (origLocalStorageDesc) {
      Object.defineProperty(globalThis, "localStorage", origLocalStorageDesc);
    } else {
      delete globalThis.localStorage;
    }
    globalThis.document = origDocument;
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, val) => { store.set(key, String(val)); },
      removeItem: (key) => { store.delete(key); },
    },
  });
  globalThis.document = { documentElement: { lang: "en-GB" } };

  const fakeClient = {
    async listQuestions() { return []; },
    async listFeed() { return []; },
    async getStatus() { return { ok: true }; },
    subscribe() { return () => {}; },
  };
  const evt = () => ({ stopPropagation() {}, preventDefault() {} });
  const rftQ = {
    id: "moq-th-rft",
    status: "open",
    kind: "sign_off",
    thread_id: "thr-th-rft",
    title: "Verify Thai header",
    prompts: [{ id: "pr", prompt: "Check RFT", options: [{ id: "ok", label: "Approve" }] }],
  };
  const regQ = {
    id: "moq-th-q",
    status: "open",
    kind: "question",
    thread_id: "thr-th-q",
    title: "Choose option",
    prompts: [{ id: "pq", prompt: "Which one?", options: [{ id: "a", label: "Option A" }] }],
  };

  const host = makeStatefulReact();
  t.after(() => host.cleanup());
  const render = (initialTab = "input") => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      apiClient: fakeClient,
      momentoOrigin: "https://example.test",
      disableLiveUpdates: true,
      context: { environmentId: "hq0", threadId: "thr-th-q", chatKey: "hq0:thr-th-q", scope: "inbox" },
      initialQuestions: [rftQ, regQ],
      initialExpanded: true,
      initialTab,
    });
    host.flush();
    return out;
  };

  let tree = render("input");
  const toggleBtn = findOne(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true");
  assert.ok(toggleBtn, "expected Projects filter toggle in Inbox scope");
  toggleBtn.props.onClick(evt());
  tree = render("input");
  const langSelect = findOne(tree, (n) => n.props?.["data-t3-pill-project-filter-lang"] === "true");
  assert.ok(langSelect, "expected language selector in Projects popover");
  langSelect.props.onChange({ target: { value: "th" }, stopPropagation() {}, preventDefault() {} });
  tree = render("input");
  const qText = collectText(tree);
  assert.match(qText, /คำถาม \(1\)/, `expected Thai Questions header, got: ${qText}`);
  assert.doesNotMatch(qText, /Questions \(1\)/);

  const rftTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "ready_for_test");
  assert.ok(rftTab, "expected ready_for_test tab");
  rftTab.props.onClick(evt());
  tree = render("input");
  const rftText = collectText(tree);
  assert.match(rftText, /พร้อมทดสอบ \(1\)/, `expected Thai Ready for test header, got: ${rftText}`);
  assert.doesNotMatch(rftText, /Ready for test \(1\)/);
});

test("mo-d4mbwz R2: Tab trap clears and bails out when question disappears or modal node disconnects", (t) => {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const keyListeners = [];
  const fakeBody = { nodeName: "BODY" };
  const fakeTarget = {
    addEventListener(type, fn, capture) {
      if (type === "keydown") keyListeners.push({ fn, capture });
    },
    removeEventListener(type, fn, capture) {
      const idx = keyListeners.findIndex((l) => l.fn === fn && l.capture === capture);
      if (idx >= 0) keyListeners.splice(idx, 1);
    },
  };
  globalThis.document = {
    body: fakeBody,
    documentElement: { lang: "en-GB" },
    activeElement: null,
    addEventListener: fakeTarget.addEventListener,
    removeEventListener: fakeTarget.removeEventListener,
  };
  globalThis.window = fakeTarget;
  const host = makeStatefulReact();
  t.after(() => {
    host.cleanup();
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  });

  const portalCalls = [];
  const createPortal = (node, container) => {
    portalCalls.push({ node, container });
    return { type: "__PORTAL__", props: { node, container } };
  };
  const q = {
    id: "moq-mdr-r2-trap",
    status: "open",
    title: "Trap regression",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-r2-trap",
    prompts: [{
      id: "doc",
      prompt: "Review doc",
      options: [],
      allow_free_text: true,
      markdown_review: {
        title: "Plan",
        content: "Hello",
        allow_edit: true,
        allow_comments: true,
      },
    }],
  };
  let capturedOnEvent = null;
  let serverQuestions = [q];
  const fakeClient = {
    listQuestions: async () => serverQuestions,
    listIssues: async () => [],
    saveQuestionDraft: async () => ({ status: "open" }),
    answerQuestion: async () => ({ status: "answered" }),
    dismissQuestion: async () => ({ status: "dismissed" }),
    startLiveUpdates({ onEvent }) {
      capturedOnEvent = onEvent;
      return () => {};
    },
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const render = () => {
    portalCalls.length = 0;
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      createPortal,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-r2-trap",
      context: { chatKey: "hq0:t-mdr-r2-trap", threadId: "t-mdr-r2-trap", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [q],
    });
    host.flush();
    return out;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r2-trap").props.onClick({
    stopPropagation() {},
    preventDefault() {},
  });
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-mdr-tab"] === "edit").props.onClick({ currentTarget: { focus() {} } });
  tree = render();
  assert.equal(portalCalls.length, 1, "editor modal opened");
  const modal = portalCalls[0].node;

  const captureListener = keyListeners.find((l) => l.capture === true);
  assert.ok(captureListener, "capture-phase keydown listener registered");

  // 1. Disconnected modal node must never block Tab.
  const disconnectedEl = {
    isConnected: false,
    querySelectorAll: () => [],
    focus() { throw new Error("should not focus disconnected modal"); },
  };
  if (modal.props.ref) modal.props.ref.current = disconnectedEl;
  let prevented = false;
  let stopped = false;
  captureListener.fn({
    key: "Tab",
    shiftKey: false,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, false, "Tab must not be prevented when modalEl.isConnected is false");
  assert.equal(stopped, false, "Tab must not be stopped when modalEl.isConnected is false");

  // 2. Null modalRef must never block Tab.
  if (modal.props.ref) modal.props.ref.current = null;
  prevented = false;
  stopped = false;
  captureListener.fn({
    key: "Tab",
    shiftKey: false,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, false, "Tab must not be prevented when modalEl is null");
  assert.equal(stopped, false, "Tab must not be stopped when modalEl is null");

  // 3. When question disappears elsewhere while modal is open, modal state clears and listener detaches.
  assert.equal(typeof capturedOnEvent, "function", "SSE listener captured");
  serverQuestions = [];
  capturedOnEvent(
    { type: "question.answered", question_id: "moq-mdr-r2-trap" },
    "1",
    "question.answered",
  );
  tree = render();
  tree = render();
  assert.equal(portalCalls.length, 0, "modal closed when owning question disappeared");
  assert.equal(keyListeners.length, 0, "capture keydown listener detached after question disappeared");

  // 4. Even if the question later reappears, the modal does NOT resurrect or re-trap Tab.
  serverQuestions = [q];
  capturedOnEvent(
    { type: "question.created", question: q },
    "2",
    "question.created",
  );
  tree = render();
  assert.equal(portalCalls.length, 0, "modal must stay closed if question reappears");
  assert.equal(keyListeners.length, 0, "capture keydown listener stays detached");
});

test("mo-d4mbwz R2: Thai mode localises all markdown inline comment controls with no leftover English strings", (t) => {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  globalThis.document = { documentElement: { lang: "th" }, body: { nodeName: "BODY" } };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  const host = makeStatefulReact();
  t.after(() => {
    host.cleanup();
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  });

  const fakeClient = {
    listQuestions: async () => [],
    saveQuestionDraft: async () => ({ status: "open" }),
    answerQuestion: async () => ({ status: "answered" }),
    dismissQuestion: async () => ({ status: "dismissed" }),
    openStream: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  };
  const q = {
    id: "moq-mdr-r2-th-comments",
    status: "open",
    title: "ตรวจสอบเอกสาร",
    project: "ThomasMcFarlane/t3-infinity",
    thread_id: "t-mdr-r2-th-comments",
    prompts: [{
      id: "doc",
      prompt: "กรุณาตรวจสอบ",
      options: [],
      allow_free_text: true,
      markdown_review: {
        title: "แผนงาน",
        content: "เนื้อหาทดสอบ",
        allow_edit: true,
        allow_comments: true,
      },
    }],
  };

  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.example.test",
      apiClient: fakeClient,
      widgetId: "native-pill-mdr-r2-th-comments",
      context: { chatKey: "hq0:t-mdr-r2-th-comments", threadId: "t-mdr-r2-th-comments", environmentId: "hq0", scope: "inbox" },
      initialExpanded: true,
      initialTab: "question",
      initialQuestions: [q],
      disableLiveUpdates: true,
    });
    host.flush();
    return out;
  };

  const assertNoEnglishCommentControls = (mdrNode, phase) => {
    const text = collectText(mdrNode);
    const forbidden = [
      "Add comment",
      "Save comment",
      "Quoted passage (optional)",
      "Inline review comment",
      "Write a comment on this passage...",
      "Cancel",
      "Save",
      "Edit",
      "Remove",
      "Comment exceeds the",
      "Shorten the comment before",
    ];
    for (const needle of forbidden) {
      assert.equal(text.includes(needle), false, `[${phase}] unexpected English text "${needle}" in: ${text}`);
    }
    const allNodes = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      allNodes.push(node);
      if (node.props?.children) walk(node.props.children);
    };
    walk(mdrNode);
    for (const node of allNodes) {
      for (const attr of ["aria-label", "placeholder"]) {
        const val = node.props?.[attr];
        if (typeof val !== "string") continue;
        for (const needle of forbidden) {
          assert.equal(val.includes(needle), false, `[${phase}] unexpected English ${attr} "${val}"`);
        }
      }
    }
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "moq-mdr-r2-th-comments").props.onClick({
    stopPropagation() {},
    preventDefault() {},
  });
  tree = render();

  // Initial review view
  let mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  assertNoEnglishCommentControls(mdr, "review");
  assert.match(collectText(mdr), /เพิ่มความคิดเห็น/);

  // Open new comment composer + trigger over-length error
  findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-add-comment"] === "true").props.onClick();
  tree = render();
  mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  assertNoEnglishCommentControls(mdr, "composer");
  const quoteInput = findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-quote-input"] === "true");
  const commentInput = findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true");
  assert.match(quoteInput.props.placeholder, /ข้อความที่อ้างอิง/);
  assert.match(commentInput.props["aria-label"], /ความคิดเห็นประกอบเอกสาร/);
  assert.match(commentInput.props.placeholder, /เขียนความคิดเห็น/);
  assert.match(collectText(findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-cancel"] === "true")), /ยกเลิก/);
  assert.match(collectText(findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true")), /บันทึกความคิดเห็น/);

  commentInput.props.onChange({ target: { value: "ก".repeat(4001) } });
  tree = render();
  mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  assertNoEnglishCommentControls(mdr, "composer-error");
  assert.match(collectText(findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-error"] === "true")), /ความคิดเห็นเกินขีดจำกัด/);

  // Save valid comment -> verify Edit/Remove actions
  findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-input"] === "true").props.onChange({ target: { value: "ความคิดเห็นทดสอบ" } });
  tree = render();
  mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-save"] === "true").props.onClick();
  tree = render();
  mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  assertNoEnglishCommentControls(mdr, "saved-comment");
  const editBtn = findOne(mdr, (n) => Boolean(n.props?.["data-t3-pill-mdr-comment-edit"]));
  const delBtn = findOne(mdr, (n) => Boolean(n.props?.["data-t3-pill-mdr-comment-delete"]));
  assert.match(collectText(editBtn), /แก้ไข/);
  assert.match(collectText(delBtn), /ลบ/);

  // Open edit comment mode + trigger over-length error -> verify Save/Cancel/error
  const commentId = editBtn.props["data-t3-pill-mdr-comment-edit"];
  editBtn.props.onClick();
  tree = render();
  mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  assertNoEnglishCommentControls(mdr, "edit-comment");
  const editInput = findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-edit-input"] === commentId);
  assert.match(editInput.props["aria-label"], /ความคิดเห็นประกอบเอกสาร/);
  editInput.props.onChange({ target: { value: "ข".repeat(4001) } });
  tree = render();
  mdr = findOne(tree, (n) => n.props?.["data-t3-pill-mdr"] === "true");
  assertNoEnglishCommentControls(mdr, "edit-comment-error");
  assert.match(collectText(findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-edit-error"] === commentId)), /ความคิดเห็นเกินขีดจำกัด/);
  assert.match(collectText(findOne(mdr, (n) => n.props?.["data-t3-pill-mdr-comment-edit-save"] === commentId)), /บันทึก/);
});

test("NativeBottomPill Projects filter popover auto-focuses search input on open and reopen, cleans up rAF, and restores focus on Escape (mo-8e53nu)", () => {
  const pillSource = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src/native-bottom-pill.mjs"), "utf8");
  assert.match(pillSource, /const inboxProjectSearchInputRef = useRef\(null\);/);
  assert.match(pillSource, /ref:\s*inboxProjectSearchInputRef,/);
  assert.match(pillSource, /input\.focus\(\{\s*preventScroll:\s*true\s*\}\);/);
  assert.match(pillSource, /view\.cancelAnimationFrame\?\.\(rafId\);/);

  const states = [];
  const refs = [];
  const memos = [];
  const effectRecords = [];
  const pendingEffects = [];
  const cleanups = new Map();
  let sIdx = 0;
  let rIdx = 0;
  let mIdx = 0;
  let eIdx = 0;
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    useState(init) {
      const i = sIdx++;
      if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
      return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
    },
    useRef(init) {
      const i = rIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useCallback: (fn) => fn,
    useMemo(fn, deps) {
      const i = mIdx++;
      if (!memos[i] || !sameDeps(memos[i].deps, deps)) {
        memos[i] = { value: fn(), deps };
      }
      return memos[i].value;
    },
    useEffect(fn, deps) {
      const i = eIdx++;
      const prev = effectRecords[i];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        effectRecords[i] = { deps };
        pendingEffects.push({ i, fn });
      }
    },
    useLayoutEffect(fn, deps) {
      const i = eIdx++;
      const prev = effectRecords[i];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        effectRecords[i] = { deps };
        pendingEffects.push({ i, fn });
      }
    },
    useSyncExternalStore: (_sub, get) => get(),
  };
  const flush = () => {
    for (const { i, fn } of pendingEffects.splice(0)) {
      const prevCleanup = cleanups.get(i);
      if (typeof prevCleanup === "function") prevCleanup();
      cleanups.set(i, fn());
    }
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const walk = (node, pred, out = []) => {
    if (!node) return out;
    if (Array.isArray(node)) {
      for (const c of node) walk(c, pred, out);
      return out;
    }
    if (typeof node !== "object") return out;
    if (pred(node)) out.push(node);
    if (node.props?.children) walk(node.props.children, pred, out);
    return out;
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  let activeEl = null;
  let rafSeq = 1;
  const rafQueue = new Map();
  const canceledRafs = [];
  const docListeners = new Map();
  const fakeBody = { nodeName: "BODY" };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) {
      const id = rafSeq++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      canceledRafs.push(id);
      rafQueue.delete(id);
    },
  };
  const fakeDoc = {
    body: fakeBody,
    documentElement: { lang: "en-GB" },
    get activeElement() { return activeEl; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };
  globalThis.document = fakeDoc;
  globalThis.window = fakeWin;

  const btnFocusCalls = [];
  const searchFocusCalls = [];
  const fakeBtnEl = {
    getBoundingClientRect: () => ({ top: 400, bottom: 428, left: 800, right: 900 }),
    contains: (target) => target === fakeBtnEl,
    focus(opts) {
      btnFocusCalls.push(opts ?? null);
      activeEl = fakeBtnEl;
    },
  };
  const fakeSearchEl = {
    ownerDocument: { defaultView: fakeWin },
    focus(opts) {
      searchFocusCalls.push(opts ?? null);
      activeEl = fakeSearchEl;
    },
  };
  const fakePopoverEl = {
    contains: (target) => target === fakePopoverEl || target === fakeSearchEl,
  };

  const portaled = [];
  const createPortal = (el, target) => {
    const marker = { __portal: true, target, element: el };
    portaled.push(marker);
    return marker;
  };
  const attachRefs = (node) => {
    if (!node) return;
    const toggle = walk(node, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    if (toggle?.props?.ref && typeof toggle.props.ref === "object") {
      toggle.props.ref.current = fakeBtnEl;
    }
    if (portaled.length > 0) {
      const pop = portaled[0].element;
      if (pop?.props?.ref && typeof pop.props.ref === "object") {
        pop.props.ref.current = fakePopoverEl;
      }
      const search = walk(pop, (n) => n.props?.["data-t3-pill-project-filter-search"] === "true")[0];
      if (search?.props?.ref && typeof search.props.ref === "object") {
        search.props.ref.current = fakeSearchEl;
      }
    }
  };
  const questions = [
    {
      id: "q-af-1",
      title: "Autofocus check",
      status: "open",
      project_key: "orgA/alpha",
      prompts: [{ id: "p1", prompt: "Pick one", allow_free_text: true }],
    },
  ];
  const render = () => {
    sIdx = 0; rIdx = 0; mIdx = 0; eIdx = 0;
    pendingEffects.length = 0;
    portaled.length = 0;
    const tree = NativeBottomPill({
      React,
      jsx,
      createPortal,
      momentoOrigin: "https://momento.example",
      context: { scope: "inbox" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    attachRefs(tree);
    flush();
    return tree;
  };

  try {
    let tree = render();
    // 1. Open popover -> search input is focused immediately with preventScroll: true.
    walk(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0]
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(portaled.length, 1);
    assert.equal(searchFocusCalls.length, 1, "search input must be focused on open");
    assert.deepEqual(searchFocusCalls[0], { preventScroll: true });
    assert.equal(activeEl, fakeSearchEl);
    assert.equal(rafQueue.size, 1, "follow-up rAF should be scheduled on open");

    // 2. Close before rAF fires -> pending rAF is canceled and never steals focus.
    const pendingRafId = [...rafQueue.keys()][0];
    const searchInput = walk(portaled[0].element, (n) => n.props?.["data-t3-pill-project-filter-search"] === "true")[0];
    searchInput.props.onKeyDown({
      key: "Escape",
      preventDefault() {},
      stopPropagation() {},
    });
    tree = render();
    assert.equal(portaled.length, 0, "Escape inside search input must close popover");
    assert.equal(tree.props["data-expanded"], "true", "Escape inside search input must not collapse pill");
    assert.ok(canceledRafs.includes(pendingRafId), "closing popover must cancel pending focus rAF");
    assert.equal(btnFocusCalls.length, 1, "Escape must restore focus to Projects toggle button");
    assert.deepEqual(btnFocusCalls[0], { preventScroll: true });

    // 3. Reopen popover -> search input is focused again.
    walk(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0]
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(portaled.length, 1);
    assert.equal(searchFocusCalls.length, 2, "search input must be re-focused on reopen");
    assert.equal(activeEl, fakeSearchEl);

    // 4. Outside pointerdown closes popover without stealing focus back from target.
    const pointerDownHandlers = [...(docListeners.get("pointerdown") ?? [])];
    assert.ok(pointerDownHandlers.length > 0);
    for (const h of pointerDownHandlers) h({ target: fakeBody });
    tree = render();
    assert.equal(portaled.length, 0, "outside pointerdown must close popover");
    assert.equal(btnFocusCalls.length, 1, "outside pointerdown should not override clicked target focus");

    // 5. Firing pending rAF must not steal focus from an outside element (e.g. a textarea).
    const flushRafs = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb();
    };
    const fakeTextareaEl = { nodeName: "TEXTAREA" };
    walk(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0]
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(searchFocusCalls.length, 3);
    assert.equal(rafQueue.size, 1);
    activeEl = fakeTextareaEl;
    flushRafs();
    assert.equal(searchFocusCalls.length, 3, "rAF must not steal focus from an outside element");
    assert.equal(activeEl, fakeTextareaEl);

    // 6. Firing pending rAF DOES refocus search input when focus is still on document.body or the toggle button.
    activeEl = fakeBody;
    for (const h of [...(docListeners.get("pointerdown") ?? [])]) h({ target: fakeBody });
    tree = render();
    walk(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0]
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(searchFocusCalls.length, 4);
    assert.equal(rafQueue.size, 1);
    activeEl = fakeBody;
    flushRafs();
    assert.equal(searchFocusCalls.length, 5, "rAF must focus search input when focus is on document.body");
    assert.deepEqual(searchFocusCalls[4], { preventScroll: true });
    assert.equal(activeEl, fakeSearchEl);

    for (const h of [...(docListeners.get("pointerdown") ?? [])]) h({ target: fakeBody });
    tree = render();
    walk(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0]
      .props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(searchFocusCalls.length, 6);
    assert.equal(rafQueue.size, 1);
    activeEl = fakeBtnEl;
    flushRafs();
    assert.equal(searchFocusCalls.length, 7, "rAF must focus search input when focus is still on Projects toggle button");
    assert.deepEqual(searchFocusCalls[6], { preventScroll: true });
    assert.equal(activeEl, fakeSearchEl);
  } finally {
    for (const cleanup of cleanups.values()) {
      if (typeof cleanup === "function") cleanup();
    }
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("B1 (mo-fnly1k): cold parent thread with sub-thread question keeps pill count after effects on thread switch and first mount", () => {
  const mkHangingClient = () => ({
    listQuestions: () => new Promise(() => {}),
    listPinnedFeed: () => new Promise(() => {}),
    listIssues: () => new Promise(() => {}),
    openStream: () => () => {},
    startLiveUpdates: () => () => {},
    getToken: async () => "tok",
    resetBackoff: () => {},
  });

  const qSub = {
    id: "moq-b1-sub-1",
    status: "open",
    project: "acme/repo",
    title: "Sub-thread question",
    chatKey: "hq0:SUB-1",
    thread_id: "SUB-1",
    threadId: "SUB-1",
    environmentId: "hq0",
    prompts: [{ id: "p1", text: "Sub question?", type: "single_choice", options: [{ id: "o1", label: "Yes" }] }],
  };

  const countBadgeText = (tree) => {
    const inputTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    assert.ok(inputTab, "expected data-t3-pill-tab='input' segment to be rendered");
    return collectText(inputTab);
  };

  // Case 1: Thread switch from warm thread to cold parent thread with question on sub-thread.
  {
    const pillStateStore = createGlobalPillStateStore();
    pillStateStore.setInboxQuestions([qSub], { nowMs: 100 });
    const apiClient = mkHangingClient();
    const host = makeStatefulReact();
    let currentCtx = {
      scope: "thread",
      projectKey: "acme/repo",
      chatKey: "hq0:WARM",
      threadId: "WARM",
      environmentId: "hq0",
      subtaskThreadKeys: [],
    };
    const render = () => {
      host.reset();
      return NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient,
        pillStateStore,
        widgetId: "native-pill-b1-switch",
        context: currentCtx,
      });
    };

    render();
    host.flush();

    currentCtx = {
      scope: "thread",
      projectKey: "acme/repo",
      chatKey: "hq0:PARENT",
      threadId: "PARENT",
      environmentId: "hq0",
      subtaskThreadKeys: ["hq0:SUB-1"],
    };
    const firstCommit = render();
    assert.match(countBadgeText(firstCommit), /\b1\b/, "switch first commit must show sub-thread question count");

    host.flush();
    const afterEffects = render();
    assert.match(countBadgeText(afterEffects), /\b1\b/, "switch must NOT flash blank after effects run");
    host.cleanup();
  }

  // Case 2: First mount directly on cold parent thread with question on sub-thread.
  {
    const pillStateStore = createGlobalPillStateStore();
    pillStateStore.setInboxQuestions([qSub], { nowMs: 100 });
    const apiClient = mkHangingClient();
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      return NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        apiClient,
        pillStateStore,
        widgetId: "native-pill-b1-mount",
        context: {
          scope: "thread",
          projectKey: "acme/repo",
          chatKey: "hq0:PARENT",
          threadId: "PARENT",
          environmentId: "hq0",
          subtaskThreadKeys: ["hq0:SUB-1"],
        },
      });
    };

    const firstCommit = render();
    assert.match(countBadgeText(firstCommit), /\b1\b/, "first mount must show sub-thread question count");

    host.flush();
    const afterEffects = render();
    assert.match(countBadgeText(afterEffects), /\b1\b/, "first mount must NOT flash blank after effects run");
    host.cleanup();
  }
});

test("N1 (mo-fnly1k): seedInboxQuestions never resurrects pruned, dropped, answered, or caller-settled questions", () => {
  const store = createGlobalPillStateStore();
  const qPruned = { id: "q-pruned", status: "open", project: "acme/repo", chatKey: "hq0:T1", threadId: "T1" };
  const qDropped = { id: "q-dropped", status: "open", project: "acme/repo", chatKey: "hq0:T2", threadId: "T2" };
  const qStillOpen = { id: "q-open", status: "open", project: "acme/repo", chatKey: "hq0:T3", threadId: "T3" };
  const qAnswered = { id: "q-answered", status: "answered", project: "acme/repo", chatKey: "hq0:T4", threadId: "T4" };
  const qCallerSettled = { id: "q-caller-settled", status: "open", project: "acme/repo", chatKey: "hq0:T5", threadId: "T5" };
  const qFresh = { id: "q-fresh", status: "open", project: "acme/repo", chatKey: "hq0:T6", threadId: "T6" };

  // Seed initial authoritative snapshot containing qPruned, qDropped, qStillOpen.
  store.setInboxQuestions([qPruned, qDropped, qStillOpen], { nowMs: 100 });
  assert.equal(store.pruneQuestion("q-pruned", { nowMs: 150 }), true);
  // Subsequent authoritative snapshot drops qDropped.
  store.setInboxQuestions([qStillOpen], { nowMs: 200 });

  const changed = store.seedInboxQuestions(
    [qPruned, qDropped, qAnswered, qCallerSettled, qFresh],
    { nowMs: 250, settledIds: new Set(["q-caller-settled"]) },
  );
  assert.equal(changed, true);

  const ids = store.getInbox().rawQuestions.map((q) => q.id).sort();
  assert.deepEqual(ids, ["q-fresh", "q-open"]);
});

test("mo-61es77 R2 B3: native-bottom-pill CSS overrides inner list max-height on short panes", () => {
  const css = fs.readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.t3-native-bottom-pill\s+\.ast-shell\[data-short-pane="true"\]\s+\.ast-panel\.is-popup-list\s*>\s*\.ast-list[\s\S]*?flex:\s*none;[\s\S]*?max-height:\s*none;[\s\S]*?overflow:\s*visible;/,
  );
  assert.match(
    css,
    /\.t3-native-bottom-pill\s+\.ast-shell\[data-short-pane="true"\]\s+\.ast-panel\.is-popup-list\s*\{[\s\S]*?padding-top:\s*min\(10px/,
  );
});

test("mo-vd5dy6: Desktop popup title bars show bucket type icon and list rows show project icon only", (t) => {
  const rftQ = {
    id: "moq-vd5-rft",
    status: "open",
    kind: "sign_off",
    project: "DynacomSolutions/alpha",
    thread_id: "thr-alpha",
    title: "Verify Ready for Test row icons",
    prompts: [{ id: "p1", prompt: "Check screenshot", options: [{ id: "ok", label: "Approve" }] }],
  };
  const qItem = {
    id: "moq-vd5-q",
    status: "open",
    kind: "question",
    project: "DynacomSolutions/beta",
    thread_id: "thr-beta",
    title: "Choose deployment window",
    prompts: [{ id: "p1", prompt: "Pick slot", options: [{ id: "a", label: "Now" }] }],
  };
  const apItem = {
    id: "moq-vd5-ap",
    status: "open",
    kind: "approval",
    project: "DynacomSolutions/gamma",
    thread_id: "thr-gamma",
    title: "Approve database read",
    approval: { title: "Approve database read", action: "db_read" },
  };
  const projectIcons = {
    "DynacomSolutions/alpha": "https://example.test/icons/alpha.png",
    "DynacomSolutions/beta": "https://example.test/icons/beta.png",
    "DynacomSolutions/gamma": "https://example.test/icons/gamma.png",
  };
  const fakeClient = {
    async listQuestions() { return { questions: [rftQ, qItem, apItem] }; },
    async listIssues() { return { issues: [] }; },
    async getProjectIcons() { return projectIcons; },
  };

  for (const mode of [
    { label: "inbox", scope: "inbox", projectKey: undefined, headerSelector: (n) => n.props?.["data-t3-pill-inbox-filter-head"] === "true" },
    { label: "project", scope: "project", projectKey: "DynacomSolutions/alpha", headerSelector: (n) => Boolean(n.props?.["data-t3-pill-tab-head"]) },
  ]) {
    const questions = mode.projectKey
      ? [
        { ...rftQ, project: mode.projectKey },
        { ...qItem, project: mode.projectKey },
        { ...apItem, project: mode.projectKey },
      ]
      : [rftQ, qItem, apItem];
    const modeClient = {
      async listQuestions() { return { questions }; },
      async listIssues() { return { issues: [] }; },
      async getProjectIcons() { return projectIcons; },
    };
    const host = makeStatefulReact();
    t.after(() => host.cleanup());
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        apiClient: modeClient,
        momentoOrigin: "https://example.test",
        allowedIconOrigins: ["https://example.test"],
        disableLiveUpdates: true,
        context: {
          environmentId: "hq0",
          threadId: "thr-alpha",
          chatKey: "hq0:thr-alpha",
          scope: mode.scope,
          projectKey: mode.projectKey,
          projectIcons,
        },
        initialQuestions: questions,
        initialExpanded: false,
      });
      host.flush();
      return tree;
    };

    const openTab = (tabName) => {
      const collapsed = render();
      const tabBtn = findOne(collapsed, (n) => n.props?.["data-t3-pill-tab"] === tabName);
      assert.ok(tabBtn, `${mode.label}: expected ${tabName} tab button`);
      tabBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
      return render();
    };

    const hasQuestionSvg = (node) => Boolean(findOne(
      node,
      (n) => n.type === "svg" && n.props?.className === "c-blue",
    ));
    const hasApprovalSvg = (node) => Boolean(findOne(
      node,
      (n) => n.type === "svg" && n.props?.className === "c-amber",
    ));
    const hasRftSvg = (node) => Boolean(findOne(
      node,
      (n) => n.props?.["data-t3-rft-icon"] === "true",
    ));

    // Ready for Test tab
    const rftTree = openTab("ready_for_test");
    const rftHeader = findOne(rftTree, mode.headerSelector);
    assert.ok(rftHeader, `${mode.label}: ready_for_test popup must render header bar`);
    assert.equal(hasRftSvg(rftHeader), true, `${mode.label}: ready_for_test header must show RFT icon`);
    const rftRow = findOne(rftTree, (n) => n.props?.["data-t3-pill-question-row"] === rftQ.id);
    assert.ok(rftRow, `${mode.label}: ready_for_test list row must render`);
    assert.equal(hasRftSvg(rftRow), false, `${mode.label}: ready_for_test list row must NOT render RFT type icon`);
    assert.equal(hasQuestionSvg(rftRow), false, `${mode.label}: ready_for_test list row must NOT render question type icon`);
    assert.equal(findOne(rftRow, (n) => n.props?.className === "ast-row-ico mo-rft-row-ico"), null, `${mode.label}: no mo-rft-row-ico wrapper on row`);
    assert.ok(findOne(rftRow, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-project-icon")), `${mode.label}: ready_for_test row must render project icon`);

    // Questions tab
    const qTree = openTab("input");
    const qHeader = findOne(qTree, mode.headerSelector);
    assert.ok(qHeader, `${mode.label}: input popup must render header bar`);
    assert.equal(hasQuestionSvg(qHeader), true, `${mode.label}: input header must show question icon`);
    const qRow = findOne(qTree, (n) => n.props?.["data-t3-pill-question-row"] === qItem.id);
    assert.ok(qRow, `${mode.label}: input list row must render`);
    assert.equal(hasQuestionSvg(qRow), false, `${mode.label}: input list row must NOT render question type icon`);
    assert.equal(hasRftSvg(qRow), false, `${mode.label}: input list row must NOT render RFT type icon`);
    assert.ok(findOne(qRow, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-project-icon")), `${mode.label}: input row must render project icon`);

    // Approvals tab
    const apTree = openTab("approval");
    const apHeader = findOne(apTree, mode.headerSelector);
    assert.ok(apHeader, `${mode.label}: approval popup must render header bar`);
    assert.equal(hasApprovalSvg(apHeader), true, `${mode.label}: approval header must show shield approval icon`);
    const apRow = findOne(apTree, (n) => n.props?.["data-t3-pill-approval-id"] === apItem.id);
    assert.ok(apRow, `${mode.label}: approval list row must render`);
    assert.equal(hasApprovalSvg(apRow), false, `${mode.label}: approval list row must NOT render approval shield icon`);
    assert.ok(findOne(apRow, (n) => typeof n.props?.className === "string" && n.props.className.includes("ast-project-icon")), `${mode.label}: approval row must render project icon`);
  }
});

test("mo-1cygtj desktop: renderQuestionMarkdown wraps GFM tables with alignments, supports escaped pipes/code pipes, and renders task lists", () => {
  const collectAll = (node, pred, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const child of node) collectAll(child, pred, out);
      return out;
    }
    if (pred(node)) out.push(node);
    if (node.props?.children !== undefined) collectAll(node.props.children, pred, out);
    return out;
  };
  const md = [
    "| Name | State | Score |",
    "| :--- | :---: | ---: |",
    "| `a\\|b` | **ok** | ~~1~~ 9 |",
    "| esc \\| pipe | [docs](https://example.com) | 10 |",
    "",
    "- [x] Done task",
    "- [ ] Open task",
  ].join("\n");
  const tree = renderQuestionMarkdown(jsx, md, {}, "mo-1cygtj");
  const wrap = findOne(tree, (n) => n.props?.className === "qm-table-wrap");
  assert.ok(wrap, "table must be wrapped in .qm-table-wrap for horizontal scroll");
  const ths = collectAll(wrap, (n) => n.type === "th");
  assert.equal(ths.length, 3);
  assert.equal(ths[0].props?.style, undefined);
  assert.deepEqual(ths[1].props?.style, { textAlign: "center" });
  assert.deepEqual(ths[2].props?.style, { textAlign: "right" });
  const tds = collectAll(wrap, (n) => n.type === "td");
  assert.equal(tds.length, 6);
  const codeNode = findOne(tds[0], (n) => n.type === "code");
  assert.equal(codeNode?.props?.children, "a|b");
  assert.equal(tds[3].props?.children, "esc | pipe");

  const taskItems = collectAll(tree, (n) => n.type === "li" && n.props?.className === "qm-task-item");
  assert.equal(taskItems.length, 2);
  const checkboxes = collectAll(tree, (n) => n.type === "input" && n.props?.type === "checkbox");
  assert.equal(checkboxes[0].props?.checked, true);
  assert.equal(checkboxes[1].props?.checked, false);

  const css = fs.readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown \.qm-table-wrap[\s\S]*?overflow-x:\s*auto/);
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown \.qm-table-wrap[\s\S]*?min-width:\s*0/);
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown table\s*\{[^}]*width:\s*max-content/);
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown th,\s*\.t3-native-bottom-pill \.question-markdown td\s*\{[^}]*overflow-wrap:\s*break-word/);
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown li\.qm-task-item\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown li\.qm-task-item > ul,\s*\.t3-native-bottom-pill \.question-markdown li\.qm-task-item > ol\s*\{[^}]*flex-basis:\s*100%/);
  assert.match(css, /\.t3-native-bottom-pill \.question-markdown blockquote\s*\{[^}]*border:\s*1px solid/);
  assert.doesNotMatch(css, /\.t3-native-bottom-pill \.question-markdown blockquote\s*\{[^}]*border-left:\s*[234]px/);
});

test("mo-1cygtj desktop: bounds adversarial tables, preserves backslashes, and ignores unmatched backticks", () => {
  const collectAll = (node, pred, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const child of node) collectAll(child, pred, out);
      return out;
    }
    if (pred(node)) out.push(node);
    if (node.props?.children !== undefined) collectAll(node.props.children, pred, out);
    return out;
  };

  // Adversarial wide table must be rejected fast without expanding cells.
  const header = `|${Array.from({ length: 400 }, () => "a").join("|")}|`;
  const delim = `|${Array.from({ length: 400 }, () => "---").join("|")}|`;
  const rows = Array.from({ length: 1000 }, () => "|").join("\n");
  const adversarial = `${header}\n${delim}\n${rows}`;
  assert.ok(adversarial.length > 4000);
  const t0 = Date.now();
  const advTree = renderQuestionMarkdown(jsx, adversarial, {}, "mo-1cygtj-adv");
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 50, `Expected fast desktop parse (<50ms), got ${elapsedMs}ms`);
  assert.equal(findOne(advTree, (n) => n.props?.className === "qm-table-wrap"), null);

  // Backslash preservation & unmatched vs matched backticks.
  const md = [
    "| Path | Spec | Notes |",
    "| --- | --- | --- |",
    "| `\\\\server\\share` | 5` tall | a \\| b |",
    "| `a | b` | ok | end |",
  ].join("\n");
  const tree = renderQuestionMarkdown(jsx, md, {}, "mo-1cygtj-edge");
  const tds = collectAll(tree, (n) => n.type === "td");
  assert.equal(tds.length, 6);
  const pathCode = findOne(tds[0], (n) => n.type === "code");
  assert.equal(pathCode?.props?.children, "\\\\server\\share");
  assert.equal(tds[1].props?.children, "5` tall");
  assert.equal(tds[2].props?.children, "a | b");
  const codeCell = findOne(tds[3], (n) => n.type === "code");
  assert.equal(codeCell?.props?.children, "a | b");
});

test("mo-1cygtj desktop: enforces per-document MAX_TABLE_CELLS budget across repeated tables", () => {
  const collectAll = (node, pred, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const child of node) collectAll(child, pred, out);
      return out;
    }
    if (pred(node)) out.push(node);
    if (node.props?.children !== undefined) collectAll(node.props.children, pred, out);
    return out;
  };

  const cols = 40;
  const rows = 99;
  const header = `|${Array.from({ length: cols }, (_, idx) => `H${idx}`).join("|")}|`;
  const delim = `|${Array.from({ length: cols }, () => "---").join("|")}|`;
  const body = Array.from({ length: rows }, (_, r) => `|${Array.from({ length: cols }, (_, c) => `r${r}c${c}`).join("|")}|`).join("\n");
  const singleTable = `${header}\n${delim}\n${body}`;
  const md = Array.from({ length: 11 }, () => singleTable).join("\n\n");

  const start = Date.now();
  const tree = renderQuestionMarkdown(jsx, md, {}, "mo-1cygtj-budget");
  const elapsedMs = Date.now() - start;

  const tables = collectAll(tree, (n) => n.props?.className === "qm-table-wrap");
  const thCount = collectAll(tree, (n) => n.type === "th").length;
  const tdCount = collectAll(tree, (n) => n.type === "td").length;
  const totalCells = thCount + tdCount;

  assert.equal(tables.length, 1, "only the first 40x100 table (4000 cells) fits in the per-document budget");
  assert.ok(totalCells <= 4000, `total table cells (${totalCells}) must not exceed 4000`);
  assert.equal(collectAll(tree, (n) => n.type === "p").length, 10, "rejected tables must fall back to paragraphs");
  assert.ok(elapsedMs < 500, `Expected fast parse (<500ms), got ${elapsedMs}ms`);
});

test("mo-1cygtj desktop: rejected pipe-delimiter flood parses in linear time as paragraph", () => {
  const collectAll = (node, pred, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const child of node) collectAll(child, pred, out);
      return out;
    }
    if (pred(node)) out.push(node);
    if (node.props?.children !== undefined) collectAll(node.props.children, pred, out);
    return out;
  };

  const flood = "|-|\n".repeat(25000);
  const start = Date.now();
  const tree = renderQuestionMarkdown(jsx, flood, {}, "mo-1cygtj-flood");
  const elapsedMs = Date.now() - start;

  assert.equal(collectAll(tree, (n) => n.props?.className === "qm-table-wrap").length, 0);
  assert.equal(collectAll(tree, (n) => n.type === "p").length, 1);
  assert.ok(elapsedMs < 500, `Expected linear-time parse (<500ms), got ${elapsedMs}ms`);
});

test("mo-84q815: Desktop/Web pill rows show bucket-coloured seen/unseen dot, clear on open, persist, and re-mark unread on revision change", (t) => {
  const css = fs.readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-seen-dot-slot\s*\{[\s\S]*?width:\s*10px;/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-seen-dot\.is-ready_for_test\s*\{\s*background:\s*var\(--ast-green\);/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-seen-dot\.is-input\s*\{\s*background:\s*var\(--ast-blue\);/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-seen-dot\.is-approval\s*\{\s*background:\s*var\(--ast-amber\);/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-seen-dot\.is-adr\s*\{\s*background:\s*var\(--ast-purple\);/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-row-main\s+b\s*\{\s*font-weight:\s*600;/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-row\.is-read\s+\.ast-row-main\s+b\s*\{\s*font-weight:\s*500;/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-row\.is-unread\s+\.ast-row-main\s+b\s*\{\s*font-weight:\s*700;/);
  assert.match(css, /\.t3-native-bottom-pill\s+\.mo-adr-row\.is-unread\s+\.mo-adr-row-title\s*\{\s*font-weight:\s*700;/);

  const backing = new Map();
  const prevWindow = globalThis.window;
  const mockLocalStorage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
  };
  globalThis.window = prevWindow
    ? Object.assign(Object.create(prevWindow), { localStorage: mockLocalStorage })
    : { localStorage: mockLocalStorage };
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const makeItems = (rev) => ({
    rft: {
      id: "moq-84q-rft",
      status: "open",
      kind: "sign_off",
      project: "DynacomSolutions/alpha",
      thread_id: "thr-alpha",
      title: "Verify RFT seen dot",
      updated_at: `2026-12-31T10:0${rev}:00Z`,
      prompts: [{ id: "p1", prompt: "Check screenshot", options: [{ id: "ok", label: "Approve" }] }],
    },
    q: {
      id: "moq-84q-q",
      status: "open",
      kind: "question",
      project: "DynacomSolutions/beta",
      thread_id: "thr-beta",
      title: "Verify question seen dot",
      updated_at: `2026-12-31T10:0${rev}:00Z`,
      prompts: [{ id: "p1", prompt: "Pick option", options: [{ id: "a", label: "A" }] }],
    },
    ap: {
      id: "moq-84q-ap",
      status: "open",
      kind: "approval",
      project: "DynacomSolutions/gamma",
      thread_id: "thr-gamma",
      title: "Verify approval seen dot",
      updated_at: `2026-12-31T10:0${rev}:00Z`,
      approval: { title: "Verify approval seen dot", action: "db_read" },
    },
    adr: {
      id: "adr-84q-1",
      adr_number: 42,
      title: "Verify ADR seen dot",
      project: "DynacomSolutions/delta",
      status: "proposed",
      revision: rev,
      summary: "Summary",
      updated_at: `2026-12-31T10:0${rev}:00Z`,
    },
  });

  const projectIcons = {
    "DynacomSolutions/alpha": "https://example.test/icons/alpha.png",
    "DynacomSolutions/beta": "https://example.test/icons/beta.png",
    "DynacomSolutions/gamma": "https://example.test/icons/gamma.png",
    "DynacomSolutions/delta": "https://example.test/icons/delta.png",
  };

  const mountPill = (items) => {
    const questions = [items.rft, items.q, items.ap];
    const adrs = [items.adr];
    const host = makeStatefulReact();
    t.after(() => host.cleanup());
    const client = {
      async listQuestions() { return { questions }; },
      async listIssues() { return { issues: [] }; },
      async listAdrs() { return { adrs }; },
      async getAdr(id) { return { ...items.adr, id, body_markdown: "# ADR" }; },
      async getProjectIcons() { return projectIcons; },
    };
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        apiClient: client,
        momentoOrigin: "https://example.test",
        allowedIconOrigins: ["https://example.test"],
        disableLiveUpdates: true,
        context: {
          environmentId: "hq0",
          threadId: "thr-alpha",
          chatKey: "hq0:thr-alpha",
          scope: "inbox",
          projectIcons,
        },
        initialQuestions: questions,
        initialAdrs: adrs,
        initialExpanded: false,
      });
      host.flush();
      return tree;
    };
    const openTab = (tabName) => {
      const tree = render();
      const btn = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === tabName);
      assert.ok(btn, `expected ${tabName} tab button`);
      btn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
      return render();
    };
    return { render, openTab };
  };

  const checkBuckets = (items, expectedUnread) => {
    const { render, openTab } = mountPill(items);
    const checks = [
      { tab: "ready_for_test", rowPred: (n) => n.props?.["data-t3-pill-question-row"] === items.rft.id },
      { tab: "input", rowPred: (n) => n.props?.["data-t3-pill-question-row"] === items.q.id },
      { tab: "approval", rowPred: (n) => n.props?.["data-t3-pill-approval-id"] === items.ap.id },
      { tab: "adr", rowPred: (n) => n.props?.["data-t3-pill-adr-row"] === items.adr.id },
    ];
    for (const c of checks) {
      const tree = openTab(c.tab);
      const row = findOne(tree, c.rowPred);
      assert.ok(row, `${c.tab}: row must render`);
      // Bucket icon in header only; no bucket/prompt-type icons on row
      assert.equal(findOne(row, (n) => n.props?.["data-t3-rft-icon"] === "true"), null, `${c.tab}: no RFT icon on row`);
      assert.equal(findOne(row, (n) => n.type === "svg" && n.props?.className === "c-blue"), null, `${c.tab}: no question icon on row`);
      assert.equal(findOne(row, (n) => n.type === "svg" && n.props?.className === "c-amber"), null, `${c.tab}: no approval icon on row`);
      assert.equal(findOne(row, (n) => n.type === "svg" && n.props?.className === "c-purple"), null, `${c.tab}: no ADR icon on row`);
      const dot = findOne(row, (n) => n.props?.["data-t3-pill-unread-dot"] === c.tab);
      if (expectedUnread) {
        assert.ok(dot, `${c.tab}: unseen dot must render`);
        assert.equal(row.props?.["data-t3-pill-row-unread"], "true", `${c.tab}: row must carry unread attribute`);
        row.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
        const detailTree = render();
        const backBtn = findOne(
          detailTree,
          (n) => n.props?.["data-t3-pill-back-list"] === "true" || n.props?.["data-t3-pill-adr-back"] === "true",
        );
        assert.ok(backBtn, `${c.tab}: detail view must render back button`);
        backBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
        const listAfter = render();
        const rowAfter = findOne(listAfter, c.rowPred);
        assert.ok(rowAfter, `${c.tab}: row must still render after opening`);
        assert.equal(findOne(rowAfter, (n) => n.props?.["data-t3-pill-unread-dot"] === c.tab), null, `${c.tab}: dot must clear after opening`);
      } else {
        assert.equal(dot, null, `${c.tab}: dot must stay cleared when persisted as seen`);
      }
    }
  };

  // First visit: all 4 unread, opening each clears dot and persists in localStorage
  checkBuckets(makeItems(1), true);
  const persisted = JSON.parse(backing.get("t3.infinity.attention.seen") ?? "{}");
  assert.equal(persisted["question:moq-84q-rft"], "2026-12-31T10:01:00Z");
  assert.equal(persisted["question:moq-84q-q"], "2026-12-31T10:01:00Z");
  assert.equal(persisted["question:moq-84q-ap"], "2026-12-31T10:01:00Z");
  assert.equal(persisted["adr:adr-84q-1"], "1");

  // Remount with same revisions: stays seen
  checkBuckets(makeItems(1), false);

  // Remount with new revisions: re-marks all 4 unread
  checkBuckets(makeItems(2), true);
});

test("mo-84q815: two mounted pills sharing storage both clear unread dot when opening the same item", (t) => {
  const backing = new Map();
  const prevWindow = globalThis.window;
  const mockLocalStorage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
  };
  globalThis.window = prevWindow
    ? Object.assign(Object.create(prevWindow), { localStorage: mockLocalStorage })
    : { localStorage: mockLocalStorage };
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const sharedQuestion = {
    id: "moq-84q-split",
    status: "open",
    kind: "question",
    project: "DynacomSolutions/alpha",
    thread_id: "thr-split",
    title: "Split pane seen dot",
    updated_at: "2026-12-31T11:00:00Z",
    prompts: [{ id: "p1", prompt: "Choose", options: [{ id: "a", label: "A" }] }],
  };

  const mountPill = () => {
    const host = makeStatefulReact();
    t.after(() => host.cleanup());
    const client = {
      async listQuestions() { return { questions: [sharedQuestion] }; },
      async listIssues() { return { issues: [] }; },
      async listAdrs() { return { adrs: [] }; },
      async getProjectIcons() { return {}; },
    };
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        apiClient: client,
        momentoOrigin: "https://example.test",
        allowedIconOrigins: ["https://example.test"],
        disableLiveUpdates: true,
        context: {
          environmentId: "hq0",
          threadId: "thr-split",
          chatKey: "hq0:thr-split",
          scope: "inbox",
        },
        initialQuestions: [sharedQuestion],
        initialAdrs: [],
        initialExpanded: false,
      });
      host.flush();
      return tree;
    };
    const openInputTab = () => {
      const tree = render();
      const btn = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
      assert.ok(btn, "expected input tab button");
      btn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
      return render();
    };
    return { render, openInputTab };
  };

  // Mount both pills before either opens the item so both start with empty local state
  const pillA = mountPill();
  const pillB = mountPill();
  const rowPred = (n) => n.props?.["data-t3-pill-question-row"] === sharedQuestion.id;

  const listA1 = pillA.openInputTab();
  const listB1 = pillB.openInputTab();
  const rowA1 = findOne(listA1, rowPred);
  const rowB1 = findOne(listB1, rowPred);
  assert.ok(rowA1 && rowB1, "both pills should render the question row");
  assert.ok(findOne(rowA1, (n) => n.props?.["data-t3-pill-unread-dot"] === "input"), "pill A starts unread");
  assert.ok(findOne(rowB1, (n) => n.props?.["data-t3-pill-unread-dot"] === "input"), "pill B starts unread");
  assert.match(rowB1.props.className, /\bis-unread\b/, "pill B starts with is-unread class");

  // Open in pill A (writes rev to shared localStorage)
  rowA1.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
  const detailA = pillA.render();
  const backA = findOne(detailA, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(backA, "pill A should open detail");
  backA.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
  const rowA2 = findOne(pillA.render(), rowPred);
  assert.equal(findOne(rowA2, (n) => n.props?.["data-t3-pill-unread-dot"] === "input"), null, "pill A dot cleared");
  assert.match(rowA2.props.className, /\bis-read\b/, "pill A has is-read class");

  // Now open the same item in pill B (localStorage already has rev, pill B's prev state does not)
  rowB1.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
  const detailB = pillB.render();
  const backB = findOne(detailB, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(backB, "pill B should open detail");
  backB.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
  const rowB2 = findOne(pillB.render(), rowPred);
  assert.equal(findOne(rowB2, (n) => n.props?.["data-t3-pill-unread-dot"] === "input"), null, "pill B dot must clear even when storage already has rev");
  assert.equal(rowB2.props?.["data-t3-pill-row-unread"], undefined, "pill B unread attribute must clear");
  assert.doesNotMatch(rowB2.props.className, /\bis-unread\b/, "pill B must drop is-unread class");
  assert.match(rowB2.props.className, /\bis-read\b/, "pill B must gain is-read class");
});

test("mo-84q815: Desktop deep-link openPillItem marks question and host approval rows seen", (t) => {
  const backing = new Map();
  const prevWindow = globalThis.window;
  const mockLocalStorage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
  };
  globalThis.window = prevWindow
    ? Object.assign(Object.create(prevWindow), { localStorage: mockLocalStorage })
    : { localStorage: mockLocalStorage };
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  const question = {
    id: "moq-84q-deeplink",
    status: "open",
    kind: "question",
    project: "DynacomSolutions/alpha",
    thread_id: "thr-dl",
    chat_key: "hq0:thr-dl",
    thread_key: "hq0:thr-dl",
    title: "Deep link question",
    updated_at: "2026-12-31T12:00:00Z",
    prompts: [{ id: "p1", prompt: "Pick", options: [{ id: "ok", label: "OK" }] }],
  };
  const hostApproval = {
    requestId: "req-84q-host",
    requestKind: "command",
    threadId: "thr-dl",
    environmentId: "hq0",
    chatKey: "hq0:thr-dl",
    projectKey: "DynacomSolutions/alpha",
    title: "Approve host command",
    command: "ls -la",
    createdAt: "2026-12-31T12:01:00Z",
    canRespond: true,
  };

  const host = makeStatefulReact();
  t.after(() => host.cleanup());
  const hostApprovalsStore = {
    subscribeApprovals() { return () => {}; },
    getApprovalsForScope() { return [hostApproval]; },
    getApprovalsForChat() { return [hostApproval]; },
    setFrameStatus() {},
    removeFrame() {},
  };
  const client = {
    async listQuestions() { return { questions: [question] }; },
    async listIssues() { return { issues: [] }; },
    async listAdrs() { return { adrs: [] }; },
    async getProjectIcons() { return {}; },
  };
  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      apiClient: client,
      hostApprovalsStore,
      momentoOrigin: "https://example.test",
      allowedIconOrigins: ["https://example.test"],
      disableLiveUpdates: true,
      context: {
        environmentId: "hq0",
        threadId: "thr-dl",
        chatKey: "hq0:thr-dl",
        scope: "inbox",
      },
      initialQuestions: [question],
      initialAdrs: [],
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  // Initial mount so openPillItem listener is registered
  render();

  // Deep-link to question marks it seen
  requestOpenPillItem({
    kind: "question",
    id: question.id,
    chatKey: "hq0:thr-dl",
  });
  let tree = render();
  const qBack = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(qBack, "question deep-link should open detail view");
  qBack.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
  tree = render();
  const qRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === question.id);
  assert.ok(qRow, "question row should render after back");
  assert.equal(findOne(qRow, (n) => n.props?.["data-t3-pill-unread-dot"] === "input"), null, "question dot must clear after deep-link open");
  assert.match(qRow.props.className, /\bis-read\b/, "question row must be marked is-read");

  // Deep-link to host approval marks it seen
  requestOpenPillItem({
    kind: "approval",
    id: hostApproval.requestId,
    chatKey: "hq0:thr-dl",
  });
  tree = render();
  const apBack = findOne(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true");
  assert.ok(apBack, "host approval deep-link should open detail view");
  apBack.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
  tree = render();
  const apRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-id"] === hostApproval.requestId);
  assert.ok(apRow, "host approval row should render after back");
  assert.equal(findOne(apRow, (n) => n.props?.["data-t3-pill-unread-dot"] === "approval"), null, "host approval dot must clear after deep-link open");
  assert.match(apRow.props.className, /\bis-read\b/, "host approval row must be marked is-read");

  const persisted = JSON.parse(backing.get("t3.infinity.attention.seen") ?? "{}");
  assert.equal(persisted["question:moq-84q-deeplink"], "2026-12-31T12:00:00Z");
  assert.equal(persisted["host:req-84q-host"], "2026-12-31T12:01:00Z");
});
