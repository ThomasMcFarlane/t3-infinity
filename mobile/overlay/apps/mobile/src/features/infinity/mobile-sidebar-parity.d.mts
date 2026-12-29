export type MobileSidebarSortMode = "custom" | "status" | "alphabetical";
export type MobileSidebarLocale = "en-GB" | "th";

export interface MobileSidebarLocaleOption {
  readonly code: MobileSidebarLocale;
  readonly flag: string;
  readonly label: string;
  readonly nativeLabel: string;
}

export interface MobileSidebarStrings {
  readonly needsInput: string;
  readonly order: string;
  readonly newGroupButton: string;
  readonly hiddenButton: (count: number) => string;
  readonly hiddenTitle: string;
  readonly hiddenEmpty: string;
  readonly hiddenSectionsHeading: string;
  readonly hiddenProjectsHeading: string;
  readonly hiddenThreadsHeading: string;
  readonly unhide: string;
  readonly unhideAll: string;
  readonly hideSection: string;
  readonly hideProject: string;
  readonly hideThread: string;
  readonly assignProject: string;
  readonly removeProjectAssignment: string;
  readonly sidebarOrderTitle: string;
  readonly newGroupTitle: string;
  readonly renameGroupTitle: string;
  readonly viewGroups: string;
  readonly viewProjects: string;
  readonly viewNative: string;
  readonly modeStatus: string;
  readonly modeAlphabetical: string;
  readonly modeCustom: string;
  readonly modeUpdatedAt: string;
  readonly modeCreatedAt: string;
  readonly shelfPending: string;
  readonly shelfEverything: string;
  readonly shelfWorking: string;
  readonly shelfSnoozed: string;
  readonly shelfSettled: string;
  readonly orchestratorsName: string;
  readonly close: string;
  readonly dismiss: string;
  readonly save: string;
  readonly saving: string;
  readonly cancel: string;
  readonly delete: string;
  readonly groupNameLabel: string;
  readonly groupNamePlaceholder: string;
  readonly invalidGroupName: string;
  readonly couldNotUpdateGroup: string;
  readonly reconnectToGroup: string;
  readonly serverGroups: string;
  readonly deviceGroups: string;
  readonly removeFromGroup: string;
  readonly pin: string;
  readonly unpin: string;
  readonly pinnedBadge: string;
  readonly moveUp: string;
  readonly moveDown: string;
  readonly renameGroup: string;
  readonly deleteGroup: string;
  readonly deleteGroupTitle: (name: string) => string;
  readonly deleteGroupMessage: string;
  readonly keepPendingInGroup: string;
  readonly inputLevelTopLevel: string;
  readonly inputLevelSubthreads: string;
  readonly hideOrchestratorSuffix: string;
  readonly emptyNeedsInputTitle: string;
  readonly emptyNeedsInputDetail: string;
  readonly optionsFor: (name: string) => string;
  readonly organiseThread: (title: string) => string;
  readonly languageSelectAria: string;
  readonly noGroupsYet: string;
}

export interface MobileSidebarGroupRecord {
  readonly id: string;
  readonly name: string;
  readonly expanded: boolean;
  readonly inputLevel: "top-level" | "subthreads";
}

export interface MobileSidebarGroupState {
  readonly groups: MobileSidebarGroupRecord[];
  readonly assignments: Record<string, string>;
  readonly projectAssignments?: Record<string, string>;
}

export const MOBILE_SIDEBAR_SORT_MODES: readonly MobileSidebarSortMode[];
export const MOBILE_SIDEBAR_DEFAULT_SORT_MODE: MobileSidebarSortMode;
export const MOBILE_SIDEBAR_LOCALE_OPTIONS: readonly MobileSidebarLocaleOption[];
export const MOBILE_SIDEBAR_STRINGS: Readonly<Record<MobileSidebarLocale, MobileSidebarStrings>>;

export function resolveMobileSidebarLocale(locale: unknown): MobileSidebarLocale;
export function getMobileSidebarStrings(locale: unknown): MobileSidebarStrings;
export function isNeedsInputThread(thread: Record<string, unknown> | null | undefined): boolean;
export function isOrchestratorTitle(title: unknown): boolean;
export function formatOrchestratorDisplayTitle(title: string): string;
export function normaliseMobileSidebarSortMode(mode: unknown): MobileSidebarSortMode;
export function sortMobileSidebarThreads<T>(
  threads: readonly T[],
  mode?: MobileSidebarSortMode | string,
  order?: readonly string[],
): T[];
export function filterMobileSidebarThreads<T>(
  threads: readonly T[],
  options?: {
    needsInputOnly?: boolean;
    groupId?: string | null;
    assignments?: Record<string, string>;
    projectAssignments?: Record<string, string>;
    hiddenThreads?: readonly string[];
    hiddenProjects?: readonly string[];
  },
): T[];
export function normaliseMobileSidebarGroups(value: unknown): MobileSidebarGroupState;
export function createMobileSidebarGroup(
  state: unknown,
  name: string,
  id?: string,
): MobileSidebarGroupState;
export function renameMobileSidebarGroup(
  state: unknown,
  id: string,
  name: string,
): MobileSidebarGroupState;
export function deleteMobileSidebarGroup(state: unknown, id: string): MobileSidebarGroupState;
export function toggleMobileSidebarGroup(state: unknown, id: string): MobileSidebarGroupState;
export function assignMobileSidebarThread(
  state: unknown,
  threadKey: string,
  groupId: string,
): MobileSidebarGroupState;
export function unassignMobileSidebarThread(
  state: unknown,
  threadKey: string,
): MobileSidebarGroupState;
export function assignMobileSidebarProject(
  state: unknown,
  projectKey: string,
  groupId: string,
): MobileSidebarGroupState;
export function unassignMobileSidebarProject(
  state: unknown,
  projectKey: string,
): MobileSidebarGroupState;
export function hideMobileSidebarItem<T extends Record<string, unknown>>(
  state: T,
  kind: "section" | "project" | "thread",
  key: string,
): T;
export function unhideMobileSidebarItem<T extends Record<string, unknown>>(
  state: T,
  kind: "section" | "project" | "thread",
  key: string,
): T;
export function clearHiddenMobileSidebarItems<T extends Record<string, unknown>>(state: T): T;
export function isMobileSidebarItemHidden(
  state: Record<string, unknown> | null | undefined,
  kind: "section" | "project" | "thread",
  key: string,
): boolean;
