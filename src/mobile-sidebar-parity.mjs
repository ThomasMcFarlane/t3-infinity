/**
 * Shared mobile sidebar parity model.
 * The desktop sidebar uses the same three ordering modes: custom, status, alphabetical.
 * Zero dependencies so mobile/scripts/prepare.mjs can copy this module byte-for-byte.
 */
export const MOBILE_SIDEBAR_SORT_MODES = Object.freeze(["custom", "status", "alphabetical"]);
export const MOBILE_SIDEBAR_DEFAULT_SORT_MODE = "custom";

export const MOBILE_SIDEBAR_LOCALE_OPTIONS = Object.freeze([
  Object.freeze({ code: "en-GB", flag: "🇬🇧", label: "English (UK)", nativeLabel: "English (UK)" }),
  Object.freeze({ code: "th", flag: "🇹🇭", label: "ไทย", nativeLabel: "ไทย" }),
]);

export function resolveMobileSidebarLocale(locale) {
  if (typeof locale !== "string") return "en-GB";
  const normalized = locale.trim().toLowerCase().replaceAll("_", "-");
  if (normalized === "th" || normalized.startsWith("th-")) {
    return "th";
  }
  return "en-GB";
}

export const MOBILE_SIDEBAR_STRINGS = Object.freeze({
  "en-GB": Object.freeze({
    needsInput: "Needs input",
    order: "Order",
    newGroupButton: "+ Group",
    hiddenButton: (count) => `Hidden (${count})`,
    hiddenTitle: "Hidden items",
    hiddenEmpty: "No hidden sections, projects or chats.",
    hiddenSectionsHeading: "Hidden sections",
    hiddenProjectsHeading: "Hidden projects",
    hiddenThreadsHeading: "Hidden chats",
    unhide: "Unhide",
    unhideAll: "Unhide all",
    hideSection: "Hide section",
    hideProject: "Hide project",
    hideThread: "Hide chat",
    assignProject: "Assign project to group",
    removeProjectAssignment: "Remove project from group",
    sidebarOrderTitle: "Sidebar order",
    newGroupTitle: "New group",
    renameGroupTitle: "Rename group",
    viewGroups: "Groups",
    viewProjects: "Projects",
    viewNative: "Native order",
    modeStatus: "Status",
    modeAlphabetical: "Alphabetical",
    modeCustom: "Custom",
    modeUpdatedAt: "Last updated",
    modeCreatedAt: "Date created",
    shelfPending: "Pending",
    shelfEverything: "Everything else",
    shelfWorking: "Working",
    shelfSnoozed: "Snoozed",
    shelfSettled: "Settled",
    close: "Close",
    dismiss: "Dismiss",
    save: "Save",
    saving: "Saving…",
    cancel: "Cancel",
    delete: "Delete",
    groupNameLabel: "Group name",
    groupNamePlaceholder: "Group name",
    invalidGroupName: "Enter a valid group name.",
    couldNotUpdateGroup: "Could not update group",
    reconnectToGroup: "Reconnect to a machine that allows group changes.",
    serverGroups: "Server groups",
    deviceGroups: "Groups on this device",
    removeFromGroup: "Remove from group",
    pin: "Pin",
    unpin: "Unpin",
    pinnedBadge: "Pinned",
    moveUp: "Move up",
    moveDown: "Move down",
    renameGroup: "Rename group",
    deleteGroup: "Delete group",
    deleteGroupTitle: (name) => `Delete ${name}?`,
    deleteGroupMessage: "Remove the group from its chats. The chats will remain.",
    keepPendingInGroup: "Keep pending in group",
    hideOrchestratorSuffix: "Hide 'Orchestrator' suffix",
    optionsFor: (name) => `Options for ${name}`,
    organiseThread: (title) => `Organise ${title}`,
    languageSelectAria: "Select language",
    noGroupsYet: "No groups yet.",
  }),
  th: Object.freeze({
    needsInput: "รอข้อมูล",
    order: "เรียงลำดับ",
    newGroupButton: "+ กลุ่ม",
    hiddenButton: (count) => `ซ่อนอยู่ (${count})`,
    hiddenTitle: "รายการที่ซ่อน",
    hiddenEmpty: "ไม่มีหมวดหมู่ โปรเจกต์ หรือแชทที่ซ่อนอยู่",
    hiddenSectionsHeading: "หมวดหมู่ที่ซ่อน",
    hiddenProjectsHeading: "โปรเจกต์ที่ซ่อน",
    hiddenThreadsHeading: "แชทที่ซ่อน",
    unhide: "แสดงอีกครั้ง",
    unhideAll: "แสดงทั้งหมด",
    hideSection: "ซ่อนหมวดหมู่",
    hideProject: "ซ่อนโปรเจกต์",
    hideThread: "ซ่อนแชท",
    assignProject: "ย้ายโปรเจกต์เข้ากลุ่ม",
    removeProjectAssignment: "นำโปรเจกต์ออกจากกลุ่ม",
    sidebarOrderTitle: "ลำดับแถบด้านข้าง",
    newGroupTitle: "กลุ่มใหม่",
    renameGroupTitle: "เปลี่ยนชื่อกลุ่ม",
    viewGroups: "กลุ่ม",
    viewProjects: "โปรเจกต์",
    viewNative: "ลำดับเริ่มต้น",
    modeStatus: "สถานะ",
    modeAlphabetical: "ตามตัวอักษร",
    modeCustom: "กำหนดเอง",
    modeUpdatedAt: "อัปเดตล่าสุด",
    modeCreatedAt: "วันที่สร้าง",
    shelfPending: "รอดำเนินการ",
    shelfEverything: "อื่นๆ ทั้งหมด",
    shelfWorking: "กำลังทำงาน",
    shelfSnoozed: "พักการแจ้งเตือน",
    shelfSettled: "เสร็จสิ้นแล้ว",
    close: "ปิด",
    dismiss: "ปิดหน้าต่าง",
    save: "บันทึก",
    saving: "กำลังบันทึก…",
    cancel: "ยกเลิก",
    delete: "ลบ",
    groupNameLabel: "ชื่อกลุ่ม",
    groupNamePlaceholder: "ชื่อกลุ่ม",
    invalidGroupName: "กรุณากรอกชื่อกลุ่มที่ถูกต้อง",
    couldNotUpdateGroup: "ไม่สามารถอัปเดตกลุ่มได้",
    reconnectToGroup: "เชื่อมต่อกับเครื่องที่อนุญาตให้แก้ไขกลุ่มอีกครั้ง",
    serverGroups: "กลุ่มบนเซิร์ฟเวอร์",
    deviceGroups: "กลุ่มบนอุปกรณ์นี้",
    removeFromGroup: "นำออกจากกลุ่ม",
    pin: "ปักหมุด",
    unpin: "เลิกปักหมุด",
    pinnedBadge: "ปักหมุดแล้ว",
    moveUp: "เลื่อนขึ้น",
    moveDown: "เลื่อนลง",
    renameGroup: "เปลี่ยนชื่อกลุ่ม",
    deleteGroup: "ลบกลุ่ม",
    deleteGroupTitle: (name) => `ลบ ${name} หรือไม่?`,
    deleteGroupMessage: "นำกลุ่มนี้ออกจากแชททั้งหมด โดยแชทยังคงอยู่",
    keepPendingInGroup: "เก็บรายการรอดำเนินการไว้ในกลุ่ม",
    hideOrchestratorSuffix: "ซ่อนคำว่า 'Orchestrator' ต่อท้าย",
    optionsFor: (name) => `ตัวเลือกสำหรับ ${name}`,
    organiseThread: (title) => `จัดการ ${title}`,
    languageSelectAria: "เลือกภาษา",
    noGroupsYet: "ยังไม่มีกลุ่ม",
  }),
});

export function getMobileSidebarStrings(locale) {
  return MOBILE_SIDEBAR_STRINGS[resolveMobileSidebarLocale(locale)];
}

export function isNeedsInputThread(thread) {
  return Boolean(
    thread?.hasPendingApprovals ||
      thread?.hasPendingUserInput ||
      thread?.hasPendingAdrs ||
      thread?.hasPendingReadyForTest ||
      thread?.pendingSubagentRequest ||
      (typeof thread?.pendingGuestMessageCount === "number" && thread.pendingGuestMessageCount > 0),
  );
}

function keyOf(thread) {
  return thread?.key ?? `${thread?.environmentId ?? ""}:${thread?.id ?? ""}`;
}

function projectKeyOf(thread) {
  if (typeof thread?.projectKey === "string" && thread.projectKey) return thread.projectKey;
  if (thread?.environmentId && thread?.projectId) return `${thread.environmentId}:${thread.projectId}`;
  return null;
}

function timestampOf(thread) {
  const value = thread?.updatedAt ?? thread?.latestUserMessageAt ?? thread?.createdAt;
  const parsed = typeof value === "number" ? value : Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mobileSidebarAttentionRank(thread) {
  if (thread?.hasPendingApprovals || thread?.pendingSubagentRequest === "approval") return 1;
  if (
    thread?.hasPendingUserInput ||
    thread?.pendingSubagentRequest === "user_input" ||
    (typeof thread?.pendingGuestMessageCount === "number" && thread.pendingGuestMessageCount > 0)
  ) return 2;
  if (thread?.hasPendingAdrs) return 3;
  if (thread?.hasPendingReadyForTest) return 4;
  return 5;
}

function statusBucket(thread) {
  if (isNeedsInputThread(thread)) return 0;
  const status = String(thread?.latestRun?.status ?? thread?.runtime?.status ?? "").toLowerCase();
  if (["failed", "error"].includes(status)) return 1;
  if (["preparing", "queued", "starting", "running", "working", "in_progress", "waiting"].includes(status)) return 2;
  return 3;
}

export function isOrchestratorTitle(title) {
  return typeof title === "string" && title.trim().length >= 12 && /\bOrchestrator$/i.test(title.trim());
}

export function formatOrchestratorDisplayTitle(title) {
  if (typeof title !== "string") return title;
  const trimmed = title.trim();
  if (!/\bOrchestrator$/i.test(trimmed)) return title;
  const stripped = trimmed.replace(/\s*\bOrchestrator$/i, "").trim();
  return stripped || trimmed;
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
      if (statusBucket(left) === 0) {
        const attnCmp = mobileSidebarAttentionRank(left) - mobileSidebarAttentionRank(right);
        if (attnCmp !== 0) return attnCmp;
      }
      const recent = timestampOf(right) - timestampOf(left);
      if (recent !== 0) return recent;
    }
    return leftKey.localeCompare(rightKey);
  });
}

function normaliseKeyList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item === "string" && item.trim()) seen.add(item);
  }
  return [...seen];
}

export function filterMobileSidebarThreads(
  threads,
  {
    needsInputOnly = false,
    groupId = null,
    assignments = {},
    projectAssignments = {},
    hiddenThreads = [],
    hiddenProjects = [],
  } = {},
) {
  if (!Array.isArray(threads)) return [];
  const hiddenThreadSet = new Set(normaliseKeyList(hiddenThreads));
  const hiddenProjectSet = new Set(normaliseKeyList(hiddenProjects));
  return threads.filter((thread) => {
    const tKey = keyOf(thread);
    const pKey = projectKeyOf(thread);
    if (hiddenThreadSet.has(tKey)) return false;
    if (pKey && hiddenProjectSet.has(pKey)) return false;
    if (needsInputOnly && !isNeedsInputThread(thread)) return false;
    if (groupId !== null) {
      const resolvedGroup = Object.hasOwn(assignments, tKey)
        ? assignments[tKey]
        : pKey && Object.hasOwn(projectAssignments, pKey)
          ? projectAssignments[pKey]
          : null;
      if (resolvedGroup !== groupId) return false;
    }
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
  const projectAssignments = {};
  if (value?.projectAssignments && typeof value.projectAssignments === "object") {
    for (const [projKey, groupId] of Object.entries(value.projectAssignments)) {
      if (typeof projKey === "string" && valid.has(groupId)) projectAssignments[projKey] = groupId;
    }
  }
  return {
    groups,
    assignments,
    ...(Object.keys(projectAssignments).length > 0 ? { projectAssignments } : {}),
  };
}

export function createMobileSidebarGroup(state, name, id = `mobile-group-${Date.now().toString(36)}`) {
  const current = normaliseMobileSidebarGroups(state);
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed || current.groups.some((group) => group.name.localeCompare(trimmed, undefined, { sensitivity: "base" }) === 0)) return current;
  return {
    ...current,
    groups: [...current.groups, { id, name: trimmed, expanded: true, inputLevel: "subthreads" }],
    assignments: { ...current.assignments },
  };
}

export function renameMobileSidebarGroup(state, id, name) {
  const current = normaliseMobileSidebarGroups(state);
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return current;
  return {
    ...current,
    groups: current.groups.map((group) => (group.id === id ? { ...group, name: trimmed } : group)),
    assignments: { ...current.assignments },
  };
}

export function deleteMobileSidebarGroup(state, id) {
  const current = normaliseMobileSidebarGroups(state);
  const assignments = Object.fromEntries(Object.entries(current.assignments).filter(([, groupId]) => groupId !== id));
  const projectAssignments = Object.fromEntries(
    Object.entries(current.projectAssignments ?? {}).filter(([, groupId]) => groupId !== id),
  );
  return {
    groups: current.groups.filter((group) => group.id !== id),
    assignments,
    ...(Object.keys(projectAssignments).length > 0 ? { projectAssignments } : {}),
  };
}

export function toggleMobileSidebarGroup(state, id) {
  const current = normaliseMobileSidebarGroups(state);
  return {
    ...current,
    groups: current.groups.map((group) => (group.id === id ? { ...group, expanded: !group.expanded } : group)),
    assignments: { ...current.assignments },
  };
}

export function assignMobileSidebarThread(state, threadKey, groupId) {
  const current = normaliseMobileSidebarGroups(state);
  if (!current.groups.some((group) => group.id === groupId) || typeof threadKey !== "string" || !threadKey) return current;
  return { ...current, groups: current.groups.map((group) => ({ ...group })), assignments: { ...current.assignments, [threadKey]: groupId } };
}

export function unassignMobileSidebarThread(state, threadKey) {
  const current = normaliseMobileSidebarGroups(state);
  const assignments = { ...current.assignments };
  delete assignments[threadKey];
  return { ...current, groups: current.groups.map((group) => ({ ...group })), assignments };
}

export function assignMobileSidebarProject(state, projectKey, groupId) {
  const current = normaliseMobileSidebarGroups(state);
  if (!current.groups.some((group) => group.id === groupId) || typeof projectKey !== "string" || !projectKey) return current;
  return {
    ...current,
    groups: current.groups.map((group) => ({ ...group })),
    projectAssignments: { ...(current.projectAssignments ?? {}), [projectKey]: groupId },
  };
}

export function unassignMobileSidebarProject(state, projectKey) {
  const current = normaliseMobileSidebarGroups(state);
  const projectAssignments = { ...(current.projectAssignments ?? {}) };
  delete projectAssignments[projectKey];
  return {
    groups: current.groups.map((group) => ({ ...group })),
    assignments: { ...current.assignments },
    ...(Object.keys(projectAssignments).length > 0 ? { projectAssignments } : {}),
  };
}

const HIDDEN_FIELD_BY_KIND = Object.freeze({
  section: "hiddenSections",
  project: "hiddenProjects",
  thread: "hiddenThreads",
});

export function hideMobileSidebarItem(state, kind, key) {
  const field = HIDDEN_FIELD_BY_KIND[kind];
  if (!field || typeof key !== "string" || !key.trim()) return state ?? {};
  const list = normaliseKeyList(state?.[field]);
  if (list.includes(key)) return { ...(state ?? {}), [field]: list };
  return { ...(state ?? {}), [field]: [...list, key] };
}

export function unhideMobileSidebarItem(state, kind, key) {
  const field = HIDDEN_FIELD_BY_KIND[kind];
  if (!field) return state ?? {};
  const list = normaliseKeyList(state?.[field]).filter((item) => item !== key);
  return { ...(state ?? {}), [field]: list };
}

export function clearHiddenMobileSidebarItems(state) {
  return {
    ...(state ?? {}),
    hiddenSections: [],
    hiddenProjects: [],
    hiddenThreads: [],
  };
}

export function isMobileSidebarItemHidden(state, kind, key) {
  const field = HIDDEN_FIELD_BY_KIND[kind];
  if (!field || typeof key !== "string") return false;
  return normaliseKeyList(state?.[field]).includes(key);
}
