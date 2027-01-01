import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  canSyncApprovalReasonDraftToServer,
  isApprovalQuestion,
  resolveApprovalOptions,
} from "../src/momento-api-client.mjs";
import { NativeBottomPill } from "../src/native-bottom-pill.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

test("mo-4ane10: canSyncApprovalReasonDraftToServer matches Momento backend rules", () => {
  // Structured approvals (pod_raise, gws_token, access, generic) -> Momento rejects PUT /draft with 400.
  assert.equal(
    canSyncApprovalReasonDraftToServer({
      id: "ap-pod-1",
      title: "Raise pod resources",
      approval: { action: "pod_raise", controls: [] },
    }),
    false,
  );
  assert.equal(
    canSyncApprovalReasonDraftToServer({
      id: "ap-gws-1",
      title: "Allow Gmail access",
      approval: { action: "gws_token", controls: [] },
    }),
    false,
  );
  assert.equal(
    canSyncApprovalReasonDraftToServer({
      id: "ap-access-1",
      title: "Access approval",
      approval: { action: "access", controls: [] },
    }),
    false,
  );

  // host_context.kind === "approval" -> Momento also rejects PUT /draft with 400.
  assert.equal(
    canSyncApprovalReasonDraftToServer({
      id: "ap-host-1",
      title: "Approve action?",
      host_context: { kind: "approval" },
      prompts: [
        {
          id: "decision",
          prompt: "Approve?",
          options: [
            { id: "allow", label: "Approve" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
    }),
    false,
  );

  // Unstructured explicit-verb option-based approval -> Momento accepts PUT /draft with free_text.
  const optionApproval = {
    id: "ap-opt-1",
    title: "Approve deployment to staging?",
    host_context: { kind: "permission" },
    prompts: [
      {
        id: "approval",
        prompt: "Approve deployment to staging?",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
  };
  assert.equal(isApprovalQuestion(optionApproval), true);
  assert.equal(canSyncApprovalReasonDraftToServer(optionApproval), true);
  assert.equal(resolveApprovalOptions(optionApproval)?.promptId, "approval");

  // Regular question without unambiguous approval options -> false.
  assert.equal(
    canSyncApprovalReasonDraftToServer({
      id: "q-reg-1",
      title: "Which colour?",
      prompts: [
        {
          id: "p1",
          prompt: "Pick a colour",
          options: [
            { id: "red", label: "Red" },
            { id: "blue", label: "Blue" },
          ],
        },
      ],
    }),
    false,
  );

  // Malformed / null inputs -> false.
  assert.equal(canSyncApprovalReasonDraftToServer(null), false);
  assert.equal(canSyncApprovalReasonDraftToServer(undefined), false);
  assert.equal(canSyncApprovalReasonDraftToServer({}), false);
});

test("mo-4ane10: Desktop native-bottom-pill persists, restores, syncs, and clears approval note drafts", () => {
  const src = readFileSync(join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");

  // Imports shared guard helper.
  assert.ok(src.includes("canSyncApprovalReasonDraftToServer"), "must import canSyncApprovalReasonDraftToServer");

  // Dedicated local storage helpers reusing getDraftFallbackStorage().
  for (const needle of [
    'const LOCAL_APPROVAL_REASON_STORAGE_PREFIX = "t3.pill.approvalReason.v1:";',
    "function makeLocalApprovalReasonKey(questionId)",
    "function writeLocalApprovalReasonDraft(questionId, reason, savedAtMs = Date.now(), { cleared = false } = {})",
    "function readLocalApprovalReasonDraft(questionId)",
    "function clearLocalApprovalReasonDraft(questionId)",
    "function pruneLocalApprovalReasonDrafts({",
  ]) {
    assert.ok(src.includes(needle), `native-bottom-pill.mjs missing ${needle}`);
  }

  // Clearing text back to empty/whitespace clears local storage cleanly for non-synced approvals.
  assert.ok(
    src.includes("if (!cleared && !text.trim()) {\n    clearLocalApprovalReasonDraft(questionId);"),
    "writeLocalApprovalReasonDraft must clear storage when note is empty/whitespace and not a tombstone",
  );

  // Debounced server draft sync uses Momento's exact payload shape (or null when cleared) and only for eligible questions.
  assert.ok(
    src.includes("const scheduleApprovalReasonServerDraftSave = useCallback("),
    "must define scheduleApprovalReasonServerDraftSave",
  );
  assert.ok(
    src.includes("const sendApprovalReasonServerDraft = useCallback("),
    "must define sendApprovalReasonServerDraft",
  );
  assert.ok(
    src.includes("const flushPendingApprovalReasonDrafts = useCallback("),
    "must define flushPendingApprovalReasonDrafts for unmount flush",
  );
  assert.ok(
    src.includes("flushPendingApprovalReasonDrafts({ keepalive: true });"),
    "unmount cleanup must flush pending approval reason drafts instead of cancelling without sending",
  );
  assert.ok(
    src.includes("if (!question?.id || !promptId || !canSyncApprovalReasonDraftToServer(question)) return;"),
    "server draft sync must guard against structured and host_context approval questions",
  );
  assert.ok(
    src.includes("? { selected_option_ids: [], selected_labels: [], free_text: trimmed }"),
    "server draft payload must include selected_option_ids, selected_labels, and free_text",
  );
  assert.ok(
    src.includes(": null,"),
    "empty note must send null to delete the prompt draft on Momento",
  );

  // Clears draft on submit, dismiss, discardResolvedQuestion, live SSE resolved events, and cross-pill sync.
  for (const needle of [
    "clearApprovalReasonDraft(question.id);",
    "clearApprovalReasonDraft(qId);",
    "clearApprovalReasonDraft(event.questionId);",
  ]) {
    assert.ok(src.includes(needle), `native-bottom-pill.mjs missing ${needle}`);
  }
  const clearCalls = src.match(/clearApprovalReasonDraft\(question\.id\)/g) ?? [];
  assert.ok(
    clearCalls.length >= 3,
    `expected clearApprovalReasonDraft(question.id) in submit, dismiss, and discardResolvedQuestion (found ${clearCalls.length})`,
  );

  // Retries transient/500 errors and preserves cleared tombstone until server confirms.
  assert.ok(
    src.includes("approvalReasonRetryTimersRef.current.set(question.id, retryId);"),
    "must retry failed server draft saves with backoff",
  );
  assert.ok(
    src.includes("writeLocalApprovalReasonDraft(question.id, \"\", nowMs, { cleared: true });"),
    "clearing a server-synced note must store a cleared tombstone until server confirmation",
  );
  assert.ok(
    src.includes("if (fb?.cleared === true) {"),
    "mergeServerDraftsIntoState must honour cleared tombstones so stale server text does not resurrect",
  );

  // Input wires onChange, onFocus, and onBlur cleanly.
  assert.ok(src.includes("updateApprovalReasonDraft(q, val);"), "input onChange must call updateApprovalReasonDraft");
  assert.ok(src.includes("activeFocusedApprovalIdRef.current = q.id;"), "input onFocus must track focused approval ID");
});

test("mo-4ane10: Desktop approval note draft storage works end-to-end with stubbed storage", () => {
  const src = readFileSync(join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  const start = src.indexOf('const LOCAL_APPROVAL_REASON_STORAGE_PREFIX = "t3.pill.approvalReason.v1:";');
  const end = src.indexOf("export const PILL_TABS =", start);
  assert.ok(start > 0 && end > start, "must locate approval reason storage helpers");
  const helperBlock = src.slice(start, end);

  const backing = new Map();
  const fakeStorage = {
    get length() { return backing.size; },
    key: (i) => Array.from(backing.keys())[i] ?? null,
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
  };
  const fn = new Function(
    "getDraftFallbackStorage",
    `${helperBlock}\nreturn { writeLocalApprovalReasonDraft, readLocalApprovalReasonDraft, clearLocalApprovalReasonDraft, pruneLocalApprovalReasonDrafts, makeLocalApprovalReasonKey };`,
  );
  const {
    writeLocalApprovalReasonDraft,
    readLocalApprovalReasonDraft,
    clearLocalApprovalReasonDraft,
    pruneLocalApprovalReasonDrafts,
    makeLocalApprovalReasonKey,
  } = fn(() => fakeStorage);

  // Initially empty.
  assert.equal(readLocalApprovalReasonDraft("ap-1"), null);

  // Persist note and restore.
  assert.equal(writeLocalApprovalReasonDraft("ap-1", "Need more RAM for rustc", 12345), true);
  assert.deepEqual(readLocalApprovalReasonDraft("ap-1"), {
    savedAtMs: 12345,
    reason: "Need more RAM for rustc",
    cleared: false,
  });
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-1")), true);

  // Switch to another approval card: independent keys.
  assert.equal(writeLocalApprovalReasonDraft("ap-2", "Temporary Gmail read", 12350), true);
  assert.equal(readLocalApprovalReasonDraft("ap-1")?.reason, "Need more RAM for rustc");
  assert.equal(readLocalApprovalReasonDraft("ap-2")?.reason, "Temporary Gmail read");

  // Cleared tombstone persists until server confirms deletion.
  assert.equal(writeLocalApprovalReasonDraft("ap-1", "", 12360, { cleared: true }), true);
  assert.deepEqual(readLocalApprovalReasonDraft("ap-1"), {
    savedAtMs: 12360,
    reason: "",
    cleared: true,
  });

  // Clearing non-tombstone to empty or whitespace deletes stored draft cleanly.
  assert.equal(writeLocalApprovalReasonDraft("ap-1", "   "), false);
  assert.equal(readLocalApprovalReasonDraft("ap-1"), null);
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-1")), false);

  // Clear on submit/dismiss deletes draft cleanly.
  clearLocalApprovalReasonDraft("ap-2");
  assert.equal(readLocalApprovalReasonDraft("ap-2"), null);
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-2")), false);

  // Prune removes entries absent from authoritative open set, expired by TTL, or exceeding maxEntries.
  writeLocalApprovalReasonDraft("ap-open", "keep me", 1000);
  writeLocalApprovalReasonDraft("ap-gone", "resolved while closed", 1000);
  writeLocalApprovalReasonDraft("ap-old", "too old", 10);
  backing.set(makeLocalApprovalReasonKey("ap-bad"), "{invalid json");
  const removed = pruneLocalApprovalReasonDrafts({
    activeIds: new Set(["ap-open", "ap-old"]),
    nowMs: 1200,
    maxAgeMs: 500,
    maxEntries: 10,
  });
  assert.equal(removed, 3);
  assert.equal(readLocalApprovalReasonDraft("ap-open")?.reason, "keep me");
  assert.equal(readLocalApprovalReasonDraft("ap-gone"), null);
  assert.equal(readLocalApprovalReasonDraft("ap-old"), null);
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-bad")), false);

  // maxEntries cap keeps the newest entries (ap-open at 1000 and ap-c3 at 300).
  writeLocalApprovalReasonDraft("ap-c1", "oldest", 100);
  writeLocalApprovalReasonDraft("ap-c2", "middle", 200);
  writeLocalApprovalReasonDraft("ap-c3", "newest", 300);
  const evicted = pruneLocalApprovalReasonDrafts({
    nowMs: 1200,
    maxAgeMs: 10_000,
    maxEntries: 2,
  });
  assert.equal(evicted, 2);
  assert.equal(readLocalApprovalReasonDraft("ap-c1"), null);
  assert.equal(readLocalApprovalReasonDraft("ap-c2"), null);
  assert.equal(readLocalApprovalReasonDraft("ap-c3")?.reason, "newest");
  assert.equal(readLocalApprovalReasonDraft("ap-open")?.reason, "keep me");
});

test("mo-4ane10: Desktop approval note clear flushes on unmount, retries 500, and lets server win after sync", async () => {
  const src = readFileSync(join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  // Verify the hook's flush/retry/clear mechanics exist cleanly inside NativeBottomPill.
  assert.ok(src.includes("approvalReasonRetryAttemptsRef.current.set(question.id, attempts + 1);"));
  assert.ok(src.includes("const baseDelayMs = Math.min(4000, 500 * (2 ** attempts));"));
  assert.ok(src.includes("sendApprovalReasonServerDraft(meta.question, meta.promptId, latestText, { keepalive });"));
  assert.ok(
    src.includes("const localApprovalDraft = readLocalApprovalReasonDraft(q.id);"),
    "initial render must respect cleared tombstone",
  );
  assert.ok(
    src.includes("(localApprovalDraft?.cleared ? \"\" : (localApprovalDraft?.reason ?? \"\"))"),
    "initial render must return empty string when cleared tombstone is present",
  );
  // On server save success, local copy is cleared so server state wins on reopen / cross-device update.
  const successIdx = src.indexOf("// Once the server confirms the save (or clear), remove the local copy");
  assert.ok(successIdx > 0, "must remove local copy once server save succeeds");
  assert.ok(
    src.slice(successIdx, successIdx + 240).includes("clearLocalApprovalReasonDraft(question.id);"),
    "server save success handler must call clearLocalApprovalReasonDraft(question.id)",
  );
});

function makeMemoisedStatefulReact() {
  const slots = [];
  const memos = [];
  const effects = [];
  let idx = 0;
  let memoIdx = 0;
  let effectIdx = 0;

  const sameDeps = (a, b) => (
    Array.isArray(a)
    && Array.isArray(b)
    && a.length === b.length
    && a.every((v, i) => Object.is(v, b[i]))
  );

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
    useMemo(fn, deps) {
      const i = memoIdx++;
      const prev = memos[i];
      if (prev && sameDeps(prev.deps, deps)) return prev.value;
      const value = fn();
      memos[i] = { deps, value };
      return value;
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      if (!prev || !sameDeps(prev.deps, deps)) {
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
      memoIdx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const eff of effects) {
        if (!eff?.dirty) continue;
        eff.dirty = false;
        if (typeof eff.cleanup === "function") eff.cleanup();
        eff.cleanup = eff.fn() ?? null;
      }
    },
    unmount() {
      for (const eff of effects) {
        if (typeof eff?.cleanup === "function") eff.cleanup();
        if (eff) eff.cleanup = null;
      }
    },
  };
}

function testJsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

function findNode(root, predicate) {
  if (!root || typeof root !== "object") return null;
  if (predicate(root)) return root;
  const children = root.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
  } else if (children && typeof children === "object") {
    return findNode(children, predicate);
  }
  return null;
}

async function runDesktopStaleGetRace({ nextValue, expectedNote }) {
  const questionId = `ap-race-${nextValue ? "edit" : "clear"}`;
  const baseQuestion = {
    id: questionId,
    title: "Approve deploy?",
    status: "open",
    thread_id: "t-race",
    host_context: { kind: "permission" },
    prompts: [
      {
        id: "approval",
        prompt: "Approve deploy?",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
  };

  let listCall = 0;
  let resolveStalledGet = null;
  const savedCalls = [];
  const answeredCalls = [];
  let sseOnRefresh = null;

  const fakeClient = {
    async listQuestionsForThread() {
      listCall += 1;
      const snapshot = [{
        ...baseQuestion,
        draft_answers: {
          approval: { selected_option_ids: [], selected_labels: [], free_text: "old note" },
        },
      }];
      if (listCall === 1) return snapshot;
      // Second GET stalls while the user edits/clears and the PUT confirms.
      return new Promise((resolve) => {
        resolveStalledGet = () => resolve(snapshot);
      });
    },
    async listIssues() { return []; },
    async saveQuestionDraft(id, draftAnswers, opts) {
      savedCalls.push({ id, draftAnswers, opts });
      return {
        ...baseQuestion,
        draft_answers: draftAnswers,
      };
    },
    async answerQuestion(id, body) {
      answeredCalls.push({ id, body });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
    startLiveUpdates({ onRefresh }) {
      sseOnRefresh = onRefresh;
      return () => {};
    },
  };

  const context = { chatKey: "hq0:t-race", threadId: "t-race", environmentId: "hq0", scope: "thread" };
  const host = makeMemoisedStatefulReact();
  const render = () => {
    host.reset();
    const out = NativeBottomPill({
      React: host.React,
      jsx: testJsx,
      momentoOrigin: "https://momento.example",
      apiClient: fakeClient,
      widgetId: `native-pill-race-${nextValue ? "edit" : "clear"}`,
      context,
      initialExpanded: true,
      initialTab: "approvals",
    });
    host.flush();
    return out;
  };

  // Initial load hydrates "old note".
  render();
  await new Promise((r) => setTimeout(r, 20));
  let tree = render();
  const row = findNode(tree, (n) => n.props?.["data-t3-pill-approval-id"] === questionId);
  if (row) {
    row.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
  }
  let input = findNode(tree, (n) => (n.type === "input" || n.type === "textarea") && n.props?.["data-t3-approval-reason"] === questionId);
  assert.ok(input, "approval reason input rendered");
  assert.equal(input.props.value, "old note", "initial GET hydrates old note");

  // Trigger a second list GET that stalls with the old server snapshot.
  assert.equal(typeof sseOnRefresh, "function", "SSE onRefresh listener registered");
  sseOnRefresh();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(typeof resolveStalledGet === "function", "stalled list GET must have started");

  // While the GET is in flight, user edits (or clears) the approval note and blurs so the save confirms.
  tree = render();
  input = findNode(tree, (n) => (n.type === "input" || n.type === "textarea") && n.props?.["data-t3-approval-reason"] === questionId);
  input.props.onFocus();
  input.props.onChange({ target: { value: nextValue } });
  input.props.onBlur();

  // Wait for debounce (default 400ms) + confirmed save.
  await new Promise((r) => setTimeout(r, 460));
  assert.equal(savedCalls.length, 1, "saveQuestionDraft must have been called once");
  assert.equal(savedCalls[0].id, questionId);
  assert.deepEqual(
    savedCalls[0].draftAnswers,
    nextValue
      ? { approval: { selected_option_ids: [], selected_labels: [], free_text: nextValue } }
      : { approval: null },
  );

  // Now the stalled older GET returns with "old note".
  resolveStalledGet();
  await new Promise((r) => setTimeout(r, 30));

  tree = render();
  input = findNode(tree, (n) => (n.type === "input" || n.type === "textarea") && n.props?.["data-t3-approval-reason"] === questionId);
  assert.ok(input, "approval reason input still rendered after stale GET");
  assert.equal(input.props.value, expectedNote, "stale GET must not overwrite confirmed edit or clear");

  // Approve must submit the confirmed note (or empty).
  const approveBtn = findNode(tree, (n) => n.type === "button" && n.props?.["data-t3-momento-decision"] === "approved");
  assert.ok(approveBtn, "Approve button rendered");
  approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(answeredCalls.length, 1, "Approve must call answerQuestion");
  const submittedReason = answeredCalls[0].body?.reason ?? answeredCalls[0].body?.free_text ?? answeredCalls[0].body?.answers?.approval?.free_text ?? "";
  assert.equal(submittedReason, expectedNote, "Approve must submit confirmed note, not stale GET text");

  host.unmount();
}

test("mo-4ane10: Desktop stale list GET does not overwrite confirmed approval note edit", async () => {
  await runDesktopStaleGetRace({ nextValue: "new note", expectedNote: "new note" });
});

test("mo-4ane10: Desktop stale list GET does not overwrite confirmed approval note clear", async () => {
  await runDesktopStaleGetRace({ nextValue: "", expectedNote: "" });
});
