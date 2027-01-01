// Verify a real, freshly prepared tree without the Android SDK.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { git } from "./lib/workspace.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const out = process.argv[2];
const source = (file) => readFileSync(join(out, "apps/mobile", file), "utf8");
const json = (file) => JSON.parse(readFileSync(join(repo, "mobile", file), "utf8"));
assert.equal(git(out, ["rev-parse", "FETCH_HEAD"]), json("upstream.json").commit);
for (const { from, to } of json("shared.json").shared) {
  assert.deepEqual(readFileSync(join(repo, from)), readFileSync(join(out, to)), from);
}
const config = source("app.config.ts");
assert.match(config, /platforms: \["ios", "android"\]/);
assert.match(config, /orientation: "default"/);
assert.match(config, /supportsTablet: true/);
assert.match(source("src/Stack.tsx"), /screen: SplitThreadRoute,/);
assert.match(source("src/features/layout/workspace/useAndroidWorkspaceNavigation.ts"), /useAndroidWorkspaceBack\(enabled = true\)/);
assert.match(source("src/features/layout/workspace/useAndroidWorkspaceNavigation.ts"), /use\(PaneBackActionContext\)/);
assert.match(source("src/features/threads/ThreadRouteScreen.tsx"), /useAndroidWorkspaceBack\(use\(PaneVisibleContext\) === null\)/);
assert.match(source("src/features/threads/ThreadDetailScreen.tsx"), /paneVisible !== false/);
assert.match(source("src/features/threads/ThreadDetailScreen.tsx"), /use\(PaneBottomGapContext\)/);
assert.match(source("src/features/threads/ThreadDetailScreen.tsx"), /keyboardOffset: composerKeyboardOffset \+ paneBottomGap/);
assert.doesNotMatch(config, /appleTeamId:|associatedDomains:/);
assert.ok(config.includes(': "dev.dynacom.t3infinity";'));
assert.match(config, /package: "dev\.dynacom\.t3infinity"/);
assert.match(config, /scheme: "t3infinity"/);
assert.ok(
  config.includes('const androidAdaptiveForeground = "./assets/infinity/monochrome-mark.png";'),
);
assert.match(config, /updates: \{ enabled: false/);
assert.doesNotMatch(config, /autoVerify: true|updateUrl:|intentFilters:/);
assert.doesNotMatch(config, /observeEndpointUrl|eas:\s*\{|owner:\s*"pingdotgg"/);
const mobilePkg = JSON.parse(source("package.json"));
assert.ok(
  mobilePkg.expo?.autolinking?.android?.exclude?.includes("expo-observe"),
  "expo-observe must be excluded from Android autolinking when EAS projectId is removed",
);
assert.doesNotMatch(source("src/features/observability/observe.ts"), /from\s+["']expo-observe["']/);
assert.doesNotMatch(source("src/components/RenderErrorBoundary.tsx"), /from\s+["']expo-observe["']/);
assert.match(source("src/features/home/HomeRouteScreen.tsx"), /<UnofficialNotice dismissible/);
assert.doesNotMatch(source("src/features/home/HomeRouteScreen.tsx"), /<InfinityPill\b/);
assert.match(source("src/features/settings/SettingsAboutRouteScreen.tsx"), /<UnofficialNotice/);
assert.match(source("src/features/threads/ThreadDetailScreen.tsx"), /<InfinityPill\b/);
assert.match(source("src/features/infinity/InfinityPill.tsx"), /useInboxHostApprovals\(/);
assert.match(source("src/features/infinity/useInboxHostApprovals.tsx"), /environmentThreadShells\.threadShellsAtom/);
assert.doesNotMatch(source("src/features/infinity/useInboxHostApprovals.tsx"), /liveNavigationThreadShellsAtom/);
assert.match(source("src/features/infinity/useInboxHostApprovals.tsx"), /connectedEnvironmentIdsAtom/);
assert.match(source("src/features/home/HomeScreen.tsx"), /sidebar\.rowAttentionMap\.get\(threadKey\)/);
assert.match(source("src/features/infinity/useSidebarList.ts"), /useMomentoThreadAttentionMap/);
assert.match(source("src/features/threads/thread-list-items.tsx"), /<ThreadRowAttentionBadges/);
assert.match(config, /permissions:\s*\["android\.permission\.POST_NOTIFICATIONS"\]/);
assert.match(source("src/App.tsx"), /useEffect\(startInfinityNotifications,\s*\[\]\)/);
assert.match(source("src/features/settings/SettingsNotificationsRouteScreen.tsx"), /<InfinityNotificationsSettings\s*\/>/);
assert.match(source("src/features/settings/SettingsRouteScreen.tsx"), /function LocalSettingsRouteScreen[\s\S]*SettingsNotifications/);
assert.match(source("src/features/threads/ThreadAgentsSheet.tsx"), /<RuntimeCard\b[\s\S]{0,200}limitsBaseUrl=\{limitsBaseUrl\}/);
assert.match(source("src/features/threads/ThreadAgentsSheet.tsx"), /resolveRuntimeLimitsBaseUrl\(\)/);
assert.doesNotMatch(source("src/features/threads/ThreadAgentsSheet.tsx"), /modelSelection\?\.\s*provider|modelSelection\.provider/);
assert.doesNotMatch(source("src/features/threads/ThreadAgentsSheet.tsx"), /usePreparedConnection\(/);
assert.match(source("src/features/threads/ThreadAgentsSheet.tsx"), /<WatchedTasksPanel\b/);
assert.match(source("src/features/threads/ThreadAgentsSheet.tsx"), /Agents & Tasks/);
const threadFeed = source("src/features/threads/ThreadFeed.tsx");
assert.match(threadFeed, /import\s+\{\s*StopHookRow\s*\}\s+from\s+"\.\.\/infinity\/StopHookRow"/);
assert.match(threadFeed, /resolveStopHookEvent\(message,\s*renderedText\)/);
assert.match(threadFeed, /<StopHookRow[\s\S]{0,120}locale=\{resolvePillLocale\(props\.locale\)\}/);
const threadDetail = source("src/features/threads/ThreadDetailScreen.tsx");
assert.doesNotMatch(threadDetail, /const agentsSegment = hasSubagents \?/);
assert.match(threadDetail, /props\.draftMode \|\| !props\.selectedThreadDetailRef[\s\S]{0,40}\? null/);
assert.match(threadDetail, /label: watchedTasksCopy\.tasksPillLabel/);
assert.match(threadDetail, /accessibilityLabel: watchedTasksCopy\.tasksPillAccessibilityLabel/);
assert.doesNotMatch(threadDetail, /label: "Tasks"/);
assert.match(threadDetail, /onOpenAgents: hasSubagents\s*\?/);
assert.match(threadDetail, /agents=\{agentsSegment\}[\s\S]{0,120}onOpenAgents=\{\(\) => \{/);
const api = await import(
  pathToFileURL(join(out, "apps/mobile/src/features/infinity/momento-api-client.mjs"))
);
const item = {
  id: "test",
  prompts: [{ id: "colour", prompt: "Which colour?", options: [{ id: "blue", label: "Blue" }] }],
};
const drafts = { colour: { selectedOptionIds: ["blue"], freeText: "" } };
assert.ok(api.validateQuestionDrafts(item, drafts).valid);
assert.deepEqual(api.buildStructuredAnswers(item, drafts).colour.selected_option_ids, ["blue"]);
const request = {
  approval: {
    controls: [{ type: "duration_select", options_secs: [60, 120], requested_secs: 120 }],
  },
};
assert.equal(
  api.buildApprovalAnswerBody(request, {
    decision: "approved",
    grantedOverrides: { duration_seconds: 60 },
  }).approval_decision.granted.duration_seconds,
  60,
);
assert.equal(
  api.buildApprovalAnswerBody(request, { decision: "denied" }).approval_decision.decision,
  "declined",
);
const origin = "https://momento.example";
const url = "/api/v1/projects/example/sample/attachments/diagram.png";
const media = {
  prompts: [
    {
      media: [
        { kind: "image", url },
        { kind: "image", url: "https://unrelated.example" + url },
      ],
    },
  ],
};
assert.deepEqual(
  api.collectAuthorizedMediaEntries(media, origin, { promptIndex: 0 }).map((entry) => entry.kind),
  ["image"],
);
assert.deepEqual(api.collectAuthorizedMediaEntries(media, origin, { promptIndex: 1 }), []);

assert.match(source("src/features/threads/ThreadFeed.tsx"), /deduplicateProviderErrorEntries\(/);
assert.match(source("src/features/threads/thread-work-log.tsx"), /row\.workEntry\.detail\?\.trim\(\)\s*\|\|\s*failureItem\.failure\.message/);
assert.match(
  readFileSync(join(out, "packages/client-runtime/src/work-log/presentation.ts"), "utf8"),
  /function resolveProviderErrorDetail\(/,
);
assert.match(source("src/features/infinity/ZoomableLightboxImage.tsx"), /\buseManualGesture\b/);
assert.match(source("src/features/infinity/ZoomableLightboxImage.tsx"), /\bGestureStateManager\b/);
assert.match(source("src/features/infinity/ZoomableLightboxImage.tsx"), /\buseAnimatedStyle\b/);
assert.doesNotMatch(source("src/features/infinity/ZoomableLightboxImage.tsx"), /\busePinchGesture\b/);
assert.doesNotMatch(source("src/features/infinity/ZoomableLightboxImage.tsx"), /Gesture\.Pinch\(/);
assert.match(source("src/features/infinity/QuestionMedia.tsx"), /<GestureHandlerRootView/);
assert.match(source("src/features/infinity/QuestionMedia.tsx"), /<ZoomableLightboxImage/);
assert.doesNotMatch(source("src/features/infinity/QuestionMedia.tsx"), /PanResponder/);
assert.doesNotMatch(source("src/features/infinity/QuestionMedia.tsx"), /galleryZoomIn|galleryZoomOut/);
assert.match(source("src/components/ui/FilePreviewModal.android.tsx"), /<GestureHandlerRootView/);
assert.match(source("src/components/ui/FilePreviewModal.android.tsx"), /<ZoomableLightboxImage/);
assert.doesNotMatch(source("src/components/ui/FilePreviewModal.android.tsx"), /react-native-image-viewing/);
assert.doesNotMatch(source("src/components/ui/FilePreviewModal.android.tsx"), /Zoom in|Zoom out/);

console.log("Verified Android and iOS identity, native screens and shared Momento payloads");
