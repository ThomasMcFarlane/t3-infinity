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
  return function useThreadVisit(
    ref: Parameters<typeof shared>[0],
    screenViewingAtom?: ThreadVisitTrackerOptions["viewingAtom"],
  ) {
    const visible = use(PaneVisibleContext);
    const registry = use(RegistryContext);
    const [pane] = useState(() => {
      const baseViewingAtom =
        options.viewingAtom && screenViewingAtom
          ? Atom.make((get) => get(options.viewingAtom!) && get(screenViewingAtom)).pipe(
              Atom.withLabel("mobile:combined-thread-viewed"),
            )
          : (screenViewingAtom ?? options.viewingAtom);
      if (visible === null) {
        if (screenViewingAtom === undefined) return null;
        return {
          paneVisibleAtom: null,
          tracker: createThreadVisitTracker({ ...options, viewingAtom: baseViewingAtom }),
        };
      }
      const paneVisibleAtom = Atom.make(false);
      const viewingAtom = baseViewingAtom
        ? Atom.make((get) => get(paneVisibleAtom) && get(baseViewingAtom)).pipe(
            Atom.withLabel("mobile:pane-thread-viewed"),
          )
        : paneVisibleAtom;
      return {
        paneVisibleAtom,
        tracker: createThreadVisitTracker({ ...options, viewingAtom }),
      };
    });
    // Atom disposal is deferred. Stop visits and pending timers at the fold commit,
    // even if a completion arrives before the next turn of the event loop.
    useLayoutEffect(() => {
      const paneVisibleAtom = pane?.paneVisibleAtom ?? null;
      if (!paneVisibleAtom || !visible) return;
      const release = registry.mount(paneVisibleAtom);
      registry.set(paneVisibleAtom, true);
      return () => {
        registry.set(paneVisibleAtom, false);
        release();
      };
    }, [pane, registry, visible]);
    useAtomMount((pane?.tracker ?? shared)(ref));
  };
}
