import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  formatWatchedTaskBadge,
  getWatchedTaskBadgeTone,
  getWatchedTasksCopy,
  partitionWatchedIssues,
  resolveWatchedTasksLocale,
  safeWatchedTaskUrl,
} from "../overlay/apps/mobile/src/features/infinity/watchedTasks.ts";

const OVERLAY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);
const readOverlay = (name) => readFileSync(new URL(name, OVERLAY_DIR), "utf8");

describe("Android Watched Tasks helpers and parity (mo-aenf56)", () => {
  it("supports en-GB and th i18n and explicit text status badges", () => {
    assert.equal(resolveWatchedTasksLocale("en-GB"), "en-GB");
    assert.equal(resolveWatchedTasksLocale("th-TH"), "th");
    assert.equal(resolveWatchedTasksLocale(null), "en-GB");

    assert.equal(getWatchedTasksCopy("en-GB").title, "Watched tasks");
    assert.equal(getWatchedTasksCopy("th").title, "งานที่ติดตาม");
    assert.equal(getWatchedTasksCopy("en-GB").completedToggle(2), "Completed (2)");
    assert.equal(getWatchedTasksCopy("th").completedToggle(2), "เสร็จสิ้น (2)");

    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "en-GB"), "In Progress · P1");
    assert.equal(formatWatchedTaskBadge("ready_for_test", "P0", "en-GB"), "Ready for Test · P0");
    assert.equal(formatWatchedTaskBadge("done", "P1", "en-GB"), "Done · P1");
    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "th"), "กำลังดำเนินการ · P1");
    assert.equal(getWatchedTaskBadgeTone("in_progress"), "active");
    assert.equal(getWatchedTaskBadgeTone("done"), "done");
  });

  it("partitions completed items and validates safe https origin URLs", () => {
    const { active, completed } = partitionWatchedIssues([
      { id: "1", status: "in_progress" },
      { id: "2", status: "done" },
      { id: "3", status: "cancelled" },
    ]);
    assert.deepEqual(active.map((i) => i.id), ["1"]);
    assert.deepEqual(completed.map((i) => i.id), ["2", "3"]);

    assert.equal(
      safeWatchedTaskUrl("https://momento.example/issues/mo-aenf56", "https://momento.example"),
      "https://momento.example/issues/mo-aenf56",
    );
    assert.equal(
      safeWatchedTaskUrl("https://evil.example/issues/mo-aenf56", "https://momento.example"),
      null,
    );
    assert.equal(safeWatchedTaskUrl("javascript:alert(1)", "https://momento.example"), null);
  });

  it("keeps mobile overlay component and hook wired to shared momento-api-client contract", () => {
    const hook = readOverlay("useWatchedTasks.ts");
    assert.match(hook, /sharedClient\.fetchWatchedIssues/);
    assert.match(hook, /sharedClient\.getCachedWatchedIssues/);
    assert.match(hook, /isWatchedIssueRefreshEvent/);
    assert.match(hook, /setSyncPaused\(true\)/);

    const panel = readOverlay("WatchedTasksPanel.tsx");
    assert.match(panel, /formatWatchedTaskBadge/);
    assert.match(panel, /safeWatchedTaskUrl/);
    assert.match(panel, /Linking\.openURL/);
    assert.match(panel, /minWidth:\s*0/);
    assert.match(panel, /flexShrink:\s*1/);
    assert.match(panel, /accessibilityState=\{\{\s*expanded:\s*completedExpanded\s*\}\}/);
    assert.match(panel, /copy\.completedToggle/);
  });
});
