import { RegistryContext } from "@effect/atom-react";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { OlderSettledShelfEnvironment } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode } from "react";
import { SidebarBar, SectionHeader } from "./SidebarControls";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { olderSettledThreads } from "../../state/threads";
import { makeRawThreadShell } from "../../test-fixtures";
import { defaults } from "./sidebar";
import { update, useSidebarList } from "./useSidebarList";

vi.mock("react-native", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    View: box,
    KeyboardAvoidingView: box,
    Modal: box,
    ScrollView: box,
    Platform: { OS: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios" },
    Pressable: ({
      children,
      accessibilityLabel,
      onPress,
    }: {
      children?: ReactNode;
      accessibilityLabel?: string;
      onPress: () => void;
    }) => (
      <button aria-label={accessibilityLabel} onClick={onPress}>
        {children}
      </button>
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "new" }));
vi.mock("../threads/threadGroupActions", () => ({ setThreadGroups: vi.fn() }));
vi.mock("./PillBar", () => ({ SymbolIcon: () => null }));

const fixture = vi.hoisted(() => ({ shells: [] as EnvironmentThreadShell[] }));
vi.mock("../../state/entities", () => ({
  useThreadShells: () => fixture.shells,
  useVisibleThreadShells: () => fixture.shells,
}));
vi.mock("../../state/threads", () => ({
  olderSettledThreads: { shelfAtom: vi.fn() },
  threadFamilies: { mountRows: () => () => {} },
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: undefined }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: { getItemSync: () => null, setItemSync: vi.fn() },
}));
vi.mock("./QuestionDetail", () => ({ expired: () => false }));
vi.mock("./useMomento", () => ({
  useMomento: () => ({
    questions: [{ status: "open", thread_id: "child", environment_id: "two" }],
  }),
}));

it("expands a single settled chat and resolves a delegated question outside navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const shelf = Atom.make<ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>>(new Map());
  vi.mocked(olderSettledThreads.shelfAtom).mockReturnValue(shelf);
  const one = EnvironmentId.make("one");
  const two = EnvironmentId.make("two");
  const parent = presentThreadShell(
    one,
    makeRawThreadShell({
      id: ThreadId.make("parent"),
      settledOverride: "active",
    }),
  );
  const child = {
    ...presentThreadShell(two, makeRawThreadShell({ id: ThreadId.make("child") })),
    delegatedFrom: { environmentId: one, threadId: parent.id, title: parent.title },
  };
  const settled = presentThreadShell(
    one,
    makeRawThreadShell({
      id: ThreadId.make("settled"),
      settledOverride: "settled",
      settledAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
    }),
  );
  fixture.shells = [parent, child, settled];
  const input: Parameters<typeof useSidebarList>[0] = {
    threads: [parent, settled],
    pendingTasks: [],
    environmentId: null,
    projectRefs: null,
    searchQuery: "",
    searchMatches: new Map(),
    settlementEnvironmentIds: new Set([one, two]),
    pinReorderEnvironmentIds: new Set(),
    activeReorderEnvironmentIds: new Set(),
    queuedThreadKeys: new Set(),
    settledLimit: 10,
    now: "2026-01-02T00:00:00Z",
    pendingOrder: null,
    shelfPreferencesLoaded: true,
    workingShelfEnabled: false,
    workingShelfExpanded: false,
    snoozedShelfExpanded: false,
    settledShelfExpanded: false,
    selectedThreadKey: null,
  };
  function List() {
    const { items, sidebar } = useSidebarList(input, [], true);
    return (
      <>
        <SidebarBar sidebar={sidebar} permissions={new Map()} />
        {sidebar.ordered.map((s) => (
          <SectionHeader key={s.key} section={s} sidebar={sidebar} />
        ))}
        <output>
          {items
            .map((row) => {
              if (row.type === "infinity-section") return row.name + "(" + row.count + ")";
              if (row.type === "list-thread") return row.item.thread.id;
              return "";
            })
            .join(" ")}
        </output>
      </>
    );
  }
  const element = document.createElement("div");
  const root = createRoot(element);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  update(defaults);
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <List />
      </RegistryContext>,
    ),
  );
  async function tap(name: string) {
    const button = element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    expect(button, name).toBeTruthy();
    await act(async () => button!.click());
  }
  const list = () => element.querySelector("output")?.textContent;
  expect(list()).toContain("Settled(1)");
  await tap("Settled, 1");
  expect(list()).toContain("Settled(1) settled");
  await tap("Needs input");
  expect(list()).toBe("Pending(2) parent child");
  await tap("Options for Pending");
  await tap("Needs input: Subthreads");
  expect(list()).toBe("Pending(1) parent");
  await tap("Needs input: Top-level only");
  expect(list()).toBe("Pending(2) parent child");
  await tap("Close");
  await act(async () =>
    update((p) => ({
      ...p,
      groups: [{ id: "qa", name: "QA" }],
      assignments: { "one:parent": "qa" },
      sections: { "custom:qa": { keepPending: true } },
    })),
  );
  await tap("Options for QA");
  await tap("Needs input: Subthreads");
  expect(list()).toBe("QA(1) parent");
  await tap("Needs input: Top-level only");
  expect(list()).toBe("QA(2) parent child");
});
