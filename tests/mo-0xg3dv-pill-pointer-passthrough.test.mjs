import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath) => fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");

function extractCssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Expected CSS rule block for ${selector}`);
  return match[1];
}

test("mo-0xg3dv: desktop composer widget slot wrappers pass pointer events through", () => {
  const css = read("src/composer-widget-slot.css");

  const slotBlock = extractCssBlock(css, ".t3-composer-widget-slot");
  assert.match(slotBlock, /pointer-events:\s*none\s*;/, ".t3-composer-widget-slot must be pointer-events: none");

  const pillWidgetsBlock = extractCssBlock(css, ".t3-composer-pill-widgets");
  assert.match(pillWidgetsBlock, /pointer-events:\s*none\s*;/, ".t3-composer-pill-widgets must be pointer-events: none");

  const embedItemBlock = extractCssBlock(css, ".t3-composer-embed-item");
  assert.match(embedItemBlock, /pointer-events:\s*none\s*;/, ".t3-composer-embed-item must default to pointer-events: none");

  // Interactive surfaces inside the slot must re-enable pointer-events: auto.
  assert.match(
    css,
    /\.t3-composer-embed-item\[data-visible="true"\]\[data-pinned="true"\][\s\S]*?\.t3-composer-embed-item\[data-visible="true"\]\s*>\s*\.t3-composer-embed-frame[\s\S]*?pointer-events:\s*auto\s*;/,
  );
  const pinnedCardBlock = extractCssBlock(css, ".t3-composer-pinned-card");
  assert.match(pinnedCardBlock, /pointer-events:\s*auto\s*;/, ".t3-composer-pinned-card must be pointer-events: auto");

  const voiceDockBlock = extractCssBlock(css, ".t3-composer-voice-dock");
  assert.match(voiceDockBlock, /pointer-events:\s*auto\s*;/, ".t3-composer-voice-dock must be pointer-events: auto");

  const transcriptPopoverBlock = extractCssBlock(css, ".t3-voice-transcript-popover");
  assert.match(transcriptPopoverBlock, /pointer-events:\s*auto\s*;/, ".t3-voice-transcript-popover must be pointer-events: auto");
});

test("mo-0xg3dv: desktop native bottom pill root passes pointer events through while shell and overlays capture", () => {
  const css = read("src/native-bottom-pill.css");

  const rootBlock = extractCssBlock(css, ".t3-native-bottom-pill");
  assert.match(rootBlock, /pointer-events:\s*none\s*;/, ".t3-native-bottom-pill must be pointer-events: none");

  const shellBlock = extractCssBlock(css, ".t3-native-bottom-pill .ast-shell");
  assert.match(shellBlock, /pointer-events:\s*auto\s*;/, ".ast-shell must be pointer-events: auto");

  // Panels stay non-interactive during opening-x and closing choreography.
  const openingXPanelBlock = extractCssBlock(css, ".t3-native-bottom-pill .ast-shell.is-opening-x > .ast-panel");
  assert.match(openingXPanelBlock, /pointer-events:\s*none\s*;/);
  const collapsingPanelBlock = extractCssBlock(css, ".t3-native-bottom-pill .ast-shell.is-collapsing > .ast-panel");
  assert.match(collapsingPanelBlock, /pointer-events:\s*none\s*;/);

  // Floating tooltip, popover, lightbox, and modal inside/portal from the pill stay interactive.
  const tooltipBlock = extractCssBlock(css, ".t3-native-bottom-pill .t3-np-paused-tooltip");
  assert.match(tooltipBlock, /pointer-events:\s*auto\s*;/, ".t3-np-paused-tooltip must be pointer-events: auto");

  const lightboxBlock = css.match(/\.mo-preview-lightbox,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox\s*\{([^}]*)\}/);
  assert.ok(lightboxBlock, "Expected CSS rule for .mo-preview-lightbox");
  assert.match(lightboxBlock[1], /pointer-events:\s*auto\s*;/, ".mo-preview-lightbox must be pointer-events: auto");

  const projPopoverBlock = extractCssBlock(css, ".t3-np-proj-popover");
  assert.match(projPopoverBlock, /pointer-events:\s*auto\s*;/, ".t3-np-proj-popover must be pointer-events: auto");

  const mdrBackdropBlock = css.match(/\.mo-mdr-modal-backdrop,\s*\.t3-native-bottom-pill\s+\.mo-mdr-modal-backdrop\s*\{([^}]*)\}/);
  assert.ok(mdrBackdropBlock, "Expected CSS rule for .mo-mdr-modal-backdrop");
  assert.match(mdrBackdropBlock[1], /pointer-events:\s*auto\s*;/, ".mo-mdr-modal-backdrop must be pointer-events: auto");
});

test("mo-0xg3dv: desktop pill JS does not intercept wheel or pointer events on wrapper containers", () => {
  for (const relPath of ["src/native-bottom-pill.mjs", "src/composer-widget-slot.mjs", "src/voice-dock.mjs"]) {
    const src = read(relPath);
    const matches = [...src.matchAll(/([A-Za-z0-9_$.]+)\.addEventListener\(\s*["'](wheel|pointerdown|mousedown|touchstart)["']/g)];
    const disallowed = matches.filter((match) => {
      // Allow only the explicit non-passive wheel zoom listener on the open lightbox viewport (mo-vwbcks).
      return !(relPath === "src/native-bottom-pill.mjs" && match[1] === "vpEl" && match[2] === "wheel");
    });
    assert.deepEqual(
      disallowed.map((m) => m[0]),
      [],
      `${relPath} should not attach wheel/pointer blocking listeners on wrapper containers`,
    );
  }
});

test("mo-0xg3dv: android InfinityPill, PillOverlay, and PillBar configure pointerEvents correctly", () => {
  const infinityPill = read("mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx");
  assert.match(
    infinityPill,
    /<View\s+pointerEvents="box-none"[\s\S]*?<View\s+ref=\{root\}\s+collapsable=\{false\}\s+pointerEvents="box-none"/,
    "InfinityPill outer and root wrapper Views must use pointerEvents=\"box-none\"",
  );
  assert.match(
    infinityPill,
    /overlay\s*\?\s*<View\s+pointerEvents="none"\s+style=\{\{\s*height:\s*anchor\?\.barHeight\s*\}\}\s*\/>/,
    "InfinityPill overlay placeholder View must use pointerEvents=\"none\"",
  );

  const pillOverlay = read("mobile/overlay/apps/mobile/src/features/infinity/PillOverlay.tsx");
  assert.match(
    pillOverlay,
    /<Animated\.View\s+pointerEvents="box-none"\s+layout=/,
    "PillOverlay positioning wrapper Animated.View must use pointerEvents=\"box-none\"",
  );
  assert.match(
    pillOverlay,
    /<View\s+pointerEvents="box-none"\s+className="min-h-0 min-w-0 shrink"/,
    "PillOverlay panel+tooltip wrapper View must use pointerEvents=\"box-none\"",
  );
  assert.match(
    pillOverlay,
    /<Animated\.View\s+pointerEvents="auto"\s+className="min-h-0 min-w-0 shrink gap-2/,
    "PillOverlay expanded panel Animated.View must use pointerEvents=\"auto\"",
  );

  const pillBar = read("mobile/overlay/apps/mobile/src/features/infinity/PillBar.tsx");
  assert.match(
    pillBar,
    /return\s*\(\s*<View\s+pointerEvents="auto"\s+className=\{containerClassName\}/,
    "PillBar interactive pill container View must use pointerEvents=\"auto\"",
  );
});

test("mo-0xg3dv: android ThreadDetailScreen patch mounts InfinityPill in a box-none sibling outside ComposerPanels and subtracts pill height from maxHeight", () => {
  const patch = read("mobile/patches/16-pill-pointer-passthrough.patch");
  assert.match(patch, /^--- a\/apps\/mobile\/src\/features\/threads\/ThreadDetailScreen\.tsx/m);
  assert.match(patch, /ref=\{composerOverlayRef\}[\s\S]*?\+                pointerEvents="box-none"/);
  assert.match(patch, /className="w-full self-center"\s*\n\+                  pointerEvents="box-none"/);

  // ComposerPanels (ScrollView) must NOT have pointerEvents="box-none" (breaks Android touch scrolling).
  assert.doesNotMatch(
    patch,
    /<ComposerPanels[\s\S]*?pointerEvents="box-none"/,
    "ComposerPanels ScrollView must keep default pointerEvents=\"auto\" so tall panels scroll on Android",
  );

  // InfinityPill must be moved out of ComposerPanels into a box-none sibling wrapper View.
  assert.match(
    patch,
    /\+\s*<\/ComposerPanels>\s*\n\+\s*\{!props\.draftMode \? \(\s*\n\+\s*<View\s*\n\+\s*pointerEvents="box-none"\s*\n\+\s*onLayout=\{\(event\) => \{\s*\n\+\s*infinityPillHeight\.set\(event\.nativeEvent\.layout\.height\);\s*\n\+\s*\}\}\s*\n\+\s*>\s*\n\s*<InfinityPill/,
    "InfinityPill must be mounted in a pointerEvents=\"box-none\" sibling View directly below </ComposerPanels>",
  );

  // ComposerPanels maxHeight must subtract the measured pill height when mounted.
  assert.match(
    patch,
    /\+\s*const hasInfinityPill = !props\.draftMode;\s*\n\+\s*const infinityPillHeight = useSharedValue\(0\);\s*\n\s*const composerPanelsHeightStyle = useAnimatedStyle\(\(\) => \(\{\s*\n-\s*maxHeight: pendingUserInputMaxHeight\.value \+ questionBottomInset,\s*\n\+\s*maxHeight: Math\.max\(\s*\n\+\s*0,\s*\n\+\s*pendingUserInputMaxHeight\.value \+\s*\n\+\s*questionBottomInset -\s*\n\+\s*\(hasInfinityPill \? infinityPillHeight\.value : 0\),\s*\n\+\s*\),/,
    "composerPanelsHeightStyle must subtract infinityPillHeight when the pill is mounted",
  );

  assert.match(
    patch,
    /\+                <View\s*\n\+                  pointerEvents="auto"\s*\n\+                  style=\{composerSlotHidden \? \{ display: "none" \} : undefined\}/,
  );
});

test("mo-0xg3dv: host-inclusive hit-test passes events beside pill and keeps composer, pill, and expanded sheet interactive", () => {
  const slotCss = read("src/composer-widget-slot.css");
  const pillCss = read("src/native-bottom-pill.css");

  // Confirm upstream T3 host stack + slot-parent wrapper rules exist with pass-through & sibling restore.
  assert.match(
    slotCss,
    /\[data-chat-composer-stack="true"\]:has\(> \* > \.t3-composer-widget-slot\),\s*\[data-chat-composer-stack="true"\] > :has\(> \.t3-composer-widget-slot\),\s*\[data-chat-composer-stack="true"\]:has\(> \.t3-composer-widget-slot\)\s*\{\s*pointer-events:\s*none;\s*\}/,
  );
  assert.match(
    slotCss,
    /\[data-chat-composer-stack="true"\] > :not\(:has\(> \.t3-composer-widget-slot\)\):not\(\.t3-composer-widget-slot\),\s*\[data-chat-composer-stack="true"\] > \* > :not\(\.t3-composer-widget-slot\)\s*\{\s*pointer-events:\s*auto;\s*\}/,
  );

  // Minimal DOM node helper for evaluating CSS pointer-events cascade across the host tree.
  const makeNode = (tag, { id = "", classes = [], attrs = {}, parent = null } = {}) => {
    const node = { tag, id, classes: new Set(classes), attrs, parent, children: [] };
    if (parent) parent.children.push(node);
    return node;
  };
  const hasClass = (el, cls) => el.classes.has(cls);
  const hasAttr = (el, name, value) => el.attrs[name] === value;

  // Build upstream T3 host tree matching apps/web (0.1.17 / 0.1.19) and review-pr270-r1/site/index.html.
  const overlay = makeNode("div", { classes: ["pointer-events-none"], attrs: { "data-chat-composer-overlay": "true" } });
  const lane = makeNode("div", { classes: ["chat-composer-lane"], parent: overlay });
  const stack = makeNode("div", {
    id: "stack",
    classes: ["pointer-events-auto"],
    attrs: { "data-chat-composer-stack": "true" },
    parent: lane,
  });
  const anchor = makeNode("div", { id: "anchor", classes: ["relative"], parent: stack });
  const slot = makeNode("div", { id: "slot", classes: ["t3-composer-widget-slot"], parent: anchor });
  const widgets = makeNode("div", { classes: ["t3-composer-pill-widgets"], parent: slot });
  const pillRoot = makeNode("div", { classes: ["t3-native-bottom-pill"], parent: widgets });
  const shell = makeNode("div", { id: "shell", classes: ["ast-shell"], parent: pillRoot });
  const panel = makeNode("div", { classes: ["ast-panel"], parent: shell });
  const panelRow = makeNode("button", { id: "row", parent: panel });
  const tabsWrap = makeNode("div", { classes: ["ast-tabs-wrap"], parent: shell });
  const pillBtn = makeNode("button", { id: "pillbtn", classes: ["ast-tab"], parent: tabsWrap });
  const approvals = makeNode("div", { id: "approvals", parent: anchor });
  const approvalBtn = makeNode("button", { id: "apprbtn", parent: approvals });
  const composerWrap = makeNode("div", { classes: ["relative"], parent: anchor });
  const surface = makeNode("div", { id: "surface", parent: composerWrap });
  const textarea = makeNode("textarea", { id: "ta", parent: surface });

  const hasChildSlot = (el) => el.children.some((c) => hasClass(c, "t3-composer-widget-slot"));
  const hasGrandchildSlot = (el) => el.children.some((c) => hasChildSlot(c));
  const isStack = (el) => hasAttr(el, "data-chat-composer-stack", "true");
  const isInAncestor = (el, pred) => {
    for (let cur = el.parent; cur; cur = cur.parent) {
      if (pred(cur)) return true;
    }
    return false;
  };

  // Extract rules declaring pointer-events from our CSS files so assertions reflect actual source rules.
  const hasDecl = (css, selectorPattern, value) => {
    const ruleRe = /([^{}]+)\{([^}]*)\}/g;
    for (const match of css.matchAll(ruleRe)) {
      if (selectorPattern.test(match[1]) && new RegExp(`pointer-events:\\s*${value}\\s*;`).test(match[2])) {
        return true;
      }
    }
    return false;
  };

  const rules = [
    // Host Tailwind utilities (specificity 0,1,0)
    { spec: 10, val: "none", match: (el) => hasClass(el, "pointer-events-none") },
    { spec: 10, val: "auto", match: (el) => hasClass(el, "pointer-events-auto") },
    // src/composer-widget-slot.css host wrapper pass-through rules (specificity 0,2,0)
    ...(hasDecl(slotCss, /\[data-chat-composer-stack="true"\]:has\(> \* > \.t3-composer-widget-slot\)/, "none")
      ? [{ spec: 20, val: "none", match: (el) => isStack(el) && hasGrandchildSlot(el) }]
      : []),
    ...(hasDecl(slotCss, /\[data-chat-composer-stack="true"\]:has\(> \.t3-composer-widget-slot\)/, "none")
      ? [{ spec: 20, val: "none", match: (el) => isStack(el) && hasChildSlot(el) }]
      : []),
    ...(hasDecl(slotCss, /\[data-chat-composer-stack="true"\] > :has\(> \.t3-composer-widget-slot\)/, "none")
      ? [{ spec: 20, val: "none", match: (el) => Boolean(el.parent && isStack(el.parent) && hasChildSlot(el)) }]
      : []),
    ...(hasDecl(slotCss, /\[data-chat-composer-stack="true"\] > :not\(:has\(> \.t3-composer-widget-slot\)\):not\(\.t3-composer-widget-slot\)/, "auto")
      ? [{ spec: 20, val: "auto", match: (el) => Boolean(el.parent && isStack(el.parent) && !hasChildSlot(el) && !hasClass(el, "t3-composer-widget-slot")) }]
      : []),
    ...(hasDecl(slotCss, /\[data-chat-composer-stack="true"\] > \* > :not\(\.t3-composer-widget-slot\)/, "auto")
      ? [{ spec: 20, val: "auto", match: (el) => Boolean(el.parent?.parent && isStack(el.parent.parent) && !hasClass(el, "t3-composer-widget-slot")) }]
      : []),
    // src/composer-widget-slot.css & src/native-bottom-pill.css slot/pill rules (specificity 0,1,0 / 0,2,0)
    ...(hasDecl(slotCss, /\.t3-composer-widget-slot\s*$/, "none")
      ? [{ spec: 10, val: "none", match: (el) => hasClass(el, "t3-composer-widget-slot") }]
      : []),
    ...(hasDecl(slotCss, /\.t3-composer-pill-widgets\s*$/, "none")
      ? [{ spec: 10, val: "none", match: (el) => hasClass(el, "t3-composer-pill-widgets") }]
      : []),
    ...(hasDecl(pillCss, /\.t3-native-bottom-pill\s*$/, "none")
      ? [{ spec: 10, val: "none", match: (el) => hasClass(el, "t3-native-bottom-pill") }]
      : []),
    ...(hasDecl(pillCss, /\.t3-native-bottom-pill\s+\.ast-shell\s*$/, "auto")
      ? [{ spec: 20, val: "auto", match: (el) => hasClass(el, "ast-shell") && isInAncestor(el, (a) => hasClass(a, "t3-native-bottom-pill")) }]
      : []),
  ];

  const computedPointerEvents = (el) => {
    let bestSpec = -1;
    let bestVal = null;
    for (const r of rules) {
      if (r.match(el) && r.spec >= bestSpec) {
        bestSpec = r.spec;
        bestVal = r.val;
      }
    }
    if (bestVal !== null) return bestVal;
    return el.parent ? computedPointerEvents(el.parent) : "auto";
  };

  // Empty space beside the pill must pass clicks, selection, and wheel through to #chat.
  for (const [label, el] of [
    ["[data-chat-composer-overlay]", overlay],
    ["[data-chat-composer-stack]", stack],
    ["#anchor (slot parent)", anchor],
    [".t3-composer-widget-slot", slot],
    [".t3-composer-pill-widgets", widgets],
    [".t3-native-bottom-pill", pillRoot],
  ]) {
    assert.equal(computedPointerEvents(el), "none", `${label} must pass pointer/wheel events through`);
  }

  // Interactive surfaces (pill, expanded sheet, approval panel, composer) must capture events.
  for (const [label, el] of [
    [".ast-shell", shell],
    [".ast-panel (expanded sheet)", panel],
    ["#row (sheet item)", panelRow],
    ["#pillbtn", pillBtn],
    ["#approvals", approvals],
    ["#apprbtn", approvalBtn],
    ["composer wrapper", composerWrap],
    ["#surface", surface],
    ["#ta (composer textarea)", textarea],
  ]) {
    assert.equal(computedPointerEvents(el), "auto", `${label} must remain interactive`);
  }
});
