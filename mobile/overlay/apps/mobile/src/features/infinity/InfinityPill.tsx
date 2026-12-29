import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type ViewInstance,
} from "react-native";
import Storage from "expo-sqlite/kv-store";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ProviderIcon } from "../../components/ProviderIcon";
import { PillOverlay, type Anchor } from "./PillOverlay";
import { Asked, QuestionText, ThreadLink } from "./QuestionText";
import { deriveWidgetScope, parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { useInlineVoiceDock } from "../voice-input/GlobalVoiceInputControl";
import { useMomento } from "./useMomento";
import {
  resolveProjectKey,
  isApprovalQuestion,
  extractThreadIdFromLink,
  parseThreadRef,
  type Task,
  type Question,
} from "./momento-api-client.mjs";
import {
  countActiveFilters,
  filterRows,
  latchWorkingIdentity,
  reconcile,
  selectTab,
  type Drawer,
  type Filters,
  type Row,
  type Seen,
  type Tab,
  type ThreadWorkingLatch,
} from "./attention";
import { Choice, QuestionDetail, expired } from "./QuestionDetail";
import { PillBar, titles } from "./PillBar";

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
  input?: RequestCard;
  approvals?: RequestCard[];
  bottom?: number;
  onOpenThread: (params: { environmentId: string; threadId: string }) => void;
};
type Item = Row & { task?: Task; question?: Question; detail?: ReactNode };
const seenKey = "infinity.attention.seen";

function CompactChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className={`min-h-8 shrink-0 flex-row items-center justify-center rounded-lg px-2.5 py-1 active:opacity-70 ${selected ? "bg-subtle" : "bg-transparent"}`}
    >
      <Text
        numberOfLines={1}
        className={`text-xs ${selected ? "font-t3-bold text-foreground" : "text-foreground-muted"}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function FilterBar({
  rows,
  filters,
  change,
}: {
  rows: Item[];
  filters: Filters;
  change: (value: Filters) => void;
}) {
  const [field, setField] = useState<keyof Filters>();
  const fields: Record<keyof Filters, string> = {
    severity: "Severity",
    project: "Project",
    type: "Type",
    read: "Read",
  };
  const activeCount = countActiveFilters(filters);
  const options = !field
    ? []
    : field === "read"
      ? ["Read", "Unread"]
      : Array.from(new Set(rows.map((row) => (field === "type" ? row.tab : row[field])))).sort();
  return (
    <View className="gap-1.5 border-b border-input-border pb-2">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, flexShrink: 0 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 4, paddingHorizontal: 2 }}
      >
        {(Object.keys(fields) as Array<keyof Filters>).map((name) => (
          <CompactChip
            key={name}
            label={fields[name] + (filters[name] ? " · " + (name === "type" ? titles[filters[name] as Tab] : filters[name]) : "")}
            selected={field === name || Boolean(filters[name])}
            onPress={() => setField(field === name ? undefined : name)}
          />
        ))}
        {activeCount > 0 && (
          <CompactChip
            label="Reset"
            onPress={() => {
              change({});
              setField(undefined);
            }}
          />
        )}
      </ScrollView>
      {field && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0, flexShrink: 0 }}
          contentContainerStyle={{ gap: 4, paddingHorizontal: 2 }}
        >
          {options.map((option) => (
            <CompactChip
              key={option}
              label={field === "type" ? titles[option as Tab] : option}
              selected={filters[field] === option}
              onPress={() => {
                change({ ...filters, [field]: filters[field] === option ? undefined : option });
                setField(undefined);
              }}
            />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function CloseIcon({ color }: { color: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round">
      <Path d="M18 6L6 18M6 6l12 12" />
    </Svg>
  );
}

function FilterIcon({ color }: { color: string }) {
  return (
    <Svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M4 6h16M7 12h10M10 18h4" />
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

export function InfinityPill(props: Props) {
  const { questions, feed, paused, retrying, focused, refresh, resolve } = useMomento(props);
  const voiceDock = useInlineVoiceDock(focused);
  const [showReason, setShowReason] = useState(false);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [showFilters, setShowFilters] = useState(false);
  const [latchedWorking, setLatchedWorking] = useState<ThreadWorkingLatch>({ key: null });
  const root = useRef<ViewInstance>(null);
  const [anchor, setAnchor] = useState<Anchor>();
  const [seen, setSeen] = useState<Seen>(() => JSON.parse(Storage.getItemSync(seenKey) ?? "{}"));
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { colors, colorScheme } = useControlTheme();
  const dark = colorScheme === "dark";
  const threadKey = props.threadId ? `${props.environmentId ?? ""}:${props.threadId}` : null;
  useEffect(() => {
    setDrawer(null);
    setFilters({});
    setShowFilters(false);
    setShowReason(false);
  }, [threadKey]);
  useEffect(() => {
    setLatchedWorking((prev) => {
      const next = latchWorkingIdentity(prev, {
        key: threadKey,
        provider: props.provider,
        running: props.running,
        startedAt: props.startedAt,
        nowIso: props.running ? new Date().toISOString() : undefined,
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
  }, [threadKey, props.provider, props.running, props.startedAt]);
  const activeProvider =
    (typeof props.provider === "string" && props.provider.trim() ? props.provider.trim() : undefined) ??
    (latchedWorking.key === threadKey ? latchedWorking.provider : undefined);
  const activeStartedAt = props.running
    ? props.startedAt || (latchedWorking.key === threadKey ? latchedWorking.startedAt : undefined)
    : undefined;
  const widgetScope = deriveWidgetScope({ scope: props.scope, threadTitle: props.threadTitle });
  const project =
    resolveProjectKey({ ...props, scope: widgetScope }) ?? "T3";
  const rows: Item[] = [];
  function card(tab: Tab, request: RequestCard) {
    rows.push({
      ...request,
      id: JSON.stringify([props.environmentId, props.threadId, tab, request.id]),
      severity: tab === "approval" ? "High" : "Normal",
      project,
      tab,
      revision: request.id,
    });
  }
  for (const approval of props.approvals ?? []) card("approval", approval);
  if (props.input) card("input", props.input);
  for (const q of questions) {
    if ((q.status && q.status !== "open") || expired(q)) continue;
    const approval = isApprovalQuestion(q);
    rows.push({
      id: "question:" + q.id,
      title: q.title || q.prompts?.[0]?.prompt || q.id,
      project: q.project || "Momento",
      tab: approval ? "approval" : "input",
      question: q,
      severity: q.severity || (approval ? "High" : "Normal"),
      revision: q.updated_at ?? q.created_at ?? q.id,
    });
  }
  function taskRow(task: Task, tab: Tab) {
    rows.push({
      id: "task:" + task.id,
      task,
      title: task.title,
      tab,
      project: task.project ?? project,
      severity: task.priority == null ? "Normal" : "P" + task.priority,
      revision: task.updated_at ?? task.id,
    });
  }
  for (const task of feed?.waitingTasks ?? []) taskRow(task, "waiting");
  for (const task of feed?.activeTasks ?? []) taskRow(task, "own");
  if (props.running && !feed?.activeTasks.length)
    rows.push({
      id: "run:" + props.environmentId + ":" + props.threadId,
      tab: "own",
      title: props.activity || "Working",
      severity: "Normal",
      project,
      revision: props.startedAt ?? "running",
    });
  const counts = { own: 0, waiting: 0, input: 0, approval: 0 };
  for (const row of rows) counts[row.tab]++;
  const anchored = focused && anchor?.windowWidth === width && anchor.windowHeight === height;
  const current = anchored ? reconcile(drawer, rows) : null;
  const pauseVisible = Boolean(anchored && paused && showReason);
  const overlay = Boolean(current || pauseVisible);
  if (current !== drawer) setDrawer(current);
  if (showReason && !pauseVisible) setShowReason(false);
  if (!rows.length && !paused && !voiceDock) return null;
  const selected = rows.find((row) => row.id === current?.selected);
  const visible = filterRows(
    current?.all ? rows : rows.filter((row) => row.tab === current?.tab),
    filters,
    seen,
  );
  const close = () => {
    setShowReason(false);
    Keyboard.dismiss();
    setDrawer(null);
  };
  const back = () => {
    if (!current?.selected) return close();
    Keyboard.dismiss();
    setDrawer({ tab: current.tab, all: current.all });
  };
  function withAnchor(open: () => void) {
    if (overlay) return open();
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
      open();
    });
  }
  function show(next: Drawer) {
    setShowReason(false);
    setFilters({});
    if (!next) return close();
    if (current) Keyboard.dismiss();
    withAnchor(() => setDrawer(next));
  }
  const navigate: Props["onOpenThread"] = (params) => {
    close();
    props.onOpenThread(params);
  };
  const open = (row: Item) => {
    const latest = { ...JSON.parse(Storage.getItemSync(seenKey) ?? "{}"), [row.id]: row.revision };
    Storage.setItemSync(seenKey, JSON.stringify(latest));
    setSeen(latest);
    setDrawer({ tab: row.tab, selected: row.id, all: current?.all });
  };
  const task = selected?.task;
  const link = task?.leaseThreadLink ?? task?.thread_link ?? selected?.question?.thread_link;
  const linked = link ? parseT3ThreadHref(link) : null;
  const ref = linked?.ok
    ? { env: linked.environmentId, bare: linked.threadId }
    : parseThreadRef(
        link
          ? (extractThreadIdFromLink(link) ?? undefined)
          : (task?.thread_key ?? selected?.question?.host_context?.chat_key ?? selected?.question?.thread_key),
        task?.environment_id ?? selected?.question?.environment_id ?? props.environmentId,
      );
  const hideReason = () => setShowReason(false);
  const bar = (
    <PillBar
      {...props}
      provider={activeProvider}
      startedAt={activeStartedAt}
      counts={counts}
      expanded={Boolean(current)}
      toggle={rows.length ? () => show(current ? null : { tab: "input", all: true }) : undefined}
      voiceDock={voiceDock}
      pauseVisible={pauseVisible}
      current={current?.all ? undefined : current?.tab}
      select={(tab) => show(selectTab(current, tab))}
      onPause={paused ? () => withAnchor(() => setShowReason(!pauseVisible)) : undefined}
    />
  );
  const activeFilterCount = countActiveFilters(filters);
  const availableTabs = (["own", "waiting", "input", "approval"] as const).filter((tab) => counts[tab] > 0);
  const mutedColor = colors["--color-foreground-muted"];
  const accentColor = (tab: Tab) =>
    tab === "own"
      ? (dark ? "#39c678" : "#168042")
      : tab === "input"
        ? (dark ? "#7ba7ff" : "#2563eb")
        : tab === "approval"
          ? (dark ? "#fbbf24" : "#a16207")
          : mutedColor;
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
      <View ref={root} collapsable={false} className="min-w-0 shrink-0 px-2">
        {overlay ? <View style={{ height: anchor?.barHeight }} /> : bar}
      </View>
      {overlay && anchor && (
        <PillOverlay
          anchor={anchor}
          bar={bar}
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
              <View className="flex-row items-center gap-1.5 border-b border-input-border pb-2">
                {selected ? (
                  <>
                    <CompactChip label={"‹ All (" + visible.length + ")"} onPress={back} />
                    <Text numberOfLines={1} className="min-w-0 flex-1 text-center text-xs font-t3-bold text-foreground-muted">
                      {titles[selected.tab]}
                    </Text>
                  </>
                ) : (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ gap: 4, alignItems: "center" }}
                  >
                    {availableTabs.length > 1 && (
                      <CompactChip
                        label={`All ${rows.length}`}
                        selected={Boolean(current.all)}
                        onPress={() => {
                          setFilters({});
                          setDrawer({ tab: current.tab, all: true });
                        }}
                      />
                    )}
                    {availableTabs.map((tab) => (
                      <CompactChip
                        key={tab}
                        label={`${titles[tab]} ${counts[tab]}`}
                        selected={!current.all && current.tab === tab}
                        onPress={() => {
                          setFilters({});
                          setDrawer({ tab, all: false });
                        }}
                      />
                    ))}
                  </ScrollView>
                )}
                {!selected && rows.length > 1 && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={showFilters ? "Hide filters" : "Show filters"}
                    accessibilityState={{ expanded: showFilters }}
                    onPress={() => setShowFilters((v) => !v)}
                    className={`min-h-8 min-w-8 shrink-0 flex-row items-center justify-center gap-1 rounded-lg px-1.5 active:opacity-70 ${showFilters || activeFilterCount > 0 ? "bg-subtle" : ""}`}
                  >
                    <FilterIcon color={showFilters || activeFilterCount > 0 ? colors["--color-foreground"] : mutedColor} />
                    {activeFilterCount > 0 && (
                      <Text className="text-xs font-t3-bold">{activeFilterCount}</Text>
                    )}
                  </Pressable>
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
              {(showFilters || activeFilterCount > 0) && !selected && rows.length > 1 && (
                <FilterBar rows={rows} filters={filters} change={setFilters} />
              )}
              <ScrollView
                key={selected?.id ?? (current.all ? "all" : current.tab)}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ gap: 2, paddingTop: 4, paddingBottom: 2 }}
                style={{ flexGrow: 0, flexShrink: 1, minWidth: 0 }}
              >
                {selected ? (
                  <View className="gap-2 px-1 py-1">
                    <Text className="text-xs text-foreground-muted">
                      {selected.project} · {selected.severity}
                    </Text>
                    {selected.question && <Asked at={selected.question.created_at} exact />}
                    <QuestionText className="font-t3-bold text-base">{selected.title}</QuestionText>
                    {selected.detail}
                    {task && (
                      <Text selectable className="text-sm text-foreground-muted">
                        {[task.status, task.activityLabel, task.description]
                          .filter(Boolean)
                          .join("\n")}
                      </Text>
                    )}
                    {selected.question && (
                      <QuestionDetail
                        question={selected.question}
                        onResolved={() => {
                          resolve(selected.question!.id);
                          setDrawer((prev) =>
                            prev?.selected === selected.id ? { tab: prev.tab, all: prev.all } : prev,
                          );
                        }}
                      />
                    )}
                    {ref?.env && (
                      <Choice
                        label="Open thread"
                        onPress={() => {
                          setDrawer(null);
                          props.onOpenThread({ environmentId: ref.env!, threadId: ref.bare });
                        }}
                      />
                    )}
                  </View>
                ) : visible.length ? (
                  visible.map((row, idx) => {
                    const isOwnLive = row.tab === "own";
                    const isCurrentTurn = row.id.startsWith("run:");
                    const isUnread = !isOwnLive && seen[row.id] !== row.revision;
                    const showDivider = idx < visible.length - 1;
                    const metaParts = isCurrentTurn
                      ? [row.project, "Current turn"]
                      : [row.project, ...(current.all ? [titles[row.tab]] : []), ...(row.severity && row.severity !== "Normal" ? [row.severity] : [])];
                    return (
                      <Pressable
                        key={row.id}
                        onPress={() => open(row)}
                        accessibilityRole="button"
                        className={`min-w-0 flex-row items-center gap-2.5 rounded-xl px-2 py-2.5 active:bg-subtle ${showDivider ? "border-b border-input-border/40" : ""}`}
                      >
                        {isOwnLive ? (
                          <View className="size-6 shrink-0 items-center justify-center rounded-full border border-emerald-500">
                            <ProviderIcon provider={activeProvider} size={13} />
                          </View>
                        ) : (
                          <View className="w-2.5 shrink-0 items-center justify-center">
                            {isUnread && <RowStatusDot color={accentColor(row.tab)} />}
                          </View>
                        )}
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            className={`text-sm ${isOwnLive || isUnread ? "font-t3-bold" : "font-t3-medium"}`}
                            numberOfLines={2}
                          >
                            {row.title}
                          </Text>
                          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                            {metaParts.filter(Boolean).join(" · ")}
                          </Text>
                        </View>
                        {row.question && (
                          <View className="shrink-0 items-end">
                            <Asked at={row.question.created_at} />
                          </View>
                        )}
                      </Pressable>
                    );
                  })
                ) : rows.length ? (
                  <Text className="px-2 py-3 text-sm text-foreground-muted">
                    No alerts match these filters.
                  </Text>
                ) : null}
              </ScrollView>
            </ThreadLink.Provider>
          )}
        </PillOverlay>
      )}
    </View>
  );
}
