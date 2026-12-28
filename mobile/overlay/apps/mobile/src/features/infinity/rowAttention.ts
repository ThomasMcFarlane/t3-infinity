import type { Question } from "./momento-api-client.mjs";

export type RowAttentionState = "none" | "input" | "approval" | "both";

export type RowAttentionDeps = {
  readonly extractThreadIdFromLink: (link: string) => string | null;
  readonly hasConflictingQuestionEnvs: (question: Question) => boolean;
  readonly isApprovalQuestion: (question: Question) => boolean;
  readonly isQuestionExpired: (question: Question, now?: number) => boolean;
  readonly parseThreadRef: (
    value?: string,
    env?: string,
  ) => { env: string | null; bare: string } | null;
  readonly parseT3ThreadHref: (href: string) => {
    ok: boolean;
    environmentId?: string;
    threadId?: string;
  } | null;
};

export type RowAttentionCounts = {
  readonly input: number;
  readonly approval: number;
  readonly childInput: number;
  readonly childApproval: number;
};

export type RowAttentionSummary = {
  readonly kind: RowAttentionState;
  readonly inputCount: number;
  readonly approvalCount: number;
  readonly totalInput: number;
  readonly totalApproval: number;
  readonly fromChild: boolean;
};

export type ThreadAttentionCandidate = {
  readonly environmentId: string;
  readonly id: string;
  readonly lineage?: { readonly parentThreadId?: string | null } | null;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string } | null;
};

export type ThreadAttentionIndex = {
  readonly byExactKey: ReadonlyMap<string, RowAttentionCounts>;
  readonly byBareId: ReadonlyMap<string, RowAttentionCounts>;
};

export const EMPTY_ROW_ATTENTION: RowAttentionSummary = Object.freeze({
  kind: "none",
  inputCount: 0,
  approvalCount: 0,
  totalInput: 0,
  totalApproval: 0,
  fromChild: false,
});

export const EMPTY_ATTENTION_INDEX: ThreadAttentionIndex = Object.freeze({
  byExactKey: new Map<string, RowAttentionCounts>(),
  byBareId: new Map<string, RowAttentionCounts>(),
});

export function classifyRowAttention(counts: {
  readonly totalInput: number;
  readonly totalApproval: number;
}): RowAttentionState {
  const hasInput = counts.totalInput > 0;
  const hasApproval = counts.totalApproval > 0;
  if (hasInput && hasApproval) return "both";
  if (hasApproval) return "approval";
  if (hasInput) return "input";
  return "none";
}

function collectQuestionThreadRefs(
  question: Question,
  deps: RowAttentionDeps,
): Array<{ env: string | null; bare: string }> {
  const refs: Array<{ env: string | null; bare: string }> = [];
  const seen = new Set<string>();
  const add = (env: string | null, bare: string) => {
    if (!bare) return;
    const key = `${env ?? "*"}:${bare}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ env, bare });
  };
  const fallbackEnv = question.environment_id ?? null;
  const link = question.thread_link ?? question.leaseThreadLink ?? question.lease?.t3_thread_link;
  if (link) {
    const parsedLink = deps.parseT3ThreadHref(link);
    if (parsedLink?.ok && parsedLink.threadId) {
      add(parsedLink.environmentId ?? null, parsedLink.threadId);
    } else {
      const extracted = deps.extractThreadIdFromLink(link);
      const parsed = deps.parseThreadRef(extracted ?? link, fallbackEnv ?? undefined);
      if (parsed?.bare) add(parsed.env, parsed.bare);
    }
  }
  const chatKey = question.host_context?.chat_key;
  if (chatKey) {
    const parsed = deps.parseThreadRef(chatKey, fallbackEnv ?? undefined);
    if (parsed?.bare) add(parsed.env, parsed.bare);
  }
  if (question.thread_key) {
    const parsed = deps.parseThreadRef(question.thread_key, fallbackEnv ?? undefined);
    if (parsed?.bare) add(parsed.env, parsed.bare);
  }
  return refs;
}

function addCount(
  map: Map<string, { input: number; approval: number; childInput: number; childApproval: number }>,
  key: string,
  approval: boolean,
  isChild: boolean,
) {
  let entry = map.get(key);
  if (!entry) {
    entry = { input: 0, approval: 0, childInput: 0, childApproval: 0 };
    map.set(key, entry);
  }
  if (isChild) {
    if (approval) entry.childApproval++;
    else entry.childInput++;
  } else if (approval) {
    entry.approval++;
  } else {
    entry.input++;
  }
}

/**
 * Index live Momento questions by canonical `env:threadId` (and bare `threadId` when unambiguous).
 * When `threads` are supplied, direct child question counts roll up to parent/delegating threads.
 */
export function buildThreadAttentionIndex(
  questions: ReadonlyArray<Question>,
  deps: RowAttentionDeps,
  threads?: ReadonlyArray<ThreadAttentionCandidate>,
  now = Date.now(),
): ThreadAttentionIndex {
  const byExactKey = new Map<
    string,
    { input: number; approval: number; childInput: number; childApproval: number }
  >();
  const byBareId = new Map<
    string,
    { input: number; approval: number; childInput: number; childApproval: number }
  >();

  const parentByKey = new Map<string, Array<{ env: string; bare: string }>>();
  const envByBareId = new Map<string, string | null>();
  if (threads) {
    for (const thread of threads) {
      const childEnv = String(thread.environmentId);
      const childId = String(thread.id);
      const existingEnv = envByBareId.get(childId);
      if (existingEnv === undefined) envByBareId.set(childId, childEnv);
      else if (existingEnv !== childEnv) envByBareId.set(childId, null);

      const childKey = `${childEnv}:${childId}`;
      const parents: Array<{ env: string; bare: string }> = [];
      if (thread.lineage?.parentThreadId) {
        parents.push({ env: childEnv, bare: String(thread.lineage.parentThreadId) });
      }
      if (thread.delegatedFrom?.threadId) {
        const delegatedEnv = String(thread.delegatedFrom.environmentId);
        const delegatedId = String(thread.delegatedFrom.threadId);
        if (!parents.some((p) => p.env === delegatedEnv && p.bare === delegatedId)) {
          parents.push({ env: delegatedEnv, bare: delegatedId });
        }
      }
      if (parents.length > 0) parentByKey.set(childKey, parents);
    }
  }

  for (const question of questions) {
    if ((question.status && question.status !== "open") || deps.isQuestionExpired(question, now)) {
      continue;
    }
    if (deps.hasConflictingQuestionEnvs(question)) continue;
    const refs = collectQuestionThreadRefs(question, deps);
    if (!refs.length) continue;

    const approval = deps.isApprovalQuestion(question);
    const seenExact = new Set<string>();
    const seenBare = new Set<string>();
    const seenParents = new Set<string>();

    const rollUpParents = (startExactKey: string) => {
      const visited = new Set<string>([startExactKey]);
      const queue: Array<{ env: string; bare: string }> = [
        ...(parentByKey.get(startExactKey) ?? []),
      ];
      while (queue.length > 0) {
        const parent = queue.shift()!;
        const pKey = `${parent.env}:${parent.bare}`;
        if (visited.has(pKey) || seenParents.has(pKey)) continue;
        visited.add(pKey);
        seenParents.add(pKey);
        addCount(byExactKey, pKey, approval, true);
        const nextParents = parentByKey.get(pKey);
        if (nextParents) queue.push(...nextParents);
      }
    };

    for (const ref of refs) {
      if (ref.env) {
        const exactKey = `${ref.env}:${ref.bare}`;
        if (!seenExact.has(exactKey)) {
          seenExact.add(exactKey);
          addCount(byExactKey, exactKey, approval, false);
        }
        rollUpParents(exactKey);
      } else {
        const uniqueEnv = threads ? envByBareId.get(ref.bare) : undefined;
        if (uniqueEnv) {
          const exactKey = `${uniqueEnv}:${ref.bare}`;
          if (!seenExact.has(exactKey)) {
            seenExact.add(exactKey);
            addCount(byExactKey, exactKey, approval, false);
          }
          rollUpParents(exactKey);
        } else if (uniqueEnv === undefined && !seenBare.has(ref.bare)) {
          seenBare.add(ref.bare);
          addCount(byBareId, ref.bare, approval, false);
        }
      }
    }
  }

  return { byExactKey, byBareId };
}

export function resolveThreadRowAttention(
  index: ThreadAttentionIndex,
  environmentId: string,
  threadId: string,
): RowAttentionSummary {
  const exact = index.byExactKey.get(`${environmentId}:${threadId}`);
  const bare = index.byBareId.get(threadId);
  const inputCount = (exact?.input ?? 0) + (bare?.input ?? 0);
  const approvalCount = (exact?.approval ?? 0) + (bare?.approval ?? 0);
  const childInput = (exact?.childInput ?? 0) + (bare?.childInput ?? 0);
  const childApproval = (exact?.childApproval ?? 0) + (bare?.childApproval ?? 0);
  const totalInput = inputCount + childInput;
  const totalApproval = approvalCount + childApproval;
  const kind = classifyRowAttention({ totalInput, totalApproval });
  if (kind === "none") return EMPTY_ROW_ATTENTION;
  return {
    kind,
    inputCount,
    approvalCount,
    totalInput,
    totalApproval,
    fromChild: inputCount === 0 && approvalCount === 0 && (childInput > 0 || childApproval > 0),
  };
}

export function buildThreadAttentionMap(
  questions: ReadonlyArray<Question>,
  threads: ReadonlyArray<ThreadAttentionCandidate>,
  deps: RowAttentionDeps,
  now = Date.now(),
): ReadonlyMap<string, RowAttentionSummary> {
  if (!questions.length || !threads.length) return new Map();
  const index = buildThreadAttentionIndex(questions, deps, threads, now);
  const map = new Map<string, RowAttentionSummary>();
  for (const thread of threads) {
    const key = `${thread.environmentId}:${thread.id}`;
    const summary = resolveThreadRowAttention(index, thread.environmentId, thread.id);
    if (summary.kind !== "none") map.set(key, summary);
  }
  return map;
}

export function formatRowAttentionLabel(attention: RowAttentionSummary): string {
  return [
    attention.totalApproval > 0
      ? `${attention.totalApproval} pending ${attention.totalApproval === 1 ? "approval" : "approvals"}`
      : null,
    attention.totalInput > 0
      ? `${attention.totalInput} pending ${attention.totalInput === 1 ? "question" : "questions"}`
      : null,
    attention.fromChild ? "from delegated child" : null,
  ]
    .filter(Boolean)
    .join(", ");
}
