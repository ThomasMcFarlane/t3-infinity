import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  BackHandler,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { PaneBottomGapContext, PaneVisibleContext } from "./paneVisits";
import {
  canFitTree,
  close,
  dragRatio,
  edgeAt,
  edges,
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

type Colors = { text: string; primary: string; background: string; card: string; border: string };
type Choice = Thread & { title: string };
type Props = {
  active: Thread;
  expanded: boolean;
  choices: readonly Choice[];
  colors: Colors;
  onSelect: (thread: Thread) => void;
  onBack?: () => void;
  renderThread: (
    thread: Thread,
    embedded: boolean,
    openThread: (target: Thread) => void,
  ) => ReactNode;
};
const actions = {
  left: "Open in Left",
  right: "Open in Right",
  top: "Open in Top",
  bottom: "Open in Bottom",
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
      if (g.dx || g.dy) drag(thread, g.moveX, g.moveY, true);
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

function Picker({
  choices,
  target,
  colors,
  dragging,
  onDragStart,
  drag,
  cancel,
  open,
  dismiss,
}: {
  choices: readonly Choice[];
  target: Thread;
  colors: Colors;
  dragging: boolean;
  onDragStart?: () => void;
  drag: Drag;
  cancel: () => void;
  open: (source: Thread, edge: Edge) => void;
  dismiss: () => void;
}) {
  const [selected, select] = useState<Choice | null>(null);
  const available = choices.filter((t) => !same(t, target));
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      dismiss();
      return true;
    });
    return () => subscription.remove();
  }, [dismiss]);
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.centre, dragging && styles.invisible]}
      accessibilityViewIsModal
      onAccessibilityEscape={dismiss}
    >
      <Pressable
        accessibilityLabel="Dismiss split menu"
        onPress={dismiss}
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.text, opacity: 0.22 }]}
      />
      <View style={[styles.menu, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.row}>
          {selected && (
            <Control
              color={colors.primary}
              label="All threads"
              text="‹"
              press={() => select(null)}
            />
          )}
          <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
            {selected?.title ?? "Split with another thread"}
          </Text>
          <Control color={colors.text} label="Close split menu" text="×" press={dismiss} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled">
          {selected
            ? edges.map((edge) => (
                <Pressable
                  key={edge}
                  accessibilityRole="button"
                  onPress={() => open(selected, edge)}
                  style={[
                    styles.row,
                    { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.title, { color: colors.text }]}>{actions[edge]}</Text>
                </Pressable>
              ))
            : available.map((thread) => (
                <View key={keyOf(thread)} style={styles.row}>
                  <Handle
                    thread={thread}
                    color={colors.primary}
                    onStart={onDragStart}
                    drag={drag}
                    cancel={cancel}
                  />
                  <Pressable
                    style={[styles.flex, styles.row]}
                    accessibilityRole="button"
                    onPress={() => select(thread)}
                  >
                    <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
                      {thread.title}
                    </Text>
                    <Text style={{ color: colors.primary }}>›</Text>
                  </Pressable>
                </View>
              ))}
          {!available.length && (
            <Text style={{ color: colors.text }}>No other threads available</Text>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

export function MobileSplitWorkspace({
  active,
  expanded,
  colors,
  choices,
  renderThread,
  onSelect,
  onBack,
}: Props) {
  const { height: windowHeight } = useWindowDimensions();
  const [state, setState] = useState<{ tree: Tree; current: Thread }>({
    tree: active,
    current: active,
  });
  const [picker, setPicker] = useState<Thread | null>(null);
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
    setPicker(null);
  }
  if (!expanded && (picker || dragging)) {
    setPicker(null);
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
    setPicker(null);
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
    for (const { thread, box } of display.panes) {
      if (same(source, thread)) continue;
      const edge = edgeAt(box, x - origin.current.x, y - origin.current.y);
      if (edge) {
        drop = { target: thread, edge };
        break;
      }
    }
    if (release) {
      cancel();
      if (drop) commit(place(tree, source, drop.target, drop.edge), source);
    } else setDragging({ drop });
  };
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
        const showCompactBackHeader = !expanded && multi && !!onBack;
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
            {(expanded || showCompactBackHeader) && (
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
                {showCompactBackHeader && (
                  <Control
                    label="Back to threads"
                    text="‹"
                    color={colors.primary}
                    press={onBack}
                  />
                )}
                {expanded && multi && (
                  <Handle
                    thread={thread}
                    color={colors.text}
                    onStart={measureOrigin}
                    drag={drag}
                    cancel={cancel}
                  />
                )}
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
                {expanded && (
                  <Control
                    label="Split thread"
                    text="◫"
                    color={colors.primary}
                    press={() => {
                      setDragging(null);
                      setPicker(thread);
                    }}
                  />
                )}
                {expanded && multi && (
                  <Control
                    label="Close pane"
                    text="×"
                    color={colors.text}
                    press={() => {
                      const next = close(tree, thread);
                      commit(next, selected ? threads(next)[0]! : active);
                    }}
                  />
                )}
              </View>
            )}
            <View style={styles.flex} onTouchStart={() => !selected && onSelect(thread)}>
              <PaneVisibleContext value={visiblePane}>
                <PaneBottomGapContext value={bottomGap}>
                  {renderThread(thread, multi, (target) => {
                    // Accessibility actions can fire without a preceding touch to focus this pane.
                    commit(navigate(tree, thread, target), target);
                  })}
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
                  {actions[edge]}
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
      {picker && (
        <Picker
          choices={choices}
          target={picker}
          colors={colors}
          dragging={!!dragging}
          onDragStart={measureOrigin}
          drag={drag}
          cancel={cancel}
          dismiss={() => {
            setDragging(null);
            setPicker(null);
          }}
          open={(source, edge) => commit(place(tree, source, picker, edge), source)}
        />
      )}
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
  invisible: { opacity: 0 },
  menu: { width: "80%", maxHeight: "80%", borderRadius: 18, padding: 12, borderWidth: 1 },
  preview: { padding: 8, borderRadius: 8, fontWeight: "600", textAlign: "center" },
  left: { top: 0, bottom: 0, left: 0, width: "50%" },
  right: { top: 0, bottom: 0, right: 0, width: "50%" },
  top: { top: 0, left: 0, right: 0, height: "50%" },
  bottom: { bottom: 0, left: 0, right: 0, height: "50%" },
});
