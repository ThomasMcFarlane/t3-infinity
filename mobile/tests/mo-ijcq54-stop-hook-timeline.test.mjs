import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const SHARED_MODULE_URL = pathToFileURL(resolve("src/stop-hook-event.mjs")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "./stop-hook-event.mjs"
      && context.parentURL?.includes("/features/infinity/stopHookRow.ts")
    ) {
      return { url: SHARED_MODULE_URL, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { buildStopHookRowViewModel, resolveStopHookEvent } = await import(
  "../overlay/apps/mobile/src/features/infinity/stopHookRow.ts"
);
const { STOP_HOOK_COPY } = await import("../../src/stop-hook-event.mjs");

const SHARED_JSON = JSON.parse(readFileSync("mobile/shared.json", "utf8"));
const COMPONENT_SRC = readFileSync(
  "mobile/overlay/apps/mobile/src/features/infinity/StopHookRow.tsx",
  "utf8",
);

test("mobile shared.json includes src/stop-hook-event.mjs for byte-for-byte parity", () => {
  const entry = SHARED_JSON.shared.find((item) => item.from === "src/stop-hook-event.mjs");
  assert.ok(entry);
  assert.equal(entry.to, "apps/mobile/src/features/infinity/stop-hook-event.mjs");
});

test("resolveStopHookEvent handles full envelope, system.event fallback, and raw JSON text", () => {
  const direct = resolveStopHookEvent({
    envelope: {
      schema: "t3.event.v1",
      kind: "stop_hook.blocked",
      gateId: "artifacts-nudge",
      severity: "warning",
      reason: "Publish the report as HTML.",
      runId: "run-42",
      createdAt: "2026-12-31T12:00:00Z",
    },
  });
  assert.deepEqual(direct, {
    gateId: "artifacts-nudge",
    severity: "warning",
    reason: "Publish the report as HTML.",
    runId: "run-42",
    createdAt: "2026-12-31T12:00:00Z",
  });

  const sysEvent = resolveStopHookEvent({
    metadata: {
      envelope: {
        schema: "t3.event.v1",
        kind: "system.event",
        payload: {
          eventType: "stop_hook.blocked",
          gateId: "child-cleanup",
          reason: "Settle finished children.",
        },
      },
    },
  });
  assert.equal(sysEvent.gateId, "child-cleanup");
  assert.equal(sysEvent.severity, "block");

  const fromText = resolveStopHookEvent(
    {},
    JSON.stringify({ schema: "t3.event.v1", kind: "stop_hook.blocked", reason: "Inline text event" }),
  );
  assert.equal(fromText.reason, "Inline text event");
  assert.equal(resolveStopHookEvent({ text: "plain user message" }), null);
});

test("buildStopHookRowViewModel supports en-GB and th localization and expand/collapse toggle labels", () => {
  const event = {
    gateId: "orchestrator-settle",
    severity: "block",
    reason: "Settle subagent before finishing.",
    runId: "run-7",
    createdAt: "2026-12-31T12:30:00Z",
  };

  const enCollapsed = buildStopHookRowViewModel(event, { expanded: false, locale: "en-GB" });
  assert.equal(enCollapsed.label, "Stop hook blocked · orchestrator-settle");
  assert.equal(enCollapsed.toggleLabel, STOP_HOOK_COPY["en-GB"].showReason);
  assert.equal(enCollapsed.preview, event.reason);

  const thExpanded = buildStopHookRowViewModel(event, { expanded: true, locale: "th" });
  assert.equal(thExpanded.label, `${STOP_HOOK_COPY.th.label} · orchestrator-settle`);
  assert.equal(thExpanded.toggleLabel, STOP_HOOK_COPY.th.hideReason);
  assert.equal(thExpanded.metaRows[0].label, STOP_HOOK_COPY.th.gateLabel);
  assert.equal(thExpanded.metaRows[1].value, STOP_HOOK_COPY.th.severity.block);
});

test("StopHookRow.tsx stays compact, accessible, safe, and free of thick left accent borders", () => {
  assert.doesNotMatch(COMPONENT_SRC, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(COMPONENT_SRC, /borderLeftWidth\s*:\s*[34]/);
  assert.match(COMPONENT_SRC, /min-w-0/);
  assert.match(COMPONENT_SRC, /min-w-0 shrink font-mono/);
  assert.match(COMPONENT_SRC, /numberOfLines=\{1\}/);
  assert.match(COMPONENT_SRC, /ellipsizeMode="tail"/);
  assert.match(COMPONENT_SRC, /accessibilityState=\{\{ expanded \}\}/);
  assert.match(COMPONENT_SRC, /useState\(defaultExpanded\)/);
});

test("mobile patch wires StopHookRow and resolveStopHookEvent into ThreadFeed.tsx with locale", () => {
  const patch = readFileSync("mobile/patches/17-stop-hook-row.patch", "utf8");
  assert.match(patch, /\+\+\+ b\/apps\/mobile\/src\/features\/threads\/ThreadFeed\.tsx/);
  assert.match(patch, /import \{ StopHookRow \} from "\.\.\/infinity\/StopHookRow"/);
  assert.match(patch, /resolveStopHookEvent\(message, renderedText\)/);
  assert.match(patch, /<StopHookRow/);
  assert.match(patch, /locale=\{resolvePillLocale\(props\.locale\)\}/);
});

test("resolveStopHookEvent skips raw-text parsing for user-authored web messages", () => {
  const raw = JSON.stringify({
    schema: "t3.event.v1",
    kind: "stop_hook.blocked",
    gateId: "guard-test",
    reason: "Should be ignored for user-authored messages.",
  });
  assert.equal(resolveStopHookEvent({ creationSource: "web", text: raw }), null);
  assert.equal(resolveStopHookEvent({ creationSource: "web" }, raw), null);
  assert.equal(resolveStopHookEvent({ createdBy: "user", text: raw }), null);
  assert.equal(resolveStopHookEvent({ createdBy: "user" }, raw), null);
  assert.ok(resolveStopHookEvent({ creationSource: "mcp", text: raw }));
});

test("mobile patch skips StopHookRow when message has attachments or pendingAttachments", () => {
  const patch = readFileSync("mobile/patches/17-stop-hook-row.patch", "utf8");
  assert.match(patch, /Array\.isArray\(message\?\.attachments\) && message\.attachments\.length > 0/);
  assert.match(patch, /Array\.isArray\(message\?\.pendingAttachments\) && message\.pendingAttachments\.length > 0/);
  assert.match(patch, /isUser && !hasStopHookAttachments/);
});

test("buildStopHookRowViewModel severity lookup is prototype-safe for __proto__ and constructor", () => {
  for (const dangerous of ["__proto__", "constructor"]) {
    const vm = buildStopHookRowViewModel(
      { gateId: "g1", severity: dangerous, reason: "test", runId: "", createdAt: "" },
      { expanded: true, locale: "en-GB" },
    );
    const sevRow = vm.metaRows.find((r) => r.key === "severity");
    assert.ok(sevRow);
    assert.equal(typeof sevRow.value, "string");
    assert.equal(sevRow.value, dangerous);
    assert.notEqual(sevRow.value, Object.prototype);
    assert.notEqual(typeof sevRow.value, "function");
  }
});
