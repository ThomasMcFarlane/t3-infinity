import { RegistryContext, useAtomMount } from "@effect/atom-react";
import {
  createThreadVisitTracker,
  type ThreadVisitTrackerOptions,
} from "@t3tools/client-runtime/state/thread-visits";
import * as Atom from "effect/reactivity/Atom";
import { createContext, use, useLayoutEffect, useState, type ReactElement } from "react";

export type PaneHeaderControls = {
  readonly dragHandle: ReactElement;
  readonly onClose: () => void;
  readonly isFirstPane?: boolean;
};

export const PaneVisibleContext = createContext<boolean | null>(null);
export const PaneBottomGapContext = createContext<number>(0);
export const PaneBackActionContext = createContext<(() => void) | null>(null);
export const PaneHeaderControlsContext = createContext<PaneHeaderControls | null>(null);

export function createPaneVisits(options: ThreadVisitTrackerOptions) {
  const shared = createThreadVisitTracker(options);
  return function useThreadVisit(ref: Parameters<typeof shared>[0]) {
    const visible = use(PaneVisibleContext);
    const registry = use(RegistryContext);
    const [pane] = useState(() => {
      if (visible === null) return null;
      const viewingAtom = Atom.make(false);
      return { viewingAtom, tracker: createThreadVisitTracker({ ...options, viewingAtom }) };
    });
    // Atom disposal is deferred. Stop visits and pending timers at the fold commit,
    // even if a completion arrives before the next turn of the event loop.
    useLayoutEffect(() => {
      if (!pane || !visible) return;
      const release = registry.mount(pane.viewingAtom);
      registry.set(pane.viewingAtom, true);
      return () => {
        registry.set(pane.viewingAtom, false);
        release();
      };
    }, [pane, registry, visible]);
    useAtomMount((pane?.tracker ?? shared)(ref));
  };
}
