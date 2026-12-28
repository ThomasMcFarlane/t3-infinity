import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/shell";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ThreadListRowItem } from "../threads/threadList";

export const modes = {
  status: "Status",
  alphabetical: "Alphabetical",
  custom: "Custom",
  updated_at: "Last updated",
  created_at: "Date created",
};
export type Mode = keyof typeof modes;
type SectionSettings = {
  mode?: Mode;
  collapsed?: boolean;
  pinned?: boolean;
  keepPending?: boolean;
  inputLevel?: "subthreads" | "top-level";
  order?: string[];
  pins?: string[];
};
export type Preferences = {
  groups: ThreadGroup[];
  assignments: Record<string, string | null>;
  order: string[];
  sections: Record<string, SectionSettings>;
  mode: Mode;
  view?: "groups" | "projects" | "native";
  needsInput?: boolean;
};
export function defaults(): Preferences {
  return {
    groups: [{ id: "orchestrators", name: "Orchestrators" }],
    assignments: {},
    sections: {},
    order: [],
    mode: "custom",
  };
}

export const keyOf = (t: Pick<Thread, "environmentId" | "id">) => t.environmentId + ":" + t.id;
export const groupKey = (group: ThreadGroup) => "custom:" + group.id;
export type Attention = { input: boolean; approval: boolean; question?: boolean };
export function attentionFor(thread: Thread, question?: Attention): Attention {
  return {
    input: !!(
      question?.input ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest === "user_input"
    ),
    approval: !!(
      question?.approval ||
      thread.hasPendingApprovals ||
      thread.pendingSubagentRequest === "approval"
    ),
    question: !!question,
  };
}
export function attentionStatus(a?: Attention) {
  if (a?.approval) return "approval";
  if (a?.input) return "input";
  return undefined;
}
export function needsInput(a: Attention) {
  return a.approval || a.input;
}

// A bare ID is safe only when it identifies a single connected environment.
// Follow delegated work back to the visible parent, including cross-machine links.
type QuestionRef = { env: string | null; bare: string; approval: boolean };
export function attentionIndex(threads: Map<string, Thread>, questions: QuestionRef[]) {
  const alerts = new Map<string, Attention>();
  const unique = new Map<string, string | null>();
  const queue: string[] = [];
  function merge(key: string, incoming: Attention) {
    const thread = threads.get(key);
    if (!thread || thread.archivedAt) return;
    const previous = alerts.get(key);
    const flags = {
      input: incoming.input || !!previous?.input,
      approval: incoming.approval || !!previous?.approval,
      question: !!(incoming.question || previous?.question),
    };
    if (
      previous &&
      previous.input === flags.input &&
      previous.approval === flags.approval &&
      previous.question === flags.question
    )
      return;
    alerts.set(key, flags);
    queue.push(key);
  }
  for (const [key, thread] of threads) {
    if (thread.archivedAt) continue;
    unique.set(thread.id, unique.has(thread.id) ? null : key);
    const flags = attentionFor(thread);
    if (needsInput(flags)) merge(key, flags);
  }
  for (const { env, bare, approval } of questions) {
    const key = env ? env + ":" + bare : unique.get(bare);
    if (key) merge(key, { approval, input: !approval, question: true });
  }
  for (const key of queue) {
    const thread = threads.get(key)!;
    const remote = thread.delegatedFrom;
    if (remote) merge(remote.environmentId + ":" + remote.threadId, alerts.get(key)!);
    const lineage = thread.lineage;
    if (lineage?.relationshipToParent === "subagent" && lineage.parentThreadId)
      merge(thread.environmentId + ":" + lineage.parentThreadId, alerts.get(key)!);
  }
  return alerts;
}

export function groupsFor(prefs: Preferences, threads: readonly Thread[]) {
  const groups = new Map(prefs.groups.map((g) => [g.id, g]));
  for (const thread of threads) {
    if (thread.group && !thread.archivedAt) groups.set(thread.group.id, thread.group);
  }
  return groups;
}
export function membership(prefs: Preferences, thread: Thread) {
  if (thread.group) return thread.group.id;
  const key = keyOf(thread);
  if (Object.hasOwn(prefs.assignments, key)) return prefs.assignments[key];
  // The desktop seeds orchestrators by title once. Explicit removals opt out.
  return /\bOrchestrator$/i.test(thread.title.trim()) ? "orchestrators" : null;
}
export function assignGroup(
  prefs: Preferences,
  key: string,
  group: ThreadGroup | null,
  synced: boolean,
): Preferences {
  // Keep the destination even if the last server-backed member leaves this device.
  const next = group && !synced ? editGroup(prefs, group.id, group) : prefs;
  const assignments = { ...next.assignments };
  if (group && synced) delete assignments[key];
  else assignments[key] = group?.id ?? null;
  return { ...next, assignments, view: group ? "groups" : next.view };
}
export function editGroup(prefs: Preferences, id: string, group: ThreadGroup | null): Preferences {
  const groups = prefs.groups.filter((g) => g.id !== id);
  if (group)
    return {
      ...prefs,
      groups:
        groups.length === prefs.groups.length
          ? [...groups, group]
          : prefs.groups.map((g) => (g.id === id ? group : g)),
    };
  const key = "custom:" + id;
  const sections = { ...prefs.sections };
  delete sections[key];
  const assignments = { ...prefs.assignments };
  for (const [thread, assigned] of Object.entries(assignments)) {
    if (assigned === id) assignments[thread] = null;
  }
  return { ...prefs, groups, sections, assignments, order: prefs.order.filter((k) => k !== key) };
}

// Move only visible peers. Hidden projects and filtered threads keep their saved positions.
export function move(order: string[], visible: string[], key: string, delta: number) {
  const next = [...visible];
  const from = next.indexOf(key);
  const to = from + delta;
  if (from < 0 || !next[to]) return order;
  next.splice(from, 1);
  next.splice(to, 0, key);
  const peers = new Set(visible);
  let i = 0;
  const result = order.map((k) => (peers.has(k) ? next[i++]! : k));
  return result.concat(next.slice(i));
}

type Row = Extract<ThreadListRowItem, { type: "list-thread" }>;
export type Section = {
  type: "infinity-section";
  key: string;
  name: string;
  group?: ThreadGroup;
  rows: Row[];
  collapsed: boolean;
  count: number;
  mode: Mode;
};
export type Project = { key: string; name: string };
const shelves = {
  pending: "Pending",
  everything: "Everything else",
  working: "Working",
  snoozed: "Snoozed",
  settled: "Settled",
};

function rank(keys: string[]) {
  const positions = new Map(keys.map((k, i) => [k, i]));
  return (key: string) => positions.get(key) ?? keys.length;
}
// Some desktop-compatible servers supply more precise status fields than the mobile shell.
type StatusThread = Thread & {
  statusChangedAt?: string | number;
  latestRun?: { updatedAt?: string | number } | null;
  latestTurn?: { completedAt?: string | number } | null;
  status?: string;
  activeRunId?: string | null;
  runtime?: { latestRun?: { status?: string } | null } | null;
};
function timestamp(value?: string | number | null) {
  const ms = typeof value === "number" ? value : Date.parse(value ?? "");
  return Number.isFinite(ms) ? ms : 0;
}
function status(t: StatusThread, attention: Map<string, Attention>) {
  if (attention.has(keyOf(t)) || t.hasPendingApprovals || t.hasPendingUserInput) return 0;
  const states = [
    String(t.latestRun?.status ?? t.runtime?.latestRun?.status ?? "").toLowerCase(),
    String(t.status ?? t.runtime?.status ?? "").toLowerCase(),
  ];
  if (states.some((s) => s === "failed" || s === "error")) return 1;
  if (
    (t.activeRunId ?? t.runtime?.activeRunId) != null ||
    states.some((s) => s === "running" || s === "working" || s === "in_progress")
  )
    return 2;
  return 3;
}

type StatusTimes = Map<string, { bucket: number; changedAt: number }>;
// Match desktop's observed transition time. A later title edit must not move a chat
// within its current bucket. Run completion is not the thread's status timestamp.
function statusTimes(
  threads: readonly StatusThread[],
  attention: Map<string, Attention>,
  previous: StatusTimes = new Map(),
) {
  const next: StatusTimes = new Map();
  for (const thread of threads) {
    const key = keyOf(thread);
    const bucket = status(thread, attention);
    const last = previous.get(key);
    const changedAt =
      timestamp(thread.statusChangedAt) ||
      (last?.bucket === bucket && last.changedAt) ||
      timestamp(thread.latestRun?.updatedAt) ||
      timestamp(thread.latestTurn?.completedAt) ||
      timestamp(thread.updatedAt) ||
      timestamp(thread.createdAt) ||
      Date.now();
    next.set(key, { bucket, changedAt });
  }
  return next;
}

export function createStatusObserver() {
  let previous: StatusTimes | undefined;
  return (threads: readonly StatusThread[], attention: Map<string, Attention>) => {
    previous = statusTimes(threads, attention, previous);
    return previous;
  };
}

function sortRows(section: Section, settings: SectionSettings, times: StatusTimes) {
  const pin = rank(settings.pins ?? []);
  const manual = rank(settings.order ?? []);
  section.rows.sort(({ item: a }, { item: b }) => {
    const left = a.thread,
      right = b.thread;
    const x = keyOf(left),
      y = keyOf(right);
    const priority = pin(x) - pin(y) || Number(b.pinned) - Number(a.pinned);
    if (priority) return priority;
    if (section.mode === "custom") return manual(x) - manual(y);
    if (a.pinned && b.pinned) return 0;
    const tie = () => x.localeCompare(y);
    if (section.mode === "alphabetical")
      return (
        left.title.trim().localeCompare(right.title.trim(), undefined, { sensitivity: "base" }) ||
        tie()
      );
    if (section.mode === "status") {
      const first = times.get(x)!;
      const second = times.get(y)!;
      return first.bucket - second.bucket || second.changedAt - first.changedAt || tie();
    }
    const field = section.mode === "created_at" ? "createdAt" : "updatedAt";
    return Date.parse(right[field]) - Date.parse(left[field]) || tie();
  });
}

export function organise(
  items: readonly ThreadListRowItem[],
  threads: Map<string, Thread>,
  prefs: Preferences,
  groups: Map<string, ThreadGroup>,
  attention: Map<string, Attention>,
  projects: Map<string, Project> | null,
  selected: string | null,
  settledCount: number,
  children: readonly ThreadListRowItem[] = [],
  observe = statusTimes,
) {
  const sections = new Map<string, Section>();
  function add(key: string, name: string, group?: ThreadGroup) {
    const settings = prefs.sections[key];
    const collapsed = settings?.collapsed ?? ["working", "snoozed", "settled"].includes(key);
    const section: Section = {
      type: "infinity-section",
      key,
      name,
      ...(group ? { group } : {}),
      collapsed,
      rows: [],
      count: 0,
      mode: settings?.mode ?? prefs.mode,
    };
    sections.set(key, section);
    return section;
  }
  add("pending", shelves.pending);
  if (projects) {
    for (const project of projects.values()) {
      const key = "project:" + project.key;
      if (!sections.has(key)) add(key, project.name);
    }
  } else {
    for (const g of groups.values()) add(groupKey(g), g.name, g);
  }
  for (const [id, label] of Object.entries(shelves)) if (id !== "pending") add(id, label);
  const pinned = (key: string) => Number(!!prefs.sections[key]?.pinned);
  const order = rank(prefs.order);
  const compare = (a: Section, b: Section) =>
    pinned(b.key) - pinned(a.key) || order(a.key) - order(b.key);
  const pending = sections.get("pending")!;
  const leading: ThreadListRowItem[] = [];
  let shelf = "everything";
  for (const item of items) {
    if (item.type === "list-pending") {
      if (!prefs.needsInput) leading.push(item);
      continue;
    }
    if (item.type === "list-working-shelf") shelf = "working";
    if (item.type === "list-snoozed-shelf") shelf = "snoozed";
    if (item.type === "list-settled-shelf") shelf = "settled";
    if (item.type !== "list-thread") continue;
    const key = keyOf(item.item.thread);
    const thread = threads.get(key) ?? item.item.thread;
    const alert = attention.get(key);
    if (prefs.needsInput && !alert) continue;
    const parked = shelf === "settled" || shelf === "snoozed";
    let section = sections.get(shelf)!;
    if (!parked) {
      const projectKey = thread.environmentId + ":" + thread.projectId;
      const project = projects?.get(projectKey);
      if (projects) {
        const id = "project:" + (project?.key ?? projectKey);
        section = sections.get(id) ?? add(id, project?.name ?? thread.projectId);
      } else {
        const id = membership(prefs, thread);
        const custom = id && sections.get("custom:" + id);
        if (custom && compare(custom, section) <= 0) section = custom;
      }
    }
    if (
      alert &&
      (parked
        ? alert.question
        : !prefs.sections[section.key]?.keepPending && compare(pending, section) <= 0)
    )
      section = pending;
    section.rows.push({ ...item, item: { ...item.item, thread } });
  }
  // Only attach children to a parent that survived the native scope and tag filters.
  // The parent keeps its alert in both display modes.
  if (prefs.needsInput && children.length) {
    const nested = new Map<string, Row[]>();
    for (const row of children) {
      if (row.type !== "list-thread") continue;
      const child = row.item.thread;
      const remote = child.delegatedFrom;
      const parent = remote
        ? remote.environmentId + ":" + remote.threadId
        : child.environmentId + ":" + child.lineage.parentThreadId;
      const entries = nested.get(parent) ?? [];
      entries.push(row);
      nested.set(parent, entries);
    }
    const listed = new Set<string>();
    for (const section of sections.values()) {
      for (const row of section.rows) listed.add(keyOf(row.item.thread));
    }
    for (const section of sections.values()) {
      if (prefs.sections[section.key]?.inputLevel === "top-level") continue;
      for (const row of section.rows) {
        for (const child of nested.get(keyOf(row.item.thread)) ?? []) {
          const key = keyOf(child.item.thread);
          if (listed.has(key)) continue;
          listed.add(key);
          section.rows.push(child);
        }
      }
    }
  }
  const ordered = [...sections.values()]
    .filter(
      (section) =>
        section.rows.length ||
        (section.key === "settled" && settledCount > 0 && !prefs.needsInput) ||
        (section.group && !prefs.needsInput),
    )
    .sort(compare);
  const rows: (ThreadListRowItem | Section)[] = [...leading];
  const owners = new Map<string, Section>();
  const times = observe(
    ordered.flatMap((section) =>
      section.mode === "status" ? section.rows.map((row) => row.item.thread) : [],
    ),
    attention,
  );
  for (const s of ordered) {
    s.count = s.key === "settled" && !prefs.needsInput ? settledCount : s.rows.length;
    const settings = prefs.sections[s.key] ?? {};
    sortRows(s, settings, times);
    rows.push(s);
    for (const row of s.rows) {
      const key = keyOf(row.item.thread);
      owners.set(key, s);
      if (
        !s.collapsed ||
        key === selected ||
        (attention.has(key) && (prefs.needsInput || settings.keepPending))
      )
        rows.push(row);
    }
  }
  return {
    rows,
    owners,
    ordered: rows.filter((item): item is Section => item.type === "infinity-section"),
  };
}
