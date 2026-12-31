import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  getSplitCopy,
  isDragThresholdMet,
  isPointInBounds,
  nextDragState,
  registerSplitWorkspace,
} from "./mobileSplitBridge";
import { PaneBackActionContext, PaneBottomGapContext, PaneVisibleContext } from "./paneVisits";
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
  choices: readonly Choice[];
  colors: Colors;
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
  onResize,
}: {
  line: Divider;
  color: string;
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
      accessibilityLabel="Resize panes"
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

function Control({
  label,
  text,
  color,
  press,
}: {
  label: string;
  text: string;
  color: string;
  press: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={press}
      style={[styles.control, styles.centre]}
    >
      <Text style={{ color, fontSize: 20 }}>{text}</Text>
    </Pressable>
  );
}

type Drag = (source: Thread, x: number, y: number, release: boolean) => void;

function Handle({
  thread,
  color,
  onStart,
  drag,
  cancel,
}: {
  thread: Thread;
  color: string;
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
      accessibilityLabel="Drag thread to a pane edge"
      style={[styles.control, styles.centre]}
    >
      <Text style={{ color, fontSize: 22 }}>⠿</Text>
    </View>
  );
}

export function MobileSplitWorkspace({
  active,
  expanded,
  focused = true,
  colors,
  choices,
  renderThread,
  onSelect,
  onBack,
  onMultiChange,
}: Props) {
  const { height: windowHeight } = useWindowDimensions();
  const sidebarLocale = useSyncExternalStore(
    subscribeSidebarLocale,
    readSidebarLocale,
    readSidebarLocale,
  );
  const splitCopy = getSplitCopy(sidebarLocale);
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
  const { panes, dividers } = layoutTree(tree, { left: 0, top: 0, ...size });
  const fits =
    !expanded ||
    size.width <= 0 ||
    size.height <= 0 ||
    canFitTree(tree, { left: 0, top: 0, ...size });
  const display = fits
    ? { panes, dividers }
    : layoutTree(state.current, { left: 0, top: 0, ...size });
  const titles = new Map(choices.map((t) => [keyOf(t), t.title]));
  const multi = panes.length > 1;
  const cancel = () => setDragging(null);
  function commit(next: Tree, selected: Thread) {
    setState({ tree: next, current: selected });
    if (!same(selected, active)) onSelect(selected);
  }
  const measureOrigin = () => {
    root.current?.measure((_x, _y, _w, _h, x, y) => {
      if (Number.isFinite(x) && Number.isFinite(y)) {
        origin.current = { x, y };
        setOriginState((prev) => (prev.x === x && prev.y === y ? prev : { x, y }));
      }
    });
  };
  const drag: Drag = (source, x, y, release) => {
    let drop: Drop | null = null;
    if (isPointInBounds(x, y, origin.current.x, origin.current.y, size.width, size.height)) {
      for (const { thread, box } of display.panes) {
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
      if (drop) commit(place(tree, source, drop.target, drop.edge), source);
    } else setDragging((prev) => nextDragState(prev, drop));
  };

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
  }, [expanded, focused]);

  return (
    <View
      ref={root}
      collapsable={false}
      testID="mobile-split-workspace"
      style={[styles.flex, { backgroundColor: colors.background }]}
      onStartShouldSetResponderCapture={() => {
        measureOrigin();
        return false;
      }}
      onLayout={({ nativeEvent: { layout } }) => {
        setSize({ width: layout.width, height: layout.height });
        measureOrigin();
        cancel();
      }}
    >
      {panes.map(({ thread, box }) => {
        const selected = same(thread, active);
        const visiblePane = expanded ? fits || selected : selected;
        const edge =
          dragging?.drop && same(dragging.drop.target, thread) ? dragging.drop.edge : null;
        const title = titles.get(keyOf(thread)) ?? "Thread";
        const bottomGap = paneBottomGap(windowHeight, originState.y, box, expanded, fits);
        return (
          <View
            key={keyOf(thread)}
            accessibilityElementsHidden={!visiblePane}
            importantForAccessibility={visiblePane ? "auto" : "no-hide-descendants"}
            pointerEvents={visiblePane ? "auto" : "none"}
            style={[
              styles.absolute,
              expanded && fits ? box : StyleSheet.absoluteFill,
              !visiblePane && styles.hiddenPane,
              { backgroundColor: colors.background },
            ]}
          >
            {expanded && multi && (
              <View
                style={[
                  styles.row,
                  {
                    backgroundColor: colors.card,
                    borderBottomWidth: 2,
                    borderColor: selected ? colors.primary : colors.border,
                  },
                ]}
              >
                <Handle
                  thread={thread}
                  color={colors.text}
                  onStart={measureOrigin}
                  drag={drag}
                  cancel={cancel}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Select ${title}`}
                  onPress={() => {
                    if (!selected) onSelect(thread);
                  }}
                  style={[styles.flex, styles.row]}
                >
                  <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
                    {title}
                  </Text>
                </Pressable>
                <Control
                  label="Close pane"
                  text="×"
                  color={colors.text}
                  press={() => {
                    const next = close(tree, thread);
                    commit(next, selected ? threads(next)[0]! : active);
                  }}
                />
              </View>
            )}
            <View style={styles.flex} onTouchStart={() => !selected && onSelect(thread)}>
              <PaneVisibleContext value={visiblePane}>
                <PaneBottomGapContext value={bottomGap}>
                  <PaneBackActionContext value={onBack ?? null}>
                    {renderThread(thread, multi, (target) => {
                      // Accessibility actions can fire without a preceding touch to focus this pane.
                      commit(navigate(tree, thread, target), target);
                    })}
                  </PaneBackActionContext>
                </PaneBottomGapContext>
              </PaneVisibleContext>
            </View>
            {edge && (
              <View
                pointerEvents="none"
                style={[
                  styles.absolute,
                  styles[edge],
                  styles.centre,
                  { borderWidth: 2, borderColor: colors.primary },
                ]}
              >
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    { backgroundColor: colors.primary, opacity: 0.18 },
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
      })}
      {expanded &&
        fits &&
        dividers.map((line) => (
          <Separator
            key={line.path.join("/")}
            line={line}
            color={colors.primary}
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
  row: { flexDirection: "row", alignItems: "center", minHeight: grip, minWidth: 0 },
  title: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: "600", paddingHorizontal: 8 },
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
