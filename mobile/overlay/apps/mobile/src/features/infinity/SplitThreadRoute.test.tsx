import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { deriveFileInspectorPaneLayout, deriveLayout } from "../../lib/layout";
import { SplitThreadRoute } from "./SplitThreadRoute";
import type { Thread } from "./splitTree";

const host = vi.hoisted(() => ({
  width: 840,
  setParams: vi.fn<(thread: Thread) => void>(),
  dispatch: vi.fn(),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => host,
  useRoute: () => ({ name: "Thread", params: { environmentId: "local", threadId: "B" } }),
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  ScrollView: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  Pressable: ({ onPress, children }: { onPress: () => void; children: ReactNode }) => (
    <button onClick={onPress}>{children}</button>
  ),
  StyleSheet: { create: (s: object) => s, absoluteFill: {}, hairlineWidth: 1 },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  Platform: { OS: process.env.T3_MOBILE_TEST_PLATFORM },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../lib/useMobileNavigationTheme", () => ({
  useMobileNavigationTheme: () => ({ colors: {} }),
}));
vi.mock("../../state/entities", () => ({
  useDestinationThreadShells: () =>
    ["A", "B", "C"].map((id) => ({
      id,
      title: id,
      environmentId: "local",
      archivedAt: null,
    })),
}));
function layout() {
  return deriveLayout({ width: host.width, height: 900 });
}
vi.mock("../layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: layout() }),
}));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useWorkspacePaneState: () => ({
    fileInspector: deriveFileInspectorPaneLayout({ layout: layout(), viewportWidth: host.width }),
  }),
}));
vi.mock("../threads/thread-inspector-preview", () => ({ InspectorContentScope: "section" }));
vi.mock("../threads/thread-preview-route", () => ({
  ThreadPreviewRoute: ({
    children,
    ...params
  }: Thread & { children: (route: { params: Thread }) => ReactNode }) => children({ params }),
}));
vi.mock("../threads/ThreadRouteScreen", async () => {
  const { useOpenLinkedThread } = await import("../threads/useOpenLinkedThread");
  const { useOpenThreadInspector } = await import("../threads/thread-inspector-navigation");
  return {
    ThreadRouteScreen: ({ route: { params } }: { route: { params: Thread } }) => {
      const open = useOpenLinkedThread();
      const inspect = useOpenThreadInspector();
      const target = { environmentId: "local", threadId: "C" };
      return (
        <article data-id={params.threadId}>
          <button onClick={() => open(target)}>Link {params.threadId}</button>
          <button onClick={() => inspect(params, { type: "thread", ...target })}>
            Inspect {params.threadId}
          </button>
        </article>
      );
    },
  };
});

function Host() {
  const [params, setParams] = useState({ environmentId: "local", threadId: "A" });
  host.setParams.mockImplementation(setParams);
  return <SplitThreadRoute route={{ params }} />;
}

it.each([760, 840])("routes linked actions from the originating pane at %i px", (width) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  host.width = width;
  for (const [action, order] of [
    ["Link B", "AC"],
    ["Inspect A", "CB"],
  ] as const) {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const press = (name: string) =>
      act(() => {
        const button = [...container.querySelectorAll("button")].find(
          (b) => b.textContent === name || b.firstElementChild?.textContent === name,
        );
        expect(button, name).toBeDefined();
        button!.click();
      });
    act(() => root.render(<Host />));
    press("◫");
    press("B");
    press("Open in Right");
    press(action);
    expect(host.setParams).toHaveBeenLastCalledWith({
      environmentId: "local",
      threadId: "C",
      inspector: undefined,
      prompt: undefined,
    });
    expect(host.dispatch).not.toHaveBeenCalled();
    expect([...container.querySelectorAll("article")].map((n) => n.dataset.id).join("")).toBe(
      order,
    );
  }
});
