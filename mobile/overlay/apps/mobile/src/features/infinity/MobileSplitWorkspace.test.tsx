import { createContext, use, type ReactNode } from "react";
import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { deriveLayout } from "../../lib/layout";
import {
  dispatchSidebarThreadDrag,
  isSplitWorkspaceActive,
  openThreadInSplit,
} from "./mobileSplitBridge";
import { MobileSplitWorkspace } from "./MobileSplitWorkspace";
import { PaneBackActionContext, PaneHeaderControlsContext } from "./paneVisits";
import type { Edge, Thread } from "./splitTree";

vi.mock("react-native-safe-area-context", () => {
  const ctx = { top: 24, bottom: 0, left: 0, right: 0 };
  const Context = createContext(ctx);
  return {
    SafeAreaInsetsContext: Context,
    useSafeAreaInsets: () => use(Context),
  };
});
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: ({
    children,
    accessibilityLabel,
    onLayout,
    style,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
    style?: unknown;
  }) => (
    <div
      aria-label={accessibilityLabel}
      hidden={Object.assign({}, ...[style].flat()).display === "none"}
      data-on-layout={onLayout ? "true" : undefined}
    >
      {children}
    </div>
  ),
  Text: ({ children, style }: { children: ReactNode; style?: unknown }) => (
    <span data-color={Object.assign({}, ...[style].flat()).color}>{children}</span>
  ),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  StyleSheet: { create: (styles: object) => styles, absoluteFill: {}, hairlineWidth: 1 },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  useWindowDimensions: () => ({ width: 840, height: 900 }),
}));
vi.mock("./useSidebarList", () => ({
  readSidebarLocale: () => "en-GB",
  subscribeSidebarLocale: () => () => {},
}));

const threads = [
  { environmentId: "a", threadId: "same", title: "First" },
  { environmentId: "b", threadId: "same", title: "Second" },
];
const first = threads[0]!;
const second = threads[1]!;

function Editor({ id }: { id: string }) {
  const [dirty, setDirty] = useState(false);
  const onBack = use(PaneBackActionContext);
  const headerControls = use(PaneHeaderControlsContext);
  return (
    <div>
      {headerControls && (
        <header data-testid={`pane-header-${id}`}>
          {headerControls.dragHandle}
          <button aria-label={`Close pane ${id}`} onClick={headerControls.onClose}>
            ×
          </button>
        </header>
      )}
      {onBack && (
        <button aria-label={`Pane back ${id}`} onClick={onBack}>
          Back
        </button>
      )}
      <textarea aria-label={id} data-dirty={dirty} onInput={() => setDirty(true)} />
    </div>
  );
}

function Screen({ width, onBack }: { width: number; onBack?: () => void }) {
  const [active, select] = useState<Thread>(first);
  return (
    <MobileSplitWorkspace
      choices={threads}
      expanded={deriveLayout({ width, height: 900 }).usesSplitView}
      colors={{
        primary: "#007aff",
        card: "#ffffff",
        text: "#1c1c1e",
        border: "gray",
        background: "white",
      }}
      active={active}
      onSelect={select}
      onBack={onBack}
      renderThread={(thread) => <Editor id={thread.environmentId} />}
    />
  );
}

it.each([
  ["Left", "left"],
  ["Right", "right"],
  ["Top", "top"],
  ["Bottom", "bottom"],
] as [string, Edge][])(
  "Open in %s via sidebar bridge, focus, fold, restore and close back to clean single-pane",
  (label, edge) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (width: number) => act(() => root.render(<Screen width={width} />));
    const feeds = () =>
      [...container.querySelectorAll("textarea")]
        .filter((t) => !t.closest("[hidden]"))
        .map((t) => t.ariaLabel);
    const press = (name: string) =>
      act(() => {
        const button = [...container.querySelectorAll("button")].find(
          (b) => b.ariaLabel === name || b.firstElementChild?.textContent === name,
        );
        expect(button, name).toBeDefined();
        button!.click();
      });

    // Compact mode: no split registration, no extra chrome.
    render(390);
    expect(isSplitWorkspaceActive()).toBe(false);
    expect(feeds()).toEqual(["a"]);
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).not.toContain("◫");
    expect(container.querySelector('[aria-label="Split thread"]')).toBeNull();

    // Expanded single-pane mode: registered with bridge, ZERO extra pane header bar, ZERO picker/◫.
    render(840);
    expect(isSplitWorkspaceActive()).toBe(true);
    expect(container.textContent).not.toContain("◫");
    expect(container.querySelector('[aria-label="Split thread"]')).toBeNull();
    expect(container.querySelector('[aria-label="Close pane"]')).toBeNull();
    expect(container.querySelector('[aria-label="Select First"]')).toBeNull();
    expect(container.querySelector('[aria-label="Drag thread to a pane edge"]')).toBeNull();

    // Split from left sidebar bridge action ("Open in Left/Right/Top/Bottom").
    act(() => {
      expect(openThreadInSplit(second, edge)).toBe(true);
    });
    const order = ["Left", "Top"].includes(label) ? ["b", "a"] : ["a", "b"];
    expect(feeds()).toEqual(order);
    expect(container.querySelector('[aria-label="Resize panes"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Close pane a"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Close pane b"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Drag thread to a pane edge"]')).not.toBeNull();
    // No extra black bar / duplicate Select button wrapper above the thread header.
    expect(container.querySelector('[aria-label="Select First"]')).toBeNull();
    expect(container.querySelector('[aria-label="Select Second"]')).toBeNull();

    const feed = (id: string) =>
      container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${id}"]`)!;
    const before = feed("b");
    before.value = "inactive draft";
    before.scrollTop = 31;
    const focused = feed("a");
    focused.value = "local edit";
    act(() => {
      focused.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(focused.dataset.dirty).toBe("true");
    focused.scrollTop = 64;
    expect(container.querySelector('textarea[aria-label="b"]')).toBe(before);

    // Fold to compact: keeps tree state and drafts, shows only active pane with zero split chrome.
    render(390);
    expect(isSplitWorkspaceActive()).toBe(false);
    expect(feeds()).toEqual(["a"]);
    expect(feed("a")).toBe(focused);
    expect(focused.dataset.dirty).toBe("true");
    expect([focused.value, focused.scrollTop]).toEqual(["local edit", 64]);
    focused.value = "compact edit";
    focused.scrollTop = 72;

    // Unfold: restores both panes with intact state.
    render(960);
    expect(isSplitWorkspaceActive()).toBe(true);
    expect(feed("a")).toBe(focused);
    expect(focused.dataset.dirty).toBe("true");
    expect([focused.value, focused.scrollTop]).toEqual(["compact edit", 72]);
    expect(feed("b")).toBe(before);
    expect([before.value, before.scrollTop]).toEqual(["inactive draft", 31]);
    expect(feeds()).toEqual(order);

    // Closing back to 1 pane removes pane header controls and resize handle cleanly.
    press(`Close pane ${order[0]}`);
    expect(feeds()).toEqual(order.slice(1));
    expect(container.querySelector('[aria-label="Resize panes"]')).toBeNull();
    expect(container.querySelector('[aria-label="Close pane a"]')).toBeNull();
    expect(container.querySelector('[aria-label="Close pane b"]')).toBeNull();
    expect(container.querySelector('[aria-label="Drag thread to a pane edge"]')).toBeNull();
  },
);

it("cancels sidebar drag cleanly and provides host back action to panes when folded", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const onBack = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const press = (name: string) =>
    act(() => {
      const button = [...container.querySelectorAll("button")].find(
        (b) => b.ariaLabel === name || b.firstElementChild?.textContent === name,
      );
      expect(button, name).toBeDefined();
      button!.click();
    });

  act(() => root.render(<Screen width={840} onBack={onBack} />));
  // Cancel drag should keep single-pane mode untouched.
  act(() => {
    expect(
      dispatchSidebarThreadDrag({
        phase: "move",
        thread: second,
        title: "Second",
        x: 500,
        y: 200,
      }),
    ).toBe(true);
    dispatchSidebarThreadDrag({
      phase: "cancel",
      thread: second,
      title: "Second",
      x: 0,
      y: 0,
    });
  });
  expect(container.querySelector('[aria-label="Resize panes"]')).toBeNull();

  // Split and then fold: no duplicate "Back to threads" row, and pane back action invokes host onBack.
  act(() => {
    openThreadInSplit(second, "right");
  });
  act(() => root.render(<Screen width={390} onBack={onBack} />));
  expect(container.querySelector('button[aria-label="Back to threads"]')).toBeNull();
  expect(container.querySelector('button[aria-label="Split thread"]')).toBeNull();
  press("Pane back a");
  expect(onBack).toHaveBeenCalledTimes(1);
});
