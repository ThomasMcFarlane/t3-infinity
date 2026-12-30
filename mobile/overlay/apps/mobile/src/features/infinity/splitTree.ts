// Same x/y branches, first-child fraction and nearest-quarter edge zones as chat-splits.mjs.
// Keep the original scoped refs: delegated thread IDs can themselves contain colons.
export type Thread = { environmentId: string; threadId: string };
export const edges = ["left", "right", "top", "bottom"] as const;
export type Edge = (typeof edges)[number];
export type Path = readonly ("first" | "second")[];
export type Tree =
  | Thread
  | {
      axis: "x" | "y";
      ratio: number;
      first: Tree;
      second: Tree;
    };
export type Box = { left: number; top: number; width: number; height: number };
export type Drop = { target: Thread; edge: Edge };

export const keyOf = (thread: Thread) => JSON.stringify([thread.environmentId, thread.threadId]);
export const same = (a: Thread, b: Thread) =>
  a.environmentId === b.environmentId && a.threadId === b.threadId;

export function threads(tree: Tree): Thread[] {
  return "axis" in tree ? [...threads(tree.first), ...threads(tree.second)] : [tree];
}

function replace(tree: Tree, target: Thread, replacement: Tree | null): Tree | null {
  if (!("axis" in tree)) return same(tree, target) ? replacement : tree;
  const first = replace(tree.first, target, replacement);
  const second = replace(tree.second, target, replacement);
  if (!first || !second) return first ?? second;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function place(tree: Tree, source: Thread, target: Thread, edge: Edge): Tree {
  if (same(source, target) || !threads(tree).some((t) => same(t, target))) return tree;
  const before = edge === "left" || edge === "top";
  const rest = replace(tree, source, null);
  if (!rest) return tree;
  return (
    replace(rest, target, {
      axis: edge === "left" || edge === "right" ? "x" : "y",
      ratio: 0.5,
      first: before ? source : target,
      second: before ? target : source,
    }) ?? tree
  );
}

export function close(tree: Tree, target: Thread): Tree {
  return replace(tree, target, null) ?? tree;
}

// A route selected outside the split replaces only the active leaf. Returning to an
// already visible thread focuses it without moving it, including on the cover screen.
export function navigate(tree: Tree, active: Thread, next: Thread): Tree {
  return threads(tree).some((t) => same(t, next)) ? tree : (replace(tree, active, next) ?? next);
}

export function visibleTree(tree: Tree, active: Thread, expanded: boolean): Tree {
  return expanded ? tree : active;
}

export function resize(tree: Tree, path: Path, ratio: number): Tree {
  if (!("axis" in tree) || !Number.isFinite(ratio)) return tree;
  const [part, ...rest] = path;
  if (!part) return { ...tree, ratio: Math.min(1, Math.max(0, ratio)) };
  return { ...tree, [part]: resize(tree[part], rest, ratio) };
}

export function edgeAt(box: Box, x: number, y: number): Edge | null {
  const u = (x - box.left) / box.width;
  const v = (y - box.top) / box.height;
  if (!(box.width > 0 && box.height > 0 && u >= 0 && v >= 0 && u <= 1 && v <= 1)) return null;
  const distances = [u, 1 - u, v, 1 - v];
  const nearest = Math.min(...distances);
  return nearest < 0.25 ? (edges[distances.indexOf(nearest)] ?? null) : null;
}

export const grip = 44;
// Reserve the split controls, pane header, composer chrome and one transcript line.
// The expanded editor can reach four lines, so its 184 dp row is included here.
export const minimumPaneHeight = 46 + 75 + 184 + 1;
const divider = 12;
type Pane = { thread: Thread; box: Box };
export type Divider = {
  path: Path;
  axis: "x" | "y";
  box: Box;
  span: number;
  offset: number;
  min: number;
  max: number;
};

// Lay out flat keyed siblings so moves and nested resizes do not remount other feeds.
// Share space proportionately if rotation makes the subtree minimums impossible.
function minimum(tree: Tree, axis: "x" | "y"): number {
  if (!("axis" in tree)) return axis === "x" ? 3 * grip : minimumPaneHeight;
  const a = minimum(tree.first, axis);
  const b = minimum(tree.second, axis);
  return tree.axis === axis ? a + b + divider : Math.max(a, b);
}

export function canFitTree(tree: Tree, bounds: Box): boolean {
  return minimum(tree, "y") <= bounds.height && minimum(tree, "x") <= bounds.width;
}

export function layoutTree(tree: Tree, bounds: Box) {
  const panes: Pane[] = [];
  const dividers: Divider[] = [];
  function walk(node: Tree, box: Box, path: Path) {
    if (!("axis" in node)) {
      panes.push({ thread: node, box });
      return;
    }
    const { axis, first, second } = node;
    const start = axis === "x" ? "left" : "top";
    const length = axis === "x" ? "width" : "height";
    const gap = Math.min(box[length], divider);
    const span = box[length] - gap;
    const a = minimum(first, axis);
    const b = minimum(second, axis);
    const fits = span >= a + b;
    const min = fits ? a : span * (a / (a + b));
    const max = fits ? span - b : min;
    const offset = Math.max(min, Math.min(max, node.ratio * span));
    const line = box[start] + offset;
    dividers.push({
      path,
      axis,
      span,
      offset,
      min,
      max,
      box: { ...box, [start]: line, [length]: gap },
    });
    walk(first, { ...box, [length]: offset }, [...path, "first"]);
    walk(second, { ...box, [start]: line + gap, [length]: span - offset }, [...path, "second"]);
  }
  walk(tree, bounds, []);
  return { panes, dividers };
}

export function dragRatio(divider: Divider, dx: number, dy: number) {
  const { min, max, offset, axis, span } = divider;
  return span ? Math.max(min, Math.min(max, offset + (axis === "x" ? dx : dy))) / span : 0.5;
}

export function paneBottomGap(
  windowHeight: number,
  originY: number,
  box: Box,
  expanded: boolean,
  fits: boolean,
): number {
  if (!expanded || !fits || !(windowHeight > 0)) return 0;
  const paneBottom = originY + box.top + box.height;
  return Math.max(0, windowHeight - paneBottom);
}

export function effectiveKeyboardHeight(keyboardHeight: number, bottomGap: number): number {
  if (!(keyboardHeight > 0)) return 0;
  return Math.max(0, keyboardHeight - Math.max(0, bottomGap));
}
