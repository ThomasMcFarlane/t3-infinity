import { useAtomValue } from "@effect/atom-react";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { filterMobileSidebarThreads, normaliseMobileSidebarGroups, sortMobileSidebarThreads } from "../../features/infinity/mobile-sidebar-parity.mjs";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useMobileSidebarParity(threads: ReadonlyArray<any>) {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const preferences = preferencesResult._tag === "Success" ? preferencesResult.value : {};
  const groups = normaliseMobileSidebarGroups(preferences.mobileSidebarGroups);
  const sortMode = preferences.mobileSidebarSortMode ?? "custom";
  const needsInputOnly = preferences.mobileSidebarNeedsInputOnly === true;
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const visibleThreads = useMemo(
    () => sortMobileSidebarThreads(filterMobileSidebarThreads(threads, { needsInputOnly, groupId: selectedGroupId, assignments: groups.assignments }), sortMode),
    [threads, needsInputOnly, selectedGroupId, groups.assignments, sortMode],
  );
  const update = (patch: Record<string, unknown>) => void save(patch);
  return {
    groups,
    sortMode,
    needsInputOnly,
    selectedGroupId,
    setSelectedGroupId,
    visibleThreads,
    setSortMode: (value: "custom" | "status" | "alphabetical") => update({ mobileSidebarSortMode: value }),
    setNeedsInputOnly: (value: boolean) => update({ mobileSidebarNeedsInputOnly: value }),
    setGroups: (value: typeof groups) => update({ mobileSidebarGroups: value }),
  } as const;
}

export function SidebarGroupsSheet(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly threads: ReadonlyArray<any>;
  readonly groups: ReturnType<typeof normaliseMobileSidebarGroups>;
  readonly onChange: (groups: ReturnType<typeof normaliseMobileSidebarGroups>) => void;
  readonly onSelectThread: (thread: any) => void;
}) {
  const [draft, setDraft] = useState("");
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const groupThreads = (id: string) => props.threads.filter((thread) => props.groups.assignments[`${thread.environmentId}:${thread.id}`] === id);
  return (
    <Sheet open={props.open} title="Sidebar groups" onClose={props.onClose} fullHeight>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
        <Text className="text-sm text-foreground-muted">Groups sync through mobile preferences and remain available when the account service is offline.</Text>
        <View className="flex-row items-center gap-2">
          <TextInput className="min-w-0 flex-1" value={draft} onChangeText={setDraft} placeholder="New group" returnKeyType="done" />
          <Button label="Create" size="compact" onPress={() => { const name = draft.trim(); if (!name) return; const id = `mobile-group-${Date.now().toString(36)}`; props.onChange({ groups: [...props.groups.groups, { id, name, expanded: true, inputLevel: "subthreads" }], assignments: { ...props.groups.assignments } }); setDraft(""); }} />
        </View>
        {props.groups.groups.map((group) => {
          const members = groupThreads(group.id);
          return (
            <View key={group.id} className="rounded-2xl border border-border bg-subtle p-3">
              <View className="flex-row items-center gap-2">
                <Pressable className="min-w-0 flex-1" accessibilityRole="button" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate) => candidate.id === group.id ? { ...candidate, expanded: !candidate.expanded } : candidate), assignments: { ...props.groups.assignments } })}>
                  <Text className="font-t3-medium">{group.name} ({members.length})</Text>
                </Pressable>
                <Button label={group.expanded ? "Collapse" : "Expand"} size="compact" tone="text" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate) => candidate.id === group.id ? { ...candidate, expanded: !candidate.expanded } : candidate), assignments: { ...props.groups.assignments } })} />
                <Button label="..." accessibilityLabel={`More actions for ${group.name}`} size="compact" tone="text" onPress={() => setMenuId(menuId === group.id ? null : group.id)} />
              </View>
              {menuId === group.id ? <View className="mt-2 flex-row flex-wrap items-center gap-2 rounded-xl bg-background p-2"><Button label={`Needs input: ${group.inputLevel === "top-level" ? "Top-level" : "Subthreads"}`} size="compact" tone="text" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate) => candidate.id === group.id ? { ...candidate, inputLevel: candidate.inputLevel === "top-level" ? "subthreads" : "top-level" } : candidate), assignments: { ...props.groups.assignments } })} /><Button label="Rename" size="compact" tone="text" onPress={() => { setRenameId(group.id); setRenameDraft(group.name); setMenuId(null); }} /><Button label="Delete" size="compact" tone="text" onPress={() => props.onChange({ groups: props.groups.groups.filter((candidate) => candidate.id !== group.id), assignments: Object.fromEntries(Object.entries(props.groups.assignments).filter(([, assigned]) => assigned !== group.id)) })} /></View> : null}
              {renameId === group.id ? <View className="mt-2 flex-row items-center gap-2"><TextInput className="min-w-0 flex-1" value={renameDraft} onChangeText={setRenameDraft} /><Button label="Save" size="compact" onPress={() => { const name = renameDraft.trim(); if (!name) return; props.onChange({ groups: props.groups.groups.map((candidate) => candidate.id === group.id ? { ...candidate, name } : candidate), assignments: { ...props.groups.assignments } }); setRenameId(null); }} /></View> : null}
              {group.expanded ? members.map((thread) => <Pressable key={`${thread.environmentId}:${thread.id}`} className="mt-2 rounded-xl bg-background p-2" onPress={() => props.onSelectThread(thread)}><Text numberOfLines={1}>{thread.title}</Text></Pressable>) : null}
              {group.expanded ? props.threads.filter((thread) => props.groups.assignments[`${thread.environmentId}:${thread.id}`] !== group.id).slice(0, 12).map((thread) => <Pressable key={`assign-${group.id}-${thread.environmentId}:${thread.id}`} className="mt-2 flex-row items-center justify-between rounded-xl bg-background p-2" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate) => ({ ...candidate })), assignments: { ...props.groups.assignments, [`${thread.environmentId}:${thread.id}`]: group.id } })}><Text numberOfLines={1} className="min-w-0 flex-1">Add {thread.title}</Text><Text className="text-primary-text">Assign</Text></Pressable>) : null}
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}
