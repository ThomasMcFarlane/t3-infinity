export type PillLocale = "en-GB" | "th";

export type PillCopy = {
  customDurationPlaceholder: string;
  customDurationLabel: string;
  durationInvalid: string;
  grantScopeLabel: string;
  readyForTestLabel: string;
  approve: string;
  requestChanges: string;
  requestedLimits: string;
  all: (n: number) => string;
  step: (index: number, total: number) => string;
  testStep: (index: number, total: number) => string;
};

const COPY: Record<PillLocale, PillCopy> = {
  "en-GB": {
    customDurationPlaceholder: "e.g. 45m",
    customDurationLabel: "Custom duration",
    durationInvalid: "Enter a valid duration before approval (e.g. 30s, 15m, 2h, 1h30m).",
    grantScopeLabel: "Grant scope",
    readyForTestLabel: "Ready for test",
    approve: "Approve",
    requestChanges: "Request changes",
    requestedLimits: "Requested limits (read-only)",
    all: (n) => `All (${n})`,
    step: (index, total) => `${index} / ${total}`,
    testStep: (index, total) => `Test ${index} / ${total}`,
  },
  th: {
    customDurationPlaceholder: "เช่น 45m",
    customDurationLabel: "กำหนดระยะเวลาเอง",
    durationInvalid: "กรุณาระบุระยะเวลาให้ถูกต้องก่อนอนุมัติ (เช่น 30s, 15m, 2h, 1h30m)",
    grantScopeLabel: "ขอบเขตสิทธิ์",
    readyForTestLabel: "พร้อมทดสอบ",
    approve: "อนุมัติ",
    requestChanges: "ขอแก้ไข",
    requestedLimits: "ขีดจำกัดที่ขอ (อ่านอย่างเดียว)",
    all: (n) => `ทั้งหมด (${n})`,
    step: (index, total) => `${index} / ${total}`,
    testStep: (index, total) => `ทดสอบ ${index} / ${total}`,
  },
};

export function resolvePillLocale(raw?: string | null): PillLocale {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "th" || value.startsWith("th-")) return "th";
  return "en-GB";
}

export function getPillCopy(raw?: string | null): PillCopy {
  return COPY[resolvePillLocale(raw)];
}
