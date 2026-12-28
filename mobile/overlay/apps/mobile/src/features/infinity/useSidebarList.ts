import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/shell";
import type { HomeProjectScope } from "../home/homeThreadList";
import { sortHomeProjectScopes } from "../home/homeThreadList";
import { useMemo, useState, useSyncExternalStore } from "react";
import Storage from "expo-sqlite/kv-store";
import { useThreadList } from "../threads/useThreadList";
import { useMomento } from "./useMomento";
import {
  extractQuestionDeclaredEnvs,
  extractQuestionThreadCandidates,
  isApprovalQuestion,
  parseThreadRef,
} from "./momento-api-client.mjs";
import { expired } from "./QuestionDetail";
import {
  attentionIndex,
  defaults,
  groupsFor,
  keyOf,
  organise,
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
      snapshot =
        Array.isArray(saved?.groups) && Array.isArray(saved?.order)
          ? { ...defaults(), ...saved }
          : defaults();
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

export type Menu =
  | { kind: "sort" }
  | { kind: "section"; key: string }
  | { kind: "thread"; thread: Thread }
  | { kind: "create"; thread?: Thread }
  | { kind: "rename"; groupId: string };

export type Sidebar = ReturnType<typeof useSidebarList>["sidebar"];

export function useSidebarList(
  options: Parameters<typeof useThreadList>[0],
  scopes: readonly HomeProjectScope[],
  visible: boolean,
) {
  const prefs = useSyncExternalStore(subscribe, read);
  const [menu, open] = useState<Menu | null>(null);
  const { questions } = useMomento({}, visible);
  const { threads, now, selectedThreadKey, searchQuery } = options;
  const byKey = useMemo(() => new Map(threads.map((t) => [keyOf(t), t])), [threads]);
  const groups = useMemo(() => groupsFor(prefs, threads), [prefs, threads]);
  const attention = useMemo(() => {
    const refs = [];
    for (const q of questions) {
      if ((q.status && q.status !== "open") || expired(q)) continue;
      const environments = extractQuestionDeclaredEnvs(q);
      if (environments.size > 1) continue;
      const [env] = environments;
      const approval = isApprovalQuestion(q);
      for (const candidate of extractQuestionThreadCandidates(q)) {
        const ref = parseThreadRef(candidate, env);
        if (!ref || (env && ref.env && env !== ref.env)) continue;
        refs.push({ ...ref, approval });
      }
    }
    return attentionIndex(byKey, refs);
  }, [byKey, questions, now]);
  const view = prefs.view ?? (options.projectFolders ? "native" : "groups");
  const searching = !!searchQuery.trim();
  const custom = !searching && (view !== "native" || prefs.needsInput === true);
  // Ask the native partitioner for the complete filtered shelves. Grouping a second
  // time after its collapse and paging step would silently drop hidden members.
  const source = useMemo(() => {
    if (!custom && !prefs.needsInput) return threads;
    const filtered = prefs.needsInput ? threads.filter((t) => attention.has(keyOf(t))) : threads;
    return filtered.map((t) => {
      const alert = attention.get(keyOf(t));
      if (alert?.question || (alert && prefs.needsInput))
        return { ...t, group: null, settledOverride: null, snoozedUntil: null };
      return t.group ? { ...t, group: null } : t;
    });
  }, [custom, prefs.needsInput, threads, attention]);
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
  const { rows, owners, ordered } = useMemo(
    () =>
      custom
        ? organise(
            native.items,
            byKey,
            prefs,
            groups,
            attention,
            projects,
            selectedThreadKey,
            native.layout.hiddenSettledCount,
          )
        : { rows: native.items, owners: new Map<string, Section>(), ordered: [] },
    [
      custom,
      native.items,
      byKey,
      prefs,
      groups,
      attention,
      projects,
      selectedThreadKey,
      native.layout.hiddenSettledCount,
    ],
  );
  const sidebar = {
    prefs,
    view,
    open,
    menu,
    groups,
    attention,
    owners,
    ordered,
    byKey,
    custom,
    searching,
    settledOpen,
  };
  return { ...native, items: rows, sidebar };
}
