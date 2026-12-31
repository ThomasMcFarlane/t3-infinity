import assert from "node:assert/strict";
import test from "node:test";
import {
  canFitTree,
  close,
  dragRatio,
  edgeAt,
  effectiveKeyboardHeight,
  grip,
  keyOf,
  layoutTree,
  navigate,
  paneBottomGap,
  place,
  resize,
  threads,
  visibleTree,
} from "../mobile/overlay/apps/mobile/src/features/infinity/splitTree.ts";

const a = { environmentId: "node-alpha", threadId: "sub:1" };
const b = { environmentId: "node-beta", threadId: "sub:1" };
const c = { environmentId: "node-beta:sub", threadId: "1" };
const box = { left: 10, top: 20, width: 1000, height: 800 };
const pair = place(a, b, a, "right");
const tree = place(pair, c, b, "bottom");

for (const [edge, axis, first, x, y] of [
  ["left", "x", b, 11, 400],
  ["right", "x", a, 1009, 400],
  ["top", "y", b, 500, 21],
  ["bottom", "y", a, 500, 819],
]) {
  test(`dragging to ${edge} and opening there use the same pane geometry`, () => {
    assert.equal(edgeAt(box, x, y), edge);
    const result = place(a, b, a, edge);
    assert.equal(result.axis, axis);
    assert.equal(result.first, first);
    assert.equal(result.ratio, 0.5);
    const { panes, dividers } = layoutTree(result, box);
    assert.equal(panes.length, 2);
    assert.equal(dividers[0].axis, axis);
    assert.equal(panes[0].thread, first);
  });
}

test("centre, outside, non-finite and zero-sized drag targets cancel", () => {
  for (const [x, y] of [
    [520, 401],
    [9, 20],
    [1011, 700],
    [200, 821],
    [110, 19],
    [NaN, 40],
  ]) {
    assert.equal(edgeAt(box, x, y), null);
  }
  assert.equal(edgeAt({ ...box, height: 0 }, 10, 20), null);
});

test("move, close and external navigation keep scoped identities and collapse empty branches", () => {
  assert.notEqual(keyOf(b), keyOf(c));
  const moved = place(tree, a, c, "left");
  assert.deepEqual(threads(moved), [b, a, c]);
  assert.equal(place(tree, a, a, "right"), tree);
  assert.equal(place(pair, a, c, "right"), pair);
  assert.deepEqual(close(tree, c), pair);
  assert.equal(close(pair, a), b);
  assert.equal(close(b, b), b);
  assert.equal(navigate(tree, b, c), tree);
  assert.deepEqual(threads(navigate(pair, b, c)), [a, c]);
});

test("folds preserve the resized tree and compact navigation changes only the active pane", () => {
  const resized = resize(tree, ["second"], 0.6);
  assert.equal(visibleTree(resized, b, false), b);
  assert.equal(visibleTree(resized, b, true), resized);
  assert.equal(resized.second.ratio, 0.6);
  assert.equal(tree.second.ratio, 0.5);
  const next = navigate(pair, a, c);
  assert.equal(visibleTree(next, c, false), c);
  assert.deepEqual(threads(visibleTree(next, c, true)), [c, b]);
});

const stacked = place(a, b, a, "bottom");
for (const height of [600, 800, 900]) {
  test(`vertical drags at ${height} dp leave both feeds and composers usable`, () => {
    const bounds = { ...box, height };
    // When the full vertical stack cannot reserve a transcript, the workspace shows
    // the active pane and retains the tree for the next larger viewport.
    if (!canFitTree(stacked, bounds)) {
      const active = visibleTree(stacked, b, false);
      const { panes } = layoutTree(active, bounds);
      assert.equal(panes.length, 1);
      assert.ok(panes[0].box.height > 0);
      return;
    }
    const [line] = layoutTree(stacked, bounds).dividers;
    // Split controls and border, default Android AppBar, collapsed tablet composer.
    const headers = grip + 2 + (12 + 56 + 7);
    const composer = 60 + 14 + 12; // Chrome, tablet spacing and minimum bottom inset.
    for (const dy of [-height, height]) {
      const ratio = dragRatio(line, 0, dy);
      const { panes, dividers } = layoutTree(resize(stacked, [], ratio), bounds);
      const [top, bottom] = panes.map((pane) => pane.box.height);
      assert.ok(Math.min(top, bottom) - headers - composer >= grip);
      assert.ok(dy < 0 ? top < bottom : bottom < top);
      assert.equal(top + dividers[0].box.height + bottom, height);
    }
  });
}

test("short viewports share the available height even after an extreme resize", () => {
  for (const height of [480, 400, 320, 12, 0]) {
    const bounds = { ...box, height };
    for (const ratio of [0, 1]) {
      const { dividers: [line], panes } = layoutTree(resize(stacked, [], ratio), bounds);
      const available = height - line.box.height;
      assert.ok(available >= 0);
      assert.deepEqual(panes.map((p) => p.box.height), [available / 2, available / 2]);
      assert.equal(dragRatio(line, 0, height), 0.5);
    }
  }
});

test("nested dividers use local travel, clamp both sides and keep every pane in its bounds", () => {
  const {
    dividers: [outer, inner],
  } = layoutTree(tree, box);
  assert.deepEqual(inner.path, ["second"]);
  assert.equal(dragRatio(inner, 49, 0), 0.5);
  assert.equal(dragRatio(outer, 0, 62), 0.5);
  const ratio = dragRatio(inner, 0, 80);
  const changed = layoutTree(resize(tree, inner.path, ratio), box);
  assert.equal(changed.dividers[1].box.top, inner.box.top + 80);
  assert.equal(changed.dividers[0].box.left, outer.box.left);
  assert.equal(resize(tree, [], NaN), tree);
  for (const delta of [-2000, 2000]) {
    const next = resize(tree, [], dragRatio(outer, delta, 0));
    for (const width of [1000, 660, 0]) {
      const { panes } = layoutTree(next, { ...box, width });
      for (const { box: p } of panes) {
        assert.ok(p.width >= 0 && p.height >= 0);
        assert.ok(p.left >= box.left && p.left + p.width <= box.left + width);
        assert.ok(p.top >= box.top && p.top + p.height <= box.top + box.height);
      }
    }
  }
});

for (const windowHeight of [800, 840]) {
  test(`top pane in vertical split on ${windowHeight} dp with 300 dp keyboard gets 0 overlap`, () => {
    const keyboard = 300;
    const {
      panes: [top, bottom],
    } = layoutTree(stacked, { left: 0, top: 0, width: 700, height: windowHeight });
    const topGap = paneBottomGap(windowHeight, 0, top.box, true, true);
    const bottomGap = paneBottomGap(windowHeight, 0, bottom.box, true, true);
    assert.ok(topGap >= keyboard, `expected topGap ${topGap} >= ${keyboard}`);
    assert.equal(effectiveKeyboardHeight(keyboard, topGap), 0);
    assert.equal(bottomGap, 0);
    assert.equal(effectiveKeyboardHeight(keyboard, bottomGap), keyboard);
    // Compact / folded or non-fitting fallback keeps full overlap on the active pane.
    assert.equal(paneBottomGap(windowHeight, 0, top.box, false, true), 0);
    assert.equal(paneBottomGap(windowHeight, 0, top.box, true, false), 0);
  });
}

test("partial keyboard overlap clamps smoothly and ignores non-positive heights", () => {
  assert.equal(effectiveKeyboardHeight(300, 150), 150);
  assert.equal(effectiveKeyboardHeight(300, 300), 0);
  assert.equal(effectiveKeyboardHeight(300, 420), 0);
  assert.equal(effectiveKeyboardHeight(0, 150), 0);
  assert.equal(paneBottomGap(0, 0, box, true, true), 0);
  // Status bar / top inset shifts the workspace origin downward.
  const insetGap = paneBottomGap(840, 24, { left: 0, top: 0, width: 700, height: 400 }, true, true);
  assert.equal(insetGap, 416);
  assert.equal(effectiveKeyboardHeight(300, insetGap), 0);
});

import {
  dispatchSidebarThreadDrag,
  getActiveSidebarDrag,
  isSplitWorkspaceActive,
  openThreadInSplit,
  registerSplitWorkspace,
  SPLIT_EDGE_ACTIONS,
  subscribeSidebarDrag,
  subscribeSplitWorkspace,
} from "../mobile/overlay/apps/mobile/src/features/infinity/mobileSplitBridge.ts";

test("mobileSplitBridge routes open commands and sidebar drags and cleans up on unregister", () => {
  const availability = [];
  const dragEvents = [];
  const unsubAvail = subscribeSplitWorkspace(() => availability.push(isSplitWorkspaceActive()));
  const unsubDrag = subscribeSidebarDrag(() => dragEvents.push(getActiveSidebarDrag()));

  assert.equal(isSplitWorkspaceActive(), false);
  assert.equal(openThreadInSplit(b, "right"), false);
  assert.equal(dispatchSidebarThreadDrag({ phase: "move", thread: b, title: "B", x: 500, y: 120 }), false);
  assert.equal(getActiveSidebarDrag()?.title, "B");
  assert.equal(dispatchSidebarThreadDrag({ phase: "cancel", thread: b, title: "B", x: 0, y: 0 }), false);
  assert.equal(getActiveSidebarDrag(), null);

  const received = [];
  const unregister = registerSplitWorkspace({
    onOpen: (thread, edge) => received.push({ kind: "open", thread, edge }),
    onDrag: (event) => received.push({ kind: "drag", event }),
  });
  assert.equal(isSplitWorkspaceActive(), true);
  assert.deepEqual(availability, [true]);

  for (const edge of ["left", "right", "top", "bottom"]) {
    assert.equal(openThreadInSplit(b, edge), true);
    assert.equal(SPLIT_EDGE_ACTIONS[edge], `Open in ${edge[0].toUpperCase()}${edge.slice(1)}`);
  }
  assert.equal(received.length, 4);

  assert.equal(dispatchSidebarThreadDrag({ phase: "move", thread: c, title: "C", x: 600, y: 300 }), true);
  assert.equal(getActiveSidebarDrag()?.thread, c);
  assert.equal(dispatchSidebarThreadDrag({ phase: "drop", thread: c, title: "C", x: 600, y: 300 }), true);
  assert.equal(getActiveSidebarDrag(), null);
  assert.equal(received.length, 6);

  unregister();
  assert.equal(isSplitWorkspaceActive(), false);
  assert.deepEqual(availability, [true, false]);
  assert.ok(dragEvents.length >= 4);

  unsubAvail();
  unsubDrag();
});
