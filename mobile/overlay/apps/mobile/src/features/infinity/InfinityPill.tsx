import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type ListRenderItemInfo,
  type ViewInstance,
} from "react-native";
import Storage from "expo-sqlite/kv-store";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardEvents } from "react-native-keyboard-controller";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ProviderIcon } from "../../components/ProviderIcon";
import { useProjects, useThreadShells } from "../../state/entities";
import { PillOverlay, useReduceMotion, type Anchor } from "./PillOverlay";
import { resolveScaledPillHeaderClearancePx } from "./keyboardOffset";
import {
  buildCanonicalProjectIconGroupIndex,
  buildCanonicalProjectIconIndex,
  matchCanonicalEnvironmentProject,
  matchCanonicalEnvironmentProjects,
} from "./projectIconMatch";
import { Asked, QuestionText, ThreadLink } from "./QuestionText";
import { deriveWidgetScope, parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { useInlineVoiceDock } from "../voice-input/GlobalVoiceInputControl";
import {
  hasMomentoSynced,
  isMomentoApiIconUrl,
  MOMENTO_ORIGIN,
  useMomento,
} from "./useMomento";
import {
  clearPendingNotificationTarget,
  consumePendingNotificationTarget,
  getPendingNotificationTarget,
  subscribePendingNotificationTarget,
} from "./useNotifications";
import { parseApprovalCard } from "./approvalCard";
import {
  formatHostApprovalTitle,
  hostApprovalRowId,
  isHostApprovalThreadArchived,
  isHostApprovalThreadSettled,
  type HostApprovalThreadCandidate,
} from "./hostApprovals";
import { InboxHostApprovalCard, useInboxHostApprovals } from "./useInboxHostApprovals";
import {
  resolveApprovalThreadLineage,
  resolveProjectKey,
  isApprovalQuestion,
  isPendingAdrSignOff,
  isReadyForTestQuestion,
  extractThreadIdFromLink,
  parseThreadRef,
  type AdrSummary,
  type Task,
  type Question,
} from "./momento-api-client.mjs";
import {
  HOST_WORK_STATUSES,
  resolvePillRunningState,
  type HostWorkRow,
} from "./thread-running-state.mjs";
import {
  createSeenStore,
  latchWorkingIdentity,
  nextPillChoreographyStage,
  PILL_STAGE_DURATION_MS,
  reconcile,
  selectDefaultTab,
  selectTab,
  type Drawer,
  type Row,
  type Tab,
  type ThreadWorkingLatch,
} from "./attention";
import { Choice, pruneApprovalReasonDrafts, QuestionDetail, expired } from "./QuestionDetail";
import { AdrDetail } from "./AdrDetail";
import { PillBar, SymbolIcon } from "./PillBar";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { getPillCopy } from "./pillI18n";
import { InboxProjectsButton, InboxProjectsPicker, ProjectAvatar } from "./InboxProjectsPicker";
import {
  buildInboxProjectCatalog,
  canonicalizeProjectKey,
  filterInboxProjectsByQuery,
  getInboxFilterStrings,
  isInboxFilterScope,
  matchesSelectedProjects,
  readPersistedInboxProjectFilter,
  resolveInboxFilterLocale,
  resolveStrictCanonicalProjectIconUrl,
  sanitizeInboxIconUrl,
  toggleSelectedProjectKey,
  writePersistedInboxProjectFilter,
} from "./inbox-project-filter.mjs";
import {
  readSidebarLocale,
  setSidebarLocale,
  subscribeSidebarLocale,
} from "./useSidebarList";

type RequestCard = { id: string; title: string; detail: ReactNode };
type Props = {
  threadId?: string;
  threadTitle?: string | null;
  scope?: "inbox" | "project" | "thread";
  environmentId?: string;
  workspacePath?: string | null;
  projectKey?: string | null;
  projectAliases?: string[];
  running?: boolean;
  activity?: string | null;
  provider?: string;
  startedAt?: string | null;
  pendingBackgroundTasks?: ReadonlyArray<any> | null;
  projectedSubagents?: ReadonlyArray<any> | null;
  childSubagentShells?: ReadonlyArray<any> | null;
  reopenedRemoteTaskIds?: ReadonlySet<string> | null;
  runningSubagentCount?: number | null;
  turnStatus?: string | null;
  blockedOnThreadWait?: boolean | null;
  hasPendingChildRuns?: boolean | null;
  remoteWorking?: boolean | null;
  input?: RequestCard;
  approvals?: RequestCard[];
  bottom?: number;
  onOpenThread: (params: { environmentId: string; threadId: string }) => void;
  projectIcons?: Record<string, string | null | undefined>;
  allowedIconOrigins?: ReadonlyArray<string>;
};
type Item = Row & {
  task?: Task;
  hostWork?: HostWorkRow["hostWork"];
  question?: Question;
  adr?: AdrSummary;
  detail?: ReactNode;
  threadRef?: { readonly environmentId: string; readonly threadId: string };
  threadTitle?: string;
};
const seenKey = "infinity.attention.seen";
const seenStore = createSeenStore(Storage, seenKey);
const EMPTY_ITEMS: Item[] = [];
const EMPTY_SELECTED_PROJECTS: string[] = [];
const EMPTY_PROJECT_CATALOG: ReturnType<typeof buildInboxProjectCatalog> = [];

function resolveMobileIconUrlWithOrigins(
  url: unknown,
  trustedIconOrigins: ReadonlyArray<string>,
): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  // Never pass raw unauthenticated Momento /api/... icon URLs to <Image>;
  // wait for useMomento to resolve them into authenticated data URIs.
  if (isMomentoApiIconUrl(trimmed, MOMENTO_ORIGIN)) return null;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /[\u0000-\u001f\u007f\\\s]/.test(trimmed)) return null;
    try {
      const base = new URL(MOMENTO_ORIGIN);
      if (base.protocol !== "https:") return null;
      const resolved = new URL(trimmed, base.origin);
      if (resolved.origin !== base.origin || resolved.username || resolved.password) return null;
      if (isMomentoApiIconUrl(resolved.href, MOMENTO_ORIGIN)) return null;
      return sanitizeInboxIconUrl(resolved.href, trustedIconOrigins);
    } catch {
      return null;
    }
  }
  return sanitizeInboxIconUrl(trimmed, trustedIconOrigins);
}

function matchesDeepLinkRow(
  row: Item,
  target: { readonly questionId: string; readonly approvalId?: string | null } | null,
): boolean {
  if (!target) return false;
  if (row.id === `question:${target.questionId}`) return true;
  if (target.approvalId) {
    return (
      row.id === `approval:${target.approvalId}` ||
      row.id === `host:${target.approvalId}` ||
      row.id === `question:${target.approvalId}`
    );
  }
  return false;
}

function CompactChip({
  label,
  disabled,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="min-h-8 shrink-0 flex-row items-center justify-center rounded-lg px-2 py-1 active:opacity-70"
      style={{ opacity: disabled ? 0.4 : 1 }}
    >
      <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground-muted">
        {label}
      </Text>
    </Pressable>
  );
}

function CloseIcon({ color }: { color: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round">
      <Path d="M18 6L6 18M6 6l12 12" />
    </Svg>
  );
}

function RowStatusDot({ color }: { color: string }) {
  return (
    <Svg width={8} height={8} viewBox="0 0 8 8" fill="none">
      <Circle cx={4} cy={4} r={3} fill={color} />
    </Svg>
  );
}

const RowProjectAvatar = memo(function RowProjectAvatar({
  projectKey,
  directIconUrl,
  iconSources,
  canonicalProjectGroupIndex,
  resolveMobileIconUrl,
  dark,
  size = 14,
}: {
  projectKey: string;
  directIconUrl: unknown;
  iconSources: ReadonlyArray<Record<string, string | null | undefined>>;
  canonicalProjectGroupIndex: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>;
  resolveMobileIconUrl: (url: unknown) => string | null;
  dark: boolean;
  size?: number;
}) {
  const canonicalKey = canonicalizeProjectKey(projectKey);
  const envProjects = canonicalKey
    ? matchCanonicalEnvironmentProjects(canonicalKey, canonicalProjectGroupIndex)
    : [];
  const iconUrl =
    resolveMobileIconUrl(directIconUrl) ??
    resolveStrictCanonicalProjectIconUrl(projectKey, iconSources, resolveMobileIconUrl);
  return (
    <ProjectAvatar
      project={{ displayKey: projectKey, iconUrl }}
      envProjects={envProjects}
      dark={dark}
      size={size}
    />
  );
});

type PillListRowProps = {
  row: Item;
  isOwnLive: boolean;
  isProjectIconRow: boolean;
  isRftRow: boolean;
  isCurrentTurn: boolean;
  isUnread: boolean;
  showDivider: boolean;
  accentColor: string;
  activeProvider?: string;
  currentTurnLabel: string;
  readyForTestLabel: string;
  iconSources: ReadonlyArray<Record<string, string | null | undefined>>;
  canonicalProjectGroupIndex: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>;
  resolveMobileIconUrl: (url: unknown) => string | null;
  dark: boolean;
  onOpen: (row: Item) => void;
};

const PillListRow = memo(function PillListRow({
  row,
  isOwnLive,
  isProjectIconRow,
  isRftRow,
  isCurrentTurn,
  isUnread,
  showDivider,
  accentColor,
  activeProvider,
  currentTurnLabel,
  readyForTestLabel,
  iconSources,
  canonicalProjectGroupIndex,
  resolveMobileIconUrl,
  dark,
  onOpen,
}: PillListRowProps) {
  const rowProjectKey = row.project.trim();
  const rowDirectIconUrl =
    row.question?.project_icon_url ??
    row.question?.icon_url ??
    row.task?.project_icon_url ??
    row.task?.icon_url ??
    null;
  const metaParts = isCurrentTurn
    ? [row.project, currentTurnLabel]
    : [
        row.project,
        row.threadTitle,
        ...(isRftRow ? [readyForTestLabel] : []),
        ...(row.severity && row.severity !== "Normal" ? [row.severity] : []),
      ];
  const metaText = metaParts.filter(Boolean).join(" · ");
  return (
    <Pressable
      onPress={() => onOpen(row)}
      accessibilityRole="button"
      className={`min-w-0 flex-row items-center gap-2.5 rounded-xl px-2 py-2.5 active:bg-subtle ${showDivider ? "border-b border-input-border/40" : ""}`}
    >
      {isOwnLive ? (
        <View className="size-6 shrink-0 items-center justify-center rounded-full border border-emerald-500">
          <ProviderIcon provider={activeProvider} size={13} />
        </View>
      ) : (
        <View className="w-2.5 shrink-0 items-center justify-center">
          {isUnread && <RowStatusDot color={accentColor} />}
        </View>
      )}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={`text-sm ${isOwnLive || isUnread ? "font-t3-bold" : "font-t3-medium"}`}
          numberOfLines={2}
        >
          {row.title}
        </Text>
        {metaText.length > 0 ? (
          <View className="min-w-0 flex-row items-center gap-1.5">
            {isProjectIconRow && rowProjectKey ? (
              <RowProjectAvatar
                projectKey={rowProjectKey}
                directIconUrl={rowDirectIconUrl}
                iconSources={iconSources}
                canonicalProjectGroupIndex={canonicalProjectGroupIndex}
                resolveMobileIconUrl={resolveMobileIconUrl}
                dark={dark}
                size={14}
              />
            ) : null}
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
              {metaText}
            </Text>
          </View>
        ) : null}
      </View>
      {row.question && (
        <View className="shrink-0 items-end">
          <Asked at={row.question.created_at} />
        </View>
      )}
      {!row.question && row.adr && (row.adr.created_at || row.adr.updated_at) ? (
        <View className="shrink-0 items-end">
          <Asked at={row.adr.created_at ?? row.adr.updated_at ?? undefined} />
        </View>
      ) : null}
    </Pressable>
  );
});

function isPendingTargetExpired(expiresAt: number): boolean {
  return Date.now() >= expiresAt;
}

export const InfinityPill = memo(function InfinityPill(props: Props) {
  const { questions, adrs, allQuestions, refreshAdrs, feed, paused, retrying, focused, refresh, resolve, projectIcons: hookProjectIcons } = useMomento(props);
  useEffect(() => {
    if (!hasMomentoSynced()) return;
    const openIds = new Set(
      allQuestions
        .filter((q) => !expired(q))
        .map((q) => q.id),
    );
    pruneApprovalReasonDrafts(openIds);
  }, [allQuestions]);
  const t3Projects = useProjects();
  const threadShells = useThreadShells();
  const canonicalProjectGroupIndex = useMemo(
    () => buildCanonicalProjectIconGroupIndex(t3Projects),
    [t3Projects],
  );
  const canonicalProjectIndex = useMemo(
    () => buildCanonicalProjectIconIndex(t3Projects),
    [t3Projects],
  );
  const voiceDock = useInlineVoiceDock(focused);
  const [showReason, setShowReason] = useState(false);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [linkedAdrId, setLinkedAdrId] = useState<string | null>(null);
  const [closingDrawer, setClosingDrawer] = useState<Drawer>(null);
  const [closingStage, setClosingStage] = useState<"closing-y" | "closing-x" | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotionPref = useReduceMotion();
  const [latchedWorking, setLatchedWorking] = useState<ThreadWorkingLatch>({ key: null });
  const [showProjectPicker, setShowProjectPicker] = useState(false);
  const [projectSearchQuery, setProjectSearchQuery] = useState("");
  const [selectedProjects, setSelectedProjects] = useState<string[]>(() =>
    readPersistedInboxProjectFilter(Storage),
  );
  const filterLocale = useSyncExternalStore(subscribeSidebarLocale, readSidebarLocale);
  const root = useRef<ViewInstance>(null);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  const pendingTarget = useSyncExternalStore(
    subscribePendingNotificationTarget,
    getPendingNotificationTarget,
    getPendingNotificationTarget,
  );
  const [pinnedDeepLinkTarget, setPinnedDeepLinkTarget] = useState<{
    readonly questionId: string;
    readonly approvalId: string | null;
  } | null>(null);
  const seen = useSyncExternalStore(
    seenStore.subscribe,
    seenStore.getSnapshot,
    seenStore.getSnapshot,
  );
  const open = useCallback((row: Item) => {
    seenStore.markSeen(row.id, row.revision);
    setPinnedDeepLinkTarget(null);
    setDrawer({ tab: row.tab, selected: row.id });
  }, []);
  const { height, width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { colors, colorScheme } = useControlTheme();
  const formattingLocale = useFormattingLocale();
  const dark = colorScheme === "dark";
  const threadKey = props.threadId ? `${props.environmentId ?? ""}:${props.threadId}` : null;
  useEffect(() => {
    setDrawer(null);
    setLinkedAdrId(null);
    setClosingDrawer(null);
    setClosingStage(null);
    setShowReason(false);
  }, [threadKey]);
  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, [threadKey]);
  useEffect(() => {
    setShowProjectPicker(false);
    setProjectSearchQuery("");
    setPinnedDeepLinkTarget(null);
  }, [threadKey, props.scope]);
  const currentThreadShell = useMemo(() => {
    if (!props.threadId) return null;
    return threadShells.find(
      (shell) =>
        shell.id === props.threadId &&
        (!props.environmentId || shell.environmentId === props.environmentId),
    ) ?? null;
  }, [threadShells, props.threadId, props.environmentId]);
  const derivedChildSubagentShells = useMemo(() => {
    const isVisibleChild = (shell: unknown): boolean => {
      const candidate = shell as unknown as HostApprovalThreadCandidate;
      return !isHostApprovalThreadArchived(candidate) && !isHostApprovalThreadSettled(candidate);
    };
    if (Array.isArray(props.childSubagentShells) && props.childSubagentShells.length > 0) {
      return props.childSubagentShells.filter(isVisibleChild);
    }
    if (!props.threadId) return [];
    return threadShells.filter((shell) => {
      if (shell.id === props.threadId && shell.environmentId === props.environmentId) return false;
      if (!isVisibleChild(shell)) return false;
      const delegatedParent =
        shell.delegatedFrom &&
        shell.delegatedFrom.threadId === props.threadId &&
        (!props.environmentId || shell.delegatedFrom.environmentId === props.environmentId);
      const lineageParent =
        shell.lineage?.parentThreadId === props.threadId &&
        shell.lineage?.relationshipToParent === "subagent" &&
        (!props.environmentId || shell.environmentId === props.environmentId);
      return Boolean(delegatedParent || lineageParent);
    });
  }, [props.childSubagentShells, props.threadId, props.environmentId, threadShells]);
  const pillRunningState = useMemo(() => {
    const mergedPendingBgTasks = [
      ...(Array.isArray((currentThreadShell as { pendingBackgroundTasks?: ReadonlyArray<any> } | null)?.pendingBackgroundTasks)
        ? ((currentThreadShell as { pendingBackgroundTasks?: ReadonlyArray<any> }).pendingBackgroundTasks ?? [])
        : []),
      ...(Array.isArray(props.pendingBackgroundTasks) ? props.pendingBackgroundTasks : []),
    ];
    const shellRunningSubagentCount =
      (currentThreadShell as { runningSubagentCount?: number | null } | null)?.runningSubagentCount ?? null;
    const effectiveRunningSubagentCount =
      typeof props.runningSubagentCount === "number"
        ? Math.max(props.runningSubagentCount, shellRunningSubagentCount ?? 0)
        : shellRunningSubagentCount;
    const effectiveTurnRunning =
      Boolean(props.running) ||
      Boolean(props.remoteWorking) ||
      Boolean((currentThreadShell as { remoteWorking?: boolean } | null)?.remoteWorking);
    return resolvePillRunningState({
      isThreadRunning: effectiveTurnRunning,
      context: {
        environmentId: props.environmentId ?? null,
        threadId: props.threadId ?? null,
        pendingBackgroundTasks: mergedPendingBgTasks,
        projectedSubagents: props.projectedSubagents ?? null,
        childSubagentShells: derivedChildSubagentShells,
        reopenedRemoteTaskIds: props.reopenedRemoteTaskIds ?? null,
        runningSubagentCount: effectiveRunningSubagentCount,
      },
      activeTasksCount: feed?.activeTasks.length ?? 0,
      isMomentoUnavailable: Boolean(paused && !feed?.activeTasks.length),
    });
  }, [
    currentThreadShell,
    props.pendingBackgroundTasks,
    props.runningSubagentCount,
    props.running,
    props.remoteWorking,
    props.environmentId,
    props.threadId,
    props.projectedSubagents,
    props.reopenedRemoteTaskIds,
    derivedChildSubagentShells,
    feed?.activeTasks.length,
    paused,
  ]);
  const isCurrentThreadActive = pillRunningState.isCurrentThreadActive;
  const hostWorkRows = pillRunningState.hostWork;
  useEffect(() => {
    setLatchedWorking((prev) => {
      const next = latchWorkingIdentity(prev, {
        key: threadKey,
        provider: props.provider,
        running: isCurrentThreadActive,
        startedAt: props.startedAt,
        nowIso: isCurrentThreadActive ? new Date().toISOString() : undefined,
      });
      if (
        prev.key === next.key &&
        prev.provider === next.provider &&
        prev.startedAt === next.startedAt
      ) {
        return prev;
      }
      return next;
    });
  }, [threadKey, props.provider, isCurrentThreadActive, props.startedAt]);
  const activeProvider =
    (typeof props.provider === "string" && props.provider.trim() ? props.provider.trim() : undefined) ??
    (latchedWorking.key === threadKey ? latchedWorking.provider : undefined);
  const activeStartedAt = isCurrentThreadActive
    ? props.startedAt || (latchedWorking.key === threadKey ? latchedWorking.startedAt : undefined)
    : undefined;
  const widgetScope = deriveWidgetScope({ scope: props.scope, threadTitle: props.threadTitle });
  const isInboxPill = Boolean(isInboxFilterScope(widgetScope));
  const filterStrings = getInboxFilterStrings(filterLocale);
  const activeSelectedProjects = isInboxPill ? selectedProjects : EMPTY_SELECTED_PROJECTS;
  const hasActiveProjectFilter = Boolean(isInboxPill && activeSelectedProjects.length > 0);
  const project =
    resolveProjectKey({ ...props, scope: widgetScope }) ?? "";
  const hydrateApprovalDetails = Boolean(
    isInboxPill && (drawer?.tab === "approval" || closingDrawer?.tab === "approval"),
  );
  const inboxHostApprovals = useInboxHostApprovals({
    enabled: isInboxPill,
    hydrateDetails: hydrateApprovalDetails,
    ownEnvironmentId: props.environmentId,
    ownThreadId: props.threadId,
    ownApprovals: props.approvals,
    projects: t3Projects,
  });
  const rows = useMemo<Item[]>(() => {
    const nextRows: Item[] = [];
    const card = (tab: Tab, request: RequestCard) => {
      nextRows.push({
        ...request,
        id: JSON.stringify([props.environmentId, props.threadId, tab, request.id]),
        severity: tab === "approval" ? "High" : "Normal",
        project,
        tab,
        revision: request.id,
      });
    };
    for (const approval of props.approvals ?? []) card("approval", approval);
    for (const entry of inboxHostApprovals) {
      nextRows.push({
        id: hostApprovalRowId(entry.approval.requestId),
        title: formatHostApprovalTitle(entry.approval),
        project: entry.projectLabel,
        tab: "approval",
        severity: "High",
        revision: entry.approval.createdAt || entry.approval.requestId,
        threadRef: entry.thread,
        threadTitle: entry.title,
        detail: <InboxHostApprovalCard entry={entry} />,
      });
    }
    if (props.input) card("input", props.input);
    for (const q of questions) {
      if ((q.status && q.status !== "open") || expired(q)) continue;
      const approval = isApprovalQuestion(q);
      const rft = !approval && isReadyForTestQuestion(q);
      const tab: Tab = approval ? "approval" : rft ? "ready_for_test" : "input";
      nextRows.push({
        id: "question:" + q.id,
        title: q.title || q.prompts?.[0]?.prompt || q.id,
        project: q.project_key ?? q.project ?? "",
        tab,
        question: q,
        severity: q.severity || (approval ? "High" : "Normal"),
        revision: q.updated_at ?? q.created_at ?? q.id,
      });
    }
    for (const adr of adrs ?? []) {
      if (!isPendingAdrSignOff(adr)) continue;
      nextRows.push({
        id: "adr:" + adr.id,
        title: adr.adr_number ? `ADR-${adr.adr_number}: ${adr.title}` : (adr.title || adr.id),
        project: adr.project ?? "",
        tab: "adr",
        adr,
        severity: "Normal",
        revision: String(adr.revision ?? adr.updated_at ?? adr.id),
      });
    }
    const taskRow = (task: Task, tab: Tab) => {
      nextRows.push({
        id: "task:" + task.id,
        task,
        title: task.title,
        tab,
        project: task.project_key ?? task.project ?? project,
        severity: task.priority == null ? "Normal" : "P" + task.priority,
        revision: task.updated_at ?? task.id,
      });
    };
    for (const task of feed?.waitingTasks ?? []) taskRow(task, "waiting");
    for (const hw of hostWorkRows) {
      nextRows.push({
        id: hw.id,
        tab: "own",
        title: hw.title,
        severity: "Normal",
        project: hw.hostWork.meta,
        revision: hw.status,
        hostWork: hw.hostWork,
        ...(hw.hostWork.target ? { threadRef: hw.hostWork.target } : {}),
      });
    }
    for (const task of feed?.activeTasks ?? []) taskRow(task, "own");
    if (props.running && !hostWorkRows.length && !feed?.activeTasks.length) {
      const turnStatus = HOST_WORK_STATUSES.get(props.turnStatus ?? "") ?? "Running";
      nextRows.push({
        id: "run:" + props.environmentId + ":" + props.threadId,
        tab: "own",
        title: props.activity || props.threadTitle?.trim() || "Working",
        severity: "Normal",
        project: [turnStatus, project].filter(Boolean).join(" · "),
        revision: props.startedAt ?? "running",
      });
    }
    return nextRows;
  }, [
    props.approvals,
    props.environmentId,
    props.threadId,
    props.threadTitle,
    props.input,
    props.running,
    props.activity,
    props.startedAt,
    props.turnStatus,
    hostWorkRows,
    inboxHostApprovals,
    project,
    questions,
    adrs,
    feed?.waitingTasks,
    feed?.activeTasks,
  ]);
  const rawUnfilteredCounts = useMemo(() => {
    const unfilteredCounts = { own: 0, waiting: 0, ready_for_test: 0, input: 0, approval: 0, adr: 0 };
    for (const row of rows) unfilteredCounts[row.tab]++;
    return unfilteredCounts;
  }, [rows]);
  const unfilteredCounts = useMemo(
    () => ({
      own: rawUnfilteredCounts.own,
      waiting: rawUnfilteredCounts.waiting,
      ready_for_test: rawUnfilteredCounts.ready_for_test,
      input: rawUnfilteredCounts.input,
      approval: rawUnfilteredCounts.approval,
      adr: rawUnfilteredCounts.adr,
    }),
    [
      rawUnfilteredCounts.own,
      rawUnfilteredCounts.waiting,
      rawUnfilteredCounts.ready_for_test,
      rawUnfilteredCounts.input,
      rawUnfilteredCounts.approval,
      rawUnfilteredCounts.adr,
    ],
  );
  const trustedIconOrigins = useMemo(
    () => (props.allowedIconOrigins?.length ? props.allowedIconOrigins : [MOMENTO_ORIGIN]),
    [props.allowedIconOrigins],
  );
  const resolveMobileIconUrl = useCallback(
    (url: unknown): string | null => resolveMobileIconUrlWithOrigins(url, trustedIconOrigins),
    [trustedIconOrigins],
  );
  const mergedIconSources = useMemo(
    () => [
      ...(props.projectIcons ? [props.projectIcons] : []),
      ...(hookProjectIcons ? [hookProjectIcons] : []),
    ],
    [props.projectIcons, hookProjectIcons],
  );
  const projectCatalog = useMemo(() => {
    if (!isInboxPill || !showProjectPicker) return EMPTY_PROJECT_CATALOG;
    return buildInboxProjectCatalog(
      rows
        .filter((row) => row.tab === "ready_for_test" || row.tab === "input" || row.tab === "approval" || row.tab === "adr")
        .map((row) => ({
          projectKey: row.project || null,
          iconUrl:
            row.question?.project_icon_url ??
            row.question?.icon_url ??
            row.task?.project_icon_url ??
            row.task?.icon_url ??
            null,
          tab: row.tab,
        })),
      {
        selectedKeys: activeSelectedProjects,
        iconSources: mergedIconSources,
        sanitizeIconUrl: resolveMobileIconUrl,
      },
    );
  }, [isInboxPill, showProjectPicker, rows, activeSelectedProjects, mergedIconSources, resolveMobileIconUrl]);
  const filteredCatalog = useMemo(
    () =>
      isInboxPill && showProjectPicker
        ? filterInboxProjectsByQuery(projectCatalog, projectSearchQuery)
        : EMPTY_PROJECT_CATALOG,
    [isInboxPill, showProjectPicker, projectCatalog, projectSearchQuery],
  );
  const hasSelectedDrawer = Boolean(drawer?.selected);
  const displayRows = useMemo(() => {
    if (!hasActiveProjectFilter) return rows;
    return rows.filter((row) => {
      if (row.tab !== "ready_for_test" && row.tab !== "input" && row.tab !== "approval" && row.tab !== "adr") return true;
      if (
        matchesDeepLinkRow(row, pendingTarget) ||
        (hasSelectedDrawer ? matchesDeepLinkRow(row, pinnedDeepLinkTarget) : false)
      ) {
        return true;
      }
      return matchesSelectedProjects(row.project || null, activeSelectedProjects);
    });
  }, [hasActiveProjectFilter, rows, pendingTarget, hasSelectedDrawer, pinnedDeepLinkTarget, activeSelectedProjects]);
  const counts = useMemo(() => {
    const next = { own: 0, waiting: 0, ready_for_test: 0, input: 0, approval: 0, adr: 0 };
    for (const row of displayRows) next[row.tab]++;
    return next;
  }, [displayRows]);
  const anchored = focused && anchor?.windowWidth === width && anchor.windowHeight === height;
  const rawReconciled = anchored ? reconcile(drawer, displayRows) : null;
  const preserveFilteredEmptyDrawer = Boolean(
    anchored &&
      hasActiveProjectFilter &&
      drawer &&
      (drawer.tab === "ready_for_test" || drawer.tab === "input" || drawer.tab === "approval" || drawer.tab === "adr") &&
      unfilteredCounts[drawer.tab] > 0,
  );
  const activeDrawer =
    rawReconciled ??
    (preserveFilteredEmptyDrawer && drawer
      ? (drawer.selected === undefined && drawer.all === undefined ? drawer : { tab: drawer.tab })
      : null);
  const current = activeDrawer ?? (anchored ? closingDrawer : null);
  const pauseVisible = Boolean(anchored && paused && showReason);
  const overlay = Boolean(current || pauseVisible);
  const drawerChanged =
    activeDrawer !== drawer &&
    !(
      activeDrawer &&
      drawer &&
      activeDrawer.tab === drawer.tab &&
      activeDrawer.selected === drawer.selected &&
      activeDrawer.all === drawer.all
    );
  if (drawerChanged) setDrawer(activeDrawer);
  if (showReason && !pauseVisible) setShowReason(false);
  useEffect(() => {
    if (!overlay || closingStage) return;
    let cancelled = false;
    let frameId: number | null = null;
    const remeasureAnchor = () => {
      if (cancelled) return;
      if (frameId !== null) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        frameId = null;
        if (cancelled) return;
        root.current?.measureInWindow((left, top, measuredWidth, measuredHeight) => {
          if (cancelled || !measuredWidth || !measuredHeight) return;
          const nextBottom = top + measuredHeight;
          setAnchor((prev) => {
            if (
              prev &&
              prev.left === left &&
              prev.width === measuredWidth &&
              prev.bottom === nextBottom &&
              prev.barHeight === measuredHeight &&
              prev.windowWidth === width &&
              prev.windowHeight === height
            ) {
              return prev;
            }
            return {
              left,
              width: measuredWidth,
              bottom: nextBottom,
              barHeight: measuredHeight,
              windowWidth: width,
              windowHeight: height,
            };
          });
        });
      });
    };
    const sub = KeyboardEvents.addListener("keyboardDidHide", remeasureAnchor);
    return () => {
      cancelled = true;
      if (frameId !== null) cancelAnimationFrame(frameId);
      sub.remove();
    };
  }, [overlay, closingStage, width, height]);
  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);
  const clearClosing = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setClosingDrawer(null);
    setClosingStage(null);
  }, []);
  useEffect(() => {
    if (!focused || !pendingTarget) return;
    if (isPendingTargetExpired(pendingTarget.expiresAt)) {
      clearPendingNotificationTarget();
      return;
    }
    const targetRowId = `question:${pendingTarget.questionId}`;
    const approvalId = pendingTarget.approvalId ?? null;
    const matched = rows.find(
      (row) =>
        row.id === targetRowId ||
        (approvalId &&
          (row.id === `approval:${approvalId}` ||
            row.id === `host:${approvalId}` ||
            row.id === `question:${approvalId}`)),
    );
    const isApprovalOnly =
      !matched &&
      pendingTarget.tab === "approvals" &&
      Boolean(approvalId) &&
      pendingTarget.questionId === approvalId;
    if (!matched && !isApprovalOnly) return;

    let cancelled = false;
    let frameId: number | null = null;
    const openMatched = (attempt = 0) => {
      if (cancelled) return;
      const openNow = () => {
        const consumed = consumePendingNotificationTarget(pendingTarget.questionId);
        if (!consumed) return;
        if (matched) {
          seenStore.markSeen(matched.id, matched.revision);
        }
        clearClosing();
        setShowReason(false);
        setShowProjectPicker(false);
        setProjectSearchQuery("");
        if (matched) {
          setPinnedDeepLinkTarget({
            questionId: consumed.questionId,
            approvalId: consumed.approvalId ?? null,
          });
          setDrawer({ tab: matched.tab, selected: matched.id });
        } else {
          setPinnedDeepLinkTarget(null);
          setDrawer({ tab: "approval", selected: undefined });
        }
      };
      if (overlay) {
        openNow();
        return;
      }
      root.current?.measureInWindow((left, top, measuredWidth, measuredHeight) => {
        if (cancelled) return;
        if (!measuredWidth || !measuredHeight) {
          if (attempt < 10) {
            frameId = requestAnimationFrame(() => openMatched(attempt + 1));
          }
          return;
        }
        setAnchor({
          left,
          width: measuredWidth,
          bottom: top + measuredHeight,
          barHeight: measuredHeight,
          windowWidth: width,
          windowHeight: height,
        });
        openNow();
      });
    };
    openMatched();
    return () => {
      cancelled = true;
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [focused, pendingTarget, rows, overlay, width, height, threadKey, clearClosing]);
  const visible = useMemo(
    () => (current ? displayRows.filter((row) => row.tab === current.tab) : EMPTY_ITEMS),
    [current, displayRows],
  );
  const selected = current?.selected ? visible.find((row) => row.id === current.selected) : undefined;
  const selectedIndex = useMemo(
    () => (selected ? visible.findIndex((row) => row.id === selected.id) : -1),
    [visible, selected],
  );
  const showInboxFilterHeader = Boolean(
    isInboxPill && current && !selected && (current.tab === "ready_for_test" || current.tab === "input" || current.tab === "approval" || current.tab === "adr"),
  );
  const activePillLocale = showInboxFilterHeader ? filterLocale : formattingLocale;
  const pillCopy = useMemo(() => getPillCopy(activePillLocale), [activePillLocale]);
  const approvalMeta =
    selected?.question && isApprovalQuestion(selected.question)
      ? parseApprovalCard(selected.question, threadShells, resolveApprovalThreadLineage)
      : null;
  const toggleInboxProject = useCallback((canonicalKey: string) => {
    setSelectedProjects((prev) => {
      const next = toggleSelectedProjectKey(prev, canonicalKey);
      writePersistedInboxProjectFilter(Storage, next);
      return next;
    });
  }, []);
  const clearInboxProjects = useCallback(() => {
    setSelectedProjects([]);
    writePersistedInboxProjectFilter(Storage, []);
  }, []);
  const selectInboxLocale = useCallback((nextLocale: "en-GB" | "th") => {
    const resolved = resolveInboxFilterLocale(nextLocale);
    setSidebarLocale(resolved);
  }, []);
  const close = useCallback(() => {
    setShowReason(false);
    setShowProjectPicker(false);
    setProjectSearchQuery("");
    setPinnedDeepLinkTarget(null);
    Keyboard.dismiss();
    if (!activeDrawer) {
      clearClosing();
      setDrawer(null);
      return;
    }
    if (reduceMotionPref !== false) {
      clearClosing();
      setDrawer(null);
      return;
    }
    const closingSnapshot = activeDrawer;
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setClosingDrawer(closingSnapshot);
    setClosingStage(nextPillChoreographyStage("open", "close") === "closing-y" ? "closing-y" : "closing-x");
    setDrawer(null);
    setLinkedAdrId(null);
    // Stage 1: collapse downward (closing-y), Stage 2: collapse horizontally (closing-x)
    closeTimerRef.current = setTimeout(() => {
      setClosingStage("closing-x");
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        setClosingDrawer(null);
        setClosingStage(null);
      }, PILL_STAGE_DURATION_MS);
    }, PILL_STAGE_DURATION_MS);
  }, [activeDrawer, clearClosing, reduceMotionPref]);
  const back = () => {
    if (!activeDrawer) {
      clearClosing();
      return;
    }
    if (linkedAdrId) {
      setLinkedAdrId(null);
      return;
    }
    if (!activeDrawer.selected) return close();
    Keyboard.dismiss();
    setPinnedDeepLinkTarget(null);
    setDrawer({ tab: activeDrawer.tab });
  };
  const withAnchor = useCallback(
    (openOverlay: () => void) => {
      if (overlay) return openOverlay();
      root.current?.measureInWindow((left, top, measuredWidth, measuredHeight) => {
        if (!measuredWidth || !measuredHeight) return;
        setAnchor({
          left,
          width: measuredWidth,
          bottom: top + measuredHeight,
          barHeight: measuredHeight,
          windowWidth: width,
          windowHeight: height,
        });
        openOverlay();
      });
    },
    [overlay, width, height],
  );
  const show = useCallback(
    (next: Drawer) => {
      setShowReason(false);
      if (!next) return close();
      clearClosing();
      setLinkedAdrId(null);
      setPinnedDeepLinkTarget(null);
      if (activeDrawer) Keyboard.dismiss();
      withAnchor(() => setDrawer(next));
    },
    [activeDrawer, clearClosing, close, withAnchor],
  );
  const onOpenThreadProp = props.onOpenThread;
  const navigate = useCallback<Props["onOpenThread"]>(
    (params) => {
      close();
      onOpenThreadProp(params);
    },
    [close, onOpenThreadProp],
  );
  const hideReason = useCallback(() => setShowReason(false), []);
  const defaultTab = selectDefaultTab(
    hasActiveProjectFilter ? unfilteredCounts : counts,
    activeDrawer?.tab,
  );
  const handleTogglePillBar = useCallback(() => {
    if (!defaultTab) return;
    show(activeDrawer ? null : { tab: defaultTab });
  }, [activeDrawer, defaultTab, show]);
  const handleSelectTab = useCallback(
    (tab: Tab) => {
      setShowProjectPicker(false);
      setProjectSearchQuery("");
      show(selectTab(activeDrawer, tab));
    },
    [activeDrawer, show],
  );
  const handlePressPause = useCallback(() => {
    withAnchor(() => setShowReason((prev) => !prev));
  }, [withAnchor]);
  const mutedColor = colors["--color-foreground-muted"];
  const accentColor = useCallback(
    (tab: Tab) =>
      tab === "own"
        ? (dark ? "#39c678" : "#168042")
        : tab === "ready_for_test"
          ? (dark ? "#4ade80" : "#15803d")
          : tab === "input"
            ? (dark ? "#7ba7ff" : "#2563eb")
            : tab === "approval"
              ? (dark ? "#fbbf24" : "#a16207")
              : tab === "adr"
                ? (dark ? "#a78bfa" : "#7c3aed")
                : mutedColor,
    [dark, mutedColor],
  );
  const listKeyExtractor = useCallback((row: Item) => row.id, []);
  const renderListRow = useCallback(
    ({ item: row, index: idx }: ListRenderItemInfo<Item>) => {
      const isOwnLive = row.tab === "own";
      const isProjectIconRow =
        row.tab === "ready_for_test" || row.tab === "input" || row.tab === "approval" || row.tab === "adr";
      const isRftRow = Boolean(row.question && isReadyForTestQuestion(row.question));
      const isCurrentTurn = row.id.startsWith("run:");
      const isUnread = !isOwnLive && seen[row.id] !== row.revision;
      return (
        <PillListRow
          row={row}
          isOwnLive={isOwnLive}
          isProjectIconRow={isProjectIconRow}
          isRftRow={isRftRow}
          isCurrentTurn={isCurrentTurn}
          isUnread={isUnread}
          showDivider={idx < visible.length - 1}
          accentColor={accentColor(row.tab)}
          activeProvider={activeProvider}
          currentTurnLabel={pillCopy.currentTurn}
          readyForTestLabel={pillCopy.readyForTestLabel}
          iconSources={mergedIconSources}
          canonicalProjectGroupIndex={canonicalProjectGroupIndex}
          resolveMobileIconUrl={resolveMobileIconUrl}
          dark={dark}
          onOpen={open}
        />
      );
    },
    [
      seen,
      visible.length,
      accentColor,
      activeProvider,
      pillCopy.currentTurn,
      pillCopy.readyForTestLabel,
      mergedIconSources,
      canonicalProjectGroupIndex,
      resolveMobileIconUrl,
      dark,
      open,
    ],
  );
  if (!rows.length && !paused && !voiceDock) return null;
  const task = selected?.task;
  const link =
    task?.leaseThreadLink ??
    task?.thread_link ??
    approvalMeta?.threadLink ??
    selected?.question?.thread_link;
  const linked = link ? parseT3ThreadHref(link) : null;
  const ref = selected?.threadRef
    ? { env: selected.threadRef.environmentId, bare: selected.threadRef.threadId }
    : linked?.ok
      ? { env: linked.environmentId, bare: linked.threadId }
      : parseThreadRef(
          link
            ? (extractThreadIdFromLink(link) ?? undefined)
            : (task?.thread_key ?? selected?.question?.host_context?.chat_key ?? selected?.question?.thread_key),
          task?.environment_id ?? selected?.question?.environment_id ?? props.environmentId,
        );
  const tabTitle = (tab: Tab) =>
    tab === "own"
      ? pillCopy.tabRunning
      : tab === "waiting"
        ? pillCopy.tabWaiting
        : tab === "ready_for_test"
          ? (showInboxFilterHeader ? filterStrings.readyForTestLabel : pillCopy.tabReadyForTest)
          : tab === "input"
            ? (showInboxFilterHeader ? filterStrings.questionsLabel : pillCopy.tabQuestions)
            : tab === "adr"
              ? pillCopy.tabAdrs
              : (showInboxFilterHeader ? filterStrings.approvalsLabel : pillCopy.tabApprovals);
  // The bottom pill MUST always show global/unfiltered counts; project filters
  // only mutate the contents rendered inside the expanded popup.
  const bar = (
    <PillBar
      running={isCurrentThreadActive}
      activity={props.activity}
      provider={activeProvider}
      startedAt={activeStartedAt}
      counts={unfilteredCounts}
      expanded={Boolean(activeDrawer)}
      joined={Boolean(current && closingStage !== "closing-x")}
      toggle={defaultTab ? handleTogglePillBar : undefined}
      voiceDock={voiceDock}
      pauseVisible={pauseVisible}
      current={activeDrawer?.tab}
      select={handleSelectTab}
      onPause={paused ? handlePressPause : undefined}
    />
  );
  return (
    <View
      pointerEvents="box-none"
      className="min-w-0 shrink-0 py-1"
      style={
        props.threadId
          ? undefined
          : {
              position: "absolute",
              left: 0,
              right: 0,
              bottom: Math.max(insets.bottom, props.bottom ?? 0),
            }
      }
    >
      <View ref={root} collapsable={false} pointerEvents="box-none" className="min-w-0 shrink-0 px-2">
        {overlay ? <View pointerEvents="none" style={{ height: anchor?.barHeight }} /> : bar}
      </View>
      {overlay && anchor && (
        <PillOverlay
          anchor={anchor}
          bar={bar}
          headerHeight={resolveScaledPillHeaderClearancePx(fontScale)}
          closingStage={closingStage}
          close={pauseVisible ? hideReason : close}
          back={pauseVisible ? hideReason : back}
          tooltip={pauseVisible && (
            <View className="max-w-full shrink-0 flex-row items-center gap-2 self-center rounded-2xl border border-input-border bg-grouped-card p-2 shadow-md">
              <Text accessibilityLiveRegion="polite" className="min-w-0 shrink text-sm">
                Momento sync paused · {paused}
              </Text>
              <Choice label={retrying ? "Retrying…" : "Retry"} disabled={retrying} onPress={refresh} />
            </View>
          )}
        >
          {current && (
            <ThreadLink.Provider value={navigate}>
              <View className="min-w-0 flex-row items-center justify-between gap-1.5 border-b border-input-border/60 pb-2">
                {selected ? (
                  <>
                    <CompactChip label={`‹ ${pillCopy.all(visible.length)}`} onPress={back} />
                    {visible.length > 1 ? (
                      <View className="min-w-0 flex-row items-center gap-1">
                        <CompactChip
                          label="‹"
                          disabled={selectedIndex <= 0}
                          onPress={() => {
                            const prevRow = visible[selectedIndex - 1];
                            if (prevRow) open(prevRow);
                          }}
                        />
                        <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground-muted">
                          {selectedIndex + 1} / {visible.length}
                        </Text>
                        <CompactChip
                          label="›"
                          disabled={selectedIndex < 0 || selectedIndex >= visible.length - 1}
                          onPress={() => {
                            const nextRow = visible[selectedIndex + 1];
                            if (nextRow) open(nextRow);
                          }}
                        />
                      </View>
                    ) : (
                      <Text numberOfLines={1} className="min-w-0 flex-1 text-center text-xs font-t3-bold text-foreground-muted">
                        {tabTitle(selected.tab)}
                      </Text>
                    )}
                  </>
                ) : (
                  <View className="min-w-0 flex-1 flex-row items-center gap-1.5 px-1">
                    {current.tab === "ready_for_test" || current.tab === "input" || current.tab === "approval" || current.tab === "adr" ? (
                      <SymbolIcon tab={current.tab} />
                    ) : (
                      <RowStatusDot color={accentColor(current.tab)} />
                    )}
                    <Text numberOfLines={1} className="min-w-0 shrink text-xs font-t3-bold text-foreground">
                      {tabTitle(current.tab)}
                    </Text>
                    <Text numberOfLines={1} className="text-xs text-foreground-muted">
                      ({visible.length})
                    </Text>
                  </View>
                )}
                {showInboxFilterHeader && (
                  <InboxProjectsButton
                    label={
                      activeSelectedProjects.length > 0
                        ? filterStrings.projectsButtonCount(activeSelectedProjects.length)
                        : filterStrings.projectsButton
                    }
                    active={activeSelectedProjects.length > 0}
                    open={showProjectPicker}
                    onPress={() => setShowProjectPicker((prev) => !prev)}
                  />
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                  onPress={close}
                  className="min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg active:opacity-70"
                >
                  <CloseIcon color={mutedColor} />
                </Pressable>
              </View>
              {showInboxFilterHeader && showProjectPicker && (
                <InboxProjectsPicker
                  strings={filterStrings}
                  locale={filterLocale}
                  selectedCount={activeSelectedProjects.length}
                  searchQuery={projectSearchQuery}
                  onSearchChange={setProjectSearchQuery}
                  projects={filteredCatalog}
                  totalProjectCount={projectCatalog.length}
                  resolveEnvironmentProject={(key) =>
                    matchCanonicalEnvironmentProject(key, canonicalProjectIndex)
                  }
                  resolveEnvironmentProjects={(key) =>
                    matchCanonicalEnvironmentProjects(key, canonicalProjectGroupIndex)
                  }
                  onToggleProject={toggleInboxProject}
                  onClear={clearInboxProjects}
                  onSelectLanguage={selectInboxLocale}
                  onClose={() => setShowProjectPicker(false)}
                />
              )}
              {!selected && visible.length > 0 ? (
                <FlatList
                  key={current.tab}
                  data={visible}
                  keyExtractor={listKeyExtractor}
                  renderItem={renderListRow}
                  initialNumToRender={12}
                  maxToRenderPerBatch={10}
                  windowSize={5}
                  removeClippedSubviews={Platform.OS === "android"}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ gap: 2, paddingTop: 4, paddingBottom: 0 }}
                  style={{ flexGrow: 0, flexShrink: 1, minWidth: 0 }}
                />
              ) : (
                <ScrollView
                  key={selected?.id ?? "empty"}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ gap: 2, paddingTop: 4, paddingBottom: selected ? 12 : 0 }}
                  style={{ flexGrow: 0, flexShrink: 1, minWidth: 0 }}
                >
                  {selected ? (
                    <View className="min-w-0 gap-2 px-1 py-1">
                      <View className="min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
                        <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground-muted">
                          {[selected.project, selected.severity].filter(Boolean).join(" · ")}
                        </Text>
                        {selected.question && <Asked at={selected.question.created_at} exact />}
                      </View>
                      <Text selectable className="min-w-0 font-t3-bold text-base text-foreground">
                        {approvalMeta ? approvalMeta.title : selected.title}
                      </Text>
                      {selected.adr ? (
                        <AdrDetail
                          key={linkedAdrId ?? selected.adr.id}
                          adr={
                            linkedAdrId && linkedAdrId !== selected.adr.id
                              ? {
                                  id: linkedAdrId,
                                  project: "",
                                  issue_id: null,
                                  issue_ids: [],
                                  adr_number: null,
                                  title: linkedAdrId,
                                  status: "proposed",
                                  revision: 0,
                                  summary: "",
                                  source: null,
                                  implementation_status: "not_started",
                                  implementation_progress: null,
                                  implementation_notes: "",
                                  supersedes: [],
                                  superseded_by: null,
                                  conflicts_with: [],
                                  inline_comments_count: 0,
                                  created_at: null,
                                  updated_at: null,
                                }
                              : selected.adr
                          }
                          onSelectAdr={(adrId) => {
                            const cleanId = typeof adrId === "string" ? adrId.trim() : "";
                            if (!cleanId) return;
                            const target = rows.find((r) => r.adr?.id === cleanId);
                            if (target) {
                              setLinkedAdrId(null);
                              open(target);
                            } else {
                              setLinkedAdrId(cleanId);
                            }
                          }}
                          onDone={() => {
                            setLinkedAdrId(null);
                            setDrawer({ tab: "adr" });
                            void refreshAdrs();
                          }}
                        />
                      ) : selected.detail}
                      {task && (
                        <Text selectable className="min-w-0 text-sm text-foreground-muted">
                          {[task.status, task.activityLabel, task.description]
                            .filter(Boolean)
                            .join("\n")}
                        </Text>
                      )}
                      {selected.question && (
                        <QuestionDetail
                          question={selected.question}
                          threadLookup={threadShells}
                          projectLabel={selected.project.trim() || approvalMeta?.projectLabel || null}
                          projectIcon={
                            (selected.project.trim() || approvalMeta?.projectLabel) ? (
                              <RowProjectAvatar
                                projectKey={selected.project.trim() || approvalMeta?.projectLabel || ""}
                                directIconUrl={
                                  selected.question?.project_icon_url ??
                                  selected.question?.icon_url ??
                                  null
                                }
                                iconSources={mergedIconSources}
                                canonicalProjectGroupIndex={canonicalProjectGroupIndex}
                                resolveMobileIconUrl={resolveMobileIconUrl}
                                dark={dark}
                                size={14}
                              />
                            ) : null
                          }
                          onOpenThread={(params) => {
                            setPinnedDeepLinkTarget(null);
                            setDrawer(null);
                            props.onOpenThread(params);
                          }}
                          onResolved={() => {
                            resolve(selected.question!.id);
                            setPinnedDeepLinkTarget(null);
                            setDrawer((prev) =>
                              prev?.selected === selected.id ? { tab: prev.tab } : prev,
                            );
                          }}
                        />
                      )}
                      {ref?.env && (
                        <Choice
                          label={pillCopy.openThread}
                          onPress={() => {
                            setPinnedDeepLinkTarget(null);
                            setDrawer(null);
                            props.onOpenThread({ environmentId: ref.env!, threadId: ref.bare });
                          }}
                        />
                      )}
                    </View>
                  ) : hasActiveProjectFilter && (current.tab === "ready_for_test" || current.tab === "input" || current.tab === "approval" || current.tab === "adr") ? (
                    <View className="min-w-0 items-center gap-2 px-3 py-4">
                      <Text className="text-center text-xs text-foreground-muted">
                        {current.tab === "ready_for_test"
                          ? filterStrings.emptyReadyForTestFiltered
                          : current.tab === "input"
                            ? filterStrings.emptyQuestionsFiltered
                            : current.tab === "adr"
                              ? filterStrings.emptyAdrsFiltered
                              : filterStrings.emptyApprovalsFiltered}
                      </Text>
                      <Choice
                        label={filterStrings.clearProjectFilterButton}
                        onPress={clearInboxProjects}
                      />
                    </View>
                  ) : null}
                </ScrollView>
              )}
            </ThreadLink.Provider>
          )}
        </PillOverlay>
      )}
    </View>
  );
});
