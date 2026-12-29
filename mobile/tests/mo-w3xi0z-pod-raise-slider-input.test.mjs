import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  formatBytesAsGibInput,
  formatMillisAsCoresInput,
  isIntermediateNumericDraft,
  locationXToRatio,
  nearestStopIndex,
  parseCoresInputToMillis,
  parseGibInputToBytes,
  sliderRatioToValue,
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
  assert.equal(locationXToRatio(-10, 200), 0);
  assert.equal(locationXToRatio(0, 200), 0);
  assert.equal(locationXToRatio(100, 200), 0.5);
  assert.equal(locationXToRatio(260, 200), 1);
  assert.equal(locationXToRatio(50, 0), 0);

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
  assert.deepEqual(parseGibInputToBytes("12", memBounds), { ok: true, value: 12 * GIB, clamped: false });
  assert.deepEqual(parseGibInputToBytes("12.5", memBounds), { ok: true, value: Math.round(12.5 * GIB), clamped: false });
  assert.deepEqual(parseGibInputToBytes("12,5", memBounds), { ok: true, value: Math.round(12.5 * GIB), clamped: false });
  assert.deepEqual(parseGibInputToBytes("32", memBounds), { ok: false, reason: "invalid" });
  assert.deepEqual(parseGibInputToBytes("32", memBounds, { clamp: true }), { ok: true, value: 16 * GIB, clamped: true });
  assert.deepEqual(parseGibInputToBytes("0.25", memBounds, { clamp: true }), { ok: true, value: 1 * GIB, clamped: true });
  assert.deepEqual(parseGibInputToBytes("", memBounds), { ok: false, reason: "empty" });
  assert.deepEqual(parseGibInputToBytes("abc", memBounds), { ok: false, reason: "invalid" });

  const cpuBounds = { minMilli: 500, maxMilli: 8000 };
  assert.deepEqual(parseCoresInputToMillis("4", cpuBounds), { ok: true, value: 4000, clamped: false });
  assert.deepEqual(parseCoresInputToMillis("1.5", cpuBounds), { ok: true, value: 1500, clamped: false });
  assert.deepEqual(parseCoresInputToMillis("12", cpuBounds), { ok: false, reason: "invalid" });
  assert.deepEqual(parseCoresInputToMillis("12", cpuBounds, { clamp: true }), { ok: true, value: 8000, clamped: true });
  assert.deepEqual(parseCoresInputToMillis("0.1", cpuBounds, { clamp: true }), { ok: true, value: 500, clamped: true });
  assert.deepEqual(parseCoresInputToMillis("", cpuBounds), { ok: false, reason: "empty" });
});

test("mo-w3xi0z: Android QuestionDetail wires PanResponder draggable slider and editable GiB/cores inputs", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /PanResponder\.create/);
  assert.match(src, /onPanResponderTerminationRequest:\s*\(\)\s*=>\s*false/);
  assert.match(src, /ResourceTrackSlider/);
  assert.match(src, /keyboardType="decimal-pad"/);
  assert.match(src, /pillCopy\.memoryInputLabel/);
  assert.match(src, /pillCopy\.cpuInputLabel/);
  assert.match(src, /grantedOverrides\.memory_bytes = memoryBytes/);
  assert.match(src, /grantedOverrides\.cpu_millis = cpuMillis/);
});

test("mo-w3xi0z: Android pillI18n provides en-GB and th strings for resource inputs and errors", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  assert.equal(en.memoryInputLabel, "Memory (GiB)");
  assert.equal(en.cpuInputLabel, "CPU (cores)");
  assert.match(en.resourceRangeError("1 GiB", "16 GiB"), /1 GiB.*16 GiB/);
  assert.equal(th.memoryInputLabel, "หน่วยความจำ (GiB)");
  assert.equal(th.cpuInputLabel, "ซีพียู (คอร์)");
  assert.match(th.resourceRangeError("1 GiB", "16 GiB"), /กรุณาระบุค่าระหว่าง 1 GiB ถึง 16 GiB/);
  assert.match(th.resourceNumberInvalid, /ตัวเลข/);
});
