import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { deriveLayout } from "../../lib/layout";
import { MobileSplitWorkspace } from "./MobileSplitWorkspace";
import type { Thread } from "./splitTree";

vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
    style,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    style?: unknown;
  }) => (
    <div
      aria-label={accessibilityLabel}
      hidden={Object.assign({}, ...[style].flat()).display === "none"}
    >
      {children}
    </div>
  ),
  Text: ({ children, style }: { children: ReactNode; style?: unknown }) => (
    <span data-color={Object.assign({}, ...[style].flat()).color}>{children}</span>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <section>{children}</section>,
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
}));

const threads = [
  { environmentId: "a", threadId: "same", title: "First" },
  { environmentId: "b", threadId: "same", title: "Second" },
];
const first = threads[0]!;
function Editor({ id }: { id: string }) {
  const [dirty, setDirty] = useState(false);
  return <textarea aria-label={id} data-dirty={dirty} onInput={() => setDirty(true)} />;
}

function Screen({ width }: { width: number }) {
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
      renderThread={(thread) => <Editor id={thread.environmentId} />}
    />
  );
}

it.each(["Left", "Right", "Top", "Bottom"])(
  "Open in %s, focus, fold, restore and close",
  (edge) => {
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
    render(390);
    expect(feeds()).toEqual(["a"]);
    expect(container.querySelector("button")).toBeNull();
    render(840);
    press("Split thread");
    press("Second");
    const action = [...container.querySelectorAll("span")].find(
      (t) => t.textContent === `Open in ${edge}`,
    );
    // React Navigation light primary on white is only 4.017:1. Use the card foreground.
    expect(action?.dataset.color).toBe("#1c1c1e");
    press(`Open in ${edge}`);
    const order = ["Left", "Top"].includes(edge) ? ["b", "a"] : ["a", "b"];
    expect(feeds()).toEqual(order);
    expect(container.querySelector('[aria-label="Resize panes"]')).not.toBeNull();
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
    press("Select First");
    expect(container.querySelector('textarea[aria-label="b"]')).toBe(before);
    render(390);
    expect(feeds()).toEqual(["a"]);
    expect(feed("a")).toBe(focused);
    expect(focused.dataset.dirty).toBe("true");
    expect([focused.value, focused.scrollTop]).toEqual(["local edit", 64]);
    focused.value = "compact edit";
    focused.scrollTop = 72;
    render(960);
    expect(feed("a")).toBe(focused);
    expect(focused.dataset.dirty).toBe("true");
    expect([focused.value, focused.scrollTop]).toEqual(["compact edit", 72]);
    expect(feed("b")).toBe(before);
    expect([before.value, before.scrollTop]).toEqual(["inactive draft", 31]);
    expect(feeds()).toEqual(order);
    press("Close pane");
    expect(feeds()).toEqual(order.slice(1));
    expect(container.querySelector('[aria-label="Resize panes"]')).toBeNull();
  },
);
