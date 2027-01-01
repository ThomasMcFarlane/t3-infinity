import {
  attentionExpiry,
  getWidgetAttentionStore,
  isAttentionEntryExpired,
  setHostThreadIdResolver,
} from "./widget-attention.mjs";
import {
  extractProjectionApprovals,
  getHostApprovalsStore,
  serialiseApprovalUserInput,
  serialiseHostApproval,
} from "./host-approvals.mjs";
import {
  requestTranscriptJump,
} from "./transcript-cards.mjs";

const labels = {
  approval: "Approval",
  question: "Question",
  secret_request: "Secret request",
  link_request: "Link request",
  feedback_request: "Feedback request",
  handoff_request: "Move request",
  widget_attention: "Needs input",
  widget_approval: "Approval",
  widget_adr: "ADR",
  widget_ready_for_test: "Ready for test",
};

const WIDGET_ATTENTION_KINDS = new Set([
  "widget_attention",
  "widget_approval",
  "widget_adr",
  "widget_ready_for_test",
]);
const isWidgetAttentionKind = (kind) => WIDGET_ATTENTION_KINDS.has(kind);

const internalKinds = new Set(["auth_refresh", "dynamic_tool_call"]);
const activeRunStatuses = new Set(["preparing", "starting", "running", "waiting"]);
const listeners = new Set();
const empty = Object.freeze([]);
let selectedRequest = null;
let latestRequests = empty;

const millis = date => typeof date === "number" ? date : date?.epochMilliseconds ?? Date.parse(date);
const keyFor = ({ environmentId, threadId }) => `${environmentId}:${threadId}`;
const sortRequests = (a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key);

const GENERIC_SLUGS = new Set([
  "main",
  "master",
  "dev",
  "develop",
  "development",
  "staging",
  "prod",
  "production",
  "release",
  "head",
  "test",
  "tests",
  "tmp",
  "temp",
  "default",
  "src",
  "app",
  "web",
  "api",
  "docs",
  "repo",
  "worktree",
]);
const T3_SHORT_SLUG_RE = /^t3-([0-9a-f]{8,64})$/i;
const MCP_LAUNCH_HEX_RE = /^mcp:launch:([0-9a-f]{8,})$/i;
const ORCHESTRATOR_TITLE_RE = /\bOrchestrator$/i;

function isShellSettled(thread) {
  const override = thread?.settledOverride ?? thread?.source?.settledOverride ?? null;
  if (override !== null) return override === "settled";
  return thread?.settled === true
    || thread?.source?.settled === true
    || Boolean(thread?.settledAt ?? thread?.source?.settledAt);
}

function isShellOrchestrator(thread) {
  return typeof thread?.title === "string" && ORCHESTRATOR_TITLE_RE.test(thread.title.trim());
}

function shellTimestamp(thread) {
  const ts = millis(
    thread?.updatedAt
    ?? thread?.source?.updatedAt
    ?? thread?.createdAt
    ?? thread?.source?.createdAt,
  );
  return Number.isFinite(ts) ? ts : 0;
}

function getShellDirectParentKeys(thread) {
  const keys = [];
  const seen = new Set();
  const add = (envId, threadId) => {
    if (typeof envId !== "string" || !envId.trim() || typeof threadId !== "string" || !threadId.trim()) return;
    const k = `${envId.trim()}:${threadId.trim()}`;
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  };
  const addDelegated = (delegated) => {
    if (!delegated) return;
    if (typeof delegated === "string") {
      const trimmed = delegated.trim();
      if (!trimmed) return;
      const isBarePrefixedThreadId = trimmed.startsWith("mcp:") || trimmed.startsWith("thread:");
      if (isBarePrefixedThreadId) {
        add(thread?.environmentId, trimmed);
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          keys.push(trimmed);
        }
      } else if (trimmed.includes(":")) {
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          keys.push(trimmed);
        }
      } else {
        add(thread?.environmentId, trimmed);
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          keys.push(trimmed);
        }
      }
      return;
    }
    if (typeof delegated === "object") {
      const parentEnv = delegated.environmentId ?? delegated.parentEnvironmentId ?? thread?.environmentId;
      const parentId = delegated.threadId ?? delegated.parentThreadId ?? delegated.id;
      add(parentEnv, parentId);
    }
  };
  const delegatedCandidates = [
    thread?.delegatedFrom,
    thread?.source?.delegatedFrom,
    thread?.metadata?.delegatedFrom,
    thread?.source?.metadata?.delegatedFrom,
    thread?.lineage?.delegatedFrom,
    thread?.source?.lineage?.delegatedFrom,
    thread?.delegatedBy,
    thread?.source?.delegatedBy,
    thread?.metadata?.delegatedBy,
    thread?.source?.metadata?.delegatedBy,
  ];
  let delegatedEnvFallback = null;
  for (const candidate of delegatedCandidates) {
    if (candidate && typeof candidate === "object" && !delegatedEnvFallback) {
      delegatedEnvFallback = candidate.environmentId ?? candidate.parentEnvironmentId ?? null;
    }
    addDelegated(candidate);
  }
  const lineageCandidates = [
    thread?.lineage,
    thread?.source?.lineage,
    thread?.metadata?.lineage,
    thread?.source?.metadata?.lineage,
  ];
  for (const lineage of lineageCandidates) {
    if (lineage && typeof lineage === "object" && lineage.parentThreadId) {
      add(
        lineage.parentEnvironmentId ?? delegatedEnvFallback ?? thread?.environmentId,
        lineage.parentThreadId,
      );
    }
  }
  return keys;
}

function addProjectTokensFromString(raw, out, { stripOrchestrator = false } = {}) {
  if (typeof raw !== "string") return;
  let cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned) return;
  if (stripOrchestrator && ORCHESTRATOR_TITLE_RE.test(cleaned)) {
    cleaned = cleaned.replace(/\s*\bOrchestrator$/i, "").trim();
  }
  if (!cleaned) return;
  const withoutGit = cleaned.replace(/\.git$/i, "");
  const lower = withoutGit.toLowerCase();

  // Extract <org>/<repo> and <repo> from standard worktree or mirror paths.
  const wtMarker = "/.worktrees/";
  const wtIdx = withoutGit.indexOf(wtMarker);
  if (wtIdx >= 0) {
    const rest = withoutGit.slice(wtIdx + wtMarker.length).split("/").filter(Boolean);
    if (rest.length >= 3 && rest[0] !== ".base" && rest[1] !== ".base") {
      const org = rest[0].toLowerCase();
      const repo = rest[2].toLowerCase();
      out.add(`${org}/${repo}`);
      if (!GENERIC_SLUGS.has(repo)) out.add(repo);
    }
  }
  const repoMarker = "/repositories/";
  const repoIdx = withoutGit.indexOf(repoMarker);
  if (repoIdx >= 0) {
    const rest = withoutGit.slice(repoIdx + repoMarker.length).split("/").filter(Boolean);
    if (rest.length >= 2 && !rest[0].startsWith(".")) {
      const org = rest[0].toLowerCase();
      const repo = rest[1].toLowerCase();
      out.add(`${org}/${repo}`);
      if (!GENERIC_SLUGS.has(repo)) out.add(repo);
    }
  }

  // Handle "org/repo" slugs directly, or path basenames.
  if (!withoutGit.includes("/")) {
    if (!GENERIC_SLUGS.has(lower)) out.add(lower);
  } else if (!withoutGit.startsWith("/") && withoutGit.split("/").filter(Boolean).length === 2) {
    const [org, repo] = withoutGit.split("/").filter(Boolean).map(s => s.toLowerCase());
    out.add(`${org}/${repo}`);
    if (!GENERIC_SLUGS.has(repo)) out.add(repo);
  } else {
    const segs = withoutGit.split("/").filter(Boolean);
    const tail = segs[segs.length - 1]?.toLowerCase();
    if (tail && !GENERIC_SLUGS.has(tail)) out.add(tail);
  }
}

function buildProjectMap(rawProjects) {
  const byId = new Map();
  if (!rawProjects) return byId;
  const register = (project, fallbackId = null) => {
    if (!project || typeof project !== "object") return;
    const id = project.id ?? project.projectId ?? fallbackId;
    const envId = project.environmentId ?? null;
    if (envId !== null && envId !== undefined && String(envId) && id !== null && id !== undefined && String(id)) {
      byId.set(`${String(envId)}:${String(id)}`, project);
    }
    if (id !== null && id !== undefined && String(id)) {
      if (!byId.has(String(id))) byId.set(String(id), project);
    }
  };
  if (Array.isArray(rawProjects)) {
    for (const p of rawProjects) register(p);
  } else if (rawProjects instanceof Map) {
    for (const [k, p] of rawProjects.entries()) register(p, k);
  } else if (typeof rawProjects === "object") {
    for (const [k, p] of Object.entries(rawProjects)) register(p, k);
  }
  return byId;
}

function collectShellProjectTokens(thread, projectById, meta) {
  const tokens = new Set();
  const envId = thread?.environmentId != null && thread.environmentId !== "" ? String(thread.environmentId) : null;
  const pid = thread?.projectId ?? thread?.source?.projectId ?? null;
  const project = pid !== null && pid !== undefined
    ? (envId ? projectById.get(`${envId}:${pid}`) : null) ?? projectById.get(String(pid))
    : null;
  if (project) {
    addProjectTokensFromString(project.slug, tokens);
    addProjectTokensFromString(project.repo, tokens);
    addProjectTokensFromString(project.repositoryIdentity?.nameWithOwner, tokens);
    addProjectTokensFromString(project.repositoryIdentity?.slug, tokens);
    addProjectTokensFromString(project.name, tokens);
    addProjectTokensFromString(project.title, tokens);
    addProjectTokensFromString(project.workspaceRoot, tokens);
    addProjectTokensFromString(project.cwd, tokens);
    addProjectTokensFromString(project.path, tokens);
  }
  addProjectTokensFromString(meta?.repo, tokens);
  addProjectTokensFromString(meta?.projectName, tokens);
  addProjectTokensFromString(meta?.workspaceRoot, tokens);
  addProjectTokensFromString(meta?.worktreePath, tokens);
  addProjectTokensFromString(meta?.cwd, tokens);
  addProjectTokensFromString(thread?.repo ?? thread?.source?.repo, tokens);
  addProjectTokensFromString(thread?.projectName ?? thread?.source?.projectName, tokens);
  addProjectTokensFromString(thread?.workspaceRoot ?? thread?.source?.workspaceRoot, tokens);
  addProjectTokensFromString(thread?.worktreePath ?? thread?.source?.worktreePath, tokens);
  addProjectTokensFromString(thread?.cwd ?? thread?.source?.cwd, tokens);
  if (isShellOrchestrator(thread)) {
    addProjectTokensFromString(thread.title, tokens, { stripOrchestrator: true });
  }
  return tokens;
}

function extractWorktreeTaskSlugs(thread, meta) {
  const slugs = new Set();
  const paths = [
    meta?.worktreePath,
    meta?.cwd,
    meta?.workspaceRoot,
    thread?.worktreePath,
    thread?.cwd,
    thread?.source?.worktreePath,
    thread?.source?.cwd,
  ];
  for (const rawPath of paths) {
    if (typeof rawPath !== "string" || !rawPath.trim()) continue;
    const normalized = rawPath.replace(/\\/g, "/");
    const marker = "/.worktrees/";
    const idx = normalized.indexOf(marker);
    if (idx < 0) continue;
    const rest = normalized.slice(idx + marker.length).split("/").filter(Boolean);
    // Strict standard layout only: /.worktrees/<org>/<task>/<repo> (exactly 3 segments).
    // Rejects 2-segment org-only paths and arbitrary nested subdir paths.
    if (rest.length === 3 && rest[0] !== ".base" && rest[1] !== ".base") {
      const candidate = rest[1].toLowerCase();
      if (!GENERIC_SLUGS.has(candidate)) {
        slugs.add(candidate);
      }
    }
  }
  const branches = [
    thread?.branch,
    thread?.gitBranch,
    thread?.source?.branch,
    thread?.source?.gitBranch,
  ];
  for (const rawBranch of branches) {
    if (typeof rawBranch !== "string" || !rawBranch.trim()) continue;
    const trimmed = rawBranch.trim();
    const lowerFull = trimmed.toLowerCase();
    if (!GENERIC_SLUGS.has(lowerFull)) {
      slugs.add(lowerFull);
    }
    const lastSlash = trimmed.lastIndexOf("/");
    if (lastSlash >= 0 && lastSlash < trimmed.length - 1) {
      const tail = trimmed.slice(lastSlash + 1).trim().toLowerCase();
      if (tail && !GENERIC_SLUGS.has(tail)) {
        slugs.add(tail);
      }
    }
  }
  return slugs;
}

function extractLaunchHex(threadId) {
  if (typeof threadId !== "string") return null;
  const match = MCP_LAUNCH_HEX_RE.exec(threadId.trim());
  return match ? match[1].toLowerCase() : null;
}

function extractThreadMetadata(thread, projection = null) {
  const src = thread?.source ?? null;
  const projThread = projection?.thread ?? null;
  const proj = thread?.project ?? src?.project ?? projection?.project ?? projThread?.project ?? null;
  const pickString = (...values) => {
    for (const value of values) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return null;
  };
  return {
    title: pickString(projThread?.title, thread?.title),
    projectId: pickString(projThread?.projectId, thread?.projectId, src?.projectId, proj?.id),
    workspaceRoot: pickString(
      projThread?.workspaceRoot,
      proj?.workspaceRoot,
      thread?.workspaceRoot,
      src?.workspaceRoot,
      projection?.workspaceRoot,
    ),
    worktreePath: pickString(
      projThread?.worktreePath,
      thread?.worktreePath,
      src?.worktreePath,
      projection?.worktreePath,
    ),
    cwd: pickString(projThread?.cwd, thread?.cwd, src?.cwd, projection?.cwd),
    repo: pickString(projThread?.repo, proj?.repo, thread?.repo, src?.repo),
    projectName: pickString(projThread?.projectName, proj?.name, thread?.projectName, src?.projectName),
  };
}

const THREAD_METADATA_SHELL_CACHE = new WeakMap();

function extractShellMetadataCached(thread) {
  if (!thread || typeof thread !== "object") return extractThreadMetadata(thread);
  const cached = THREAD_METADATA_SHELL_CACHE.get(thread);
  if (cached) return cached;
  const meta = extractThreadMetadata(thread);
  THREAD_METADATA_SHELL_CACHE.set(thread, meta);
  return meta;
}

const MAX_THREAD_METADATA_ENTRIES = 512;
const MAX_REQUEST_HISTORY_ENTRIES = 512;

function getThreadMetadataMap() {
  if (!(globalThis.__t3ThreadMetadata instanceof Map)) {
    globalThis.__t3ThreadMetadata = new Map();
  }
  return globalThis.__t3ThreadMetadata;
}

function publishThreadMetadata(key, next, { maxEntries = MAX_THREAD_METADATA_ENTRIES, skipIfAtCap = false } = {}) {
  if (!key || !next) return false;
  const store = getThreadMetadataMap();
  const prev = store.get(key) ?? null;
  if (!prev && skipIfAtCap && store.size >= maxEntries) {
    return false;
  }
  const merged = {
    title: next.title ?? prev?.title ?? null,
    projectId: next.projectId ?? prev?.projectId ?? null,
    workspaceRoot: next.workspaceRoot ?? prev?.workspaceRoot ?? null,
    worktreePath: next.worktreePath ?? prev?.worktreePath ?? null,
    cwd: next.cwd ?? prev?.cwd ?? null,
    repo: next.repo ?? prev?.repo ?? null,
    projectName: next.projectName ?? prev?.projectName ?? null,
  };
  if (
    prev &&
    prev.title === merged.title &&
    prev.projectId === merged.projectId &&
    prev.workspaceRoot === merged.workspaceRoot &&
    prev.worktreePath === merged.worktreePath &&
    prev.cwd === merged.cwd &&
    prev.repo === merged.repo &&
    prev.projectName === merged.projectName
  ) {
    return false;
  }
  if (store.has(key)) {
    store.delete(key);
  }
  store.set(key, merged);
  while (store.size > maxEntries) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
  return true;
}

function pruneThreadMetadataForConnected(shellByKey, connected) {
  if (!(globalThis.__t3ThreadMetadata instanceof Map) || connected.size === 0) return false;
  const store = globalThis.__t3ThreadMetadata;
  let pruned = false;
  for (const key of [...store.keys()]) {
    if (shellByKey.has(key)) continue;
    const colonIdx = typeof key === "string" ? key.indexOf(":") : -1;
    if (colonIdx <= 0) continue;
    const envId = key.slice(0, colonIdx);
    if (connected.has(envId)) {
      store.delete(key);
      pruned = true;
    }
  }
  return pruned;
}

let threadMetadataEventScheduled = false;
let threadMetadataVersion = 0;

function scheduleMicrotask(fn) {
  if (typeof globalThis.queueMicrotask === "function") {
    globalThis.queueMicrotask(fn);
  } else {
    Promise.resolve().then(fn);
  }
}

function notifyThreadMetadataChanged() {
  threadMetadataVersion += 1;
  if (threadMetadataEventScheduled) return;
  threadMetadataEventScheduled = true;
  scheduleMicrotask(() => {
    threadMetadataEventScheduled = false;
    if (typeof globalThis.window?.dispatchEvent === "function" && typeof Event === "function") {
      globalThis.window.dispatchEvent(new Event("t3-thread-metadata"));
    }
  });
}

function runtimeKind(summary) {
  if (internalKinds.has(summary.kind)) return null;
  if (summary.kind === "approval") return "approval";
  if (summary.userOnly) return "input";
  return summary.kind === "user_input" || summary.kind === "question" ? "question" : "approval";
}

function optionalCardKind(item) {
  if (item.type === "handoff_request" && item.handoffStatus === "pending") return item.type;
  if (item.type === "feedback_request" && item.feedbackStatus === "pending") return item.type;
  return null;
}

function waitingCardKind(item, liveRunIds, lastUserAction) {
  const optionalKind = optionalCardKind(item);
  if (optionalKind) return optionalKind;
  if (item.status !== "waiting" || item.nodeId == null) return null;
  if (item.type === "secret_request" && liveRunIds.has(item.runId)) return item.type;
  if (item.type === "link_request" && lastUserAction <= millis(item.startedAt ?? item.updatedAt)) {
    return item.type;
  }
  return null;
}

function requestVersion(request, fallbackTime) {
  return {
    time: millis(request.resolvedAt ?? request.updatedAt ?? fallbackTime ?? request.createdAt),
    revision: request.revision,
  };
}

function newerRequest(a, b) {
  if (Number.isFinite(a.revision) && Number.isFinite(b.revision)) return a.revision > b.revision;
  return a.time > b.time;
}

function setRequestHistory(history, key, value) {
  if (history.has(key)) {
    history.delete(key);
  }
  history.set(key, value);
  while (history.size > MAX_REQUEST_HISTORY_ENTRIES) {
    let evicted = false;
    for (const [candidateKey, entry] of history) {
      if (!entry?.active) {
        history.delete(candidateKey);
        evicted = true;
        break;
      }
    }
    if (!evicted) {
      const oldest = history.keys().next().value;
      if (oldest === undefined) break;
      history.delete(oldest);
    }
  }
}

// A thread refresh does not advance the version of a pending request.
// Keep the closure even after a newer version appears, since either stream
// can fall back to the old version again.
function runtimeRequestOpen(history, key, version, closed, expiresAt, expired) {
  const prior = history.get(key);
  if (prior?.closed && !newerRequest(version, prior.closed)) return false;
  if (closed) {
    if (!prior?.active || !newerRequest(prior.active, version)) setRequestHistory(history, key, { closed: version });
    return false;
  }
  const active = prior?.active && !newerRequest(version, prior.active) ? prior.active : null;
  const deadline = active?.expiresAt ?? (active && newerRequest(active, version) ? null : expiresAt);
  if (deadline != null && expired({ expiresAt: deadline })) {
    setRequestHistory(history, key, { closed: { time: deadline, revision: active?.revision ?? version.revision } });
    return false;
  }
  if ((prior || deadline != null) && (!active || active.expiresAt !== deadline)) {
    setRequestHistory(history, key, { closed: prior?.closed, active: { ...(active ?? version), expiresAt: deadline } });
  }
  return true;
}

function readThreadRequests(thread, projection, expired, history, extracted) {
  const sources = new Map();
  const add = (id, kind, createdAt) => {
    if (kind) sources.set(id, { id, kind, createdAt: millis(createdAt) || 0 });
  };
  const summary = thread.source?.pendingRuntimeRequest;
  const detailTime = projection?.updatedAt ?? projection?.thread?.updatedAt;
  const deadlines = new Map();
  for (const item of [...extracted.approvals, ...extracted.userInputs]) {
    if (item.expiresAt != null) deadlines.set(item.requestId, attentionExpiry(item));
  }
  const observe = (request, version, closed, deadline) => {
    const key = JSON.stringify([thread.ref.environmentId, thread.id, request.id]);
    if (runtimeRequestOpen(history, key, version, closed, deadline, expired)) {
      add(request.id, runtimeKind(request), request.createdAt);
    }
  };
  const summaryVersion = summary?.id && requestVersion(summary);
  const summaryClosed = summary?.status && summary.status !== "pending";
  let matched = false;
  for (const request of projection?.runtimeRequests ?? empty) {
    if (!request.id) continue;
    const closed = request.status !== "pending";
    const version = requestVersion(request, closed ? detailTime : undefined);
    let deadline = attentionExpiry(request) ?? deadlines.get(request.id);
    if (summary?.id === request.id) {
      matched = true;
      if (newerRequest(summaryVersion, version)) {
        // The response still closes its own version if the shell later rolls back.
        if (closed) observe(request, version, true, null);
        observe(summary, summaryVersion, summaryClosed, attentionExpiry(summary));
        continue;
      }
      if (!newerRequest(version, summaryVersion)) deadline ??= attentionExpiry(summary);
    }
    observe(request, version, closed, deadline);
  }
  if (summary?.id && !matched) {
    // Only a detail snapshot that has caught up can close by omission.
    const time = millis(summary.updatedAt ?? summary.createdAt ?? thread.updatedAt);
    const omitted = projection && !(time > millis(detailTime));
    const version = omitted && detailTime != null ? { ...summaryVersion, time: millis(detailTime) } : summaryVersion;
    observe(summary, version, omitted || summaryClosed, attentionExpiry(summary));
  }
  if (!projection) return sources;
  const lastUserMessage = projection.messages.reduce((latest, message) =>
    message.role === "user" && message.createdBy === "user" && message.scheduledTaskId === undefined
      ? Math.max(latest, millis(message.updatedAt)) : latest, -Infinity);
  const lastCompletedRun = projection.runs.reduce((latest, run) =>
    run.status === "completed" ? Math.max(latest, millis(run.requestedAt)) : latest, -Infinity);
  const liveRunIds = new Set(projection.runs.filter(run => activeRunStatuses.has(run.status)).map(run => run.id));
  for (const item of projection.turnItems) {
    // Forks can show inherited cards. The owning thread holds the response action.
    if (item.threadId !== thread.id) continue;
    const kind = waitingCardKind(item, liveRunIds, Math.max(lastUserMessage, lastCompletedRun));
    if (kind && !expired(item)) add(item.id, kind, item.startedAt ?? item.updatedAt);
  }
  return sources;
}

function scopedRequest(request, ref, title) {
  return {
    ...request, ref, title, threadKey: keyFor(ref),
    key: JSON.stringify([ref.environmentId, ref.threadId, request.id]),
  };
}

// The unfiltered shell feed includes children and hidden projects.
// Only shells with a request or threads with a known outstanding request need detail streams.
let publishOpenCards = () => {};
const activeAttentionUnsubscribes = new WeakMap();

export function createTrialPendingAtom(
  makeAtom,
  registry,
  shellsAtom,
  connectedIdsAtom,
  detailAtom,
  knownIdsAtom,
  attentionStore = getWidgetAttentionStore(),
  projectsAtom = null,
  hostApprovalsStore = getHostApprovalsStore(),
) {
  const openCards = new Map();
  const openCardsAtom = makeAtom(empty);
  const widgetAttentionAtom = makeAtom(attentionStore?.getSnapshot?.() ?? empty);
  // One deadline for all native requests. A quiet detail stream produces
  // no event at expiry, so wake the derived atom even when the shell is idle.
  const expiryAtom = makeAtom(0);
  let expiryTimer = null;
  let expiryDeadline = Infinity;
  let expiryRevision = 0;
  const scheduleExpiry = deadline => {
    if (deadline === expiryDeadline) return;
    clearTimeout(expiryTimer);
    expiryDeadline = deadline;
    if (!Number.isFinite(deadline)) return;
    // Browsers store timer delays as signed 32-bit milliseconds.
    const delay = Math.max(0, Math.min(2_147_483_647, deadline - Date.now()));
    expiryTimer = setTimeout(() => {
      expiryDeadline = Infinity;
      expiryTimer = null;
      registry.set(expiryAtom, ++expiryRevision);
    }, delay);
    expiryTimer?.unref?.();
  };
  let unsubscribeAttention = null;
  const dispose = () => {
    scheduleExpiry(Infinity);
    if (!unsubscribeAttention) return;
    const unsub = unsubscribeAttention;
    unsubscribeAttention = null;
    if (attentionStore && activeAttentionUnsubscribes.get(attentionStore) === dispose) {
      activeAttentionUnsubscribes.delete(attentionStore);
    }
    unsub();
  };
  if (attentionStore && typeof attentionStore.subscribe === "function") {
    activeAttentionUnsubscribes.get(attentionStore)?.();
    unsubscribeAttention = attentionStore.subscribe(() => {
      registry.set(widgetAttentionAtom, attentionStore.getSnapshot());
    });
    activeAttentionUnsubscribes.set(attentionStore, dispose);
  }
  const latestShellKeys = new Set();
  const latestShellKeyByThreadId = new Map();
  let nonArchivedLaunchShells = [];
  const worktreeSlugMatches = new Map();

  const resolveShellKey = (threadId, { allowWorktreeSlugs = false, environmentId = null } = {}) => {
    if (typeof threadId !== "string" || !threadId.trim()) return null;
    const trimmed = threadId.trim();
    const requiredEnv = typeof environmentId === "string" && environmentId.trim()
      ? environmentId.trim()
      : null;
    const matchesEnv = (candidateKey) => !requiredEnv || candidateKey.startsWith(`${requiredEnv}:`);
    if (latestShellKeys.has(trimmed) && matchesEnv(trimmed)) return trimmed;
    if (requiredEnv) {
      const scopedExact = `${requiredEnv}:${trimmed}`;
      if (latestShellKeys.has(scopedExact)) return scopedExact;
      if (trimmed.includes("%")) {
        try {
          const decoded = decodeURIComponent(trimmed);
          if (decoded !== trimmed) {
            const scopedDecoded = `${requiredEnv}:${decoded}`;
            if (latestShellKeys.has(scopedDecoded)) return scopedDecoded;
          }
        } catch {
          // Ignore malformed percent-encoding.
        }
      }
    } else {
      const direct = latestShellKeyByThreadId.get(trimmed);
      if (direct) return direct;
      if (trimmed.includes("%")) {
        try {
          const decoded = decodeURIComponent(trimmed);
          if (decoded !== trimmed) {
            const decodedHit = latestShellKeyByThreadId.get(decoded);
            if (decodedHit) return decodedHit;
          }
        } catch {
          // Ignore malformed percent-encoding.
        }
      }
    }
    const shortMatch = T3_SHORT_SLUG_RE.exec(trimmed);
    if (shortMatch) {
      const prefix = shortMatch[1].toLowerCase();
      let matchedKey = null;
      let matchCount = 0;
      for (const candidate of nonArchivedLaunchShells) {
        if (!matchesEnv(candidate.key)) continue;
        if (candidate.hex.startsWith(prefix)) {
          matchedKey = candidate.key;
          matchCount += 1;
          if (matchCount > 1) break;
        }
      }
      if (matchCount === 1 && matchedKey) return matchedKey;
    }
    if (allowWorktreeSlugs) {
      ensureWorktreeSlugIndex();
      const slugKeys = worktreeSlugMatches.get(trimmed.toLowerCase());
      if (slugKeys) {
        const filtered = [...slugKeys].filter(matchesEnv);
        if (filtered.length === 1) return filtered[0];
      }
    }
    return null;
  };

  // Host resolver (used by composer send/draft and open_thread) only accepts exact,
  // percent-decoded, and unique t3-<hex> IDs—never guessed worktree/branch slugs.
  setHostThreadIdResolver((threadId) => resolveShellKey(threadId, { allowWorktreeSlugs: false }));
  publishOpenCards = (token, cards) => {
    if (cards) openCards.set(token, cards);
    else openCards.delete(token);
    registry.set(openCardsAtom, [...openCards.values()].flat());
  };
  let pendingGlobalApprovals = null;
  let globalApprovalsScheduled = false;
  const scheduleGlobalApprovalsPublish = (entries) => {
    if (!hostApprovalsStore || typeof hostApprovalsStore.publishGlobalApprovals !== "function") return;
    pendingGlobalApprovals = entries;
    if (globalApprovalsScheduled) return;
    globalApprovalsScheduled = true;
    scheduleMicrotask(() => {
      globalApprovalsScheduled = false;
      const latest = pendingGlobalApprovals;
      pendingGlobalApprovals = null;
      if (latest !== null) {
        hostApprovalsStore.publishGlobalApprovals(latest);
      }
    });
  };
  // List membership and detail streams can reset independently. Keep only
  // request versions and deadlines, scoped to this atom's lifetime.
  const requestHistory = new Map();
  let previous = [];
  let cachedShellsRaw = null;
  let cachedConnectedKey = null;
  let cachedKnownKey = null;
  let cachedShellSnapshot = null;
  let cachedProjectsRaw = null;
  let cachedProjectById = null;
  let cachedProjectIndexState = null;
  let cachedMetadataVersion = -1;
  let worktreeSlugIndexDirty = true;
  const projectionExtractionCache = new WeakMap();

  const getExtractedProjection = (projection) => {
    if (!projection || typeof projection !== "object") {
      return extractProjectionApprovals(projection);
    }
    const hit = projectionExtractionCache.get(projection);
    if (hit) return hit;
    const extracted = extractProjectionApprovals(projection);
    projectionExtractionCache.set(projection, extracted);
    return extracted;
  };

  const ensureWorktreeSlugIndex = () => {
    if (!worktreeSlugIndexDirty || !cachedShellSnapshot) return;
    worktreeSlugMatches.clear();
    for (const [key, thread] of cachedShellSnapshot.shellByKey) {
      if (cachedShellSnapshot.archived.has(key)) continue;
      const meta = extractShellMetadataCached(thread);
      for (const slug of extractWorktreeTaskSlugs(thread, meta)) {
        let set = worktreeSlugMatches.get(slug);
        if (!set) {
          set = new Set();
          worktreeSlugMatches.set(slug, set);
        }
        set.add(key);
      }
    }
    worktreeSlugIndexDirty = false;
  };

  const setKeySignature = (set) => {
    if (set.size === 0) return "";
    if (set.size === 1) {
      for (const v of set) return String(v);
    }
    return [...set].sort().join("\0");
  };

  const pendingAtom = makeAtom(get => {
    get(expiryAtom);
    const nowMs = Date.now();
    let nextExpiry = Infinity;
    const expired = entry => {
      const deadline = attentionExpiry(entry);
      if (deadline === null) return false;
      if (deadline <= nowMs) return true;
      nextExpiry = Math.min(nextExpiry, deadline);
      return false;
    };
    const connected = new Set(get(connectedIdsAtom));
    const known = new Set(get(knownIdsAtom));
    const visibleCards = get(openCardsAtom).filter(card => connected.has(card.ref.environmentId));
    const attentionEntries = get(widgetAttentionAtom) ?? empty;
    const requests = new Map();
    // Prior requests and mounted cards can request a detail subscription.
    // Only the latest connected, unarchived shells can supply a row.
    const watchKeys = new Set();
    for (const request of previous) {
      if (isWidgetAttentionKind(request.kind)) continue;
      watchKeys.add(request.threadKey);
    }
    for (const card of visibleCards) watchKeys.add(card.threadKey);
    const rawShells = get(shellsAtom);
    const connectedSig = setKeySignature(connected);
    const knownSig = setKeySignature(known);

    if (
      !cachedShellSnapshot
      || rawShells !== cachedShellsRaw
      || connectedSig !== cachedConnectedKey
      || knownSig !== cachedKnownKey
    ) {
      const prevShells = cachedShellSnapshot?.rawShells ?? null;
      const canReuseMetadataScan = Boolean(
        prevShells
        && Array.isArray(rawShells)
        && Array.isArray(prevShells)
        && connectedSig === cachedConnectedKey
        && knownSig === cachedKnownKey,
      );
      let fastIncrementalApplied = false;
      if (
        canReuseMetadataScan
        && rawShells.length === prevShells.length
        && !cachedShellSnapshot.hasDuplicateKeys
      ) {
        const changedIndices = [];
        let structuralChange = false;
        for (let i = 0; i < rawShells.length; i += 1) {
          const nextThread = rawShells[i];
          const prevThread = prevShells[i];
          if (nextThread === prevThread) continue;
          const nextArch = (nextThread.archivedAt ?? nextThread.source?.archivedAt ?? null) !== null;
          const prevArch = (prevThread.archivedAt ?? prevThread.source?.archivedAt ?? null) !== null;
          if (
            nextThread.environmentId !== prevThread.environmentId
            || nextThread.id !== prevThread.id
            || nextArch !== prevArch
          ) {
            structuralChange = true;
            break;
          }
          changedIndices.push(i);
        }
        if (!structuralChange) {
          const { shellByKey, archived, flagWatched } = cachedShellSnapshot;
          const overMetadataCap = shellByKey.size > MAX_THREAD_METADATA_ENTRIES;
          const metadataStore = getThreadMetadataMap();
          let metadataChanged = false;
          for (let j = 0; j < changedIndices.length; j += 1) {
            const thread = rawShells[changedIndices[j]];
            const key = keyFor({ environmentId: thread.environmentId, threadId: thread.id });
            shellByKey.set(key, thread);
            const hasCapacity = metadataStore.size < MAX_THREAD_METADATA_ENTRIES;
            const alreadyTracked = metadataStore.has(key);
            if (!overMetadataCap || alreadyTracked || hasCapacity) {
              const meta = extractShellMetadataCached(thread);
              if (publishThreadMetadata(key, meta, { skipIfAtCap: overMetadataCap })) {
                metadataChanged = true;
              }
            }
            if (!archived.has(key) && connected.has(thread.environmentId)) {
              if (
                thread.source?.pendingRuntimeRequest
                || thread.hasPendingApprovals
                || thread.hasPendingUserInput
              ) {
                flagWatched.set(key, {
                  ref: { environmentId: thread.environmentId, threadId: thread.id },
                  id: thread.id,
                  title: thread.title,
                  source: thread.source,
                  settledOverride: thread.settledOverride,
                  updatedAt: thread.updatedAt ?? thread.source?.updatedAt,
                });
              } else {
                flagWatched.delete(key);
              }
            }
          }
          if (metadataChanged) notifyThreadMetadataChanged();
          worktreeSlugIndexDirty = true;
          cachedShellsRaw = rawShells;
          cachedShellSnapshot.rawShells = rawShells;
          cachedProjectIndexState = null;
          fastIncrementalApplied = true;
        }
      }

      if (!fastIncrementalApplied) {
        const changedShells = canReuseMetadataScan ? new Set() : null;
        if (canReuseMetadataScan) {
          const minLen = Math.min(rawShells.length, prevShells.length);
          for (let i = 0; i < minLen; i += 1) {
            if (rawShells[i] !== prevShells[i]) {
              changedShells.add(rawShells[i]);
            }
          }
          for (let i = minLen; i < rawShells.length; i += 1) {
            changedShells.add(rawShells[i]);
          }
        }
        // Archived threads stay out of Pending: T3 cannot open them until they are unarchived.
        const archived = new Set();
        const shellByKey = new Map();
        const flagWatched = new Map();
        latestShellKeys.clear();
        latestShellKeyByThreadId.clear();
        nonArchivedLaunchShells = [];
        worktreeSlugIndexDirty = true;
        let metadataChanged = false;
        let hasDuplicateKeys = false;
        for (const thread of rawShells) {
          const k = keyFor({ environmentId: thread.environmentId, threadId: thread.id });
          if (shellByKey.has(k)) hasDuplicateKeys = true;
          shellByKey.set(k, thread);
        }
        // Prune removed threads on connected environments BEFORE syncing metadata so
        // freed slots below MAX_THREAD_METADATA_ENTRIES can be populated cleanly.
        if (pruneThreadMetadataForConnected(shellByKey, connected)) {
          metadataChanged = true;
        }
        const overMetadataCap = shellByKey.size > MAX_THREAD_METADATA_ENTRIES;
        const metadataStore = getThreadMetadataMap();
        for (const [key, thread] of shellByKey) {
          const isArchivedShell = (thread.archivedAt ?? thread.source?.archivedAt ?? null) !== null;
          latestShellKeys.add(key);
          if (thread.id && !isArchivedShell && (known.has(thread.environmentId) || connected.has(thread.environmentId))) {
            const existing = latestShellKeyByThreadId.get(thread.id);
            latestShellKeyByThreadId.set(thread.id, existing === undefined || existing === key ? key : null);
          }
          // Only publish metadata for shells that are new/changed, or when the store is
          // still below its cap (avoids O(N) eviction thrashing + t3-thread-metadata event
          // storms when shellByKey.size > MAX_THREAD_METADATA_ENTRIES).
          const hasCapacity = metadataStore.size < MAX_THREAD_METADATA_ENTRIES;
          const alreadyTracked = metadataStore.has(key);
          const shouldSyncMetadata = !canReuseMetadataScan
            ? (!overMetadataCap || alreadyTracked || hasCapacity)
            : (
              changedShells.has(thread)
                ? (!overMetadataCap || alreadyTracked || hasCapacity)
                : (!alreadyTracked && hasCapacity)
            );
          if (shouldSyncMetadata) {
            const meta = extractShellMetadataCached(thread);
            if (publishThreadMetadata(key, meta, { skipIfAtCap: overMetadataCap })) {
              metadataChanged = true;
            }
          }
          if (!isArchivedShell) {
            const launchHex = extractLaunchHex(thread.id);
            if (launchHex) {
              nonArchivedLaunchShells.push({ hex: launchHex, key });
            }
          }
          if (isArchivedShell) {
            archived.add(key);
            continue;
          }
          if (!connected.has(thread.environmentId)) continue;
          if (
            thread.source?.pendingRuntimeRequest
            || thread.hasPendingApprovals
            || thread.hasPendingUserInput
          ) {
            flagWatched.set(key, {
              ref: { environmentId: thread.environmentId, threadId: thread.id },
              id: thread.id,
              title: thread.title,
              source: thread.source,
              settledOverride: thread.settledOverride,
              updatedAt: thread.updatedAt ?? thread.source?.updatedAt,
            });
          }
        }
        if (metadataChanged) notifyThreadMetadataChanged();
        cachedShellsRaw = rawShells;
        cachedConnectedKey = connectedSig;
        cachedKnownKey = knownSig;
        cachedShellSnapshot = { rawShells, shellByKey, archived, flagWatched, hasDuplicateKeys };
        cachedProjectIndexState = null;
      }
    }

    const { shellByKey, archived, flagWatched } = cachedShellSnapshot;
    const watched = new Map(flagWatched);
    for (const key of watchKeys) {
      if (watched.has(key) || archived.has(key)) continue;
      const thread = shellByKey.get(key);
      if (!thread || !connected.has(thread.environmentId)) continue;
      watched.set(key, {
        ref: { environmentId: thread.environmentId, threadId: thread.id },
        id: thread.id,
        title: thread.title,
        source: thread.source,
        settledOverride: thread.settledOverride,
        updatedAt: thread.updatedAt ?? thread.source?.updatedAt,
      });
    }
    const cardsByThread = Map.groupBy(visibleCards, card => card.threadKey);
    const globalApprovalEntries = [];
    for (const [key, thread] of watched) {
      if (isShellSettled(thread)) continue;
      const projection = get(detailAtom(thread.ref))?.projection;
      const extracted = getExtractedProjection(projection);
      const threadReqs = readThreadRequests(thread, projection, expired, requestHistory, extracted);
      if (!projection) {
        // Flags start a detail subscription. Only a concrete request or a
        // mounted actionable card can make the thread pending.
        for (const card of cardsByThread.get(key) ?? empty) {
          if (!expired(card)) requests.set(card.key, card);
        }
      } else {
        const threadTitle = projection?.thread?.title ?? thread.title ?? null;
        const baseMeta = {
          chatKey: key,
          environmentId: thread.ref.environmentId,
          threadId: thread.ref.threadId,
          threadTitle,
          source: "global",
          canOperate: true,
          isResponding: false,
        };
        for (const approval of extracted.approvals) {
          if (!threadReqs.has(approval.requestId)) continue;
          const item = serialiseHostApproval(approval, baseMeta);
          if (item) globalApprovalEntries.push({ item, bridged: null });
        }
        for (const userInput of extracted.userInputs) {
          const bridged = serialiseApprovalUserInput(userInput, baseMeta);
          if (!threadReqs.has(userInput.requestId)) continue;
          if (!bridged) continue;
          // The pill bridges permission prompts into its Approvals tab.
          // Keep the native request kind for navigation to the response.
          const request = threadReqs.get(userInput.requestId);
          if (request) request.isApproval = true;
          globalApprovalEntries.push({ item: bridged.item, bridged });
        }
      }
      for (const request of threadReqs.values()) {
        const scoped = scopedRequest(request, thread.ref, thread.title);
        requests.set(scoped.key, scoped);
      }
    }
    scheduleExpiry(nextExpiry);
    scheduleGlobalApprovalsPublish(globalApprovalEntries);
    const metadataMap = getThreadMetadataMap();
    const rawProjects = projectsAtom ? get(projectsAtom) : null;
    if (rawProjects !== cachedProjectsRaw || !cachedProjectById || threadMetadataVersion !== cachedMetadataVersion) {
      cachedProjectsRaw = rawProjects;
      cachedProjectById = buildProjectMap(rawProjects);
      cachedMetadataVersion = threadMetadataVersion;
      cachedProjectIndexState = null;
    }
    const projectById = cachedProjectById;
    const createProjectTargetIndex = () => ({
      byProjectId: new Map(),
      byOrgRepo: new Map(),
      byBareNoOrg: new Map(),
      byBareAll: new Map(),
    });
    const registerShellInProjectIndex = (index, shell, key) => {
      const pid = shell?.projectId ?? shell?.source?.projectId ?? null;
      const pidStr = pid !== null && pid !== undefined && String(pid) ? String(pid) : null;
      const proj = pidStr
        ? ((shell?.environmentId ? projectById.get(`${shell.environmentId}:${pidStr}`) : null)
          ?? projectById.get(pidStr)
          ?? null)
        : null;
      if (proj?.isScratch === true) return;
      const tokens = collectShellProjectTokens(shell, projectById, metadataMap.get(key) ?? extractShellMetadataCached(shell));
      const orgRepoTokens = [];
      const bareTokens = [];
      for (const token of tokens) {
        if (token.includes("/")) orgRepoTokens.push(token);
        else bareTokens.push(token);
      }
      const pushIndexEntry = (map, mapKey, value = shell) => {
        let list = map.get(mapKey);
        if (!list) {
          list = [];
          map.set(mapKey, list);
        }
        list.push(value);
      };
      if (pidStr) {
        pushIndexEntry(index.byProjectId, pidStr);
      }
      for (const token of orgRepoTokens) {
        pushIndexEntry(index.byOrgRepo, token);
      }
      // Track bare repo names on all shells (with their org/repo identity) so a bare
      // project query (e.g. "HoardDB" with no org) can match an unambiguous unique
      // org/repo orchestrator without ever leaking across orgs when ambiguous.
      for (const token of bareTokens) {
        pushIndexEntry(index.byBareAll, token, { shell, orgRepos: orgRepoTokens });
      }
      // Only register bare repo names in byBareNoOrg for targets that have no org/repo identity.
      if (orgRepoTokens.length === 0) {
        for (const token of bareTokens) {
          pushIndexEntry(index.byBareNoOrg, token);
        }
      }
    };
    const lookupProjectIndex = (index, projectString, fallbackProjectId = null, extraTokens = null, requiredEnvironmentId = null) => {
      const cleanReqEnv = typeof requiredEnvironmentId === "string" && requiredEnvironmentId.trim()
        ? requiredEnvironmentId.trim()
        : null;
      const pickFirst = (list) => {
        if (!Array.isArray(list) || list.length === 0) return null;
        if (!cleanReqEnv) return list[0];
        return list.find((s) => s.environmentId === cleanReqEnv) ?? null;
      };
      if (fallbackProjectId !== null && fallbackProjectId !== undefined && String(fallbackProjectId)) {
        const pidStr = String(fallbackProjectId);
        const byPid = pickFirst(index.byProjectId.get(pidStr));
        if (byPid) return byPid;
      }
      const queryTokens = new Set();
      if (typeof projectString === "string" && projectString.trim()) {
        addProjectTokensFromString(projectString, queryTokens);
      }
      if (extraTokens) {
        for (const t of extraTokens) queryTokens.add(t);
      }
      if (queryTokens.size > 0) {
        const queryOrgRepos = [];
        const queryBare = [];
        for (const token of queryTokens) {
          if (token.includes("/")) queryOrgRepos.push(token);
          else queryBare.push(token);
        }
        // If query has an org/repo identity, require exact org/repo match (never leak across orgs).
        if (queryOrgRepos.length > 0) {
          for (const token of queryOrgRepos) {
            const match = pickFirst(index.byOrgRepo.get(token));
            if (match) return match;
          }
          return null;
        }
        for (const token of queryBare) {
          const match = pickFirst(index.byBareNoOrg.get(token));
          if (match) return match;
        }
        // For bare project names (e.g. "HoardDB" with no org/repo), allow matching a live
        // orchestrator only when all matching org/repo identities are unambiguous (at most 1 org/repo).
        for (const token of queryBare) {
          const entries = index.byBareAll.get(token);
          if (!Array.isArray(entries) || entries.length === 0) continue;
          const filtered = cleanReqEnv
            ? entries.filter((e) => e.shell.environmentId === cleanReqEnv)
            : entries;
          if (filtered.length === 0) continue;
          const distinctOrgRepos = new Set();
          for (const e of filtered) {
            for (const orgRepo of e.orgRepos) distinctOrgRepos.add(orgRepo);
          }
          if (distinctOrgRepos.size <= 1) {
            return filtered[0].shell;
          }
        }
      }
      return null;
    };

    const getProjectIndexes = () => {
      if (cachedProjectIndexState) return cachedProjectIndexState;
      const liveOrchestratorIndex = createProjectTargetIndex();
      const liveThreadIndex = createProjectTargetIndex();
      const activeShellsNewestFirst = [];
      for (const [k, shell] of shellByKey.entries()) {
        const isArchived = archived.has(k) || (shell.source?.archivedAt ?? null) !== null;
        const envKnownOrConnected = known.has(shell.environmentId) || connected.has(shell.environmentId);
        if (isArchived || !envKnownOrConnected) continue;
        activeShellsNewestFirst.push({
          key: k,
          shell,
          settled: isShellSettled(shell),
          ts: shellTimestamp(shell),
        });
      }
      activeShellsNewestFirst.sort((a, b) => b.ts - a.ts || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      for (const { key: k, shell, settled } of activeShellsNewestFirst) {
        if (settled) continue;
        if (isShellOrchestrator(shell)) {
          registerShellInProjectIndex(liveOrchestratorIndex, shell, k);
        } else {
          registerShellInProjectIndex(liveThreadIndex, shell, k);
        }
      }
      cachedProjectIndexState = { liveOrchestratorIndex, liveThreadIndex };
      return cachedProjectIndexState;
    };

    const findLiveLineageAncestor = (startShell) => {
      let cursor = startShell;
      const visited = new Set([keyFor({ environmentId: startShell.environmentId, threadId: startShell.id })]);
      for (let depth = 0; depth < 8 && cursor; depth++) {
        const parentKeys = getShellDirectParentKeys(cursor);
        let nextParent = null;
        for (const pk of parentKeys) {
          if (visited.has(pk)) continue;
          const found = shellByKey.get(pk);
          if (!found) continue;
          visited.add(pk);
          nextParent = found;
          break;
        }
        if (!nextParent) break;
        const pk = keyFor({ environmentId: nextParent.environmentId, threadId: nextParent.id });
        const isParentArchived = archived.has(pk) || (nextParent.source?.archivedAt ?? null) !== null;
        const parentEnvKnownOrConnected = known.has(nextParent.environmentId) || connected.has(nextParent.environmentId);
        if (!isParentArchived && parentEnvKnownOrConnected && !isShellSettled(nextParent)) {
          return nextParent;
        }
        cursor = nextParent;
      }
      return null;
    };

    const shellCompatibleWithLineageProject = (shell, shellKey, projectString) => {
      if (!shell || typeof projectString !== "string" || !projectString.trim()) return true;
      const queryTokens = new Set();
      addProjectTokensFromString(projectString, queryTokens);
      if (queryTokens.size === 0) return true;
      const shellTokens = collectShellProjectTokens(shell, projectById, metadataMap.get(shellKey) ?? extractShellMetadataCached(shell));
      if (shellTokens.size === 0) return true;
      const queryOrgRepos = [];
      const queryBare = [];
      for (const token of queryTokens) {
        if (token.includes("/")) queryOrgRepos.push(token);
        else queryBare.push(token);
      }
      const shellOrgRepos = [];
      const shellBare = [];
      for (const token of shellTokens) {
        if (token.includes("/")) shellOrgRepos.push(token);
        else shellBare.push(token);
      }
      if (queryOrgRepos.length > 0 && shellOrgRepos.length > 0) {
        const shellOrgRepoSet = new Set(shellOrgRepos);
        return queryOrgRepos.some((token) => shellOrgRepoSet.has(token));
      }
      if (queryBare.length > 0 && shellBare.length > 0) {
        const shellBareSet = new Set(shellBare);
        return queryBare.some((token) => shellBareSet.has(token));
      }
      return false;
    };

    const findLiveEntryLineageAncestor = (entry) => {
      const rawList = Array.isArray(entry?.lineageKeys)
        ? entry.lineageKeys
        : Array.isArray(entry?.lineage)
          ? entry.lineage
          : null;
      if (!rawList || rawList.length === 0) return null;
      const entryProject = typeof entry?.project === "string" && entry.project.trim()
        ? entry.project.trim()
        : null;
      const seen = new Set();
      // Lineage lists are root-first (e.g. [Inbox, orchestrator, child]); walk from the
      // end backwards so we pick the nearest live ancestor rather than the root.
      for (let i = rawList.length - 1; i >= 0; i -= 1) {
        const raw = rawList[i];
        if (typeof raw !== "string" || !raw.trim()) continue;
        const trimmed = raw.trim();
        let candidateKey = shellByKey.has(trimmed) ? trimmed : null;
        if (!candidateKey) {
          candidateKey = resolveShellKey(trimmed, {
            allowWorktreeSlugs: false,
            environmentId: entry?.environmentId ?? null,
          });
        }
        if (!candidateKey || seen.has(candidateKey)) continue;
        seen.add(candidateKey);
        const found = shellByKey.get(candidateKey);
        if (!found) continue;
        if (entryProject && !shellCompatibleWithLineageProject(found, candidateKey, entryProject)) {
          continue;
        }
        const isFoundArchived = archived.has(candidateKey)
          || (found.source?.archivedAt ?? found.archivedAt ?? null) !== null;
        const isFoundKnown = known.has(found.environmentId) || connected.has(found.environmentId);
        if (!isFoundArchived && isFoundKnown && !isShellSettled(found)) {
          return found;
        }
        const ancestor = findLiveLineageAncestor(found);
        if (ancestor) {
          const ancKey = keyFor({ environmentId: ancestor.environmentId, threadId: ancestor.id });
          if (!entryProject || shellCompatibleWithLineageProject(ancestor, ancKey, entryProject)) {
            return ancestor;
          }
        }
      }
      return null;
    };

    const shellMatchesProject = (shell, shellKey, projectString) => {
      if (!shell || typeof projectString !== "string" || !projectString.trim()) return false;
      const queryTokens = new Set();
      addProjectTokensFromString(projectString, queryTokens);
      if (queryTokens.size === 0) return false;
      const shellTokens = collectShellProjectTokens(shell, projectById, metadataMap.get(shellKey) ?? extractShellMetadataCached(shell));
      if (shellTokens.size === 0) return false;
      const queryOrgRepos = [];
      const queryBare = [];
      for (const token of queryTokens) {
        if (token.includes("/")) queryOrgRepos.push(token);
        else queryBare.push(token);
      }
      const shellOrgRepos = [];
      const shellBare = [];
      for (const token of shellTokens) {
        if (token.includes("/")) shellOrgRepos.push(token);
        else shellBare.push(token);
      }
      // If either side has an org/repo identity, require org/repo to match (never leak across orgs).
      if (queryOrgRepos.length > 0 || shellOrgRepos.length > 0) {
        if (queryOrgRepos.length === 0 || shellOrgRepos.length === 0) return false;
        const shellOrgRepoSet = new Set(shellOrgRepos);
        return queryOrgRepos.some((token) => shellOrgRepoSet.has(token));
      }
      const shellBareSet = new Set(shellBare);
      return queryBare.some((token) => shellBareSet.has(token));
    };

    const findLiveProjectTarget = (projectString, fallbackProjectId = null, extraTokens = null, requiredEnvironmentId = null) => {
      const { liveOrchestratorIndex } = getProjectIndexes();
      return lookupProjectIndex(liveOrchestratorIndex, projectString, fallbackProjectId, extraTokens, requiredEnvironmentId);
    };

    const findProjectAttentionTarget = (projectString, fallbackProjectId = null, extraTokens = null, requiredEnvironmentId = null) => {
      const { liveOrchestratorIndex, liveThreadIndex } = getProjectIndexes();
      return lookupProjectIndex(liveOrchestratorIndex, projectString, fallbackProjectId, extraTokens, requiredEnvironmentId)
        ?? lookupProjectIndex(liveThreadIndex, projectString, fallbackProjectId, extraTokens, requiredEnvironmentId);
    };

    const routedProjectsByThreadKey = new Map();
    const recordRoutedProject = (threadKey, projectString) => {
      if (!threadKey || typeof projectString !== "string" || !projectString.trim()) return;
      let set = routedProjectsByThreadKey.get(threadKey);
      if (!set) {
        set = new Set();
        routedProjectsByThreadKey.set(threadKey, set);
      }
      set.add(projectString.trim());
    };
    const routedTargetsByThreadKey = new Map();
    const recordRoutedTarget = (threadKey, target) => {
      if (!threadKey || !target) return;
      let list = routedTargetsByThreadKey.get(threadKey);
      if (!list) {
        list = [];
        routedTargetsByThreadKey.set(threadKey, list);
      }
      list.push(target);
    };

    for (const entry of attentionEntries) {
      if (!entry || (entry.state !== "needs_input" && entry.state !== "needs_approval" && entry.state !== "both")) continue;
      if (isAttentionEntryExpired(entry, nowMs)) continue;
      let ref = null;
      if (entry.environmentId && entry.threadId) {
        const candidateRef = { environmentId: entry.environmentId, threadId: entry.threadId };
        if (shellByKey.has(keyFor(candidateRef))) {
          ref = candidateRef;
        } else if (entry.threadId.includes("%")) {
          try {
            const decoded = decodeURIComponent(entry.threadId);
            if (decoded !== entry.threadId && shellByKey.has(keyFor({ environmentId: entry.environmentId, threadId: decoded }))) {
              ref = { environmentId: entry.environmentId, threadId: decoded };
            }
          } catch {
            // Ignore malformed percent-encoding.
          }
        }
        if (!ref) {
          const fallbackKey = resolveShellKey(entry.threadId, {
            allowWorktreeSlugs: false,
            environmentId: entry.environmentId,
          });
          if (fallbackKey) {
            const sep = fallbackKey.indexOf(":");
            if (sep > 0 && sep < fallbackKey.length - 1) {
              const resolvedEnv = fallbackKey.slice(0, sep);
              if (resolvedEnv === entry.environmentId) {
                ref = {
                  environmentId: resolvedEnv,
                  threadId: fallbackKey.slice(sep + 1),
                };
              }
            }
          }
        }
        if (!ref) {
          ref = candidateRef;
        }
      } else if (entry.threadId) {
        const resolvedKey = resolveShellKey(entry.threadId, { allowWorktreeSlugs: true });
        if (resolvedKey) {
          const sep = resolvedKey.indexOf(":");
          if (sep > 0 && sep < resolvedKey.length - 1) {
            ref = {
              environmentId: resolvedKey.slice(0, sep),
              threadId: resolvedKey.slice(sep + 1),
            };
          }
        }
      }

      let targetShell = null;
      let targetRef = null;
      let targetWasRolledUp = false;
      if (ref) {
        const directKey = keyFor(ref);
        const directShell = shellByKey.get(directKey) ?? null;
        if (directShell) {
          const isDirectArchived = archived.has(directKey)
            || (directShell.source?.archivedAt ?? directShell.archivedAt ?? null) !== null;
          const isDirectSettled = isShellSettled(directShell);
          const isDirectKnown = known.has(directShell.environmentId)
            || connected.has(directShell.environmentId);
          if (!isDirectArchived && !isDirectSettled && isDirectKnown) {
            targetShell = directShell;
            targetRef = { environmentId: directShell.environmentId, threadId: directShell.id };
          } else if (isDirectKnown) {
            // Route an open question from a settled or archived child to its live ancestor,
            // else keep non-archived settled thread visible in Pending while its environment is known.
            const directTokens = collectShellProjectTokens(directShell, projectById, metadataMap.get(directKey) ?? extractShellMetadataCached(directShell));
            const rolledUp = findLiveLineageAncestor(directShell)
              ?? findLiveProjectTarget(
                entry.project,
                directShell.projectId ?? directShell.source?.projectId,
                directTokens,
              );
            if (rolledUp) {
              targetShell = rolledUp;
              targetRef = { environmentId: rolledUp.environmentId, threadId: rolledUp.id };
              targetWasRolledUp = true;
            } else if (!isDirectArchived && isDirectKnown) {
              targetShell = directShell;
              targetRef = { environmentId: directShell.environmentId, threadId: directShell.id };
            }
          }
        }
      }

      // Root-cause fix (mo-18klbe): when an approval/ADR/ready_for_test/lineage-bearing
      // attention entry points to an ephemeral child pod or missing subagent shell,
      // walk its declared lineage first and then fall back to the project's live
      // orchestrator instead of dropping the attention badge on the floor.
      if (!targetShell) {
        const entryAncestor = findLiveEntryLineageAncestor(entry);
        if (entryAncestor) {
          targetShell = entryAncestor;
          targetRef = { environmentId: entryAncestor.environmentId, threadId: entryAncestor.id };
          targetWasRolledUp = true;
        }
      }
      const isUnifiedBubbledKind =
        entry.state === "needs_approval"
        || entry.state === "both"
        || entry.itemKind === "approval"
        || entry.itemKind === "adr"
        || entry.itemKind === "ready_for_test"
        || (Array.isArray(entry.lineageKeys) && entry.lineageKeys.length > 0);
      const isUnresolvedScopedThread = Boolean(
        entry.threadId && !targetShell && (
          entry.environmentId || latestShellKeyByThreadId.has(entry.threadId)
        )
      );
      if (isUnresolvedScopedThread) {
        if (!isUnifiedBubbledKind || !entry.project) continue;
      }
      const emitTargets = [];
      const seenTargetKeys = new Set();
      const pushTarget = (shell, tRef, { isProjectRouted = false } = {}) => {
        if (!shell || !tRef) return;
        const tk = keyFor(tRef);
        if (seenTargetKeys.has(tk)) return;
        if (
          archived.has(tk)
          || (shell.source?.archivedAt ?? shell.archivedAt ?? null) !== null
        ) return;
        if (isProjectRouted && isShellSettled(shell)) return;
        seenTargetKeys.add(tk);
        emitTargets.push({ shell, ref: tRef, key: tk, isProjectRouted });
      };

      pushTarget(targetShell, targetRef, { isProjectRouted: targetWasRolledUp });

      // When a question specifies a project (e.g. "DynacomSolutions/AiSwitcher") alongside
      // an external thread such as Inbox or a thread in another project, also surface the
      // attention badge on that project's sidebar row (live orchestrator -> deterministic live
      // thread, never a settled thread) without double-counting threads that already belong to
      // the same project (preserving subthread input toggles).
      if (entry.project) {
        const entryEnv = (typeof entry.environmentId === "string" && entry.environmentId.trim()
          ? entry.environmentId.trim()
          : null)
          ?? targetRef?.environmentId
          ?? null;
        const projectTarget = isUnresolvedScopedThread
          ? findLiveProjectTarget(entry.project, null, null, entryEnv)
          : findProjectAttentionTarget(entry.project, null, null, entryEnv);
        if (projectTarget && (!entryEnv || projectTarget.environmentId === entryEnv)) {
          const projRef = { environmentId: projectTarget.environmentId, threadId: projectTarget.id };
          const alreadySameProject = targetShell && targetRef
            && shellMatchesProject(targetShell, keyFor(targetRef), entry.project);
          if (!alreadySameProject) {
            pushTarget(projectTarget, projRef, { isProjectRouted: true });
          }
        }
      }

      if (emitTargets.length === 0) continue;

      const inputKindForEntry = (mKind) => {
        if (mKind === "adr") return { id: `widget-adr:${entry.sourceId}`, kind: "widget_adr" };
        if (mKind === "ready_for_test") return { id: `widget-ready-for-test:${entry.sourceId}`, kind: "widget_ready_for_test" };
        return { id: `widget-attention:${entry.sourceId}`, kind: "widget_attention" };
      };
      const memberList = Array.isArray(entry.members) && entry.members.length > 0 ? entry.members : null;
      let emitKinds;
      if (memberList) {
        const seenEmitIds = new Set();
        emitKinds = [];
        for (const m of memberList) {
          if (!m) continue;
          const spec = m.state === "needs_approval"
            ? { id: `widget-approval:${entry.sourceId}`, kind: "widget_approval" }
            : inputKindForEntry(m.itemKind);
          if (!seenEmitIds.has(spec.id)) {
            seenEmitIds.add(spec.id);
            emitKinds.push(spec);
          }
        }
      } else {
        emitKinds = entry.state === "both"
          ? [
              inputKindForEntry(entry.itemKind),
              { id: `widget-approval:${entry.sourceId}`, kind: "widget_approval" },
            ]
          : entry.state === "needs_approval"
            ? [{ id: `widget-approval:${entry.sourceId}`, kind: "widget_approval" }]
            : [inputKindForEntry(entry.itemKind)];
      }

      for (const target of emitTargets) {
        if (target.isProjectRouted) {
          if (entry.project) {
            recordRoutedProject(target.key, entry.project);
          }
          recordRoutedTarget(target.key, {
            project: entry.project ?? null,
            chatKey: entry.chatKey ?? (ref ? keyFor(ref) : null),
            threadId: entry.threadId ?? ref?.threadId ?? null,
            environmentId: entry.environmentId ?? ref?.environmentId ?? null,
          });
        }
        const title = target.shell.title ?? metadataMap.get(target.key)?.title ?? target.ref.threadId;
        const itemId = entry.itemId ?? entry.questionId ?? entry.approvalId ?? null;
        for (const emit of emitKinds) {
          const scoped = scopedRequest({
            id: emit.id,
            kind: emit.kind,
            ...(entry.questionId ? { questionId: entry.questionId } : {}),
            ...(entry.approvalId ? { approvalId: entry.approvalId } : {}),
            ...(itemId ? { itemId } : {}),
            ...(entry.itemKind ? { itemKind: entry.itemKind } : {}),
            label: entry.label ?? null,
            count: entry.count ?? 1,
            createdAt: entry.updatedAt || 0,
          }, target.ref, title);
          const existing = requests.get(scoped.key);
          if (existing && existing.kind === scoped.kind) {
            requests.set(scoped.key, {
              ...existing,
              count: (existing.count ?? 1) + (scoped.count ?? 1),
              createdAt: Math.max(existing.createdAt || 0, scoped.createdAt || 0),
              label: existing.label ?? scoped.label,
              ...(existing.questionId || scoped.questionId ? { questionId: existing.questionId ?? scoped.questionId } : {}),
              ...(existing.approvalId || scoped.approvalId ? { approvalId: existing.approvalId ?? scoped.approvalId } : {}),
              ...(existing.itemId || scoped.itemId ? { itemId: existing.itemId ?? scoped.itemId } : {}),
              ...(existing.itemKind || scoped.itemKind ? { itemKind: existing.itemKind ?? scoped.itemKind } : {}),
            });
          } else {
            requests.set(scoped.key, scoped);
          }
        }
      }
    }
    if (typeof attentionStore?.setRoutedProjects === "function") {
      attentionStore.setRoutedProjects(routedProjectsByThreadKey);
    }
    if (typeof attentionStore?.setRoutedTargets === "function") {
      attentionStore.setRoutedTargets(routedTargetsByThreadKey);
    }
    const next = [...requests.values()].sort(sortRequests);
    if (next.length === previous.length && next.every((request, index) => {
      const old = previous[index];
      return old.key === request.key
        && old.title === request.title
        && old.kind === request.kind
        && old.isApproval === request.isApproval
        && old.label === request.label
        && old.count === request.count
        && (old.itemId ?? null) === (request.itemId ?? null)
        && (old.itemKind ?? null) === (request.itemKind ?? null);
    })) return previous;
    previous = next;
    latestRequests = next;
    return next;
  });
  if (
    pendingAtom
    && (typeof pendingAtom === "object" || typeof pendingAtom === "function")
    && Object.isExtensible(pendingAtom)
    && !("dispose" in pendingAtom)
  ) {
    pendingAtom.dispose = dispose;
  }
  return pendingAtom;
}

// Opening a chat discovers cards absent from the shell. Keep watching while they are pending.
export function watchTrialOpenCards(React, environmentId, threadId, projection) {
  const metadata = JSON.stringify((projection?.turnItems ?? []).flatMap(item => {
    const kind = item.threadId === threadId && !isAttentionEntryExpired(item) ? optionalCardKind(item) : null;
    return kind ? [{ kind, id: item.id, expiresAt: attentionExpiry(item), createdAt: millis(item.startedAt ?? item.updatedAt) || 0 }] : [];
  }));
  const title = projection?.thread?.title;
  const threadMeta = extractThreadMetadata(projection?.thread, projection);
  const threadMetaKey = JSON.stringify(threadMeta);
  React.useEffect(() => {
    if (environmentId == null || threadId == null) return;
    if (publishThreadMetadata(keyFor({ environmentId, threadId }), threadMeta)) {
      notifyThreadMetadataChanged();
    }
  }, [environmentId, threadId, threadMetaKey]);
  React.useEffect(() => {
    if (metadata === "[]" || environmentId == null || threadId == null) return;
    const token = {};
    const ref = { environmentId, threadId };
    publishOpenCards(token, JSON.parse(metadata).map(request => scopedRequest(request, ref, title)));
    return () => publishOpenCards(token, null);
  }, [environmentId, threadId, metadata, title]);
}

function subscribeRequest(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTrialPendingTarget(React, threadKey) {
  return React.useSyncExternalStore(subscribeRequest, () =>
    selectedRequest?.threadKey === threadKey ? selectedRequest : null, () => null);
}

export function prioritizeTrialQuestion(questions, request) {
  if (request?.kind !== "question") return questions;
  const index = questions.findIndex(question => question.requestId === request.id);
  if (index <= 0) return questions;
  return [questions[index], ...questions.slice(0, index), ...questions.slice(index + 1)];
}

export function trialQuestionKey(ref, id) {
  return ref ? JSON.stringify([ref.environmentId, ref.threadId, id]) : undefined;
}

export function focusTrialQuestion(React, request, questionId) {
  React.useEffect(() => {
    if (request?.kind !== "question" || request.id !== questionId) return;
    const frame = requestAnimationFrame(() => {
      const toggle = document.querySelector(
        `[data-trial-question="${CSS.escape(request.key)}"] [data-pending-user-input-toggle]`);
      if (toggle?.dataset.pendingUserInputToggle === "collapsed") toggle.click();
      toggle?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [request, questionId]);
}

function entryMatches(entry, request) {
  const item = entry.projectedItem?.item;
  return item?.id === request.id || item?.requestId === request.id;
}

export function revealTrialTimelineRequest(React, request, threadKey, rows, hasFallback, listRef, viewportRef, toggleGroup) {
  const revealed = React.useRef(null);
  const index = request && request.kind !== "question" && !isWidgetAttentionKind(request.kind) ? rows.findIndex(row =>
    row.projectedItem?.item.id === request.id ||
    (row.kind === "work" && row.groupedEntries.some(entry => entryMatches(entry, request))) ||
    (row.kind === "work-live" && entryMatches(row.entry, request))) : -1;
  const rowId = rows[index]?.id;
  const group = request?.kind === "approval" && index < 0 && !hasFallback
    ? rows.find(row => row.kind === "work-live" && !row.expanded &&
        row.groupedEntries.some(entry => entryMatches(entry, request)))
    : undefined;
  React.useEffect(() => {
    if (!request || isWidgetAttentionKind(request.kind) || revealed.current === request || (index < 0 && !hasFallback && !group)) return;
    if (group) {
      if (typeof toggleGroup === "function") toggleGroup(group.groupId, group.id);
      return;
    }
    const frame = requestAnimationFrame(async () => {
      const list = listRef.current;
      if (!list) return;
      const root = list.getScrollableNode();
      viewportRef?.current?.navigate?.({ releasesFollow: true });
      if (index >= 0) {
        try {
          await list.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
        } catch {
          return;
        }
      }
      if (selectedRequest !== request || !root?.isConnected) return;
      const card = request.kind === "approval"
        ? root.querySelector(`[data-trial-approval="${CSS.escape(request.id)}"]`)
        : root.querySelector(`[data-timeline-row-id="${CSS.escape(rowId)}"]`);
      if (!card) return;
      if (index < 0) card.scrollIntoView({ block: "nearest" });
      card.querySelector("button, input, select, textarea, a[href]")?.focus({ preventScroll: true });
      revealed.current = request;
    });
    return () => cancelAnimationFrame(frame);
  }, [request, threadKey, index, rowId, group, hasFallback, listRef, viewportRef, toggleGroup]);
}

function selectRequest(request) {
  selectedRequest = { ...request };
  for (const listener of listeners) listener();
}

// Requests come newest first. Group them by thread and keep that order.
export function pendingThreadGroups(requests) {
  const groups = new Map();
  for (const request of requests) {
    const group = groups.get(request.threadKey);
    if (group) group.requests.push(request);
    else groups.set(request.threadKey, { ref: request.ref, title: request.title, requests: [request] });
  }
  return [...groups.values()];
}

function isSyntheticPendingId(id) {
  if (typeof id !== "string") return true;
  const trimmed = id.trim();
  if (!trimmed) return true;
  return trimmed.startsWith("shell-pending:")
    || trimmed.startsWith("widget-attention:")
    || trimmed.startsWith("widget-approval:")
    || trimmed.startsWith("widget-adr:")
    || trimmed.startsWith("widget-ready-for-test:");
}

function resolvePendingJumpItemId(request) {
  if (!request || typeof request !== "object") return null;
  const candidates = [
    request.questionId,
    request.approvalId,
    request.itemId,
    request.requestId,
    request.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() && !isSyntheticPendingId(candidate)) {
      return candidate.trim();
    }
  }
  return null;
}

function resolvePendingJumpKind(request) {
  if (!request || typeof request !== "object") return "question";
  if (request.itemKind === "question") return "question";
  if (
    request.itemKind === "approval"
    || request.kind === "approval"
    || request.kind === "widget_approval"
    || request.kind === "secret_request"
    || request.category === "approval"
    || request.isApproval === true
    || (typeof request.approvalId === "string" && request.approvalId.trim().length > 0)
  ) {
    return "approval";
  }
  return "question";
}

// Opening a thread from Pending focuses its newest request and jumps to its transcript card.
export function selectPendingThread(thread) {
  const request = latestRequests.find((item) =>
    item.ref.environmentId === thread.environmentId && item.ref.threadId === thread.id);
  if (request) {
    selectRequest(request);
    requestTranscriptJump({
      environmentId: request.ref.environmentId,
      threadId: request.ref.threadId,
      chatKey: request.threadKey,
      kind: resolvePendingJumpKind(request),
      id: resolvePendingJumpItemId(request),
      label: request.label ?? null,
    });
  }
}

// Guard against settling a thread that still has an open Momento question or pending user question.
export function hasOpenPendingQuestion(refOrKey) {
  if (!refOrKey) return false;
  const isRealQuestion = (item) => (
    !item?.synthetic
    && !String(item?.id ?? "").startsWith("shell-pending:")
    && (isWidgetAttentionKind(item.kind) || item.kind === "question")
  );
  if (typeof refOrKey === "object") {
    const envId = refOrKey.environmentId;
    const threadId = refOrKey.threadId ?? refOrKey.id;
    if (typeof envId !== "string" || !envId || typeof threadId !== "string" || !threadId) return false;
    return latestRequests.some((item) =>
      item.ref?.environmentId === envId
      && item.ref?.threadId === threadId
      && isRealQuestion(item));
  }
  if (typeof refOrKey !== "string") return false;
  return latestRequests.some((item) =>
    item.threadKey === refOrKey && isRealQuestion(item));
}

function requestSummary(requests) {
  if (requests.length === 1 && isWidgetAttentionKind(requests[0].kind)) {
    const req = requests[0];
    const defaultLabel = labels[req.kind] ?? labels.widget_attention;
    if (req.label) return req.label;
    return req.count > 1 ? `${defaultLabel} (${req.count})` : defaultLabel;
  }
  const kinds = [...new Set(requests.map((request) =>
    (isWidgetAttentionKind(request.kind) && request.label)
      ? request.label
      : (labels[request.kind] ?? "Input request")))];
  return requests.length > 1 ? `${requests.length} requests` : kinds[0];
}

// A pending thread outside the sidebar list (for example in another project).
export function pendingFallbackRow({ jsx, group, labelsById, navigate, current }) {
  const environment = labelsById.get(group.ref.environmentId) ?? group.ref.environmentId;
  return jsx.jsx("li", {
    "data-thread-selection-safe": true,
    className: "mx-0.5 list-none",
    children: jsx.jsxs("button", {
      type: "button",
      "data-sidebar-row": "pending:" + group.requests[0].threadKey,
      "data-sidebar-parent": "shelf:pending",
      "aria-current": current || undefined,
      className: "flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left "
        + "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 "
        + (current ? "bg-sidebar-row-active text-sidebar-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-row-hover"),
      onClick: () => {
        selectRequest(group.requests[0]);
        const first = group.requests[0];
        requestTranscriptJump({
          environmentId: group.ref.environmentId,
          threadId: group.ref.threadId,
          chatKey: first?.threadKey ?? null,
          kind: resolvePendingJumpKind(first),
          id: resolvePendingJumpItemId(first),
          label: first?.label ?? null,
        });
        void navigate(group.ref);
      },
      children: [
        jsx.jsx("span", { className: "w-full truncate text-sm", children: group.title }),
        jsx.jsx("span", {
          className: "w-full truncate text-xs text-sidebar-muted-foreground",
          children: `${requestSummary(group.requests)} · ${environment}`,
        }),
      ],
    }),
  }, "pending:" + group.requests[0].threadKey);
}
