import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function read(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf-8");
}

test("mo-lnto05: shared secret-intake module is registered in shared.json, build-assets.py, and select-apk.sh", () => {
  const shared = JSON.parse(read("mobile/shared.json"));
  assert.ok(
    Array.isArray(shared.shared) && shared.shared.some(
      (entry) => entry.from === "src/secret-intake.mjs"
        && entry.to === "apps/mobile/src/features/infinity/secret-intake.mjs",
    ),
    "Expected src/secret-intake.mjs entry in mobile/shared.json",
  );

  const selectApk = read("mobile/scripts/select-apk.sh");
  assert.match(selectApk, /src\/secret-intake\.mjs/);

  const buildAssets = read("src/build-assets.py");
  assert.match(buildAssets, /"secret-intake"/);

  const dts = read("mobile/overlay/apps/mobile/src/features/infinity/secret-intake.d.mts");
  assert.match(dts, /export function validateSecretIntakeUrl/);
  assert.match(dts, /export function validateSecretReceiptId/);
  assert.match(dts, /export function submitSecretToIntake/);
  assert.match(dts, /export function extractSecretIntakeControl/);
});

test("mo-lnto05: Android QuestionDetail wires secret_intake with ephemeral state, receipt cache, and en-GB/th copy", () => {
  const questionDetail = read("mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx");
  assert.match(questionDetail, /from "\.\/secret-intake\.mjs"/);
  assert.match(questionDetail, /const pendingSecretReceipts = new Map<string, string>\(\)/);
  assert.match(questionDetail, /submitSecretToIntake\(/);
  assert.match(questionDetail, /grantedOverrides\.secret_receipt_id\s*=\s*receiptId/);
  assert.match(questionDetail, /testID="secret-intake-control"/);
  assert.match(questionDetail, /testID="secret-intake-receipt"/);
  assert.match(questionDetail, /testID="secret-intake-input"/);
  assert.match(questionDetail, /testID="secret-intake-multiline-input"/);
  assert.match(questionDetail, /testID="secret-intake-file-picker"/);
  assert.match(questionDetail, /secureTextEntry=\{!secretRevealed\}/);
  assert.match(questionDetail, /MAX_SECRET_INTAKE_FILE_BYTES/);
  assert.match(questionDetail, /getSecretIntakeCopy\(uiLocale\)/);

  // Confirm raw secret values are never written to Storage or drafts.
  assert.doesNotMatch(questionDetail, /Storage\.setItem.*secretValue/);
  assert.doesNotMatch(questionDetail, /drafts.*secretValue/);

  // Confirm react-doctor purity (no inline Date.now() in isSecretIntakeExpired call) and
  // guaranteed finally-block cleanup of Android DocumentPicker cache copies.
  assert.doesNotMatch(questionDetail, /isSecretIntakeExpired\([^)]*Date\.now\(\)/);
  assert.match(
    questionDetail,
    /const asset = picked\.assets\[0\];[\s\S]*?try\s*\{[\s\S]*?MAX_SECRET_INTAKE_FILE_BYTES[\s\S]*?fileObj\.base64\(\)[\s\S]*?\}\s*finally\s*\{[\s\S]*?removeDocumentPickerCacheFiles\(\[asset\.uri\]\)/,
    "Expected removeDocumentPickerCacheFiles([asset.uri]) in a finally block covering oversize and read-error exits",
  );

  const approvalCard = read("mobile/overlay/apps/mobile/src/features/infinity/approvalCard.ts");
  assert.match(approvalCard, /type === "secret_intake"/);

  const momentoDts = read("mobile/overlay/apps/mobile/src/features/infinity/momento-api-client.d.mts");
  assert.match(momentoDts, /secret_receipt_id\?:\s*string/);
});
