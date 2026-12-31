import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const PILL_BAR_PATH = "mobile/overlay/apps/mobile/src/features/infinity/PillBar.tsx";
const DESKTOP_PILL_PATH = "src/native-bottom-pill.mjs";

test("mo-xtph1x: ActiveAgentRing wraps ProviderIcon concentrically with spinning green arc and no standalone ActivityIndicator", () => {
  const bar = readFileSync(PILL_BAR_PATH, "utf8");

  // Zero standalone ActivityIndicator anywhere in PillBar
  assert.doesNotMatch(bar, /\bActivityIndicator\b/, "PillBar must not render a separate standalone ActivityIndicator");

  // Concentric ActiveAgentRing uses Reanimated rotation around center
  assert.match(bar, /function ActiveAgentRing\(/);
  assert.match(bar, /testID="pill-active-agent-ring"/);
  assert.match(bar, /testID="pill-active-agent-ring-arc"/);
  assert.match(bar, /testID="pill-active-agent-ring-mark"/);
  assert.match(bar, /withRepeat\(\s*withTiming\(360,/);
  assert.match(bar, /useReduceMotion\(\)/);
  assert.match(bar, /strokeLinecap="round"/);
  assert.match(bar, /strokeDasharray=/);
  assert.match(bar, /StyleSheet\.absoluteFill/);
  assert.match(bar, /zIndex:\s*1/);

  // Track colour is green only when running, neutral muted when idle (fleet-active parity with desktop)
  assert.match(bar, /const trackColor = running\s*\?\s*\(dark \? "rgba\(57, 198, 120, 0\.36\)" : "rgba\(22, 128, 66, 0\.36\)"\)\s*:\s*\(dark \? "rgba\(255, 255, 255, 0\.22\)" : "rgba\(0, 0, 0, 0\.20\)"\);/);
  assert.match(bar, /\{running && \(\s*<Animated\.View\s+testID="pill-active-agent-ring-arc"/);

  // Both compact and regular ActivityLabel wrap ProviderIcon inside ActiveAgentRing
  const compactBlock = bar.match(/if \(running && compact\) \{[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.match(compactBlock, /<ActiveAgentRing size=\{22\} running reduceMotion=\{reduceMotion\}>[\s\S]*?<ProviderIcon provider=\{provider\} size=\{12\} \/>[\s\S]*?<\/ActiveAgentRing>/);
  assert.match(bar, /<ActiveAgentRing size=\{24\} running=\{running\} reduceMotion=\{reduceMotion\}>[\s\S]*?<ProviderIcon provider=\{provider\} size=\{14\} \/>[\s\S]*?<\/ActiveAgentRing>/);

  // No static border-emerald-500 ring left behind
  assert.doesNotMatch(bar, /border-emerald-500/);
  // No thick left accent borders
  assert.doesNotMatch(bar, /border-l-[234]|borderLeftWidth:\s*[234]/);
});

test("mo-xtph1x: Android PillBar hides chevron while collapsed and only renders collapse chevron when expanded", () => {
  const bar = readFileSync(PILL_BAR_PATH, "utf8");

  assert.match(bar, /\{expanded && toggle && \(/);
  assert.doesNotMatch(bar, /accessibilityLabel=\{expanded \? "Collapse alerts" : "Expand alerts"\}/);
  assert.match(bar, /accessibilityLabel="Collapse alerts"/);
  assert.match(bar, /accessibilityState=\{\{ expanded: true \}\}/);
  assert.match(bar, /onPress=\{toggle\}/);
  // Down-chevron path only (collapse)
  assert.match(bar, /d="M5 9l7 7 7-7"/);
  assert.doesNotMatch(bar, /M5 15l7-7 7 7/);
});

test("mo-xtph1x: desktop bottom pill hides chevron while collapsed and only renders collapse chevron when expanded", () => {
  const desktop = readFileSync(DESKTOP_PILL_PATH, "utf8");

  assert.match(desktop, /\.\.\.\(effectiveExpanded && tabItems\.length \? \[jsx\("button", \{\s*type: "button",\s*className: "ast-chev"/);
  assert.match(desktop, /"data-t3-pill-toggle": "true"/);
  assert.match(desktop, /"aria-expanded": "true"/);
});
