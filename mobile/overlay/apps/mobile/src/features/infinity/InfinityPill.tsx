import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import Storage from "expo-sqlite/kv-store";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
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
      <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 4 }}>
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
        <ScrollView horizontal contentContainerStyle={{ gap: 4 }}>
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
  const { questions, feed, paused, refresh } = useMomento(props);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [settled, setSettled] = useState<Set<string>>(() => new Set());
  const [seen, setSeen] = useState<Seen>(() => JSON.parse(Storage.getItemSync(seenKey) ?? "{}"));
  const { height } = useWindowDimensions();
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
    if ((q.status && q.status !== "open") || settled.has(q.id) || expired(q)) continue;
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
  const current = reconcile(drawer, rows);
  if (current !== drawer) setDrawer(current);
  if (!rows.length && !paused) return null;
  const selected = rows.find((row) => row.id === current?.selected);
  const visible = filterRows(
    current?.all ? rows : rows.filter((row) => row.tab === current?.tab),
    filters,
    seen,
  );
  const back = () => setDrawer(current?.selected ? { tab: current.tab, all: current.all } : null);
  const open = (row: Item) => {
    const latest = { ...JSON.parse(Storage.getItemSync(seenKey) ?? "{}"), [row.id]: row.revision };
    Storage.setItemSync(seenKey, JSON.stringify(latest));
    setSeen(latest);
    setDrawer({ tab: row.tab, selected: row.id, all: current?.all });
  };
  const task = selected?.task;
  const link = task?.leaseThreadLink ?? task?.thread_link ?? selected?.question?.thread_link;
  const ref = parseThreadRef(
    link ? (extractThreadIdFromLink(link) ?? undefined) : task?.thread_key,
    task?.environment_id ?? props.environmentId,
  );
  const banner = paused ? (
    <Choice
      label={
        rows.some((row) => row.question || row.task)
          ? "Momento sync paused · Retry"
          : "Retry Momento"
      }
      onPress={refresh}
    />
  ) : null;
  const bar =
    rows.length > 0 || paused ? (
      <PillBar
        {...props}
        counts={counts}
        current={current?.tab}
        paused={paused}
        refresh={refresh}
        select={(tab) => {
          setFilters({});
          setDrawer(current?.tab === tab ? { tab } : selectTab(current, tab));
        }}
      />
    ) : null;
  return (
    <View
      className="min-w-0 items-center gap-1 px-2 py-1"
      style={{ marginBottom: props.threadId ? 0 : Math.max(insets.bottom, props.bottom ?? 0) }}
    >
      {banner}
      {bar}
      <Modal visible={!!current} transparent animationType="slide" onRequestClose={back}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          className="flex-1 justify-end"
          style={{ flexGrow: 1, flexShrink: 1 }}
        >
          <Pressable
            className="absolute inset-0 bg-black/40"
            accessibilityLabel="Close alerts"
            accessibilityRole="button"
            onPress={() => setDrawer(null)}
          />
          <View
            className="w-full gap-2 rounded-t-3xl bg-screen px-4 pt-3"
            style={{
              alignSelf: "stretch",
              flexGrow: 0,
              flexShrink: 1,
              maxHeight: Math.max(1, height * 0.8),
              paddingBottom: insets.bottom + 8,
            }}
          >
            <View className="flex-row items-center justify-between gap-2">
              <Choice label={selected ? "Back" : "Close"} onPress={back} />
              <Text className="min-w-0 flex-1 text-center font-t3-bold">
                {current?.all ? "All alerts" : current && titles[current.tab]}
              </Text>
              <Choice
                label="All alerts"
                onPress={() => {
                  setFilters({});
                  setDrawer({ tab: current?.tab ?? "input", all: true });
                }}
              />
            </View>
            {banner}
            {!selected && <FilterBar rows={rows} filters={filters} change={setFilters} />}
            <ScrollView
              key={selected?.id ?? "list"}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 10, paddingVertical: 8 }}
              style={{ flexShrink: 1 }}
            >
              {selected ? (
                <>
                  <Text className="text-sm text-foreground-muted">
                    {selected.project} · {selected.severity}
                  </Text>
                  <Text selectable className="font-t3-bold text-lg">
                    {selected.title}
                  </Text>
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
                        setSettled((prev) => new Set(prev).add(selected.question!.id));
                        setDrawer((prev) =>
                          prev?.selected === selected.id ? { tab: prev.tab, all: prev.all } : prev,
                        );
                        refresh();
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
                    <Text className="font-t3-medium" numberOfLines={3}>
                      {row.title}
                    </Text>
                  </Pressable>
                ))
              ) : (
                <Text>No alerts match these filters.</Text>
              )}
            </ScrollView>
            {bar}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}
