import { useAtomValue } from "@effect/atom-react";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { filterMobileSidebarThreads, normaliseMobileSidebarGroups, sortMobileSidebarThreads } from "../../features/infinity/mobile-sidebar-parity.mjs";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
type MobileThread = {
  readonly environmentId?: string;
  readonly id?: string;
  readonly title?: string;
  readonly [key: string]: unknown;
};
type MobileGroup = { readonly id: string; readonly name: string; readonly expanded: boolean; readonly inputLevel: "top-level" | "subthreads" };
type MobileGroups = { readonly groups: readonly MobileGroup[]; readonly assignments: Record<string, string> };
type MobilePrefs = { readonly mobileSidebarGroups?: unknown; readonly mobileSidebarSortMode?: string; readonly mobileSidebarNeedsInputOnly?: boolean };
import { useAtomCommand } from "../../state/use-atom-command";

export function useMobileSidebarParity(threads: ReadonlyArray<MobileThread>) {
  const preferencesResult = useAtomValue(mobilePreferencesAtom) as { readonly _tag: "Success"; readonly value: MobilePrefs } | { readonly _tag: "Failure" };
  const save = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const preferences: MobilePrefs = preferencesResult._tag === "Success" ? preferencesResult.value : {};
  const groups = useMemo(
    () => normaliseMobileSidebarGroups(preferences.mobileSidebarGroups),
    [preferences.mobileSidebarGroups],
  );
  const sortMode = preferences.mobileSidebarSortMode ?? "custom";
  const needsInputOnly = preferences.mobileSidebarNeedsInputOnly === true;
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const visibleThreads = useMemo(
    () => sortMobileSidebarThreads(filterMobileSidebarThreads(threads, { needsInputOnly, groupId: selectedGroupId as never, assignments: groups.assignments }), sortMode),
    [threads, needsInputOnly, selectedGroupId, groups.assignments, sortMode],
  );
  const update = useCallback((patch: Record<string, unknown>) => {
    void save(patch);
  }, [save]);
  const setSortMode = useCallback(
    (value: "custom" | "status" | "alphabetical") => update({ mobileSidebarSortMode: value }),
    [update],
  );
  const setNeedsInputOnly = useCallback(
    (value: boolean) => update({ mobileSidebarNeedsInputOnly: value }),
    [update],
  );
  const setGroups = useCallback(
    (value: typeof groups) => update({ mobileSidebarGroups: value }),
    [update],
  );
  return useMemo(
    () => ({
      groups,
      sortMode,
      needsInputOnly,
      selectedGroupId,
      setSelectedGroupId,
      visibleThreads,
      setSortMode,
      setNeedsInputOnly,
      setGroups,
    } as const),
    [groups, sortMode, needsInputOnly, selectedGroupId, visibleThreads, setSortMode, setNeedsInputOnly, setGroups],
  );
}

export function SidebarGroupsSheet(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly threads: ReadonlyArray<MobileThread>;
  readonly groups: MobileGroups;
  readonly onChange: (groups: MobileGroups) => void;
  readonly onSelectThread: (thread: MobileThread) => void;
}) {
  const [draft, setDraft] = useState("");
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const groupThreads = (id: string) => props.threads.filter((thread: MobileThread) => props.groups.assignments[`${thread.environmentId}:${thread.id}`] === id);
  return (
    <Sheet open={props.open} title="Sidebar groups" onClose={props.onClose} fullHeight>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
        <Text className="text-sm text-foreground-muted">Groups sync through mobile preferences and remain available when the account service is offline.</Text>
        <View className="flex-row items-center gap-2">
          <TextInput className="min-w-0 flex-1" value={draft} onChangeText={setDraft} placeholder="New group" returnKeyType="done" />
          <Button label="Create" size="compact" onPress={() => { const name = draft.trim(); if (!name) return; const id = `mobile-group-${Date.now().toString(36)}`; props.onChange({ groups: [...props.groups.groups, { id, name, expanded: true, inputLevel: "subthreads" }], assignments: { ...props.groups.assignments } }); setDraft(""); }} />
        </View>
        {props.groups.groups.map((group: MobileGroup) => {
          const members = groupThreads(group.id);
          return (
            <View key={group.id} className="rounded-2xl border border-border bg-subtle p-3">
              <View className="flex-row items-center gap-2">
                <Pressable className="min-w-0 flex-1" accessibilityRole="button" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate: MobileGroup) => candidate.id === group.id ? { ...candidate, expanded: !candidate.expanded } : candidate), assignments: { ...props.groups.assignments } })}>
                  <Text className="font-t3-medium">{group.name} ({members.length})</Text>
                </Pressable>
                <Button label={group.expanded ? "Collapse" : "Expand"} size="compact" tone="text" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate: MobileGroup) => candidate.id === group.id ? { ...candidate, expanded: !candidate.expanded } : candidate), assignments: { ...props.groups.assignments } })} />
                <Button label="..." accessibilityLabel={`More actions for ${group.name}`} size="compact" tone="text" onPress={() => setMenuId(menuId === group.id ? null : group.id)} />
              </View>
              {menuId === group.id ? <View className="mt-2 flex-row flex-wrap items-center gap-2 rounded-xl bg-background p-2"><Button label={`Needs input: ${group.inputLevel === "top-level" ? "Top-level" : "Subthreads"}`} size="compact" tone="text" onPress={() => props.onChange({ groups: props.groups.groups.map((candidate: MobileGroup) => candidate.id === group.id ? { ...candidate, inputLevel: candidate.inputLevel === "top-level" ? "subthreads" : "top-level" } : candidate), assignments: { ...props.groups.assignments } })} /><Button label="Rename" size="compact" tone="text" onPress={() => { setRenameId(group.id); setRenameDraft(group.name); setMenuId(null); }} /><Button label="Delete" size="compact" tone="text" onPress={() => props.onChange({ groups: props.groups.groups.filter((candidate: MobileGroup) => candidate.id !== group.id), assignments: Object.fromEntries(Object.entries(props.groups.assignments).filter(([, assigned]) => assigned !== group.id)) })} /></View> : null}
              {renameId === group.id ? <View className="mt-2 flex-row items-center gap-2"><TextInput className="min-w-0 flex-1" value={renameDraft} onChangeText={setRenameDraft} /><Button label="Save" size="compact" onPress={() => { const name = renameDraft.trim(); if (!name) return; props.onChange({ groups: props.groups.groups.map((candidate: MobileGroup) => candidate.id === group.id ? { ...candidate, name } : candidate), assignments: { ...props.groups.assignments } }); setRenameId(null); }} /></View> : null}
              {group.expanded ? members.map((thread) => <Pressable key={`${thread.environmentId}:${thread.id}`} className="mt-2 rounded-xl bg-background p-2" onPress={() => props.onSelectThread(thread)}><Text numberOfLines={1}>{thread.title}</Text></Pressable>) : null}
              {group.expanded ? props.threads
                .filter((thread) => props.groups.assignments[`${thread.environmentId}:${thread.id}`] !== group.id)
                .slice(0, 12)
                .map((thread) => {
                  const threadKey = `${thread.environmentId}:${thread.id}`;
                  return (
                    <Pressable
                      key={`assign-${group.id}-${threadKey}`}
                      className="mt-2 flex-row items-center justify-between rounded-xl bg-background p-2"
                      onPress={() => props.onChange({
                        groups: props.groups.groups.map((candidate) => ({ ...candidate })),
                        assignments: { ...props.groups.assignments, [threadKey]: group.id },
                      })}
                    >
                      <Text numberOfLines={1} className="min-w-0 flex-1">Add {thread.title}</Text>
                      <Text className="text-primary-text">Assign</Text>
                    </Pressable>
                  );
                }) : null}
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}
