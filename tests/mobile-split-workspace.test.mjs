import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  getSplitCopy,
  isDragThresholdMet,
  isPointInBounds,
  isSplitWorkspaceActive,
  MIN_DRAG_DISTANCE,
  nextDragState,
  openThreadInSplit,
  registerSplitWorkspace,
  resolveSplitLocale,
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

test("mobileSplitBridge uses a LIFO handler stack so unregistering a stacked workspace restores the previous one (B1)", () => {
  const availability = [];
  const unsub = subscribeSplitWorkspace(() => availability.push(isSplitWorkspaceActive()));
  const eventsA = [];
  const eventsB = [];

  const unregisterA = registerSplitWorkspace({
    onOpen: (thread, edge) => eventsA.push({ kind: "open", thread, edge }),
    onDrag: (event) => eventsA.push({ kind: "drag", event }),
  });
  assert.equal(isSplitWorkspaceActive(), true);

  const unregisterB = registerSplitWorkspace({
    onOpen: (thread, edge) => eventsB.push({ kind: "open", thread, edge }),
    onDrag: (event) => eventsB.push({ kind: "drag", event }),
  });
  assert.equal(isSplitWorkspaceActive(), true);

  // While B is on top, actions route to B.
  assert.equal(openThreadInSplit(b, "right"), true);
  assert.equal(eventsB.length, 1);
  assert.equal(eventsA.length, 0);

  // Unregistering B while a drag is active clears the drag chip and restores A.
  dispatchSidebarThreadDrag({ phase: "move", thread: c, title: "C", x: 500, y: 200 });
  assert.notEqual(getActiveSidebarDrag(), null);
  unregisterB();
  assert.equal(getActiveSidebarDrag(), null);
  assert.equal(isSplitWorkspaceActive(), true);

  // Subsequent actions route back to A.
  assert.equal(openThreadInSplit(c, "left"), true);
  assert.equal(eventsA.length, 1);
  assert.deepEqual(eventsA[0], { kind: "open", thread: c, edge: "left" });

  // Double-unregistering B is a safe no-op.
  unregisterB();
  assert.equal(isSplitWorkspaceActive(), true);

  unregisterA();
  assert.equal(isSplitWorkspaceActive(), false);
  assert.deepEqual(availability, [true, false]);
  unsub();
});

test("drag threshold and workspace bounds checks prevent accidental drops (S1)", () => {
  assert.equal(MIN_DRAG_DISTANCE, 6);
  assert.equal(isDragThresholdMet(0, 0), false);
  assert.equal(isDragThresholdMet(3, 4), false); // hypot = 5 < 6
  assert.equal(isDragThresholdMet(6, 0), true);
  assert.equal(isDragThresholdMet(0, -6), true);
  assert.equal(isDragThresholdMet(4, 5), true); // hypot > 6

  assert.equal(isPointInBounds(100, 100, 100, 50, 400, 600), true);
  assert.equal(isPointInBounds(500, 650, 100, 50, 400, 600), true);
  assert.equal(isPointInBounds(99, 100, 100, 50, 400, 600), false);
  assert.equal(isPointInBounds(501, 100, 100, 50, 400, 600), false);
  assert.equal(isPointInBounds(200, 49, 100, 50, 400, 600), false);
  assert.equal(isPointInBounds(200, 651, 100, 50, 400, 600), false);
  assert.equal(isPointInBounds(NaN, 100, 100, 50, 400, 600), false);
  assert.equal(isPointInBounds(100, 100, 100, 50, 0, 600), false);
});

test("nextDragState preserves reference identity when target and edge are unchanged (S4)", () => {
  const dropLeft = { target: a, edge: "left" };
  const initial = nextDragState(null, null);
  assert.deepEqual(initial, { drop: null });
  assert.equal(nextDragState(initial, null), initial);

  const leftState = nextDragState(initial, dropLeft);
  assert.equal(nextDragState(leftState, { target: { ...a }, edge: "left" }), leftState);

  const rightState = nextDragState(leftState, { target: a, edge: "right" });
  assert.notEqual(rightState, leftState);
  assert.equal(rightState.drop.edge, "right");

  const otherTarget = nextDragState(rightState, { target: b, edge: "right" });
  assert.notEqual(otherTarget, rightState);
  assert.equal(otherTarget.drop.target, b);
});

test("getSplitCopy provides en-GB and Thai translations for split actions (S5)", () => {
  assert.equal(resolveSplitLocale("en-GB"), "en-GB");
  assert.equal(resolveSplitLocale("th"), "th");
  assert.equal(resolveSplitLocale("th-TH"), "th");

  const en = getSplitCopy("en-GB");
  assert.equal(en.splitPane, "Split pane");
  assert.deepEqual(en.edges, SPLIT_EDGE_ACTIONS);
  assert.equal(en.dragHandleLabel("Alpha"), "Drag Alpha to split pane");

  const th = getSplitCopy("th");
  assert.equal(th.splitPane, "แบ่งหน้าต่าง");
  assert.equal(th.edges.left, "เปิดทางซ้าย");
  assert.equal(th.edges.right, "เปิดทางขวา");
  assert.equal(th.edges.top, "เปิดด้านบน");
  assert.equal(th.edges.bottom, "เปิดด้านล่าง");
  assert.equal(th.dragHandleLabel("Alpha"), "ลาก Alpha เพื่อแบ่งหน้าต่าง");

  const workspaceSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/MobileSplitWorkspace.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(workspaceSource, /getSplitCopy\(sidebarLocale\)/);
  assert.match(workspaceSource, /\{splitCopy\.edges\[edge\]\}/);
  assert.doesNotMatch(workspaceSource, /SPLIT_EDGE_ACTIONS/);
});

test("split pane header removes extra black bar, double top inset, blue highlights and sidebar row icons (mo-ycyxz0)", () => {
  const workspaceSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/MobileSplitWorkspace.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const routeSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/SplitThreadRoute.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const sidebarSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/SidebarControls.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const patchSource = readFileSync(
    new URL(
      "../mobile/patches/20-mobile-split-header-sidebar-ux.patch",
      import.meta.url,
    ),
    "utf8",
  );
  const menuPatchSource = readFileSync(
    new URL(
      "../mobile/patches/19-mobile-sidebar-split-menu.patch",
      import.meta.url,
    ),
    "utf8",
  );

  // No extra black bar / duplicate title + close cross wrapper or blue highlights.
  assert.doesNotMatch(workspaceSource, /Select \$\{title\}/);
  assert.doesNotMatch(workspaceSource, /colors\.primary/);
  assert.match(workspaceSource, /PaneHeaderControlsContext/);

  // No double top safe-area inset applied by SplitThreadRoute.
  assert.match(routeSource, /paddingTop:\s*0/);
  assert.doesNotMatch(routeSource, /insets\.top/);

  // Sidebar thread rows remove right-side drag handle and triple-dots buttons, use whole-row drag.
  assert.doesNotMatch(sidebarSource, /function SidebarDragHandle/);
  assert.match(sidebarSource, /function SidebarDragRow/);
  const threadToolsBlock = sidebarSource.slice(
    sidebarSource.indexOf("export function ThreadTools"),
    sidebarSource.indexOf("export function SidebarBar"),
  );
  assert.doesNotMatch(threadToolsBlock, /icon="•••"/);
  assert.doesNotMatch(threadToolsBlock, /SidebarDragHandle/);
  assert.match(threadToolsBlock, /<SidebarDragRow/);

  // Split actions live inside the existing long-press context menu.
  assert.match(menuPatchSource, /split:left/);
  assert.match(menuPatchSource, /split:right/);
  assert.match(menuPatchSource, /split:top/);
  assert.match(menuPatchSource, /split:bottom/);

  // Main thread header places drag handle on left, close button on right, and sidebar toggle in rail above new thread.
  assert.match(patchSource, /paneHeaderControls\.dragHandle/);
  assert.match(patchSource, /accessibilityLabel=\{splitCopy\.closePane\}/);
  assert.match(patchSource, /hasNavigationRail/);
  assert.match(patchSource, /showSidebarToggle=\{rail && sidebarToggleable\}/);
  assert.match(patchSource, /if \(showSidebarToggle\)/);
  assert.match(patchSource, /t3_panel_left/);
  assert.match(patchSource, /collapseSidebarTitle/);
  assert.match(patchSource, /openSidebarTitle/);
  assert.match(patchSource, /props\.sheet \|\| props\.embedded \? null : rawPaneHeaderControls/);
  assert.match(patchSource, /PaneHeaderControlsContext\.Provider value=\{null\}/);
});

test("R1 fixes B1-B6 and S1-S5 regression checks (mo-ycyxz0)", () => {
  const workspaceSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/MobileSplitWorkspace.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const sidebarSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/SidebarControls.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const bridgeSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/mobileSplitBridge.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const splitTreeSource = readFileSync(
    new URL(
      "../mobile/overlay/apps/mobile/src/features/infinity/splitTree.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const menuPatchSource = readFileSync(
    new URL(
      "../mobile/patches/19-mobile-sidebar-split-menu.patch",
      import.meta.url,
    ),
    "utf8",
  );
  const patchSource = readFileSync(
    new URL(
      "../mobile/patches/20-mobile-split-header-sidebar-ux.patch",
      import.meta.url,
    ),
    "utf8",
  );
  const readmeSource = readFileSync(
    new URL("../mobile/README.md", import.meta.url),
    "utf8",
  );

  // B1: lower pane in top/bottom split zeroes top safe-area inset while upper pane keeps real inset.
  assert.match(workspaceSource, /SafeAreaInsetsContext\.Provider/);
  assert.match(workspaceSource, /expanded && fits && box\.top > 0 \? \{ \.\.\.insets, top: 0 \} : insets/);

  // B2: AppBar guards sheet/embedded and Sheet.android resets PaneHeaderControlsContext to null.
  assert.match(patchSource, /const paneHeaderControls = props\.sheet \|\| props\.embedded \? null : rawPaneHeaderControls;/);
  assert.match(patchSource, /<PaneHeaderControlsContext\.Provider value=\{null\}>/);

  // B3: hasNavigationRail controls Material rail vs One UI / iPad sidebar toggle.
  assert.match(patchSource, /hasNavigationRail: shouldRenderNavigationRail/);
  assert.match(patchSource, /if \(role !== "content" \|\| !sidebarToggleable \|\| hasNavigationRail\) return null;/);
  assert.match(patchSource, /paneHeaderControls\.isFirstPane/);

  // B4: iOS split panes render a compact in-tree header bar with drag handle and close button.
  assert.match(workspaceSource, /Platform\.OS === "ios" && headerControls !== null/);
  assert.match(workspaceSource, /accessibilityLabel=\{splitCopy\.closePane\}/);

  // B5: Organise… lives in the long-press menu and invokes sidebar.open({ kind: "thread", thread }).
  assert.match(menuPatchSource, /organise-thread/);
  assert.match(menuPatchSource, /openThreadOrganiseMenu/);
  assert.match(sidebarSource, /registerThreadOrganiseHandler/);
  assert.match(readmeSource, /Organise…/);

  // B6 + S2: drag disarms when hold menu opens, measures from arm point, triggers light haptic, no refs in PanResponder.
  assert.match(menuPatchSource, /notifySidebarRowMenuOpen/);
  assert.match(sidebarSource, /subscribeSidebarRowMenuOpen/);
  assert.match(sidebarSource, /Haptics\.impactAsync\(Haptics\.ImpactFeedbackStyle\.Light\)/);
  assert.match(sidebarSource, /startPoint = lastPoint \?\? startPoint/);
  assert.doesNotMatch(sidebarSource, /dragArmedRef/);
  assert.doesNotMatch(sidebarSource, /longPressTimerRef/);
  assert.doesNotMatch(sidebarSource, /startPointRef/);

  // S1: neutral active-pane border cue (stronger border on active pane, zero blue tints).
  assert.match(workspaceSource, /borderWidth: selected \? 1 : StyleSheet\.hairlineWidth/);
  assert.doesNotMatch(workspaceSource, /colors\.primary/);

  // S4: translated labels for en-GB and th.
  const en = getSplitCopy("en-GB");
  const th = getSplitCopy("th");
  assert.equal(en.closePane, "Close pane");
  assert.equal(en.organise, "Organise…");
  assert.equal(en.collapseSidebar, "Collapse sidebar");
  assert.equal(en.openSidebar, "Open sidebar");
  assert.equal(th.closePane, "ปิดหน้าต่าง");
  assert.equal(th.organise, "จัดระเบียบ…");
  assert.equal(th.collapseSidebar, "ซ่อนแถบด้านข้าง");
  assert.equal(th.openSidebar, "เปิดแถบด้านข้าง");
  assert.match(bridgeSource, /closePane:/);
  assert.match(bridgeSource, /organise:/);

  // S5: dead code removed and minimumPaneHeight no longer reserves 46dp header bar.
  assert.doesNotMatch(workspaceSource, /void titles/);
  assert.doesNotMatch(workspaceSource, /const titles =/);
  assert.doesNotMatch(workspaceSource, /\brow:\s*\{/);
  assert.doesNotMatch(workspaceSource, /\btitle:\s*\{/);
  assert.match(splitTreeSource, /export const minimumPaneHeight = 75 \+ 184 \+ 1;/);
});
