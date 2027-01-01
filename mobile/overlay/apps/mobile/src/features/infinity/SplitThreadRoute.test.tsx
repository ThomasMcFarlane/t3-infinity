import { createContext, use, act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { deriveFileInspectorPaneLayout, deriveLayout } from "../../lib/layout";
import { openThreadInSplit } from "./mobileSplitBridge";
import { SplitThreadRoute } from "./SplitThreadRoute";
import type { Thread } from "./splitTree";

const host = vi.hoisted(() => ({
  width: 840,
  focused: true,
  backListeners: [] as (() => boolean)[],
  setParams: vi.fn<(thread: Thread) => void>(),
  dispatch: vi.fn(),
  navigate: vi.fn(),
  goBack: vi.fn(),
  canGoBack: () => true,
  getState: () => ({
    index: 1,
    routes: [
      { name: "Home" },
      { name: "Thread", params: { environmentId: "local", threadId: "A" } },
    ],
  }),
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: {
    push: (name: string, params: object) => ({ type: "PUSH", payload: { name, params } }),
    popTo: vi.fn(),
    replace: (name: string) => ({ type: "REPLACE", payload: { name } }),
  },
  useNavigation: () => host,
  useIsFocused: () => host.focused,
  useRoute: () => ({ name: "Thread", params: { environmentId: "local", threadId: "B" } }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    if (host.focused) effect();
  },
}));
vi.mock("react-native", () => ({
  View: ({ children, style }: { children?: ReactNode; style?: unknown }) => (
    <div data-padding-top={Object.assign({}, ...[style].flat()).paddingTop}>{children}</div>
  ),
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  Pressable: ({
    onPress,
    children,
    accessibilityLabel,
  }: {
    onPress: () => void;
    children: ReactNode;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  StyleSheet: { create: (s: object) => s, absoluteFill: {}, hairlineWidth: 1 },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  useWindowDimensions: () => ({ width: host.width, height: 900 }),
  Keyboard: { isVisible: () => false, dismiss: vi.fn() },
  BackHandler: {
    addEventListener: (_event: string, listener: () => boolean) => {
      host.backListeners.push(listener);
      return {
        remove: () => {
          const idx = host.backListeners.indexOf(listener);
          if (idx >= 0) host.backListeners.splice(idx, 1);
        },
      };
    },
  },
  Platform: { OS: process.env.T3_MOBILE_TEST_PLATFORM ?? "android" },
}));
vi.mock("react-native-safe-area-context", () => {
  const Context = createContext({ top: 24, bottom: 0, left: 0, right: 0 });
  return {
    SafeAreaInsetsContext: Context,
    useSafeAreaInsets: () => use(Context),
  };
});
vi.mock("../layout/useSidebarToggle", () => ({
  useSidebarToggle: () => null,
}));
vi.mock("./useSidebarList", () => ({
  readSidebarLocale: () => "en-GB",
  subscribeSidebarLocale: () => () => {},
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
    environmentId,
    threadId,
  }: Thread & { children: (route: { params: Thread }) => ReactNode }) =>
    children({ params: { environmentId, threadId } }),
}));
vi.mock("../threads/ThreadRouteScreen", async () => {
  const { useOpenLinkedThread, useOpenLinkedThreadRead } =
    await import("../threads/useOpenLinkedThread");
  const { useOpenLocalPreview } = await import("../browser/useOpenLocalPreview");
  const { useOpenThreadInspector } = await import("../threads/thread-inspector-navigation");
  const { useWorkspaceBackNavigation } =
    await import("../layout/workspace/useAndroidWorkspaceNavigation");
  return {
    ThreadRouteScreen: ({
      route: { params },
      inspectorPresentation,
    }: {
      route: { params: Thread };
      inspectorPresentation?: {
        onBack?: () => void;
        onMaximize?: () => void;
        onClose?: () => void;
      };
    }) => {
      const open = useOpenLinkedThread();
      const read = useOpenLinkedThreadRead();
      const preview = useOpenLocalPreview();
      const inspect = useOpenThreadInspector();
      const workspaceGoBack = useWorkspaceBackNavigation();
      const onBack = inspectorPresentation ? inspectorPresentation.onBack : workspaceGoBack;
      const target = { environmentId: "local", threadId: "C" };
      return (
        <article data-id={params.threadId}>
          {onBack ? <button onClick={onBack}>Back {params.threadId}</button> : null}
          <button
            onClick={() =>
              read(
                { environmentId: EnvironmentId.make("remote"), threadId: ThreadId.make("sub:1") },
                { viaEnvironmentId: EnvironmentId.make("local"), label: "Linked VM" },
                "Remote task",
              )
            }
          >
            Read {params.threadId}
          </button>
          <button onClick={() => preview(params, "http://localhost:3000/")}>
            Preview {params.threadId}
          </button>
          <button
            onClick={() => {
              if (!inspect(params, { type: "device", ...params })) {
                host.navigate("ThreadDevicePreview", params);
              }
            }}
          >
            Device {params.threadId}
          </button>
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

function setup(width: number) {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.width = width;
  const container = document.createElement("div");
  const root = createRoot(container);
  const press = (name: string) =>
    act(() => {
      const button = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === name || b.firstElementChild?.textContent === name,
      );
      expect(button, name).toBeDefined();
      button!.click();
    });
  act(() => root.render(<Host />));
  // Single-pane mode renders no ◫ button and zero extra top safe-area padding.
  expect(container.textContent).not.toContain("◫");
  expect((container.firstElementChild as HTMLElement)?.dataset.paddingTop).toBe("0");
  // Split via the sidebar bridge.
  act(() => {
    expect(openThreadInSplit({ environmentId: "local", threadId: "B" }, "right")).toBe(true);
  });
  // No double top safe-area inset applied by SplitThreadRoute (headers handle their own insets).
  expect((container.firstElementChild as HTMLElement)?.dataset.paddingTop).toBe("0");
  return {
    container,
    press,
    rerender: (nextWidth: number) => {
      host.width = nextWidth;
      act(() => root.render(<Host />));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it.each([760, 840])("routes linked actions from the originating pane at %i px", (width) => {
  for (const [action, order] of [
    ["Link B", "AC"],
    ["Inspect A", "CB"],
  ] as const) {
    using screen = setup(width);
    const { container, press } = screen;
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

it.each([760, 840])("opens read-only links and previews on the host stack at %i px", (width) => {
  using screen = setup(width);
  host.setParams.mockClear();
  screen.press("Read B");
  expect(host.dispatch).toHaveBeenCalledWith({
    type: "PUSH",
    payload: {
      name: "LinkedThread",
      params: {
        environmentId: "remote",
        threadId: "sub:1",
        viaEnvironmentId: "local",
        label: "Linked VM",
        title: "Remote task",
      },
    },
  });
  screen.press("Device B");
  expect(host.navigate).toHaveBeenCalledWith("ThreadDevicePreview", {
    environmentId: "local",
    threadId: "B",
  });
  screen.press("Preview B");
  expect(host.navigate).toHaveBeenCalledWith("ThreadLocalPreview", {
    environmentId: "local",
    url: "http://localhost:3000/",
  });
  expect(host.dispatch).toHaveBeenCalledTimes(1);
  expect(host.setParams).not.toHaveBeenCalled();
});

it("handles Android back on the host stack when split and when folded", () => {
  host.backListeners.length = 0;
  host.focused = true;
  using screen = setup(840);
  expect(host.backListeners.length).toBeGreaterThan(0);
  const handled = host.backListeners.at(-1)!();
  expect(handled).toBe(true);
  expect(host.goBack).toHaveBeenCalledTimes(1);
  // Folding re-renders at compact width without a duplicate header row;
  // both hardware back and the embedded pane's back action call host.goBack.
  host.goBack.mockClear();
  screen.rerender(390);
  expect(screen.container.querySelector('button[aria-label="Back to threads"]')).toBeNull();
  expect(host.backListeners.at(-1)!()).toBe(true);
  expect(host.goBack).toHaveBeenCalledTimes(1);
  host.goBack.mockClear();
  screen.press("Back A");
  expect(host.goBack).toHaveBeenCalledTimes(1);
});
