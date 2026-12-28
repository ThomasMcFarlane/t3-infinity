import { useRef, useState, type ReactNode } from "react";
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
import { AppText as Text } from "../../components/ui/AppText";
import { PillOverlay, type Anchor } from "./PillOverlay";
import { Asked, QuestionText, ThreadLink } from "./QuestionText";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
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
  filterRows,
  reconcile,
  selectTab,
  type Drawer,
  type Filters,
  type Row,
  type Seen,
  type Tab,
} from "./attention";
import { Choice, QuestionDetail, expired } from "./QuestionDetail";
import { PillBar, titles } from "./PillBar";

type RequestCard = { id: string; title: string; detail: ReactNode };
type Props = {
  threadId?: string;
  environmentId?: string;
  workspacePath?: string | null;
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
  const fields = { severity: "Severity", project: "Project", type: "Type", read: "Read state" };
  const options = !field
    ? []
    : field === "read"
      ? ["Read", "Unread"]
      : Array.from(new Set(rows.map((row) => (field === "type" ? row.tab : row[field])))).sort();
  return (
    <View className="gap-1">
      <ScrollView
        horizontal
        style={{ flexGrow: 0, flexShrink: 0 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 4 }}
      >
        {(Object.keys(fields) as Array<keyof Filters>).map((name) => (
          <Choice
            key={name}
            label={fields[name] + (filters[name] ? " ✓" : "")}
            selected={field === name || Boolean(filters[name])}
            onPress={() => setField(field === name ? undefined : name)}
          />
        ))}
        <Choice
          label="Reset"
          onPress={() => {
            change({});
            setField(undefined);
          }}
        />
      </ScrollView>
      {field && (
        <ScrollView
          horizontal
          style={{ flexGrow: 0, flexShrink: 0 }}
          contentContainerStyle={{ gap: 4 }}
        >
          {options.map((option) => (
            <Choice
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

export function InfinityPill(props: Props) {
  const { questions, feed, paused, retrying, focused, refresh, resolve } = useMomento(props);
  const voiceDock = useInlineVoiceDock(focused);
  const [showReason, setShowReason] = useState(false);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [filters, setFilters] = useState<Filters>({});
  const root = useRef<ViewInstance>(null);
  const [anchor, setAnchor] = useState<Anchor>();
  const [seen, setSeen] = useState<Seen>(() => JSON.parse(Storage.getItemSync(seenKey) ?? "{}"));
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const project =
    resolveProjectKey({ ...props, scope: props.threadId ? "thread" : "inbox" }) ?? "T3";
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
              <View className="flex-row items-center justify-between gap-2">
                <Choice
                  label={selected ? "‹ All (" + visible.length + ")" : "Close"}
                  onPress={back}
                />
                <Text className="min-w-0 flex-1 text-center font-t3-bold">
                  {current?.all ? "All alerts" : current && titles[current.tab]}
                </Text>
                {!current.all && (
                  <Choice
                    label="All alerts"
                    onPress={() => {
                      setFilters({});
                      setDrawer({ tab: current?.tab ?? "input", all: true });
                    }}
                  />
                )}
              </View>
              <ScrollView
                key={selected?.id ?? (current.all ? "all" : current.tab)}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ gap: 10, paddingVertical: 8 }}
                style={{ flexGrow: 0, flexShrink: 1, minWidth: 0 }}
              >
                {!selected && rows.length > 0 && (
                  <FilterBar rows={rows} filters={filters} change={setFilters} />
                )}
                {selected ? (
                  <>
                    <Text className="text-sm text-foreground-muted">
                      {selected.project} · {selected.severity}
                    </Text>
                    {selected.question && <Asked at={selected.question.created_at} exact />}
                    <QuestionText className="font-t3-bold text-lg">{selected.title}</QuestionText>
                    {selected.detail}
                    {task && (
                      <Text selectable>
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
                  </>
                ) : visible.length ? (
                  visible.map((row) => (
                    <Pressable
                      key={row.id}
                      onPress={() => open(row)}
                      accessibilityRole="button"
                      className="gap-1 rounded-2xl bg-subtle px-4 py-3 active:opacity-70"
                    >
                      <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                        {row.project} · {titles[row.tab]} · {row.severity} ·{" "}
                        {seen[row.id] === row.revision ? "Read" : "Unread"}
                      </Text>
                      {row.question && <Asked at={row.question.created_at} />}
                      <Text className="font-t3-medium" numberOfLines={3}>
                        {row.title}
                      </Text>
                    </Pressable>
                  ))
                ) : rows.length ? (
                  <Text>No alerts match these filters.</Text>
                ) : null}
              </ScrollView>
            </ThreadLink.Provider>
          )}
        </PillOverlay>
      )}
    </View>
  );
}
