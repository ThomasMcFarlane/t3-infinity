export type PillLocale = "en-GB" | "th";

export type PillCopy = {
  customDurationPlaceholder: string;
  customDurationLabel: string;
  durationInvalid: string;
  durationEmpty: string;
  durationPositive: string;
  durationOutOfRange: string;
  durationMinError: (formatted: string) => string;
  durationMaxError: (formatted: string) => string;
  durationAllowedError: string;
  grantScopeLabel: string;
  timeLimitLabel: string;
  scopeLabel: string;
  readyForTestLabel: string;
  approve: string;
  requestChanges: string;
  requestedLimits: string;
  requestedPrefix: string;
  memoryLabel: string;
  cpuLabel: string;
  coresLabel: string;
  memoryInputLabel: string;
  cpuInputLabel: string;
  resourceRangeError: (min: string, max: string) => string;
  resourceNumberInvalid: string;
  resourceAdjustedNotice: (label: string, value: string) => string;
  checkGrantControls: string;
  decrease: (label: string) => string;
  increase: (label: string) => string;
  currentTurn: string;
  openThread: string;
  showDetails: string;
  hideDetails: string;
  tabRunning: string;
  tabWaiting: string;
  tabReadyForTest: string;
  tabQuestions: string;
  tabApprovals: string;
  all: (n: number) => string;
  step: (index: number, total: number) => string;
  testStep: (index: number, total: number) => string;
  questionOf: (index: number, total: number) => string;
  questionNumber: (index: number) => string;
  mdrDefaultTitle: string;
  mdrEdit: string;
  mdrEdited: string;
  mdrDone: string;
  mdrCancel: string;
  mdrEmptyPreview: string;
  mdrEditorLabel: (title: string) => string;
  mdrQuotedTextPlaceholder: string;
  mdrCommentPlaceholder: string;
  mdrRemoveComment: string;
  mdrAddComment: string;
  playAudio: string;
  pauseAudio: string;
  loadingAudio: string;
  audioUnavailable: string;
  retryAudio: string;
  audioSeekLabel: string;
  galleryLabel: string;
  galleryCount: (n: number) => string;
  galleryCounter: (index: number, total: number) => string;
  galleryOpenAria: (index: number, total: number, label?: string) => string;
  galleryPrev: string;
  galleryNext: string;
  galleryClose: string;
  galleryLoading: string;
  galleryUnavailable: string;
  galleryRetry: string;
  previewLoading: string;
  previewUnavailable: string;
};

const COPY: Record<PillLocale, PillCopy> = {
  "en-GB": {
    customDurationPlaceholder: "e.g. 45m",
    customDurationLabel: "Custom duration",
    durationInvalid: "Enter a valid duration before approval (e.g. 30s, 15m, 2h, 1h30m).",
    durationEmpty: "Enter a duration (e.g. 30s, 15m, 2h, 1h30m).",
    durationPositive: "Duration must be greater than 0.",
    durationOutOfRange: "Duration is out of range.",
    durationMinError: (formatted) => `Minimum duration is ${formatted}.`,
    durationMaxError: (formatted) => `Maximum duration is ${formatted}.`,
    durationAllowedError: "Select one of the allowed duration options.",
    grantScopeLabel: "Grant scope",
    timeLimitLabel: "Time limit",
    scopeLabel: "Scope",
    readyForTestLabel: "Ready for test",
    approve: "Approve",
    requestChanges: "Request changes",
    requestedLimits: "Requested limits (read-only)",
    requestedPrefix: "Requested",
    memoryLabel: "memory",
    cpuLabel: "CPU",
    coresLabel: "cores",
    memoryInputLabel: "Memory (GiB)",
    cpuInputLabel: "CPU (cores)",
    resourceRangeError: (min, max) => `Enter a value between ${min} and ${max}.`,
    resourceNumberInvalid: "Enter a valid positive number.",
    resourceAdjustedNotice: (label, value) =>
      `${label} adjusted to ${value}. Tap Approve again to confirm.`,
    checkGrantControls: "Check the grant controls and expiry.",
    decrease: (label) => `Decrease ${label}`,
    increase: (label) => `Increase ${label}`,
    currentTurn: "Current turn",
    openThread: "Open thread",
    showDetails: "▸ Details",
    hideDetails: "▾ Hide details",
    tabRunning: "Running",
    tabWaiting: "Waiting",
    tabReadyForTest: "Ready for test",
    tabQuestions: "Questions",
    tabApprovals: "Approvals",
    all: (n) => `All (${n})`,
    step: (index, total) => `${index} / ${total}`,
    testStep: (index, total) => `Test ${index} / ${total}`,
    questionOf: (index, total) => `Question ${index} of ${total}`,
    questionNumber: (index) => `Question ${index}`,
    mdrDefaultTitle: "Markdown document",
    mdrEdit: "Edit",
    mdrEdited: "Edited",
    mdrDone: "Done",
    mdrCancel: "Cancel",
    mdrEmptyPreview: "No content yet. Tap Edit to add text.",
    mdrEditorLabel: (title) => `Edit ${title}`,
    mdrQuotedTextPlaceholder: "Quoted text",
    mdrCommentPlaceholder: "Comment",
    mdrRemoveComment: "Remove comment",
    mdrAddComment: "Add comment",
    playAudio: "Play audio",
    pauseAudio: "Pause audio",
    loadingAudio: "Loading audio…",
    audioUnavailable: "Audio unavailable",
    retryAudio: "Retry",
    audioSeekLabel: "Seek audio",
    galleryLabel: "Screenshots",
    galleryCount: (n) => (n === 1 ? "1 screenshot" : `${n} screenshots`),
    galleryCounter: (index, total) => `${index} / ${total}`,
    galleryOpenAria: (index, total, label) => (label ? `Open screenshot ${index} of ${total}: ${label}` : `Open screenshot ${index} of ${total}`),
    galleryPrev: "Previous image",
    galleryNext: "Next image",
    galleryClose: "Close preview",
    galleryLoading: "Loading image…",
    galleryUnavailable: "Image unavailable",
    galleryRetry: "Retry",
    previewLoading: "Loading preview…",
    previewUnavailable: "Preview unavailable",
  },
  th: {
    customDurationPlaceholder: "เช่น 45m",
    customDurationLabel: "กำหนดระยะเวลาเอง",
    durationInvalid: "กรุณาระบุระยะเวลาให้ถูกต้องก่อนอนุมัติ (เช่น 30s, 15m, 2h, 1h30m)",
    durationEmpty: "กรุณาระบุระยะเวลา (เช่น 30s, 15m, 2h, 1h30m)",
    durationPositive: "ระยะเวลาต้องมากกว่า 0",
    durationOutOfRange: "ระยะเวลาอยู่นอกช่วงที่กำหนด",
    durationMinError: (formatted) => `ระยะเวลาขั้นต่ำคือ ${formatted}`,
    durationMaxError: (formatted) => `ระยะเวลาสูงสุดคือ ${formatted}`,
    durationAllowedError: "กรุณาเลือกตัวเลือกระยะเวลาที่อนุญาต",
    grantScopeLabel: "ขอบเขตสิทธิ์",
    timeLimitLabel: "จำกัดเวลา",
    scopeLabel: "ขอบเขตสิทธิ์",
    readyForTestLabel: "พร้อมทดสอบ",
    approve: "อนุมัติ",
    requestChanges: "ขอแก้ไข",
    requestedLimits: "ขีดจำกัดที่ขอ (อ่านอย่างเดียว)",
    requestedPrefix: "ที่ขอ",
    memoryLabel: "หน่วยความจำ",
    cpuLabel: "ซีพียู",
    coresLabel: "คอร์",
    memoryInputLabel: "หน่วยความจำ (GiB)",
    cpuInputLabel: "ซีพียู (คอร์)",
    resourceRangeError: (min, max) => `กรุณาระบุค่าระหว่าง ${min} ถึง ${max}`,
    resourceNumberInvalid: "กรุณาระบุตัวเลขที่มากกว่า 0",
    resourceAdjustedNotice: (label, value) =>
      `ปรับค่า${label}เป็น ${value} แล้ว กรุณาแตะอนุมัติอีกครั้งเพื่อยืนยัน`,
    checkGrantControls: "กรุณาตรวจสอบค่าสิทธิ์และวันหมดอายุ",
    decrease: (label) => `ลด${label}`,
    increase: (label) => `เพิ่ม${label}`,
    currentTurn: "รอบปัจจุบัน",
    openThread: "เปิดเธรด",
    showDetails: "▸ รายละเอียด",
    hideDetails: "▾ ซ่อนรายละเอียด",
    tabRunning: "กำลังทำงาน",
    tabWaiting: "กำลังรอ",
    tabReadyForTest: "พร้อมทดสอบ",
    tabQuestions: "คำถาม",
    tabApprovals: "รออนุมัติ",
    all: (n) => `ทั้งหมด (${n})`,
    step: (index, total) => `${index} / ${total}`,
    testStep: (index, total) => `ทดสอบ ${index} / ${total}`,
    questionOf: (index, total) => `คำถามที่ ${index} จาก ${total}`,
    questionNumber: (index) => `คำถามที่ ${index}`,
    mdrDefaultTitle: "เอกสาร Markdown",
    mdrEdit: "แก้ไข",
    mdrEdited: "แก้ไขแล้ว",
    mdrDone: "เสร็จสิ้น",
    mdrCancel: "ยกเลิก",
    mdrEmptyPreview: "ยังไม่มีเนื้อหา แตะแก้ไขเพื่อเพิ่มข้อความ",
    mdrEditorLabel: (title) => `แก้ไข ${title}`,
    mdrQuotedTextPlaceholder: "ข้อความที่อ้างอิง",
    mdrCommentPlaceholder: "ความคิดเห็น",
    mdrRemoveComment: "ลบความคิดเห็น",
    mdrAddComment: "เพิ่มความคิดเห็น",
    playAudio: "เล่นเสียง",
    pauseAudio: "หยุดเสียงชั่วคราว",
    loadingAudio: "กำลังโหลดเสียง…",
    audioUnavailable: "ไม่สามารถเล่นเสียงได้",
    retryAudio: "ลองอีกครั้ง",
    audioSeekLabel: "เลื่อนตำแหน่งเสียง",
    galleryLabel: "ภาพหน้าจอ",
    galleryCount: (n) => `${n} ภาพหน้าจอ`,
    galleryCounter: (index, total) => `${index} / ${total}`,
    galleryOpenAria: (index, total, label) => (label ? `เปิดภาพหน้าจอ ${index} จาก ${total}: ${label}` : `เปิดภาพหน้าจอ ${index} จาก ${total}`),
    galleryPrev: "ภาพก่อนหน้า",
    galleryNext: "ภาพถัดไป",
    galleryClose: "ปิดภาพตัวอย่าง",
    galleryLoading: "กำลังโหลดภาพ…",
    galleryUnavailable: "ไม่สามารถโหลดภาพได้",
    galleryRetry: "ลองอีกครั้ง",
    previewLoading: "กำลังโหลดตัวอย่าง…",
    previewUnavailable: "ไม่สามารถโหลดตัวอย่างได้",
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
