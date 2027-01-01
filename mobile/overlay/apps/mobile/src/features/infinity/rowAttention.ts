import type { Question } from "./momento-api-client.mjs";

export type RowAttentionBucket = "ready_for_test" | "adr" | "input" | "approval";

export type RowAttentionState = "none" | "input" | "approval" | "both" | "adr" | "ready_for_test" | "multi";

export type RowAttentionDeps = {
  readonly extractThreadIdFromLink: (link: string) => string | null;
  readonly hasConflictingQuestionEnvs: (question: Question) => boolean;
  readonly isApprovalQuestion: (question: Question) => boolean;
  readonly isReadyForTestQuestion?: (question: Question) => boolean;
  readonly isPendingAdrSignOff?: (adr: unknown) => boolean;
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
  readonly adr: number;
  readonly readyForTest: number;
  readonly childInput: number;
  readonly childApproval: number;
  readonly childAdr: number;
  readonly childReadyForTest: number;
};

export type RowAttentionSummary = {
  readonly kind: RowAttentionState;
  readonly rank: number;
  readonly inputCount: number;
  readonly approvalCount: number;
  readonly adrCount: number;
  readonly readyForTestCount: number;
  readonly totalInput: number;
  readonly totalApproval: number;
  readonly totalAdr: number;
  readonly totalReadyForTest: number;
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
  rank: 5,
  inputCount: 0,
  approvalCount: 0,
  adrCount: 0,
  readyForTestCount: 0,
  totalInput: 0,
  totalApproval: 0,
  totalAdr: 0,
  totalReadyForTest: 0,
  fromChild: false,
});

export const EMPTY_ATTENTION_INDEX: ThreadAttentionIndex = Object.freeze({
  byExactKey: new Map<string, RowAttentionCounts>(),
  byBareId: new Map<string, RowAttentionCounts>(),
});

export function getRowAttentionRank(counts: {
  readonly totalApproval?: number;
  readonly totalInput?: number;
  readonly totalAdr?: number;
  readonly totalReadyForTest?: number;
}): number {
  if ((counts.totalApproval ?? 0) > 0) return 1;
  if ((counts.totalInput ?? 0) > 0) return 2;
  if ((counts.totalAdr ?? 0) > 0) return 3;
  if ((counts.totalReadyForTest ?? 0) > 0) return 4;
  return 5;
}

export function classifyRowAttention(counts: {
  readonly totalInput: number;
  readonly totalApproval: number;
  readonly totalAdr?: number;
  readonly totalReadyForTest?: number;
}): RowAttentionState {
  const hasInput = counts.totalInput > 0;
  const hasApproval = counts.totalApproval > 0;
  const hasAdr = (counts.totalAdr ?? 0) > 0;
  const hasRft = (counts.totalReadyForTest ?? 0) > 0;
  if (!hasAdr && !hasRft) {
    if (hasInput && hasApproval) return "both";
    if (hasApproval) return "approval";
    if (hasInput) return "input";
    return "none";
  }
  const activeCount = [hasApproval, hasInput, hasAdr, hasRft].filter(Boolean).length;
  if (activeCount > 1) return "multi";
  if (hasAdr) return "adr";
  return "ready_for_test";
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

function looksOpaqueProjectId(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("/") || /\s/.test(trimmed)) return false;
  // UUID / hex hash / prefixed opaque IDs like proj-123, prj_abc, 0192..., etc.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return true;
  if (/^[0-9a-f]{16,}$/i.test(trimmed)) return true;
  if (/^(?:proj|project|prj)[-_][a-z0-9_-]+$/i.test(trimmed)) return true;
  return false;
}

function collectThreadProjectTokens(thread: ThreadAttentionCandidate): Set<string> {
  const tokens = new Set<string>();
  const add = (val: string | null | undefined) => {
    for (const token of projectTokensFromString(val)) tokens.add(token);
  };
  const hasNamedProject = Boolean(
    nonEmptyString(thread.projectName)
    || nonEmptyString(thread.project?.name)
    || nonEmptyString(thread.project?.title),
  );
  if (hasNamedProject || (thread.projectId && !looksOpaqueProjectId(thread.projectId))) {
    add(thread.projectId);
  }
  add(thread.projectName);
  if (hasNamedProject || (thread.project?.id && !looksOpaqueProjectId(thread.project.id))) {
    add(thread.project?.id);
  }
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
  if (qOrgRepos.length > 0 && tOrgRepos.length === 0) {
    // Query has an org/repo, thread only has bare tokens: match bare repo name only.
    const qBare = [...queryTokens].filter((t) => !t.includes("/"));
    return qBare.some((t) => threadTokens.has(t));
  }
  for (const t of queryTokens) {
    if (threadTokens.has(t)) return true;
  }
  return false;
}

type CollectedThreadRefs = {
  direct: Array<{ env: string | null; bare: string }>;
  lineage: Array<{ env: string | null; bare: string }>;
};

function collectQuestionThreadRefs(
  question: Question,
  deps: RowAttentionDeps,
): CollectedThreadRefs {
  const direct: Array<{ env: string | null; bare: string }> = [];
  const lineage: Array<{ env: string | null; bare: string }> = [];
  const seenDirect = new Set<string>();
  const seenLineage = new Set<string>();
  const addTo = (
    target: Array<{ env: string | null; bare: string }>,
    seen: Set<string>,
    env: string | null,
    bare: string,
  ) => {
    if (!bare) return;
    const key = `${env ?? "*"}:${bare}`;
    if (seen.has(key)) return;
    seen.add(key);
    target.push({ env, bare });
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
  const parseRawRef = (raw: unknown, envOverride: string | null = fallbackEnv): { env: string | null; bare: string } | null => {
    const str = nonEmptyString(raw);
    if (!str) return null;
    const parsedLink = deps.parseT3ThreadHref(str);
    if (parsedLink?.ok && parsedLink.threadId) {
      return { env: parsedLink.environmentId ?? envOverride, bare: parsedLink.threadId };
    }
    const extracted = str.includes("/") || str.startsWith("t3-thread:")
      ? deps.extractThreadIdFromLink(str)
      : null;
    const parsed = deps.parseThreadRef(extracted ?? str, envOverride ?? undefined);
    return parsed?.bare ? { env: parsed.env, bare: parsed.bare } : null;
  };
  const addDirect = (raw: unknown, envOverride: string | null = fallbackEnv) => {
    const parsed = parseRawRef(raw, envOverride);
    if (parsed) addTo(direct, seenDirect, parsed.env, parsed.bare);
  };
  const addLineage = (raw: unknown, envOverride: string | null = fallbackEnv) => {
    const parsed = parseRawRef(raw, envOverride);
    if (parsed) addTo(lineage, seenLineage, parsed.env, parsed.bare);
  };

  const link = question.thread_link ?? question.leaseThreadLink ?? question.lease?.t3_thread_link;
  if (link) addDirect(link, null);

  if (hostCtx) {
    const hostEnv = nonEmptyString(hostCtx.environment_id) ?? nonEmptyString(hostCtx.environmentId) ?? fallbackEnv;
    for (const key of ["chat_key", "chatKey", "thread_key", "threadKey", "thread_id", "threadId"]) {
      addDirect(hostCtx[key], hostEnv);
    }
  }
  for (const key of ["chat_key", "chatKey", "thread_key", "threadKey", "thread_id", "threadId"]) {
    addDirect(q[key], fallbackEnv);
  }
  const approval = (q.approval && typeof q.approval === "object" && !Array.isArray(q.approval))
    ? (q.approval as Record<string, unknown>)
    : null;
  const subject = (approval?.subject && typeof approval.subject === "object" && !Array.isArray(approval.subject))
    ? (approval.subject as Record<string, unknown>)
    : null;
  if (subject?.thread) {
    addDirect(subject.thread, fallbackEnv);
  }
  const extractItemRef = (item: unknown): string | null => {
    if (typeof item === "string") return item.trim() || null;
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const raw = rec.id ?? rec.thread_id ?? rec.threadId ?? rec.link;
      return typeof raw === "string" && raw.trim() ? raw.trim() : null;
    }
    return null;
  };
  const directBareIds = new Set(direct.map((r) => r.bare));
  const matchesDirectLeaf = (raw: string | null): boolean => {
    if (!raw || directBareIds.size === 0) return false;
    const parsed = deps.parseThreadRef(raw, fallbackEnv ?? undefined);
    if (parsed?.bare && directBareIds.has(parsed.bare)) return true;
    return directBareIds.has(raw);
  };
  const addLineageList = (list: unknown, defaultLeafFirst: boolean, envOverride: string | null = fallbackEnv) => {
    if (!Array.isArray(list) || list.length === 0) return;
    let isLeafFirst = defaultLeafFirst;
    if (list.length > 1 && directBareIds.size > 0) {
      const firstIsLeaf = matchesDirectLeaf(extractItemRef(list[0]));
      const lastIsLeaf = matchesDirectLeaf(extractItemRef(list[list.length - 1]));
      if (firstIsLeaf && !lastIsLeaf) isLeafFirst = true;
      else if (lastIsLeaf && !firstIsLeaf) isLeafFirst = false;
    }
    const pushItem = (item: unknown) => {
      if (typeof item === "string") addLineage(item, envOverride);
      else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        addLineage(rec.id ?? rec.thread_id ?? rec.threadId ?? rec.link, envOverride);
      }
    };
    if (isLeafFirst) {
      for (let i = 0; i < list.length; i += 1) pushItem(list[i]);
    } else {
      for (let i = list.length - 1; i >= 0; i -= 1) pushItem(list[i]);
    }
  };
  if (subject) {
    for (const key of ["thread_id", "threadId", "thread_key", "threadKey"]) {
      addDirect(subject[key], fallbackEnv);
    }
    // Broker order: lineage_links is leaf-first; all-string lineage is leaf-first;
    // object lineage / lineage_entries / thread_lineage are root-first.
    addLineageList(subject.lineage_links, true, fallbackEnv);
    if (Array.isArray(subject.lineage)) {
      const allStrings = subject.lineage.every((item) => typeof item === "string");
      addLineageList(subject.lineage, allStrings, fallbackEnv);
    }
    addLineageList(subject.lineage_entries, false, fallbackEnv);
    for (const key of ["parent_thread_id", "parentThreadId", "root_thread_id", "rootThreadId", "owner_thread", "ownerThread"]) {
      addLineage(subject[key], fallbackEnv);
    }
  }
  addLineageList(q.thread_lineage, false, fallbackEnv);
  addLineageList(q.lineage_entries, false, fallbackEnv);
  for (const key of ["parent_thread_id", "parentThreadId", "root_thread_id", "rootThreadId", "owner_thread", "ownerThread"]) {
    addLineage(q[key], fallbackEnv);
  }
  return { direct, lineage };
}

type MutableCounts = {
  input: number;
  approval: number;
  adr: number;
  readyForTest: number;
  childInput: number;
  childApproval: number;
  childAdr: number;
  childReadyForTest: number;
};

function addCount(
  map: Map<string, MutableCounts>,
  key: string,
  bucket: RowAttentionBucket,
  isChild: boolean,
) {
  let entry = map.get(key);
  if (!entry) {
    entry = {
      input: 0,
      approval: 0,
      adr: 0,
      readyForTest: 0,
      childInput: 0,
      childApproval: 0,
      childAdr: 0,
      childReadyForTest: 0,
    };
    map.set(key, entry);
  }
  if (isChild) {
    if (bucket === "approval") entry.childApproval++;
    else if (bucket === "adr") entry.childAdr++;
    else if (bucket === "ready_for_test") entry.childReadyForTest++;
    else entry.childInput++;
  } else if (bucket === "approval") {
    entry.approval++;
  } else if (bucket === "adr") {
    entry.adr++;
  } else if (bucket === "ready_for_test") {
    entry.readyForTest++;
  } else {
    entry.input++;
  }
}

/**
 * Index live Momento questions (and optional proposed ADRs) by canonical `env:threadId`
 * (and bare `threadId` when unambiguous).
 * When `threads` are supplied, direct child counts roll up to parent/delegating threads.
 */
export function buildThreadAttentionIndex(
  questions: ReadonlyArray<Question>,
  deps: RowAttentionDeps,
  threads?: ReadonlyArray<ThreadAttentionCandidate>,
  now = Date.now(),
  adrs?: ReadonlyArray<object>,
): ThreadAttentionIndex {
  const byExactKey = new Map<string, MutableCounts>();
  const byBareId = new Map<string, MutableCounts>();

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

  const indexItem = (item: Question, bucket: RowAttentionBucket) => {
    const { direct, lineage } = collectQuestionThreadRefs(item, deps);
    const questionProject = nonEmptyString((item as unknown as Record<string, unknown>).project);
    const questionProjectTokens = projectTokensFromString(questionProject);
    if (!direct.length && !lineage.length && questionProjectTokens.size === 0) return;

    const countedExact = new Set<string>();
    const countedBare = new Set<string>();
    let matchedSameProject = false;
    let matchedLiveDirect = false;

    const isCompatibleWithProject = (key: string): boolean => {
      if (questionProjectTokens.size === 0) return true;
      const targetTokens = projectTokensByKey.get(key);
      if (!targetTokens || targetTokens.size === 0) return true;
      return threadMatchesProjectTokens(targetTokens, questionProjectTokens);
    };

    const markProjectMatch = (key: string) => {
      if (questionProjectTokens.size === 0) return;
      const targetTokens = projectTokensByKey.get(key);
      if (targetTokens && threadMatchesProjectTokens(targetTokens, questionProjectTokens)) {
        matchedSameProject = true;
      }
    };

    const rollUpParents = (startExactKey: string) => {
      const visited = new Set<string>([startExactKey]);
      const queue: Array<{ env: string; bare: string }> = [
        ...(parentByKey.get(startExactKey) ?? []),
      ];
      while (queue.length > 0) {
        const parent = queue.shift()!;
        const pKey = `${parent.env}:${parent.bare}`;
        if (visited.has(pKey)) continue;
        visited.add(pKey);
        const parentThread = threadByExactKey.get(pKey);
        if (parentThread && isSettledOrArchivedCandidate(parentThread)) {
          const nextParents = parentByKey.get(pKey);
          if (nextParents) queue.push(...nextParents);
          continue;
        }
        if (!isCompatibleWithProject(pKey)) continue;
        if (!countedExact.has(pKey)) {
          countedExact.add(pKey);
          addCount(byExactKey, pKey, bucket, true);
          markProjectMatch(pKey);
        }
        const nextParents = parentByKey.get(pKey);
        if (nextParents) queue.push(...nextParents);
      }
    };

    const resolveExactKey = (ref: { env: string | null; bare: string }): string | null => {
      if (ref.env) return `${ref.env}:${ref.bare}`;
      const uniqueEnv = threads ? envByBareId.get(ref.bare) : undefined;
      return uniqueEnv ? `${uniqueEnv}:${ref.bare}` : null;
    };

    // 1. Direct thread refs: count exact/bare match and roll up live shell parents.
    for (const ref of direct) {
      const exactKey = resolveExactKey(ref);
      if (exactKey) {
        const directThread = threadByExactKey.get(exactKey);
        if (directThread && !isSettledOrArchivedCandidate(directThread)) {
          matchedLiveDirect = true;
        }
        if (!countedExact.has(exactKey)) {
          countedExact.add(exactKey);
          addCount(byExactKey, exactKey, bucket, false);
        }
        markProjectMatch(exactKey);
        rollUpParents(exactKey);
      } else if (ref.env === null && (!threads || envByBareId.get(ref.bare) === undefined)) {
        if (!countedBare.has(ref.bare)) {
          countedBare.add(ref.bare);
          addCount(byBareId, ref.bare, bucket, false);
        }
      }
    }

    // 2. Lineage refs (nearest ancestor first): skip settled/archived and cross-org/incompatible
    //    threads, and deduplicate against already-counted keys so a parent in both lineage and
    //    shell parent is never double-counted.
    for (const ref of lineage) {
      const exactKey = resolveExactKey(ref);
      if (!exactKey) continue;
      if (countedExact.has(exactKey)) continue;
      const candThread = threadByExactKey.get(exactKey);
      if (candThread && isSettledOrArchivedCandidate(candThread)) continue;
      if (!candThread && threads) continue;
      if (!isCompatibleWithProject(exactKey)) continue;
      countedExact.add(exactKey);
      addCount(byExactKey, exactKey, bucket, matchedLiveDirect);
      markProjectMatch(exactKey);
      rollUpParents(exactKey);
      break;
    }

    // 3. Project fallback: only fall back to a live orchestrator (never an unrelated thread).
    //    For bare project names without an org, require an unambiguous unique org/repo.
    if (questionProjectTokens.size > 0 && !matchedSameProject && projectCandidates.length > 0) {
      const queryHasOrg = [...questionProjectTokens].some((t) => t.includes("/"));
      const matchingOrchestrators: Array<{ candidate: ThreadAttentionCandidate; orgRepos: string[] }> = [];
      for (const candidate of projectCandidates) {
        if (!isOrchestratorCandidate(candidate)) continue;
        const cKey = `${candidate.environmentId}:${candidate.id}`;
        const cTokens = projectTokensByKey.get(cKey);
        if (!cTokens || !threadMatchesProjectTokens(cTokens, questionProjectTokens)) continue;
        matchingOrchestrators.push({
          candidate,
          orgRepos: [...cTokens].filter((t) => t.includes("/")),
        });
      }
      let fallbackTarget: ThreadAttentionCandidate | null = null;
      if (matchingOrchestrators.length > 0) {
        const firstOrchestrator = matchingOrchestrators[0]!;
        if (queryHasOrg) {
          fallbackTarget = firstOrchestrator.candidate;
        } else {
          const distinctOrgRepos = new Set<string>();
          for (const m of matchingOrchestrators) {
            for (const o of m.orgRepos) distinctOrgRepos.add(o);
          }
          if (distinctOrgRepos.size <= 1) {
            fallbackTarget = firstOrchestrator.candidate;
          }
        }
      }
      if (fallbackTarget) {
        const fKey = `${fallbackTarget.environmentId}:${fallbackTarget.id}`;
        if (!countedExact.has(fKey)) {
          countedExact.add(fKey);
          addCount(byExactKey, fKey, bucket, false);
          rollUpParents(fKey);
        }
      }
    }

    for (const inboxKey of inboxKeys) {
      if (!countedExact.has(inboxKey)) {
        countedExact.add(inboxKey);
        addCount(byExactKey, inboxKey, bucket, true);
      }
    }
  };

  for (const question of questions) {
    if ((question.status && question.status !== "open") || deps.isQuestionExpired(question, now)) {
      continue;
    }
    if (deps.hasConflictingQuestionEnvs(question)) continue;
    const isApproval = deps.isApprovalQuestion(question);
    const isRft = !isApproval && Boolean(deps.isReadyForTestQuestion?.(question));
    const bucket: RowAttentionBucket = isApproval ? "approval" : isRft ? "ready_for_test" : "input";
    indexItem(question, bucket);
  }

  if (Array.isArray(adrs)) {
    const checkPendingAdr = deps.isPendingAdrSignOff ?? ((adr: unknown) => {
      if (!adr || typeof adr !== "object") return false;
      const rec = adr as Record<string, unknown>;
      const status = String(rec.status ?? "").trim().toLowerCase();
      if (status && status !== "proposed" && status !== "draft" && status !== "pending" && status !== "under_review" && status !== "open") {
        return false;
      }
      const impl = String(rec.implementation_status ?? "").trim().toLowerCase();
      if (impl === "implemented" || impl === "verified" || impl === "done" || impl === "completed" || impl === "complete" || impl === "closed") {
        return false;
      }
      if (rec.implemented === true || rec.verified === true || rec.closed_at || rec.approved_at || rec.signed_off_at) {
        return false;
      }
      const progress = rec.implementation_progress ?? rec.progress;
      if (typeof progress === "number" && Number.isFinite(progress) && progress >= 100) return false;
      return true;
    });
    for (const adr of adrs) {
      if (!checkPendingAdr(adr)) continue;
      indexItem(adr as unknown as Question, "adr");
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
  const adrCount = (exact?.adr ?? 0) + (bare?.adr ?? 0);
  const readyForTestCount = (exact?.readyForTest ?? 0) + (bare?.readyForTest ?? 0);
  const childInput = (exact?.childInput ?? 0) + (bare?.childInput ?? 0);
  const childApproval = (exact?.childApproval ?? 0) + (bare?.childApproval ?? 0);
  const childAdr = (exact?.childAdr ?? 0) + (bare?.childAdr ?? 0);
  const childReadyForTest = (exact?.childReadyForTest ?? 0) + (bare?.childReadyForTest ?? 0);
  const totalInput = inputCount + childInput;
  const totalApproval = approvalCount + childApproval;
  const totalAdr = adrCount + childAdr;
  const totalReadyForTest = readyForTestCount + childReadyForTest;
  const kind = classifyRowAttention({ totalInput, totalApproval, totalAdr, totalReadyForTest });
  if (kind === "none") return EMPTY_ROW_ATTENTION;
  const rank = getRowAttentionRank({ totalApproval, totalInput, totalAdr, totalReadyForTest });
  const hasDirect = inputCount > 0 || approvalCount > 0 || adrCount > 0 || readyForTestCount > 0;
  const hasChild = childInput > 0 || childApproval > 0 || childAdr > 0 || childReadyForTest > 0;
  return {
    kind,
    rank,
    inputCount,
    approvalCount,
    adrCount,
    readyForTestCount,
    totalInput,
    totalApproval,
    totalAdr,
    totalReadyForTest,
    fromChild: !hasDirect && hasChild,
  };
}

export function areAttentionMapsEqual(
  prev: ReadonlyMap<string, RowAttentionSummary>,
  next: ReadonlyMap<string, RowAttentionSummary>,
): boolean {
  if (prev === next) return true;
  if (prev.size !== next.size) return false;
  for (const [key, a] of prev) {
    const b = next.get(key);
    if (!b) return false;
    if (
      a.kind !== b.kind ||
      a.rank !== b.rank ||
      a.inputCount !== b.inputCount ||
      a.approvalCount !== b.approvalCount ||
      a.adrCount !== b.adrCount ||
      a.readyForTestCount !== b.readyForTestCount ||
      a.totalInput !== b.totalInput ||
      a.totalApproval !== b.totalApproval ||
      a.totalAdr !== b.totalAdr ||
      a.totalReadyForTest !== b.totalReadyForTest ||
      a.fromChild !== b.fromChild
    ) {
      return false;
    }
  }
  return true;
}

export function buildThreadAttentionMap(
  questions: ReadonlyArray<Question>,
  threads: ReadonlyArray<ThreadAttentionCandidate>,
  deps: RowAttentionDeps,
  now = Date.now(),
  adrs?: ReadonlyArray<object>,
): ReadonlyMap<string, RowAttentionSummary> {
  if ((!questions.length && (!adrs || !adrs.length)) || !threads.length) return new Map();
  const index = buildThreadAttentionIndex(questions, deps, threads, now, adrs);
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
    attention.totalAdr > 0
      ? `${attention.totalAdr} pending ${attention.totalAdr === 1 ? "ADR" : "ADRs"}`
      : null,
    attention.totalReadyForTest > 0
      ? `${attention.totalReadyForTest} ready for test`
      : null,
    attention.fromChild ? "from delegated child" : null,
  ]
    .filter(Boolean)
    .join(", ");
}
