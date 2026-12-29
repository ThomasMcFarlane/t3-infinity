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
  readonly title?: string | null;
  readonly projectId?: string | null;
  readonly projectName?: string | null;
  readonly project?: {
    readonly id?: string | null;
    readonly name?: string | null;
    readonly title?: string | null;
  } | null;
  readonly settledOverride?: string | null;
  readonly settled?: boolean | null;
  readonly settledAt?: unknown;
  readonly archivedAt?: unknown;
  readonly source?: {
    readonly settledOverride?: string | null;
    readonly settled?: boolean | null;
    readonly settledAt?: unknown;
    readonly archivedAt?: unknown;
  } | null;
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

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normaliseProjectToken(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
  return cleaned || null;
}

function projectTokensFromString(raw: string | null | undefined): Set<string> {
  const tokens = new Set<string>();
  const norm = normaliseProjectToken(raw);
  if (!norm) return tokens;
  tokens.add(norm);
  const parts = norm.split("/").filter(Boolean);
  if (parts.length >= 2) {
    tokens.add(`${parts[parts.length - 2]}/${parts[parts.length - 1]}`);
    const lastPart = parts[parts.length - 1];
    if (lastPart) tokens.add(lastPart);
  }
  return tokens;
}

function collectThreadProjectTokens(thread: ThreadAttentionCandidate): Set<string> {
  const tokens = new Set<string>();
  const add = (val: string | null | undefined) => {
    for (const token of projectTokensFromString(val)) tokens.add(token);
  };
  add(thread.projectId);
  add(thread.projectName);
  add(thread.project?.id);
  add(thread.project?.name);
  add(thread.project?.title);
  const title = nonEmptyString(thread.title);
  if (title) {
    const stripped = title.replace(/\s+orchestrator$/i, "").trim();
    if (stripped && stripped !== title) add(stripped);
  }
  return tokens;
}

function isInboxCandidate(thread: ThreadAttentionCandidate): boolean {
  return typeof thread.title === "string" && thread.title.trim().toLowerCase() === "inbox";
}

function isSettledOrArchivedCandidate(thread: ThreadAttentionCandidate): boolean {
  if ((thread.archivedAt ?? thread.source?.archivedAt ?? null) !== null) return true;
  const override = thread.settledOverride ?? thread.source?.settledOverride ?? null;
  if (override !== null) return override === "settled";
  if (thread.settled === true || thread.source?.settled === true) return true;
  return Boolean(thread.settledAt ?? thread.source?.settledAt);
}

function isOrchestratorCandidate(thread: ThreadAttentionCandidate): boolean {
  return typeof thread.title === "string" && /\borchestrator$/i.test(thread.title.trim());
}

function threadMatchesProjectTokens(
  threadTokens: ReadonlySet<string>,
  queryTokens: ReadonlySet<string>,
): boolean {
  if (threadTokens.size === 0 || queryTokens.size === 0) return false;
  const qOrgRepos = [...queryTokens].filter((t) => t.includes("/"));
  const tOrgRepos = [...threadTokens].filter((t) => t.includes("/"));
  if (qOrgRepos.length > 0 && tOrgRepos.length > 0) {
    return qOrgRepos.some((t) => threadTokens.has(t));
  }
  for (const t of queryTokens) {
    if (threadTokens.has(t)) return true;
  }
  return false;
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
  const q = question as unknown as Record<string, unknown>;
  const hostCtx = (q.host_context && typeof q.host_context === "object" && !Array.isArray(q.host_context))
    ? (q.host_context as Record<string, unknown>)
    : null;
  const fallbackEnv =
    nonEmptyString(q.environment_id)
    ?? nonEmptyString(q.environmentId)
    ?? nonEmptyString(hostCtx?.environment_id)
    ?? nonEmptyString(hostCtx?.environmentId)
    ?? null;
  const addRawRef = (raw: unknown, envOverride: string | null = fallbackEnv) => {
    const str = nonEmptyString(raw);
    if (!str) return;
    const parsedLink = deps.parseT3ThreadHref(str);
    if (parsedLink?.ok && parsedLink.threadId) {
      add(parsedLink.environmentId ?? envOverride, parsedLink.threadId);
      return;
    }
    const extracted = str.includes("/") || str.startsWith("t3-thread:")
      ? deps.extractThreadIdFromLink(str)
      : null;
    const parsed = deps.parseThreadRef(extracted ?? str, envOverride ?? undefined);
    if (parsed?.bare) add(parsed.env, parsed.bare);
  };

  const link = question.thread_link ?? question.leaseThreadLink ?? question.lease?.t3_thread_link;
  if (link) addRawRef(link, null);

  if (hostCtx) {
    const hostEnv = nonEmptyString(hostCtx.environment_id) ?? nonEmptyString(hostCtx.environmentId) ?? fallbackEnv;
    for (const key of ["chat_key", "chatKey", "thread_key", "threadKey", "thread_id", "threadId"]) {
      addRawRef(hostCtx[key], hostEnv);
    }
  }
  for (const key of ["chat_key", "chatKey", "thread_key", "threadKey", "thread_id", "threadId"]) {
    addRawRef(q[key], fallbackEnv);
  }
  const approval = (q.approval && typeof q.approval === "object" && !Array.isArray(q.approval))
    ? (q.approval as Record<string, unknown>)
    : null;
  const subject = (approval?.subject && typeof approval.subject === "object" && !Array.isArray(approval.subject))
    ? (approval.subject as Record<string, unknown>)
    : null;
  if (subject?.thread) {
    addRawRef(subject.thread, fallbackEnv);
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
  const threadByExactKey = new Map<string, ThreadAttentionCandidate>();
  const projectTokensByKey = new Map<string, Set<string>>();
  const inboxKeys: string[] = [];
  const projectCandidates: ThreadAttentionCandidate[] = [];
  if (threads) {
    for (const thread of threads) {
      const childEnv = String(thread.environmentId);
      const childId = String(thread.id);
      const existingEnv = envByBareId.get(childId);
      if (existingEnv === undefined) envByBareId.set(childId, childEnv);
      else if (existingEnv !== childEnv) envByBareId.set(childId, null);

      const childKey = `${childEnv}:${childId}`;
      threadByExactKey.set(childKey, thread);
      const tokens = collectThreadProjectTokens(thread);
      if (tokens.size > 0) projectTokensByKey.set(childKey, tokens);
      if (isInboxCandidate(thread)) {
        inboxKeys.push(childKey);
      } else if (!isSettledOrArchivedCandidate(thread)) {
        projectCandidates.push(thread);
      }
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
    const questionProject = nonEmptyString((question as unknown as Record<string, unknown>).project);
    const questionProjectTokens = projectTokensFromString(questionProject);
    if (!refs.length && questionProjectTokens.size === 0) continue;

    const approval = deps.isApprovalQuestion(question);
    const seenExact = new Set<string>();
    const seenBare = new Set<string>();
    const seenParents = new Set<string>();
    let matchedSameProject = false;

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
        if (questionProjectTokens.size > 0) {
          const targetTokens = projectTokensByKey.get(exactKey);
          if (targetTokens && threadMatchesProjectTokens(targetTokens, questionProjectTokens)) {
            matchedSameProject = true;
          }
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
          if (questionProjectTokens.size > 0) {
            const targetTokens = projectTokensByKey.get(exactKey);
            if (targetTokens && threadMatchesProjectTokens(targetTokens, questionProjectTokens)) {
              matchedSameProject = true;
            }
          }
          rollUpParents(exactKey);
        } else if (uniqueEnv === undefined && !seenBare.has(ref.bare)) {
          seenBare.add(ref.bare);
          addCount(byBareId, ref.bare, approval, false);
        }
      }
    }

    if (questionProjectTokens.size > 0 && !matchedSameProject && projectCandidates.length > 0) {
      let fallbackTarget: ThreadAttentionCandidate | null = null;
      for (const candidate of projectCandidates) {
        const cKey = `${candidate.environmentId}:${candidate.id}`;
        const cTokens = projectTokensByKey.get(cKey);
        if (!cTokens || !threadMatchesProjectTokens(cTokens, questionProjectTokens)) continue;
        if (isOrchestratorCandidate(candidate)) {
          fallbackTarget = candidate;
          break;
        }
        if (!fallbackTarget) fallbackTarget = candidate;
      }
      if (fallbackTarget) {
        const fKey = `${fallbackTarget.environmentId}:${fallbackTarget.id}`;
        if (!seenExact.has(fKey)) {
          seenExact.add(fKey);
          addCount(byExactKey, fKey, approval, false);
          rollUpParents(fKey);
        }
      }
    }

    for (const inboxKey of inboxKeys) {
      if (!seenExact.has(inboxKey)) {
        seenExact.add(inboxKey);
        addCount(byExactKey, inboxKey, approval, true);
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
