import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const infinityDir = join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-4ane10: Android QuestionDetail persists, restores, syncs, and clears approval note drafts", () => {
  const src = readFileSync(join(infinityDir, "QuestionDetail.tsx"), "utf8");
  const dts = readFileSync(join(infinityDir, "momento-api-client.d.mts"), "utf8");

  // Type declarations stay in sync with src/momento-api-client.mjs.
  assert.ok(
    dts.includes("export function canSyncApprovalReasonDraftToServer(question: Question): boolean;"),
    "momento-api-client.d.mts must declare canSyncApprovalReasonDraftToServer",
  );
  assert.ok(
    dts.includes("draft_answers?:"),
    "momento-api-client.d.mts must declare draft_answers on Question",
  );

  // Imports expo-sqlite/kv-store and shared guard helper.
  assert.ok(
    src.includes('import Storage from "expo-sqlite/kv-store";'),
    "QuestionDetail.tsx must import Storage from expo-sqlite/kv-store",
  );
  assert.ok(
    src.includes("canSyncApprovalReasonDraftToServer"),
    "QuestionDetail.tsx must import canSyncApprovalReasonDraftToServer",
  );

  // Dedicated persistence helpers matching existing module-level caches.
  for (const needle of [
    'const approvalReasonDraftKeyPrefix = "infinity.approvalReasonDraft.v1:";',
    "const approvalReasonDrafts = new Map<string, string>();",
    "function readApprovalReasonDraft(question: Question): string",
    "function writeApprovalReasonDraft(questionId: string, text: string, canSync = false): void",
    "export function clearApprovalReasonDraft(questionId: string): void",
    "export function pruneApprovalReasonDrafts(",
    "function isAlreadyResolvedError(err: unknown): boolean",
  ]) {
    assert.ok(src.includes(needle), `QuestionDetail.tsx missing ${needle}`);
  }

  // Hydrates on mount/reopen for approval questions.
  assert.ok(
    src.includes("const [reason, setReason] = useState(() => (isApprovalQuestion(q) ? readApprovalReasonDraft(q) : \"\"));"),
    "reason state must hydrate from persisted draft for approval questions",
  );

  // Uses reasonRef.current on submit so rapid edits are never lost.
  assert.ok(
    src.includes("reason: reasonRef.current,"),
    "submit must send reasonRef.current in buildApprovalAnswerBody",
  );

  // Clears draft on submit/dismiss.
  assert.ok(
    src.includes("clearApprovalReasonDraft(q.id);"),
    "submit must clear approval reason draft on resolution",
  );

  // Clearing note back to empty keeps in-memory sentinel "" and removes kv-store entry so stale server text does not reappear.
  assert.ok(
    src.includes('approvalReasonDrafts.set(questionId, "");'),
    "clearing note must record empty string sentinel in memory cache",
  );
  assert.ok(
    src.includes("Storage.removeItemSync(approvalReasonDraftKeyPrefix + questionId);"),
    "clearing note must remove persisted kv-store entry",
  );

  // Syncs server draft only when eligible (never on structured/host_context approvals).
  assert.ok(
    src.includes("const canSync = canSyncApprovalReasonDraftToServer(q);"),
    "onChangeText must guard server draft sync with canSyncApprovalReasonDraftToServer",
  );
  assert.ok(
    src.includes("? { selected_option_ids: [], selected_labels: [], free_text: trimmed }"),
    "server draft payload must match Momento draft shape",
  );
  assert.ok(
    src.includes(": null;"),
    "clearing note must send null to delete prompt draft on Momento",
  );

  // Existing approval controls stay intact.
  for (const control of ["duration_select", "memory_slider", "cpu_slider", "grant_scope_select"]) {
    assert.ok(src.includes(control), `QuestionDetail.tsx must preserve ${control} control`);
  }

  // B1/B2: Clears on 409/already-answered, prunes removed/expired approvals from InfinityPill,
  // and exposes onOpenQuestionIds in inbox.ts.
  assert.ok(
    src.includes("if (isAlreadyResolvedError(e)) {"),
    "submit catch block must clear draft on 409 / already-answered errors",
  );
  const pillSrc = readFileSync(join(infinityDir, "InfinityPill.tsx"), "utf8");
  assert.ok(
    pillSrc.includes("pruneApprovalReasonDrafts(openIds);"),
    "InfinityPill.tsx must prune approval reason drafts when open questions sync",
  );
  const inboxSrc = readFileSync(join(infinityDir, "inbox.ts"), "utf8");
  assert.ok(
    inboxSrc.includes("options.onOpenQuestionIds?.(ids);"),
    "inbox.ts must invoke optional onOpenQuestionIds callback on authoritative sync",
  );
});
