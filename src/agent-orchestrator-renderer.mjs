// Interactive DOM renderer, SVG bus wiring, and live host telemetry observer
// for `t3.agent_orchestrator.v1` (mo-ecieyd).
//
// Security invariant: ZERO innerHTML anywhere. Every element, SVG node, and
// inline formatted prose span is built exclusively via createElement,
// createElementNS, and textContent.

import {
  AGENT_ORCHESTRATOR_SCHEMA_ID,
  buildInspectorModelView,
  extractAgentOrchestratorSpecV1,
  getOrchestratorCopy,
  getOrchestratorProviderSvgSpec,
  getOrchestratorTelemetryStore,
  mergeOrchestratorTelemetry,
  normalizeStance,
  resolveOrchestratorLocale,
} from "./agent-orchestrator-core.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const ENHANCED_ATTR = "data-t3-ao-enhanced";
const MOUNT_CLASS = "t3-ao-mount";
const MOBILE_BREAKPOINT_PX = 560;
const SPLIT_INSPECTOR_MIN_PX = 860;
const ORCHESTRATOR_SELECTORS = [
  "[data-t3-agent-orchestrator]",
  "[data-structured-content]",
  "pre",
];
const ORCHESTRATOR_CANDIDATE = ORCHESTRATOR_SELECTORS.join(", ");

let svgGradSeq = 0;

function el(doc, tag, className, attrs = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null && v !== false) {
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }
  }
  return node;
}

function svgEl(doc, tag, attrs = null) {
  const node = doc.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
  }
  return node;
}

function createProviderIcon(doc, provider, size = 13) {
  const wrap = el(doc, "span", "t3-ao-provider-icon", { "aria-hidden": "true" });
  if (size !== 13) {
    wrap.style.width = `${size}px`;
    wrap.style.height = `${size}px`;
  }
  const spec = getOrchestratorProviderSvgSpec(provider);
  const svg = svgEl(doc, "svg", {
    viewBox: spec.viewBox,
    width: size,
    height: size,
    "aria-hidden": "true",
    focusable: "false",
  });
  let gradId = null;
  if (spec.gradient) {
    gradId = `t3-ao-grad-${++svgGradSeq}`;
    const defs = svgEl(doc, "defs");
    const lg = svgEl(doc, "linearGradient", {
      id: gradId,
      x1: spec.gradient.x1,
      y1: spec.gradient.y1,
      x2: spec.gradient.x2,
      y2: spec.gradient.y2,
      gradientUnits: "userSpaceOnUse",
    });
    for (const stop of spec.gradient.stops) {
      lg.appendChild(svgEl(doc, "stop", { offset: stop.offset, "stop-color": stop.color }));
    }
    defs.appendChild(lg);
    svg.appendChild(defs);
  }
  for (const p of spec.paths) {
    const attrs = { d: p.d };
    if (p.fill) attrs.fill = p.fill === "gradient" && gradId ? `url(#${gradId})` : p.fill;
    if (p.stroke) attrs.stroke = p.stroke;
    if (p.strokeWidth) attrs["stroke-width"] = p.strokeWidth;
    if (p.strokeLinecap) attrs["stroke-linecap"] = p.strokeLinecap;
    if (p.strokeLinejoin) attrs["stroke-linejoin"] = p.strokeLinejoin;
    svg.appendChild(svgEl(doc, "path", attrs));
  }
  wrap.appendChild(svg);
  return wrap;
}

function createUiIcon(doc, kind, size = 12) {
  const svg = svgEl(doc, "svg", {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": kind === "check" ? "2.1" : "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  });
  switch (kind) {
    case "check":
      svg.appendChild(svgEl(doc, "path", { d: "M5 13l4 4L19 7" }));
      break;
    case "chevronDown":
      svg.appendChild(svgEl(doc, "path", { d: "M6 9l6 6 6-6" }));
      break;
    case "chevronRight":
      svg.appendChild(svgEl(doc, "path", { d: "M9 6l6 6-6 6" }));
      break;
    case "panelRight":
      svg.appendChild(svgEl(doc, "rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }));
      svg.appendChild(svgEl(doc, "path", { d: "M15 3v18" }));
      break;
    case "expand":
      svg.appendChild(svgEl(doc, "path", { d: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" }));
      break;
    case "close":
      svg.appendChild(svgEl(doc, "path", { d: "M18 6L6 18M6 6l12 12" }));
      break;
    case "back":
      svg.appendChild(svgEl(doc, "path", { d: "M15 18l-6-6 6-6" }));
      break;
    case "exchange":
      svg.appendChild(svgEl(doc, "path", { d: "M7 16l-4-4 4-4M17 8l4 4-4 4M3 12h18" }));
      break;
    case "terminal":
      svg.appendChild(svgEl(doc, "path", { d: "M4 17l6-6-6-6M12 19h8" }));
      break;
    case "external":
      svg.appendChild(svgEl(doc, "path", { d: "M14 4h6v6M10 14L20 4M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" }));
      break;
    default:
      svg.appendChild(svgEl(doc, "circle", { cx: "12", cy: "12", r: "4" }));
      break;
  }
  return svg;
}

/**
 * Append XSS-safe inline formatted text supporting `**bold**` and `` `code` ``
 * without touching innerHTML.
 */
function appendInlineFormattedText(doc, container, text) {
  if (typeof text !== "string" || !text) return;
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(doc.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      const strong = doc.createElement("strong");
      strong.textContent = token.slice(2, -2);
      container.appendChild(strong);
    } else if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      const code = el(doc, "span", "t3-ao-code");
      code.textContent = token.slice(1, -1);
      container.appendChild(code);
    } else {
      container.appendChild(doc.createTextNode(token));
    }
    lastIndex = tokenRe.lastIndex;
  }
  if (lastIndex < text.length) {
    container.appendChild(doc.createTextNode(text.slice(lastIndex)));
  }
}

function renderConsensusProse(doc, consensus) {
  if (!consensus) return null;
  const hasLead = Boolean(consensus.lead);
  const hasBullets = Array.isArray(consensus.bullets) && consensus.bullets.length > 0;
  const hasMarkdown = !hasLead && !hasBullets && Boolean(consensus.markdown);
  if (!hasLead && !hasBullets && !hasMarkdown) return null;

  const prose = el(doc, "div", "t3-ao-prose", { "data-t3-ao-consensus": "true" });

  if (hasLead) {
    const p = doc.createElement("p");
    appendInlineFormattedText(doc, p, consensus.lead);
    prose.appendChild(p);
  }

  if (hasBullets) {
    const ul = doc.createElement("ul");
    for (const item of consensus.bullets) {
      const li = doc.createElement("li");
      if (item.title) {
        const strong = doc.createElement("strong");
        strong.textContent = item.title.endsWith(":") ? `${item.title} ` : `${item.title}: `;
        li.appendChild(strong);
      }
      appendInlineFormattedText(doc, li, item.text);
      ul.appendChild(li);
    }
    prose.appendChild(ul);
  }

  if (hasMarkdown) {
    const lines = consensus.markdown.split(/\r?\n/);
    let activeList = null;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        activeList = null;
        continue;
      }
      if (/^[-*+]\s+/.test(line)) {
        if (!activeList) {
          activeList = doc.createElement("ul");
          prose.appendChild(activeList);
        }
        const li = doc.createElement("li");
        appendInlineFormattedText(doc, li, line.replace(/^[-*+]\s+/, ""));
        activeList.appendChild(li);
      } else {
        activeList = null;
        const p = doc.createElement("p");
        appendInlineFormattedText(doc, p, line);
        prose.appendChild(p);
      }
    }
  }

  return prose;
}

function createStanceBadge(doc, stance, { compact = false } = {}) {
  const badge = el(doc, "span", `t3-ao-stance t3-ao-stance--${stance.kind}`);
  if (compact) {
    badge.style.padding = "0 5px";
    badge.style.fontSize = "10px";
  }
  const glyph = doc.createElement("span");
  glyph.textContent = stance.glyph;
  const label = doc.createElement("span");
  label.textContent = stance.label;
  badge.appendChild(glyph);
  badge.appendChild(label);
  return badge;
}

function drawConnectorWires(doc, flowEl, svg, isMobile) {
  if (!flowEl || !svg || typeof flowEl.getBoundingClientRect !== "function") return;
  const fr = flowEl.getBoundingClientRect();
  const w = Math.round(fr.width);
  const h = Math.round(fr.height);
  if (w <= 0 || h <= 0) return;

  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(h));
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  const rel = (node) => {
    const r = node.getBoundingClientRect();
    return {
      left: r.left - fr.left,
      right: r.right - fr.left,
      top: r.top - fr.top,
      bottom: r.bottom - fr.top,
      cx: r.left - fr.left + r.width / 2,
      cy: r.top - fr.top + r.height / 2,
    };
  };

  const promptEl = flowEl.querySelector("[data-ao-node='prompt']");
  const matrixEl = flowEl.querySelector("[data-ao-node='matrix']");
  const stageRows = Array.from(flowEl.querySelectorAll("[data-ao-stage-row]")).map((rowEl) => ({
    stage: rowEl.getAttribute("data-ao-stage-row"),
    lanes: Array.from(rowEl.querySelectorAll("[data-ao-lane-id]")).map((laneEl) => ({
      id: laneEl.getAttribute("data-ao-lane-id"),
      provider: laneEl.getAttribute("data-provider") || "unknown",
      box: rel(laneEl),
    })),
  })).filter((row) => row.lanes.length > 0);

  if (stageRows.length === 0) return;

  const addPath = (d, className) => svg.appendChild(svgEl(doc, "path", { d, class: className }));
  const addDot = (cx, cy, r, className) => svg.appendChild(svgEl(doc, "circle", { cx, cy, r, class: className }));

  if (isMobile) {
    const railX = 7.5;
    const allLanes = stageRows.flatMap((row) => row.lanes);
    const startY = promptEl ? Math.round(rel(promptEl).bottom) : Math.round(allLanes[0].box.top);
    const endY = matrixEl
      ? Math.round(rel(matrixEl).top)
      : Math.round(allLanes[allLanes.length - 1].box.top + 13);

    addPath(`M${railX} ${startY} V${endY}`, "t3-ao-wire-line");
    if (promptEl) addDot(railX, startY, 2.6, "t3-ao-port t3-ao-port--neutral");
    if (matrixEl) addDot(railX, endY, 2.6, "t3-ao-port t3-ao-port--neutral");

    for (const lane of allLanes) {
      const y = Math.round(lane.box.top + 13) + 0.5;
      const x2 = Math.round(lane.box.left);
      addPath(`M${railX} ${y} H${x2}`, "t3-ao-wire-line");
      addDot(x2, y, 2.8, `t3-ao-port t3-ao-port--${lane.provider}`);
    }
    return;
  }

  const radius = 7;
  const firstRow = stageRows[0].lanes;
  const lastRow = stageRows[stageRows.length - 1].lanes;

  // 1. Prompt bottom-center -> neutral fan-out bus -> Stage 1 lanes
  if (promptEl) {
    const promptBox = rel(promptEl);
    const s1Top = firstRow[0].box.top;
    const promptX = Math.round(promptBox.cx) + 0.5;
    const promptY = Math.round(promptBox.bottom);
    const busY = Math.round((promptY + s1Top) / 2) + 0.5;
    const firstCx = Math.round(firstRow[0].box.cx) + 0.5;
    const lastCx = Math.round(firstRow[firstRow.length - 1].box.cx) + 0.5;

    addPath(`M${promptX} ${promptY} V${busY}`, "t3-ao-wire-line");
    if (firstRow.length === 1) {
      addPath(`M${firstCx} ${busY} V${s1Top}`, "t3-ao-wire-line");
    } else {
      const r = Math.min(radius, Math.max(2, Math.abs(s1Top - busY) - 1), Math.abs(lastCx - firstCx) / 4);
      addPath(
        `M${firstCx} ${s1Top} V${busY + r} Q${firstCx} ${busY} ${firstCx + r} ${busY} H${lastCx - r} Q${lastCx} ${busY} ${lastCx} ${busY + r} V${s1Top}`,
        "t3-ao-wire-line",
      );
      firstRow.forEach((lane, i) => {
        if (i > 0 && i < firstRow.length - 1) {
          const cx = Math.round(lane.box.cx) + 0.5;
          addPath(`M${cx} ${busY} V${lane.box.top}`, "t3-ao-wire-line");
        }
      });
    }
    addDot(promptX, promptY, 2.8, "t3-ao-port t3-ao-port--neutral");
    addDot(promptX, busY, 2.2, "t3-ao-wire-node");
  }

  for (const lane of firstRow) {
    const cx = Math.round(lane.box.cx) + 0.5;
    addDot(cx, lane.box.top, 3.1, `t3-ao-port t3-ao-port--${lane.provider}`);
    if (stageRows.length > 1 || matrixEl) {
      addDot(cx, lane.box.bottom, 3.1, `t3-ao-port t3-ao-port--${lane.provider}`);
    }
  }

  // 2. Neutral cross-feed exchange buses between consecutive rows
  for (let rIdx = 0; rIdx < stageRows.length - 1; rIdx += 1) {
    const upper = stageRows[rIdx].lanes;
    const lower = stageRows[rIdx + 1].lanes;
    const yUp = upper[0].box.bottom;
    const yDn = lower[0].box.top;
    const midY = Math.round((yUp + yDn) / 2) + 0.5;
    const x0 = Math.round(upper[0].box.cx) + 0.5;
    const xLast = Math.round(upper[upper.length - 1].box.cx) + 0.5;

    if (upper.length > 1) {
      addPath(`M${x0} ${midY} H${xLast}`, "t3-ao-wire-bus");
    }

    const pairCount = Math.min(upper.length, lower.length);
    for (let i = 0; i < pairCount; i += 1) {
      const cx = Math.round(upper[i].box.cx) + 0.5;
      addPath(`M${cx} ${yUp} V${yDn}`, "t3-ao-wire-line");
      addDot(cx, midY, 2.2, "t3-ao-wire-node");
      addDot(cx, lower[i].box.top, 3.1, `t3-ao-port t3-ao-port--${lower[i].provider}`);
      if (rIdx + 1 < stageRows.length - 1 || matrixEl) {
        addDot(cx, lower[i].box.bottom, 3.1, `t3-ao-port t3-ao-port--${lower[i].provider}`);
      }
    }
  }

  // 3. Final row -> neutral converging bus -> Agreement Matrix top-center
  if (matrixEl) {
    const matrixBox = rel(matrixEl);
    const rLastBot = lastRow[0].box.bottom;
    const matrixX = Math.round(matrixBox.cx) + 0.5;
    const matrixY = Math.round(matrixBox.top);
    const botBusY = Math.round((rLastBot + matrixY) / 2) + 0.5;
    const firstCx = Math.round(lastRow[0].box.cx) + 0.5;
    const lastCx = Math.round(lastRow[lastRow.length - 1].box.cx) + 0.5;

    if (lastRow.length === 1) {
      addPath(`M${firstCx} ${rLastBot} V${botBusY}`, "t3-ao-wire-line");
    } else {
      const r = Math.min(radius, Math.max(2, Math.abs(botBusY - rLastBot) - 1), Math.abs(lastCx - firstCx) / 4);
      addPath(
        `M${firstCx} ${rLastBot} V${botBusY - r} Q${firstCx} ${botBusY} ${firstCx + r} ${botBusY} H${lastCx - r} Q${lastCx} ${botBusY} ${lastCx} ${botBusY - r} V${rLastBot}`,
        "t3-ao-wire-line",
      );
      lastRow.forEach((lane, i) => {
        if (i > 0 && i < lastRow.length - 1) {
          const cx = Math.round(lane.box.cx) + 0.5;
          addPath(`M${cx} ${lane.box.bottom} V${botBusY}`, "t3-ao-wire-line");
        }
      });
    }
    addPath(`M${matrixX} ${botBusY} V${matrixY}`, "t3-ao-wire-line");
    addDot(matrixX, botBusY, 2.2, "t3-ao-wire-node");
    addDot(matrixX, matrixY, 2.8, "t3-ao-port t3-ao-port--neutral");
  }
}

/**
 * Create a live interactive Multi-Model Agent Orchestrator renderer instance.
 */
export function createAgentOrchestratorRenderer(options = {}) {
  const doc = options.document ?? globalThis.document;
  const win = options.window ?? globalThis.window;
  const telemetryStore = options.telemetryStore ?? getOrchestratorTelemetryStore();
  const onOpenThread = typeof options.onOpenThread === "function" ? options.onOpenThread : null;
  const explicitMode = options.mode ?? "auto"; // "auto" | "desktop" | "mobile"
  const explicitInspectorMode = options.inspectorMode ?? "auto"; // "auto" | "split" | "drawer" | "mobile"
  const explicitLocale = options.locale ?? null;

  const mount = el(doc, "div", MOUNT_CLASS, {
    "data-t3-agent-orchestrator-mounted": "true",
  });

  const state = {
    rawSpec: null,
    resolvedSpec: null,
    promptExpanded: false,
    metricsExpanded: false,
    inspectorOpen: Boolean(options.initialInspectorOpen),
    inspectorExpanded: false,
    selectedModelId: options.initialModelId ?? null,
    activeTab: options.initialTab ?? "arbitration",
    mobileRoundIndex: 0,
    viewportWidth: explicitMode === "mobile"
      ? 390
      : (explicitMode === "desktop" ? 1280 : (win?.innerWidth ?? 1280)),
  };

  let abortController = null;
  let resizeObserver = null;
  let wireFrame = null;
  let tickTimer = null;
  let destroyed = false;

  const isMobileLayout = () => {
    if (explicitMode === "mobile") return true;
    if (explicitMode === "desktop") return false;
    const width = mount.getBoundingClientRect?.().width || state.viewportWidth || win?.innerWidth || 1280;
    return width <= MOBILE_BREAKPOINT_PX;
  };

  const resolveInspectorLayoutMode = () => {
    if (explicitInspectorMode !== "auto") return explicitInspectorMode;
    if (isMobileLayout()) return "mobile";
    const width = mount.getBoundingClientRect?.().width || state.viewportWidth || win?.innerWidth || 1280;
    return width >= SPLIT_INSPECTOR_MIN_PX ? "split" : "drawer";
  };

  const scheduleWires = () => {
    if (destroyed) return;
    const run = () => {
      wireFrame = null;
      if (destroyed) return;
      const flowEl = mount.querySelector(".t3-ao-flow");
      const svgElNode = mount.querySelector(".t3-ao-wires");
      if (flowEl && svgElNode) {
        drawConnectorWires(doc, flowEl, svgElNode, isMobileLayout());
      }
    };
    if (wireFrame !== null) {
      if (win?.cancelAnimationFrame) win.cancelAnimationFrame(wireFrame);
      else clearTimeout(wireFrame);
    }
    if (typeof win?.requestAnimationFrame === "function") {
      wireFrame = win.requestAnimationFrame(run);
    } else {
      run();
    }
  };

  const syncLiveTicker = () => {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (!destroyed && state.resolvedSpec?.status === "running") {
      tickTimer = setInterval(() => {
        if (destroyed || !state.rawSpec) return;
        state.resolvedSpec = mergeOrchestratorTelemetry(state.rawSpec, telemetryStore?.getSnapshot?.(), Date.now());
        render();
      }, 1000);
    }
  };

  const openInspectorFor = (modelId, tab = null) => {
    state.selectedModelId = modelId;
    state.inspectorOpen = true;
    if (tab) state.activeTab = tab;
    render();
  };

  const closeInspector = () => {
    if (!state.inspectorOpen) return;
    state.inspectorOpen = false;
    state.inspectorExpanded = false;
    render();
  };

  function renderStage1Card(spec, lane, copy, { compact, mobile, signal }) {
    const isSel = state.inspectorOpen && state.selectedModelId === lane.id;
    const btn = el(doc, "button", `t3-ao-lane${isSel ? " is-selected" : ""}`, {
      type: "button",
      "data-ao-stage": "s1",
      "data-ao-lane-id": lane.id,
      "data-provider": lane.provider,
      "aria-pressed": isSel ? "true" : "false",
      "aria-label": copy.openInspectorAria(lane.model),
    });
    btn.addEventListener("click", () => openInspectorFor(lane.id, "findings"), { signal });

    const head = el(doc, "div", "t3-ao-lane-head");
    head.appendChild(createProviderIcon(doc, lane.provider, mobile ? 12 : 13));
    const modelSpan = el(doc, "span", "t3-ao-lane-model");
    modelSpan.textContent = compact ? lane.short : lane.model;
    head.appendChild(modelSpan);
    if (lane.durationLabel) {
      const timeSpan = el(doc, "span", "t3-ao-lane-time t3-ao-tabular");
      timeSpan.textContent = lane.durationLabel;
      head.appendChild(timeSpan);
    }
    btn.appendChild(head);

    if (mobile) {
      const sub = el(doc, "div", "t3-ao-mob-row-sub");
      const title = el(doc, "span", "t3-ao-lane-title");
      title.style.margin = "0";
      title.style.flex = "1 1 auto";
      title.textContent = lane.title;
      sub.appendChild(title);
      const metricParts = [lane.tokensLabel, lane.costLabel].filter(Boolean);
      if (metricParts.length > 0) {
        const m = el(doc, "span", "t3-ao-lane-time t3-ao-tabular");
        m.textContent = metricParts.join(" \u00b7 ");
        sub.appendChild(m);
      }
      btn.appendChild(sub);
      return btn;
    }

    const title = el(doc, "div", "t3-ao-lane-title");
    title.textContent = lane.title;
    btn.appendChild(title);

    const activity = el(
      doc,
      "div",
      `t3-ao-lane-activity${lane.status === "running" ? " is-running" : lane.status === "failed" ? " is-failed" : ""}`,
    );
    activity.appendChild(createUiIcon(doc, "check", 12));
    const actSpan = doc.createElement("span");
    if (lane.status === "running") {
      actSpan.textContent = lane.statusText || copy.runningStatus;
    } else if (lane.status === "failed") {
      actSpan.textContent = lane.statusText || copy.failedStatus;
    } else if (compact) {
      actSpan.textContent = lane.toolCallCount > 0 ? copy.callsCount(lane.toolCallCount) : (lane.statusText || copy.finished);
    } else {
      actSpan.textContent = lane.statusText
        || (lane.toolCallCount > 0 ? copy.returnedAfterCalls(lane.toolCallCount) : copy.finished);
    }
    activity.appendChild(actSpan);
    btn.appendChild(activity);

    if (!compact && lane.summary) {
      const output = el(doc, "div", "t3-ao-lane-output");
      output.textContent = lane.summary;
      btn.appendChild(output);
    }

    const foot = el(doc, "div", "t3-ao-lane-foot");
    const metrics = el(doc, "span", "t3-ao-lane-metrics t3-ao-tabular");
    if (lane.tokensLabel) {
      const tSpan = doc.createElement("span");
      tSpan.textContent = compact ? lane.tokensLabel : `${lane.tokensLabel} tok`;
      metrics.appendChild(tSpan);
    }
    if (lane.tokensLabel && lane.costLabel) {
      metrics.appendChild(el(doc, "span", "t3-ao-sep"));
    }
    if (lane.costLabel) {
      const cSpan = doc.createElement("span");
      cSpan.textContent = lane.costLabel;
      metrics.appendChild(cSpan);
    }
    foot.appendChild(metrics);
    const chev = doc.createElement("span");
    chev.style.display = "inline-flex";
    chev.appendChild(createUiIcon(doc, "chevronDown", 12));
    foot.appendChild(chev);
    btn.appendChild(foot);

    return btn;
  }

  function renderArbitrationCard(round, entry, locale, copy, { compact, mobile, signal }) {
    const isSel = state.inspectorOpen && state.selectedModelId === entry.id;
    const stance = normalizeStance(entry.stanceRaw, locale);
    const isCompactRow = round.compact && !mobile;

    const btn = el(
      doc,
      "button",
      `t3-ao-lane${isCompactRow ? " t3-ao-lane--compact" : ""}${isSel ? " is-selected" : ""}`,
      {
        type: "button",
        "data-ao-stage": `r${round.round}`,
        "data-ao-lane-id": entry.id,
        "data-provider": entry.provider,
        "aria-pressed": isSel ? "true" : "false",
        "aria-label": copy.openInspectorAria(entry.model),
      },
    );
    btn.addEventListener("click", () => openInspectorFor(entry.id, "arbitration"), { signal });

    if (mobile) {
      const head = el(doc, "div", "t3-ao-lane-head");
      head.appendChild(createProviderIcon(doc, entry.provider, 12));
      const modelSpan = el(doc, "span", "t3-ao-lane-model");
      modelSpan.textContent = entry.short;
      head.appendChild(modelSpan);
      head.appendChild(createStanceBadge(doc, stance, { compact: true }));
      if (entry.durationLabel) {
        const timeSpan = el(doc, "span", "t3-ao-lane-time t3-ao-tabular");
        timeSpan.textContent = entry.durationLabel;
        head.appendChild(timeSpan);
      }
      btn.appendChild(head);

      if (entry.summary) {
        const sum = el(doc, "div", "t3-ao-arb-summary");
        sum.style.color = "var(--ao-sec)";
        sum.textContent = entry.summary;
        btn.appendChild(sum);
      }
      return btn;
    }

    if (isCompactRow) {
      const top = el(doc, "div", "t3-ao-r2-top");
      const who = el(doc, "span", "t3-ao-r2-who");
      who.appendChild(createProviderIcon(doc, entry.provider, 12));
      const name = doc.createElement("span");
      name.textContent = entry.short;
      who.appendChild(name);
      top.appendChild(who);
      top.appendChild(createStanceBadge(doc, stance, { compact: true }));
      btn.appendChild(top);
      if (entry.summary) {
        const note = el(doc, "div", "t3-ao-r2-note");
        note.textContent = entry.summary;
        btn.appendChild(note);
      }
      return btn;
    }

    const head = el(doc, "div", "t3-ao-lane-head");
    head.appendChild(createProviderIcon(doc, entry.provider, 13));
    const modelSpan = el(doc, "span", "t3-ao-lane-model");
    modelSpan.textContent = compact ? entry.short : entry.model;
    head.appendChild(modelSpan);
    if (entry.durationLabel) {
      const timeSpan = el(doc, "span", "t3-ao-lane-time t3-ao-tabular");
      timeSpan.textContent = entry.durationLabel;
      head.appendChild(timeSpan);
    }
    btn.appendChild(head);

    const stanceRow = el(doc, "div", "t3-ao-stance-row");
    stanceRow.appendChild(createStanceBadge(doc, stance));
    if (!compact) {
      const rTag = el(doc, "span", "t3-ao-round-tag");
      rTag.textContent = copy.roundShort(round.round);
      stanceRow.appendChild(rTag);
    }
    btn.appendChild(stanceRow);

    if (entry.summary) {
      const sum = el(doc, "div", "t3-ao-arb-summary");
      sum.textContent = entry.summary;
      btn.appendChild(sum);
    }

    const foot = el(doc, "div", "t3-ao-lane-foot");
    const metrics = el(doc, "span", "t3-ao-lane-metrics t3-ao-tabular");
    const peerCount = entry.peerInputs ?? Math.max(0, round.entries.length - 1);
    const pieces = [];
    if (peerCount > 0) {
      pieces.push(compact ? copy.peerInputsCompact(peerCount) : copy.peerInputs(peerCount));
    }
    if (entry.tokensLabel) {
      pieces.push(compact ? entry.tokensLabel : `${entry.tokensLabel} tok`);
    }
    if (!compact && entry.costLabel) {
      pieces.push(entry.costLabel);
    }
    pieces.forEach((txt, idx) => {
      if (idx > 0) metrics.appendChild(el(doc, "span", "t3-ao-sep"));
      const s = doc.createElement("span");
      s.textContent = txt;
      metrics.appendChild(s);
    });
    foot.appendChild(metrics);
    const chev = doc.createElement("span");
    chev.style.display = "inline-flex";
    chev.appendChild(createUiIcon(doc, "chevronDown", 12));
    foot.appendChild(chev);
    btn.appendChild(foot);

    return btn;
  }

  function renderAgreementMatrix(spec, locale, copy, { compact, mobile }) {
    if (!Array.isArray(spec.agreementMatrix) || spec.agreementMatrix.length === 0) return null;
    const wrap = el(doc, "div", "t3-ao-matrix-wrap", { "data-ao-node": "matrix" });
    const table = el(doc, "table", `t3-ao-matrix${mobile ? " is-mobile" : ""}`);

    const colgroup = doc.createElement("colgroup");
    const modelCount = Math.max(1, spec.models.length);
    const findingWidth = mobile ? 50 : (compact ? 36 : 38);
    const perModelWidth = (100 - findingWidth) / modelCount;
    const colFinding = doc.createElement("col");
    colFinding.style.width = `${findingWidth}%`;
    colgroup.appendChild(colFinding);
    for (let i = 0; i < modelCount; i += 1) {
      const col = doc.createElement("col");
      col.style.width = `${perModelWidth.toFixed(2)}%`;
      colgroup.appendChild(col);
    }
    table.appendChild(colgroup);

    const thead = doc.createElement("thead");
    const headRow = doc.createElement("tr");
    const thFinding = doc.createElement("th");
    thFinding.textContent = copy.findingHeader;
    headRow.appendChild(thFinding);
    for (const model of spec.models) {
      const th = doc.createElement("th");
      if (mobile) {
        const ico = createProviderIcon(doc, model.provider, 11);
        ico.style.margin = "0 auto";
        ico.setAttribute("title", model.model);
        th.appendChild(ico);
      } else {
        const span = el(doc, "span", "t3-ao-matrix-th-provider");
        span.appendChild(createProviderIcon(doc, model.provider, 12));
        const label = doc.createElement("span");
        label.textContent = model.short;
        span.appendChild(label);
        th.appendChild(span);
      }
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = doc.createElement("tbody");
    for (const row of spec.agreementMatrix) {
      const tr = doc.createElement("tr");
      const tdFinding = el(doc, "td", "t3-ao-matrix-finding");
      tdFinding.textContent = mobile ? row.shortFinding : row.finding;
      tdFinding.setAttribute("title", row.finding);
      tr.appendChild(tdFinding);

      for (const cell of row.cells) {
        const td = doc.createElement("td");
        const stance = normalizeStance(cell.stanceRaw, locale);
        const span = el(doc, "span", `t3-ao-matrix-cell t3-ao-matrix-cell--${stance.kind}`);
        const glyph = doc.createElement("span");
        glyph.textContent = stance.glyph;
        span.appendChild(glyph);
        if (!mobile) {
          const lbl = doc.createElement("span");
          const text = cell.label || stance.label;
          lbl.textContent = compact && text === "Adopted" ? "Adopt" : text;
          span.appendChild(lbl);
        } else {
          span.setAttribute("title", cell.label || stance.label);
        }
        td.appendChild(span);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderInspector(spec, locale, copy, layoutMode, signal) {
    const view = buildInspectorModelView(spec, state.selectedModelId, locale);
    if (!view) return null;

    const isMobileModal = layoutMode === "mobile";
    const isDrawer = layoutMode === "drawer";

    const frag = doc.createDocumentFragment();

    if (isDrawer) {
      const backdrop = el(doc, "div", "t3-ao-inspector-backdrop", { "data-t3-ao-backdrop": "true" });
      backdrop.addEventListener("click", closeInspector, { signal });
      frag.appendChild(backdrop);
    }

    const panel = el(
      doc,
      "aside",
      `t3-ao-inspector${isMobileModal ? " t3-ao-inspector--mobile" : isDrawer ? " t3-ao-inspector--drawer" : " t3-ao-inspector--split"}${state.inspectorExpanded && !isMobileModal ? " is-expanded" : ""}`,
      {
        role: isMobileModal || isDrawer ? "dialog" : "complementary",
        "aria-modal": isMobileModal || isDrawer ? "true" : undefined,
        "aria-label": `${view.model} — ${copy.tabArbitration}`,
        "data-t3-ao-inspector": "true",
        "data-t3-ao-inspector-mode": layoutMode,
        "data-t3-ao-inspector-model": view.id,
      },
    );

    // Header
    const head = el(doc, "div", "t3-ao-ins-head");
    const headLeft = el(doc, "div", "t3-ao-ins-head-title-wrap");
    if (isMobileModal) {
      const backBtn = el(doc, "button", "t3-ao-ins-icon-btn", {
        type: "button",
        "aria-label": copy.inspectorBack,
        title: copy.inspectorBack,
        "data-t3-ao-inspector-back": "true",
      });
      backBtn.appendChild(createUiIcon(doc, "back", 13));
      backBtn.addEventListener("click", closeInspector, { signal });
      headLeft.appendChild(backBtn);
    }

    const iconBox = el(doc, "span", "t3-ao-ins-head-icon", { "data-provider": view.provider });
    iconBox.appendChild(createProviderIcon(doc, view.provider, 14));
    headLeft.appendChild(iconBox);

    const headMeta = el(doc, "div", "t3-ao-ins-head-meta");
    const nameRow = el(doc, "div", "t3-ao-ins-model-name");
    const nameSpan = doc.createElement("span");
    nameSpan.textContent = view.model;
    nameRow.appendChild(nameSpan);
    nameRow.appendChild(createStanceBadge(doc, view.latestStance, { compact: true }));
    headMeta.appendChild(nameRow);

    const sub = el(doc, "div", "t3-ao-ins-subtask");
    sub.textContent = view.roundEntries.length > 1
      ? `${copy.roundShort(1)} \u2192 ${copy.roundShort(view.roundEntries.length)} ${copy.arbitrationLabel.toLowerCase()} \u00b7 ${copy.toolTraceTitle}`
      : `${view.title} \u00b7 ${copy.toolTraceTitle}`;
    headMeta.appendChild(sub);
    headLeft.appendChild(headMeta);
    head.appendChild(headLeft);

    const headBtns = el(doc, "div", "t3-ao-ins-head-btns");
    if (!isMobileModal) {
      const expBtn = el(doc, "button", "t3-ao-ins-icon-btn", {
        type: "button",
        "aria-label": state.inspectorExpanded ? copy.inspectorCollapse : copy.inspectorExpand,
        title: state.inspectorExpanded ? copy.inspectorCollapse : copy.inspectorExpand,
        "data-t3-ao-inspector-expand": "true",
      });
      expBtn.appendChild(createUiIcon(doc, "expand", 12));
      expBtn.addEventListener("click", () => {
        state.inspectorExpanded = !state.inspectorExpanded;
        render();
      }, { signal });
      headBtns.appendChild(expBtn);
    }
    const closeBtn = el(doc, "button", "t3-ao-ins-icon-btn", {
      type: "button",
      "aria-label": copy.inspectorClose,
      title: copy.inspectorClose,
      "data-t3-ao-inspector-close": "true",
    });
    closeBtn.appendChild(createUiIcon(doc, "close", 12));
    closeBtn.addEventListener("click", closeInspector, { signal });
    headBtns.appendChild(closeBtn);
    head.appendChild(headBtns);
    panel.appendChild(head);

    // Body
    const body = el(doc, "div", "t3-ao-ins-body");

    // Quick model switcher when inspecting
    if (spec.models.length > 1) {
      const switcher = el(doc, "div", "t3-ao-ins-model-switcher", { role: "tablist" });
      for (const m of spec.models) {
        const chip = el(doc, "button", `t3-ao-ins-model-chip${m.id === view.id ? " is-active" : ""}`, {
          type: "button",
          "data-t3-ao-switch-model": m.id,
        });
        chip.appendChild(createProviderIcon(doc, m.provider, 11));
        const lbl = doc.createElement("span");
        lbl.textContent = m.short;
        chip.appendChild(lbl);
        chip.addEventListener("click", () => {
          state.selectedModelId = m.id;
          render();
        }, { signal });
        switcher.appendChild(chip);
      }
      body.appendChild(switcher);
    }

    // 4-cell KPI strip
    const metricsGrid = el(doc, "div", "t3-ao-ins-metrics t3-ao-tabular");
    const metricCells = [
      {
        label: view.roundEntries.length > 1
          ? view.roundEntries.map((r) => copy.roundShort(r.round)).join(" / ")
          : copy.wallTime,
        value: view.metrics.durationLabel,
      },
      { label: copy.tokens, value: view.metrics.tokensLabel },
      { label: copy.cost, value: view.metrics.costLabel },
      {
        label: isMobileModal ? copy.consensusMetric : copy.peerInputsMetric,
        value: isMobileModal ? view.metrics.consensusLabel : view.metrics.peerInputLabel,
      },
    ];
    for (const mc of metricCells) {
      const cell = el(doc, "div", "t3-ao-ins-metric-cell");
      const l = el(doc, "span", "t3-ao-ins-metric-label");
      l.textContent = mc.label;
      const v = el(doc, "span", "t3-ao-ins-metric-val");
      v.textContent = mc.value;
      cell.appendChild(l);
      cell.appendChild(v);
      metricsGrid.appendChild(cell);
    }
    body.appendChild(metricsGrid);

    // Tabs: Findings | Arbitration | Tool trace
    const tabsBar = el(doc, "div", "t3-ao-ins-tabs", { role: "tablist" });
    const tabs = [
      { id: "findings", label: copy.tabFindings },
      { id: "arbitration", label: copy.tabArbitration },
      { id: "tools", label: copy.tabToolTrace },
    ];
    for (const tab of tabs) {
      const isActive = state.activeTab === tab.id;
      const tBtn = el(doc, "button", `t3-ao-ins-tab${isActive ? " is-active" : ""}`, {
        type: "button",
        role: "tab",
        "aria-selected": isActive ? "true" : "false",
        "data-t3-ao-tab": tab.id,
      });
      tBtn.textContent = tab.label;
      tBtn.addEventListener("click", () => {
        state.activeTab = tab.id;
        render();
      }, { signal });
      tabsBar.appendChild(tBtn);
    }
    body.appendChild(tabsBar);

    // Tab content
    if (state.activeTab === "findings") {
      const sec = el(doc, "div", "t3-ao-ins-section");
      const sh = el(doc, "div", "t3-ao-ins-section-head");
      const lbl = el(doc, "span", "t3-ao-ins-section-label");
      lbl.textContent = copy.stage1FindingsTitle;
      sh.appendChild(lbl);
      if (view.stage1.durationLabel) {
        const meta = el(doc, "span", "t3-ao-ins-section-meta t3-ao-tabular");
        meta.textContent = view.stage1.durationLabel;
        sh.appendChild(meta);
      }
      sec.appendChild(sh);

      const box = el(doc, "div", "t3-ao-ins-box");
      if (view.stage1.title) {
        const p = doc.createElement("p");
        const strong = doc.createElement("strong");
        strong.textContent = view.stage1.title;
        p.appendChild(strong);
        box.appendChild(p);
      }
      if (view.stage1.summary) {
        const p = doc.createElement("p");
        appendInlineFormattedText(doc, p, view.stage1.summary);
        box.appendChild(p);
      }
      if (view.stage1.findings.length > 0) {
        for (const f of view.stage1.findings) {
          const p = doc.createElement("p");
          if (f.title) {
            const strong = doc.createElement("strong");
            strong.textContent = `${f.title}: `;
            p.appendChild(strong);
          }
          appendInlineFormattedText(doc, p, f.text);
          if (f.evidence) {
            p.appendChild(doc.createTextNode(" "));
            const ev = el(doc, "span", "t3-ao-code");
            ev.textContent = f.evidence;
            p.appendChild(ev);
          }
          box.appendChild(p);
        }
      } else if (!view.stage1.summary) {
        const p = doc.createElement("p");
        p.textContent = copy.inspectorEmptyFindings;
        box.appendChild(p);
      }
      sec.appendChild(box);
      body.appendChild(sec);
    } else if (state.activeTab === "arbitration") {
      if (view.roundEntries.length === 0) {
        const box = el(doc, "div", "t3-ao-ins-box");
        const p = doc.createElement("p");
        p.textContent = copy.inspectorEmptyArbitration;
        box.appendChild(p);
        body.appendChild(box);
      } else {
        for (const rItem of view.roundEntries) {
          const sec = el(doc, "div", "t3-ao-ins-section");
          const sh = el(doc, "div", "t3-ao-ins-section-head");
          const lbl = el(doc, "span", "t3-ao-ins-section-label");
          const roundHeading = rItem.roundTitle
            ? `${copy.roundLabel(rItem.round, 1)} \u00b7 ${rItem.roundTitle}`
            : copy.roundLabel(rItem.round, 1);
          lbl.textContent = roundHeading;
          sh.appendChild(lbl);

          const meta = el(doc, "span", `t3-ao-ins-section-meta is-${rItem.stance.kind} t3-ao-tabular`);
          const metaParts = [rItem.stance.label, rItem.entry.durationLabel].filter(Boolean);
          meta.textContent = metaParts.join(" \u00b7 ");
          sh.appendChild(meta);
          sec.appendChild(sh);

          if (rItem.entry.exchanges.length > 0) {
            const cmp = el(doc, "div", "t3-ao-ins-compare");
            for (const ex of rItem.entry.exchanges) {
              const itemEl = el(doc, "div", "t3-ao-ins-compare-item");
              const ch = el(doc, "div", "t3-ao-ins-compare-head");
              const who = el(doc, "span", "t3-ao-ins-compare-who");
              who.appendChild(createProviderIcon(doc, ex.provider, 12));
              const wName = doc.createElement("span");
              wName.textContent = ex.model;
              who.appendChild(wName);
              ch.appendChild(who);
              if (ex.tag) {
                const tag = el(doc, "span", `t3-ao-ins-compare-tag is-${ex.tone}`);
                tag.textContent = ex.tag;
                ch.appendChild(tag);
              }
              itemEl.appendChild(ch);
              const txt = el(doc, "div", "t3-ao-ins-compare-text");
              appendInlineFormattedText(doc, txt, ex.text);
              itemEl.appendChild(txt);
              cmp.appendChild(itemEl);
            }
            sec.appendChild(cmp);
          } else {
            const box = el(doc, "div", "t3-ao-ins-box");
            const peerCount = rItem.entry.peerInputs ?? Math.max(0, spec.models.length - 1);
            if (peerCount > 0) {
              const peerStrip = el(doc, "div", "t3-ao-ins-peer-strip");
              const pLbl = doc.createElement("span");
              pLbl.textContent = copy.peerDossiers(peerCount);
              peerStrip.appendChild(pLbl);
              const pIcons = el(doc, "span", "t3-ao-ins-peer-icons");
              const peers = rItem.entry.peerProviders.length > 0
                ? rItem.entry.peerProviders
                : spec.models.filter((m) => m.id !== view.id).map((m) => m.provider);
              for (const pProv of peers) {
                pIcons.appendChild(createProviderIcon(doc, pProv, 11));
              }
              peerStrip.appendChild(pIcons);
              box.appendChild(peerStrip);
            }
            if (rItem.entry.critiquePrompt) {
              const pPrompt = doc.createElement("p");
              const strong = doc.createElement("strong");
              strong.textContent = `${copy.critiquePromptTitle}: `;
              pPrompt.appendChild(strong);
              appendInlineFormattedText(doc, pPrompt, rItem.entry.critiquePrompt);
              box.appendChild(pPrompt);
            }
            const detailText = rItem.entry.critiqueDetail || rItem.entry.summary;
            if (detailText) {
              const p = doc.createElement("p");
              appendInlineFormattedText(doc, p, detailText);
              box.appendChild(p);
            }
            if (rItem.entry.diff.length > 0) {
              const diffList = el(doc, "div", "t3-ao-ins-diff-list");
              for (const d of rItem.entry.diff) {
                const row = el(doc, "div", `t3-ao-ins-diff-row t3-ao-ins-diff-row--${d.kind}`);
                const sign = el(doc, "span", "t3-ao-ins-diff-sign");
                sign.textContent = d.sign;
                const txt = el(doc, "span", "t3-ao-ins-diff-text");
                txt.textContent = d.text;
                const dMeta = el(doc, "span", "t3-ao-ins-diff-meta");
                dMeta.textContent = d.meta;
                row.appendChild(sign);
                row.appendChild(txt);
                row.appendChild(dMeta);
                diffList.appendChild(row);
              }
              box.appendChild(diffList);
            }
            sec.appendChild(box);
          }

          // If exchanges were shown AND diff exists for this round, show diff section right beneath.
          if (rItem.entry.exchanges.length > 0 && rItem.entry.diff.length > 0) {
            const diffSec = el(doc, "div", "t3-ao-ins-section");
            const dsh = el(doc, "div", "t3-ao-ins-section-head");
            const dLbl = el(doc, "span", "t3-ao-ins-section-label");
            dLbl.textContent = rItem.round > 1
              ? copy.roundDiffTitle(rItem.round - 1, rItem.round)
              : copy.diffTitle;
            dsh.appendChild(dLbl);
            diffSec.appendChild(dsh);

            const diffList = el(doc, "div", "t3-ao-ins-diff-list");
            for (const d of rItem.entry.diff) {
              const row = el(doc, "div", `t3-ao-ins-diff-row t3-ao-ins-diff-row--${d.kind}`);
              const sign = el(doc, "span", "t3-ao-ins-diff-sign");
              sign.textContent = d.sign;
              const txt = el(doc, "span", "t3-ao-ins-diff-text");
              txt.textContent = d.text;
              const dMeta = el(doc, "span", "t3-ao-ins-diff-meta");
              dMeta.textContent = d.meta;
              row.appendChild(sign);
              row.appendChild(txt);
              row.appendChild(dMeta);
              diffList.appendChild(row);
            }
            diffSec.appendChild(diffList);
            body.appendChild(sec);
            body.appendChild(diffSec);
            continue;
          }

          body.appendChild(sec);
        }

        // Compact tool trace preview at bottom of Arbitration tab (matches v5 mockup!)
        if (view.combinedTools.length > 0) {
          const toolSec = el(doc, "div", "t3-ao-ins-section");
          const tsh = el(doc, "div", "t3-ao-ins-section-head");
          const tLbl = el(doc, "span", "t3-ao-ins-section-label");
          tLbl.textContent = copy.toolTraceTitle;
          tsh.appendChild(tLbl);
          const tMeta = el(doc, "span", "t3-ao-ins-section-meta t3-ao-tabular");
          tMeta.textContent = copy.callsCount(view.totalToolCalls);
          tsh.appendChild(tMeta);
          toolSec.appendChild(tsh);

          const box = el(doc, "div", "t3-ao-ins-box");
          const ul = el(doc, "ul", "t3-ao-log");
          for (const call of view.combinedTools.slice(0, 3)) {
            ul.appendChild(renderToolLogRow(doc, call));
          }
          box.appendChild(ul);
          toolSec.appendChild(box);
          body.appendChild(toolSec);
        }
      }
    } else if (state.activeTab === "tools") {
      const sec = el(doc, "div", "t3-ao-ins-section");
      const sh = el(doc, "div", "t3-ao-ins-section-head");
      const lbl = el(doc, "span", "t3-ao-ins-section-label");
      lbl.textContent = copy.toolTraceTitle;
      sh.appendChild(lbl);
      const meta = el(doc, "span", "t3-ao-ins-section-meta t3-ao-tabular");
      meta.textContent = copy.callsCount(view.totalToolCalls);
      sh.appendChild(meta);
      sec.appendChild(sh);

      const box = el(doc, "div", "t3-ao-ins-box");
      if (view.combinedTools.length === 0) {
        const p = doc.createElement("p");
        p.textContent = copy.inspectorEmptyTools;
        box.appendChild(p);
      } else {
        const ul = el(doc, "ul", "t3-ao-log");
        for (const call of view.combinedTools) {
          ul.appendChild(renderToolLogRow(doc, call));
        }
        box.appendChild(ul);
      }
      sec.appendChild(box);
      body.appendChild(sec);
    }

    panel.appendChild(body);

    // Footer
    const foot = el(doc, "div", "t3-ao-ins-foot");
    const note = el(doc, "span", "t3-ao-ins-foot-note t3-ao-tabular");
    note.textContent = view.roundEntries.length > 0
      ? `${copy.roundLabel(view.roundEntries[view.roundEntries.length - 1].round, 1)} \u00b7 ${view.latestStance.label}`
      : view.latestStance.label;
    foot.appendChild(note);

    if (view.threadId && onOpenThread) {
      const openBtn = el(doc, "button", "t3-ao-btn-ghost", {
        type: "button",
        "data-t3-ao-open-thread": view.threadId,
      });
      openBtn.appendChild(createUiIcon(doc, "external", 11));
      const lbl = doc.createElement("span");
      lbl.textContent = copy.inspectorOpenThread;
      openBtn.appendChild(lbl);
      openBtn.addEventListener("click", () => {
        onOpenThread({
          environmentId: view.environmentId,
          threadId: view.threadId,
        });
      }, { signal });
      foot.appendChild(openBtn);
    } else if (state.activeTab !== "tools") {
      const traceBtn = el(doc, "button", "t3-ao-btn-ghost", { type: "button" });
      traceBtn.appendChild(createUiIcon(doc, "terminal", 11));
      const lbl = doc.createElement("span");
      lbl.textContent = copy.inspectorFullTrace;
      traceBtn.appendChild(lbl);
      traceBtn.addEventListener("click", () => {
        state.activeTab = "tools";
        render();
      }, { signal });
      foot.appendChild(traceBtn);
    }

    panel.appendChild(foot);
    frag.appendChild(panel);
    return frag;
  }

  function renderToolLogRow(doc, call) {
    const li = el(doc, "li", "t3-ao-log-row");
    const ico = el(doc, "span", "t3-ao-log-ico");
    ico.appendChild(createUiIcon(doc, call.kind === "exchange" ? "exchange" : "terminal", 11));
    li.appendChild(ico);

    const main = el(doc, "div", "t3-ao-log-main");
    const title = el(doc, "span", "t3-ao-log-title");
    title.textContent = call.title;
    main.appendChild(title);
    if (call.detail) {
      const detail = el(doc, "span", "t3-ao-log-detail");
      detail.textContent = call.detail;
      main.appendChild(detail);
    }
    li.appendChild(main);

    const time = el(doc, "span", "t3-ao-log-time t3-ao-tabular");
    time.textContent = call.durationLabel || "";
    li.appendChild(time);
    return li;
  }

  function render() {
    if (destroyed) return;
    if (abortController) abortController.abort();
    abortController = typeof AbortController === "function" ? new AbortController() : null;
    const signal = abortController?.signal;

    while (mount.firstChild) mount.removeChild(mount.firstChild);

    const spec = state.resolvedSpec;
    if (!spec) return;

    const locale = resolveOrchestratorLocale(explicitLocale ?? spec.locale);
    const copy = getOrchestratorCopy(locale);
    const mobile = isMobileLayout();
    const inspectorMode = resolveInspectorLayoutMode();
    const isSplitOpen = state.inspectorOpen && inspectorMode === "split";
    const compact = isSplitOpen;

    mount.setAttribute("data-t3-ao-locale", locale);
    mount.setAttribute("data-t3-ao-run-id", spec.runId);
    mount.setAttribute("data-t3-ao-status", spec.status);
    mount.className = `${MOUNT_CLASS}${mobile ? " is-mobile" : ""}`;

    const workspace = el(doc, "div", `t3-ao-workspace${isSplitOpen ? " is-split-inspector" : ""}`);
    const inline = el(doc, "section", "t3-ao-inline", {
      "aria-label": `${copy.stageParallel} · ${copy.stageConsensus}`,
    });

    // 1. Light inline stage header directly on canvas
    const stageBar = el(doc, "div", "t3-ao-stage-bar");
    const stageLine = el(doc, "div", "t3-ao-stage-line");
    const dot = el(
      doc,
      "span",
      `t3-ao-stage-dot${spec.status === "running" ? " is-running" : spec.status === "failed" ? " is-failed" : ""}`,
    );
    stageLine.appendChild(dot);

    const s1Label = el(doc, "span", "is-done");
    s1Label.textContent = mobile || compact ? copy.stageParallelCompact : copy.stageParallel;
    stageLine.appendChild(s1Label);

    if (spec.rounds.length > 0) {
      const sep1 = el(doc, "span", "t3-ao-stage-sep");
      sep1.textContent = "\u00b7";
      stageLine.appendChild(sep1);
      const arbLabel = el(doc, "span", "is-done");
      arbLabel.textContent = mobile
        ? copy.stageArbitrationCompact(spec.rounds.length)
        : copy.stageArbitration(spec.rounds.length);
      stageLine.appendChild(arbLabel);
    }

    const sep2 = el(doc, "span", "t3-ao-stage-sep");
    sep2.textContent = "\u00b7";
    stageLine.appendChild(sep2);
    const s3Label = el(doc, "span", "is-final");
    s3Label.textContent = copy.stageConsensus;
    stageLine.appendChild(s3Label);
    stageBar.appendChild(stageLine);

    const panelBtn = el(doc, "button", `t3-ao-btn-ghost${state.inspectorOpen ? " is-active" : ""}`, {
      type: "button",
      "data-t3-ao-toggle-inspector": "true",
      "aria-expanded": state.inspectorOpen ? "true" : "false",
    });
    panelBtn.appendChild(createUiIcon(doc, mobile ? "expand" : "panelRight", 12));
    const panelBtnLbl = doc.createElement("span");
    panelBtnLbl.textContent = mobile ? copy.expand : copy.rightPanel;
    panelBtn.appendChild(panelBtnLbl);
    panelBtn.addEventListener("click", () => {
      if (state.inspectorOpen) {
        closeInspector();
      } else {
        openInspectorFor(
          state.selectedModelId ?? spec.models[0]?.id,
          spec.rounds.length > 0 ? "arbitration" : "findings",
        );
      }
    }, { signal });
    stageBar.appendChild(panelBtn);
    inline.appendChild(stageBar);

    // 2. Flow container + SVG wire layer
    const flow = el(doc, "div", `t3-ao-flow${isSplitOpen ? " is-inspector-open" : ""}`);
    const wires = svgEl(doc, "svg", { class: "t3-ao-wires", "aria-hidden": "true" });
    flow.appendChild(wires);

    // 3. Collapsed Prompt disclosure
    if (spec.prompt) {
      const promptWrap = el(doc, "div", `t3-ao-prompt-wrap${state.promptExpanded ? " is-expanded" : ""}`, {
        "data-ao-node": "prompt",
      });
      const promptBtn = el(doc, "button", "t3-ao-prompt-row", {
        type: "button",
        "aria-expanded": state.promptExpanded ? "true" : "false",
        "aria-label": copy.togglePromptAria,
        "data-t3-ao-prompt-toggle": "true",
      });
      const chev = el(doc, "span", "t3-ao-prompt-chev");
      chev.appendChild(createUiIcon(doc, "chevronRight", 12));
      promptBtn.appendChild(chev);

      const pLabel = el(doc, "span", "t3-ao-prompt-label");
      pLabel.textContent = copy.promptLabel;
      promptBtn.appendChild(pLabel);

      const pSep = el(doc, "span", "t3-ao-prompt-sep");
      pSep.textContent = "\u00b7";
      promptBtn.appendChild(pSep);

      const preview = el(doc, "span", "t3-ao-prompt-preview");
      preview.textContent = spec.promptPreview;
      promptBtn.appendChild(preview);

      if (!mobile) {
        const meta = el(doc, "span", "t3-ao-prompt-meta t3-ao-tabular");
        meta.textContent = copy.modelsCount(spec.models.length);
        promptBtn.appendChild(meta);
      }

      promptBtn.addEventListener("click", () => {
        state.promptExpanded = !state.promptExpanded;
        render();
      }, { signal });
      promptWrap.appendChild(promptBtn);

      if (state.promptExpanded) {
        const pBody = el(doc, "div", "t3-ao-prompt-body", { "data-t3-ao-prompt-body": "true" });
        pBody.textContent = spec.prompt;
        promptWrap.appendChild(pBody);
      }

      flow.appendChild(promptWrap);
      if (mobile) {
        const sp = doc.createElement("div");
        sp.style.height = "6px";
        flow.appendChild(sp);
      } else {
        flow.appendChild(el(doc, "div", "t3-ao-gap-bus"));
      }
    }

    // 4. Parallel Investigation (Stage 1)
    const s1Row = el(doc, "div", `t3-ao-lanes${mobile ? " is-vertical" : ""}`, {
      "data-ao-stage-row": "s1",
    });
    if (!mobile) {
      s1Row.style.setProperty?.("--ao-cols", String(Math.min(Math.max(spec.models.length, 1), 6)));
    }
    for (const lane of spec.models) {
      s1Row.appendChild(renderStage1Card(spec, lane, copy, { compact, mobile, signal }));
    }
    flow.appendChild(s1Row);

    // 5. Repeatable Arbitration Rounds
    if (spec.rounds.length > 0) {
      if (mobile) {
        const activeIdx = Math.min(state.mobileRoundIndex, spec.rounds.length - 1);
        const arbBar = el(doc, "div", "t3-ao-mob-arb-bar");
        const arbLbl = el(doc, "span", "t3-ao-mob-arb-label");
        arbLbl.appendChild(createUiIcon(doc, "exchange", 11));
        const arbTxt = doc.createElement("span");
        arbTxt.textContent = copy.arbitrationLabel;
        arbLbl.appendChild(arbTxt);
        arbBar.appendChild(arbLbl);

        if (spec.rounds.length > 1) {
          const sw = el(doc, "div", "t3-ao-mob-round-switch t3-ao-tabular", { role: "tablist" });
          spec.rounds.forEach((r, idx) => {
            const pill = el(doc, "button", `t3-ao-mob-round-pill${idx === activeIdx ? " is-active" : ""}`, {
              type: "button",
              role: "tab",
              "aria-selected": idx === activeIdx ? "true" : "false",
              "data-t3-ao-mobile-round": String(r.round),
            });
            const ratio = r.alignedCount !== null ? ` \u00b7 ${r.alignedCount}/${r.totalCount}` : "";
            pill.textContent = `${copy.roundShort(r.round)}${ratio}`;
            pill.addEventListener("click", () => {
              state.mobileRoundIndex = idx;
              render();
            }, { signal });
            sw.appendChild(pill);
          });
          arbBar.appendChild(sw);
        }
        flow.appendChild(arbBar);

        const activeRound = spec.rounds[activeIdx];
        const rRow = el(doc, "div", "t3-ao-lanes is-vertical", {
          "data-ao-stage-row": `r${activeRound.round}`,
        });
        for (const entry of activeRound.entries) {
          rRow.appendChild(renderArbitrationCard(activeRound, entry, locale, copy, { compact: true, mobile: true, signal }));
        }
        flow.appendChild(rRow);
      } else {
        for (const round of spec.rounds) {
          const gap = el(doc, "div", `t3-ao-gap-crossfeed${round.compact ? " is-compact" : ""}`);
          const pill = el(doc, "span", "t3-ao-bus-pill t3-ao-tabular");
          const ico = doc.createElement("span");
          ico.style.color = "var(--ao-muted)";
          ico.style.display = "inline-flex";
          ico.appendChild(createUiIcon(doc, "exchange", 11));
          pill.appendChild(ico);

          const strong = doc.createElement("strong");
          strong.textContent = compact
            ? copy.roundCompact(round.round, spec.rounds.length)
            : copy.roundLabel(round.round, spec.rounds.length);
          pill.appendChild(strong);

          if (round.busMeta || round.title) {
            const sep = el(doc, "span", "t3-ao-bus-pill-muted");
            sep.textContent = "\u00b7";
            pill.appendChild(sep);
            const metaSpan = doc.createElement("span");
            metaSpan.textContent = round.busMeta || round.title;
            pill.appendChild(metaSpan);
          }

          if (round.busOutcome || (round.alignedCount !== null && !round.busMeta)) {
            const sep = el(doc, "span", "t3-ao-bus-pill-muted");
            sep.textContent = "\u00b7";
            pill.appendChild(sep);
            const ok = el(doc, "span", "t3-ao-bus-pill-ok");
            ok.textContent = round.busOutcome
              || `${round.alignedCount}/${round.totalCount}${round.durationLabel ? ` \u00b7 ${round.durationLabel}` : ""}`;
            pill.appendChild(ok);
          }

          gap.appendChild(pill);
          flow.appendChild(gap);

          const rRow = el(doc, "div", "t3-ao-lanes", { "data-ao-stage-row": `r${round.round}` });
          rRow.style.setProperty?.("--ao-cols", String(Math.min(Math.max(round.entries.length, 1), 6)));
          for (const entry of round.entries) {
            rRow.appendChild(renderArbitrationCard(round, entry, locale, copy, { compact, mobile: false, signal }));
          }
          flow.appendChild(rRow);
        }
      }
    }

    // 6. Standalone Agreement Matrix
    if (spec.agreementMatrix.length > 0) {
      if (mobile) {
        const sp = doc.createElement("div");
        sp.style.height = "7px";
        flow.appendChild(sp);
      } else {
        flow.appendChild(el(doc, "div", "t3-ao-gap-bus"));
      }
      const matrix = renderAgreementMatrix(spec, locale, copy, { compact, mobile });
      if (matrix) flow.appendChild(matrix);
    }

    // 7. Plain Inline Consensus Prose (NO box, NO iframe, NO Copy button)
    const prose = renderConsensusProse(doc, spec.consensus);
    if (prose) flow.appendChild(prose);

    // 8. Collapsed Run Metrics Disclosure
    const metricsWrap = el(doc, "div", `t3-ao-metrics-wrap${state.metricsExpanded ? " is-expanded" : ""}`);
    const metricsBtn = el(doc, "button", "t3-ao-metrics-disclosure t3-ao-tabular", {
      type: "button",
      "aria-expanded": state.metricsExpanded ? "true" : "false",
      "aria-label": copy.toggleMetricsAria,
      "data-t3-ao-metrics-toggle": "true",
    });
    const mChev = el(doc, "span", "t3-ao-disc-chev");
    mChev.appendChild(createUiIcon(doc, "chevronRight", 12));
    metricsBtn.appendChild(mChev);

    const stateLabel = el(doc, "span", "t3-ao-disc-state");
    stateLabel.textContent = spec.status === "running"
      ? copy.running
      : (spec.status === "failed" ? copy.failed : copy.finished);
    metricsBtn.appendChild(stateLabel);

    const summaryTokens = [];
    if (spec.metrics.wallTimeLabel) summaryTokens.push(spec.metrics.wallTimeLabel);
    summaryTokens.push(copy.modelsCount(spec.models.length));
    for (const tok of summaryTokens) {
      const dotSep = doc.createElement("span");
      dotSep.textContent = "\u00b7";
      metricsBtn.appendChild(dotSep);
      const tSpan = doc.createElement("span");
      tSpan.textContent = tok;
      metricsBtn.appendChild(tSpan);
    }

    metricsBtn.addEventListener("click", () => {
      state.metricsExpanded = !state.metricsExpanded;
      render();
    }, { signal });
    metricsWrap.appendChild(metricsBtn);

    if (state.metricsExpanded) {
      const detail = el(doc, "div", "t3-ao-metrics-detail t3-ao-tabular", {
        "data-t3-ao-metrics-detail": "true",
      });
      const pairs = [
        [copy.wallTime, spec.metrics.wallTimeLabel],
        [copy.tokens, spec.metrics.totalTokensLabel],
        [copy.cost, spec.metrics.totalCostLabel],
        [copy.speedup, spec.metrics.speedupLabel],
        [copy.roundsMetric, spec.rounds.length > 0 ? String(spec.rounds.length) : ""],
      ].filter(([, v]) => Boolean(v));
      for (const [k, v] of pairs) {
        const kv = el(doc, "span", "t3-ao-metrics-kv");
        const ke = el(doc, "span", "t3-ao-metrics-k");
        ke.textContent = `${k}:`;
        const ve = el(doc, "span", "t3-ao-metrics-v");
        ve.textContent = v;
        kv.appendChild(ke);
        kv.appendChild(ve);
        detail.appendChild(kv);
      }
      metricsWrap.appendChild(detail);
    }

    flow.appendChild(metricsWrap);
    inline.appendChild(flow);
    workspace.appendChild(inline);

    // 9. Interactive Inspector (Split / Drawer / Mobile Full-Screen Modal)
    if (state.inspectorOpen) {
      const inspectorFrag = renderInspector(spec, locale, copy, inspectorMode, signal);
      if (inspectorFrag) workspace.appendChild(inspectorFrag);
      if (win && typeof win.addEventListener === "function") {
        win.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape") closeInspector();
        }, { signal });
      }
    }

    mount.appendChild(workspace);
    scheduleWires();
  }

  const unsubscribeTelemetry = telemetryStore?.subscribe?.((snapshot) => {
    if (destroyed || !state.rawSpec) return;
    state.resolvedSpec = mergeOrchestratorTelemetry(state.rawSpec, snapshot, Date.now());
    syncLiveTicker();
    render();
  });

  if (typeof win?.ResizeObserver === "function") {
    resizeObserver = new win.ResizeObserver((entries) => {
      if (destroyed) return;
      const entry = entries?.[0];
      const nextWidth = entry?.contentRect?.width;
      if (Number.isFinite(nextWidth) && nextWidth > 0) {
        const prevMobile = state.viewportWidth <= MOBILE_BREAKPOINT_PX;
        const nextMobile = nextWidth <= MOBILE_BREAKPOINT_PX;
        state.viewportWidth = nextWidth;
        if (explicitMode === "auto" && prevMobile !== nextMobile) {
          render();
          return;
        }
      }
      scheduleWires();
    });
    resizeObserver.observe(mount);
  }

  return {
    element: mount,
    update(inputSpec) {
      const spec = extractAgentOrchestratorSpecV1(inputSpec);
      if (!spec) return false;
      state.rawSpec = spec;
      state.resolvedSpec = mergeOrchestratorTelemetry(spec, telemetryStore?.getSnapshot?.(), Date.now());
      if (!state.selectedModelId || !spec.models.some((m) => m.id === state.selectedModelId)) {
        state.selectedModelId = spec.models[0]?.id ?? null;
      }
      syncLiveTicker();
      render();
      return true;
    },
    openInspector(modelId, tab) {
      openInspectorFor(modelId, tab);
    },
    closeInspector,
    redrawWires: scheduleWires,
    getState() {
      return {
        inspectorOpen: state.inspectorOpen,
        selectedModelId: state.selectedModelId,
        activeTab: state.activeTab,
        promptExpanded: state.promptExpanded,
        metricsExpanded: state.metricsExpanded,
        mobileRoundIndex: state.mobileRoundIndex,
      };
    },
    destroy() {
      destroyed = true;
      if (abortController) abortController.abort();
      if (resizeObserver) resizeObserver.disconnect();
      if (wireFrame !== null) {
        if (win?.cancelAnimationFrame) win.cancelAnimationFrame(wireFrame);
        else clearTimeout(wireFrame);
      }
      if (tickTimer !== null) clearInterval(tickTimer);
      unsubscribeTelemetry?.();
    },
  };
}

function extractSpecFromDomNode(node) {
  if (!node) return null;
  const attr = node.getAttribute?.("data-t3-agent-orchestrator")
    ?? node.getAttribute?.("data-structured-content");
  if (typeof attr === "string" && attr.includes(AGENT_ORCHESTRATOR_SCHEMA_ID)) {
    const spec = extractAgentOrchestratorSpecV1(attr);
    if (spec) return spec;
  }
  const text = node.textContent ?? "";
  if (text.includes(AGENT_ORCHESTRATOR_SCHEMA_ID)) {
    const spec = extractAgentOrchestratorSpecV1(text);
    if (spec) return spec;
  }
  return null;
}

/**
 * Idempotently scan a DOM root for `<pre>` code fences or explicit
 * `[data-t3-agent-orchestrator]` / `[data-structured-content]` blocks carrying
 * `t3.agent_orchestrator.v1` and mount the borderless inline orchestrator.
 */
export function enhanceAgentOrchestratorElements(rootNode, options = {}, scopes = [rootNode]) {
  const doc = options.document ?? rootNode?.ownerDocument ?? globalThis.document;
  if (!rootNode || !doc || typeof rootNode.querySelectorAll !== "function") {
    return [];
  }
  const seen = new Set();
  for (const selector of ORCHESTRATOR_SELECTORS) {
    for (const scope of scopes) {
      if (!rootNode.contains?.(scope) && rootNode !== scope) continue;
      if (scope !== rootNode && scope.closest?.(selector) === scope) seen.add(scope);
      for (const node of scope.querySelectorAll(selector)) seen.add(node);
    }
  }

  const mounted = [];
  for (const node of seen) {
    if (!node || node.getAttribute?.(ENHANCED_ATTR) === "true") continue;
    if (node.closest?.(`.${MOUNT_CLASS}`)) continue;
    // Never mount inside bottom Momento pill or editable inputs.
    if (node.closest?.(".t3-native-bottom-pill, .t3-composer-widget-slot, textarea, input, [contenteditable]")) {
      continue;
    }

    const spec = extractSpecFromDomNode(node);
    if (!spec) continue;

    const parent = node.parentNode;
    if (!parent) continue;

    node.setAttribute(ENHANCED_ATTR, "true");
    node.setAttribute("data-t3-ao-source-hidden", "true");
    const controller = createAgentOrchestratorRenderer({ ...options, document: doc });
    controller.update(spec);
    controller.sourceNode = node;

    // Insert before the React-managed source node rather than moving/removing it,
    // preserving React's parent->child invariants during reconciliation/unmount.
    parent.insertBefore(controller.element, node);

    mounted.push(controller);
  }
  return mounted;
}

/**
 * Install a MutationObserver on `doc.body` (or `target`) that idempotently
 * mounts `t3.agent_orchestrator.v1` inline orchestrator blocks in T3 chat timelines.
 */
export function installAgentOrchestratorObserver(options = {}) {
  const doc = options.document ?? globalThis.document;
  const win = options.window ?? globalThis.window;
  const target = options.target ?? doc?.body ?? null;
  if (!doc || !target) return () => {};

  const controllers = new Set();
  const pruneDetached = () => {
    for (const ctrl of controllers) {
      const node = ctrl.element;
      const src = ctrl.sourceNode;
      const mountConnected = typeof node?.isConnected === "boolean"
        ? node.isConnected
        : (typeof target.contains === "function" ? target.contains(node) : true);
      const srcConnected = !src
        || (typeof src.isConnected === "boolean"
          ? src.isConnected
          : (typeof target.contains === "function" ? target.contains(src) : true));
      if (!mountConnected || !srcConnected) {
        if (mountConnected && node?.parentNode) {
          node.parentNode.removeChild(node);
        }
        ctrl.destroy();
        controllers.delete(ctrl);
      }
    }
  };

  for (const ctrl of enhanceAgentOrchestratorElements(target, options)) {
    controllers.add(ctrl);
  }

  const MO = win?.MutationObserver ?? globalThis.MutationObserver;
  if (typeof MO !== "function") {
    return () => {
      for (const ctrl of controllers) ctrl.destroy();
      controllers.clear();
    };
  }

  let disposed = false;
  const dirty = new Set();
  let frame = null;
  let prune = false;

  const flush = () => {
    frame = null;
    if (disposed) return;
    if (prune) pruneDetached();
    prune = false;
    if (!dirty.size) return;
    const scopes = [...dirty];
    dirty.clear();
    for (const ctrl of enhanceAgentOrchestratorElements(target, options, scopes)) {
      controllers.add(ctrl);
    }
  };

  const observer = new MO((records = []) => {
    if (disposed) return;
    let removed = false;
    for (const record of records) {
      const node = record.target;
      if (node?.closest?.(`.${MOUNT_CLASS}`)) continue;
      if (!removed && record.removedNodes?.length) {
        removed = Array.from(record.removedNodes).some((n) => n.nodeType === 1);
      }
      for (const added of record.addedNodes ?? []) {
        if (added.nodeType === 1 && !added.closest?.(`.${MOUNT_CLASS}`)) {
          if (!added.matches || added.matches(ORCHESTRATOR_CANDIDATE) || added.querySelector?.(ORCHESTRATOR_CANDIDATE)) {
            dirty.add(added);
          }
        }
      }
      if (record.type === "characterData" && node?.parentElement) {
        const pre = node.parentElement.closest?.(ORCHESTRATOR_CANDIDATE);
        if (pre && target.contains(pre)) dirty.add(pre);
      }
    }
    if (removed && controllers.size) prune = true;
    if (frame !== null || (!prune && !dirty.size)) return;
    frame = win?.requestAnimationFrame ? win.requestAnimationFrame(flush) : setTimeout(flush, 16);
  });

  observer.observe(target, { childList: true, subtree: true, characterData: true });

  return () => {
    disposed = true;
    observer.disconnect();
    if (frame !== null) {
      if (win?.cancelAnimationFrame) win.cancelAnimationFrame(frame);
      else clearTimeout(frame);
    }
    dirty.clear();
    for (const ctrl of controllers) ctrl.destroy();
    controllers.clear();
  };
}
