import type { Drop, Edge, Thread } from "./splitTree";

export type SidebarDragPhase = "move" | "drop" | "cancel";

export type SidebarDragEvent = {
  readonly phase: SidebarDragPhase;
  readonly thread: Thread;
  readonly title: string;
  readonly x: number;
  readonly y: number;
};

export type ActiveSidebarDrag = {
  readonly thread: Thread;
  readonly title: string;
  readonly x: number;
  readonly y: number;
};

export type SplitWorkspaceHandlers = {
  readonly onOpen: (thread: Thread, edge: Edge) => void;
  readonly onDrag: (event: SidebarDragEvent) => void;
};

export type SplitLocale = "en-GB" | "th";

export const MIN_DRAG_DISTANCE = 6;

export function isDragThresholdMet(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= MIN_DRAG_DISTANCE;
}

export function isPointInBounds(
  x: number,
  y: number,
  originX: number,
  originY: number,
  width: number,
  height: number,
): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    width > 0 &&
    height > 0 &&
    x >= originX &&
    x <= originX + width &&
    y >= originY &&
    y <= originY + height
  );
}

export function nextDragState(
  prev: { drop: Drop | null } | null,
  drop: Drop | null,
): { drop: Drop | null } {
  if (
    prev &&
    ((prev.drop === null && drop === null) ||
      (prev.drop !== null &&
        drop !== null &&
        prev.drop.target.environmentId === drop.target.environmentId &&
        prev.drop.target.threadId === drop.target.threadId &&
        prev.drop.edge === drop.edge))
  ) {
    return prev;
  }
  return { drop };
}

const handlerStack: SplitWorkspaceHandlers[] = [];
let activeDrag: ActiveSidebarDrag | null = null;
const availabilityListeners = new Set<() => void>();
const dragListeners = new Set<() => void>();

function currentHandlers(): SplitWorkspaceHandlers | null {
  return handlerStack.length > 0 ? handlerStack[handlerStack.length - 1]! : null;
}

function notifyAvailability() {
  for (const listener of availabilityListeners) listener();
}

function notifyDrag() {
  for (const listener of dragListeners) listener();
}

export function registerSplitWorkspace(handlers: SplitWorkspaceHandlers): () => void {
  const wasActive = handlerStack.length > 0;
  handlerStack.push(handlers);
  if (!wasActive) notifyAvailability();
  return () => {
    const index = handlerStack.lastIndexOf(handlers);
    if (index === -1) return;
    const wasTop = index === handlerStack.length - 1;
    handlerStack.splice(index, 1);
    if (wasTop && activeDrag !== null) {
      activeDrag = null;
      notifyDrag();
    }
    if (handlerStack.length === 0) {
      notifyAvailability();
    }
  };
}

export function isSplitWorkspaceActive(): boolean {
  return handlerStack.length > 0;
}

export function subscribeSplitWorkspace(listener: () => void): () => void {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}

export function openThreadInSplit(thread: Thread, edge: Edge): boolean {
  const target = currentHandlers();
  if (!target) return false;
  target.onOpen(thread, edge);
  return true;
}

export function dispatchSidebarThreadDrag(event: SidebarDragEvent): boolean {
  if (event.phase === "move") {
    activeDrag = {
      thread: event.thread,
      title: event.title,
      x: event.x,
      y: event.y,
    };
    notifyDrag();
  } else if (activeDrag !== null) {
    activeDrag = null;
    notifyDrag();
  }
  const target = currentHandlers();
  if (!target) return false;
  target.onDrag(event);
  return true;
}

export function getActiveSidebarDrag(): ActiveSidebarDrag | null {
  return activeDrag;
}

export function subscribeSidebarDrag(listener: () => void): () => void {
  dragListeners.add(listener);
  return () => {
    dragListeners.delete(listener);
  };
}

export const SPLIT_EDGE_ACTIONS: Record<Edge, string> = {
  left: "Open in Left",
  right: "Open in Right",
  top: "Open in Top",
  bottom: "Open in Bottom",
};

const SPLIT_COPY: Record<
  SplitLocale,
  {
    splitPane: string;
    edges: Record<Edge, string>;
    dragHandleLabel: (title: string) => string;
  }
> = {
  "en-GB": {
    splitPane: "Split pane",
    edges: SPLIT_EDGE_ACTIONS,
    dragHandleLabel: (title) => `Drag ${title} to split pane`,
  },
  th: {
    splitPane: "แบ่งหน้าต่าง",
    edges: {
      left: "เปิดทางซ้าย",
      right: "เปิดทางขวา",
      top: "เปิดด้านบน",
      bottom: "เปิดด้านล่าง",
    },
    dragHandleLabel: (title) => `ลาก ${title} เพื่อแบ่งหน้าต่าง`,
  },
};

export function resolveSplitLocale(raw?: string | null): SplitLocale {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "th" || value.startsWith("th-")) return "th";
  return "en-GB";
}

export function getSplitCopy(raw?: string | null) {
  return SPLIT_COPY[resolveSplitLocale(raw)];
}
