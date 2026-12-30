import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  formatWatchedLeaseState,
  formatWatchedTaskBadge,
  formatWatchedTaskEta,
  formatWatchedTaskPriority,
  getWatchedIssueLeaseSummary,
  getWatchedTaskBadgeTone,
  getWatchedTaskPriorityTone,
  getWatchedTaskProgressRing,
  getWatchedTasksCopy,
  isWatchedIssueLeaseExpired,
  partitionWatchedIssues,
  resolveWatchedTasksLocale,
  safeWatchedTaskUrl,
} from "../overlay/apps/mobile/src/features/infinity/watchedTasks.ts";

const OVERLAY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);
const PATCH_PATH = new URL("../patches/08-watched-tasks.patch", import.meta.url);
const VERIFY_PATH = new URL("../scripts/verify.mjs", import.meta.url);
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
    assert.equal(getWatchedTasksCopy("en-GB").tasksPillLabel, "Tasks");
    assert.equal(getWatchedTasksCopy("th").tasksPillLabel, "งาน");
    assert.equal(getWatchedTasksCopy("en-GB").tasksPillAccessibilityLabel, "watched tasks");
    assert.equal(getWatchedTasksCopy("th").tasksPillAccessibilityLabel, "งานที่ติดตาม");
    assert.doesNotMatch(getWatchedTasksCopy("en-GB").tasksPillAccessibilityLabel, /agents/i);

    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "en-GB"), "In Progress · P1");
    assert.equal(formatWatchedTaskBadge("ready_for_test", "P0", "en-GB"), "Ready for Test · P0");
    assert.equal(formatWatchedTaskBadge("blocked_on_owner", "P0", "en-GB"), "Waiting for owner · P0");
    assert.equal(formatWatchedTaskBadge("blocked_on_owner", "P0", "th"), "รอเจ้าของ · P0");
    assert.equal(formatWatchedTaskBadge("superseded", null, "en-GB"), "Superseded");
    assert.equal(formatWatchedTaskBadge("superseded", null, "th"), "ถูกแทนที่");
    assert.equal(formatWatchedTaskBadge("parked", null, "en-GB"), "Parked");
    assert.equal(formatWatchedTaskBadge("parked", null, "th"), "พักไว้");
    assert.equal(formatWatchedTaskBadge("done", "P1", "en-GB"), "Done · P1");
    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "th"), "กำลังดำเนินการ · P1");
    assert.equal(getWatchedTaskBadgeTone("in_progress"), "active");
    assert.equal(getWatchedTaskBadgeTone("done"), "done");
    assert.equal(getWatchedTaskBadgeTone("superseded"), "done");
    assert.equal(getWatchedTaskBadgeTone("parked"), "waiting");
  });

  it("partitions completed items (incl. superseded) using real WatchedIssueSummary shape and validates URLs", () => {
    const { active, completed } = partitionWatchedIssues([
      { issue_id: "alpha-250", ref: "0.250", status: "in_progress" },
      { issue_id: "beta-250", ref: "0.250", status: "parked" },
      { issue_id: "noref-1", ref: null, status: "superseded" },
      { issue_id: "done-1", ref: "mo-done1", status: "done" },
    ]);
    assert.deepEqual(active.map((i) => i.issue_id), ["alpha-250", "beta-250"]);
    assert.deepEqual(completed.map((i) => i.issue_id), ["noref-1", "done-1"]);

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

  it("mounts WatchedTasksPanel via numbered mobile patch, keeps ThreadFeed gated, and keeps pill touch entry ungated for non-draft threads", () => {
    const patch = readFileSync(PATCH_PATH, "utf8");
    assert.match(patch, /a\/apps\/mobile\/src\/features\/threads\/ThreadAgentsSheet\.tsx/);
    assert.match(patch, /import \{ WatchedTasksPanel \} from "\.\.\/infinity\/WatchedTasksPanel"/);
    assert.match(patch, /<WatchedTasksPanel key=\{target\.threadId\} threadId=\{target\.threadId\}/);
    assert.match(patch, /a\/apps\/mobile\/src\/features\/threads\/ThreadDetailScreen\.tsx/);
    assert.match(patch, /import \{ getWatchedTasksCopy, resolveWatchedTasksLocale \} from "\.\.\/infinity\/watchedTasks"/);
    assert.match(patch, /-  const agentsSegment = hasSubagents \? resolveSubagentPillSegment\(turnSubagents, messages\) : null;/);
    assert.match(patch, /\+    props\.draftMode \|\| !props\.selectedThreadDetailRef/);
    assert.match(patch, /\+          label: watchedTasksCopy\.tasksPillLabel,/);
    assert.match(patch, /\+          accessibilityLabel: watchedTasksCopy\.tasksPillAccessibilityLabel,/);
    assert.doesNotMatch(patch, /-    onOpenAgents: hasSubagents/);
    assert.match(patch, /Agents & Tasks/);

    const verifyScript = readFileSync(VERIFY_PATH, "utf8");
    assert.match(verifyScript, /ThreadAgentsSheet\.tsx/);
    assert.match(verifyScript, /<WatchedTasksPanel\\b/);
    assert.match(verifyScript, /const agentsSegment = hasSubagents \\\?/);
    assert.match(verifyScript, /props\\\.draftMode/);
    assert.match(verifyScript, /assert\.match\(threadDetail, \/onOpenAgents: hasSubagents\\s\*\\\?\/\)/);
    assert.match(verifyScript, /agents=\\\{agentsSegment\\\}/);
  });

  it("keeps mobile overlay hook and component wired with coalescing, lifecycle, auth clear, and issue_id keys", () => {
    const hook = readOverlay("useWatchedTasks.ts");
    assert.match(hook, /sharedClient\.fetchWatchedIssues/);
    assert.match(hook, /sharedClient\.getCachedWatchedIssues/);
    assert.match(hook, /isWatchedIssueRefreshEvent/);
    assert.match(hook, /isWatchedIssueIgnoredEvent/);
    assert.match(hook, /SSE_FALLBACK_COALESCE_MS/);
    assert.match(hook, /needsRecoveryRefresh/);
    assert.match(hook, /pendingRefresh/);
    assert.match(hook, /useIsFocused/);
    assert.match(hook, /AppState\.addEventListener/);
    assert.match(hook, /onOpen:/);
    assert.match(hook, /isAuthError/);
    assert.match(hook, /WATCHED_ISSUES_DEFAULT_LIMIT/);

    const panel = readOverlay("WatchedTasksPanel.tsx");
    assert.match(panel, /item\.issue_id \|\| item\.id/);
    assert.match(panel, /setCompletedExpanded\(false\)/);
    assert.match(panel, /setSelectedTaskId\(null\)/);
    assert.match(panel, /selectedTaskId/);
    assert.match(panel, /items\.find\(/);
    assert.match(panel, /ring\.explicit \?/);
    assert.match(panel, /ProgressRing/);
    assert.match(panel, /formatWatchedTaskStatus/);
    assert.match(panel, /formatWatchedTaskPriority/);
    assert.match(panel, /copy\.leaseExpired/);
    assert.match(panel, /Modal/);
    assert.match(panel, /safeWatchedTaskUrl/);
    assert.match(panel, /Linking\.openURL/);
    assert.match(panel, /minWidth:\s*0/);
    assert.match(panel, /flexShrink:\s*1/);
    assert.match(panel, /numberOfLines=\{1\}/);
    assert.match(panel, /ellipsizeMode="tail"/);
    assert.doesNotMatch(panel, /borderLeftWidth:\s*[34]/);
    assert.match(panel, /accessibilityState=\{\{\s*expanded:\s*completedExpanded\s*\}\}/);
    assert.match(panel, /copy\.completedToggle/);
    assert.match(panel, /copy\.truncated/);
  });

  it("supports progress ring, ETA, lease expiry detection, and en-GB/th copy parity (mo-7gxpyg, mo-ln1rgf)", () => {
    const nowMs = Date.parse("2026-12-31T00:00:00Z");

    assert.equal(isWatchedIssueLeaseExpired({ status: "todo", lease_expired: true }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "todo", last_lease_outcome: "expired" }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "done", lease_expired: true }, nowMs), false);
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease_expires_at: "2026-12-31T02:00:00Z" }, nowMs), false);
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease_expired: false, last_lease_outcome: "expired" }, nowMs), false);
    assert.equal(isWatchedIssueLeaseExpired({ status: "todo", lease_expired: false, last_lease_outcome: "expired" }, nowMs), false);

    assert.deepEqual(getWatchedTaskProgressRing({ status: "todo", lease_expired: true, progress: 30 }, nowMs), {
      percent: 30,
      explicit: true,
      tone: "expired",
      leaseExpired: true,
    });
    assert.deepEqual(getWatchedTaskProgressRing({ status: "in_progress" }, nowMs), {
      percent: 0,
      explicit: false,
      tone: "active",
      leaseExpired: false,
    });
    assert.deepEqual(getWatchedTaskProgressRing({ status: "ready_for_test" }, nowMs), {
      percent: 0,
      explicit: false,
      tone: "ready",
      leaseExpired: false,
    });
    assert.equal(formatWatchedTaskPriority("p1"), "P1");
    assert.equal(getWatchedTaskPriorityTone("P0"), "p0");
    assert.equal(formatWatchedTaskEta("2026-12-31T00:05:00Z", "en-GB", nowMs), "in 5m");
    assert.equal(formatWatchedTaskEta("2026-12-31T00:05:00Z", "th", nowMs), "อีก 5 นาที");
    assert.equal(formatWatchedTaskEta("2026-12-31T03:00:00Z", "en-GB", nowMs), "in 3h");
    assert.equal(formatWatchedTaskEta("2026-12-31T03:00:00Z", "th", nowMs), "อีก 3 ชม.");

    const summary = getWatchedIssueLeaseSummary(
      { status: "todo", lease_expired: true, last_lease_ended_at: "2026-12-30T21:00:00Z" },
      "en-GB",
      nowMs,
    );
    assert.equal(summary.expired, true);
    assert.equal(summary.stateLabel, "Lease expired");
    assert.match(summary.detailText, /Expired .*ICT/);
    assert.equal(getWatchedTasksCopy("th").leaseExpired, "สิทธิ์การจองหมดอายุ");

    // R2-B1: completed/released outcomes without an active lease must NOT show "Active".
    const completedSummary = getWatchedIssueLeaseSummary(
      { status: "ready_for_test", last_lease_outcome: "completed", lease_expired: false },
      "en-GB",
      nowMs,
    );
    assert.equal(completedSummary.expired, false);
    assert.equal(completedSummary.hasInfo, false);
    assert.equal(completedSummary.stateLabel, "No active lease");
    assert.equal(completedSummary.detailText, "No active lease");

    const releasedSummary = getWatchedIssueLeaseSummary(
      { status: "todo", last_lease_outcome: "released", lease_expired: false },
      "en-GB",
      nowMs,
    );
    assert.equal(releasedSummary.expired, false);
    assert.equal(releasedSummary.hasInfo, false);
    assert.equal(releasedSummary.stateLabel, "No active lease");
    assert.equal(releasedSummary.detailText, "No active lease");

    // Terminal statuses without an active lease must also omit the active claim lease line.
    assert.equal(
      getWatchedIssueLeaseSummary({ status: "done", last_lease_outcome: "completed" }, "en-GB", nowMs).hasInfo,
      false,
    );
    assert.equal(
      getWatchedIssueLeaseSummary({ status: "cancelled", last_lease_outcome: "released" }, "en-GB", nowMs).hasInfo,
      false,
    );

    // Reclaimed tasks with lease_expired: false and a future lease_expires_at show Active with countdown.
    const reclaimedFromExpired = getWatchedIssueLeaseSummary(
      {
        status: "in_progress",
        lease_expired: false,
        last_lease_outcome: "expired",
        lease_expires_at: "2026-12-31T02:00:00Z",
      },
      "en-GB",
      nowMs,
    );
    assert.equal(reclaimedFromExpired.expired, false);
    assert.equal(reclaimedFromExpired.hasInfo, true);
    assert.equal(reclaimedFromExpired.stateLabel, "Active");
    assert.match(reclaimedFromExpired.detailText, /^Active · Expires in 2h \(.*ICT/);

    const reclaimedTh = getWatchedIssueLeaseSummary(
      {
        status: "in_progress",
        lease_expired: false,
        last_lease_outcome: "reclaimed",
        lease_expires_at: "2026-12-31T02:00:00Z",
      },
      "th",
      nowMs,
    );
    assert.equal(reclaimedTh.expired, false);
    assert.equal(reclaimedTh.hasInfo, true);
    assert.equal(reclaimedTh.stateLabel, "ใช้งานอยู่");
    assert.match(reclaimedTh.detailText, /อีก 2 ชม\./);

    // Known lease_state values must localise cleanly into Thai without leaking English strings.
    assert.equal(formatWatchedLeaseState("active", "th"), "ใช้งานอยู่");
    assert.equal(formatWatchedLeaseState("expired", "th"), "สิทธิ์การจองหมดอายุ");
    assert.equal(formatWatchedLeaseState("released", "th"), "ปล่อยสิทธิ์แล้ว");
    assert.equal(formatWatchedLeaseState("completed", "th"), "เสร็จสิ้นแล้ว");
    assert.equal(formatWatchedLeaseState("reclaimed", "th"), "ดึงสิทธิ์คืนแล้ว");
    const explicitActiveTh = getWatchedIssueLeaseSummary({ status: "in_progress", lease_state: "active" }, "th", nowMs);
    assert.equal(explicitActiveTh.hasInfo, true);
    assert.equal(explicitActiveTh.stateLabel, "ใช้งานอยู่");
    const releasedStateTh = getWatchedIssueLeaseSummary({ status: "todo", lease_state: "released" }, "th", nowMs);
    assert.equal(releasedStateTh.hasInfo, false);
    assert.equal(releasedStateTh.stateLabel, "ปล่อยสิทธิ์แล้ว");
  });
});
