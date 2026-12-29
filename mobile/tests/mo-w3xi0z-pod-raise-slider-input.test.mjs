import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  SLIDER_THUMB_RADIUS,
  formatBytesAsGibInput,
  formatMillisAsCoresInput,
  isIntermediateNumericDraft,
  isResourceValueServerValid,
  locationXToRatio,
  nearestStopIndex,
  pageXToRatio,
  parseCoresInputToMillis,
  parseGibInputToBytes,
  shouldClaimSliderMove,
  sliderRatioToValue,
  snapResourceValueToServerRule,
  valueToSliderRatio,
} from "../overlay/apps/mobile/src/features/infinity/resourceSlider.ts";
import { getPillCopy } from "../overlay/apps/mobile/src/features/infinity/pillI18n.ts";

const GIB = 1024 ** 3;
const INFINITY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);

test("mo-w3xi0z: formatters produce human-readable GiB and cores values (never raw bytes)", () => {
  assert.equal(formatBytesAsGibInput(4 * GIB), "4");
  assert.equal(formatBytesAsGibInput(12.5 * GIB), "12.5");
  assert.equal(formatBytesAsGibInput(512 * 1024 ** 2), "0.5");
  assert.equal(formatBytesAsGibInput(0), "");

  assert.equal(formatMillisAsCoresInput(1000), "1");
  assert.equal(formatMillisAsCoresInput(2500), "2.5");
  assert.equal(formatMillisAsCoresInput(500), "0.5");
  assert.equal(formatMillisAsCoresInput(-1), "");
});

test("mo-w3xi0z: slider position <-> value snapping and clamping", () => {
  const memStops = [1 * GIB, 2 * GIB, 4 * GIB, 8 * GIB, 16 * GIB];
  assert.equal(SLIDER_THUMB_RADIUS, 9);
  assert.equal(locationXToRatio(-10, 200), 0);
  assert.equal(locationXToRatio(0, 200), 0);
  assert.equal(locationXToRatio(9, 200), 0);
  assert.equal(locationXToRatio(100, 200), 0.5);
  assert.equal(locationXToRatio(191, 200), 1);
  assert.equal(locationXToRatio(260, 200), 1);
  assert.equal(locationXToRatio(50, 0), 0);

  // Dragging past left/right edges using pageX - trackPageX clamps cleanly to [0, 1]
  assert.equal(pageXToRatio(20, 40, 200), 0);
  assert.equal(pageXToRatio(49, 40, 200), 0);
  assert.equal(pageXToRatio(140, 40, 200), 0.5);
  assert.equal(pageXToRatio(231, 40, 200), 1);
  assert.equal(pageXToRatio(320, 40, 200), 1);

  // Vertical scroll starting on slider must not claim drag move
  assert.equal(shouldClaimSliderMove(2, 18), false);
  assert.equal(shouldClaimSliderMove(4, 1), false);
  assert.equal(shouldClaimSliderMove(12, 12), false);
  assert.equal(shouldClaimSliderMove(14, 3), true);
  assert.equal(shouldClaimSliderMove(-14, 2), true);

  assert.equal(sliderRatioToValue(0, memStops, 1 * GIB, 16 * GIB), 1 * GIB);
  assert.equal(sliderRatioToValue(0.5, memStops, 1 * GIB, 16 * GIB), 4 * GIB);
  assert.equal(sliderRatioToValue(1, memStops, 1 * GIB, 16 * GIB), 16 * GIB);
  assert.equal(sliderRatioToValue(1.4, memStops, 1 * GIB, 16 * GIB), 16 * GIB);
  assert.equal(sliderRatioToValue(-0.3, memStops, 1 * GIB, 16 * GIB), 1 * GIB);

  assert.equal(valueToSliderRatio(4 * GIB, memStops), 0.5);
  assert.equal(nearestStopIndex(memStops, 3.8 * GIB), 2);
});

test("mo-w3xi0z: manual GiB and cores parsing, intermediate typing, and clamping", () => {
  assert.equal(isIntermediateNumericDraft(""), true);
  assert.equal(isIntermediateNumericDraft("12."), true);
  assert.equal(isIntermediateNumericDraft("1.0"), true);
  assert.equal(isIntermediateNumericDraft("12.5"), false);

  const memBounds = { minBytes: 1 * GIB, maxBytes: 16 * GIB };
  assert.deepEqual(parseGibInputToBytes("12", memBounds), { ok: true, value: 12 * GIB, clamped: false, snapped: false });
  assert.deepEqual(parseGibInputToBytes("12.5", memBounds), { ok: true, value: Math.round(12.5 * GIB), clamped: false, snapped: false });
  assert.deepEqual(parseGibInputToBytes("12,5", memBounds), { ok: true, value: Math.round(12.5 * GIB), clamped: false, snapped: false });
  assert.deepEqual(parseGibInputToBytes("32", memBounds), { ok: false, reason: "range" });
  assert.deepEqual(parseGibInputToBytes("32", memBounds, { clamp: true }), { ok: true, value: 16 * GIB, clamped: true, snapped: true });
  assert.deepEqual(parseGibInputToBytes("0.25", memBounds, { clamp: true }), { ok: true, value: 1 * GIB, clamped: true, snapped: true });
  assert.deepEqual(parseGibInputToBytes("", memBounds), { ok: false, reason: "empty" });
  assert.deepEqual(parseGibInputToBytes("abc", memBounds), { ok: false, reason: "invalid" });
  assert.deepEqual(parseGibInputToBytes("9.9.9", memBounds), { ok: false, reason: "invalid" });

  const cpuBounds = { minMilli: 500, maxMilli: 8000 };
  assert.deepEqual(parseCoresInputToMillis("4", cpuBounds), { ok: true, value: 4000, clamped: false, snapped: false });
  assert.deepEqual(parseCoresInputToMillis("1.5", cpuBounds), { ok: true, value: 1500, clamped: false, snapped: false });
  assert.deepEqual(parseCoresInputToMillis("12", cpuBounds), { ok: false, reason: "range" });
  assert.deepEqual(parseCoresInputToMillis("12", cpuBounds, { clamp: true }), { ok: true, value: 8000, clamped: true, snapped: true });
  assert.deepEqual(parseCoresInputToMillis("0.1", cpuBounds, { clamp: true }), { ok: true, value: 500, clamped: true, snapped: true });
  assert.deepEqual(parseCoresInputToMillis("", cpuBounds), { ok: false, reason: "empty" });
  assert.deepEqual(parseCoresInputToMillis("9.9.9", cpuBounds), { ok: false, reason: "invalid" });
});

test("mo-w3xi0z: server step alignment snaps typed values to min + n*step, requested, or max", () => {
  const memSpec = {
    min: 1 * GIB,
    max: 16 * GIB,
    step: 1 * GIB,
    requested: 8 * GIB,
  };
  assert.equal(isResourceValueServerValid(8 * GIB, memSpec), true);
  assert.equal(isResourceValueServerValid(Math.round(12.3 * GIB), memSpec), false);
  assert.equal(snapResourceValueToServerRule(Math.round(12.3 * GIB), memSpec), 12 * GIB);

  const memDecimalSpec = {
    min: 1_000_000_000,
    max: 8_000_000_000,
    step: 1_000_000_000,
    requested: 4_000_000_000,
  };
  assert.equal(isResourceValueServerValid(8_000_000_000, memDecimalSpec), true);
  assert.equal(
    parseGibInputToBytes("7.45", {
      minBytes: memDecimalSpec.min,
      maxBytes: memDecimalSpec.max,
      stepBytes: memDecimalSpec.step,
      requestedBytes: memDecimalSpec.requested,
    }, { snap: true }).value,
    8_000_000_000,
  );

  const cpuSpec = {
    min: 500,
    max: 8000,
    step: 500,
    requested: 4000,
  };
  assert.equal(isResourceValueServerValid(2200, cpuSpec), false);
  assert.equal(snapResourceValueToServerRule(2200, cpuSpec), 2000);
  assert.equal(
    parseCoresInputToMillis("2.2", {
      minMilli: cpuSpec.min,
      maxMilli: cpuSpec.max,
      stepMilli: cpuSpec.step,
      requestedMilli: cpuSpec.requested,
    }, { snap: true }).value,
    2000,
  );

  // Unaligned requested and max are both accepted
  const unalignedSpec = { min: 1000, max: 5300, step: 500, requested: 2250 };
  assert.equal(isResourceValueServerValid(2250, unalignedSpec), true);
  assert.equal(isResourceValueServerValid(5300, unalignedSpec), true);
  assert.equal(snapResourceValueToServerRule(2250, unalignedSpec), 2250);
  assert.equal(snapResourceValueToServerRule(5300, unalignedSpec), 5300);

  // Blocker 1: min = 0 counts steps from real min (0), never from 1, and excludes 0 output
  const zeroMinCpuSpec = { min: 0, max: 8000, step: 500, requested: 1000 };
  assert.equal(isResourceValueServerValid(0, zeroMinCpuSpec), false);
  assert.equal(isResourceValueServerValid(3000, zeroMinCpuSpec), true);
  assert.equal(isResourceValueServerValid(3001, zeroMinCpuSpec), false);
  assert.equal(snapResourceValueToServerRule(3000, zeroMinCpuSpec), 3000);
  assert.equal(snapResourceValueToServerRule(100, zeroMinCpuSpec), 500);
  assert.deepEqual(
    parseCoresInputToMillis(
      "3",
      { minMilli: 0, maxMilli: 8000, stepMilli: 500, requestedMilli: 1000 },
      { snap: true },
    ),
    { ok: true, value: 3000, clamped: false, snapped: false },
  );
  assert.deepEqual(
    parseCoresInputToMillis(
      "0.1",
      { minMilli: 0, maxMilli: 8000, stepMilli: 500, requestedMilli: 1000 },
      { clamp: true, snap: true },
    ),
    { ok: true, value: 500, clamped: false, snapped: true },
  );

  const zeroMinMemSpec = { min: 0, max: 16 * GIB, step: 1 * GIB, requested: 4 * GIB };
  assert.equal(isResourceValueServerValid(0, zeroMinMemSpec), false);
  assert.equal(isResourceValueServerValid(9 * GIB, zeroMinMemSpec), true);
  assert.equal(isResourceValueServerValid(9 * GIB + 1, zeroMinMemSpec), false);
  assert.equal(snapResourceValueToServerRule(9 * GIB, zeroMinMemSpec), 9 * GIB);
  assert.deepEqual(
    parseGibInputToBytes(
      "9",
      { minBytes: 0, maxBytes: 16 * GIB, stepBytes: 1 * GIB, requestedBytes: 4 * GIB },
      { snap: true },
    ),
    { ok: true, value: 9 * GIB, clamped: false, snapped: false },
  );

  // Medium 5: retyping exact 3-decimal displayed min/max strings maps directly to min/max
  assert.equal(formatBytesAsGibInput(8_000_000_000), "7.451");
  assert.equal(formatBytesAsGibInput(1_000_000_000), "0.931");
  const decBounds = {
    minBytes: 1_000_000_000,
    maxBytes: 8_000_000_000,
    stepBytes: 1_000_000_000,
    requestedBytes: 4_000_000_000,
  };
  assert.deepEqual(parseGibInputToBytes("7.451", decBounds), {
    ok: true,
    value: 8_000_000_000,
    clamped: false,
    snapped: false,
  });
  assert.deepEqual(parseGibInputToBytes("0.931", decBounds), {
    ok: true,
    value: 1_000_000_000,
    clamped: false,
    snapped: false,
  });
  assert.deepEqual(parseGibInputToBytes("7.452", decBounds), { ok: false, reason: "range" });
  assert.deepEqual(parseGibInputToBytes("0.930", decBounds), { ok: false, reason: "range" });
});

test("mo-w3xi0z: Android QuestionDetail wires scroll-friendly PanResponder slider and editable GiB/cores inputs", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /PanResponder\.create/);
  assert.match(src, /onStartShouldSetPanResponder:\s*\(\)\s*=>\s*false/);
  assert.match(src, /onPanResponderTerminationRequest:\s*\(\)\s*=>\s*!s\.didDrag/);
  assert.match(src, /onShouldBlockNativeResponder:\s*\(\)\s*=>\s*s\.didDrag/);
  assert.match(src, /trackPageX\s*=\s*pageX - locationX/);
  assert.match(src, /pageXToRatio\(pageX,\s*s\.trackPageX,\s*width\)/);
  assert.match(src, /shouldClaimSliderMove\(gs\.dx, gs\.dy\)/);
  assert.match(src, /onPanResponderRelease/);
  assert.match(src, /sliderController\.applyTap/);
  assert.match(src, /const \[memoryDraft, setMemoryDraft\] = useState<string \| null>\(null\)/);
  assert.match(src, /const \[cpuDraft, setCpuDraft\] = useState<string \| null>\(null\)/);
  assert.match(src, /ResourceTrackSlider/);
  assert.match(src, /keyboardType="decimal-pad"/);
  assert.match(src, /pillCopy\.memoryInputLabel/);
  assert.match(src, /pillCopy\.cpuInputLabel/);
  assert.match(src, /pillCopy\.checkGrantControls/);
  assert.match(src, /pillCopy\.resourceAdjustedNotice/);
  assert.match(src, /formatMillisAsCoresInput\(cpuSpec\.minMilli\)\s*\|\|\s*"0"/);
  assert.match(src, /formatMillisAsCoresInput\(cpuSpec\.maxMilli\)\s*\|\|\s*"0"/);
  assert.match(src, /grantedOverrides\.memory_bytes = resolvedMemoryBytes/);
  assert.match(src, /grantedOverrides\.cpu_millis = resolvedCpuMillis/);
});

test("mo-w3xi0z: Android pillI18n provides en-GB and th strings for resource inputs and errors", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  assert.equal(en.memoryInputLabel, "Memory (GiB)");
  assert.equal(en.cpuInputLabel, "CPU (cores)");
  assert.match(en.resourceRangeError("1 GiB", "16 GiB"), /1 GiB.*16 GiB/);
  assert.match(en.resourceAdjustedNotice("memory", "13 GiB"), /13 GiB/);
  assert.equal(en.checkGrantControls, "Check the grant controls and expiry.");
  assert.equal(th.memoryInputLabel, "หน่วยความจำ (GiB)");
  assert.equal(th.cpuInputLabel, "ซีพียู (คอร์)");
  assert.match(th.resourceRangeError("1 GiB", "16 GiB"), /กรุณาระบุค่าระหว่าง 1 GiB ถึง 16 GiB/);
  assert.match(th.resourceNumberInvalid, /ตัวเลข/);
  assert.match(th.resourceAdjustedNotice("หน่วยความจำ", "13 GiB"), /13 GiB/);
  assert.match(th.checkGrantControls, /ตรวจสอบ/);
});
