// Layer 3: Thin T3 adapter mounting the Ergon v6 left scroll-rail inside ReadOnlyThreadTimeline.
// Connects LegendList virtualization, Momento-agnostic marker attribution (postMessage ->
// htmlRender metadata -> thread-link/repo-slug inference -> widget-attention sync),
// and T3 project favicon resolution.

import {
  DEFAULT_JUMP_OFFSET,
  MIN_RAIL_PANE_WIDTH,
  buildRailModel,
  computeViewportBand,
  createMarkerCache,
  isSafeIconUrl,
  normaliseTimelineMarker,
  resolveSeenTransitions,
} from "./transcript-rail-core.mjs";
import { createTranscriptRailView } from "./transcript-rail-view.mjs";
import { subscribeTimelineMarkerEvents } from "./t3-composer-bridge.mjs";
import { getWidgetAttentionStore } from "./widget-attention.mjs";

import { readEventEnvelope } from "./structured-envelopes.mjs";
import { formatStopHookLabel, isStopHookEvent, normalizeStopHookEvent } from "./stop-hook-event.mjs";
import { inferLegacyMarker } from "./legacy/rail-source.mjs";
import { projectKeyForProject, repoSlugsForProject, extractRowText, formatRowTimestamp } from "./rail-source.mjs";

const INBOX_TITLE_RE = /^inbox(?:\b|\s|$)/i;

function railPreviewText(envelope, row) {
  if (isStopHookEvent(envelope)) {
    const stopHook = normalizeStopHookEvent(envelope);
    return stopHook.reason || formatStopHookLabel(stopHook.gateId);
  }
  if (typeof envelope?.summary === "string" && envelope.summary.trim()) {
    return envelope.summary;
  }
  return extractRowText(row);
}
const USER_MOVE_EVENTS = Object.freeze(["wheel", "touchmove", "pointerdown", "keydown"]);
const EMPTY_RAIL_LIST = Object.freeze([]);
const THREAD_LOOKUP_CACHE = new WeakMap();
const INBOX_THREAD_LOOKUP_CACHE = new WeakMap();
let lastInboxThreadLookupState = null;

let sharedMarkerCache = null;
export function getSharedMarkerCache() {
  if (!sharedMarkerCache) {
    sharedMarkerCache = createMarkerCache();
  }
  return sharedMarkerCache;
}

// Per-thread seen sourceId sets (in-memory for the session, matching Ergon v6 `tlSeen`).
// Bounded with LRU eviction across threads and per-thread source IDs to prevent
// unbounded growth over multi-hour sessions.
const MAX_SEEN_THREADS = 64;
const MAX_SEEN_PER_THREAD = 500;
const seenByThread = new Map();
function getSeenSet(threadKey) {
  const key = threadKey || "__default__";
  let set = seenByThread.get(key);
  if (set) {
    seenByThread.delete(key);
    seenByThread.set(key, set);
    return set;
  }
  set = new Set();
  seenByThread.set(key, set);
  while (seenByThread.size > MAX_SEEN_THREADS) {
    const oldestKey = seenByThread.keys().next().value;
    if (oldestKey === undefined) break;
    seenByThread.delete(oldestKey);
  }
  return set;
}

export function markRailSourceSeen(threadKey, sourceId) {
  if (!sourceId) return;
  const seenSet = getSeenSet(threadKey);
  if (seenSet.has(sourceId)) {
    seenSet.delete(sourceId);
  }
  seenSet.add(sourceId);
  while (seenSet.size > MAX_SEEN_PER_THREAD) {
    const oldestId = seenSet.values().next().value;
    if (oldestId === undefined) break;
    seenSet.delete(oldestId);
  }
}

export function getRailSeenStatsForTest() {
  let totalSources = 0;
  for (const set of seenByThread.values()) totalSources += set.size;
  return { threads: seenByThread.size, totalSources };
}

export function resetRailSeenForTest() {
  seenByThread.clear();
}

export function isInboxThreadShell(thread) {
  return typeof thread?.title === "string" && INBOX_TITLE_RE.test(thread.title.trim());
}

function threadMatchesKey(thread, trimmedKey) {
  if (!thread) return false;
  const id = thread.id ?? thread.threadId;
  if (!id) return false;
  const key = thread.environmentId ? `${thread.environmentId}:${id}` : String(id);
  return key === trimmedKey || String(id) === trimmedKey;
}

export function detectInboxThread(threadKey, threadShells) {
  if (typeof threadKey !== "string" || !threadKey.trim() || !Array.isArray(threadShells)) {
    return false;
  }
  const trimmedKey = threadKey.trim();
  for (let i = 0; i < threadShells.length; i += 1) {
    const thread = threadShells[i];
    if (threadMatchesKey(thread, trimmedKey)) {
      return isInboxThreadShell(thread);
    }
  }
  return false;
}

export function faviconLookupKey(project) {
  if (!project || typeof project !== "object") return "";
  return `${project.environmentId ?? ""}\0${project.workspaceRoot ?? ""}\0${project.faviconPath ?? ""}`;
}

function isExplicitRepoSlug(value) {
  return typeof value === "string" && /^[^/\s]+(?:\/[^/\s]+)+$/.test(value.trim());
}

function appendToMultiMap(map, key, value) {
  if (!key) return;
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value)) list.push(value);
}

export function buildProjectLookup(projects) {
  const byId = new Map();
  const byIdAll = new Map();
  const byKeyLower = new Map();
  const byTitleLower = new Map();
  const byRepoLower = new Map();
  const byKeyAll = new Map();
  const byTitleAll = new Map();
  const byRepoAll = new Map();

  for (const project of Array.isArray(projects) ? projects : []) {
    if (!project || typeof project !== "object") continue;
    if (project.id) {
      byId.set(String(project.id), project);
      appendToMultiMap(byIdAll, String(project.id), project);
    }
    const key = projectKeyForProject(project);
    if (key) {
      const lower = key.toLowerCase();
      if (!byKeyLower.has(lower)) byKeyLower.set(lower, project);
      appendToMultiMap(byKeyAll, lower, project);
    }
    if (typeof project.title === "string" && project.title.trim()) {
      const lower = project.title.trim().toLowerCase();
      if (!byTitleLower.has(lower)) byTitleLower.set(lower, project);
      appendToMultiMap(byTitleAll, lower, project);
    }
    for (const repoCandidate of repoSlugsForProject(project)) {
      const lower = repoCandidate.toLowerCase();
      if (!byRepoLower.has(lower)) byRepoLower.set(lower, project);
      appendToMultiMap(byRepoAll, lower, project);
    }
  }

  function findAll({ environmentId = null, projectId = null, projectKey = null, sourceId = null, label = null } = {}) {
    if (environmentId && projectId) {
      const projects = byIdAll.get(String(projectId)) ?? [];
      // Older snapshots omit environmentId. Only trust an unambiguous match.
      if (projects.length === 1 && !projects[0].environmentId) return projects;
      return projects.filter(project => project.environmentId === environmentId);
    }
    const collect = (items) => {
      const out = [];
      const seen = new Set();
      for (const proj of items) {
        if (proj && !seen.has(proj)) {
          seen.add(proj);
          out.push(proj);
        }
      }
      return out;
    };

    const candidates = [projectKey, sourceId, label]
      .filter((c) => typeof c === "string" && c.trim())
      .map((c) => c.trim().toLowerCase());

    // Return matches from the strongest tier only so two projects sharing a
    // title (e.g. OrgA/website vs OrgB/website) never steal each other's logos.
    if (projectId && byId.has(String(projectId))) {
      const direct = byId.get(String(projectId));
      const directSlugs = repoSlugsForProject(direct).map((s) => s.toLowerCase());
      const sameRepo = directSlugs.flatMap((slug) => byRepoAll.get(slug) ?? []);
      return collect([direct, ...sameRepo]);
    }

    const repoMatches = collect(candidates.flatMap((lower) => byRepoAll.get(lower) ?? []));
    if (repoMatches.length > 0) return repoMatches;

    // Never fall back to key/title matching when the caller specified an
    // explicit owner/name slug that matched no registered repository.
    if (isExplicitRepoSlug(projectKey) || isExplicitRepoSlug(sourceId)) {
      return [];
    }

    const keyMatches = collect(candidates.flatMap((lower) => byKeyAll.get(lower) ?? []));
    if (keyMatches.length > 0) return keyMatches;

    const titleMatches = collect(candidates.flatMap((lower) => byTitleAll.get(lower) ?? []));
    if (titleMatches.length > 1) {
      // Group projects that share any repo slug (e.g. same repo on two nodes
      // where one node's folder name differs from its GitHub nameWithOwner).
      const parent = new Map();
      const findRoot = (slug) => {
        if (!parent.has(slug)) parent.set(slug, slug);
        let root = slug;
        while (parent.get(root) !== root) root = parent.get(root);
        let cur = slug;
        while (cur !== root) {
          const next = parent.get(cur);
          parent.set(cur, root);
          cur = next;
        }
        return root;
      };
      const projectSlugs = titleMatches.map((proj) => repoSlugsForProject(proj).map((slug) => slug.toLowerCase()));
      for (const slugs of projectSlugs) {
        if (slugs.length === 0) continue;
        const firstRoot = findRoot(slugs[0]);
        for (let i = 1; i < slugs.length; i += 1) {
          const otherRoot = findRoot(slugs[i]);
          if (otherRoot !== firstRoot) parent.set(otherRoot, firstRoot);
        }
      }
      const distinctRoots = new Set();
      for (const slugs of projectSlugs) {
        if (slugs.length > 0) distinctRoots.add(findRoot(slugs[0]));
      }
      // Never pick arbitrarily when multiple distinct repos share the same title/basename
      // (e.g. DynacomSolutions/.cluster vs ThomasMcFarlane/.cluster).
      if (distinctRoots.size > 1) return [];
    }
    return titleMatches;
  }

  return {
    byId,
    byKeyLower,
    byTitleLower,
    byRepoLower,
    findAll,
    findUniqueById(projectId) {
      const matches = byIdAll.get(String(projectId));
      return matches?.length === 1 ? matches[0] : null;
    },
    find(query = {}) {
      return findAll(query)[0] ?? null;
    },
  };
}

function sameThreadLookupProjection(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    (a.id ?? a.threadId ?? null) === (b.id ?? b.threadId ?? null)
    && (a.environmentId ?? null) === (b.environmentId ?? null)
    && (a.projectId ?? null) === (b.projectId ?? null)
    && (a.title ?? null) === (b.title ?? null)
  );
}

export function buildThreadLookup(threadShells) {
  if (Array.isArray(threadShells) && THREAD_LOOKUP_CACHE.has(threadShells)) {
    return THREAD_LOOKUP_CACHE.get(threadShells);
  }
  const byKey = new Map();
  const byId = new Map();
  for (const thread of Array.isArray(threadShells) ? threadShells : []) {
    if (!thread) continue;
    const id = thread.id ?? thread.threadId;
    if (!id) continue;
    if (thread.environmentId) {
      byKey.set(`${thread.environmentId}:${id}`, thread);
    }
    // A bare thread ID cannot select between environments.
    const key = String(id);
    byId.set(key, byId.has(key) ? null : thread);
  }
  const lookup = { byKey, byId };
  if (Array.isArray(threadShells)) {
    THREAD_LOOKUP_CACHE.set(threadShells, lookup);
  }
  return lookup;
}

function buildIncrementalInboxThreadLookup(threadShells) {
  if (!Array.isArray(threadShells) || threadShells.length === 0) {
    return buildThreadLookup(EMPTY_RAIL_LIST);
  }
  if (INBOX_THREAD_LOOKUP_CACHE.has(threadShells)) {
    return INBOX_THREAD_LOOKUP_CACHE.get(threadShells);
  }
  if (lastInboxThreadLookupState && lastInboxThreadLookupState.shells.length === threadShells.length) {
    const prevShells = lastInboxThreadLookupState.shells;
    let changed = false;
    for (let i = 0; i < threadShells.length; i += 1) {
      if (threadShells[i] === prevShells[i]) continue;
      if (!sameThreadLookupProjection(threadShells[i], prevShells[i])) {
        changed = true;
        break;
      }
    }
    if (!changed) {
      const reused = lastInboxThreadLookupState.lookup;
      lastInboxThreadLookupState = { shells: threadShells, lookup: reused };
      INBOX_THREAD_LOOKUP_CACHE.set(threadShells, reused);
      return reused;
    }
  }
  const lookup = buildThreadLookup(threadShells);
  lastInboxThreadLookupState = { shells: threadShells, lookup };
  INBOX_THREAD_LOOKUP_CACHE.set(threadShells, lookup);
  return lookup;
}

/**
 * Resolve a project icon URL from T3's favicon cache, project metadata, or validated iconUrl.
 */
export function resolveProjectIconUrl({
  source,
  projectLookup,
  faviconCache = null,
  resolvedFavicons = null,
}) {
  const query = {
    environmentId: source?.environmentId ?? null,
    projectId: source?.projectId ?? null,
    projectKey: source?.projectKey ?? null,
    sourceId: source?.sourceId ?? null,
    label: source?.label ?? null,
  };
  const candidates =
    typeof projectLookup?.findAll === "function"
      ? projectLookup.findAll(query)
      : [projectLookup?.find?.(query)].filter(Boolean);

  for (const project of candidates) {
    if (!project) continue;
    if (resolvedFavicons && typeof resolvedFavicons.get === "function") {
      const resolved = resolvedFavicons.get(faviconLookupKey(project));
      if (typeof resolved === "string" && isSafeIconUrl(resolved)) {
        return resolved;
      }
    }
    if (faviconCache && typeof faviconCache.peek === "function") {
      try {
        const cached = faviconCache.peek({
          environmentId: project.environmentId,
          cwd: project.workspaceRoot,
          faviconPath: project.faviconPath,
        });
        if (typeof cached === "string" && isSafeIconUrl(cached)) {
          return cached;
        }
      } catch {
        // Ignore favicon cache errors.
      }
    }
    if (typeof project.iconUrl === "string" && isSafeIconUrl(project.iconUrl)) {
      return project.iconUrl;
    }
  }

  if (typeof source?.iconUrl === "string" && isSafeIconUrl(source.iconUrl)) {
    return source.iconUrl;
  }

  return null;
}

// Keep project identities separate from chat keys, which also use "environment:id".
function projectAttentionKey(environmentId, projectId) {
  return `project\0${environmentId}\0${projectId}`;
}

/**
 * Collect the set of project/source identifiers currently requiring owner attention
 * from the widget-attention store.
 */
export function collectNeedsAttentionIds(attentionEntries, threadLookup, projectLookup) {
  const needsIds = new Set();
  for (const entry of Array.isArray(attentionEntries) ? attentionEntries : []) {
    if (!entry || entry.state !== "needs_input") continue;
    if (entry.sourceId) needsIds.add(String(entry.sourceId).toLowerCase());
    if (entry.chatKey) needsIds.add(String(entry.chatKey).toLowerCase());
    if (entry.threadId) needsIds.add(String(entry.threadId).toLowerCase());

    const chatKey = entry.chatKey || (entry.environmentId && entry.threadId
      ? `${entry.environmentId}:${entry.threadId}` : null);
    const thread = chatKey
      ? threadLookup?.byKey?.get(chatKey)
      : threadLookup?.byId?.get(entry.threadId);
    if (entry.environmentId && thread?.environmentId && entry.environmentId !== thread.environmentId) continue;
    const environmentId = entry.environmentId ?? thread?.environmentId;
    const projectId = entry.projectId ?? thread?.projectId;
    if (!projectId) continue;
    if (environmentId) needsIds.add(projectAttentionKey(environmentId, projectId));

    // Legacy markers lack an environment. Only publish unambiguous aliases.
    const project = projectLookup?.findUniqueById(projectId);
    if (!project || (environmentId && project.environmentId && project.environmentId !== environmentId)) continue;
    needsIds.add(String(projectId).toLowerCase());
    for (const label of new Set([projectKeyForProject(project), project.title])) {
      if (typeof label !== "string" || !label.trim()) continue;
      const candidates = projectLookup.findAll({ label });
      if (candidates.length === 1 && candidates[0] === project) needsIds.add(label.trim().toLowerCase());
    }
  }
  return needsIds;
}

function markerFromEnvelope(row, envelope, projectLookup) {
  const { source } = envelope;
  if (
    !source
    || typeof source !== "object"
    || typeof source.environmentId !== "string"
    || !source.environmentId.trim()
    || typeof source.projectId !== "string"
    || !source.projectId.trim()
  ) {
    return null;
  }
  const environmentId = source.environmentId.trim();
  const projectId = source.projectId.trim();
  const project = projectLookup.find({ ...source, environmentId, projectId });
  const projectKey = projectKeyForProject(project);
  const summary = railPreviewText(envelope, row);
  return normaliseTimelineMarker({
    sourceId: `${environmentId}:${projectId}`,
    environmentId,
    label: project?.title || projectKey || projectId,
    state: "seen",
    summary,
    timestamp: formatRowTimestamp(row.createdAt),
    projectId,
    projectKey,
  });
}

function applyNeedsAttentionOverride(marker, needsIds) {
  if (!marker || !needsIds || needsIds.size === 0) return marker;
  if (marker.environmentId && marker.projectId) {
    return needsIds.has(projectAttentionKey(marker.environmentId, marker.projectId))
      ? { ...marker, state: "needs" }
      : marker;
  }
  const candidates = [marker.sourceId, marker.projectKey, marker.label]
    .filter((v) => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  for (const key of candidates) {
    if (needsIds.has(key)) {
      return { ...marker, state: "needs" };
    }
  }
  return marker;
}

/**
 * Convert T3 timeline rows into Layer 1 rail entries.
 * Only attaches project source markers when `includeIcons` is true (Inbox threads).
 */
export function mapT3RowsToRailEntries({
  rows,
  threadKey,
  activeThreadEnvironmentId = null,
  includeIcons = false,
  markerCache = null,
  projects = [],
  threadShells = [],
  threadLookup: providedThreadLookup = null,
  attentionEntries = [],
  faviconCache = null,
  resolvedFavicons = null,
}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const projectLookup = includeIcons ? buildProjectLookup(projects) : null;
  const threadLookup = includeIcons ? (providedThreadLookup ?? buildThreadLookup(threadShells)) : null;
  const needsIds = includeIcons
    ? collectNeedsAttentionIds(attentionEntries, threadLookup, projectLookup)
    : null;

  const entries = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    if (!row || typeof row !== "object") continue;

    const envelope = readEventEnvelope(row);
    if (includeIcons) {
      let marker = envelope ? markerFromEnvelope(row, envelope, projectLookup) : null;

      // Explicit t3.widget.v1 timeline_marker cached by threadKey:rowId or threadKey:attachmentId.
      if (envelope === undefined && markerCache) {
        if (row.id) {
          marker = markerCache.get(`${threadKey}:${row.id}`);
        }
        if (!marker && row.kind === "html-render" && row.htmlRender?.attachmentId) {
          marker = markerCache.get(`${threadKey}:att:${row.htmlRender.attachmentId}`);
        }
      }
      if (!marker && envelope === undefined) {
        marker = inferLegacyMarker(row, activeThreadEnvironmentId, threadKey, threadLookup, projectLookup);
      }

      if (marker) {
        const resolvedIconUrl = resolveProjectIconUrl({
          source: marker,
          projectLookup,
          faviconCache,
          resolvedFavicons,
        });
        entries.push({
          id: row.id || `row-${rowIndex}`,
          rowIndex,
          role: "anchor",
          text: marker.summary || marker.label,
          source: {
            ...marker,
            iconUrl: resolvedIconUrl,
          },
        });
        continue;
      }
    }

    if (row.kind === "message") {
      const role = row.message?.role;
      if (role === "user" || role === "assistant") {
        entries.push({
          id: row.id || `row-${rowIndex}`,
          rowIndex,
          role,
          text: railPreviewText(envelope, row),
          source: null,
        });
      }
    } else if (row.kind === "sent-message") {
      entries.push({
        id: row.id || `row-${rowIndex}`,
        rowIndex,
        role: "assistant",
        text: railPreviewText(envelope, row),
        source: null,
      });
    } else if (row.kind === "html-render" && !includeIcons) {
      const title = railPreviewText(envelope, row);
      if (title) {
        entries.push({
          id: row.id || `row-${rowIndex}`,
          rowIndex,
          role: "assistant",
          text: title,
          source: null,
        });
      }
    }
  }

  // Priority 4: Widget-attention sync upgrades only the latest matching entry per
  // sourceId to `needs`, and only when that sourceId has no explicit `needs` turn.
  // Explicit per-item `needs` markers from Priority 1 are always preserved verbatim.
  if (includeIcons && needsIds && needsIds.size > 0) {
    const sourcesWithExplicitNeeds = new Set();
    const latestEntryBySource = new Map();
    for (let i = 0; i < entries.length; i++) {
      const src = entries[i].source;
      if (!src?.sourceId) continue;
      if (src.state === "needs") {
        sourcesWithExplicitNeeds.add(src.sourceId);
      }
      latestEntryBySource.set(src.sourceId, i);
    }
    for (const [sourceId, entryIndex] of latestEntryBySource.entries()) {
      if (sourcesWithExplicitNeeds.has(sourceId)) continue;
      const entry = entries[entryIndex];
      if (!entry.source || entry.source.state === "needs") continue;
      entry.source = applyNeedsAttentionOverride(entry.source, needsIds);
    }
  }

  return entries;
}

function computeVisibleRangeFromLegendList(listRef, rowCount) {
  const list = listRef?.current;
  const state = list?.getState?.();
  const scrollNode = list?.getScrollableNode?.() ?? null;
  if (!state || !scrollNode || rowCount <= 0) return null;

  const viewportTop = scrollNode.getBoundingClientRect?.().top ?? 0;
  const viewportHeight = scrollNode.clientHeight || scrollNode.getBoundingClientRect?.().height || 0;
  if (viewportHeight <= 0) return null;
  const viewportBottom = viewportTop + viewportHeight;

  const startBuf = Math.max(0, Number(state.startBuffered ?? 0));
  const endBuf = Math.min(rowCount - 1, Number(state.endBuffered ?? rowCount - 1));

  let firstRow = -1;
  let endRow = -1;
  let firstCurrentRow = -1;
  const rowTops = new Map();

  for (let i = startBuf; i <= endBuf; i++) {
    const el = state.elementAtIndex?.(i);
    if (!el || typeof el.getBoundingClientRect !== "function") continue;
    const rect = el.getBoundingClientRect();
    rowTops.set(i, rect.top);
    if (firstRow === -1 && rect.bottom > viewportTop) {
      firstRow = i;
    }
    if (firstCurrentRow === -1 && rect.bottom > viewportTop + DEFAULT_JUMP_OFFSET + 1) {
      firstCurrentRow = i;
    }
    if (rect.top < viewportBottom) {
      endRow = i + 1;
    }
  }

  if (firstRow === -1) {
    // Fallback to LegendList virtual scroll positions when DOM elements are unmeasured.
    const scrollTop = scrollNode.scrollTop ?? state.scroll ?? 0;
    let first = 0;
    let last = rowCount;
    for (let i = 0; i < rowCount; i++) {
      const pos = state.positionAtIndex?.(i);
      const size = state.sizeAtIndex?.(i) ?? 90;
      if (pos == null) continue;
      if (pos + size > scrollTop) {
        first = i;
        break;
      }
    }
    for (let i = first; i < rowCount; i++) {
      const pos = state.positionAtIndex?.(i);
      if (pos != null && pos >= scrollTop + viewportHeight) {
        last = i;
        break;
      }
    }
    firstRow = first;
    endRow = Math.max(first + 1, last);
    firstCurrentRow = first;
  }

  return {
    firstRow,
    endRow: Math.max(firstRow, endRow),
    firstCurrentRow: firstCurrentRow === -1 ? firstRow : firstCurrentRow,
    viewportTop,
    viewportBottom,
    rowTops,
  };
}

/**
 * React component mounted inside ReadOnlyThreadTimeline replacing upstream minimap `c1`.
 */
export function T3TranscriptRail({
  React,
  jsx,
  railRef = null,
  containerRef = null,
  listRef = null,
  rows = [],
  threadKey = "",
  activeThreadEnvironmentId = null,
  projectsAtom = null,
  threadShellsAtom = null,
  useAtomValue = null,
  faviconCache = null,
  faviconAtomFamily = null,
  atomRegistry = null,
  onBeforeJump = null,
  onWheel = null,
  markerCache = getSharedMarkerCache(),
  attentionStore = getWidgetAttentionStore(),
}) {
  const {
    useCallback,
    useEffect,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
  } = React;

  const projects = typeof useAtomValue === "function" && projectsAtom ? useAtomValue(projectsAtom) : [];
  const threadShells =
    typeof useAtomValue === "function" && threadShellsAtom ? useAtomValue(threadShellsAtom) : [];

  const subscribeAttention = useCallback(
    (listener) => attentionStore?.subscribe?.(listener) ?? (() => {}),
    [attentionStore],
  );
  const getAttentionSnapshot = useCallback(
    () => attentionStore?.getSnapshot?.() ?? [],
    [attentionStore],
  );
  const attentionEntries = useSyncExternalStore(
    subscribeAttention,
    getAttentionSnapshot,
    getAttentionSnapshot,
  );

  const [markerRevision, setMarkerRevision] = useState(0);
  const [faviconRevision, setFaviconRevision] = useState(0);
  const resolvedFaviconsRef = useRef(new Map());
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const userMovedRef = useRef(false);
  const modelRef = useRef({ turns: [], intervals: 0, srcTurns: [], naturalHeight: 0 });
  const activeIndexRef = useRef(-1);
  const rafRef = useRef(0);
  const onBeforeJumpRef = useRef(onBeforeJump);
  const onWheelRef = useRef(onWheel);
  onBeforeJumpRef.current = onBeforeJump;
  onWheelRef.current = onWheel;
  // Keep large per-render arrays/lookups on a mutable ref so V8 never context-allocates
  // them into the shared closure scope retained by useCallback / useSyncExternalStore.
  const latestRailDataRef = useRef({
    rows: EMPTY_RAIL_LIST,
    projects: EMPTY_RAIL_LIST,
    threadShells: EMPTY_RAIL_LIST,
    effectiveProjects: EMPTY_RAIL_LIST,
    effectiveAttentionEntries: EMPTY_RAIL_LIST,
    effectiveThreadLookup: null,
    faviconTargets: EMPTY_RAIL_LIST,
    srcTurns: EMPTY_RAIL_LIST,
  });
  latestRailDataRef.current.rows = rows;
  latestRailDataRef.current.projects = projects;
  latestRailDataRef.current.threadShells = threadShells;

  const lastThreadMatchIdxRef = useRef(-1);
  const isInbox = useMemo(() => {
    const currentShells = latestRailDataRef.current.threadShells;
    if (typeof threadKey !== "string" || !threadKey.trim() || !Array.isArray(currentShells)) {
      return false;
    }
    const trimmedKey = threadKey.trim();
    const cachedIdx = lastThreadMatchIdxRef.current;
    if (cachedIdx >= 0 && cachedIdx < currentShells.length && threadMatchesKey(currentShells[cachedIdx], trimmedKey)) {
      return isInboxThreadShell(currentShells[cachedIdx]);
    }
    for (let i = 0; i < currentShells.length; i += 1) {
      if (threadMatchesKey(currentShells[i], trimmedKey)) {
        lastThreadMatchIdxRef.current = i;
        return isInboxThreadShell(currentShells[i]);
      }
    }
    lastThreadMatchIdxRef.current = -1;
    return false;
  }, [threadKey, threadShells]);

  // Subscribe to generic t3.widget.v1 timeline_marker postMessage events.
  useEffect(() => {
    return subscribeTimelineMarkerEvents(({ marker, attachmentId, rowId, threadKey: eventThreadKey }) => {
      if (eventThreadKey && threadKey && eventThreadKey !== threadKey) return;
      const targetKey = eventThreadKey || threadKey;
      if (!targetKey || !marker) return;
      let changed = false;
      if (rowId && markerCache.set(`${targetKey}:${rowId}`, marker)) {
        changed = true;
      }
      if (attachmentId && markerCache.set(`${targetKey}:att:${attachmentId}`, marker)) {
        changed = true;
      }
      if (changed) {
        setMarkerRevision((n) => n + 1);
      }
    });
  }, [threadKey, markerCache]);

  // Hydrate IndexedDB-backed favicon cache on mount so cached project logos resolve immediately.
  useEffect(() => {
    if (!isInbox || !faviconCache || typeof faviconCache.hydrate !== "function") return;
    let cancelled = false;
    Promise.resolve(faviconCache.hydrate())
      .then(() => {
        if (!cancelled) setFaviconRevision((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isInbox, faviconCache]);

  const effectiveProjects = isInbox ? projects : EMPTY_RAIL_LIST;
  const effectiveAttentionEntries = isInbox ? attentionEntries : EMPTY_RAIL_LIST;
  const effectiveFaviconCache = isInbox ? faviconCache : null;
  const effectiveFaviconRevision = isInbox ? faviconRevision : 0;
  latestRailDataRef.current.effectiveProjects = effectiveProjects;
  latestRailDataRef.current.effectiveAttentionEntries = effectiveAttentionEntries;
  const effectiveThreadLookup = useMemo(
    () => (isInbox ? buildIncrementalInboxThreadLookup(latestRailDataRef.current.threadShells) : null),
    [isInbox, isInbox ? threadShells : EMPTY_RAIL_LIST],
  );
  latestRailDataRef.current.effectiveThreadLookup = effectiveThreadLookup;

  const model = useMemo(() => {
    const railData = latestRailDataRef.current;
    const entries = mapT3RowsToRailEntries({
      rows: railData.rows,
      threadKey,
      activeThreadEnvironmentId,
      includeIcons: isInbox,
      markerCache,
      projects: railData.effectiveProjects,
      threadLookup: railData.effectiveThreadLookup,
      attentionEntries: railData.effectiveAttentionEntries,
      faviconCache: effectiveFaviconCache,
      resolvedFavicons: resolvedFaviconsRef.current,
    });
    // Only a user scroll that marks a source seen needs a persistent set.
    // Opening an ordinary thread must not retain its key for the session.
    return buildRailModel(entries, seenByThread.get(threadKey || "__default__"));
  }, [
    rows,
    threadKey,
    activeThreadEnvironmentId,
    isInbox,
    markerCache,
    effectiveProjects,
    effectiveThreadLookup,
    effectiveAttentionEntries,
    effectiveFaviconCache,
    markerRevision,
    effectiveFaviconRevision,
  ]);
  latestRailDataRef.current.srcTurns = model.srcTurns;

  // Subscribe to upstream project-favicon atoms ($8n) for every project shown on the rail
  // so project logos load asynchronously even if the sidebar row has not been scrolled into view.
  const faviconTargets = useMemo(() => {
    const railData = latestRailDataRef.current;
    const currentProjects = railData.projects;
    const currentSrcTurns = railData.srcTurns;
    if (!isInbox || !currentSrcTurns.length || !Array.isArray(currentProjects) || currentProjects.length === 0) {
      return EMPTY_RAIL_LIST;
    }
    const lookup = buildProjectLookup(currentProjects);
    const byKey = new Map();
    for (const turn of currentSrcTurns) {
      const src = turn.source;
      if (!src) continue;
      for (const proj of lookup.findAll({
        environmentId: src.environmentId ?? null,
        projectId: src.projectId ?? null,
        projectKey: src.projectKey ?? null,
        sourceId: src.sourceId ?? null,
        label: src.label ?? null,
      })) {
        if (!proj?.environmentId || !proj?.workspaceRoot) continue;
        const key = faviconLookupKey(proj);
        if (!byKey.has(key)) byKey.set(key, proj);
      }
    }
    return [...byKey.values()];
  }, [isInbox, model.srcTurns, projects]);
  latestRailDataRef.current.faviconTargets = faviconTargets;

  const faviconTargetsSignature = useMemo(
    () => latestRailDataRef.current.faviconTargets.map(faviconLookupKey).join("\n"),
    [faviconTargets],
  );

  useEffect(() => {
    const currentTargets = latestRailDataRef.current.faviconTargets;
    const activeKeys = new Set(currentTargets.map(faviconLookupKey));
    for (const existingKey of [...resolvedFaviconsRef.current.keys()]) {
      if (!activeKeys.has(existingKey)) {
        resolvedFaviconsRef.current.delete(existingKey);
      }
    }
    if (
      !isInbox ||
      !currentTargets.length ||
      typeof faviconAtomFamily !== "function" ||
      !atomRegistry ||
      typeof atomRegistry.subscribe !== "function"
    ) {
      return;
    }
    const MAX_RAIL_FAVICONS = 512;
    const MAX_RAIL_FAVICON_BYTES = 64 * 1024 * 1024;
    let cancelled = false;
    let initialSync = true;
    let initialChanged = false;
    const unsubs = [];

    const recordUrl = (key, rawValue) => {
      if (cancelled) return;
      const rawUrl =
        typeof rawValue === "string"
          ? rawValue
          : typeof rawValue?.dataUrl === "string"
            ? rawValue.dataUrl
            : null;
      const nextUrl = typeof rawUrl === "string" && isSafeIconUrl(rawUrl) ? rawUrl.trim() : null;
      const map = resolvedFaviconsRef.current;
      const prevUrl = map.get(key) ?? null;
      if (nextUrl === prevUrl) return;
      if (nextUrl) {
        const entryBytes = nextUrl.length * 2;
        if (entryBytes > MAX_RAIL_FAVICON_BYTES) return;
        if (map.has(key)) map.delete(key);
        map.set(key, nextUrl);
        let totalBytes = 0;
        for (const existing of map.values()) {
          totalBytes += typeof existing === "string" ? existing.length * 2 : 0;
        }
        while (map.size > MAX_RAIL_FAVICONS || (totalBytes > MAX_RAIL_FAVICON_BYTES && map.size > 1)) {
          const oldestKey = map.keys().next().value;
          if (oldestKey === undefined || oldestKey === key) break;
          const oldestVal = map.get(oldestKey);
          totalBytes -= typeof oldestVal === "string" ? oldestVal.length * 2 : 0;
          map.delete(oldestKey);
        }
      } else {
        map.delete(key);
      }
      if (initialSync) {
        initialChanged = true;
      } else {
        setFaviconRevision((n) => n + 1);
      }
    };

    for (const proj of currentTargets) {
      const key = faviconLookupKey(proj);
      try {
        const atom = faviconAtomFamily({
          environmentId: proj.environmentId,
          cwd: proj.workspaceRoot,
          faviconPath: proj.faviconPath ?? null,
        });
        const unsub = atomRegistry.subscribe(
          atom,
          (value) => recordUrl(key, value),
          { immediate: true },
        );
        if (typeof unsub === "function") unsubs.push(unsub);
      } catch {
        // Ignore individual atom subscription errors.
      }
    }
    initialSync = false;
    if (initialChanged && !cancelled) {
      setFaviconRevision((n) => n + 1);
    }

    return () => {
      cancelled = true;
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // Ignore unsubscribe errors.
        }
      }
    };
  }, [isInbox, faviconTargetsSignature, faviconAtomFamily, atomRegistry]);

  modelRef.current = model;

  const jumpToTurn = useCallback(
    (turnIndex, turn) => {
      const target = turn ?? modelRef.current.turns[turnIndex];
      if (!target) return;
      userMovedRef.current = true;
      onBeforeJumpRef.current?.();
      const list = listRef?.current;
      if (!list || typeof list.scrollToIndex !== "function") return;
      const scrollParams = {
        index: target.rowIndex,
        animated: false,
        viewPosition: 0,
        viewOffset: DEFAULT_JUMP_OFFSET,
      };
      Promise.resolve(list.scrollToIndex(scrollParams)).finally(() => {
        if (typeof globalThis.requestAnimationFrame === "function") {
          globalThis.requestAnimationFrame(() => {
            const state = listRef?.current?.getState?.();
            const el = state?.elementAtIndex?.(target.rowIndex);
            const scrollNode = listRef?.current?.getScrollableNode?.();
            if (el && scrollNode) {
              const delta =
                el.getBoundingClientRect().top -
                scrollNode.getBoundingClientRect().top -
                DEFAULT_JUMP_OFFSET;
              if (Math.abs(delta) > 4) {
                listRef?.current?.scrollToIndex?.(scrollParams);
              }
            }
          });
        }
      });
    },
    [listRef],
  );
  const jumpToTurnRef = useRef(jumpToTurn);
  jumpToTurnRef.current = jumpToTurn;

  // Preserve upstream ReadOnlyThreadTimeline imperative handle API (turnNavigationRef / Fi).
  useImperativeHandle(
    railRef,
    () => ({
      setCurrentIndex(index) {
        if (typeof index === "number") {
          activeIndexRef.current = index;
        }
      },
      setAtEnd() {},
      step(direction) {
        const turns = modelRef.current.turns;
        if (!turns || turns.length === 0) return false;
        const current = activeIndexRef.current >= 0 ? activeIndexRef.current : turns.length - 1;
        const next = direction === "previous" ? current - 1 : current + 1;
        if (next < 0 || next >= turns.length) return false;
        jumpToTurn(next, turns[next]);
        return true;
      },
    }),
    [jumpToTurn],
  );

  // Mount Layer 2 DOM view once into host container.
  useEffect(() => {
    const targetContainer = containerRef?.current ?? hostRef.current?.parentElement ?? null;
    if (!targetContainer) return;

    const view = createTranscriptRailView({
      container: targetContainer,
      minPaneWidth: MIN_RAIL_PANE_WIDTH,
      onJump: (index, turn) => jumpToTurnRef.current(index, turn),
      onWheel: (event) => {
        if (typeof onWheelRef.current === "function") {
          onWheelRef.current(event);
          return;
        }
        const scrollNode = listRef?.current?.getScrollableNode?.();
        if (!scrollNode) return;
        const scale =
          event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scrollNode.clientHeight : 1;
        scrollNode.scrollBy({ top: event.deltaY * scale, behavior: "instant" });
      },
      onUserMove: () => {
        userMovedRef.current = true;
      },
    });
    viewRef.current = view;
    view.setModel(modelRef.current);

    return () => {
      if (rafRef.current) {
        globalThis.cancelAnimationFrame?.(rafRef.current);
        rafRef.current = 0;
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [containerRef, listRef]);

  // Reset userMoved when switching threads.
  useEffect(() => {
    userMovedRef.current = false;
  }, [threadKey]);

  // Update Layer 2 model when rows, markers, or attention state change.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.setModel(model);
  }, [model]);

  // Attach scroll and user-initiated movement listeners to LegendList's scroll container.
  useEffect(() => {
    let attachedNode = null;
    let attachRaf = 0;

    const markUserMoved = () => {
      userMovedRef.current = true;
    };

    const syncViewport = () => {
      rafRef.current = 0;
      const view = viewRef.current;
      const currentModel = modelRef.current;
      if (!view || currentModel.turns.length < 2) return;

      const range = computeVisibleRangeFromLegendList(listRef, rows.length);
      if (!range) return;

      const band = computeViewportBand(range, currentModel.turns);
      activeIndexRef.current = band.activeIndex;
      view.updateBand(band);

      if (currentModel.srcTurns.length > 0) {
        const newlySeen = resolveSeenTransitions(
          range,
          currentModel.srcTurns,
          userMovedRef.current,
        );
        if (newlySeen.length > 0) {
          for (const sourceId of newlySeen) {
            markRailSourceSeen(threadKey, sourceId);
            view.updateSourceState(sourceId, "seen", { fromState: "new" });
          }
        }
      }
    };

    const scheduleSync = () => {
      if (rafRef.current) return;
      if (typeof globalThis.requestAnimationFrame === "function") {
        rafRef.current = globalThis.requestAnimationFrame(syncViewport);
      } else {
        syncViewport();
      }
    };

    const attach = () => {
      attachRaf = 0;
      const scrollNode = listRef?.current?.getScrollableNode?.() ?? null;
      if (!scrollNode) return false;
      attachedNode = scrollNode;
      for (const evt of USER_MOVE_EVENTS) {
        scrollNode.addEventListener(evt, markUserMoved, { passive: true });
      }
      scrollNode.addEventListener("scroll", scheduleSync, { passive: true });
      scheduleSync();
      return true;
    };

    if (!attach() && typeof globalThis.requestAnimationFrame === "function") {
      attachRaf = globalThis.requestAnimationFrame(() => {
        attach();
      });
    }

    return () => {
      if (attachRaf) {
        globalThis.cancelAnimationFrame?.(attachRaf);
        attachRaf = 0;
      }
      if (attachedNode) {
        for (const evt of USER_MOVE_EVENTS) {
          attachedNode.removeEventListener(evt, markUserMoved);
        }
        attachedNode.removeEventListener("scroll", scheduleSync);
      }
      if (rafRef.current) {
        globalThis.cancelAnimationFrame?.(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [listRef, rows.length, threadKey, model]);

  return jsx("span", {
    ref: hostRef,
    "data-t3-transcript-rail-anchor": "true",
    style: { display: "none" },
  });
}
