import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  canSyncApprovalReasonDraftToServer,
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
    "function writeLocalApprovalReasonDraft(questionId, reason, savedAtMs = Date.now())",
    "function readLocalApprovalReasonDraft(questionId)",
    "function clearLocalApprovalReasonDraft(questionId)",
  ]) {
    assert.ok(src.includes(needle), `native-bottom-pill.mjs missing ${needle}`);
  }

  // Clearing text back to empty/whitespace clears local storage cleanly.
  assert.ok(
    src.includes("if (!text.trim()) {\n    clearLocalApprovalReasonDraft(questionId);"),
    "writeLocalApprovalReasonDraft must clear storage when note is empty/whitespace",
  );

  // Debounced server draft sync uses Momento's exact payload shape (or null when cleared) and only for eligible questions.
  assert.ok(
    src.includes("const scheduleApprovalReasonServerDraftSave = useCallback("),
    "must define scheduleApprovalReasonServerDraftSave",
  );
  assert.ok(
    src.includes("if (!question?.id || !canSyncApprovalReasonDraftToServer(question)) return;"),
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

  // Restores on initial render and during mergeServerDraftsIntoState without clobbering focused/dirty inputs.
  assert.ok(
    src.includes("readLocalApprovalReasonDraft(q.id)?.reason"),
    "input value must read local fallback on initial render",
  );
  assert.ok(
    src.includes("if (activeFocusedApprovalIdRef.current === question.id) continue;"),
    "hydration must not clobber actively focused approval note input",
  );
  assert.ok(
    src.includes("if (dirtyApprovalReasonIdsRef.current.has(question.id)) continue;"),
    "hydration must not clobber dirty approval note input",
  );

  // Clears draft on submit, dismiss, and discardResolvedQuestion.
  const clearCalls = src.match(/clearApprovalReasonDraft\(question\.id\)/g) ?? [];
  assert.ok(
    clearCalls.length >= 3,
    `expected clearApprovalReasonDraft(question.id) in submit, dismiss, and discardResolvedQuestion (found ${clearCalls.length})`,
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
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
  };
  const fn = new Function(
    "getDraftFallbackStorage",
    `${helperBlock}\nreturn { writeLocalApprovalReasonDraft, readLocalApprovalReasonDraft, clearLocalApprovalReasonDraft, makeLocalApprovalReasonKey };`,
  );
  const {
    writeLocalApprovalReasonDraft,
    readLocalApprovalReasonDraft,
    clearLocalApprovalReasonDraft,
    makeLocalApprovalReasonKey,
  } = fn(() => fakeStorage);

  // Initially empty.
  assert.equal(readLocalApprovalReasonDraft("ap-1"), null);

  // Persist note and restore.
  assert.equal(writeLocalApprovalReasonDraft("ap-1", "Need more RAM for rustc", 12345), true);
  assert.deepEqual(readLocalApprovalReasonDraft("ap-1"), {
    savedAtMs: 12345,
    reason: "Need more RAM for rustc",
  });
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-1")), true);

  // Switch to another approval card: independent keys.
  assert.equal(writeLocalApprovalReasonDraft("ap-2", "Temporary Gmail read", 12350), true);
  assert.equal(readLocalApprovalReasonDraft("ap-1")?.reason, "Need more RAM for rustc");
  assert.equal(readLocalApprovalReasonDraft("ap-2")?.reason, "Temporary Gmail read");

  // Clearing to empty or whitespace deletes stored draft cleanly.
  assert.equal(writeLocalApprovalReasonDraft("ap-1", "   "), false);
  assert.equal(readLocalApprovalReasonDraft("ap-1"), null);
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-1")), false);

  // Clear on submit/dismiss deletes draft cleanly.
  clearLocalApprovalReasonDraft("ap-2");
  assert.equal(readLocalApprovalReasonDraft("ap-2"), null);
  assert.equal(backing.has(makeLocalApprovalReasonKey("ap-2")), false);
});
