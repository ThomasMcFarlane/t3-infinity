import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import {
  getSplitCopy,
  isDragThresholdMet,
  isPointInBounds,
  nextDragState,
  registerSplitWorkspace,
} from "./mobileSplitBridge";
import {
  PaneBackActionContext,
  PaneBottomGapContext,
  PaneHeaderControlsContext,
  PaneVisibleContext,
} from "./paneVisits";
import {
  canFitTree,
  close,
  dragRatio,
  edgeAt,
  grip,
  keyOf,
  layoutTree,
  navigate,
  paneBottomGap,
  place,
  resize,
  same,
  threads,
  type Divider,
  type Drop,
  type Edge,
  type Thread,
  type Tree,
} from "./splitTree";
import { readSidebarLocale, subscribeSidebarLocale } from "./useSidebarList";

type Colors = { text: string; primary: string; background: string; card: string; border: string };
type Choice = Thread & { title: string };
type Props = {
  active: Thread;
  expanded: boolean;
  focused?: boolean;
  choices?: readonly Choice[];
  colors: Colors;
  sidebarToggle?: { accessibilityLabel: string; onPress: () => void } | null;
  onSelect: (thread: Thread) => void;
  onBack?: () => void;
  onMultiChange?: (multi: boolean) => void;
  renderThread: (
    thread: Thread,
    embedded: boolean,
    openThread: (target: Thread) => void,
  ) => ReactNode;
};

// PanResponder stores the cumulative touch history in the responder itself.
// Preserve it through preview/ratio updates and use the last committed callbacks.
function usePan(handlers: Parameters<typeof PanResponder.create>[0]) {
  const [pan] = useState(() => createPan(handlers));
  useLayoutEffect(() => {
    pan.update(handlers);
  });
  return pan.responder.panHandlers;
}

function createPan(handlers: Parameters<typeof PanResponder.create>[0]) {
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: (event, gesture) => handlers.onPanResponderGrant?.(event, gesture),
    onPanResponderMove: (event, gesture) => handlers.onPanResponderMove?.(event, gesture),
    onPanResponderRelease: (event, gesture) => handlers.onPanResponderRelease?.(event, gesture),
    onPanResponderTerminate: (event, gesture) => handlers.onPanResponderTerminate?.(event, gesture),
  });
  return {
    responder,
    update(next: typeof handlers) {
      handlers = next;
    },
  };
}

function Separator({
  line,
  color,
  accessibilityLabel,
  onResize,
}: {
  line: Divider;
  color: string;
  accessibilityLabel: string;
  onResize: (ratio: number) => void;
}) {
  // RN reports cumulative travel. Freeze the starting geometry for this gesture.
  const start = useRef(line);
  const panHandlers = usePan({
    onPanResponderGrant: () => {
      start.current = line;
    },
    onPanResponderMove: (_, { dx, dy }) => onResize(dragRatio(start.current, dx, dy)),
    onPanResponderRelease: (_, { dx, dy }) => onResize(dragRatio(start.current, dx, dy)),
  });
  const vertical = line.axis === "x";
  return (
    <View
      {...panHandlers}
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessible
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        const amount = nativeEvent.actionName === "increment" ? grip : -grip;
        onResize(dragRatio(line, amount, amount));
      }}
      hitSlop={vertical ? { left: 8, right: 8 } : { top: 8, bottom: 8 }}
      style={[styles.absolute, line.box, styles.centre]}
    >
      <View style={[vertical ? styles.vertical : styles.horizontal, { backgroundColor: color }]} />
    </View>
  );
}

type Drag = (source: Thread, x: number, y: number, release: boolean) => void;

function Handle({
  thread,
  color,
  accessibilityLabel,
  onStart,
  drag,
  cancel,
}: {
  thread: Thread;
  color: string;
  accessibilityLabel: string;
  onStart?: () => void;
  drag: Drag;
  cancel: () => void;
}) {
  const panHandlers = usePan({
    onPanResponderGrant: () => onStart?.(),
    onPanResponderMove: (_, g) => drag(thread, g.moveX, g.moveY, false),
    onPanResponderRelease: (_, g) => {
      if (isDragThresholdMet(g.dx, g.dy)) drag(thread, g.moveX, g.moveY, true);
      else cancel();
    },
    onPanResponderTerminate: cancel,
  });
  return (
    <View
      {...panHandlers}
      accessibilityLabel={accessibilityLabel}
      style={[styles.control, styles.centre]}
    >
      <Text style={{ color, fontSize: 22 }}>⠿</Text>
    </View>
  );
}

type SplitPaneProps = {
  thread: Thread;
  box: { left: number; top: number; width: number; height: number };
  selected: boolean;
  visiblePane: boolean;
  isFirstPane: boolean;
  edge: Edge | null;
  expanded: boolean;
  fits: boolean;
  multi: boolean;
  windowHeight: number;
  originY: number;
  insets: ReturnType<typeof useSafeAreaInsets>;
  colors: Colors;
  sidebarToggle: { accessibilityLabel: string; onPress: () => void } | null;
  splitCopy: ReturnType<typeof getSplitCopy>;
  onBack: (() => void) | null;
  onSelect: (thread: Thread) => void;
  onClosePane: (thread: Thread, selected: boolean) => void;
  onOpenThread: (source: Thread, target: Thread) => void;
  onDragStart: () => void;
  drag: Drag;
  cancel: () => void;
  renderThread: Props["renderThread"];
};

const SplitPane = memo(function SplitPane({
  thread,
  box,
  selected,
  visiblePane,
  isFirstPane,
  edge,
  expanded,
  fits,
  multi,
  windowHeight,
  originY,
  insets,
  colors,
  sidebarToggle,
  splitCopy,
  onBack,
  onSelect,
  onClosePane,
  onOpenThread,
  onDragStart,
  drag,
  cancel,
  renderThread,
}: SplitPaneProps) {
  const bottomGap = paneBottomGap(windowHeight, originY, box, expanded, fits);
  const paneInsets = useMemo(
    () => (expanded && fits && box.top > 0 ? { ...insets, top: 0 } : insets),
    [expanded, fits, box.top, insets],
  );
  const handleClose = useCallback(() => {
    onClosePane(thread, selected);
  }, [onClosePane, thread, selected]);
  const headerControls = useMemo(
    () =>
      expanded && multi
        ? {
            dragHandle: (
              <Handle
                thread={thread}
                color={colors.text}
                accessibilityLabel={splitCopy.dragPaneEdge}
                onStart={onDragStart}
                drag={drag}
                cancel={cancel}
              />
            ),
            onClose: handleClose,
            isFirstPane,
          }
        : null,
    [
      expanded,
      multi,
      thread,
      colors.text,
      splitCopy.dragPaneEdge,
      onDragStart,
      drag,
      cancel,
      handleClose,
      isFirstPane,
    ],
  );
  const iosPaneHeader = Platform.OS === "ios" && headerControls !== null;
  const contentInsets = useMemo(
    () => (iosPaneHeader ? { ...paneInsets, top: 0 } : paneInsets),
    [iosPaneHeader, paneInsets],
  );
  const openThread = useCallback(
    (target: Thread) => {
      // Accessibility actions can fire without a preceding touch to focus this pane.
      onOpenThread(thread, target);
    },
    [onOpenThread, thread],
  );
  const handleTouchStart = useCallback(() => {
    if (!selected) onSelect(thread);
  }, [selected, onSelect, thread]);

  return (
    <View
      accessibilityElementsHidden={!visiblePane}
      importantForAccessibility={visiblePane ? "auto" : "no-hide-descendants"}
      pointerEvents={visiblePane ? "auto" : "none"}
      style={[
        styles.absolute,
        expanded && fits ? box : StyleSheet.absoluteFill,
        !visiblePane && styles.hiddenPane,
        {
          backgroundColor: colors.background,
        },
      ]}
    >
      {iosPaneHeader && headerControls ? (
        <View
          style={[
            styles.iosHeader,
            {
              paddingTop: paneInsets.top,
              backgroundColor: colors.background,
              borderBottomColor: colors.border,
            },
          ]}
        >
          {headerControls.isFirstPane && sidebarToggle ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={sidebarToggle.accessibilityLabel}
              onPress={sidebarToggle.onPress}
              style={[styles.control, styles.centre]}
            >
              <Text style={{ color: colors.text, fontSize: 16 }}>◫</Text>
            </Pressable>
          ) : null}
          {headerControls.dragHandle}
          <View style={styles.spacer} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={splitCopy.closePane}
            onPress={headerControls.onClose}
            style={[styles.control, styles.centre]}
          >
            <Text style={{ color: colors.text, fontSize: 20 }}>×</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.flex} onTouchStart={handleTouchStart}>
        <SafeAreaInsetsContext.Provider value={contentInsets}>
          <PaneVisibleContext value={visiblePane}>
            <PaneBottomGapContext value={bottomGap}>
              <PaneBackActionContext value={onBack}>
                <PaneHeaderControlsContext value={iosPaneHeader ? null : headerControls}>
                  {renderThread(thread, multi, openThread)}
                </PaneHeaderControlsContext>
              </PaneBackActionContext>
            </PaneBottomGapContext>
          </PaneVisibleContext>
        </SafeAreaInsetsContext.Provider>
      </View>
      {expanded && multi ? (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              borderWidth: selected ? 1 : StyleSheet.hairlineWidth,
              borderColor: colors.border,
              opacity: selected ? 1 : 0.4,
            },
          ]}
        />
      ) : null}
      {edge && (
        <View
          pointerEvents="none"
          style={[
            styles.absolute,
            styles[edge],
            styles.centre,
            { borderWidth: 1, borderColor: colors.border },
          ]}
        >
          <View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.text, opacity: 0.1 },
            ]}
          />
          <Text
            style={[styles.preview, { backgroundColor: colors.card, color: colors.text }]}
          >
            {splitCopy.edges[edge]}
          </Text>
        </View>
      )}
    </View>
  );
});

export function MobileSplitWorkspace({
  active,
  expanded,
  focused = true,
  colors,
  sidebarToggle = null,
  renderThread,
  onSelect,
  onBack,
  onMultiChange,
}: Props) {
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const sidebarLocale = useSyncExternalStore(
    subscribeSidebarLocale,
    readSidebarLocale,
    readSidebarLocale,
  );
  const splitCopy = useMemo(() => getSplitCopy(sidebarLocale), [sidebarLocale]);
  const [state, setState] = useState<{ tree: Tree; current: Thread }>({
    tree: active,
    current: active,
  });
  const [dragging, setDragging] = useState<{ drop: Drop | null } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [originState, setOriginState] = useState({ x: 0, y: 0 });
  const root = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, y: 0 });
  const tree = same(state.current, active)
    ? state.tree
    : navigate(state.tree, state.current, active);
  if (!same(state.current, active)) {
    setState({ tree, current: active });
    setDragging(null);
  }
  if ((!expanded || !focused) && dragging) {
    setDragging(null);
  }

  // Keep the same keyed preview routes mounted across folds, including inactive drafts.
  // A vertical stack needs room for each pane header, composer and a transcript line.
  // If the viewport cannot provide that, show the active pane while retaining the tree state.
  const { panes, dividers } = useMemo(
    () => layoutTree(tree, { left: 0, top: 0, ...size }),
    [tree, size],
  );
  const fits = useMemo(
    () =>
      !expanded ||
      size.width <= 0 ||
      size.height <= 0 ||
      canFitTree(tree, { left: 0, top: 0, ...size }),
    [expanded, size, tree],
  );
  const display = useMemo(
    () => (fits ? { panes, dividers } : layoutTree(state.current, { left: 0, top: 0, ...size })),
    [fits, panes, dividers, state.current, size],
  );
  const multi = panes.length > 1;
  const cancel = useCallback(() => {
    setDragging((prev) => (prev === null ? prev : null));
  }, []);
  const latestRef = useRef({ tree, active, onSelect, size, display });
  useLayoutEffect(() => {
    latestRef.current = { tree, active, onSelect, size, display };
  });
  const commit = useCallback((next: Tree, selected: Thread) => {
    setState({ tree: next, current: selected });
    if (!same(selected, latestRef.current.active)) latestRef.current.onSelect(selected);
  }, []);
  const measureOrigin = useCallback(() => {
    root.current?.measure((_x, _y, _w, _h, x, y) => {
      if (Number.isFinite(x) && Number.isFinite(y)) {
        origin.current = { x, y };
        setOriginState((prev) => (prev.x === x && prev.y === y ? prev : { x, y }));
      }
    });
  }, []);
  const drag: Drag = useCallback(
    (source, x, y, release) => {
      const { size: currentSize, display: currentDisplay, tree: currentTree } = latestRef.current;
      let drop: Drop | null = null;
      if (
        isPointInBounds(
          x,
          y,
          origin.current.x,
          origin.current.y,
          currentSize.width,
          currentSize.height,
        )
      ) {
        for (const { thread, box } of currentDisplay.panes) {
          if (same(source, thread)) continue;
          const edge = edgeAt(box, x - origin.current.x, y - origin.current.y);
          if (edge) {
            drop = { target: thread, edge };
            break;
          }
        }
      }
      if (release) {
        cancel();
        if (drop) commit(place(currentTree, source, drop.target, drop.edge), source);
      } else setDragging((prev) => nextDragState(prev, drop));
    },
    [cancel, commit],
  );

  const handleClosePane = useCallback(
    (thread: Thread, selected: boolean) => {
      const { tree: currentTree, active: currentActive } = latestRef.current;
      const next = close(currentTree, thread);
      commit(next, selected ? threads(next)[0]! : currentActive);
    },
    [commit],
  );

  const handleOpenThread = useCallback(
    (source: Thread, target: Thread) => {
      commit(navigate(latestRef.current.tree, source, target), target);
    },
    [commit],
  );

  useEffect(() => {
    onMultiChange?.(multi);
  }, [multi, onMultiChange]);

  const bridgeRef = useRef({
    onOpen: (source: Thread, edge: Edge) => {
      commit(place(tree, source, active, edge), source);
    },
    onDrag: (event: { phase: "move" | "drop" | "cancel"; thread: Thread; x: number; y: number }) => {
      if (event.phase === "cancel") {
        cancel();
        return;
      }
      if (event.phase === "move" && !dragging) {
        measureOrigin();
      }
      drag(event.thread, event.x, event.y, event.phase === "drop");
    },
  });
  useLayoutEffect(() => {
    bridgeRef.current = {
      onOpen: (source, edge) => {
        commit(place(tree, source, active, edge), source);
      },
      onDrag: (event) => {
        if (event.phase === "cancel") {
          cancel();
          return;
        }
        if (event.phase === "move" && !dragging) {
          measureOrigin();
        }
        drag(event.thread, event.x, event.y, event.phase === "drop");
      },
    };
  });

  useEffect(() => {
    if (!expanded || !focused) return;
    measureOrigin();
    return registerSplitWorkspace({
      onOpen: (source, edge) => bridgeRef.current.onOpen(source, edge),
      onDrag: (event) => bridgeRef.current.onDrag(event),
    });
  }, [expanded, focused, measureOrigin]);

  const handleLayout = useCallback(
    ({ nativeEvent: { layout } }: { nativeEvent: { layout: { width: number; height: number } } }) => {
      setSize((prev) =>
        prev.width === layout.width && prev.height === layout.height
          ? prev
          : { width: layout.width, height: layout.height },
      );
      if (expanded) measureOrigin();
      cancel();
    },
    [expanded, measureOrigin, cancel],
  );

  const firstVisibleIndex = useMemo(
    () =>
      Math.max(
        0,
        panes.findIndex(({ thread }) =>
          expanded ? fits || same(thread, active) : same(thread, active),
        ),
      ),
    [panes, expanded, fits, active],
  );

  const rootStyle = useMemo(
    () => [styles.flex, { backgroundColor: colors.background }],
    [colors.background],
  );

  return (
    <View
      ref={root}
      collapsable={false}
      testID="mobile-split-workspace"
      style={rootStyle}
      onLayout={handleLayout}
    >
      {panes.map(({ thread, box }, index) => {
        const selected = same(thread, active);
        const visiblePane = expanded ? fits || selected : selected;
        const edge =
          dragging?.drop && same(dragging.drop.target, thread) ? dragging.drop.edge : null;
        return (
          <SplitPane
            key={keyOf(thread)}
            thread={thread}
            box={box}
            selected={selected}
            visiblePane={visiblePane}
            isFirstPane={index === firstVisibleIndex}
            edge={edge}
            expanded={expanded}
            fits={fits}
            multi={multi}
            windowHeight={windowHeight}
            originY={originState.y}
            insets={insets}
            colors={colors}
            sidebarToggle={sidebarToggle}
            splitCopy={splitCopy}
            onBack={onBack ?? null}
            onSelect={onSelect}
            onClosePane={handleClosePane}
            onOpenThread={handleOpenThread}
            onDragStart={measureOrigin}
            drag={drag}
            cancel={cancel}
            renderThread={renderThread}
          />
        );
      })}
      {expanded &&
        fits &&
        dividers.map((line) => (
          <Separator
            key={line.path.join("/")}
            line={line}
            color={colors.border}
            accessibilityLabel={splitCopy.resizePanes}
            onResize={(ratio) =>
              setState((s) => ({ ...s, tree: resize(s.tree, line.path, ratio) }))
            }
          />
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" },
  absolute: { position: "absolute", overflow: "hidden" },
  hiddenPane: { display: "none" },
  iosHeader: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: grip,
    minWidth: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  spacer: { flex: 1, minWidth: 0 },
  centre: { alignItems: "center", justifyContent: "center" },
  control: { width: grip, height: grip, flexShrink: 1 },
  vertical: { width: 3, height: grip, borderRadius: 2 },
  horizontal: { height: 3, width: grip, borderRadius: 2 },
  preview: { padding: 8, borderRadius: 8, fontWeight: "600", textAlign: "center" },
  left: { top: 0, bottom: 0, left: 0, width: "50%" },
  right: { top: 0, bottom: 0, right: 0, width: "50%" },
  top: { top: 0, left: 0, right: 0, height: "50%" },
  bottom: { bottom: 0, left: 0, right: 0, height: "50%" },
});
