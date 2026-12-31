import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildApprovalAnswerBody,
  groupReadyForTestPrompts,
  isReadyForTestQuestion,
  resolveGrantScopeControlSpec,
} from "../src/momento-api-client.mjs";
import {
  formatDurationInput,
  getPillCopy,
  parseCustomDurationInput,
  renderReadyForTestIcon,
  resolvePillLocale,
} from "../src/native-bottom-pill.mjs";

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

test("duration string parsing accepts compact single and compound strings and validates bounds", () => {
  assert.deepEqual(parseCustomDurationInput("30s", { minSecs: 10, maxSecs: 3600 }), { ok: true, secs: 30 });
  assert.deepEqual(parseCustomDurationInput("15m", { minSecs: 60, maxSecs: 3600 }), { ok: true, secs: 900 });
  assert.deepEqual(parseCustomDurationInput("2h", { minSecs: 60, maxSecs: 86400 }), { ok: true, secs: 7200 });
  assert.deepEqual(parseCustomDurationInput("1h30m", { minSecs: 60, maxSecs: 86400 }), { ok: true, secs: 5400 });
  assert.deepEqual(parseCustomDurationInput("1h 15m", { minSecs: 60, maxSecs: 86400 }), { ok: true, secs: 4500 });
  assert.equal(formatDurationInput(900), "15m");
  assert.equal(formatDurationInput(7200), "2h");

  assert.equal(parseCustomDurationInput("", { minSecs: 60 }).ok, false);
  assert.equal(parseCustomDurationInput("0m", { minSecs: 60 }).ok, false);
  assert.equal(parseCustomDurationInput("abc", { minSecs: 60 }).ok, false);
  assert.equal(parseCustomDurationInput("10s", { minSecs: 60 }).ok, false);
  assert.equal(parseCustomDurationInput("5h", { minSecs: 60, maxSecs: 3600 }).ok, false);
});

test("grant_scope_select enforces strict PR #241 contract and submits selected scope", () => {
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "scope",
      label: "Access scope",
    }),
    null,
    "missing options must be rejected",
  );
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "scope",
      label: "Access scope",
      options: ["one_shot", "global_admin"],
      default_scope: "one_shot",
    }),
    null,
    "unknown scope values must be rejected",
  );
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "scope",
      label: "Access scope",
      options: ["one_shot", "same_thread"],
      default_scope: "thread_tree",
    }),
    null,
    "default_scope outside options must be rejected",
  );

  const spec = resolveGrantScopeControlSpec({
    type: "grant_scope_select",
    id: "scope",
    label: "Access scope",
    options: ["one_shot", "same_thread", "thread_tree"],
    default_scope: "thread_tree",
  });
  assert.ok(spec);
  assert.equal(spec.label, "Access scope");
  assert.equal(spec.defaultScope, "thread_tree");
  assert.deepEqual(spec.options, ["one_shot", "same_thread", "thread_tree"]);

  const body = buildApprovalAnswerBody(
    {
      id: "q-scope-1",
      approval: {
        action: "gws_token",
        title: "Allow Google Sheets read access",
        controls: [{
          type: "grant_scope_select",
          id: "scope",
          label: "Grant scope",
          options: ["one_shot", "same_thread", "thread_tree"],
          default_scope: "thread_tree",
        }],
      },
    },
    { decision: "approved", grantedOverrides: { grant_scope: "one_shot" } },
  );
  assert.equal(body.approval_decision.decision, "approved");
  assert.equal(body.approval_decision.granted.grant_scope, "one_shot");
});

test("Ready-for-Test detection only groups real question.prompts (no dead items/test_items)", () => {
  assert.equal(isReadyForTestQuestion({ id: "q1", kind: "ready_for_test" }), true);
  assert.equal(isReadyForTestQuestion({ id: "q2", kind: "sign_off" }), true);
  assert.equal(isReadyForTestQuestion({ id: "q3", host_context: { kind: "ready_for_test" } }), true);
  assert.equal(isReadyForTestQuestion({ id: "q4", kind: "question" }), false);

  const noSynthetic = groupReadyForTestPrompts({
    id: "q-rft-dead",
    kind: "ready_for_test",
    items: [
      { id: "rft-1", title: "Should be ignored" },
    ],
  });
  assert.equal(noSynthetic.length, 0);

  const realPrompts = groupReadyForTestPrompts({
    id: "q-rft-real",
    kind: "sign_off",
    prompts: [
      { id: "p-1", prompt: "Verify Choice Pyramid keyline dividers" },
      { id: "p-2", prompt: "Verify inline duration input accepts 45m" },
    ],
  });
  assert.equal(realPrompts.length, 2);
  assert.equal(realPrompts[0].id, "p-1");
  assert.equal(realPrompts[1].id, "p-2");
});

test("dedicated Ready-for-Test icon uses beaker SVG with green accent and no green segment fill", () => {
  const icon = renderReadyForTestIcon(jsx, "rft-test");
  assert.equal(icon.type, "svg");
  assert.equal(icon.props.className, "mo-rft-icon c-green");
  assert.equal(icon.props["data-t3-rft-icon"], "true");
  assert.equal(icon.props["data-t3-rft-glyph"], "beaker");
  assert.equal(icon.props.fill, "none");
  assert.ok(Array.isArray(icon.props.children));
  assert.ok(icon.props.children.some((c) => c.type === "path" && c.props.d.includes("M9 3h6M10 3v5.5")));
  assert.ok(icon.props.children.some((c) => c.type === "path" && c.props.d.includes("M7.5 15h9")));
});

test("i18n supports en-GB and th with non-empty copy", () => {
  assert.equal(resolvePillLocale("th-TH"), "th");
  assert.equal(resolvePillLocale("th"), "th");
  assert.equal(resolvePillLocale("en-GB"), "en-GB");
  assert.equal(resolvePillLocale("en-US"), "en-GB");

  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  assert.equal(en.readyForTestLabel, "Ready for test");
  assert.equal(th.readyForTestLabel, "พร้อมทดสอบ");
  assert.equal(en.testPageStep(1, 3), "1 / 3");
  assert.equal(th.testPageStep(1, 3), "1 / 3");
  assert.equal(en.all(2), "All (2)");
  assert.equal(th.all(2), "ทั้งหมด (2)");
  assert.equal(th.tabWaiting, "กำลังรอ");
  assert.equal(th.tabApprovals, "รออนุมัติ");
  assert.equal(th.technicalDetails, "รายละเอียดเทคนิค");
});

test("CSS implements Option C keyline classes using unmodified --ast-* palette tokens and preserves proj-empty wrapping", () => {
  const css = readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  assert.match(css, /\.t3-native-bottom-pill \.mo-keyline-card/);
  assert.match(css, /\.t3-native-bottom-pill \.ast-qmeta\[data-t3-pill-breadcrumb="true"\]/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-dur-inline/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-dur-pill/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-scope-line/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-scope-tab/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-rft-icon/);
  assert.match(css, /\.t3-np-proj-empty\s*\{[^}]*overflow-wrap:\s*anywhere;/s);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /min-width:\s*0/);
});

test("Desktop Ready-for-Test tab uses a separate unfiltered pill segment and filtered popup list (mo-2lajwd)", () => {
  const src = readFileSync(new URL("../src/native-bottom-pill.mjs", import.meta.url), "utf8");
  assert.match(src, /const rftCount = visibleReadyForTestQuestions\.length;/);
  assert.match(src, /const unfilteredRftCount = readyForTestQuestions\.length;/);
  assert.match(src, /"data-t3-pill-rft-count": String\(unfilteredRftCount\)/);
});
