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
  threadLineage: string;
  openThread: string;
  showDetails: string;
  hideDetails: string;
  tabRunning: string;
  tabWaiting: string;
  tabReadyForTest: string;
  tabQuestions: string;
  tabApprovals: string;
  tabAdrs: string;
  adrEmpty: string;
  adrLoading: string;
  adrLoadError: string;
  adrRetry: string;
  adrRevision: (n: number) => string;
  adrApprove: string;
  adrRequestChanges: string;
  adrReject: string;
  adrSaveEdit: string;
  adrSaving: string;
  adrSubmitting: string;
  adrCommentLabel: string;
  adrCommentPlaceholder: string;
  adrCommentRequired: string;
  adrConflictsTitle: string;
  adrCommentsTitle: string;
  adrCommentsEmpty: string;
  adrCommentKindQuestion: string;
  adrCommentKindReply: string;
  adrCommentKindComment: string;
  adrCommentHumanRole: string;
  adrCommentAgentRole: string;
  adrAskPlaceholder: string;
  adrAskSubmit: string;
  adrAskSubmitting: string;
  adrAskError: string;
  adrCommentsRefresh: string;
  adrJustNow: string;
  adrMinutesAgo: (n: number) => string;
  adrHoursAgo: (n: number) => string;
  adrSupersedes: string;
  adrSupersededBy: string;
  adrSourcePath: string;
  adrImplementation: string;
  adrStatusProposed: string;
  adrStatusApproved: string;
  adrStatusChangesRequested: string;
  adrStatusRejected: string;
  adrStatusDeprecated: string;
  adrStatusSuperseded: string;
  adrImplNotStarted: string;
  adrImplInProgress: string;
  adrImplPartial: string;
  adrImplImplemented: string;
  adrImplVerified: string;
  adrImplNotApplicable: string;
  adrEditSaved: string;
  adrEditSaveError: string;
  adrUpdatedRemotely: string;
  adrDecisionSuccess: string;
  adrDecisionError: string;
  adrInvalidDecision: string;
  all: (n: number) => string;
  step: (index: number, total: number) => string;
  testStep: (index: number, total: number) => string;
  questionOf: (index: number, total: number) => string;
  questionNumber: (index: number) => string;
  mdrDefaultTitle: string;
  mdrMdxBadge: string;
  mdrEdit: string;
  mdrEdited: string;
  mdrDone: string;
  mdrCancel: string;
  mdrSource: string;
  mdrPreview: string;
  mdxMetadata: string;
  mdxImportsExports: string;
  mdxWarning: string;
  mdxTip: string;
  mdxNote: string;
  mdrEmptyPreview: string;
  mdrEditorLabel: (title: string) => string;
  mdrQuotedTextPlaceholder: string;
  mdrCommentPlaceholder: string;
  mdrInlineCommentLabel: string;
  mdrRemoveComment: string;
  mdrAddComment: string;
  composerAttachFiles: string;
  composerAttachmentsUnsupported: string;
  composerDictateReply: string;
  composerStopDictation: string;
  composerRetryUpload: string;
  composerRetryUploadFor: (label: string) => string;
  composerRemoveAttachment: string;
  composerRemoveAttachmentFor: (label: string) => string;
  composerWaitUploads: string;
  composerDictationActive: string;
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
  galleryZoomIn: string;
  galleryZoomOut: string;
  galleryZoomReset: string;
  galleryZoomFit: string;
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
    threadLineage: "Thread lineage",
    openThread: "Open thread",
    showDetails: "▸ Details",
    hideDetails: "▾ Hide details",
    tabRunning: "Running",
    tabWaiting: "Waiting",
    tabReadyForTest: "Ready for test",
    tabQuestions: "Questions",
    tabApprovals: "Approvals",
    tabAdrs: "ADRs",
    adrEmpty: "No proposed ADRs in this scope.",
    adrLoading: "Loading ADR…",
    adrLoadError: "Unable to load ADR details.",
    adrRetry: "Retry",
    adrRevision: (n) => `Rev ${n}`,
    adrApprove: "Approve",
    adrRequestChanges: "Request changes",
    adrReject: "Reject",
    adrSaveEdit: "Save edit",
    adrSaving: "Saving…",
    adrSubmitting: "Submitting…",
    adrCommentLabel: "Review comment",
    adrCommentPlaceholder: "Optional comment (required for Request changes unless inline comments are added)...",
    adrCommentRequired: "Add a review comment or at least one inline comment before requesting changes.",
    adrConflictsTitle: "Conflicts with",
    adrCommentsTitle: "Questions & comments",
    adrCommentsEmpty: "No questions or comments yet.",
    adrCommentKindQuestion: "Question",
    adrCommentKindReply: "Reply",
    adrCommentKindComment: "Comment",
    adrCommentHumanRole: "You",
    adrCommentAgentRole: "Agent",
    adrAskPlaceholder: "Ask a question about this ADR…",
    adrAskSubmit: "Ask question",
    adrAskSubmitting: "Sending…",
    adrAskError: "Failed to post question.",
    adrCommentsRefresh: "Refresh",
    adrJustNow: "just now",
    adrMinutesAgo: (n) => `${n}m ago`,
    adrHoursAgo: (n) => `${n}h ago`,
    adrSupersedes: "Supersedes",
    adrSupersededBy: "Superseded by",
    adrSourcePath: "Source",
    adrImplementation: "Implementation",
    adrStatusProposed: "Proposed",
    adrStatusApproved: "Approved",
    adrStatusChangesRequested: "Changes requested",
    adrStatusRejected: "Rejected",
    adrStatusDeprecated: "Deprecated",
    adrStatusSuperseded: "Superseded",
    adrImplNotStarted: "Not started",
    adrImplInProgress: "In progress",
    adrImplPartial: "Partial",
    adrImplImplemented: "Implemented",
    adrImplVerified: "Verified",
    adrImplNotApplicable: "Not applicable",
    adrEditSaved: "ADR edits saved.",
    adrEditSaveError: "Failed to save ADR edits.",
    adrUpdatedRemotely: "This ADR was updated remotely to a newer revision. Your draft was reset to the latest version.",
    adrDecisionSuccess: "Decision recorded.",
    adrDecisionError: "Failed to record ADR decision.",
    adrInvalidDecision: "Invalid decision.",
    all: (n) => `All (${n})`,
    step: (index, total) => `${index} / ${total}`,
    testStep: (index, total) => `Test ${index} / ${total}`,
    questionOf: (index, total) => `Question ${index} of ${total}`,
    questionNumber: (index) => `Question ${index}`,
    mdrDefaultTitle: "Markdown document",
    mdrMdxBadge: "MDX",
    mdrEdit: "Edit",
    mdrEdited: "Edited",
    mdrDone: "Done",
    mdrCancel: "Cancel",
    mdrSource: "Source",
    mdrPreview: "Preview",
    mdxMetadata: "Metadata",
    mdxImportsExports: "Imports / Exports",
    mdxWarning: "Warning",
    mdxTip: "Tip",
    mdxNote: "Note",
    mdrEmptyPreview: "No content yet. Tap Edit to add text.",
    mdrEditorLabel: (title) => `Edit ${title}`,
    mdrQuotedTextPlaceholder: "Quoted text",
    mdrCommentPlaceholder: "Comment",
    mdrInlineCommentLabel: "Inline comment",
    mdrRemoveComment: "Remove comment",
    mdrAddComment: "Add comment",
    composerAttachFiles: "Attach files",
    composerAttachmentsUnsupported: "Attachments are not supported for this field",
    composerDictateReply: "Dictate reply",
    composerStopDictation: "Stop dictation",
    composerRetryUpload: "Retry upload",
    composerRetryUploadFor: (label) => `Retry upload ${label}`,
    composerRemoveAttachment: "Remove attachment",
    composerRemoveAttachmentFor: (label) => `Remove ${label}`,
    composerWaitUploads: "Wait for attachments to finish uploading.",
    composerDictationActive: "Stop dictation before submitting.",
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
    galleryZoomIn: "Zoom in",
    galleryZoomOut: "Zoom out",
    galleryZoomReset: "Reset zoom to fit",
    galleryZoomFit: "Fit",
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
    timeLimitLabel: "ระยะเวลา",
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
    threadLineage: "สายลำดับเธรด",
    openThread: "เปิดเธรด",
    showDetails: "▸ รายละเอียด",
    hideDetails: "▾ ซ่อนรายละเอียด",
    tabRunning: "กำลังทำงาน",
    tabWaiting: "กำลังรอ",
    tabReadyForTest: "พร้อมทดสอบ",
    tabQuestions: "คำถาม",
    tabApprovals: "รออนุมัติ",
    tabAdrs: "ADR",
    adrEmpty: "ไม่มี ADR ที่รอพิจารณาในขอบเขตนี้",
    adrLoading: "กำลังโหลด ADR…",
    adrLoadError: "ไม่สามารถโหลดรายละเอียด ADR ได้",
    adrRetry: "ลองอีกครั้ง",
    adrRevision: (n) => `ฉบับที่ ${n}`,
    adrApprove: "อนุมัติ",
    adrRequestChanges: "ขอแก้ไข",
    adrReject: "ปฏิเสธ",
    adrSaveEdit: "บันทึกการแก้ไข",
    adrSaving: "กำลังบันทึก…",
    adrSubmitting: "กำลังส่ง…",
    adrCommentLabel: "ความคิดเห็นประกอบการตรวจสอบ",
    adrCommentPlaceholder: "ความคิดเห็นเพิ่มเติม (จำเป็นเมื่อเลือกขอแก้ไข หากไม่มีความคิดเห็นในเอกสาร)...",
    adrCommentRequired: "กรุณาเพิ่มความคิดเห็นหรือความคิดเห็นในเอกสารอย่างน้อยหนึ่งรายการก่อนขอแก้ไข",
    adrConflictsTitle: "ขัดแย้งกับ",
    adrCommentsTitle: "คำถามและความคิดเห็น",
    adrCommentsEmpty: "ยังไม่มีคำถามหรือความคิดเห็น",
    adrCommentKindQuestion: "คำถาม",
    adrCommentKindReply: "ตอบกลับ",
    adrCommentKindComment: "ความคิดเห็น",
    adrCommentHumanRole: "คุณ",
    adrCommentAgentRole: "เอเจนต์",
    adrAskPlaceholder: "ถามคำถามเกี่ยวกับ ADR นี้…",
    adrAskSubmit: "ถามคำถาม",
    adrAskSubmitting: "กำลังส่ง…",
    adrAskError: "ไม่สามารถส่งคำถามได้",
    adrCommentsRefresh: "รีเฟรช",
    adrJustNow: "เมื่อสักครู่",
    adrMinutesAgo: (n) => `${n} นาทีที่แล้ว`,
    adrHoursAgo: (n) => `${n} ชั่วโมงที่แล้ว`,
    adrSupersedes: "แทนที่",
    adrSupersededBy: "ถูกแทนที่โดย",
    adrSourcePath: "ไฟล์ต้นทาง",
    adrImplementation: "การพัฒนา",
    adrStatusProposed: "เสนอแล้ว",
    adrStatusApproved: "อนุมัติแล้ว",
    adrStatusChangesRequested: "ขอแก้ไข",
    adrStatusRejected: "ปฏิเสธ",
    adrStatusDeprecated: "เลิกใช้แล้ว",
    adrStatusSuperseded: "ถูกแทนที่แล้ว",
    adrImplNotStarted: "ยังไม่เริ่ม",
    adrImplInProgress: "กำลังดำเนินการ",
    adrImplPartial: "บางส่วน",
    adrImplImplemented: "พัฒนาเสร็จแล้ว",
    adrImplVerified: "ตรวจสอบแล้ว",
    adrImplNotApplicable: "ไม่เกี่ยวข้อง",
    adrEditSaved: "บันทึกการแก้ไข ADR แล้ว",
    adrEditSaveError: "ไม่สามารถบันทึกการแก้ไข ADR ได้",
    adrUpdatedRemotely: "ADR นี้ได้รับการอัปเดตเป็นฉบับใหม่จากเซิร์ฟเวอร์แล้ว แบบร่างเดิมของคุณถูกรีเซ็ตเป็นฉบับล่าสุดแล้ว",
    adrDecisionSuccess: "บันทึกการตัดสินใจแล้ว",
    adrDecisionError: "ไม่สามารถบันทึกการตัดสินใจ ADR ได้",
    adrInvalidDecision: "การตัดสินใจไม่ถูกต้อง",
    all: (n) => `ทั้งหมด (${n})`,
    step: (index, total) => `${index} / ${total}`,
    testStep: (index, total) => `ทดสอบ ${index} / ${total}`,
    questionOf: (index, total) => `คำถามที่ ${index} จาก ${total}`,
    questionNumber: (index) => `คำถามที่ ${index}`,
    mdrDefaultTitle: "เอกสาร Markdown",
    mdrMdxBadge: "MDX",
    mdrEdit: "แก้ไข",
    mdrEdited: "แก้ไขแล้ว",
    mdrDone: "เสร็จสิ้น",
    mdrCancel: "ยกเลิก",
    mdrSource: "โค้ด",
    mdrPreview: "ตัวอย่าง",
    mdxMetadata: "ข้อมูลเมตา",
    mdxImportsExports: "นำเข้า / ส่งออก",
    mdxWarning: "คำเตือน",
    mdxTip: "เคล็ดลับ",
    mdxNote: "หมายเหตุ",
    mdrEmptyPreview: "ยังไม่มีเนื้อหา แตะแก้ไขเพื่อเพิ่มข้อความ",
    mdrEditorLabel: (title) => `แก้ไข ${title}`,
    mdrQuotedTextPlaceholder: "ข้อความที่อ้างอิง",
    mdrCommentPlaceholder: "ความคิดเห็น",
    mdrInlineCommentLabel: "ความคิดเห็นในเอกสาร",
    mdrRemoveComment: "ลบความคิดเห็น",
    mdrAddComment: "เพิ่มความคิดเห็น",
    composerAttachFiles: "แนบไฟล์",
    composerAttachmentsUnsupported: "ช่องนี้ไม่รองรับการแนบไฟล์",
    composerDictateReply: "พิมพ์ด้วยเสียง",
    composerStopDictation: "หยุดพิมพ์ด้วยเสียง",
    composerRetryUpload: "ลองอัปโหลดอีกครั้ง",
    composerRetryUploadFor: (label) => `ลองอัปโหลด ${label} อีกครั้ง`,
    composerRemoveAttachment: "ลบไฟล์แนบ",
    composerRemoveAttachmentFor: (label) => `ลบ ${label}`,
    composerWaitUploads: "กรุณารอให้อัปโหลดไฟล์แนบเสร็จสิ้นก่อน",
    composerDictationActive: "กรุณาหยุดพิมพ์ด้วยเสียงก่อนส่ง",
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
    galleryZoomIn: "ขยายภาพ",
    galleryZoomOut: "ย่อภาพ",
    galleryZoomReset: "รีเซ็ตขนาดภาพ",
    galleryZoomFit: "พอดี",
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
