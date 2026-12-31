import type { Edge, Thread } from "./splitTree";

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

let activeHandlers: SplitWorkspaceHandlers | null = null;
let activeDrag: ActiveSidebarDrag | null = null;
const availabilityListeners = new Set<() => void>();
const dragListeners = new Set<() => void>();

function notifyAvailability() {
  for (const listener of availabilityListeners) listener();
}

function notifyDrag() {
  for (const listener of dragListeners) listener();
}

export function registerSplitWorkspace(handlers: SplitWorkspaceHandlers): () => void {
  const wasActive = activeHandlers !== null;
  activeHandlers = handlers;
  if (!wasActive) notifyAvailability();
  return () => {
    if (activeHandlers !== handlers) return;
    activeHandlers = null;
    if (activeDrag !== null) {
      activeDrag = null;
      notifyDrag();
    }
    notifyAvailability();
  };
}

export function isSplitWorkspaceActive(): boolean {
  return activeHandlers !== null;
}

export function subscribeSplitWorkspace(listener: () => void): () => void {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}

export function openThreadInSplit(thread: Thread, edge: Edge): boolean {
  if (!activeHandlers) return false;
  activeHandlers.onOpen(thread, edge);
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
  if (!activeHandlers) return false;
  activeHandlers.onDrag(event);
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
