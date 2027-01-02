import { threadGroupName } from "@t3tools/client-runtime/state/thread-groups";
import type {
  EnvironmentProject,
  EnvironmentThreadShell as Thread,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Haptics from "expo-haptics";
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText as Text } from "../../components/ui/AppText";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { uuidv4 } from "../../lib/uuid";
import { setThreadGroups } from "../threads/threadGroupActions";
import { MOBILE_SIDEBAR_LOCALE_OPTIONS } from "./mobile-sidebar-parity.mjs";
import {
  dispatchSidebarThreadDrag,
  getActiveSidebarDrag,
  getSplitCopy,
  isDragThresholdMet,
  isSplitWorkspaceActive,
  openThreadInSplit,
  registerThreadOrganiseHandler,
  subscribeSidebarDrag,
  subscribeSidebarRowMenuOpen,
  subscribeSplitWorkspace,
} from "./mobileSplitBridge";
import { SymbolIcon } from "./PillBar";
import { edges } from "./splitTree";
import {
  assignGroup,
  assignProjectGroup,
  clearHidden,
  editGroup,
  hideItem,
  keyOf,
  membership,
  modes,
  move,
  unhideItem,
  type HideKind,
  type Mode,
  type Preferences,
  type Section,
} from "./sidebar";
import { setSidebarLocale, update, type Menu, type Sidebar } from "./useSidebarList";

type Props = {
  sidebar: Sidebar;
  permissions: ReadonlyMap<EnvironmentId, { canGroupThreads: boolean }>;
};

function modeLabel(sidebar: Sidebar, mode: Mode): string {
  const s = sidebar.strings;
  switch (mode) {
    case "status":
      return s.modeStatus;
    case "alphabetical":
      return s.modeAlphabetical;
    case "custom":
      return s.modeCustom;
    case "updated_at":
      return s.modeUpdatedAt;
    case "created_at":
      return s.modeCreatedAt;
  }
}

function sectionDisplayName(sidebar: Sidebar, key: string): string {
  const s = sidebar.strings;
  if (key === "pending") return s.shelfPending;
  if (key === "everything") return s.shelfEverything;
  if (key === "working") return s.shelfWorking;
  if (key === "snoozed") return s.shelfSnoozed;
  if (key === "settled") return s.shelfSettled;
  if (key.startsWith("custom:")) {
    const id = key.slice(7);
    return sidebar.groups.get(id)?.name ?? id;
  }
  if (key.startsWith("project:")) {
    const projKey = key.slice(8);
    return sidebar.projectLabelByKey.get(projKey) ?? projKey;
  }
  return key;
}

function Action({
  label,
  press,
  selected,
  icon,
  leading,
}: {
  label: string;
  press: () => void;
  selected?: boolean;
  icon?: string;
  leading?: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      className="min-w-0 shrink flex-row items-center gap-2 rounded-xl px-3 py-2 active:bg-subtle"
      onPress={press}
    >
      {leading ? <View className="shrink-0">{leading}</View> : null}
      <Text
        numberOfLines={icon ? 1 : 2}
        className={
          selected
            ? "min-w-0 shrink font-t3-bold text-foreground"
            : "min-w-0 shrink text-foreground"
        }
        style={{ flexShrink: 1 }}
      >
        {icon ?? (selected ? "✓ " + label : label)}
      </Text>
    </Pressable>
  );
}

function ProjectIconBadge({
  project,
  size = 16,
}: {
  project: EnvironmentProject | null | undefined;
  size?: number;
}) {
  if (!project) return null;
  return (
    <ProjectFavicon
      environmentId={project.environmentId}
      projectTitle={project.title}
      workspaceRoot={project.workspaceRoot}
      faviconPath={project.faviconPath}
      projectIcon={project.projectIcon}
      size={size}
    />
  );
}

type Settings = Preferences["sections"][string];
function configure(key: string, change: (current: Settings) => Settings) {
  update((p) => ({ ...p, sections: { ...p.sections, [key]: change(p.sections[key] ?? {}) } }));
}

export const SectionHeader = memo(function SectionHeader({ sidebar, section }: { sidebar: Sidebar; section: Section }) {
  const { key, name, collapsed, count, projectKeys } = section;
  const pinned = sidebar.prefs.sections[key]?.pinned;
  const firstProject = projectKeys
    ?.map((pk) => sidebar.projectByKey.get(pk))
    .find((p): p is EnvironmentProject => Boolean(p));
  return (
    <View className="min-w-0 flex-row items-center overflow-hidden px-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={`${name}, ${count}`}
        className="min-w-0 flex-1 flex-row items-center gap-2 px-2 py-2"
        onPress={() => configure(key, (s) => ({ ...s, collapsed: !collapsed }))}
      >
        <Text className="shrink-0 text-foreground-muted">{collapsed ? "›" : "⌄"}</Text>
        {firstProject ? <ProjectIconBadge project={firstProject} size={16} /> : null}
        <Text
          numberOfLines={2}
          className="min-w-0 shrink font-t3-bold text-foreground"
          style={{ flexShrink: 1 }}
        >
          {name}
        </Text>
        <Text numberOfLines={1} className="shrink-0 text-sm text-foreground-muted">
          {count}
          {pinned ? ` · ${sidebar.strings.pinnedBadge}` : ""}
        </Text>
      </Pressable>
      <Action
        label={sidebar.strings.optionsFor(name)}
        icon="•••"
        press={() => sidebar.open({ kind: "section", key })}
      />
    </View>
  );
});

function SidebarDragRowActive({
  thread,
  splitActive,
  children,
}: {
  thread: Thread;
  splitActive: boolean;
  children: ReactNode;
}) {
  const [pan] = useState(() => {
    let latestThread = thread;
    let latestSplitActive = splitActive;
    let dragArmed = false;
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let startPoint: { x: number; y: number } | null = null;
    let lastPoint: { x: number; y: number } | null = null;
    let owningDrag = false;
    let draggedThread: { thread: { environmentId: string; threadId: string }; title: string } = {
      thread: { environmentId: thread.environmentId, threadId: thread.id },
      title: thread.title,
    };
    const clearTimer = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };
    const cancelPending = () => {
      if (owningDrag) return;
      clearTimer();
      dragArmed = false;
      startPoint = null;
      lastPoint = null;
    };
    const cancelIfOwning = () => {
      clearTimer();
      dragArmed = false;
      startPoint = null;
      lastPoint = null;
      if (!owningDrag) return;
      owningDrag = false;
      dispatchSidebarThreadDrag({
        phase: "cancel",
        thread: draggedThread.thread,
        title: draggedThread.title,
        x: 0,
        y: 0,
      });
    };
    const hasMovedPastThreshold = (x: number, y: number, dx: number, dy: number) => {
      if (startPoint && Number.isFinite(x) && Number.isFinite(y)) {
        return isDragThresholdMet(x - startPoint.x, y - startPoint.y);
      }
      return isDragThresholdMet(dx, dy);
    };
    const responder = PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onStartShouldSetPanResponderCapture: (evt) => {
        if (!latestSplitActive) return false;
        clearTimer();
        dragArmed = false;
        startPoint = { x: evt.nativeEvent.pageX, y: evt.nativeEvent.pageY };
        lastPoint = startPoint;
        longPressTimer = setTimeout(() => {
          dragArmed = true;
          startPoint = lastPoint ?? startPoint;
          draggedThread = {
            thread: { environmentId: latestThread.environmentId, threadId: latestThread.id },
            title: latestThread.title,
          };
          try {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)?.catch?.(() => undefined);
          } catch {
            // Haptics unavailable in test/unsupported hosts.
          }
        }, 280);
        return false;
      },
      onMoveShouldSetPanResponderCapture: (evt, g) => {
        if (!latestSplitActive) return false;
        const pageX = evt.nativeEvent.pageX;
        const pageY = evt.nativeEvent.pageY;
        if (Number.isFinite(pageX) && Number.isFinite(pageY)) {
          lastPoint = { x: pageX, y: pageY };
        }
        if (!dragArmed) {
          const dist =
            startPoint && Number.isFinite(pageX) && Number.isFinite(pageY)
              ? Math.hypot(pageX - startPoint.x, pageY - startPoint.y)
              : Math.hypot(g.dx, g.dy);
          if (dist > 10) {
            clearTimer();
            startPoint = null;
          }
          return false;
        }
        return hasMovedPastThreshold(g.moveX || pageX, g.moveY || pageY, g.dx, g.dy);
      },
      onPanResponderTerminationRequest: () => !owningDrag,
      onShouldBlockNativeResponder: () => owningDrag,
      onPanResponderGrant: () => {
        clearTimer();
        if (!dragArmed) return;
        draggedThread = {
          thread: { environmentId: latestThread.environmentId, threadId: latestThread.id },
          title: latestThread.title,
        };
        owningDrag = true;
      },
      onPanResponderMove: (_, g) => {
        if (!owningDrag) return;
        dispatchSidebarThreadDrag({
          phase: "move",
          thread: draggedThread.thread,
          title: draggedThread.title,
          x: g.moveX,
          y: g.moveY,
        });
      },
      onPanResponderRelease: (evt, g) => {
        clearTimer();
        const metThreshold = hasMovedPastThreshold(
          g.moveX || evt.nativeEvent.pageX,
          g.moveY || evt.nativeEvent.pageY,
          g.dx,
          g.dy,
        );
        dragArmed = false;
        startPoint = null;
        if (!owningDrag) return;
        owningDrag = false;
        dispatchSidebarThreadDrag({
          phase: metThreshold ? "drop" : "cancel",
          thread: draggedThread.thread,
          title: draggedThread.title,
          x: g.moveX,
          y: g.moveY,
        });
      },
      onPanResponderTerminate: cancelIfOwning,
    });
    return {
      responder,
      cancelPending,
      cancelIfOwning,
      update(nextThread: Thread, nextSplitActive: boolean) {
        latestThread = nextThread;
        latestSplitActive = nextSplitActive;
      },
    };
  });
  useLayoutEffect(() => {
    pan.update(thread, splitActive);
  }, [pan, thread, splitActive]);
  useEffect(() => subscribeSidebarRowMenuOpen(pan.cancelIfOwning), [pan]);
  useEffect(
    () => () => {
      pan.cancelIfOwning();
    },
    [pan],
  );
  return (
    <View
      {...pan.responder.panHandlers}
      onTouchEnd={pan.cancelPending}
      onTouchCancel={pan.cancelPending}
      className="min-w-0 flex-1"
    >
      {children}
    </View>
  );
}

function SidebarDragRow({
  thread,
  splitActive,
  children,
}: {
  thread: Thread;
  splitActive: boolean;
  children: ReactNode;
}) {
  if (!splitActive) {
    return <View className="min-w-0 flex-1">{children}</View>;
  }
  return (
    <SidebarDragRowActive thread={thread} splitActive={splitActive}>
      {children}
    </SidebarDragRowActive>
  );
}

function SidebarDragChip() {
  const drag = useSyncExternalStore(
    subscribeSidebarDrag,
    getActiveSidebarDrag,
    getActiveSidebarDrag,
  );
  if (!drag) return null;
  return (
    <OverlayPortal>
      <View
        pointerEvents="none"
        className="absolute max-w-[220px] rounded-xl border border-border bg-card px-3 py-1.5 shadow-md"
        style={{
          left: Math.max(8, drag.x - 24),
          top: Math.max(8, drag.y - 44),
        }}
      >
        <Text numberOfLines={1} className="text-sm font-t3-bold text-foreground">
          {drag.title}
        </Text>
      </View>
    </OverlayPortal>
  );
}

export function ThreadTools({
  sidebar,
  thread,
  children,
}: {
  sidebar: Sidebar;
  thread: Thread;
  children: ReactNode;
}) {
  const splitActive = useSyncExternalStore(
    subscribeSplitWorkspace,
    isSplitWorkspaceActive,
    isSplitWorkspaceActive,
  );
  const key = keyOf(thread);
  const flags = sidebar.attention.get(key);
  const section = sidebar.owners.get(key);
  const pinned = section && sidebar.prefs.sections[section.key]?.pins?.includes(key);
  const latestRef = useRef({ sidebar, thread });
  useLayoutEffect(() => {
    latestRef.current = { sidebar, thread };
  });
  useEffect(
    () =>
      registerThreadOrganiseHandler(key, () =>
        latestRef.current.sidebar.open({ kind: "thread", thread: latestRef.current.thread }),
      ),
    [key],
  );
  return (
    <View className="min-w-0 flex-row items-center overflow-hidden">
      <SidebarDragRow thread={thread} splitActive={splitActive}>
        {children}
      </SidebarDragRow>
      {(flags?.input && flags.approval) || pinned ? (
        <View className="shrink-0 flex-row items-center gap-1 pr-2">
          {flags?.input && flags.approval ? (
            <View accessible accessibilityLabel={sidebar.strings.needsInput}>
              <SymbolIcon tab="input" />
            </View>
          ) : null}
          {pinned ? <Text accessibilityLabel={sidebar.strings.pinnedBadge}>↑</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

export function SidebarBar({ sidebar, permissions }: Props) {
  const { open, menu, strings, hiddenCount } = sidebar;
  return (
    <View className="min-w-0 shrink-0 flex-row flex-wrap items-center justify-end gap-x-1 overflow-hidden px-2">
      <SidebarDragChip />
      {hiddenCount > 0 ? (
        <Action
          label={strings.hiddenButton(hiddenCount)}
          press={() => open({ kind: "hidden" })}
        />
      ) : null}
      <Action label={strings.order} press={() => open({ kind: "sort" })} />
      <Action label={strings.newGroupButton} press={() => open({ kind: "create" })} />
      {menu ? (
        <Options
          key={`${menu.kind}:${menu.kind === "section" ? menu.key : menu.kind === "rename" ? menu.groupId : menu.kind === "thread" ? keyOf(menu.thread) : ""}`}
          menu={menu}
          sidebar={sidebar}
          permissions={permissions}
        />
      ) : null}
    </View>
  );
}

function LanguageDropdown({ sidebar }: { sidebar: Sidebar }) {
  const [expanded, setExpanded] = useState(false);
  const current =
    MOBILE_SIDEBAR_LOCALE_OPTIONS.find((opt) => opt.code === sidebar.locale) ??
    MOBILE_SIDEBAR_LOCALE_OPTIONS[0]!;
  return (
    <View className="min-w-0 px-3 py-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={sidebar.strings.languageSelectAria}
        accessibilityState={{ expanded }}
        className="min-w-0 flex-row items-center justify-between rounded-xl bg-subtle px-3 py-2 active:opacity-80"
        onPress={() => setExpanded((prev) => !prev)}
      >
        <Text numberOfLines={1} className="min-w-0 shrink text-foreground">
          {current.flag} {current.nativeLabel}
        </Text>
        <Text className="shrink-0 text-xs text-foreground-muted">{expanded ? "▴" : "▾"}</Text>
      </Pressable>
      {expanded ? (
        <View className="mt-1 min-w-0 gap-1 rounded-xl bg-subtle p-1">
          {MOBILE_SIDEBAR_LOCALE_OPTIONS.map((opt) => {
            const active = opt.code === sidebar.locale;
            return (
              <Pressable
                key={opt.code}
                accessibilityRole="menuitem"
                accessibilityState={{ selected: active }}
                className="min-w-0 flex-row items-center justify-between rounded-lg px-2 py-1.5 active:opacity-80"
                onPress={() => {
                  setExpanded(false);
                  setSidebarLocale(opt.code);
                }}
              >
                <Text
                  numberOfLines={1}
                  className={
                    active
                      ? "min-w-0 shrink font-t3-bold text-foreground"
                      : "min-w-0 shrink text-foreground"
                  }
                >
                  {opt.flag} {opt.nativeLabel}
                </Text>
                {active ? <Text className="shrink-0 font-t3-bold text-foreground">✓</Text> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function Options({ menu, sidebar, permissions }: Props & { menu: Menu }) {
  const insets = useSafeAreaInsets();
  const splitActive = useSyncExternalStore(
    subscribeSplitWorkspace,
    isSplitWorkspaceActive,
    isSplitWorkspaceActive,
  );
  const { prefs, open, byKey, groups, owners, ordered, view, strings, hiddenCount } = sidebar;
  const splitCopy = getSplitCopy(sidebar.locale);
  const close = () => open(null);
  const thread = menu.kind === "thread" || menu.kind === "create" ? menu.thread : undefined;
  const threadKey = thread && keyOf(thread);
  const createProjectKeys = menu.kind === "create" ? menu.projectKeys : undefined;
  const section =
    menu.kind === "section"
      ? ordered.find((s) => s.key === menu.key)
      : threadKey
        ? owners.get(threadKey)
        : undefined;
  const group = menu.kind === "rename" ? groups.get(menu.groupId) : section?.group;
  const settings = section ? (prefs.sections[section.key] ?? {}) : {};
  const [name, setName] = useState(menu.kind === "rename" ? (group?.name ?? "") : "");
  const [saving, setSaving] = useState(false);
  const current = thread && membership(prefs, thread);
  const canSync = (t: Thread) => permissions.get(t.environmentId)?.canGroupThreads === true;

  function save(next: ThreadGroup | null) {
    if (saving) return;
    return applyChange(next)
      .catch((error) => Alert.alert(strings.couldNotUpdateGroup, String(error)))
      .finally(() => setSaving(false));
  }
  async function applyChange(next: ThreadGroup | null) {
    if (menu.kind === "assign-project") {
      update((p) => assignProjectGroup(p, menu.projectKeys, next));
      close();
      return;
    }
    if (menu.kind === "create" && createProjectKeys?.length && next) {
      update((p) => assignProjectGroup(editGroup({ ...p, view: "groups" }, next.id, next), createProjectKeys, next));
      close();
      return;
    }
    const targets = thread
      ? [thread]
      : [...byKey.values()].filter((t) => group && t.group?.id === group.id && !t.archivedAt);
    if (targets.some((t) => t.group && !canSync(t))) {
      Alert.alert(strings.couldNotUpdateGroup, strings.reconnectToGroup);
      return;
    }
    setSaving(true);
    const changes = targets.filter(canSync).map((t) => ({ thread: t, group: next }));
    if (changes.length && !(await setThreadGroups(changes))) return;
    update((p) => {
      let result = p;
      if (menu.kind === "create" && next)
        result = editGroup({ ...p, view: "groups" }, next.id, next);
      else if (!thread && group) result = editGroup(p, group.id, next);
      if (!thread || !threadKey) return result;
      return assignGroup(result, threadKey, next, canSync(thread));
    });
    close();
  }
  const doHide = (kind: HideKind, key: string) => {
    update((p) => hideItem(p, kind, key));
    close();
  };
  const peers =
    section && threadKey
      ? section.rows
          .map((row) => keyOf(row.item.thread))
          .filter(
            (key) =>
              (settings.pins ?? []).includes(key) === (settings.pins ?? []).includes(threadKey),
          )
      : ordered
          .filter((s) => !!prefs.sections[s.key]?.pinned === !!settings.pinned)
          .map((s) => s.key);
  const position = peers.indexOf(threadKey ?? section?.key ?? "");
  const changeOrder = (delta: number) => {
    if (!section) return;
    if (threadKey) {
      configure(section.key, (s) => ({
        ...s,
        mode: "custom",
        ...(s.pins?.includes(threadKey)
          ? { pins: move(s.pins, peers, threadKey, delta) }
          : { order: move(s.order ?? [], peers, threadKey, delta) }),
      }));
    } else {
      update((p) => ({
        ...p,
        order: move(p.order, peers, section.key, delta),
      }));
    }
    close();
  };
  const title =
    menu.kind === "sort"
      ? strings.sidebarOrderTitle
      : menu.kind === "hidden"
        ? strings.hiddenTitle
        : menu.kind === "assign-project"
          ? menu.projectName
          : menu.kind === "create"
            ? strings.newGroupTitle
            : menu.kind === "rename"
              ? strings.renameGroupTitle
              : (thread?.title ?? section?.name);
  const modesList = (Object.keys(modes) as Mode[]).map((mode) => (
    <Action
      key={mode}
      label={modeLabel(sidebar, mode)}
      selected={mode === (section?.mode ?? prefs.mode)}
      press={() => {
        if (section) configure(section.key, (s) => ({ ...s, mode }));
        else update((p) => ({ ...p, mode, view: view === "native" ? "groups" : view }));
        close();
      }}
    />
  ));
  const threadProject = thread ? sidebar.resolveThreadProject(thread) : null;
  const assignProject =
    menu.kind === "assign-project"
      ? menu.projectKeys
          .map((pk) => sidebar.projectByKey.get(pk))
          .find((p): p is EnvironmentProject => Boolean(p)) ?? null
      : null;
  const headerProject = threadProject ?? assignProject;
  const assignProjectCurrent =
    menu.kind === "assign-project"
      ? prefs.projectAssignments?.[menu.projectKeys[0] ?? ""] ?? null
      : null;
  const sectionIsProject = Boolean(section?.key.startsWith("project:") && section.projectKeys?.length);
  const hiddenSections = prefs.hiddenSections ?? [];
  const hiddenProjects = prefs.hiddenProjects ?? [];
  const hiddenThreads = prefs.hiddenThreads ?? [];
  return (
    <Modal animationType="slide" transparent onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        className="flex-1 justify-end"
      >
        <Pressable
          accessibilityLabel={strings.dismiss}
          onPress={close}
          className="absolute inset-0 bg-black/40"
        />
        <View
          style={{ marginTop: insets.top, paddingBottom: insets.bottom }}
          className="min-h-0 shrink overflow-hidden rounded-t-3xl bg-screen px-3 pt-3"
        >
          <View className="min-w-0 flex-row items-center gap-2">
            {headerProject ? (
              <View className="pl-2">
                <ProjectIconBadge project={headerProject} size={18} />
              </View>
            ) : null}
            <Text
              numberOfLines={2}
              className="min-w-0 flex-1 px-2 font-t3-bold text-foreground"
              style={{ flexShrink: 1 }}
            >
              {title}
            </Text>
            <Action label={strings.close} press={close} />
          </View>
          <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
            {menu.kind === "sort" ? (
              <>
                <LanguageDropdown sidebar={sidebar} />
                {(["groups", "projects", "native"] as const).map((value) => (
                  <Action
                    key={value}
                    label={
                      value === "groups"
                        ? strings.viewGroups
                        : value === "projects"
                          ? strings.viewProjects
                          : strings.viewNative
                    }
                    selected={value === view}
                    press={() => {
                      update((p) => ({ ...p, view: value }));
                      close();
                    }}
                  />
                ))}
                {modesList}
                <Action
                  label={strings.hiddenButton(hiddenCount)}
                  press={() => open({ kind: "hidden" })}
                />
              </>
            ) : null}
            {menu.kind === "hidden" ? (
              <>
                {hiddenCount === 0 ? (
                  <Text className="px-3 py-4 text-sm text-foreground-muted">
                    {strings.hiddenEmpty}
                  </Text>
                ) : (
                  <>
                    <Action
                      label={strings.unhideAll}
                      press={() => {
                        update((p) => clearHidden(p));
                        close();
                      }}
                    />
                    {hiddenSections.length > 0 ? (
                      <>
                        <Text className="px-3 pt-2 text-xs font-t3-bold text-foreground-muted">
                          {strings.hiddenSectionsHeading}
                        </Text>
                        {hiddenSections.map((secKey) => (
                          <Action
                            key={secKey}
                            label={`${sectionDisplayName(sidebar, secKey)} · ${strings.unhide}`}
                            press={() => update((p) => unhideItem(p, "section", secKey))}
                          />
                        ))}
                      </>
                    ) : null}
                    {hiddenProjects.length > 0 ? (
                      <>
                        <Text className="px-3 pt-2 text-xs font-t3-bold text-foreground-muted">
                          {strings.hiddenProjectsHeading}
                        </Text>
                        {hiddenProjects.map((projKey) => {
                          const proj = sidebar.projectByKey.get(projKey);
                          const label = sidebar.projectLabelByKey.get(projKey) ?? projKey;
                          return (
                            <Action
                              key={projKey}
                              leading={<ProjectIconBadge project={proj} size={16} />}
                              label={`${label} · ${strings.unhide}`}
                              press={() => update((p) => unhideItem(p, "project", projKey))}
                            />
                          );
                        })}
                      </>
                    ) : null}
                    {hiddenThreads.length > 0 ? (
                      <>
                        <Text className="px-3 pt-2 text-xs font-t3-bold text-foreground-muted">
                          {strings.hiddenThreadsHeading}
                        </Text>
                        {hiddenThreads.map((tKey) => {
                          const t = byKey.get(tKey);
                          const label = t?.title ?? tKey;
                          return (
                            <Action
                              key={tKey}
                              leading={
                                t ? (
                                  <ProjectIconBadge
                                    project={sidebar.resolveThreadProject(t)}
                                    size={16}
                                  />
                                ) : undefined
                              }
                              label={`${label} · ${strings.unhide}`}
                              press={() => update((p) => unhideItem(p, "thread", tKey))}
                            />
                          );
                        })}
                      </>
                    ) : null}
                  </>
                )}
              </>
            ) : null}
            {menu.kind === "assign-project" ? (
              <>
                <Text className="px-3 text-sm text-foreground-muted">{strings.deviceGroups}</Text>
                {[...groups.values()].map((g) => (
                  <Action
                    key={g.id}
                    label={g.name}
                    selected={assignProjectCurrent === g.id}
                    press={() => void save(g)}
                  />
                ))}
                <Action
                  label={strings.newGroupTitle}
                  press={() => open({ kind: "create", projectKeys: menu.projectKeys })}
                />
                {assignProjectCurrent ? (
                  <Action label={strings.removeProjectAssignment} press={() => void save(null)} />
                ) : null}
              </>
            ) : null}
            {menu.kind === "create" || menu.kind === "rename" ? (
              <>
                <TextInput
                  autoFocus
                  accessibilityLabel={strings.groupNameLabel}
                  placeholder={strings.groupNamePlaceholder}
                  value={name}
                  onChangeText={setName}
                  className="mx-3 rounded-xl bg-subtle p-3 text-foreground"
                />
                <Action
                  label={saving ? strings.saving : strings.save}
                  press={() => {
                    const clean = threadGroupName(name);
                    if (!clean || clean !== name.trim())
                      return Alert.alert(strings.invalidGroupName);
                    if (menu.kind === "rename" && !group) return close();
                    void save({
                      ...(group && menu.kind === "rename" ? group : { id: uuidv4() }),
                      name: clean,
                    });
                  }}
                />
              </>
            ) : null}
            {menu.kind === "thread" && thread ? (
              <>
                {splitActive ? (
                  <>
                    {edges.map((edge) => (
                      <Action
                        key={edge}
                        label={splitCopy.edges[edge]}
                        press={() => {
                          openThreadInSplit(
                            { environmentId: thread.environmentId, threadId: thread.id },
                            edge,
                          );
                          close();
                        }}
                      />
                    ))}
                  </>
                ) : null}
                <Text className="px-3 text-sm text-foreground-muted">
                  {canSync(thread) ? strings.serverGroups : strings.deviceGroups}
                </Text>
                {[...groups.values()].map((g) => (
                  <Action
                    key={g.id}
                    label={g.name}
                    selected={current === g.id}
                    press={() => void save(g)}
                  />
                ))}
                <Action label={strings.newGroupTitle} press={() => open({ kind: "create", thread })} />
                {current ? (
                  <Action label={strings.removeFromGroup} press={() => void save(null)} />
                ) : null}
              </>
            ) : null}
            {section && (menu.kind === "section" || menu.kind === "thread") ? (
              <>
                <Action
                  label={
                    (threadKey ? settings.pins?.includes(threadKey) : settings.pinned)
                      ? strings.unpin
                      : strings.pin
                  }
                  press={() => {
                    configure(section.key, (s) => {
                      if (!threadKey) return { ...s, pinned: !s.pinned };
                      const pins = s.pins ?? [];
                      return {
                        ...s,
                        pins: pins.includes(threadKey)
                          ? pins.filter((k) => k !== threadKey)
                          : [...pins, threadKey],
                      };
                    });
                    close();
                  }}
                />
                {position > 0 ? (
                  <Action label={strings.moveUp} press={() => changeOrder(-1)} />
                ) : null}
                {position >= 0 && position + 1 < peers.length ? (
                  <Action label={strings.moveDown} press={() => changeOrder(1)} />
                ) : null}
                {threadKey ? (
                  <Action
                    label={strings.hideThread}
                    press={() => doHide("thread", threadKey)}
                  />
                ) : null}
                {!thread ? (
                  <>
                    {sectionIsProject && section.projectKeys ? (
                      <>
                        <Action
                          label={strings.assignProject}
                          press={() =>
                            open({
                              kind: "assign-project",
                              projectKeys: section.projectKeys!,
                              projectName: section.name,
                            })
                          }
                        />
                        <Action
                          label={strings.hideProject}
                          press={() => {
                            update((p) => {
                              let next = p;
                              for (const pk of section.projectKeys!) {
                                next = hideItem(next, "project", pk);
                              }
                              return next;
                            });
                            close();
                          }}
                        />
                      </>
                    ) : section.key !== "pending" ? (
                      <Action
                        label={strings.hideSection}
                        press={() => doHide("section", section.key)}
                      />
                    ) : null}
                    {group ? (
                      <>
                        <Action
                          label={strings.renameGroup}
                          press={() => open({ kind: "rename", groupId: group.id })}
                        />
                        <Action
                          label={strings.deleteGroup}
                          press={() =>
                            Alert.alert(
                              strings.deleteGroupTitle(group.name),
                              strings.deleteGroupMessage,
                              [
                                { text: strings.cancel, style: "cancel" },
                                {
                                  text: strings.delete,
                                  style: "destructive",
                                  onPress: () => void save(null),
                                },
                              ],
                            )
                          }
                        />
                        <Action
                          label={strings.keepPendingInGroup}
                          selected={!!settings.keepPending}
                          press={() =>
                            configure(section.key, (s) => ({ ...s, keepPending: !s.keepPending }))
                          }
                        />
                      </>
                    ) : null}
                    <Action
                      label={strings.hideOrchestratorSuffix}
                      selected={!!settings.hideOrchestratorSuffix}
                      press={() =>
                        configure(section.key, (s) => ({
                          ...s,
                          hideOrchestratorSuffix: !s.hideOrchestratorSuffix,
                        }))
                      }
                    />
                    {modesList}
                  </>
                ) : null}
              </>
            ) : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
