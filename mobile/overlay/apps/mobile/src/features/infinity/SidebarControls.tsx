import { threadGroupName } from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { setThreadGroups } from "../threads/threadGroupActions";
import { SymbolIcon } from "./PillBar";
import {
  assignGroup,
  editGroup,
  keyOf,
  membership,
  modes,
  move,
  type Mode,
  type Preferences,
  type Section,
} from "./sidebar";
import { update, type Menu, type Sidebar } from "./useSidebarList";

type Props = {
  sidebar: Sidebar;
  permissions: ReadonlyMap<EnvironmentId, { canGroupThreads: boolean }>;
};

function Action({
  label,
  press,
  selected,
  icon,
}: {
  label: string;
  press: () => void;
  selected?: boolean;
  icon?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      className="min-w-0 shrink rounded-xl px-3 py-2 active:bg-subtle"
      onPress={press}
    >
      <Text
        numberOfLines={1}
        className={selected ? "font-t3-bold text-foreground" : "text-foreground"}
      >
        {icon ?? (selected ? "✓ " + label : label)}
      </Text>
    </Pressable>
  );
}

type Settings = Preferences["sections"][string];
function configure(key: string, change: (current: Settings) => Settings) {
  update((p) => ({ ...p, sections: { ...p.sections, [key]: change(p.sections[key] ?? {}) } }));
}

export function SectionHeader({ sidebar, section }: { sidebar: Sidebar; section: Section }) {
  const { key, name, collapsed, count } = section;
  const pinned = sidebar.prefs.sections[key]?.pinned;
  return (
    <View className="min-w-0 flex-row items-center px-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={name + ", " + count}
        className="min-w-0 flex-1 flex-row items-center gap-2 px-2 py-2"
        onPress={() => configure(key, (s) => ({ ...s, collapsed: !collapsed }))}
      >
        <Text className="text-foreground-muted">{collapsed ? "›" : "⌄"}</Text>
        <Text numberOfLines={1} className="min-w-0 shrink font-t3-bold text-foreground">
          {name}
        </Text>
        <Text className="text-sm text-foreground-muted">
          {count}
          {pinned ? " · Pinned" : ""}
        </Text>
      </Pressable>
      <Action
        label={"Options for " + name}
        icon="•••"
        press={() => sidebar.open({ kind: "section", key })}
      />
    </View>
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
  const key = keyOf(thread);
  const flags = sidebar.attention.get(key);
  const section = sidebar.owners.get(key);
  const pinned = section && sidebar.prefs.sections[section.key]?.pins?.includes(key);
  return (
    <View className="min-w-0 flex-row items-center">
      <View className="min-w-0 flex-1">{children}</View>
      <View className="shrink-0 items-center pr-1">
        <View className="flex-row items-center gap-1">
          {flags?.input && flags.approval ? (
            <View accessible accessibilityLabel="Needs input">
              <SymbolIcon tab="input" />
            </View>
          ) : null}
          {pinned ? <Text accessibilityLabel="Pinned">↑</Text> : null}
        </View>
        <Action
          label={"Organise " + thread.title}
          icon="•••"
          press={() => sidebar.open({ kind: "thread", thread })}
        />
      </View>
    </View>
  );
}

export function SidebarBar({ sidebar, permissions }: Props) {
  const { prefs, open, menu } = sidebar;
  return (
    <View className="min-w-0 shrink-0 flex-row items-center justify-between px-2">
      <Action
        label="Needs input"
        selected={!!prefs.needsInput}
        press={() => update((p) => ({ ...p, needsInput: !p.needsInput }))}
      />
      <Action label="Order" press={() => open({ kind: "sort" })} />
      <Action label="+ Group" press={() => open({ kind: "create" })} />
      {menu ? (
        <Options key={menu.kind} menu={menu} sidebar={sidebar} permissions={permissions} />
      ) : null}
    </View>
  );
}

function Options({ menu, sidebar, permissions }: Props & { menu: Menu }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { prefs, open, byKey, groups, owners, ordered, view } = sidebar;
  const close = () => open(null);
  const thread = menu.kind === "thread" || menu.kind === "create" ? menu.thread : undefined;
  const threadKey = thread && keyOf(thread);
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
      .catch((error) => Alert.alert("Could not update group", String(error)))
      .finally(() => setSaving(false));
  }
  async function applyChange(next: ThreadGroup | null) {
    const targets = thread
      ? [thread]
      : [...byKey.values()].filter((t) => group && t.group?.id === group.id && !t.archivedAt);
    if (targets.some((t) => t.group && !canSync(t))) {
      Alert.alert("Could not update group", "Reconnect to a machine that allows group changes.");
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
      ? "Sidebar order"
      : menu.kind === "create"
        ? "New group"
        : menu.kind === "rename"
          ? "Rename group"
          : (thread?.title ?? section?.name);
  const modesList = (Object.keys(modes) as Mode[]).map((mode) => (
    <Action
      key={mode}
      label={modes[mode]}
      selected={mode === (section?.mode ?? prefs.mode)}
      press={() => {
        if (section) configure(section.key, (s) => ({ ...s, mode }));
        else update((p) => ({ ...p, mode, view: view === "native" ? "groups" : view }));
        close();
      }}
    />
  ));
  return (
    <Modal animationType="slide" transparent onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        className="flex-1 justify-end"
      >
        <Pressable
          accessibilityLabel="Dismiss"
          onPress={close}
          className="absolute inset-0 bg-black/40"
        />
        <View
          style={{ marginTop: insets.top, paddingBottom: insets.bottom }}
          className="min-h-0 shrink rounded-t-3xl bg-screen px-3 pt-3"
        >
          <View className="flex-row items-center">
            <Text numberOfLines={2} className="min-w-0 flex-1 px-3 font-t3-bold text-foreground">
              {title}
            </Text>
            <Action label="Close" press={close} />
          </View>
          <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
            {menu.kind === "sort" ? (
              <>
                {(["groups", "projects", "native"] as const).map((value) => (
                  <Action
                    key={value}
                    label={
                      { groups: "Groups", projects: "Projects", native: "Native order" }[value]
                    }
                    selected={value === view}
                    press={() => {
                      update((p) => ({ ...p, view: value }));
                      close();
                    }}
                  />
                ))}
                {modesList}
              </>
            ) : null}
            {menu.kind === "create" || menu.kind === "rename" ? (
              <>
                <TextInput
                  autoFocus
                  accessibilityLabel="Group name"
                  value={name}
                  onChangeText={setName}
                  className="mx-3 rounded-xl bg-subtle p-3 text-foreground"
                />
                <Action
                  label={saving ? "Saving…" : "Save"}
                  press={() => {
                    const clean = threadGroupName(name);
                    if (!clean || clean !== name.trim())
                      return Alert.alert("Enter a valid group name");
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
                <Text className="px-3 text-sm text-foreground-muted">
                  {canSync(thread) ? "Server groups" : "Groups on this device"}
                </Text>
                {[...groups.values()].map((g) => (
                  <Action
                    key={g.id}
                    label={g.name}
                    selected={current === g.id}
                    press={() => void save(g)}
                  />
                ))}
                <Action label="New group" press={() => open({ kind: "create", thread })} />
                {current ? (
                  <Action label="Remove from group" press={() => void save(null)} />
                ) : null}
              </>
            ) : null}
            {section && (menu.kind === "section" || menu.kind === "thread") ? (
              <>
                <Action
                  label={
                    (threadKey ? settings.pins?.includes(threadKey) : settings.pinned)
                      ? "Unpin"
                      : "Pin"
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
                {position > 0 ? <Action label="Move up" press={() => changeOrder(-1)} /> : null}
                {position >= 0 && position + 1 < peers.length ? (
                  <Action label="Move down" press={() => changeOrder(1)} />
                ) : null}
                {!thread ? (
                  <>
                    {group ? (
                      <>
                        <Action
                          label="Rename group"
                          press={() => open({ kind: "rename", groupId: group.id })}
                        />
                        <Action
                          label="Delete group"
                          press={() =>
                            Alert.alert(
                              "Delete " + group.name + "?",
                              "Remove the group from its chats. The chats will remain.",
                              [
                                { text: "Cancel", style: "cancel" },
                                {
                                  text: "Delete",
                                  style: "destructive",
                                  onPress: () => void save(null),
                                },
                              ],
                            )
                          }
                        />
                        <Action
                          label="Keep pending in group"
                          selected={!!settings.keepPending}
                          press={() =>
                            configure(section.key, (s) => ({ ...s, keepPending: !s.keepPending }))
                          }
                        />
                      </>
                    ) : null}
                    <Action
                      label={
                        settings.inputLevel === "top-level"
                          ? gt`Needs input: Top-level only`
                          : gt`Needs input: Subthreads`
                      }
                      press={() =>
                        configure(section.key, (s) => ({
                          ...s,
                          inputLevel: s.inputLevel === "top-level" ? "subthreads" : "top-level",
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
