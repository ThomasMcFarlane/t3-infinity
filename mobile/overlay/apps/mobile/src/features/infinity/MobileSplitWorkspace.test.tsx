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
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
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
function Screen({ width }: { width: number }) {
  const [active, select] = useState<Thread>(first);
  return (
    <MobileSplitWorkspace
      choices={threads}
      expanded={deriveLayout({ width, height: 900 }).usesSplitView}
      colors={{
        primary: "blue",
        card: "white",
        text: "black",
        border: "gray",
        background: "white",
      }}
      active={active}
      onSelect={select}
      renderThread={(thread) => <textarea aria-label={thread.environmentId} />}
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
    const feeds = () => [...container.querySelectorAll("textarea")].map((t) => t.ariaLabel);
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
    press(`Open in ${edge}`);
    const order = ["Left", "Top"].includes(edge) ? ["b", "a"] : ["a", "b"];
    expect(feeds()).toEqual(order);
    expect(container.querySelector('[aria-label="Resize panes"]')).not.toBeNull();
    const before = container.querySelector('textarea[aria-label="b"]');
    press("Select First");
    expect(container.querySelector('textarea[aria-label="b"]')).toBe(before);
    render(390);
    expect(feeds()).toEqual(["a"]);
    render(960);
    expect(feeds()).toEqual(order);
    press("Close pane");
    expect(feeds()).toEqual(order.slice(1));
    expect(container.querySelector('[aria-label="Resize panes"]')).toBeNull();
  },
);
