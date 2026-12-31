/**
 * Shared pure helper module for ADR 0031 `secret_intake` approval controls
 * (zero dependencies; shared across Desktop, Web, and Android/Mobile).
 *
 * Strict zero-secret invariant:
 * - Never include raw secret values in returned errors, logs, drafts,
 *   localStorage, AsyncStorage, URLs, or Momento request bodies.
 */

export const MAX_SECRET_INTAKE_FILE_BYTES = 65_536;

export const SECRET_INTAKE_FORMATS = Object.freeze(["single_line", "multiline", "file"]);
const SECRET_INTAKE_FORMAT_SET = new Set(SECRET_INTAKE_FORMATS);

const SECRET_RECEIPT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const BIDI_OR_HIDDEN_PATTERN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const IPV4_LITERAL_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export const SECRET_INTAKE_COPY = Object.freeze({
  "en-GB": Object.freeze({
    badge: "Secret stored directly",
    receiptLabel: "Receipt ID",
    projectLabel: "Project",
    destinationLabel: "Destination",
    retrySettlement: "Retry settlement",
    fileTooLarge: "The selected file exceeds the 64 KiB limit.",
    valueLabel: "Secret value",
    singleLinePlaceholder: "Enter secret value (sent directly to the secret store)",
    multilinePlaceholder: "Paste multi-line secret value (sent directly to the secret store)",
    fileLabel: "Choose secret file",
    fileSelected: (name) => `Selected file: ${name}`,
    fileClear: "Clear file",
    reveal: "Show secret",
    hide: "Hide secret",
    directNotice: "This value is sent directly over HTTPS to the secret store. Momento never stores or logs it.",
    required: "Enter a secret value before approving.",
    invalidUrl: "The secret submit URL must be a valid HTTPS DNS URL with no credentials, custom port, fragment, IP address, or localhost.",
    expired: "This secret intake link has expired.",
    submitFailed: (status) => `Could not store the secret in the secret store (${status}). Please retry.`,
    invalidReceipt: "The secret store did not return a valid receipt ID.",
    networkError: "Network error while sending the secret directly to the secret store. Please retry.",
    fileReadError: "Could not read the selected file. Please try again.",
    fileFallbackPlaceholder: "Paste base64-encoded file bytes (max 64 KiB)",
    fileFallbackHint: "Select a file or paste base64-encoded bytes (max 64 KiB). Sent directly to the secret store.",
  }),
  th: Object.freeze({
    badge: "บันทึกความลับโดยตรงแล้ว",
    receiptLabel: "รหัสใบรับ",
    projectLabel: "โปรเจกต์",
    destinationLabel: "ปลายทาง",
    retrySettlement: "ลองยืนยันการรับอีกครั้ง",
    fileTooLarge: "ไฟล์ที่เลือกมีขนาดเกินขีดจำกัด 64 KiB",
    valueLabel: "ค่าความลับ",
    singleLinePlaceholder: "กรอกค่าความลับ (ส่งตรงไปยังคลังความลับ)",
    multilinePlaceholder: "วางค่าความลับแบบหลายบรรทัด (ส่งตรงไปยังคลังความลับ)",
    fileLabel: "เลือกไฟล์ความลับ",
    fileSelected: (name) => `ไฟล์ที่เลือก: ${name}`,
    fileClear: "ล้างไฟล์",
    reveal: "แสดงค่าความลับ",
    hide: "ซ่อนค่าความลับ",
    directNotice: "ค่านี้จะถูกส่งผ่าน HTTPS ไปยังคลังความลับโดยตรง Momento จะไม่จัดเก็บหรือบันทึกค่านี้",
    required: "กรุณากรอกค่าความลับก่อนอนุมัติ",
    invalidUrl: "URL สำหรับส่งความลับต้องเป็นโดเมน HTTPS ที่ถูกต้อง และไม่มีข้อมูลยืนยันตัวตน พอร์ตที่กำหนดเอง แฟรกเมนต์ IP หรือ localhost",
    expired: "ลิงก์รับความลับนี้หมดอายุแล้ว",
    submitFailed: (status) => `ไม่สามารถบันทึกความลับไปยังคลังความลับได้ (${status}) กรุณาลองอีกครั้ง`,
    invalidReceipt: "คลังความลับไม่ส่งคืนรหัสใบรับที่ถูกต้อง",
    networkError: "เกิดข้อผิดพลาดเครือข่ายขณะส่งความลับไปยังคลังความลับโดยตรง กรุณาลองอีกครั้ง",
    fileReadError: "ไม่สามารถอ่านไฟล์ที่เลือกได้ กรุณาลองอีกครั้ง",
    fileFallbackPlaceholder: "วางข้อมูลไฟล์แบบ base64 (สูงสุด 64 KiB)",
    fileFallbackHint: "เลือกไฟล์หรือวางข้อมูลไฟล์แบบ base64 (สูงสุด 64 KiB) โดยจะส่งตรงไปยังคลังความลับ",
  }),
});

export function resolveSecretIntakeLocale(rawLocale) {
  if (typeof rawLocale === "string" && rawLocale.trim().toLowerCase().startsWith("th")) {
    return "th";
  }
  return "en-GB";
}

export function getSecretIntakeCopy(locale) {
  return SECRET_INTAKE_COPY[resolveSecretIntakeLocale(locale)];
}

function isLocalhostDomain(hostname) {
  const lower = hostname.replace(/\.+$/, "").toLowerCase();
  return lower === "localhost" || lower.endsWith(".localhost");
}

function hasControlChars(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasNonPrintableAscii(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return true;
  }
  return false;
}

/**
 * Validate a `secret_intake.submit_url`.
 * Must be a clean `https://` DNS URL with no embedded credentials, custom port,
 * fragment, IPv4/IPv6 literal, `localhost`/`.localhost`, whitespace, control
 * characters, or bidi/hidden/non-ASCII characters.
 *
 * Returns `{ ok: true, url, host }` or `{ ok: false, reason }`.
 */
export function validateSecretIntakeUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "invalid_type" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty" };
  }
  if (trimmed.length > 2048) {
    return { ok: false, reason: "too_long" };
  }
  if (/\s/.test(rawUrl)) {
    return { ok: false, reason: "whitespace" };
  }
  if (BIDI_OR_HIDDEN_PATTERN.test(trimmed)) {
    return { ok: false, reason: "bidi_or_hidden" };
  }
  if (hasControlChars(trimmed)) {
    return { ok: false, reason: "control_char" };
  }
  if (hasNonPrintableAscii(trimmed)) {
    return { ok: false, reason: "non_ascii" };
  }
  if (!trimmed.startsWith("https://")) {
    return { ok: false, reason: "not_https" };
  }
  if (trimmed.includes("#")) {
    return { ok: false, reason: "fragment" };
  }
  const afterScheme = trimmed.slice("https://".length);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes("\\") || trimmed.includes("\\")) {
    return { ok: false, reason: "malformed_url" };
  }
  if (authority.includes("@")) {
    return { ok: false, reason: "credentials" };
  }
  if (authority.includes(":") && !authority.startsWith("[")) {
    return { ok: false, reason: "custom_port" };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "malformed_url" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "not_https" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials" };
  }
  if (parsed.port !== "") {
    return { ok: false, reason: "custom_port" };
  }
  if (parsed.hash !== "") {
    return { ok: false, reason: "fragment" };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { ok: false, reason: "missing_host" };
  }
  if (host.startsWith("[")) {
    return { ok: false, reason: "ip_literal" };
  }
  if (IPV4_LITERAL_PATTERN.test(host)) {
    return { ok: false, reason: "ip_literal" };
  }
  if (isLocalhostDomain(host)) {
    return { ok: false, reason: "localhost" };
  }
  if (!host.includes(".")) {
    return { ok: false, reason: "not_dns" };
  }
  return { ok: true, url: parsed.href, host };
}

export function getSecretSubmitHost(rawUrl) {
  const result = validateSecretIntakeUrl(rawUrl);
  return result.ok ? result.host : null;
}

export function isValidSecretSubmitUrl(rawUrl) {
  return validateSecretIntakeUrl(rawUrl).ok;
}

function decodeBase64ToUtf8(encoded) {
  try {
    let binary = "";
    if (typeof atob === "function") {
      binary = atob(encoded);
    } else if (typeof Buffer !== "undefined") {
      return Buffer.from(encoded, "base64").toString("utf-8");
    } else {
      return null;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function encodeUtf8ToBase64(text) {
  try {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(text, "utf-8").toString("base64");
    }
    if (typeof TextEncoder === "function" && typeof btoa === "function") {
      const bytes = new TextEncoder().encode(text);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      return btoa(binary);
    }
    return null;
  } catch {
    return null;
  }
}

function toBase64Url(base64Value) {
  return base64Value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function addEchoForms(candidates, value) {
  if (typeof value !== "string" || !value) return;
  const trimmed = value.trim();
  const unpadded = value.replace(/=+$/, "");
  const trimmedUnpadded = trimmed.replace(/=+$/, "");
  for (const form of [value, trimmed, unpadded, trimmedUnpadded]) {
    if (form.length > 0) {
      candidates.add(form);
    }
  }
}

function addEncodedTextForms(candidates, text) {
  if (typeof text !== "string" || text.length === 0) return;
  const b64 = encodeUtf8ToBase64(text);
  if (b64) {
    addEchoForms(candidates, b64);
    addEchoForms(candidates, toBase64Url(b64));
  }
}

function collectEchoCheckValues(submittedSecrets, format) {
  const candidates = new Set();
  const list = Array.isArray(submittedSecrets)
    ? submittedSecrets
    : (typeof submittedSecrets === "string" ? [submittedSecrets] : []);
  for (const submittedSecret of list) {
    if (typeof submittedSecret !== "string" || submittedSecret.length === 0) continue;
    addEchoForms(candidates, submittedSecret);
    if (format === "file") {
      const trimmedB64 = submittedSecret.trim();
      if (trimmedB64.length > 0) {
        addEchoForms(candidates, toBase64Url(trimmedB64));
      }
    } else {
      addEncodedTextForms(candidates, submittedSecret);
      const trimmed = submittedSecret.trim();
      if (trimmed && trimmed !== submittedSecret) {
        addEncodedTextForms(candidates, trimmed);
      }
    }
    // Always attempt base64-to-UTF-8 decoding when format is "file" or when value looks like base64.
    const trimmedUnpadded = submittedSecret.trim().replace(/=+$/, "");
    if (
      format === "file"
      || (trimmedUnpadded.length >= 4 && /^[A-Za-z0-9+/]+$/.test(trimmedUnpadded))
    ) {
      const padded = trimmedUnpadded.length % 4 === 0
        ? trimmedUnpadded
        : trimmedUnpadded + "=".repeat(4 - (trimmedUnpadded.length % 4));
      const decoded = decodeBase64ToUtf8(padded);
      if (decoded !== null) {
        addEchoForms(candidates, decoded);
      }
    }
  }
  return Array.from(candidates);
}

const MIN_SUBSTRING_ECHO_LENGTH = 16;

/**
 * Validate an opaque non-secret receipt ID string.
 * Rejects invalid charset/length and any echoed secret across:
 * raw, trimmed, base64/base64url, unpadded base64, decoded UTF-8 file plaintext,
 * and long substring/prefix echoes of longer secrets.
 */
export function validateSecretReceiptId(rawReceiptId, submittedSecrets, format) {
  if (typeof rawReceiptId !== "string") return null;
  if (!SECRET_RECEIPT_ID_PATTERN.test(rawReceiptId)) return null;
  const checkValues = collectEchoCheckValues(submittedSecrets, format);
  if (checkValues.length > 0) {
    const candidateForms = new Set();
    addEchoForms(candidateForms, rawReceiptId);
    for (const checkValue of checkValues) {
      for (const candidateForm of candidateForms) {
        if (
          candidateForm === checkValue
          || candidateForm.includes(checkValue)
          || (candidateForm.length >= MIN_SUBSTRING_ECHO_LENGTH && checkValue.includes(candidateForm))
        ) {
          return null;
        }
      }
    }
  }
  return rawReceiptId;
}

/**
 * Strictly extract and validate `payload.secret_receipt_id`.
 * Never accepts `receipt_id` alias.
 */
export function parseSecretReceiptId(payload, submittedSecret, format) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (!Object.prototype.hasOwnProperty.call(payload, "secret_receipt_id")) return null;
  return validateSecretReceiptId(payload.secret_receipt_id, submittedSecret, format);
}

/**
 * Encode raw bytes to standard base64 without overflowing the call stack on 64 KiB inputs.
 */
export function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined" && typeof btoa !== "function") {
    return Buffer.from(bytes).toString("base64");
  }
  const chunkSize = 0x4000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Estimate raw byte length of a base64 string (rejecting malformed base64).
 */
export function estimateBase64ByteLength(rawBase64) {
  if (typeof rawBase64 !== "string") return null;
  const compact = rawBase64.replace(/\s+/g, "");
  if (!compact) return 0;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  if (compact.length % 4 === 1) return null;
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  const paddedGroups = Math.ceil(compact.length / 4);
  return Math.max(0, paddedGroups * 3 - padding);
}

function normalizeOptionalString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Normalize a single `secret_intake` approval control object.
 */
export function normalizeSecretIntakeControl(control) {
  if (!control || typeof control !== "object" || Array.isArray(control)) return null;
  if (control.type !== "secret_intake") return null;
  const secretName = normalizeOptionalString(control.secret_name);
  const project = normalizeOptionalString(control.project);
  const format = typeof control.format === "string" ? control.format.trim() : "";
  const submitUrl = typeof control.submit_url === "string" ? control.submit_url : "";
  const expiresAt = normalizeOptionalString(control.expires_at);
  if (!secretName || !project || !SECRET_INTAKE_FORMAT_SET.has(format) || !submitUrl || !expiresAt) {
    return null;
  }
  const id = normalizeOptionalString(control.id) ?? "secret_intake";
  const label = normalizeOptionalString(control.label) ?? secretName;
  const note = normalizeOptionalString(control.note);
  const urlValidation = validateSecretIntakeUrl(submitUrl);
  return {
    id,
    type: "secret_intake",
    label,
    secret_name: secretName,
    project,
    format,
    submit_url: submitUrl,
    expires_at: expiresAt,
    ...(note ? { note } : {}),
    validUrl: urlValidation.ok,
    destinationHost: urlValidation.ok ? urlValidation.host : null,
    urlInvalidReason: urlValidation.ok ? null : urlValidation.reason,
  };
}

/**
 * Extract the `secret_intake` control from a Momento question (if present).
 */
export function extractSecretIntakeControl(question) {
  const controls = Array.isArray(question?.approval?.controls)
    ? question.approval.controls
    : null;
  if (!controls) return null;
  for (const control of controls) {
    if (control?.type === "secret_intake") {
      return normalizeSecretIntakeControl(control);
    }
  }
  return null;
}

/**
 * Returns `true` if `expiresAt` ISO-8601 timestamp is at or before `nowMs`.
 */
export function isSecretIntakeExpired(expiresAt, nowMs = Date.now()) {
  if (typeof expiresAt !== "string" || !expiresAt.trim()) return false;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) && nowMs >= parsed;
}

/**
 * Read the recorded `secret_receipt_id` from a decided approval question.
 */
export function getRecordedSecretReceiptId(question) {
  const raw = question?.approval_decision?.granted?.secret_receipt_id;
  if (typeof raw !== "string") return null;
  return SECRET_RECEIPT_ID_PATTERN.test(raw) ? raw : null;
}

/**
 * Submit a secret directly over HTTPS to `submitUrl`.
 * Never echoes or embeds raw secret values in any returned error message.
 */
export async function submitSecretToIntake({
  submitUrl,
  format,
  value,
  filename,
  fetchImpl = globalThis.fetch,
}) {
  const urlCheck = validateSecretIntakeUrl(submitUrl);
  if (!urlCheck.ok) {
    const err = new Error("Invalid secret intake URL.");
    err.code = "invalid_url";
    err.reason = urlCheck.reason;
    throw err;
  }
  if (!SECRET_INTAKE_FORMAT_SET.has(format)) {
    const err = new Error("Unsupported secret intake format.");
    err.code = "invalid_format";
    throw err;
  }
  if (typeof value !== "string" || value.length === 0) {
    const err = new Error("Secret value is required.");
    err.code = "required";
    throw err;
  }
  if (format === "file") {
    const byteLength = estimateBase64ByteLength(value);
    if (byteLength === null) {
      const err = new Error("Invalid base64 file content.");
      err.code = "invalid_base64";
      throw err;
    }
    if (byteLength > MAX_SECRET_INTAKE_FILE_BYTES) {
      const err = new Error("Selected file exceeds the 64 KiB limit.");
      err.code = "file_too_large";
      throw err;
    }
  }
  if (typeof fetchImpl !== "function") {
    const err = new Error("Network transport is unavailable.");
    err.code = "network_error";
    throw err;
  }

  const payload = format === "file"
    ? {
      value,
      encoding: "base64",
      filename: normalizeOptionalString(filename) ?? "secret",
    }
    : {
      value,
      encoding: "utf-8",
    };

  let response;
  try {
    response = await fetchImpl(urlCheck.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      body: JSON.stringify(payload),
    });
  } catch {
    const err = new Error("Network error while sending secret to the secret store.");
    err.code = "network_error";
    throw err;
  }

  if (!response || !response.ok) {
    const status = typeof response?.status === "number" ? response.status : 0;
    const err = new Error(`Could not store the secret in the secret store (${status}).`);
    err.code = "submit_failed";
    err.status = status;
    throw err;
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  const receiptId = parseSecretReceiptId(body, value, format);
  if (!receiptId) {
    const err = new Error("The secret store did not return a valid receipt ID.");
    err.code = "invalid_receipt";
    throw err;
  }

  return receiptId;
}
