import { RegistryContext } from "@effect/atom-react";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { OlderSettledShelfEnvironment } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { olderSettledThreads } from "../../state/threads";
import { makeRawThreadShell } from "../../test-fixtures";
import { defaults } from "./sidebar";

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
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "new" }));
vi.mock("../threads/threadGroupActions", () => ({ setThreadGroups: vi.fn() }));
vi.mock("./PillBar", () => ({ SymbolIcon: () => null }));

const fixture = vi.hoisted(() => ({
  shells: [] as EnvironmentThreadShell[],
  storage: new Map<string, string>(),
  childEnvironment: "two",
}));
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
  default: {
    getItemSync: (key: string) => fixture.storage.get(key) ?? null,
    setItemSync: (key: string, value: string) => fixture.storage.set(key, value),
  },
}));
vi.mock("./QuestionDetail", () => ({ expired: () => false }));
vi.mock("./useMomento", () => ({
  useMomento: () => ({
    questions: [{ status: "open", thread_id: "child", environment_id: fixture.childEnvironment }],
  }),
}));

async function mountSidebar({ restart = false, sameEnvironment = false } = {}) {
  if (restart) vi.resetModules();
  const { update, useSidebarList } = await import("./useSidebarList");
  const { SidebarBar, SectionHeader } = await import("./SidebarControls");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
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
    ...presentThreadShell(
      sameEnvironment ? one : two,
      makeRawThreadShell({
        id: ThreadId.make("child"),
        projectId: sameEnvironment ? ProjectId.make("elsewhere") : parent.projectId,
      }),
    ),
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
  const other = presentThreadShell(
    one,
    makeRawThreadShell({ id: ThreadId.make("other"), settledOverride: "active" }),
  );
  fixture.childEnvironment = child.environmentId;
  fixture.shells = [parent, child, settled, other];
  const input: Parameters<typeof useSidebarList>[0] = {
    threads: [parent, settled, other],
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
  type Filters = Pick<typeof input, "environmentId" | "projectRefs">;
  function List(filters: Filters) {
    const { items, sidebar } = useSidebarList({ ...input, ...filters }, [], true);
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
  if (!restart) update(defaults);
  async function render(filters: Filters = input) {
    await act(async () =>
      root.render(
        <RegistryContext value={registry}>
          <List {...filters} />
        </RegistryContext>,
      ),
    );
  }
  await render();
  async function tap(name: string) {
    const button = element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    expect(button, name).toBeTruthy();
    await act(async () => button!.click());
  }
  const list = () => element.querySelector("output")?.textContent;
  return {
    element,
    list,
    tap,
    render,
    update,
    parent,
    child,
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

it("omits the broken Needs input top bar and built-in Orchestrators group", async () => {
  using sidebar = await mountSidebar();
  expect(sidebar.element.querySelector('button[aria-label="Needs input"]')).toBeNull();
  expect(sidebar.list()).not.toContain("Orchestrators");
});

it("expands a single settled chat and resolves a delegated question outside navigation", async () => {
  using sidebar = await mountSidebar();
  const { list, tap, update } = sidebar;
  expect(list()).toContain("Settled(1)");
  await tap("Settled, 1");
  expect(list()).toContain("Settled(1) settled");
  await act(async () => update((p) => ({ ...p, needsInput: true })));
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

it("keeps a pending parent in its top-level group below Everything else after restart", async () => {
  {
    using sidebar = await mountSidebar();
    const { list, tap, update } = sidebar;
    await act(async () =>
      update((p) => ({
        ...p,
        groups: [{ id: "qa", name: "QA" }],
        assignments: { "one:parent": "qa" },
        sections: { "custom:qa": { keepPending: true, inputLevel: "top-level", collapsed: true } },
      })),
    );
    expect(list()).toBe("QA(1) parent Everything else(1) other Settled(1)");
    await tap("Options for QA");
    await tap("Move down");
    expect(list()).toBe("Everything else(1) other QA(1) parent Settled(1)");
    await act(async () => update((p) => ({ ...p, needsInput: true })));
    expect(list()).toBe("QA(1) parent");
  }
  using restored = await mountSidebar({ restart: true });
  // Restart clears any stale persisted needsInput filter so chats are never hidden on open.
  expect(restored.list()).toBe("Everything else(1) other QA(1) parent Settled(1)");
});

it("filters a delegated row by environment without losing the parent's question", async () => {
  using sidebar = await mountSidebar();
  const { list, update, render, parent } = sidebar;
  await act(async () => update((p) => ({ ...p, needsInput: true })));
  expect(list()).toBe("Pending(2) parent child");
  await render({ environmentId: parent.environmentId, projectRefs: null });
  expect(list()).toBe("Pending(1) parent");
  await render({ environmentId: null, projectRefs: [parent] });
  expect(list()).toBe("Pending(1) parent");
  await render();
  expect(list()).toBe("Pending(2) parent child");
});

it("filters delegated rows by project within the same environment", async () => {
  using sidebar = await mountSidebar({ sameEnvironment: true });
  const { list, update, render, parent, child } = sidebar;
  await act(async () => update((p) => ({ ...p, needsInput: true })));
  await render({ environmentId: null, projectRefs: [parent] });
  expect(list()).toBe("Pending(1) parent");
  await render({ environmentId: parent.environmentId, projectRefs: [parent, child] });
  expect(list()).toBe("Pending(2) parent child");
});
