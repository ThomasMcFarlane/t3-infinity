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
