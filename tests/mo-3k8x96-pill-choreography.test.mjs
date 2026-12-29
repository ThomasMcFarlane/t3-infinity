import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("mo-3k8x96: Desktop CSS defines snappy two-stage open/close choreography without clipping", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  // Stage 1 open: expand sideways outward from centre
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-opening-x\s*\{[^}]*animation:\s*ast-expand-x\s+120ms/s);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-opening-x\s*>\s*\.ast-panel\s*\{[^}]*max-height:\s*0;/s);
  // Stage 2 open: expand upward from bottom center
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-opening-y\s*>\s*\.ast-panel\s*\{[^}]*animation:\s*ast-expand-y\s+120ms/s);
  // Stage 1 close: collapse downward first
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-collapsing\.is-closing-y\s*>\s*\.ast-panel\s*\{[^}]*animation:\s*ast-collapse-y\s+120ms/s);
  // Stage 2 close: collapse horizontally back into centre
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-collapsing\.is-closing-x\s*\{[^}]*animation:\s*ast-collapse-x\s+120ms/s);

  // Keyframes exist for all 4 stages
  for (const name of ["ast-expand-x", "ast-expand-y", "ast-collapse-y", "ast-collapse-x"]) {
    assert.match(css, new RegExp(`@keyframes\\s+${name}\\s*\\{`), `missing @keyframes ${name}`);
  }

  // Stacking isolation and horizontal clip safety
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell:not\(\.is-closed\)\s*\{[^}]*isolation:\s*isolate;/s);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-tabs-wrap\s*\{[^}]*overflow-x:\s*clip;/s);

  // Reduced motion disables all two-stage animations and clip-path
  const reduced = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(reduced, /\.is-opening-x/);
  assert.match(reduced, /\.is-opening-y/);
  assert.match(reduced, /\.is-closing-y/);
  assert.match(reduced, /\.is-closing-x/);
  assert.match(reduced, /animation:\s*none;/);
  assert.match(reduced, /clip-path:\s*none;/);
});

test("mo-3k8x96: Desktop nextPillChoreographyStage enforces open (X->Y) and close (Y->X) order", async () => {
  const { nextPillChoreographyStage, PILL_STAGE_DURATION_MS } = await import(
    "../src/native-bottom-pill.mjs"
  );
  assert.ok(PILL_STAGE_DURATION_MS >= 100 && PILL_STAGE_DURATION_MS <= 150, "stage duration must be snappy (100-150ms)");

  // Open choreography: closed -> opening-x -> opening-y -> open
  assert.equal(nextPillChoreographyStage("closed", "open"), "opening-x");
  assert.equal(nextPillChoreographyStage("opening-x", "open"), "opening-y");
  assert.equal(nextPillChoreographyStage("opening-y", "open"), "open");

  // Close choreography: open -> closing-y -> closing-x -> closed
  assert.equal(nextPillChoreographyStage("open", "close"), "closing-y");
  assert.equal(nextPillChoreographyStage("closing-y", "close"), "closing-x");
  assert.equal(nextPillChoreographyStage("closing-x", "close"), "closed");

  // Mid-flight rapid toggles reverse cleanly
  assert.equal(nextPillChoreographyStage("opening-x", "close"), "closing-y");
  assert.equal(nextPillChoreographyStage("closing-y", "open"), "opening-x");
  assert.equal(nextPillChoreographyStage("closing-x", "open"), "opening-x");
});

test("mo-3k8x96: Desktop locks measured height on close so open question never jumps to max viewport height", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  const mjs = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");

  // ast-collapse-y must start from --ast-collapse-height instead of 72vh/100dvh
  const collapseKf = css.match(/@keyframes\s+ast-collapse-y\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(collapseKf, /max-height:\s*var\(--ast-collapse-height,/);
  assert.doesNotMatch(collapseKf, /72vh|100dvh/);

  // is-closing-y must disable competing CSS transition and lock max-height to measured height
  assert.match(
    css,
    /\.ast-shell\.is-collapsing\.is-closing-y\s*>\s*\.ast-panel\s*\{[^}]*max-height:\s*var\(--ast-collapse-height,[^}]*transition:\s*none;/s,
  );

  // JS measures rendered height onto --ast-collapse-height before setting closing-y
  assert.match(
    mjs,
    /getBoundingClientRect\?\.\(\)\.height[\s\S]{0,160}setProperty\?\.\("--ast-collapse-height",\s*`\$\{measuredHeight\}px`\)[\s\S]{0,200}setMotionStage\("closing-y"\)/,
  );
  // Clears --ast-collapse-height when returning to closed / opening
  assert.match(mjs, /removeProperty\?\.\("--ast-collapse-height"\)/);
});

test("mo-3k8x96: Desktop eliminates opacity-0 flash on open", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(
    css,
    /\.ast-shell\[data-pill-stage="open"\]\s*>\s*\.ast-panel\.is-fade[\s\S]*?animation:\s*none;\s*opacity:\s*1;/,
  );
});

test("mo-3k8x96: Desktop enforces Working list 208px height cap during opening-y and open", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  // Working list and fixed-h set --ast-expand-max-height: 208px
  assert.match(css, /\.ast-shell\.is-working-list\s*\{[^}]*--ast-expand-max-height:\s*208px;/s);
  assert.match(css, /\.ast-panel\.is-fixed-h\s*\{[^}]*--ast-expand-max-height:\s*208px;/s);

  // ast-expand-y uses --ast-expand-max-height rather than hardcoded 72vh
  const expandKf = css.match(/@keyframes\s+ast-expand-y\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(expandKf, /max-height:\s*var\(--ast-expand-max-height,/);
});

test("mo-3k8x96: Desktop thread switch resets choreography cleanly without leaving skipNextTransitionRef stale", () => {
  const mjs = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(mjs, /const\s+prevChatKeyForMotionRef\s*=\s*useRef\(chatKey\)/);
  assert.match(mjs, /const\s+threadChanged\s*=\s*prevChatKeyForMotionRef\.current\s*!==\s*chatKey/);
  // Thread switch effect must not arm skipNextTransitionRef = true
  const threadSwitchBlock = mjs.match(
    /if\s*\(prevChatKeyRef\.current\s*!==\s*chatKey\)\s*\{([\s\S]*?)setFeedState\(EMPTY_FEED_STATE\);/,
  )?.[1] ?? "";
  assert.match(threadSwitchBlock, /skipNextTransitionRef\.current\s*=\s*false;/);
  assert.doesNotMatch(threadSwitchBlock, /skipNextTransitionRef\.current\s*=\s*true;/);
});
