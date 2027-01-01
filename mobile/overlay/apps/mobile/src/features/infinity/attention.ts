export type Tab = "own" | "waiting" | "ready_for_test" | "input" | "approval" | "adr";
export type Row = {
  id: string;
  tab: Tab;
  project: string;
  severity: string;
  title: string;
  revision: string;
};
export type Filters = { project?: string; severity?: string; type?: string; read?: string };
export type Seen = Record<string, string>;
export type SeenStorage = {
  getItemSync: (key: string) => string | null;
  setItemSync: (key: string, value: string) => void;
};

export function createSeenStore(storage: SeenStorage, key: string) {
  let cache: Seen | null = null;
  const listeners = new Set<() => void>();
  const ensureLoaded = (): Seen => {
    if (cache === null) {
      try {
        const parsed = JSON.parse(storage.getItemSync(key) ?? "{}");
        cache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Seen) : {};
      } catch {
        cache = {};
      }
    }
    return cache;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const getSnapshot = (): Seen => ensureLoaded();
  const markSeen = (id: string, revision: string): Seen => {
    const current = ensureLoaded();
    if (current[id] === revision) return current;
    const latest: Seen = { ...current, [id]: revision };
    cache = latest;
    storage.setItemSync(key, JSON.stringify(latest));
    for (const listener of listeners) listener();
    return latest;
  };
  return { getSnapshot, subscribe, markSeen };
}

export function filterRows<T extends Row>(rows: T[], filters: Filters, seen: Seen): T[] {
  return rows.filter(
    (row) =>
      (!filters.type || filters.type === row.tab) &&
      (!filters.project || filters.project === row.project) &&
      (!filters.severity || filters.severity === row.severity) &&
      (!filters.read || (filters.read === "Read") === (seen[row.id] === row.revision)),
  );
}

export type Drawer = { tab: Tab; selected?: string; all?: boolean } | null;

const DEFAULT_TAB_PRIORITY: readonly Tab[] = ["approval", "input", "adr", "ready_for_test", "own", "waiting"];

export function selectDefaultTab(counts: Record<Tab, number>, currentTab?: Tab | null): Tab | null {
  if (currentTab && counts[currentTab] > 0) return currentTab;
  for (const tab of DEFAULT_TAB_PRIORITY) {
    if (counts[tab] > 0) return tab;
  }
  return null;
}

export function selectTab(drawer: Drawer, tab: Tab): Drawer {
  if (drawer?.tab === tab && !drawer.all) return drawer.selected ? { tab } : null;
  return { tab };
}

// Reconcile by identity. A refresh must never choose another row on the owner's behalf.
export function reconcile(drawer: Drawer, rows: Row[]): Drawer {
  if (!drawer) return null;
  const available = drawer.all ? rows : rows.filter((row) => row.tab === drawer.tab);
  if (!available.length) return null;
  if (drawer.selected && !available.some((row) => row.id === drawer.selected)) {
    return { tab: drawer.tab, all: drawer.all };
  }
  return drawer;
}

export function retryDelay(attempt: number, random = Math.random): number | null {
  const base = [250, 500, 1000, 1500, 2000, 2500][attempt];
  return base === undefined ? null : base + Math.round(random() * 250);
}

// A failed token exchange can put the shared client in backoff before the next
// scheduled retry. Wait for that deadline without treating it as an auth denial.
export function syncDelay(error: unknown, transient: boolean, attempt: number): number | null {
  if (error && typeof error === "object" && "code" in error && error.code === "auth_backoff") {
    const wait = "retryAfterMs" in error ? Number(error.retryAfterMs) : NaN;
    const delay = retryDelay(attempt);
    return delay !== null && Number.isFinite(wait) ? Math.max(wait, delay) : null;
  }
  return transient ? retryDelay(attempt) : null;
}

export function elapsed(start: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(start)) / 1000));
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return seconds + "s";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
  return Math.floor(seconds / 3600) + "h " + Math.floor((seconds % 3600) / 60) + "m";
}

export type ThreadWorkingLatch = {
  key: string | null;
  provider?: string;
  startedAt?: string | null;
};

// Keep the resolved provider logo and turn start time stable across transient
// stream/config updates for the entire duration of an active turn.
export function latchWorkingIdentity(
  prev: ThreadWorkingLatch,
  next: { key: string | null; provider?: string; running?: boolean; startedAt?: string | null; nowIso?: string | null },
): ThreadWorkingLatch {
  const sameThread = next.key !== null && prev.key === next.key;
  const incomingProvider = typeof next.provider === "string" && next.provider.trim() ? next.provider.trim() : undefined;
  const provider = incomingProvider ?? (sameThread ? prev.provider : undefined);
  let startedAt: string | null | undefined;
  if (next.running) {
    startedAt = next.startedAt || (sameThread && prev.startedAt ? prev.startedAt : next.nowIso ?? null);
  } else {
    startedAt = null;
  }
  return { key: next.key, provider, startedAt };
}

export type PillChoreographyStage = "closed" | "opening-x" | "opening-y" | "open" | "closing-y" | "closing-x";
export const PILL_STAGE_DURATION_MS = 120;

export function nextPillChoreographyStage(
  stage: PillChoreographyStage,
  direction: "open" | "close",
): PillChoreographyStage {
  if (direction === "open") {
    if (stage === "opening-x") return "opening-y";
    if (stage === "opening-y") return "open";
    return "opening-x";
  }
  if (stage === "opening-x") return "closing-x";
  if (stage === "closing-y") return "closing-x";
  if (stage === "closing-x") return "closed";
  return "closing-y";
}

export function countActiveFilters(filters: Filters): number {
  let count = 0;
  if (filters.severity) count++;
  if (filters.project) count++;
  if (filters.type) count++;
  if (filters.read) count++;
  return count;
}
