import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAX_SECRET_INTAKE_FILE_BYTES,
  bytesToBase64,
  estimateBase64ByteLength,
  extractSecretIntakeControl,
  getRecordedSecretReceiptId,
  getSecretIntakeCopy,
  getSecretSubmitHost,
  isSecretIntakeExpired,
  isValidSecretSubmitUrl,
  normalizeSecretIntakeControl,
  parseSecretReceiptId,
  submitSecretToIntake,
  validateSecretIntakeUrl,
  validateSecretReceiptId,
} from "../src/secret-intake.mjs";
import {
  buildApprovalAnswerBody,
  isApprovalQuestion,
} from "../src/momento-api-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function makeSyntheticSecret(tag) {
  return ["demo", "val", tag, "9f4c2a"].join("_");
}

function makeSyntheticReceipt(tag) {
  return ["rcpt", tag, "01"].join("_");
}

function makeSecretIntakeControl(overrides = {}) {
  return {
    id: "cw-intake-1",
    type: "secret_intake",
    label: "API credential",
    secret_name: "MY_APP_API_KEY",
    project: "DynacomSolutions/demo",
    format: "single_line",
    submit_url: "https://intake.dynacom.dev/v1/submit/abc123",
    expires_at: "2099-01-01T00:00:00.000Z",
    note: "Stored directly in Cloudwarden",
    ...overrides,
  };
}

function makeSecretIntakeQuestion(controlOverrides = {}, questionOverrides = {}) {
  return {
    id: "q-secret-1",
    status: "open",
    title: "Provide API credential",
    project: "DynacomSolutions/demo",
    prompts: [],
    approval: {
      approval_id: "ap-secret-1",
      action: "secret_request",
      title: "Provide API credential",
      summary: "Direct encrypted intake",
      grant_scope: "one_shot",
      expires_at: "2099-01-01T00:00:00.000Z",
      controls: [makeSecretIntakeControl(controlOverrides)],
    },
    ...questionOverrides,
  };
}

test("validateSecretIntakeUrl accepts clean https DNS URLs", () => {
  const res = validateSecretIntakeUrl("https://intake.dynacom.dev/v1/submit/tok123");
  assert.deepEqual(res, {
    ok: true,
    url: "https://intake.dynacom.dev/v1/submit/tok123",
    host: "intake.dynacom.dev",
  });
  assert.equal(getSecretSubmitHost("https://intake.dynacom.dev/path?a=1"), "intake.dynacom.dev");
  assert.equal(isValidSecretSubmitUrl("https://intake.dynacom.dev/path"), true);
});

test("validateSecretIntakeUrl rejects insecure, literal, credentialed, port, fragment, localhost, whitespace, and bidi URLs", () => {
  const badUrls = [
    ["", "empty"],
    [null, "invalid_type"],
    ["http://intake.dynacom.dev/submit", "not_https"],
    ["https://user:pass@intake.dynacom.dev/submit", "credentials"],
    ["https://intake.dynacom.dev:8443/submit", "custom_port"],
    ["https://intake.dynacom.dev/submit#frag", "fragment"],
    ["https://127.0.0.1/submit", "ip_literal"],
    ["https://10.0.0.1/submit", "ip_literal"],
    ["https://[::1]/submit", "ip_literal"],
    ["https://localhost/submit", "localhost"],
    ["https://sub.localhost/submit", "localhost"],
    ["https://intranet/submit", "not_dns"],
    ["https://intake.dynacom.dev/sub mit", "whitespace"],
    ["https://intake.dynacom.dev/\u202esubmit", "bidi_or_hidden"],
    ["https://intake.dynacom.dev/\u200bsubmit", "bidi_or_hidden"],
    ["https://intake.dynacom.dev/\x07submit", "control_char"],
    ["https://intake.dynacom.dev/\u00adsubmit", "non_ascii"],
    ["https://intake.dynacom.dev/\u034fsubmit", "non_ascii"],
    ["https://intake.dynacom.dev/\u180esubmit", "non_ascii"],
    ["https://good.com\\@evil.com/submit", "malformed_url"],
    ["https://:@intake.dynacom.dev/submit", "credentials"],
    ["https://intake.dynacom.dev:443/submit", "custom_port"],
  ];

  for (const [url, expectedReason] of badUrls) {
    const res = validateSecretIntakeUrl(url);
    assert.equal(res.ok, false, `Expected reject for ${JSON.stringify(url)}`);
    assert.equal(res.reason, expectedReason, `Unexpected reason for ${JSON.stringify(url)}`);
    assert.equal(getSecretSubmitHost(url), null);
    assert.equal(isValidSecretSubmitUrl(url), false);
  }
});

test("validateSecretReceiptId and parseSecretReceiptId enforce strict charset and echo guards", () => {
  const secret = makeSyntheticSecret("alpha");
  const receipt = makeSyntheticReceipt("alpha");

  assert.equal(validateSecretReceiptId(receipt, secret, "single_line"), receipt);
  assert.equal(parseSecretReceiptId({ secret_receipt_id: receipt }, secret, "single_line"), receipt);

  // Never accept receipt_id alias.
  assert.equal(parseSecretReceiptId({ receipt_id: receipt }, secret, "single_line"), null);
  assert.equal(parseSecretReceiptId(null, secret, "single_line"), null);
  assert.equal(parseSecretReceiptId([], secret, "single_line"), null);

  // Charset and length limits.
  assert.equal(validateSecretReceiptId("", secret), null);
  assert.equal(validateSecretReceiptId("bad space", secret), null);
  assert.equal(validateSecretReceiptId("bad/slash", secret), null);
  assert.equal(validateSecretReceiptId("a".repeat(129), secret), null);

  // Echo guards: raw, trimmed, base64/base64url of text, long substring/prefix, unpadded base64, decoded UTF-8 file plaintext.
  assert.equal(validateSecretReceiptId(secret, secret, "single_line"), null);
  assert.equal(validateSecretReceiptId(`prefix:${secret}`, secret, "single_line"), null);
  assert.equal(validateSecretReceiptId(secret, `  ${secret}  `, "single_line"), null);
  const textBase64Unpadded = Buffer.from(secret, "utf-8").toString("base64").replace(/=+$/, "");
  const textBase64Url = textBase64Unpadded.replace(/\+/g, "-").replace(/\//g, "_");
  assert.equal(validateSecretReceiptId(textBase64Unpadded, secret, "single_line"), null);
  assert.equal(validateSecretReceiptId(textBase64Url, secret, "single_line"), null);
  const longSecret = `${secret}_${"x".repeat(160)}`;
  assert.equal(validateSecretReceiptId(longSecret.slice(0, 128), longSecret, "single_line"), null);

  const filePlaintext = makeSyntheticSecret("fileplain");
  const fileBase64Padded = Buffer.from(filePlaintext, "utf-8").toString("base64");
  const fileBase64Unpadded = fileBase64Padded.replace(/=+$/, "");
  const fileBase64Url = fileBase64Unpadded.replace(/\+/g, "-").replace(/\//g, "_");
  assert.equal(validateSecretReceiptId(filePlaintext, fileBase64Padded, "file"), null);
  assert.equal(validateSecretReceiptId(`rcpt_${filePlaintext}`, fileBase64Padded, "file"), null);
  assert.equal(validateSecretReceiptId(fileBase64Unpadded, fileBase64Padded, "file"), null);
  assert.equal(validateSecretReceiptId(fileBase64Url, fileBase64Padded, "file"), null);
  assert.equal(validateSecretReceiptId(receipt, fileBase64Padded, "file"), receipt);
});

test("submitSecretToIntake sends direct hardened POST and enforces 64 KiB cap", async () => {
  const secret = makeSyntheticSecret("post");
  const receipt = makeSyntheticReceipt("post");
  let captured = null;

  const result = await submitSecretToIntake({
    submitUrl: "https://intake.dynacom.dev/v1/submit/abc123",
    format: "single_line",
    value: secret,
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ secret_receipt_id: receipt }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  assert.equal(result, receipt);
  assert.equal(captured.url, "https://intake.dynacom.dev/v1/submit/abc123");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.credentials, "omit");
  assert.equal(captured.init.redirect, "error");
  assert.equal(captured.init.cache, "no-store");
  assert.equal(captured.init.referrerPolicy, "no-referrer");
  assert.equal(captured.init.headers["Content-Type"], "application/json");
  assert.equal(captured.init.headers.Accept, "application/json");
  assert.deepEqual(JSON.parse(captured.init.body), {
    value: secret,
    encoding: "utf-8",
  });

  // File payload includes base64 encoding + filename.
  const fileBytes = new Uint8Array([65, 66, 67, 68]);
  const encodedFile = bytesToBase64(fileBytes);
  assert.equal(estimateBase64ByteLength(encodedFile), 4);
  await submitSecretToIntake({
    submitUrl: "https://intake.dynacom.dev/v1/submit/file1",
    format: "file",
    value: encodedFile,
    filename: "cert.pem",
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ secret_receipt_id: receipt }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.deepEqual(JSON.parse(captured.init.body), {
    value: encodedFile,
    encoding: "base64",
    filename: "cert.pem",
  });

  // Reject > 64 KiB raw file bytes without calling fetch.
  const oversized = bytesToBase64(new Uint8Array(MAX_SECRET_INTAKE_FILE_BYTES + 1));
  let fetchCalled = false;
  await assert.rejects(
    () => submitSecretToIntake({
      submitUrl: "https://intake.dynacom.dev/v1/submit/big",
      format: "file",
      value: oversized,
      filename: "big.bin",
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      },
    }),
    (err) => {
      assert.equal(err.code, "file_too_large");
      assert.equal(err.message.includes(oversized.slice(0, 16)), false);
      return true;
    },
  );
  assert.equal(fetchCalled, false);
});

test("submitSecretToIntake never leaks secret value in errors", async () => {
  const secret = makeSyntheticSecret("noleak");
  await assert.rejects(
    () => submitSecretToIntake({
      submitUrl: "https://intake.dynacom.dev/v1/submit/fail",
      format: "single_line",
      value: secret,
      fetchImpl: async () => new Response(JSON.stringify({ error: secret }), { status: 500 }),
    }),
    (err) => {
      assert.equal(err.code, "submit_failed");
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );

  await assert.rejects(
    () => submitSecretToIntake({
      submitUrl: "https://intake.dynacom.dev/v1/submit/echo",
      format: "single_line",
      value: secret,
      fetchImpl: async () => new Response(JSON.stringify({ secret_receipt_id: secret }), { status: 200 }),
    }),
    (err) => {
      assert.equal(err.code, "invalid_receipt");
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );

  await assert.rejects(
    () => submitSecretToIntake({
      submitUrl: "https://intake.dynacom.dev/v1/submit/alias",
      format: "single_line",
      value: secret,
      fetchImpl: async () => new Response(JSON.stringify({ receipt_id: makeSyntheticReceipt("alias") }), { status: 200 }),
    }),
    (err) => {
      assert.equal(err.code, "invalid_receipt");
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );
});

test("normalizeSecretIntakeControl, extractSecretIntakeControl, expiry, and decided receipt helper", () => {
  const q = makeSecretIntakeQuestion();
  const control = extractSecretIntakeControl(q);
  assert.ok(control);
  assert.equal(control.secret_name, "MY_APP_API_KEY");
  assert.equal(control.project, "DynacomSolutions/demo");
  assert.equal(control.format, "single_line");
  assert.equal(control.validUrl, true);
  assert.equal(control.destinationHost, "intake.dynacom.dev");

  assert.equal(normalizeSecretIntakeControl({ type: "duration_select" }), null);
  assert.equal(isSecretIntakeExpired("2020-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:00:00.000Z")), true);
  assert.equal(isSecretIntakeExpired("2099-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:00:00.000Z")), false);

  const receipt = makeSyntheticReceipt("decided");
  assert.equal(
    getRecordedSecretReceiptId({ approval_decision: { decision: "approved", granted: { secret_receipt_id: receipt } } }),
    receipt,
  );
  assert.equal(
    getRecordedSecretReceiptId({ approval_decision: { decision: "declined", granted: {} } }),
    null,
  );
});

test("momento-api-client routes secret_intake to Approvals and settles granted.secret_receipt_id only on approve", () => {
  const q = makeSecretIntakeQuestion();
  assert.equal(isApprovalQuestion(q), true);

  const receipt = makeSyntheticReceipt("settle");
  const approveBody = buildApprovalAnswerBody(q, {
    decision: "approved",
    reason: "rotated",
    grantedOverrides: { secret_receipt_id: receipt },
  });
  assert.deepEqual(approveBody.approval_decision, {
    decision: "approved",
    granted: { secret_receipt_id: receipt },
    reason: "rotated",
  });

  const declineBody = buildApprovalAnswerBody(q, {
    decision: "declined",
    reason: "not needed",
    grantedOverrides: { secret_receipt_id: receipt },
  });
  assert.deepEqual(declineBody.approval_decision, {
    decision: "declined",
    granted: {},
    reason: "not needed",
  });
});

test("en-GB and th i18n copy completeness", () => {
  const en = getSecretIntakeCopy("en-GB");
  const th = getSecretIntakeCopy("th");
  for (const key of Object.keys(en)) {
    assert.ok(key in th, `Missing Thai translation for key: ${key}`);
    if (typeof en[key] === "string") {
      assert.ok(en[key].trim().length > 0);
      assert.ok(th[key].trim().length > 0);
    } else if (typeof en[key] === "function") {
      assert.ok(en[key]("demo").trim().length > 0);
      assert.ok(th[key]("demo").trim().length > 0);
    }
  }
});

test("native-bottom-pill wires secret_intake without localStorage persistence or thick left borders", () => {
  const pillSrc = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf-8");
  const pillCss = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf-8");

  assert.match(pillSrc, /from "\.\/secret-intake\.mjs"/);
  assert.match(pillSrc, /pendingSecretReceipts/);
  assert.match(pillSrc, /grantedOverrides\.secret_receipt_id\s*=\s*receiptId/);
  assert.match(pillSrc, /data-ap-control":\s*"secret_intake"/);
  assert.match(pillSrc, /data-ap-secret-receipt":\s*activeSecretReceiptId/);
  assert.match(pillSrc, /WebkitTextSecurity:\s*"disc"/);
  assert.match(pillSrc, /MAX_SECRET_INTAKE_FILE_BYTES/);

  // Ensure CSS contains no banned thick left accent border inside secret intake classes.
  const secretCssStart = pillCss.indexOf(".mo-secret-intake");
  assert.ok(secretCssStart >= 0, "Expected .mo-secret-intake CSS rules");
  const secretCss = pillCss.slice(secretCssStart);
  assert.doesNotMatch(secretCss, /border-left\s*:\s*[34]px\s+solid/i);
});
