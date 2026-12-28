import assert from "node:assert/strict";
import test from "node:test";
import {
  close,
  dragRatio,
  edgeAt,
  keyOf,
  layoutTree,
  navigate,
  place,
  resize,
  threads,
  visibleTree,
} from "../mobile/overlay/apps/mobile/src/features/infinity/splitTree.ts";

const a = { environmentId: "hq0", threadId: "sub:1" };
const b = { environmentId: "hq1", threadId: "sub:1" };
const c = { environmentId: "hq1:sub", threadId: "1" };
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
