import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell as Thread,
} from "@t3tools/client-runtime/state/shell";
import type { HomeProjectScope } from "../home/homeThreadList";
import { sortHomeProjectScopes } from "../home/homeThreadList";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Storage from "expo-sqlite/kv-store";
import { buildThreadListRowItems } from "@t3tools/client-runtime/state/thread-list";
import { useMessages } from "gt-react-native";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { useThreadShells, useVisibleThreadShells } from "../../state/entities";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useThreadList } from "../threads/useThreadList";
import { useMomentoThreadAttentionMap } from "./useMomento";
import { useSidebarHostPendingRequests } from "./useInboxHostApprovals";
import { resolveProjectNameForAttention } from "./projectIconMatch";
import type { ThreadAttentionCandidate } from "./rowAttention";
import {
  readPersistedInboxFilterLocale,
  writePersistedInboxFilterLocale,
  type InboxFilterLocale,
} from "./inbox-project-filter.mjs";
import { getMobileSidebarStrings } from "./mobile-sidebar-parity.mjs";
import {
  isThreadShellActive,
  resolveThreadBackgroundStatus,
} from "./thread-running-state.mjs";
import {
  buildSidebarAttentionMap,
  buildSidebarBackgroundStatusMap,
  buildSidebarRowAttentionMap,
  createStatusObserver,
  defaults,
  filterNativeThreads,
  groupsFor,
  hiddenCount,
  isInboxThread,
  keyOf,
  migrateSidebarPreferences,
  organise,
  pinInboxRowFirst,
  projectKeyOf,
  selectFallbackInboxThread,
  usesCustomLayout,
  type Preferences,
  type Project,
  type Section,
} from "./sidebar";

const storageKey = "infinity.sidebar.v1";
const listeners = new Set<() => void>();
let snapshot: Preferences | undefined;
function read() {
  if (!snapshot) {
    try {
      const saved = JSON.parse(Storage.getItemSync(storageKey) ?? "null");
      snapshot = migrateSidebarPreferences(saved);
    } catch {
      snapshot = defaults();
    }
  }
  return snapshot!;
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function update(change: (prefs: Preferences) => Preferences) {
  const next = change(read());
  Storage.setItemSync(storageKey, JSON.stringify(next));
  snapshot = next;
  for (const listener of listeners) listener();
}

const localeListeners = new Set<() => void>();
let localeSnapshot: InboxFilterLocale | undefined;
function getDeviceLocale(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale ?? null;
  } catch {
    return null;
  }
}
export function readSidebarLocale(): InboxFilterLocale {
  if (!localeSnapshot) {
    localeSnapshot = readPersistedInboxFilterLocale(Storage, getDeviceLocale());
  }
  return localeSnapshot;
}
export function subscribeSidebarLocale(listener: () => void) {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}
export function setSidebarLocale(next: InboxFilterLocale) {
  writePersistedInboxFilterLocale(Storage, next);
  localeSnapshot = next;
  for (const listener of localeListeners) listener();
}

export type Menu =
  | { kind: "sort" }
  | { kind: "hidden" }
  | { kind: "section"; key: string }
  | { kind: "assign-project"; projectKeys: string[]; projectName: string }
  | { kind: "thread"; thread: Thread }
  | { kind: "create"; thread?: Thread; projectKeys?: string[] }
  | { kind: "rename"; groupId: string };

export type Sidebar = ReturnType<typeof useSidebarList>["sidebar"];

export function useSidebarList(
  options: Parameters<typeof useThreadList>[0],
  scopes: readonly HomeProjectScope[],
  visible: boolean,
  allProjects: readonly EnvironmentProject[] = [],
) {
  const prefs = useSyncExternalStore(subscribe, read);
  const locale = useSyncExternalStore(subscribeSidebarLocale, readSidebarLocale);
  const strings = useMemo(() => getMobileSidebarStrings(locale), [locale]);
  const [menu, open] = useState<Menu | null>(null);
  const { threads, now, selectedThreadKey, searchQuery } = options;
  const [observe] = useState(() => createStatusObserver(isThreadShellActive));
  const shells = useThreadShells();
  const visibleShells = useVisibleThreadShells(visible && !!prefs.needsInput);
  const connectedEnvironmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const connectedEnvSet = useMemo(
    () => new Set<string>(connectedEnvironmentIds),
    [connectedEnvironmentIds],
  );
  const resolve = useMessages();
  const byKey = useMemo(() => new Map(threads.map((t) => [keyOf(t), t])), [threads]);
  const lastProjectByKeyRef = useRef<{ map: Map<string, EnvironmentProject> } | null>(null);
  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const proj of allProjects) {
      map.set(proj.environmentId + ":" + proj.id, proj);
    }
    const prev = lastProjectByKeyRef.current?.map;
    if (prev && prev.size === map.size) {
      let same = true;
      for (const [k, v] of map) {
        if (prev.get(k) !== v) {
          same = false;
          break;
        }
      }
      if (same) return prev;
    }
    lastProjectByKeyRef.current = { map };
    return map;
  }, [allProjects]);
  const groups = useMemo(() => groupsFor(prefs, threads), [prefs, threads]);
  const allThreadsByKey = useMemo(() => {
    const all = new Map<string, Thread>();
    for (const thread of shells) all.set(keyOf(thread), thread);
    for (const [key, thread] of byKey) if (!all.has(key)) all.set(key, thread);
    return all;
  }, [shells, byKey]);
  const attentionCandidates = useMemo<ThreadAttentionCandidate[]>(() => {
    return [...allThreadsByKey.values()].map((thread) => {
      const proj = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
      return {
        ...thread,
        projectName: resolveProjectNameForAttention(proj),
      };
    });
  }, [allThreadsByKey, projectByKey]);
  const nowMs = useMemo(() => {
    const parsed = Date.parse(now);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }, [now]);
  const momentoRowAttentionMap = useMomentoThreadAttentionMap(attentionCandidates, nowMs);
  const hostPendingRequests = useSidebarHostPendingRequests(nowMs);
  const rowAttentionMap = useMemo(
    () =>
      buildSidebarRowAttentionMap(allThreadsByKey, momentoRowAttentionMap, {
        connectedEnvironmentIds: connectedEnvSet,
        hostPendingRequests,
      }),
    [allThreadsByKey, momentoRowAttentionMap, connectedEnvSet, hostPendingRequests],
  );
  const attention = useMemo(
    () =>
      buildSidebarAttentionMap(allThreadsByKey, momentoRowAttentionMap, {
        connectedEnvironmentIds: connectedEnvSet,
        hostPendingRequests,
      }),
    [allThreadsByKey, momentoRowAttentionMap, connectedEnvSet, hostPendingRequests],
  );
  const backgroundStatusMap = useMemo(
    () => buildSidebarBackgroundStatusMap(allThreadsByKey, { resolveThreadBackgroundStatus }),
    [allThreadsByKey],
  );
  const view = prefs.view ?? (options.projectFolders ? "native" : "groups");
  const searching = !!searchQuery.trim();
  const totalHidden = hiddenCount(prefs);
  const custom = usesCustomLayout(view, prefs, searching);
  // Ask the native partitioner for the complete filtered shelves. Grouping a second
  // time after its collapse and paging step would silently drop hidden members.
  const source = useMemo(() => {
    const visibleThreads =
      !custom && (prefs.hiddenProjects?.length || prefs.hiddenThreads?.length)
        ? filterNativeThreads(threads, prefs)
        : threads;
    if (!custom && !prefs.needsInput) {
      return visibleThreads;
    }
    const filtered = prefs.needsInput
      ? visibleThreads.filter((t) => attention.has(keyOf(t)))
      : visibleThreads;
    return filtered.map((t) => {
      const alert = attention.get(keyOf(t));
      if (alert?.question || (alert && prefs.needsInput))
        return { ...t, group: null, settledOverride: null, snoozedUntil: null };
      return t.group ? { ...t, group: null } : t;
    });
  }, [custom, prefs.needsInput, prefs.hiddenProjects, prefs.hiddenThreads, threads, attention]);
  const settledOpen = prefs.needsInput
    ? false
    : custom
      ? prefs.sections.settled?.collapsed === false
      : options.settledShelfExpanded;
  const native = useThreadList({
    ...options,
    threads: source,
    pendingTasks: prefs.needsInput ? [] : options.pendingTasks,
    ...(custom
      ? {
          workingShelfExpanded: true,
          snoozedShelfExpanded: true,
          settledShelfExpanded: settledOpen,
          projectFolders: null,
        }
      : {}),
  });
  const projects = useMemo(() => {
    if (view !== "projects") return null;
    const map = new Map<string, Project>();
    let sorted = sortHomeProjectScopes({
      scopes,
      threads,
      pendingTasks: options.pendingTasks,
      projectSortOrder: prefs.mode === "created_at" ? "created_at" : "updated_at",
    });
    if (prefs.mode === "alphabetical")
      sorted = [...sorted].sort((a, b) => a.title.localeCompare(b.title));
    for (const scope of sorted) {
      for (const ref of scope.projectRefs)
        map.set(ref.environmentId + ":" + ref.projectId, { key: scope.key, name: scope.title });
    }
    return map;
  }, [scopes, threads, options.pendingTasks, prefs.mode, view]);
  const projectLabelByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const scope of scopes) {
      for (const ref of scope.projectRefs) {
        map.set(ref.environmentId + ":" + ref.projectId, scope.title);
      }
    }
    for (const proj of allProjects) {
      const key = proj.environmentId + ":" + proj.id;
      if (!map.has(key)) map.set(key, proj.title);
    }
    return map;
  }, [scopes, allProjects]);
  const children = useMemo(() => {
    if (!custom || !prefs.needsInput) return [];
    // Resolve attention across environments, but scope each additional row like the native list.
    const projectKeys = options.projectRefs
      ? new Set(
          options.projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId)),
        )
      : null;
    const delegated = visibleShells.filter(
      (t) =>
        !t.archivedAt &&
        (options.environmentId === null || t.environmentId === options.environmentId) &&
        (projectKeys === null || projectKeys.has(scopedProjectKey(t.environmentId, t.projectId))) &&
        attention.has(keyOf(t)) &&
        !byKey.has(keyOf(t)) &&
        (t.delegatedFrom || t.lineage.relationshipToParent === "subagent"),
    );
    return buildThreadListRowItems({
      items: delegated.map((thread) => ({
        thread,
        variant: "card",
        pinned: false,
        snoozed: false,
        isLast: false,
        wokeAt: null,
      })),
      pendingTasks: [],
      queuedThreadKeys: options.queuedThreadKeys,
      resolve,
    });
  }, [
    custom,
    prefs.needsInput,
    visibleShells,
    attention,
    byKey,
    options.environmentId,
    options.projectRefs,
    options.queuedThreadKeys,
    resolve,
  ]);
  const fallbackInboxRow = useMemo(() => {
    if (searching || prefs.needsInput) return null;
    const present = native.items.some(
      (item) =>
        item.type === "list-thread" &&
        !item.item.thread.archivedAt &&
        isInboxThread(item.item.thread),
    );
    if (present) return null;
    const top = selectFallbackInboxThread(threads, options.environmentId);
    if (!top) return null;
    const built = buildThreadListRowItems({
      items: [
        {
          thread: top,
          variant: "card",
          pinned: false,
          snoozed: false,
          isLast: false,
          wokeAt: null,
        },
      ],
      pendingTasks: [],
      queuedThreadKeys: options.queuedThreadKeys,
      resolve,
    });
    const row = built.find((item) => item.type === "list-thread");
    return row ?? null;
  }, [
    searching,
    prefs.needsInput,
    native.items,
    threads,
    options.environmentId,
    options.queuedThreadKeys,
    resolve,
  ]);
  const { rows, owners, ordered } = useMemo(() => {
    if (custom) {
      const result = organise(
        native.items,
        byKey,
        prefs,
        groups,
        attention,
        projects,
        selectedThreadKey,
        native.layout.settledCount,
        children,
        observe,
        strings,
      );
      return fallbackInboxRow
        ? { ...result, rows: [fallbackInboxRow, ...result.rows] }
        : result;
    }
    return {
      rows: pinInboxRowFirst(native.items, byKey, fallbackInboxRow),
      owners: new Map<string, Section>(),
      ordered: [],
    };
  }, [
    custom,
    native.items,
    byKey,
    prefs,
    groups,
    attention,
    projects,
    selectedThreadKey,
    native.layout.settledCount,
    children,
    observe,
    strings,
    fallbackInboxRow,
  ]);
  const resolveThreadProject = useCallback(
    (thread: Thread) => projectByKey.get(projectKeyOf(thread)) ?? null,
    [projectByKey],
  );
  const sidebar = useMemo(
    () => ({
      prefs,
      locale,
      strings,
      view,
      open,
      menu,
      groups,
      attention,
      backgroundStatusMap,
      rowAttentionMap,
      owners,
      ordered,
      byKey,
      projectByKey,
      projectLabelByKey,
      resolveThreadProject,
      hiddenCount: totalHidden,
      custom,
      searching,
      settledOpen,
    }),
    [
      prefs,
      locale,
      strings,
      view,
      open,
      menu,
      groups,
      attention,
      backgroundStatusMap,
      rowAttentionMap,
      owners,
      ordered,
      byKey,
      projectByKey,
      projectLabelByKey,
      resolveThreadProject,
      totalHidden,
      custom,
      searching,
      settledOpen,
    ],
  );
  return useMemo(() => ({ ...native, items: rows, sidebar }), [native, rows, sidebar]);
}
