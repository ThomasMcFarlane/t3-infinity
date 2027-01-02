// Pure-ESM core for the Multi-Model Agent Orchestrator / Arbitration OpenUI
// component (`t3.agent_orchestrator.v1`, mo-ecieyd).
//
// Zero DOM, Node, or React dependencies so the same module runs across
// Desktop/Web (`src/agent-orchestrator-renderer.mjs`) and Mobile/Expo
// (`mobile/shared.json`).

export const AGENT_ORCHESTRATOR_SCHEMA_ID = "t3.agent_orchestrator.v1";

export const ORCHESTRATOR_LIMITS = Object.freeze({
  maxModels: 12,
  maxRounds: 12,
  maxMatrixRows: 64,
  maxFindingsPerModel: 32,
  maxDiffRows: 64,
  maxExchanges: 64,
  maxToolCalls: 128,
  maxConsensusBullets: 32,
  maxTextLength: 16384,
});

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const ACTIVE_STATUSES = new Set([
  "running",
  "working",
  "in_progress",
  "pending",
  "queued",
  "starting",
  "preparing",
]);
const DONE_STATUSES = new Set([
  "done",
  "completed",
  "complete",
  "finished",
  "settled",
  "ok",
  "success",
]);
const FAILED_STATUSES = new Set(["failed", "error", "errored", "cancelled", "canceled", "aborted"]);

export const ORCHESTRATOR_PROVIDER_META = Object.freeze({
  claude: Object.freeze({
    id: "claude",
    label: "Claude",
    color: "#D97757",
    border: "rgba(217, 119, 87, 0.36)",
    borderSelected: "rgba(217, 119, 87, 0.65)",
  }),
  codex: Object.freeze({
    id: "codex",
    label: "Codex",
    color: "#10A37F",
    border: "rgba(16, 163, 127, 0.36)",
    borderSelected: "rgba(16, 163, 127, 0.65)",
  }),
  gemini: Object.freeze({
    id: "gemini",
    label: "Gemini",
    color: "#6366F1",
    border: "rgba(99, 102, 241, 0.40)",
    borderSelected: "rgba(99, 102, 241, 0.68)",
  }),
  grok: Object.freeze({
    id: "grok",
    label: "Grok",
    color: "#D4D4D8",
    border: "rgba(212, 212, 216, 0.28)",
    borderSelected: "rgba(212, 212, 216, 0.56)",
  }),
  glm: Object.freeze({
    id: "glm",
    label: "GLM",
    color: "#38BDF8",
    border: "rgba(56, 189, 248, 0.36)",
    borderSelected: "rgba(56, 189, 248, 0.65)",
  }),
  antigravity: Object.freeze({
    id: "antigravity",
    label: "Antigravity",
    color: "#818CF8",
    border: "rgba(129, 140, 248, 0.38)",
    borderSelected: "rgba(129, 140, 248, 0.66)",
  }),
  opencode: Object.freeze({
    id: "opencode",
    label: "OpenCode",
    color: "#A78BFA",
    border: "rgba(167, 139, 250, 0.36)",
    borderSelected: "rgba(167, 139, 250, 0.65)",
  }),
  cursor: Object.freeze({
    id: "cursor",
    label: "Cursor",
    color: "#94A3B8",
    border: "rgba(148, 163, 184, 0.34)",
    borderSelected: "rgba(148, 163, 184, 0.62)",
  }),
  unknown: Object.freeze({
    id: "unknown",
    label: "Model",
    color: "#A1A1AA",
    border: "rgba(161, 161, 170, 0.30)",
    borderSelected: "rgba(161, 161, 170, 0.58)",
  }),
});

const PROVIDER_ALIASES = Object.freeze({
  claude: "claude",
  anthropic: "claude",
  "claude-code": "claude",
  opus: "claude",
  sonnet: "claude",
  haiku: "claude",
  codex: "codex",
  openai: "codex",
  gpt: "codex",
  o1: "codex",
  o3: "codex",
  o4: "codex",
  gemini: "gemini",
  google: "gemini",
  grok: "grok",
  xai: "grok",
  "x.ai": "grok",
  glm: "glm",
  "z.ai": "glm",
  zai: "glm",
  zhipu: "glm",
  antigravity: "antigravity",
  agy: "antigravity",
  opencode: "opencode",
  cursor: "cursor",
});

export const ORCHESTRATOR_STANCES = Object.freeze({
  agreed: Object.freeze({ kind: "adopted", glyph: "\u2713" }),
  agree: Object.freeze({ kind: "adopted", glyph: "\u2713" }),
  adopted: Object.freeze({ kind: "adopted", glyph: "\u2713" }),
  aligned: Object.freeze({ kind: "adopted", glyph: "\u2713" }),
  resolved: Object.freeze({ kind: "adopted", glyph: "\u2713" }),
  revised: Object.freeze({ kind: "revised", glyph: "\u21bb" }),
  updated: Object.freeze({ kind: "revised", glyph: "\u21bb" }),
  dissent: Object.freeze({ kind: "dissent", glyph: "\u2715" }),
  disagree: Object.freeze({ kind: "dissent", glyph: "\u2715" }),
  challenged: Object.freeze({ kind: "dissent", glyph: "\u2715" }),
  confirmed: Object.freeze({ kind: "confirmed", glyph: "\u2713" }),
  running: Object.freeze({ kind: "running", glyph: "\u2022" }),
  pending: Object.freeze({ kind: "confirmed", glyph: "\u00b7" }),
  failed: Object.freeze({ kind: "dissent", glyph: "!" }),
});

export const ORCHESTRATOR_COPY = Object.freeze({
  "en-GB": Object.freeze({
    stageParallel: "Parallel investigation",
    stageParallelCompact: "Parallel",
    stageArbitration: (count) =>
      count === 1 ? "Arbitration (1 round)" : `Arbitration (${count} rounds)`,
    stageArbitrationCompact: (count) => `Arbitration (${count})`,
    stageConsensus: "Consensus",
    rightPanel: "Right panel",
    expand: "Expand",
    promptLabel: "Prompt",
    modelsCount: (n) => (n === 1 ? "1 model" : `${n} models`),
    roundLabel: (n, total) => (total > 1 ? `Round ${n}/${total}` : `Round ${n}`),
    roundCompact: (n, total) => (total > 1 ? `R${n}/${total}` : `R${n}`),
    roundShort: (n) => `R${n}`,
    arbitrationLabel: "Arbitration",
    peerInputs: (n) => `Peer inputs: ${n}`,
    peerInputsCompact: (n) => (n === 1 ? "1 peer" : `${n} peers`),
    peerDossiers: (n) =>
      n === 1 ? "Received 1 peer dossier" : `Received ${n} peer dossiers`,
    findingHeader: "Finding",
    finished: "Finished",
    running: "Running",
    failed: "Failed",
    tokens: "Tokens",
    cost: "Cost",
    wallTime: "Wall time",
    speedup: "Speedup",
    peerInputsMetric: "Peer inputs",
    consensusMetric: "Consensus",
    roundsMetric: "Rounds",
    tabFindings: "Findings",
    tabArbitration: "Arbitration",
    tabToolTrace: "Tool trace",
    inspectorClose: "Close inspector",
    inspectorBack: "Back to thread",
    inspectorExpand: "Expand inspector",
    inspectorCollapse: "Restore inspector",
    inspectorFullTrace: "Full trace",
    inspectorOpenThread: "Open thread",
    inspectorEmptyFindings: "No Stage 1 findings recorded for this model.",
    inspectorEmptyArbitration: "No arbitration rounds recorded for this model.",
    inspectorEmptyTools: "No tool calls recorded for this model.",
    stage1FindingsTitle: "Stage 1 · Parallel findings",
    critiquePromptTitle: "Cross-examination prompt",
    roundDiffTitle: (from, to) => `Round ${from} \u2192 Round ${to} diff`,
    diffTitle: "Position diff",
    toolTraceTitle: "Tool trace",
    callsCount: (n) => (n === 1 ? "1 call" : `${n} calls`),
    returnedAfterCalls: (n) =>
      n === 1 ? "Returned after 1 tool call" : `Returned after ${n} tool calls`,
    runningStatus: "Investigating...",
    failedStatus: "Run failed",
    rawPayloadToggle: "Raw orchestrator JSON",
    togglePromptAria: "Toggle prompt details",
    toggleMetricsAria: "Toggle run metrics",
    openInspectorAria: (model) => `Inspect ${model}`,
    stances: Object.freeze({
      agreed: "Agreed",
      agree: "Agree",
      adopted: "Adopted",
      aligned: "Aligned",
      resolved: "Resolved",
      revised: "Revised",
      updated: "Revised",
      dissent: "Dissent",
      disagree: "Dissent",
      challenged: "Challenged",
      confirmed: "Confirmed",
      running: "Running",
      pending: "Pending",
      failed: "Failed",
    }),
  }),
  th: Object.freeze({
    stageParallel: "\u0e2a\u0e33\u0e23\u0e27\u0e08\u0e41\u0e1a\u0e1a\u0e02\u0e19\u0e32\u0e19",
    stageParallelCompact: "\u0e02\u0e19\u0e32\u0e19",
    stageArbitration: (count) => `\u0e2d\u0e19\u0e38\u0e0d\u0e32\u0e42\u0e15\u0e15\u0e38\u0e25\u0e32\u0e01\u0e32\u0e23 (${count} \u0e23\u0e2d\u0e1a)`,
    stageArbitrationCompact: (count) => `\u0e1e\u0e34\u0e08\u0e32\u0e23\u0e13\u0e32 (${count})`,
    stageConsensus: "\u0e02\u0e49\u0e2d\u0e2a\u0e23\u0e38\u0e1b\u0e23\u0e48\u0e27\u0e21",
    rightPanel: "\u0e41\u0e1c\u0e07\u0e14\u0e49\u0e32\u0e19\u0e02\u0e27\u0e32",
    expand: "\u0e02\u0e22\u0e32\u0e22",
    promptLabel: "\u0e04\u0e33\u0e2a\u0e31\u0e48\u0e07",
    modelsCount: (n) => `${n} \u0e42\u0e21\u0e40\u0e14\u0e25`,
    roundLabel: (n, total) => (total > 1 ? `\u0e23\u0e2d\u0e1a ${n}/${total}` : `\u0e23\u0e2d\u0e1a ${n}`),
    roundCompact: (n, total) => (total > 1 ? `R${n}/${total}` : `R${n}`),
    roundShort: (n) => `R${n}`,
    arbitrationLabel: "\u0e01\u0e32\u0e23\u0e1e\u0e34\u0e08\u0e32\u0e23\u0e13\u0e32\u0e23\u0e48\u0e27\u0e21",
    peerInputs: (n) => `\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25\u0e08\u0e32\u0e01\u0e42\u0e21\u0e40\u0e14\u0e25\u0e2d\u0e37\u0e48\u0e19: ${n}`,
    peerInputsCompact: (n) => `${n} \u0e42\u0e21\u0e40\u0e14\u0e25`,
    peerDossiers: (n) => `\u0e23\u0e31\u0e1a\u0e23\u0e32\u0e22\u0e07\u0e32\u0e19\u0e08\u0e32\u0e01 ${n} \u0e42\u0e21\u0e40\u0e14\u0e25`,
    findingHeader: "\u0e1b\u0e23\u0e30\u0e40\u0e14\u0e47\u0e19\u0e17\u0e35\u0e48\u0e1e\u0e1a",
    finished: "\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e2a\u0e34\u0e49\u0e19",
    running: "\u0e01\u0e33\u0e25\u0e31\u0e07\u0e17\u0e33\u0e07\u0e32\u0e19",
    failed: "\u0e25\u0e49\u0e21\u0e40\u0e2b\u0e25\u0e27",
    tokens: "\u0e42\u0e17\u0e40\u0e04\u0e19",
    cost: "\u0e04\u0e48\u0e32\u0e43\u0e0a\u0e49\u0e08\u0e48\u0e32\u0e22",
    wallTime: "\u0e40\u0e27\u0e25\u0e32\u0e23\u0e27\u0e21",
    speedup: "\u0e04\u0e27\u0e32\u0e21\u0e40\u0e23\u0e47\u0e27\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e02\u0e36\u0e49\u0e19",
    peerInputsMetric: "\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25\u0e40\u0e1e\u0e37\u0e48\u0e2d\u0e19",
    consensusMetric: "\u0e02\u0e49\u0e2d\u0e2a\u0e23\u0e38\u0e1b",
    roundsMetric: "\u0e23\u0e2d\u0e1a",
    tabFindings: "\u0e1c\u0e25\u0e2a\u0e33\u0e23\u0e27\u0e08",
    tabArbitration: "\u0e01\u0e32\u0e23\u0e1e\u0e34\u0e08\u0e32\u0e23\u0e13\u0e32",
    tabToolTrace: "\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e40\u0e04\u0e23\u0e37\u0e48\u0e2d\u0e07\u0e21\u0e37\u0e2d",
    inspectorClose: "\u0e1b\u0e34\u0e14\u0e2b\u0e19\u0e49\u0e32\u0e15\u0e48\u0e32\u0e07\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a",
    inspectorBack: "\u0e01\u0e25\u0e31\u0e1a\u0e44\u0e1b\u0e22\u0e31\u0e07\u0e40\u0e18\u0e23\u0e14",
    inspectorExpand: "\u0e02\u0e22\u0e32\u0e22\u0e2b\u0e19\u0e49\u0e32\u0e15\u0e48\u0e32\u0e07\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a",
    inspectorCollapse: "\u0e22\u0e48\u0e2d\u0e2b\u0e19\u0e49\u0e32\u0e15\u0e48\u0e32\u0e07\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a",
    inspectorFullTrace: "\u0e14\u0e39\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e40\u0e15\u0e47\u0e21",
    inspectorOpenThread: "\u0e40\u0e1b\u0e34\u0e14\u0e40\u0e18\u0e23\u0e14",
    inspectorEmptyFindings: "\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e21\u0e35\u0e1c\u0e25\u0e01\u0e32\u0e23\u0e2a\u0e33\u0e23\u0e27\u0e08\u0e2a\u0e33\u0e2b\u0e23\u0e31\u0e1a\u0e42\u0e21\u0e40\u0e14\u0e25\u0e19\u0e35\u0e49",
    inspectorEmptyArbitration: "\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e21\u0e35\u0e23\u0e2d\u0e1a\u0e01\u0e32\u0e23\u0e1e\u0e34\u0e08\u0e32\u0e23\u0e13\u0e32\u0e2a\u0e33\u0e2b\u0e23\u0e31\u0e1a\u0e42\u0e21\u0e40\u0e14\u0e25\u0e19\u0e35\u0e49",
    inspectorEmptyTools: "\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e21\u0e35\u0e01\u0e32\u0e23\u0e40\u0e23\u0e35\u0e22\u0e01\u0e43\u0e0a\u0e49\u0e40\u0e04\u0e23\u0e37\u0e48\u0e2d\u0e07\u0e21\u0e37\u0e2d\u0e2a\u0e33\u0e2b\u0e23\u0e31\u0e1a\u0e42\u0e21\u0e40\u0e14\u0e25\u0e19\u0e35\u0e49",
    stage1FindingsTitle: "\u0e02\u0e31\u0e49\u0e19\u0e17\u0e35\u0e48 1 · \u0e1c\u0e25\u0e01\u0e32\u0e23\u0e2a\u0e33\u0e23\u0e27\u0e08\u0e41\u0e1a\u0e1a\u0e02\u0e19\u0e32\u0e19",
    critiquePromptTitle: "\u0e04\u0e33\u0e2a\u0e31\u0e48\u0e07\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a\u0e44\u0e02\u0e27\u0e49",
    roundDiffTitle: (from, to) => `\u0e04\u0e27\u0e32\u0e21\u0e41\u0e15\u0e01\u0e15\u0e48\u0e32\u0e07 \u0e23\u0e2d\u0e1a ${from} \u2192 \u0e23\u0e2d\u0e1a ${to}`,
    diffTitle: "\u0e04\u0e27\u0e32\u0e21\u0e41\u0e15\u0e01\u0e15\u0e48\u0e32\u0e07\u0e02\u0e2d\u0e07\u0e08\u0e38\u0e14\u0e22\u0e37\u0e19",
    toolTraceTitle: "\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e01\u0e32\u0e23\u0e43\u0e0a\u0e49\u0e40\u0e04\u0e23\u0e37\u0e48\u0e2d\u0e07\u0e21\u0e37\u0e2d",
    callsCount: (n) => `${n} \u0e04\u0e23\u0e31\u0e49\u0e07`,
    returnedAfterCalls: (n) => `\u0e40\u0e2a\u0e23\u0e47\u0e08\u0e2a\u0e34\u0e49\u0e19\u0e2b\u0e25\u0e31\u0e07\u0e40\u0e23\u0e35\u0e22\u0e01\u0e40\u0e04\u0e23\u0e37\u0e48\u0e2d\u0e07\u0e21\u0e37\u0e2d ${n} \u0e04\u0e23\u0e31\u0e49\u0e07`,
    runningStatus: "\u0e01\u0e33\u0e25\u0e31\u0e07\u0e2a\u0e33\u0e23\u0e27\u0e08...",
    failedStatus: "\u0e01\u0e32\u0e23\u0e17\u0e33\u0e07\u0e32\u0e19\u0e25\u0e49\u0e21\u0e40\u0e2b\u0e25\u0e27",
    rawPayloadToggle: "\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25 JSON \u0e14\u0e34\u0e1a",
    togglePromptAria: "\u0e2a\u0e25\u0e31\u0e1a\u0e41\u0e2a\u0e14\u0e07\u0e23\u0e32\u0e22\u0e25\u0e30\u0e40\u0e2d\u0e35\u0e22\u0e14\u0e04\u0e33\u0e2a\u0e31\u0e48\u0e07",
    toggleMetricsAria: "\u0e2a\u0e25\u0e31\u0e1a\u0e41\u0e2a\u0e14\u0e07\u0e2a\u0e16\u0e34\u0e15\u0e34\u0e01\u0e32\u0e23\u0e17\u0e33\u0e07\u0e32\u0e19",
    openInspectorAria: (model) => `\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a ${model}`,
    stances: Object.freeze({
      agreed: "\u0e40\u0e2b\u0e47\u0e19\u0e1e\u0e49\u0e2d\u0e07",
      agree: "\u0e40\u0e2b\u0e47\u0e19\u0e14\u0e49\u0e27\u0e22",
      adopted: "\u0e22\u0e2d\u0e21\u0e23\u0e31\u0e1a",
      aligned: "\u0e2a\u0e2d\u0e14\u0e04\u0e25\u0e49\u0e2d\u0e07",
      resolved: "\u0e02\u0e49\u0e2d\u0e22\u0e38\u0e15\u0e34",
      revised: "\u0e1b\u0e23\u0e31\u0e1a\u0e41\u0e01\u0e49",
      updated: "\u0e1b\u0e23\u0e31\u0e1a\u0e41\u0e01\u0e49",
      dissent: "\u0e40\u0e2b\u0e47\u0e19\u0e15\u0e48\u0e32\u0e07",
      disagree: "\u0e40\u0e2b\u0e47\u0e19\u0e15\u0e48\u0e32\u0e07",
      challenged: "\u0e17\u0e31\u0e01\u0e17\u0e49\u0e27\u0e07",
      confirmed: "\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19",
      running: "\u0e01\u0e33\u0e25\u0e31\u0e07\u0e17\u0e33\u0e07\u0e32\u0e19",
      pending: "\u0e23\u0e2d\u0e14\u0e33\u0e40\u0e19\u0e34\u0e19\u0e01\u0e32\u0e23",
      failed: "\u0e25\u0e49\u0e21\u0e40\u0e2b\u0e25\u0e27",
    }),
  }),
});

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeString(value, maxLen = ORCHESTRATOR_LIMITS.maxTextLength) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(CONTROL_CHAR_RE, "").trim();
  if (!cleaned) return "";
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function safeId(value, fallback) {
  const cleaned = sanitizeString(value, 160);
  if (!cleaned || UNSAFE_KEYS.has(cleaned)) return fallback;
  return cleaned;
}

function toFiniteNonNegative(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function toTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 1e11 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function resolveOrchestratorLocale(locale = null) {
  const raw = typeof locale === "string" && locale.trim()
    ? locale.trim().toLowerCase()
    : (typeof globalThis.document?.documentElement?.lang === "string" && globalThis.document.documentElement.lang.trim()
      ? globalThis.document.documentElement.lang.trim().toLowerCase()
      : (typeof globalThis.navigator?.language === "string" ? globalThis.navigator.language.toLowerCase() : "en-gb"));
  if (raw === "th" || raw.startsWith("th-") || raw.startsWith("th_")) return "th";
  return "en-GB";
}

export function getOrchestratorCopy(locale = null) {
  const resolved = resolveOrchestratorLocale(locale);
  return ORCHESTRATOR_COPY[resolved] ?? ORCHESTRATOR_COPY["en-GB"];
}

export function resolveOrchestratorProvider(providerOrModel) {
  const raw = sanitizeString(providerOrModel, 120).toLowerCase();
  if (!raw) return "unknown";
  if (Object.hasOwn(PROVIDER_ALIASES, raw)) return PROVIDER_ALIASES[raw];
  for (const [needle, canonical] of Object.entries(PROVIDER_ALIASES)) {
    if (raw.includes(needle)) return canonical;
  }
  return "unknown";
}

export function getOrchestratorProviderMeta(providerOrModel) {
  const id = resolveOrchestratorProvider(providerOrModel);
  return ORCHESTRATOR_PROVIDER_META[id] ?? ORCHESTRATOR_PROVIDER_META.unknown;
}

export function deriveShortModelName(modelName, providerId = null) {
  const cleaned = sanitizeString(modelName, 80);
  const provider = resolveOrchestratorProvider(providerId || cleaned);
  if (!cleaned) return getOrchestratorProviderMeta(provider).label;
  const lower = cleaned.toLowerCase();
  if (lower.startsWith("claude")) return "Claude";
  if (lower.startsWith("gpt-")) {
    const match = cleaned.match(/^(GPT-[0-9.]+)/i);
    return match ? match[1].toUpperCase() : "GPT";
  }
  if (lower.startsWith("gemini")) return "Gemini";
  if (lower.startsWith("grok")) return "Grok";
  if (lower.startsWith("glm")) {
    const match = cleaned.match(/^(GLM-[0-9.]+)/i);
    return match ? match[1].toUpperCase() : "GLM";
  }
  const firstToken = cleaned.split(/\s+/)[0];
  return firstToken.length <= 14 ? firstToken : firstToken.slice(0, 14);
}

export function normalizeStance(rawStance, locale = "en-GB") {
  const copy = getOrchestratorCopy(locale);
  const raw = sanitizeString(rawStance, 40);
  const key = raw.toLowerCase().replace(/[\s_-]+/g, "");
  const mappedKey = Object.hasOwn(ORCHESTRATOR_STANCES, key)
    ? key
    : (key.includes("adopt") ? "adopted"
      : key.includes("align") ? "aligned"
      : key.includes("resolv") ? "resolved"
      : key.includes("revis") || key.includes("updat") ? "revised"
      : key.includes("dissent") || key.includes("disagree") || key.includes("challeng") ? "dissent"
      : key.includes("confirm") ? "confirmed"
      : key.includes("agree") ? "agreed"
      : key.includes("run") || key.includes("work") ? "running"
      : key.includes("fail") || key.includes("err") ? "failed"
      : "confirmed");
  const entry = ORCHESTRATOR_STANCES[mappedKey] ?? ORCHESTRATOR_STANCES.confirmed;
  const label = copy.stances[mappedKey] ?? (raw || copy.stances.confirmed);
  return {
    key: mappedKey,
    kind: entry.kind,
    glyph: entry.glyph,
    label,
  };
}

export function formatDurationCompact(ms) {
  const value = toFiniteNonNegative(ms);
  if (value === null) return "";
  if (value < 1000) return `${Math.round(value)}ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1).replace(/\.0$/, ".0")}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${mins}m ${rem}s`;
}

export function formatTokensCompact(tokens) {
  const value = toFiniteNonNegative(tokens);
  if (value === null) return "";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatCostUsd(costUsd) {
  const value = toFiniteNonNegative(costUsd);
  if (value === null) return "";
  if (value === 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

export function formatSpeedup(speedup) {
  const value = toFiniteNonNegative(speedup);
  if (value === null || value <= 0) return "";
  return `${value.toFixed(1)}x`;
}

function normalizeStatus(rawStatus, fallback = "done") {
  const raw = sanitizeString(rawStatus, 40).toLowerCase();
  if (!raw) return fallback;
  if (ACTIVE_STATUSES.has(raw)) return "running";
  if (FAILED_STATUSES.has(raw)) return "failed";
  if (DONE_STATUSES.has(raw)) return "done";
  return fallback;
}

function normalizeDiffRow(item) {
  if (!isRecord(item)) return null;
  const text = sanitizeString(item.text ?? item.line ?? item.value, 400);
  if (!text) return null;
  const rawKind = sanitizeString(item.kind ?? item.type ?? item.op, 20).toLowerCase();
  const kind = rawKind === "add" || rawKind === "added" || rawKind === "+"
    ? "add"
    : (rawKind === "del" || rawKind === "remove" || rawKind === "removed" || rawKind === "-"
      ? "del"
      : (rawKind === "warn" || rawKind === "optional" || rawKind === "!" || rawKind === "~"
        ? "warn"
        : "neutral"));
  const sign = sanitizeString(item.sign, 4) || (kind === "add" ? "+" : kind === "del" ? "-" : kind === "warn" ? "!" : "~");
  const meta = sanitizeString(item.meta ?? item.label ?? item.note, 80);
  return { kind, sign, text, meta };
}

function normalizeExchangeItem(item) {
  if (!isRecord(item)) return null;
  const text = sanitizeString(item.text ?? item.summary ?? item.message, 1200);
  if (!text) return null;
  const provider = resolveOrchestratorProvider(item.provider ?? item.model ?? item.from);
  const model = sanitizeString(item.model ?? item.from ?? getOrchestratorProviderMeta(provider).label, 80);
  const tag = sanitizeString(item.tag ?? item.badge ?? item.stance, 60);
  const rawTone = sanitizeString(item.tone ?? item.tagKind, 24).toLowerCase();
  const tone = rawTone === "adopted" || rawTone === "green" || rawTone === "success"
    ? "adopted"
    : (rawTone === "amber" || rawTone === "dissent" || rawTone === "warning"
      ? "amber"
      : (rawTone === "blue" || rawTone === "revised" || rawTone === "info" ? "blue" : "neutral"));
  return { provider, model, tag, tone, text };
}

function normalizeToolCall(item) {
  if (!isRecord(item)) return null;
  const title = sanitizeString(item.title ?? item.name ?? item.tool ?? item.command, 200);
  if (!title) return null;
  const detail = sanitizeString(item.detail ?? item.summary ?? item.output, 320);
  const durationMs = toFiniteNonNegative(item.durationMs ?? item.duration_ms);
  const durationLabel = sanitizeString(item.duration ?? item.time, 24) || formatDurationCompact(durationMs);
  const kind = sanitizeString(item.kind ?? item.type, 24).toLowerCase() === "exchange" ? "exchange" : "terminal";
  return { title, detail, durationMs, durationLabel, kind };
}

function normalizeStage1Model(raw, idx) {
  if (!isRecord(raw)) return null;
  // Never honour "lead" role/flag: Thomas explicitly banned any Lead agent row or badge.
  const provider = resolveOrchestratorProvider(raw.provider ?? raw.vendor ?? raw.model ?? raw.id);
  const id = safeId(raw.id ?? raw.modelId ?? raw.key, `model-${idx + 1}`);
  const model = sanitizeString(raw.model ?? raw.name ?? raw.label, 80) || getOrchestratorProviderMeta(provider).label;
  const short = sanitizeString(raw.short ?? raw.shortName, 32) || deriveShortModelName(model, provider);
  const title = sanitizeString(raw.title ?? raw.topic ?? raw.focus ?? raw.role, 120) || model;
  const status = normalizeStatus(raw.status, "done");
  const toolCallsRaw = Array.isArray(raw.toolTrace ?? raw.toolCalls ?? raw.tools)
    ? (raw.toolTrace ?? raw.toolCalls ?? raw.tools)
        .slice(0, ORCHESTRATOR_LIMITS.maxToolCalls)
        .map(normalizeToolCall)
        .filter(Boolean)
    : [];
  const toolCallCount = toFiniteNonNegative(raw.toolCallCount ?? raw.tool_call_count) ?? toolCallsRaw.length;
  const durationMs = toFiniteNonNegative(raw.durationMs ?? raw.duration_ms);
  const durationLabel = sanitizeString(raw.duration ?? raw.time, 24) || formatDurationCompact(durationMs);
  const tokens = toFiniteNonNegative(raw.tokens ?? raw.totalTokens ?? raw.total_tokens);
  const tokensLabel = sanitizeString(raw.tokensLabel ?? raw.tokens_label, 24) || formatTokensCompact(tokens);
  const costUsd = toFiniteNonNegative(raw.costUsd ?? raw.cost_usd ?? raw.cost);
  const costLabel = sanitizeString(raw.costLabel ?? raw.cost_label, 24)
    || (typeof raw.cost === "string" && raw.cost.trim().startsWith("$") ? sanitizeString(raw.cost, 24) : formatCostUsd(costUsd));
  const summary = sanitizeString(raw.summary ?? raw.output ?? raw.finding ?? raw.preview, 400);
  const statusText = sanitizeString(raw.statusText ?? raw.activity ?? raw.status_text, 120);
  const findings = Array.isArray(raw.findings)
    ? raw.findings.slice(0, ORCHESTRATOR_LIMITS.maxFindingsPerModel)
        .map((f) => {
          if (typeof f === "string") {
            const text = sanitizeString(f, 1000);
            return text ? { title: "", text, evidence: "" } : null;
          }
          if (!isRecord(f)) return null;
          const text = sanitizeString(f.text ?? f.summary ?? f.detail, 1200);
          const fTitle = sanitizeString(f.title ?? f.heading, 160);
          const evidence = sanitizeString(f.evidence ?? f.ref ?? f.citation, 200);
          if (!text && !fTitle) return null;
          return { title: fTitle, text, evidence };
        })
        .filter(Boolean)
    : [];
  const threadId = sanitizeString(raw.threadId ?? raw.thread_id, 160) || null;
  const environmentId = sanitizeString(raw.environmentId ?? raw.environment_id, 120) || null;
  const startedAtMs = toTimestampMs(raw.startedAt ?? raw.started_at);

  return {
    id,
    provider,
    model,
    short,
    title,
    status,
    statusText,
    summary,
    toolCallCount,
    toolTrace: toolCallsRaw,
    findings,
    durationMs,
    durationLabel,
    tokens,
    tokensLabel,
    costUsd,
    costLabel,
    threadId,
    environmentId,
    startedAtMs,
  };
}

function normalizeRoundEntry(raw, modelById, idx) {
  if (!isRecord(raw)) return null;
  const modelId = safeId(raw.modelId ?? raw.model_id ?? raw.id, `model-${idx + 1}`);
  const base = modelById.get(modelId) ?? null;
  const provider = resolveOrchestratorProvider(raw.provider ?? base?.provider ?? raw.model ?? modelId);
  const model = sanitizeString(raw.model ?? raw.name, 80) || base?.model || getOrchestratorProviderMeta(provider).label;
  const short = sanitizeString(raw.short ?? raw.shortName, 32) || base?.short || deriveShortModelName(model, provider);
  const stanceRaw = sanitizeString(raw.stance ?? raw.verdict ?? raw.status, 40) || "confirmed";
  const summary = sanitizeString(raw.summary ?? raw.note ?? raw.critique ?? raw.revision, 400);
  const critiquePrompt = sanitizeString(raw.critiquePrompt ?? raw.critique_prompt ?? raw.prompt, 2000);
  const critiqueDetail = sanitizeString(raw.detail ?? raw.critiqueDetail ?? raw.critique_detail ?? raw.body, 2000);
  const durationMs = toFiniteNonNegative(raw.durationMs ?? raw.duration_ms);
  const durationLabel = sanitizeString(raw.duration ?? raw.time, 24) || formatDurationCompact(durationMs);
  const tokens = toFiniteNonNegative(raw.tokens ?? raw.totalTokens ?? raw.total_tokens);
  const tokensLabel = sanitizeString(raw.tokensLabel ?? raw.tokens_label, 24) || formatTokensCompact(tokens);
  const costUsd = toFiniteNonNegative(raw.costUsd ?? raw.cost_usd ?? raw.cost);
  const costLabel = sanitizeString(raw.costLabel ?? raw.cost_label, 24)
    || (typeof raw.cost === "string" && raw.cost.trim().startsWith("$") ? sanitizeString(raw.cost, 24) : formatCostUsd(costUsd));
  const peerInputs = toFiniteNonNegative(raw.peerInputs ?? raw.peer_inputs);
  const peerProviders = Array.isArray(raw.peerProviders ?? raw.peer_providers)
    ? (raw.peerProviders ?? raw.peer_providers)
        .slice(0, ORCHESTRATOR_LIMITS.maxModels)
        .map((p) => resolveOrchestratorProvider(p))
        .filter((p) => p !== "unknown")
    : [];
  const diff = Array.isArray(raw.diff ?? raw.diffs ?? raw.changes)
    ? (raw.diff ?? raw.diffs ?? raw.changes)
        .slice(0, ORCHESTRATOR_LIMITS.maxDiffRows)
        .map(normalizeDiffRow)
        .filter(Boolean)
    : [];
  const exchanges = Array.isArray(raw.exchanges ?? raw.rebuttals ?? raw.discussion)
    ? (raw.exchanges ?? raw.rebuttals ?? raw.discussion)
        .slice(0, ORCHESTRATOR_LIMITS.maxExchanges)
        .map(normalizeExchangeItem)
        .filter(Boolean)
    : [];
  const toolTrace = Array.isArray(raw.toolTrace ?? raw.toolCalls)
    ? (raw.toolTrace ?? raw.toolCalls)
        .slice(0, ORCHESTRATOR_LIMITS.maxToolCalls)
        .map(normalizeToolCall)
        .filter(Boolean)
    : [];
  const status = normalizeStatus(raw.status, "done");
  const threadId = sanitizeString(raw.threadId ?? raw.thread_id, 160) || base?.threadId || null;
  const environmentId = sanitizeString(raw.environmentId ?? raw.environment_id, 120) || base?.environmentId || null;

  return {
    id: modelId,
    provider,
    model,
    short,
    stanceRaw,
    summary,
    critiquePrompt,
    critiqueDetail,
    durationMs,
    durationLabel,
    tokens,
    tokensLabel,
    costUsd,
    costLabel,
    peerInputs,
    peerProviders,
    diff,
    exchanges,
    toolTrace,
    status,
    threadId,
    environmentId,
  };
}

function normalizeRound(raw, idx, modelById) {
  if (!isRecord(raw)) return null;
  const roundNumber = toFiniteNonNegative(raw.round ?? raw.number ?? raw.index) || (idx + 1);
  const entriesSource = Array.isArray(raw.entries)
    ? raw.entries
    : (Array.isArray(raw.models) ? raw.models : (Array.isArray(raw.lanes) ? raw.lanes : []));
  const entries = entriesSource
    .slice(0, ORCHESTRATOR_LIMITS.maxModels)
    .map((entry, eIdx) => normalizeRoundEntry(entry, modelById, eIdx))
    .filter(Boolean);
  if (entries.length === 0) return null;

  const id = safeId(raw.id, `round-${roundNumber}`);
  const title = sanitizeString(raw.title ?? raw.label ?? raw.topic, 100);
  const busMeta = sanitizeString(raw.busMeta ?? raw.bus_meta ?? raw.summary ?? raw.subtitle, 120);
  const busOutcome = sanitizeString(raw.busOutcome ?? raw.bus_outcome ?? raw.outcome, 80);
  const alignedCount = toFiniteNonNegative(raw.alignedCount ?? raw.aligned_count);
  const totalCount = toFiniteNonNegative(raw.totalCount ?? raw.total_count) ?? entries.length;
  const durationMs = toFiniteNonNegative(raw.durationMs ?? raw.duration_ms);
  const durationLabel = sanitizeString(raw.duration ?? raw.time, 24) || formatDurationCompact(durationMs);
  const compact = Boolean(raw.compact) || (idx > 0 && entries.every((e) => !e.tokensLabel && !e.costLabel));

  return {
    id,
    round: roundNumber,
    title,
    busMeta,
    busOutcome,
    alignedCount,
    totalCount,
    durationMs,
    durationLabel,
    compact,
    entries,
  };
}

function normalizeMatrix(rawMatrix, models) {
  if (!Array.isArray(rawMatrix)) return [];
  const modelIds = models.map((m) => m.id);
  const rows = [];
  for (let i = 0; i < Math.min(rawMatrix.length, ORCHESTRATOR_LIMITS.maxMatrixRows); i += 1) {
    const raw = rawMatrix[i];
    if (!isRecord(raw)) continue;
    const finding = sanitizeString(raw.finding ?? raw.label ?? raw.claim ?? raw.title, 240);
    if (!finding) continue;
    const shortFinding = sanitizeString(raw.shortFinding ?? raw.short_finding ?? raw.mobileFinding, 120) || finding;
    const cells = [];

    if (Array.isArray(raw.cells)) {
      for (let cIdx = 0; cIdx < modelIds.length; cIdx += 1) {
        const rawCell = raw.cells[cIdx];
        if (typeof rawCell === "string") {
          cells.push({ modelId: modelIds[cIdx], stanceRaw: rawCell, label: "" });
        } else if (isRecord(rawCell)) {
          cells.push({
            modelId: safeId(rawCell.modelId ?? rawCell.id, modelIds[cIdx]),
            stanceRaw: sanitizeString(rawCell.stance ?? rawCell.kind ?? rawCell.status ?? rawCell.label, 40) || "agree",
            label: sanitizeString(rawCell.label, 32),
          });
        } else {
          cells.push({ modelId: modelIds[cIdx], stanceRaw: "pending", label: "" });
        }
      }
    } else if (isRecord(raw.stances ?? raw.byModel ?? raw.by_model)) {
      const map = raw.stances ?? raw.byModel ?? raw.by_model;
      for (const mId of modelIds) {
        const val = Object.hasOwn(map, mId) ? map[mId] : "pending";
        if (typeof val === "string") {
          cells.push({ modelId: mId, stanceRaw: val, label: "" });
        } else if (isRecord(val)) {
          cells.push({
            modelId: mId,
            stanceRaw: sanitizeString(val.stance ?? val.kind ?? val.label, 40) || "agree",
            label: sanitizeString(val.label, 32),
          });
        } else {
          cells.push({ modelId: mId, stanceRaw: "pending", label: "" });
        }
      }
    } else {
      continue;
    }

    rows.push({
      id: safeId(raw.id, `finding-${i + 1}`),
      finding,
      shortFinding,
      cells,
    });
  }
  return rows;
}

function normalizeConsensus(rawConsensus) {
  if (typeof rawConsensus === "string") {
    const lead = sanitizeString(rawConsensus, ORCHESTRATOR_LIMITS.maxTextLength);
    return lead ? { lead, bullets: [], markdown: lead } : { lead: "", bullets: [], markdown: "" };
  }
  if (!isRecord(rawConsensus)) {
    return { lead: "", bullets: [], markdown: "" };
  }
  const lead = sanitizeString(rawConsensus.summary ?? rawConsensus.lead ?? rawConsensus.text, ORCHESTRATOR_LIMITS.maxTextLength);
  const markdown = sanitizeString(rawConsensus.markdown, ORCHESTRATOR_LIMITS.maxTextLength);
  const rawBullets = Array.isArray(rawConsensus.bullets)
    ? rawConsensus.bullets
    : (Array.isArray(rawConsensus.points) ? rawConsensus.points : (Array.isArray(rawConsensus.items) ? rawConsensus.items : []));
  const bullets = rawBullets
    .slice(0, ORCHESTRATOR_LIMITS.maxConsensusBullets)
    .map((item) => {
      if (typeof item === "string") {
        const text = sanitizeString(item, 800);
        return text ? { title: "", text } : null;
      }
      if (!isRecord(item)) return null;
      const title = sanitizeString(item.title ?? item.label, 120);
      const text = sanitizeString(item.text ?? item.detail ?? item.body, 800);
      if (!title && !text) return null;
      return { title, text };
    })
    .filter(Boolean);

  return { lead, bullets, markdown };
}

function normalizeMetrics(rawMetrics, models, rounds) {
  const m = isRecord(rawMetrics) ? rawMetrics : {};
  const wallTimeMs = toFiniteNonNegative(m.wallTimeMs ?? m.wall_time_ms ?? m.durationMs ?? m.duration_ms);
  const totalTokensFromModels = models.reduce((acc, item) => acc + (item.tokens ?? 0), 0)
    + rounds.reduce((acc, r) => acc + r.entries.reduce((s, e) => s + (e.tokens ?? 0), 0), 0);
  const totalCostFromModels = models.reduce((acc, item) => acc + (item.costUsd ?? 0), 0)
    + rounds.reduce((acc, r) => acc + r.entries.reduce((s, e) => s + (e.costUsd ?? 0), 0), 0);

  const totalTokens = toFiniteNonNegative(m.totalTokens ?? m.total_tokens ?? m.tokens)
    ?? (totalTokensFromModels > 0 ? totalTokensFromModels : null);
  const totalCostUsd = toFiniteNonNegative(m.totalCostUsd ?? m.total_cost_usd ?? m.costUsd ?? m.cost_usd)
    ?? (totalCostFromModels > 0 ? totalCostFromModels : null);
  const speedup = toFiniteNonNegative(m.speedup);

  const wallTimeLabel = sanitizeString(m.wallTime ?? m.wall_time ?? m.duration, 24)
    || formatDurationCompact(wallTimeMs);
  const totalTokensLabel = sanitizeString(m.tokensLabel ?? m.tokens_label, 24)
    || formatTokensCompact(totalTokens);
  const totalCostLabel = sanitizeString(m.costLabel ?? m.cost_label, 24)
    || formatCostUsd(totalCostUsd);
  const speedupLabel = sanitizeString(m.speedupLabel ?? m.speedup_label, 24)
    || formatSpeedup(speedup);

  return {
    wallTimeMs,
    wallTimeLabel,
    totalTokens,
    totalTokensLabel,
    totalCostUsd,
    totalCostLabel,
    speedup,
    speedupLabel,
  };
}

/**
 * Validate and normalise a `t3.agent_orchestrator.v1` payload.
 * Returns `{ ok: true, value }` or `{ ok: false, errors }`.
 */
export function validateAgentOrchestratorSpecV1(input) {
  const errors = [];
  if (!isRecord(input)) {
    errors.push({ path: "$", code: "invalid_type", message: "Orchestrator payload must be an object" });
    return { ok: false, errors };
  }
  const schema = sanitizeString(input.schema, 64);
  if (schema !== AGENT_ORCHESTRATOR_SCHEMA_ID) {
    errors.push({
      path: "$.schema",
      code: "invalid_schema",
      message: `Expected schema "${AGENT_ORCHESTRATOR_SCHEMA_ID}"`,
    });
    return { ok: false, errors };
  }

  const rawModels = Array.isArray(input.models)
    ? input.models
    : (Array.isArray(input.lanes) ? input.lanes : (Array.isArray(input.investigation) ? input.investigation : null));
  if (!Array.isArray(rawModels) || rawModels.length === 0) {
    errors.push({
      path: "$.models",
      code: "missing_models",
      message: "Expected a non-empty array of parallel investigation models",
    });
    return { ok: false, errors };
  }

  const models = rawModels
    .slice(0, ORCHESTRATOR_LIMITS.maxModels)
    .map((m, idx) => normalizeStage1Model(m, idx))
    .filter(Boolean);
  if (models.length === 0) {
    errors.push({
      path: "$.models",
      code: "invalid_models",
      message: "No valid model entries found",
    });
    return { ok: false, errors };
  }

  const modelById = new Map(models.map((m) => [m.id, m]));
  const rawRounds = Array.isArray(input.rounds)
    ? input.rounds
    : (Array.isArray(input.arbitrationRounds)
      ? input.arbitrationRounds
      : (Array.isArray(input.arbitration_rounds) ? input.arbitration_rounds : []));
  const rounds = rawRounds
    .slice(0, ORCHESTRATOR_LIMITS.maxRounds)
    .map((r, idx) => normalizeRound(r, idx, modelById))
    .filter(Boolean);

  const rawMatrix = Array.isArray(input.agreementMatrix)
    ? input.agreementMatrix
    : (Array.isArray(input.agreement_matrix)
      ? input.agreement_matrix
      : (Array.isArray(input.matrix) ? input.matrix : []));
  const agreementMatrix = normalizeMatrix(rawMatrix, models);
  const consensus = normalizeConsensus(input.consensus);
  const metrics = normalizeMetrics(input.metrics, models, rounds);

  const runId = safeId(input.runId ?? input.run_id ?? input.id, "orchestrator-run");
  const prompt = sanitizeString(input.prompt ?? input.task ?? input.query, ORCHESTRATOR_LIMITS.maxTextLength);
  const promptPreview = sanitizeString(input.promptPreview ?? input.prompt_preview, 240) || prompt;
  const startedAtMs = toTimestampMs(input.startedAt ?? input.started_at);
  const completedAtMs = toTimestampMs(input.completedAt ?? input.completed_at);

  const anyRunning = models.some((m) => m.status === "running")
    || rounds.some((r) => r.entries.some((e) => e.status === "running"));
  const anyFailed = models.some((m) => m.status === "failed")
    || rounds.some((r) => r.entries.some((e) => e.status === "failed"));
  const derivedStatus = anyRunning ? "running" : (anyFailed && !consensus.lead && consensus.bullets.length === 0 ? "failed" : "done");
  const status = normalizeStatus(input.status, derivedStatus);
  const locale = input.locale ? resolveOrchestratorLocale(input.locale) : null;

  return {
    ok: true,
    value: {
      schema: AGENT_ORCHESTRATOR_SCHEMA_ID,
      runId,
      status,
      locale,
      prompt,
      promptPreview,
      startedAtMs,
      completedAtMs,
      models,
      rounds,
      agreementMatrix,
      consensus,
      metrics,
    },
  };
}

/**
 * Deterministic extractor for JSON strings, fenced code blocks, dual-content
 * envelopes, or plain objects carrying `t3.agent_orchestrator.v1`.
 */
export function extractAgentOrchestratorSpecV1(input) {
  if (input === null || input === undefined) return null;

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed.includes(AGENT_ORCHESTRATOR_SCHEMA_ID)) return null;
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return extractAgentOrchestratorSpecV1(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
    return null;
  }

  if (Array.isArray(input)) {
    for (const item of input) {
      const found = extractAgentOrchestratorSpecV1(item);
      if (found) return found;
    }
    return null;
  }

  if (!isRecord(input)) return null;

  if (input.schema === AGENT_ORCHESTRATOR_SCHEMA_ID) {
    const candidate = isRecord(input.spec) ? input.spec : input;
    const res = validateAgentOrchestratorSpecV1(candidate);
    return res.ok ? res.value : null;
  }

  if (input.structuredContent !== undefined) {
    const fromStructured = extractAgentOrchestratorSpecV1(input.structuredContent);
    if (fromStructured) return fromStructured;
  }

  if (Array.isArray(input.content)) {
    for (const block of input.content) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        const fromText = extractAgentOrchestratorSpecV1(block.text);
        if (fromText) return fromText;
      }
    }
  }

  if (input.type === "CUSTOM" && isRecord(input.value)) {
    return extractAgentOrchestratorSpecV1(input.value);
  }

  return null;
}

const FENCE_RE = /^([ \t]{0,3})(`{3,}|~{3,})[ \t]*([^\n\r]*)$/;

/**
 * Split assistant Markdown into ordered text and `t3.agent_orchestrator.v1`
 * segments without altering unrelated code fences.
 */
export function splitAssistantOrchestratorBlocks(markdown) {
  if (typeof markdown !== "string" || !markdown.includes(AGENT_ORCHESTRATOR_SCHEMA_ID)) {
    return [{ kind: "markdown", text: typeof markdown === "string" ? markdown : "" }];
  }
  const lines = markdown.split(/\r?\n/);
  const segments = [];
  let textLines = [];
  let fence = null;
  let fenceLang = "";
  let fenceLines = [];

  const flushText = () => {
    if (textLines.length === 0) return;
    const joined = textLines.join("\n");
    if (joined.trim().length > 0) {
      segments.push({ kind: "markdown", text: joined });
    }
    textLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence === null) {
      const m = FENCE_RE.exec(line);
      if (m) {
        const marker = m[2];
        const info = (m[3] || "").trim().toLowerCase();
        if (
          info === AGENT_ORCHESTRATOR_SCHEMA_ID
          || info === "agent_orchestrator"
          || info === "agent-orchestrator"
          || info === "json"
          || info === ""
        ) {
          fence = { char: marker[0], len: marker.length, openLine: line };
          fenceLang = info;
          fenceLines = [];
          continue;
        }
      }
      textLines.push(line);
      continue;
    }

    const closeRe = new RegExp(`^[ \\t]{0,3}${fence.char === "~" ? "~" : "`"}{${fence.len},}[ \\t]*$`);
    if (closeRe.test(line)) {
      const body = fenceLines.join("\n");
      const spec = body.includes(AGENT_ORCHESTRATOR_SCHEMA_ID)
        ? extractAgentOrchestratorSpecV1(body)
        : null;
      if (spec) {
        flushText();
        segments.push({ kind: "orchestrator", spec, raw: body, lang: fenceLang });
      } else {
        textLines.push(fence.openLine, ...fenceLines, line);
      }
      fence = null;
      fenceLang = "";
      fenceLines = [];
      continue;
    }

    fenceLines.push(line);
  }

  if (fence !== null) {
    textLines.push(fence.openLine, ...fenceLines);
  }
  flushText();

  return segments.length > 0 ? segments : [{ kind: "markdown", text: markdown }];
}

function isLiveShellRunning(shell) {
  if (!isRecord(shell)) return false;
  if ((shell.activeRunId ?? shell.runtime?.activeRunId) != null) return true;
  if (shell.isWorking === true || shell.runtime?.isWorking === true || shell.remoteWorking === true) return true;
  const statuses = [
    shell.latestRun?.status,
    shell.runtime?.latestRun?.status,
    shell.status,
    shell.runtime?.status,
    shell.activityRunStatus,
  ];
  for (const raw of statuses) {
    if (typeof raw === "string" && ACTIVE_STATUSES.has(raw.trim().toLowerCase())) return true;
  }
  return false;
}

function resolveShellStatus(shell) {
  if (!isRecord(shell)) return null;
  if (isLiveShellRunning(shell)) return "running";
  const raw = sanitizeString(
    shell.latestRun?.status ?? shell.runtime?.latestRun?.status ?? shell.status ?? shell.runtime?.status,
    32,
  ).toLowerCase();
  if (FAILED_STATUSES.has(raw)) return "failed";
  if (DONE_STATUSES.has(raw) || raw === "idle" || raw === "ready") return "done";
  return null;
}

function indexTelemetry(telemetry) {
  const byThreadId = new Map();
  const bySubagentId = new Map();
  if (!isRecord(telemetry)) return { byThreadId, bySubagentId };

  for (const shell of telemetry.threadShells ?? []) {
    if (!isRecord(shell)) continue;
    const tid = sanitizeString(shell.id ?? shell.threadId, 160);
    if (!tid) continue;
    const env = sanitizeString(shell.environmentId, 120);
    if (env) byThreadId.set(`${env}:${tid}`, shell);
    if (!byThreadId.has(tid)) byThreadId.set(tid, shell);
  }

  for (const agent of telemetry.projectedSubagents ?? []) {
    if (!isRecord(agent)) continue;
    const childId = sanitizeString(agent.remoteChild?.threadId ?? agent.childThreadId, 160);
    const childEnv = sanitizeString(agent.remoteChild?.environmentId ?? agent.environmentId, 120);
    if (childId) {
      if (childEnv) bySubagentId.set(`${childEnv}:${childId}`, agent);
      if (!bySubagentId.has(childId)) bySubagentId.set(childId, agent);
    }
    const agentId = sanitizeString(agent.id, 160);
    if (agentId && !bySubagentId.has(agentId)) bySubagentId.set(agentId, agent);
  }

  return { byThreadId, bySubagentId };
}

function lookupLiveTarget(index, threadId, environmentId) {
  if (!threadId) return { shell: null, subagent: null };
  const scopedKey = environmentId ? `${environmentId}:${threadId}` : null;
  const shell = (scopedKey && index.byThreadId.get(scopedKey)) || index.byThreadId.get(threadId) || null;
  const subagent = (scopedKey && index.bySubagentId.get(scopedKey)) || index.bySubagentId.get(threadId) || null;
  return { shell, subagent };
}

/**
 * Overlay live T3 host telemetry (`threadShells` + `projectedSubagents`) onto a
 * validated `t3.agent_orchestrator.v1` snapshot. Falls back cleanly to snapshot
 * data whenever a linked thread is absent or already completed.
 */
export function mergeOrchestratorTelemetry(spec, telemetry = null, nowMs = Date.now()) {
  if (!spec || typeof spec !== "object") return null;
  const index = indexTelemetry(telemetry);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

  let anyLiveRunning = false;
  let anyLiveMatched = false;

  const models = spec.models.map((model) => {
    const { shell, subagent } = lookupLiveTarget(index, model.threadId, model.environmentId);
    if (!shell && !subagent) return model;
    anyLiveMatched = true;

    const subStatus = subagent ? normalizeStatus(subagent.status, model.status) : null;
    const shellStatus = shell ? resolveShellStatus(shell) : null;
    const liveStatus = subStatus === "running" || shellStatus === "running"
      ? "running"
      : (shellStatus ?? subStatus ?? model.status);

    if (liveStatus === "running") anyLiveRunning = true;

    const liveActivity = sanitizeString(
      shell?.currentActivity
        ?? shell?.latestRun?.currentActivity
        ?? shell?.latestRun?.activityLabel
        ?? subagent?.activity
        ?? subagent?.statusText,
      120,
    );

    const liveStartedAt = toTimestampMs(
      shell?.latestRun?.startedAt ?? shell?.startedAt ?? subagent?.startedAt ?? model.startedAtMs,
    );
    const liveDurationMs = liveStatus === "running" && liveStartedAt !== null && now >= liveStartedAt
      ? Math.max(0, now - liveStartedAt)
      : (toFiniteNonNegative(shell?.latestRun?.durationMs ?? subagent?.durationMs) ?? model.durationMs);
    const liveTokens = toFiniteNonNegative(
      shell?.latestRun?.usage?.totalTokens ?? shell?.usage?.totalTokens ?? subagent?.tokens,
    ) ?? model.tokens;
    const liveCostUsd = toFiniteNonNegative(
      shell?.latestRun?.usage?.costUsd ?? shell?.usage?.costUsd ?? subagent?.costUsd,
    ) ?? model.costUsd;

    return {
      ...model,
      status: liveStatus,
      statusText: liveStatus === "running" && liveActivity ? liveActivity : model.statusText,
      durationMs: liveDurationMs,
      durationLabel: liveDurationMs !== null ? formatDurationCompact(liveDurationMs) : model.durationLabel,
      tokens: liveTokens,
      tokensLabel: liveTokens !== null ? formatTokensCompact(liveTokens) : model.tokensLabel,
      costUsd: liveCostUsd,
      costLabel: liveCostUsd !== null ? formatCostUsd(liveCostUsd) : model.costLabel,
      isLiveBound: true,
    };
  });

  const rounds = spec.rounds.map((round) => {
    const entries = round.entries.map((entry) => {
      const { shell, subagent } = lookupLiveTarget(index, entry.threadId, entry.environmentId);
      if (!shell && !subagent) return entry;
      anyLiveMatched = true;
      const subStatus = subagent ? normalizeStatus(subagent.status, entry.status) : null;
      const shellStatus = shell ? resolveShellStatus(shell) : null;
      const liveStatus = subStatus === "running" || shellStatus === "running"
        ? "running"
        : (shellStatus ?? subStatus ?? entry.status);
      if (liveStatus === "running") anyLiveRunning = true;
      return {
        ...entry,
        status: liveStatus,
        isLiveBound: true,
      };
    });
    return { ...round, entries };
  });

  const status = anyLiveRunning
    ? "running"
    : (spec.status === "running" && anyLiveMatched ? "done" : spec.status);

  let wallTimeMs = spec.metrics.wallTimeMs;
  if (status === "running" && spec.startedAtMs !== null && now >= spec.startedAtMs) {
    wallTimeMs = Math.max(wallTimeMs ?? 0, now - spec.startedAtMs);
  }
  const metrics = {
    ...spec.metrics,
    wallTimeMs,
    wallTimeLabel: wallTimeMs !== null ? formatDurationCompact(wallTimeMs) : spec.metrics.wallTimeLabel,
  };

  return {
    ...spec,
    status,
    models,
    rounds,
    metrics,
    hasLiveTelemetry: anyLiveMatched,
  };
}

/**
 * Build the view model for a selected model in the Inspector drawer/modal.
 */
export function buildInspectorModelView(spec, selectedModelId, locale = null) {
  if (!spec || !Array.isArray(spec.models) || spec.models.length === 0) return null;
  const model = spec.models.find((m) => m.id === selectedModelId) ?? spec.models[0];
  const resolvedLocale = resolveOrchestratorLocale(locale ?? spec.locale);
  const copy = getOrchestratorCopy(resolvedLocale);
  const providerMeta = getOrchestratorProviderMeta(model.provider);

  const roundEntries = [];
  for (const round of spec.rounds) {
    const entry = round.entries.find((e) => e.id === model.id) ?? null;
    if (entry) {
      roundEntries.push({
        round: round.round,
        roundTitle: round.title,
        busOutcome: round.busOutcome,
        alignedCount: round.alignedCount,
        totalCount: round.totalCount,
        entry,
        stance: normalizeStance(entry.stanceRaw, resolvedLocale),
      });
    }
  }

  const latestRound = roundEntries[roundEntries.length - 1] ?? null;
  const latestStance = latestRound
    ? latestRound.stance
    : normalizeStance(model.status === "running" ? "running" : (model.status === "failed" ? "failed" : "confirmed"), resolvedLocale);

  const totalTokens = (model.tokens ?? 0)
    + roundEntries.reduce((sum, item) => sum + (item.entry.tokens ?? 0), 0);
  const totalCostUsd = (model.costUsd ?? 0)
    + roundEntries.reduce((sum, item) => sum + (item.entry.costUsd ?? 0), 0);

  const roundDurations = roundEntries
    .map((item) => item.entry.durationLabel)
    .filter(Boolean);
  const durationSummary = roundDurations.length > 0
    ? roundDurations.join(" / ")
    : (model.durationLabel || "\u2014");

  const combinedTools = [
    ...model.toolTrace,
    ...roundEntries.flatMap((item) => item.entry.toolTrace),
  ];

  const peerInputCount = roundEntries[0]?.entry.peerInputs
    ?? Math.max(0, spec.models.length - 1);
  const peerInputLabel = roundEntries.length > 1
    ? `${peerInputCount} \u00d7 ${roundEntries.length}`
    : String(peerInputCount);

  const matrixSummary = spec.agreementMatrix.length > 0
    ? `${spec.models.length}/${spec.models.length}`
    : `${spec.models.length}`;

  return {
    id: model.id,
    provider: model.provider,
    providerMeta,
    model: model.model,
    short: model.short,
    title: model.title,
    status: model.status,
    threadId: model.threadId,
    environmentId: model.environmentId,
    latestStance,
    stage1: model,
    roundEntries,
    combinedTools,
    totalToolCalls: Math.max(model.toolCallCount, combinedTools.length),
    metrics: {
      durationLabel: durationSummary,
      tokensLabel: totalTokens > 0 ? formatTokensCompact(totalTokens) : (model.tokensLabel || "\u2014"),
      costLabel: totalCostUsd > 0 ? formatCostUsd(totalCostUsd) : (model.costLabel || "\u2014"),
      peerInputLabel,
      consensusLabel: matrixSummary,
    },
    locale: resolvedLocale,
    copy,
  };
}

/**
 * Authentic provider SVG vector descriptors matching `runtime-versions.mjs` and
 * the approved Stage 1 v5 mockups (Claude starburst, OpenAI rosette, Gemini
 * 3-stop gradient star, Grok slash ring, GLM geometric mark, plus fallbacks).
 */
export function getOrchestratorProviderSvgSpec(providerOrModel) {
  const provider = resolveOrchestratorProvider(providerOrModel);
  switch (provider) {
    case "claude":
      return {
        viewBox: "0 0 24 24",
        gradient: null,
        paths: [
          { d: "M12 2.2v19.6M3.5 7.1l17 9.8M20.5 7.1l-17 9.8", stroke: "#D97757", strokeWidth: "2.2", strokeLinecap: "round", fill: "none" },
          { d: "M12 7.5v9M7.8 9.8l8.4 4.4M16.2 9.8l-8.4 4.4", stroke: "#D97757", strokeWidth: "1.4", strokeLinecap: "round", fill: "none" },
        ],
      };
    case "codex":
      return {
        viewBox: "0 0 24 24",
        gradient: null,
        paths: [
          {
            d: "M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 10.68 0a6.05 6.05 0 0 0-5.77 4.2 5.99 5.99 0 0 0-4 2.9 6.06 6.06 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.08ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.79 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86L13.1 8.36l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.66Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.8.8 0 0 0-.39.68Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5Z",
            fill: "#10A37F",
          },
        ],
      };
    case "gemini":
      return {
        viewBox: "0 0 24 24",
        gradient: {
          x1: "2",
          y1: "2",
          x2: "22",
          y2: "22",
          stops: [
            { offset: "0%", color: "#4285F4" },
            { offset: "52%", color: "#6366F1" },
            { offset: "100%", color: "#9B72CB" },
          ],
        },
        paths: [
          {
            d: "M12 1.5C12.8 7.4 16.6 11.2 22.5 12 16.6 12.8 12.8 16.6 12 22.5 11.2 16.6 7.4 12.8 1.5 12 7.4 11.2 11.2 7.4 12 1.5Z",
            fill: "gradient",
          },
        ],
      };
    case "grok":
      return {
        viewBox: "0 0 24 24",
        gradient: null,
        paths: [
          { d: "M12 3a9 9 0 1 0 6.36 2.64", stroke: "#D4D4D8", strokeWidth: "2", strokeLinecap: "round", fill: "none" },
          { d: "M7 17 18 4", stroke: "#D4D4D8", strokeWidth: "2.2", strokeLinecap: "round", fill: "none" },
        ],
      };
    case "glm":
      return {
        viewBox: "0 0 24 24",
        gradient: null,
        paths: [
          { d: "M5 6h14L5 18h14", stroke: "#38BDF8", strokeWidth: "2.3", strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
        ],
      };
    case "antigravity":
      return {
        viewBox: "0 0 24 24",
        gradient: null,
        paths: [
          { d: "M12 2C12.7 7.2 16.2 10.7 21.5 11.5 16.2 12.3 12.7 15.8 12 21 11.3 15.8 7.8 12.3 2.5 11.5 7.8 10.7 11.3 7.2 12 2Z", fill: "#818CF8" },
          { d: "M4.5 18.5C8 21.2 16 21.2 19.5 18.5", stroke: "#818CF8", strokeWidth: "1.8", strokeLinecap: "round", fill: "none" },
        ],
      };
    default:
      return {
        viewBox: "0 0 24 24",
        gradient: null,
        paths: [
          { d: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z", stroke: "#A1A1AA", strokeWidth: "1.8", fill: "none" },
          { d: "M8 10l2.5 2L8 14m4 0h4", stroke: "#A1A1AA", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", fill: "none" },
        ],
      };
  }
}

/**
 * Lightweight pub/sub live telemetry store bridging T3 host atoms
 * (`threadShellsAtom` + `projectedSubagents`) to mounted orchestrator surfaces.
 */
export function createOrchestratorTelemetryStore() {
  let snapshot = {
    threadShells: [],
    projectedSubagents: [],
    childSubagentShells: [],
    updatedAt: 0,
  };
  const listeners = new Set();

  return {
    getSnapshot() {
      return snapshot;
    },
    update({ threadShells, projectedSubagents, childSubagentShells } = {}) {
      const nextShells = Array.isArray(threadShells) ? threadShells : snapshot.threadShells;
      const nextSubagents = Array.isArray(projectedSubagents) ? projectedSubagents : snapshot.projectedSubagents;
      const nextChildShells = Array.isArray(childSubagentShells) ? childSubagentShells : snapshot.childSubagentShells;
      if (
        nextShells === snapshot.threadShells
        && nextSubagents === snapshot.projectedSubagents
        && nextChildShells === snapshot.childSubagentShells
      ) {
        return;
      }
      snapshot = {
        threadShells: nextShells,
        projectedSubagents: nextSubagents,
        childSubagentShells: nextChildShells,
        updatedAt: Date.now(),
      };
      for (const fn of [...listeners]) {
        try {
          fn(snapshot);
        } catch {
          // Ignore subscriber errors.
        }
      }
    },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

let sharedTelemetryStore = null;

export function getOrchestratorTelemetryStore() {
  if (!sharedTelemetryStore) {
    sharedTelemetryStore = createOrchestratorTelemetryStore();
  }
  return sharedTelemetryStore;
}

