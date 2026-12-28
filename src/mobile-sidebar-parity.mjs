/** Shared mobile sidebar parity model. The desktop sidebar uses the same three ordering modes. */
export const MOBILE_SIDEBAR_SORT_MODES = Object.freeze(["custom", "status", "alphabetical"]);
export const MOBILE_SIDEBAR_DEFAULT_SORT_MODE = "custom";

export function isNeedsInputThread(thread) {
  return Boolean(
    thread?.hasPendingApprovals ||
      thread?.hasPendingUserInput ||
      thread?.pendingSubagentRequest ||
      (typeof thread?.pendingGuestMessageCount === "number" && thread.pendingGuestMessageCount > 0),
  );
}

function keyOf(thread) {
  return thread?.key ?? `${thread?.environmentId ?? ""}:${thread?.id ?? ""}`;
}

function timestampOf(thread) {
  const value = thread?.updatedAt ?? thread?.latestUserMessageAt ?? thread?.createdAt;
  const parsed = typeof value === "number" ? value : Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function statusBucket(thread) {
  if (isNeedsInputThread(thread)) return 0;
  const status = String(thread?.latestRun?.status ?? thread?.runtime?.status ?? "").toLowerCase();
  if (["failed", "error"].includes(status)) return 1;
  if (["preparing", "queued", "starting", "running", "working", "in_progress", "waiting"].includes(status)) return 2;
  return 3;
}

export function normaliseMobileSidebarSortMode(mode) {
  return MOBILE_SIDEBAR_SORT_MODES.includes(mode) ? mode : MOBILE_SIDEBAR_DEFAULT_SORT_MODE;
}

export function sortMobileSidebarThreads(threads, mode = MOBILE_SIDEBAR_DEFAULT_SORT_MODE, order = []) {
  if (!Array.isArray(threads) || threads.length < 2) return Array.isArray(threads) ? [...threads] : [];
  const effective = normaliseMobileSidebarSortMode(mode);
  const manual = new Map((Array.isArray(order) ? order : []).map((key, index) => [key, index]));
  return [...threads].sort((left, right) => {
    const leftKey = keyOf(left);
    const rightKey = keyOf(right);
    if (effective === "custom") {
      const leftIndex = manual.get(leftKey) ?? Number.MAX_SAFE_INTEGER;
      const rightIndex = manual.get(rightKey) ?? Number.MAX_SAFE_INTEGER;
      if (leftIndex !== rightIndex) return leftIndex - rightIndex;
    } else if (effective === "alphabetical") {
      const title = String(left?.title ?? "").localeCompare(String(right?.title ?? ""), undefined, { sensitivity: "base" });
      if (title !== 0) return title;
    } else {
      const bucket = statusBucket(left) - statusBucket(right);
      if (bucket !== 0) return bucket;
      const recent = timestampOf(right) - timestampOf(left);
      if (recent !== 0) return recent;
    }
    return leftKey.localeCompare(rightKey);
  });
}

export function filterMobileSidebarThreads(threads, { needsInputOnly = false, groupId = null, assignments = {} } = {}) {
  if (!Array.isArray(threads)) return [];
  return threads.filter((thread) => {
    if (needsInputOnly && !isNeedsInputThread(thread)) return false;
    if (groupId !== null && assignments[keyOf(thread)] !== groupId) return false;
    return true;
  });
}

export function normaliseMobileSidebarGroups(value) {
  const groups = Array.isArray(value?.groups)
    ? value.groups.flatMap((group) => {
        if (!group || typeof group !== "object" || typeof group.id !== "string" || typeof group.name !== "string") return [];
        const name = group.name.trim();
        return name ? [{ id: group.id, name, expanded: group.expanded !== false, inputLevel: group.inputLevel === "top-level" ? "top-level" : "subthreads" }] : [];
      })
    : [];
  const valid = new Set(groups.map((group) => group.id));
  const assignments = {};
  if (value?.assignments && typeof value.assignments === "object") {
    for (const [threadKey, groupId] of Object.entries(value.assignments)) {
      if (typeof threadKey === "string" && valid.has(groupId)) assignments[threadKey] = groupId;
    }
  }
  return { groups, assignments };
}

export function createMobileSidebarGroup(state, name, id = `mobile-group-${Date.now().toString(36)}`) {
  const current = normaliseMobileSidebarGroups(state);
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed || current.groups.some((group) => group.name.localeCompare(trimmed, undefined, { sensitivity: "base" }) === 0)) return current;
  return { groups: [...current.groups, { id, name: trimmed, expanded: true, inputLevel: "subthreads" }], assignments: { ...current.assignments } };
}

export function renameMobileSidebarGroup(state, id, name) {
  const current = normaliseMobileSidebarGroups(state);
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return current;
  return { groups: current.groups.map((group) => (group.id === id ? { ...group, name: trimmed } : group)), assignments: { ...current.assignments } };
}

export function deleteMobileSidebarGroup(state, id) {
  const current = normaliseMobileSidebarGroups(state);
  const assignments = Object.fromEntries(Object.entries(current.assignments).filter(([, groupId]) => groupId !== id));
  return { groups: current.groups.filter((group) => group.id !== id), assignments };
}

export function toggleMobileSidebarGroup(state, id) {
  const current = normaliseMobileSidebarGroups(state);
  return { groups: current.groups.map((group) => (group.id === id ? { ...group, expanded: !group.expanded } : group)), assignments: { ...current.assignments } };
}

export function assignMobileSidebarThread(state, threadKey, groupId) {
  const current = normaliseMobileSidebarGroups(state);
  if (!current.groups.some((group) => group.id === groupId) || typeof threadKey !== "string" || !threadKey) return current;
  return { groups: current.groups.map((group) => ({ ...group })), assignments: { ...current.assignments, [threadKey]: groupId } };
}

export function unassignMobileSidebarThread(state, threadKey) {
  const current = normaliseMobileSidebarGroups(state);
  const assignments = { ...current.assignments };
  delete assignments[threadKey];
  return { groups: current.groups.map((group) => ({ ...group })), assignments };
}
