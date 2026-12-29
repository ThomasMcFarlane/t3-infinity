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

test("grant_scope_select resolves defaults, custom options, and approval answer payload", () => {
  const spec = resolveGrantScopeControlSpec({
    type: "grant_scope_select",
    id: "scope",
    label: "Access scope",
    requested_scope: "same_thread",
  });
  assert.ok(spec);
  assert.equal(spec.label, "Access scope");
  assert.equal(spec.requestedScope, "same_thread");
  assert.deepEqual(spec.options.map((o) => o.value), ["one_shot", "same_thread", "thread_tree"]);

  const body = buildApprovalAnswerBody(
    {
      id: "q-scope-1",
      approval: {
        action: "gws_token",
        title: "Allow Google Sheets read access",
        controls: [{ type: "grant_scope_select", requested_scope: "same_thread" }],
      },
    },
    { decision: "approved", grantedOverrides: { grant_scope: "one_shot" } },
  );
  assert.equal(body.approval_decision.decision, "approved");
  assert.equal(body.approval_decision.granted.grant_scope, "one_shot");
});

test("Ready-for-Test detection and multi-page prompt grouping", () => {
  assert.equal(isReadyForTestQuestion({ id: "q1", kind: "ready_for_test" }), true);
  assert.equal(isReadyForTestQuestion({ id: "q2", kind: "sign_off" }), true);
  assert.equal(isReadyForTestQuestion({ id: "q3", host_context: { kind: "ready_for_test" } }), true);
  assert.equal(isReadyForTestQuestion({ id: "q4", kind: "question" }), false);

  const grouped = groupReadyForTestPrompts({
    id: "q-rft-group",
    kind: "ready_for_test",
    items: [
      { id: "rft-1", title: "Verify Choice Pyramid keyline dividers" },
      { id: "rft-2", title: "Verify inline duration input accepts 45m" },
    ],
  });
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].id, "rft-1");
  assert.equal(grouped[0].rft_page, true);
  assert.deepEqual(grouped[0].options.map((o) => o.id), ["approve", "request_changes"]);
  assert.equal(grouped[1].id, "rft-2");
});

test("dedicated Ready-for-Test icon uses clipboard-check SVG without green segment fill", () => {
  const icon = renderReadyForTestIcon(jsx, "rft-test");
  assert.equal(icon.type, "svg");
  assert.equal(icon.props.className, "mo-rft-icon");
  assert.equal(icon.props["data-t3-rft-icon"], "true");
  assert.equal(icon.props.fill, "none");
  assert.ok(Array.isArray(icon.props.children));
  assert.ok(icon.props.children.some((c) => c.type === "rect"));
  assert.ok(icon.props.children.some((c) => c.type === "path" && c.props.d.includes("M9 13l2 2 4-4")));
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
  assert.equal(en.testPageStep(1, 3), "Test 1 of 3");
  assert.equal(th.testPageStep(1, 3), "ทดสอบ 1 จาก 3");
});

test("CSS implements Option C keyline classes using unmodified --ast-* palette tokens", () => {
  const css = readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  assert.match(css, /\.t3-native-bottom-pill \.mo-keyline-card/);
  assert.match(css, /\.t3-native-bottom-pill \.ast-qmeta\[data-t3-pill-breadcrumb="true"\]/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-dur-inline/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-dur-pill/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-scope-line/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-ap-scope-tab/);
  assert.match(css, /\.t3-native-bottom-pill \.mo-rft-icon/);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /min-width:\s*0/);
});
