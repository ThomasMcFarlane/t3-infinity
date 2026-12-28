// Native T3 renderer for Momento MCP A2UI/AG-UI status-view tool outputs
// (`agent-surfaces.status-view.v1`, mo-dfiasy).
// Zero innerHTML with untrusted content: pure createElement/createElementNS + textContent.

import { getHostOpenThreadHandler, parseT3ThreadHref } from "./t3-composer-bridge.mjs";

export const STATUS_VIEW_SCHEMA_ID = "agent-surfaces.status-view.v1";

export const STATUS_VIEW_TONES = Object.freeze([
  "neutral",
  "info",
  "progress",
  "success",
  "warning",
  "danger",
]);

export const STATUS_VIEW_CHART_TYPES = Object.freeze([
  "bar",
  "stacked_bar",
  "donut",
  "line",
  "sparkline",
]);

export const STATUS_VIEW_LIMITS = Object.freeze({
  maxSections: 32,
  maxMetrics: 16,
  maxTableColumns: 32,
  maxTableRows: 2000,
  maxTreeDepth: 16,
  maxTreeNodes: 2000,
  maxProgressItems: 500,
  maxProgressParts: 16,
  maxChartSeries: 16,
  maxChartPoints: 256,
  maxBadgesPerNode: 16,
  maxQueryListItems: 256,
});

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TONE_SET = new Set(STATUS_VIEW_TONES);
const CHART_TYPE_SET = new Set(STATUS_VIEW_CHART_TYPES);
const TRIM_WS_RE = /^[\s\u0085\uFEFF]+|[\s\u0085\uFEFF]+$/g;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const EDGE_NON_ASCII_WS_RE = /^(?:[\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff])|(?:[\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff])$/;
const AUTHORITY_WS_RE = /[\s\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const WEB_URL_WITH_HOST_RE = /^https?:\/\/[^/?#]+/i;
const ENHANCED_ATTR = "data-t3-sv-enhanced";
const MOUNT_CLASS = "t3-sv-mount";
const SVG_NS = "http://www.w3.org/2000/svg";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimParityWhitespace(value) {
  return value.replace(TRIM_WS_RE, "");
}

function trimAsciiSpaces(value) {
  return value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
}

function isNonEmptyString(value) {
  return typeof value === "string" && trimParityWhitespace(value).length > 0;
}

function isSafeKey(value) {
  return !UNSAFE_KEYS.has(value);
}

function isFiniteNonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFiniteNonNegativeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Strict http:/https: URL validator matching agent-surfaces TS/Rust parity rules.
 * Rejects control chars, backslashes, non-ASCII edge/authority whitespace,
 * and every non-http(s) scheme (javascript:, data:, mailto:, t3-thread://, etc.).
 */
export function isSafeStatusViewHttpUrl(url) {
  if (typeof url !== "string") return false;
  if (CONTROL_CHAR_RE.test(url) || url.includes("\\")) return false;
  const trimmed = trimAsciiSpaces(url);
  if (!trimmed || EDGE_NON_ASCII_WS_RE.test(trimmed)) return false;

  const lower = trimmed.toLowerCase();
  if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
  if (!WEB_URL_WITH_HOST_RE.test(trimmed)) return false;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (!parsed.hostname) return false;

  const afterSlashes = trimmed.slice(parsed.protocol.length + 2);
  const hostEnd = afterSlashes.search(/[/?#]/);
  const authority = hostEnd === -1 ? afterSlashes : afterSlashes.slice(0, hostEnd);
  return authority.length > 0 && !AUTHORITY_WS_RE.test(authority);
}

function safeTone(tone) {
  return typeof tone === "string" && TONE_SET.has(tone) ? tone : "neutral";
}

function getToneCssVar(tone) {
  switch (tone) {
    case "info":
      return "var(--t3-sv-accent, #2563eb)";
    case "progress":
      return "var(--t3-sv-progress, var(--t3-sv-accent, #2563eb))";
    case "success":
      return "var(--t3-sv-success, #16a34a)";
    case "warning":
      return "var(--t3-sv-warning, #d97706)";
    case "danger":
      return "var(--t3-sv-danger, #dc2626)";
    default:
      return "var(--t3-sv-muted, #71717a)";
  }
}

function pushError(errors, path, code, message) {
  errors.push({ path, code, message });
}

function validateTone(value, path, errors) {
  if (value !== undefined && (typeof value !== "string" || !TONE_SET.has(value))) {
    pushError(errors, path, "invalid_tone", `Invalid tone "${String(value)}"`);
  }
}

function validateOptionalHttpUrl(value, path, errors) {
  if (value !== undefined && !isSafeStatusViewHttpUrl(value)) {
    pushError(errors, path, "invalid_url", "URL must be a valid http: or https: URL");
  }
}

function validateOptionalString(value, path, errors) {
  if (value !== undefined && typeof value !== "string") {
    pushError(errors, path, "invalid_type", "Expected a string");
  }
}

function validateId(value, path, errors) {
  if (!isNonEmptyString(value)) {
    pushError(errors, path, "invalid_id", "Expected a non-empty string id");
    return;
  }
  if (!isSafeKey(trimParityWhitespace(value))) {
    pushError(errors, path, "unsafe_key", `Unsafe key "${value}" is not allowed`);
  }
}

function validateProgress(value, path, errors) {
  if (!isRecord(value)) {
    pushError(errors, path, "invalid_type", "Expected a progress object");
    return;
  }
  if (!isFiniteNonNegativeNumber(value.done)) {
    pushError(errors, `${path}.done`, "invalid_number", "Expected a finite non-negative number");
  }
  if (!isFiniteNonNegativeNumber(value.total)) {
    pushError(errors, `${path}.total`, "invalid_number", "Expected a finite non-negative number");
  }
  if (value.failed !== undefined && !isFiniteNonNegativeNumber(value.failed)) {
    pushError(errors, `${path}.failed`, "invalid_number", "Expected a finite non-negative number");
  }
  validateOptionalString(value.unit, `${path}.unit`, errors);
  if (value.parts !== undefined) {
    if (!Array.isArray(value.parts)) {
      pushError(errors, `${path}.parts`, "invalid_type", "Expected an array of progress parts");
    } else {
      if (value.parts.length > STATUS_VIEW_LIMITS.maxProgressParts) {
        pushError(
          errors,
          `${path}.parts`,
          "limit_exceeded",
          `Progress parts exceed limit of ${STATUS_VIEW_LIMITS.maxProgressParts}`,
        );
      }
      value.parts.forEach((part, idx) => {
        const pPath = `${path}.parts[${idx}]`;
        if (!isRecord(part)) {
          pushError(errors, pPath, "invalid_type", "Expected a progress part object");
          return;
        }
        validateId(part.id, `${pPath}.id`, errors);
        if (!isNonEmptyString(part.label)) {
          pushError(errors, `${pPath}.label`, "invalid_string", "Expected a non-empty label");
        }
        if (!isFiniteNonNegativeNumber(part.value)) {
          pushError(errors, `${pPath}.value`, "invalid_number", "Expected a finite non-negative number");
        }
        validateTone(part.tone, `${pPath}.tone`, errors);
      });
    }
  }
}

function validateBadge(value, path, errors) {
  if (!isRecord(value)) {
    pushError(errors, path, "invalid_type", "Expected a badge object");
    return;
  }
  if (!isNonEmptyString(value.label)) {
    pushError(errors, `${path}.label`, "invalid_string", "Expected a non-empty badge label");
  }
  validateTone(value.tone, `${path}.tone`, errors);
}

function validateStatus(value, path, errors) {
  if (!isRecord(value)) {
    pushError(errors, path, "invalid_type", "Expected a status object");
    return;
  }
  if (!isNonEmptyString(value.value)) {
    pushError(errors, `${path}.value`, "invalid_string", "Expected a non-empty status value");
  }
  validateOptionalString(value.label, `${path}.label`, errors);
  validateTone(value.tone, `${path}.tone`, errors);
}

function validateCellValue(value, path, errors) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      pushError(errors, path, "invalid_number", "Expected a finite number");
    }
    return;
  }
  if (!isRecord(value)) {
    pushError(errors, path, "invalid_cell", "Unsupported cell value type");
    return;
  }
  switch (value.kind) {
    case "badge":
      if (!isNonEmptyString(value.label)) {
        pushError(errors, `${path}.label`, "invalid_string", "Expected a non-empty badge label");
      }
      validateTone(value.tone, `${path}.tone`, errors);
      return;
    case "status":
      if (!isNonEmptyString(value.value)) {
        pushError(errors, `${path}.value`, "invalid_string", "Expected a non-empty status value");
      }
      validateOptionalString(value.label, `${path}.label`, errors);
      validateTone(value.tone, `${path}.tone`, errors);
      return;
    case "progress":
      validateProgress(value.progress, `${path}.progress`, errors);
      return;
    case "link":
      if (!isNonEmptyString(value.label)) {
        pushError(errors, `${path}.label`, "invalid_string", "Expected a non-empty link label");
      }
      if (!isSafeStatusViewHttpUrl(value.href)) {
        pushError(errors, `${path}.href`, "invalid_url", "Link href must be a valid http: or https: URL");
      }
      return;
    case "time":
      if (!isNonEmptyString(value.at)) {
        pushError(errors, `${path}.at`, "invalid_string", "Expected a non-empty ISO timestamp");
      }
      validateOptionalString(value.label, `${path}.label`, errors);
      return;
    default:
      pushError(errors, `${path}.kind`, "invalid_cell_kind", `Unsupported cell kind "${String(value.kind)}"`);
  }
}

function validateQuery(value, path, errors) {
  if (!isRecord(value)) {
    pushError(errors, path, "invalid_type", "Expected a query object");
    return;
  }
  for (const field of ["projects", "issue_ids", "labels", "statuses"]) {
    const list = value[field];
    if (list !== undefined) {
      if (!Array.isArray(list)) {
        pushError(errors, `${path}.${field}`, "invalid_type", `Expected an array for ${field}`);
      } else {
        if (list.length > STATUS_VIEW_LIMITS.maxQueryListItems) {
          pushError(
            errors,
            `${path}.${field}`,
            "limit_exceeded",
            `${field} exceeds limit of ${STATUS_VIEW_LIMITS.maxQueryListItems}`,
          );
        }
        list.forEach((entry, idx) => {
          if (!isNonEmptyString(entry)) {
            pushError(errors, `${path}.${field}[${idx}]`, "invalid_string", "Expected a non-empty string");
          }
        });
      }
    }
  }
  validateOptionalString(value.text, `${path}.text`, errors);
  validateOptionalString(value.generated_at, `${path}.generated_at`, errors);
  if (value.include_children !== undefined && typeof value.include_children !== "boolean") {
    pushError(errors, `${path}.include_children`, "invalid_type", "Expected a boolean");
  }
  if (value.truncated !== undefined && typeof value.truncated !== "boolean") {
    pushError(errors, `${path}.truncated`, "invalid_type", "Expected a boolean");
  }
  if (value.total_matching !== undefined && !isFiniteNonNegativeInt(value.total_matching)) {
    pushError(errors, `${path}.total_matching`, "invalid_number", "Expected a finite non-negative integer");
  }
}

function validateMetric(value, path, errors) {
  if (!isRecord(value)) {
    pushError(errors, path, "invalid_type", "Expected a metric object");
    return;
  }
  validateId(value.id, `${path}.id`, errors);
  if (!isNonEmptyString(value.label)) {
    pushError(errors, `${path}.label`, "invalid_string", "Expected a non-empty metric label");
  }
  if (typeof value.value === "number") {
    if (!Number.isFinite(value.value)) {
      pushError(errors, `${path}.value`, "invalid_number", "Expected a finite number");
    }
  } else if (typeof value.value !== "string") {
    pushError(errors, `${path}.value`, "invalid_type", "Expected a string or finite number");
  }
  validateOptionalString(value.unit, `${path}.unit`, errors);
  validateTone(value.tone, `${path}.tone`, errors);
  validateOptionalString(value.delta, `${path}.delta`, errors);
}

function validateTableSection(section, path, errors) {
  if (!Array.isArray(section.columns)) {
    pushError(errors, `${path}.columns`, "invalid_type", "Expected an array of columns");
  } else {
    if (section.columns.length > STATUS_VIEW_LIMITS.maxTableColumns) {
      pushError(
        errors,
        `${path}.columns`,
        "limit_exceeded",
        `Table columns exceed limit of ${STATUS_VIEW_LIMITS.maxTableColumns}`,
      );
    }
    section.columns.forEach((col, idx) => {
      const cPath = `${path}.columns[${idx}]`;
      if (!isRecord(col)) {
        pushError(errors, cPath, "invalid_type", "Expected a column object");
        return;
      }
      validateId(col.id, `${cPath}.id`, errors);
      if (!isNonEmptyString(col.label)) {
        pushError(errors, `${cPath}.label`, "invalid_string", "Expected a non-empty column label");
      }
      if (col.align !== undefined && col.align !== "start" && col.align !== "end") {
        pushError(errors, `${cPath}.align`, "invalid_align", 'Column align must be "start" or "end"');
      }
      if (col.sortable !== undefined && typeof col.sortable !== "boolean") {
        pushError(errors, `${cPath}.sortable`, "invalid_type", "Expected a boolean");
      }
    });
  }

  if (!Array.isArray(section.rows)) {
    pushError(errors, `${path}.rows`, "invalid_type", "Expected an array of rows");
  } else {
    if (section.rows.length > STATUS_VIEW_LIMITS.maxTableRows) {
      pushError(
        errors,
        `${path}.rows`,
        "limit_exceeded",
        `Table rows exceed limit of ${STATUS_VIEW_LIMITS.maxTableRows}`,
      );
    }
    section.rows.forEach((row, idx) => {
      const rPath = `${path}.rows[${idx}]`;
      if (!isRecord(row)) {
        pushError(errors, rPath, "invalid_type", "Expected a row object");
        return;
      }
      validateId(row.id, `${rPath}.id`, errors);
      validateOptionalHttpUrl(row.href, `${rPath}.href`, errors);
      validateOptionalString(row.thread_link, `${rPath}.thread_link`, errors);
      validateOptionalString(row.action_ref, `${rPath}.action_ref`, errors);
      validateOptionalHttpUrl(row.icon_url, `${rPath}.icon_url`, errors);
      validateTone(row.tone, `${rPath}.tone`, errors);
      if (!isRecord(row.cells)) {
        pushError(errors, `${rPath}.cells`, "invalid_type", "Expected a cells record");
      } else {
        for (const [key, cellVal] of Object.entries(row.cells)) {
          if (!isSafeKey(key)) {
            pushError(errors, `${rPath}.cells.${key}`, "unsafe_key", `Unsafe cell key "${key}"`);
            continue;
          }
          validateCellValue(cellVal, `${rPath}.cells.${key}`, errors);
        }
      }
    });
  }

  if (section.sort !== undefined) {
    if (!isRecord(section.sort)) {
      pushError(errors, `${path}.sort`, "invalid_type", "Expected a sort object");
    } else {
      validateId(section.sort.column, `${path}.sort.column`, errors);
      if (section.sort.direction !== "asc" && section.sort.direction !== "desc") {
        pushError(errors, `${path}.sort.direction`, "invalid_direction", 'Sort direction must be "asc" or "desc"');
      }
    }
  }
  validateOptionalString(section.empty_label, `${path}.empty_label`, errors);
}

function validateTreeNodes(nodes, path, depth, counter, errors) {
  if (!Array.isArray(nodes)) {
    pushError(errors, path, "invalid_type", "Expected an array of tree nodes");
    return;
  }
  if (depth > STATUS_VIEW_LIMITS.maxTreeDepth) {
    pushError(errors, path, "limit_exceeded", `Tree depth exceeds limit of ${STATUS_VIEW_LIMITS.maxTreeDepth}`);
    return;
  }
  for (let i = 0; i < nodes.length; i += 1) {
    counter.count += 1;
    if (counter.count > STATUS_VIEW_LIMITS.maxTreeNodes) {
      pushError(errors, `${path}[${i}]`, "limit_exceeded", `Tree nodes exceed limit of ${STATUS_VIEW_LIMITS.maxTreeNodes}`);
      return;
    }
    const nPath = `${path}[${i}]`;
    const node = nodes[i];
    if (!isRecord(node)) {
      pushError(errors, nPath, "invalid_type", "Expected a tree node object");
      continue;
    }
    validateId(node.id, `${nPath}.id`, errors);
    if (!isNonEmptyString(node.label)) {
      pushError(errors, `${nPath}.label`, "invalid_string", "Expected a non-empty node label");
    }
    validateOptionalString(node.ref, `${nPath}.ref`, errors);
    validateOptionalString(node.subtitle, `${nPath}.subtitle`, errors);
    validateOptionalHttpUrl(node.href, `${nPath}.href`, errors);
    validateOptionalString(node.thread_link, `${nPath}.thread_link`, errors);
    validateOptionalString(node.action_ref, `${nPath}.action_ref`, errors);
    validateOptionalHttpUrl(node.icon_url, `${nPath}.icon_url`, errors);
    if (node.status !== undefined) {
      validateStatus(node.status, `${nPath}.status`, errors);
    }
    if (node.priority !== undefined) {
      if (typeof node.priority === "number") {
        if (!Number.isFinite(node.priority)) {
          pushError(errors, `${nPath}.priority`, "invalid_number", "Expected a finite number");
        }
      } else if (typeof node.priority !== "string") {
        pushError(errors, `${nPath}.priority`, "invalid_type", "Expected a string or number");
      }
    }
    if (node.badges !== undefined) {
      if (!Array.isArray(node.badges)) {
        pushError(errors, `${nPath}.badges`, "invalid_type", "Expected an array of badges");
      } else {
        if (node.badges.length > STATUS_VIEW_LIMITS.maxBadgesPerNode) {
          pushError(
            errors,
            `${nPath}.badges`,
            "limit_exceeded",
            `Node badges exceed limit of ${STATUS_VIEW_LIMITS.maxBadgesPerNode}`,
          );
        }
        node.badges.forEach((badge, bIdx) => {
          validateBadge(badge, `${nPath}.badges[${bIdx}]`, errors);
        });
      }
    }
    if (node.progress !== undefined) {
      validateProgress(node.progress, `${nPath}.progress`, errors);
    }
    validateOptionalString(node.meta, `${nPath}.meta`, errors);
    if (node.expanded !== undefined && typeof node.expanded !== "boolean") {
      pushError(errors, `${nPath}.expanded`, "invalid_type", "Expected a boolean");
    }
    if (node.children !== undefined) {
      validateTreeNodes(node.children, `${nPath}.children`, depth + 1, counter, errors);
    }
  }
}

function validateProgressSection(section, path, errors) {
  if (!Array.isArray(section.items)) {
    pushError(errors, `${path}.items`, "invalid_type", "Expected an array of progress items");
  } else {
    if (section.items.length > STATUS_VIEW_LIMITS.maxProgressItems) {
      pushError(
        errors,
        `${path}.items`,
        "limit_exceeded",
        `Progress items exceed limit of ${STATUS_VIEW_LIMITS.maxProgressItems}`,
      );
    }
    section.items.forEach((item, idx) => {
      const iPath = `${path}.items[${idx}]`;
      if (!isRecord(item)) {
        pushError(errors, iPath, "invalid_type", "Expected a progress item object");
        return;
      }
      validateId(item.id, `${iPath}.id`, errors);
      if (!isNonEmptyString(item.label)) {
        pushError(errors, `${iPath}.label`, "invalid_string", "Expected a non-empty label");
      }
      validateOptionalString(item.subtitle, `${iPath}.subtitle`, errors);
      validateOptionalHttpUrl(item.href, `${iPath}.href`, errors);
      validateOptionalString(item.action_ref, `${iPath}.action_ref`, errors);
      validateTone(item.tone, `${iPath}.tone`, errors);
      validateProgress(item.progress, `${iPath}.progress`, errors);
    });
  }
  validateOptionalString(section.empty_label, `${path}.empty_label`, errors);
}

function validateChartSection(section, path, errors) {
  if (typeof section.chart_type !== "string" || !CHART_TYPE_SET.has(section.chart_type)) {
    pushError(errors, `${path}.chart_type`, "invalid_chart_type", `Invalid chart_type "${String(section.chart_type)}"`);
  }
  validateOptionalString(section.unit, `${path}.unit`, errors);
  if (!Array.isArray(section.series)) {
    pushError(errors, `${path}.series`, "invalid_type", "Expected an array of chart series");
  } else {
    if (section.series.length > STATUS_VIEW_LIMITS.maxChartSeries) {
      pushError(
        errors,
        `${path}.series`,
        "limit_exceeded",
        `Chart series exceed limit of ${STATUS_VIEW_LIMITS.maxChartSeries}`,
      );
    }
    section.series.forEach((s, sIdx) => {
      const sPath = `${path}.series[${sIdx}]`;
      if (!isRecord(s)) {
        pushError(errors, sPath, "invalid_type", "Expected a series object");
        return;
      }
      validateId(s.id, `${sPath}.id`, errors);
      if (!isNonEmptyString(s.label)) {
        pushError(errors, `${sPath}.label`, "invalid_string", "Expected a non-empty series label");
      }
      validateTone(s.tone, `${sPath}.tone`, errors);
      if (!Array.isArray(s.points)) {
        pushError(errors, `${sPath}.points`, "invalid_type", "Expected an array of chart points");
      } else {
        if (s.points.length > STATUS_VIEW_LIMITS.maxChartPoints) {
          pushError(
            errors,
            `${sPath}.points`,
            "limit_exceeded",
            `Chart points exceed limit of ${STATUS_VIEW_LIMITS.maxChartPoints}`,
          );
        }
        s.points.forEach((pt, pIdx) => {
          const pPath = `${sPath}.points[${pIdx}]`;
          if (!isRecord(pt)) {
            pushError(errors, pPath, "invalid_type", "Expected a chart point object");
            return;
          }
          if (pt.id !== undefined) validateId(pt.id, `${pPath}.id`, errors);
          if (!isNonEmptyString(pt.label)) {
            pushError(errors, `${pPath}.label`, "invalid_string", "Expected a non-empty point label");
          }
          if (!isFiniteNonNegativeNumber(pt.value)) {
            pushError(errors, `${pPath}.value`, "invalid_number", "Expected a finite non-negative number");
          }
          validateTone(pt.tone, `${pPath}.tone`, errors);
          validateOptionalHttpUrl(pt.href, `${pPath}.href`, errors);
        });
      }
    });
  }
  validateOptionalString(section.empty_label, `${path}.empty_label`, errors);
}

/**
 * Full structural and security validation for `agent-surfaces.status-view.v1`.
 */
export function validateStatusViewSpecV1(input) {
  const errors = [];
  if (!isRecord(input)) {
    pushError(errors, "$", "invalid_type", "StatusViewSpecV1 must be an object");
    return { ok: false, errors };
  }
  if (input.schema !== STATUS_VIEW_SCHEMA_ID) {
    pushError(errors, "$.schema", "invalid_schema", `Expected schema "${STATUS_VIEW_SCHEMA_ID}"`);
  }
  validateId(input.surface_id, "$.surface_id", errors);
  if (!isNonEmptyString(input.title)) {
    pushError(errors, "$.title", "invalid_string", "Expected a non-empty title");
  }
  validateOptionalString(input.subtitle, "$.subtitle", errors);
  validateOptionalString(input.summary, "$.summary", errors);
  if (input.query !== undefined) {
    validateQuery(input.query, "$.query", errors);
  }
  if (input.metrics !== undefined) {
    if (!Array.isArray(input.metrics)) {
      pushError(errors, "$.metrics", "invalid_type", "Expected an array of metrics");
    } else {
      if (input.metrics.length > STATUS_VIEW_LIMITS.maxMetrics) {
        pushError(
          errors,
          "$.metrics",
          "limit_exceeded",
          `Metrics exceed limit of ${STATUS_VIEW_LIMITS.maxMetrics}`,
        );
      }
      input.metrics.forEach((metric, idx) => validateMetric(metric, `$.metrics[${idx}]`, errors));
    }
  }
  if (!Array.isArray(input.sections)) {
    pushError(errors, "$.sections", "invalid_type", "Expected an array of sections");
  } else {
    if (input.sections.length > STATUS_VIEW_LIMITS.maxSections) {
      pushError(
        errors,
        "$.sections",
        "limit_exceeded",
        `Sections exceed limit of ${STATUS_VIEW_LIMITS.maxSections}`,
      );
    }
    input.sections.forEach((section, idx) => {
      const sPath = `$.sections[${idx}]`;
      if (!isRecord(section)) {
        pushError(errors, sPath, "invalid_type", "Expected a section object");
        return;
      }
      validateId(section.id, `${sPath}.id`, errors);
      validateOptionalString(section.title, `${sPath}.title`, errors);
      validateOptionalString(section.description, `${sPath}.description`, errors);
      switch (section.kind) {
        case "table":
          validateTableSection(section, sPath, errors);
          break;
        case "tree":
          validateTreeNodes(section.nodes, `${sPath}.nodes`, 1, { count: 0 }, errors);
          validateOptionalString(section.empty_label, `${sPath}.empty_label`, errors);
          break;
        case "progress":
          validateProgressSection(section, sPath, errors);
          break;
        case "chart":
          validateChartSection(section, sPath, errors);
          break;
        default:
          pushError(errors, `${sPath}.kind`, "invalid_section_kind", `Unsupported section kind "${String(section.kind)}"`);
      }
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: input };
}

function matchesOuterSurfaceId(outerId, innerId) {
  if (outerId === undefined) return true;
  if (typeof outerId !== "string") return false;
  return trimParityWhitespace(outerId) === trimParityWhitespace(innerId);
}

function matchesEnvelopeSurfaceIds(envelope, innerId) {
  return (
    matchesOuterSurfaceId(envelope.surface_id, innerId) &&
    matchesOuterSurfaceId(envelope.surfaceId, innerId)
  );
}

/**
 * Deterministic extractor for MCP tool outputs, dual-content envelopes,
 * A2UI `dataModelUpdate` (`path: '/statusView'`), AG-UI `CUSTOM` (`agent-surfaces.render`),
 * AG-UI `STATE_SNAPSHOT`, or direct `StatusViewSpecV1` objects.
 * Zero heuristic sniffing.
 */
export function extractStatusViewSpecV1(input) {
  if (input === null || input === undefined) return null;

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    if (!trimmed.includes(STATUS_VIEW_SCHEMA_ID)) return null;
    try {
      return extractStatusViewSpecV1(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }

  // 1. Direct spec or dual-content envelope `{ schema, surface_id?, spec, a2ui?, agui?, fallback? }`
  if (isRecord(input) && input.schema === STATUS_VIEW_SCHEMA_ID) {
    const candidate = isRecord(input.spec) ? input.spec : input;
    const res = validateStatusViewSpecV1(candidate);
    if (!res.ok || !matchesEnvelopeSurfaceIds(input, res.value.surface_id)) return null;
    return res.value;
  }

  // 2. MCP structuredContent wrapper or content[].text JSON mirror
  if (isRecord(input)) {
    if (input.structuredContent !== undefined) {
      const fromStructured = extractStatusViewSpecV1(input.structuredContent);
      if (fromStructured) return fromStructured;
    }
    if (Array.isArray(input.content)) {
      for (const block of input.content) {
        if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
          const fromText = extractStatusViewSpecV1(block.text);
          if (fromText) return fromText;
        }
      }
    }
  }

  // 3. A2UI message array (dataModelUpdate at path '/statusView') or AG-UI event array
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!isRecord(item)) continue;
      const dmu = item.dataModelUpdate;
      if (isRecord(dmu) && isRecord(dmu.contents)) {
        if (dmu.path !== undefined && dmu.path !== "/statusView") continue;
        const contents = dmu.contents;
        if (contents.schema === STATUS_VIEW_SCHEMA_ID) {
          const candidate = isRecord(contents.spec) ? contents.spec : contents;
          const res = validateStatusViewSpecV1(candidate);
          if (
            res.ok &&
            matchesEnvelopeSurfaceIds(dmu, res.value.surface_id) &&
            matchesEnvelopeSurfaceIds(contents, res.value.surface_id)
          ) {
            return res.value;
          }
        }
      }
      const fromEvent = extractStatusViewSpecV1(item);
      if (fromEvent) return fromEvent;
    }
    return null;
  }

  if (!isRecord(input)) return null;

  // 4. AG-UI CUSTOM event (`agent-surfaces.render`)
  if (input.type === "CUSTOM" && input.name === "agent-surfaces.render" && isRecord(input.value)) {
    const val = input.value;
    if (val.schema === STATUS_VIEW_SCHEMA_ID) {
      const candidate = isRecord(val.spec) ? val.spec : val;
      const res = validateStatusViewSpecV1(candidate);
      if (res.ok && matchesEnvelopeSurfaceIds(val, res.value.surface_id)) return res.value;
      return null;
    }
  }

  // 5. AG-UI STATE_SNAPSHOT (`snapshot.surfaces[id]`)
  if (
    input.type === "STATE_SNAPSHOT" &&
    isRecord(input.snapshot) &&
    isRecord(input.snapshot.surfaces)
  ) {
    for (const [surfaceKey, entry] of Object.entries(input.snapshot.surfaces)) {
      if (!isRecord(entry) || entry.schema !== STATUS_VIEW_SCHEMA_ID) continue;
      const candidate = isRecord(entry.spec) ? entry.spec : entry;
      const res = validateStatusViewSpecV1(candidate);
      if (
        res.ok &&
        matchesOuterSurfaceId(surfaceKey, res.value.surface_id) &&
        matchesEnvelopeSurfaceIds(entry, res.value.surface_id)
      ) {
        return res.value;
      }
    }
  }

  return null;
}

function formatProgressCounts(progress) {
  const unit = progress.unit ? ` ${progress.unit}` : "";
  const base = `${progress.done} / ${progress.total}${unit}`;
  if (progress.failed !== undefined && progress.failed > 0) {
    return `${base} (${progress.failed} failed)`;
  }
  return base;
}

function computeProgressPct(progress) {
  if (progress.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((progress.done / progress.total) * 100)));
}

function formatTimeCell(at, label) {
  if (typeof label === "string" && label.trim().length > 0) {
    return { text: label, title: at };
  }
  const parsed = Date.parse(at);
  if (!Number.isNaN(parsed)) {
    try {
      const formatted = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(parsed));
      return { text: formatted, title: at };
    } catch {
      return { text: at, title: at };
    }
  }
  return { text: at, title: at };
}

function compareCellValues(a, b) {
  const norm = (v) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return v;
    if (typeof v === "string") return v.toLowerCase();
    if (typeof v === "boolean") return v ? 1 : 0;
    switch (v.kind) {
      case "badge":
        return String(v.label ?? "").toLowerCase();
      case "status":
        return String(v.label ?? v.value ?? "").toLowerCase();
      case "progress":
        return v.progress && v.progress.total > 0 ? v.progress.done / v.progress.total : 0;
      case "link":
        return String(v.label ?? "").toLowerCase();
      case "time":
        return String(v.at ?? "");
      default:
        return "";
    }
  };
  const na = norm(a);
  const nb = norm(b);
  if (typeof na === "number" && typeof nb === "number") return na - nb;
  return String(na).localeCompare(String(nb));
}

function defaultOpenThread(threadLink) {
  const handler = getHostOpenThreadHandler();
  if (typeof handler !== "function") {
    return { ok: false, error: "open_thread handler is not available" };
  }
  if (typeof threadLink !== "string") {
    return { ok: false, error: "thread_link must be a string" };
  }
  const trimmed = threadLink.trim();
  if (trimmed.toLowerCase().startsWith("t3-thread://")) {
    const parsed = parseT3ThreadHref(trimmed);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return handler({
      environmentId: parsed.environmentId,
      threadId: parsed.threadId,
      href: trimmed,
    });
  }
  return handler({ threadLink: trimmed, href: trimmed });
}

function renderProgressDom(doc, progress, tone) {
  const wrap = doc.createElement("div");
  wrap.className = "t3-sv-progress";

  const track = doc.createElement("div");
  track.className = "t3-sv-progress-track";
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", String(progress.total));
  track.setAttribute("aria-valuenow", String(progress.done));
  track.setAttribute("aria-label", formatProgressCounts(progress));

  if (Array.isArray(progress.parts) && progress.parts.length > 0) {
    const sum = progress.parts.reduce((acc, p) => acc + p.value, 0);
    const denom = Math.max(progress.total, sum, 1);
    for (const part of progress.parts) {
      if (part.value <= 0) continue;
      const seg = doc.createElement("div");
      seg.className = "t3-sv-progress-fill";
      seg.style.width = `${Math.min(100, (part.value / denom) * 100)}%`;
      seg.style.background = getToneCssVar(safeTone(part.tone));
      seg.title = `${part.label}: ${part.value}`;
      track.appendChild(seg);
    }
  } else {
    const fill = doc.createElement("div");
    fill.className = "t3-sv-progress-fill";
    fill.style.width = `${computeProgressPct(progress)}%`;
    fill.style.background = getToneCssVar(safeTone(tone ?? "progress"));
    track.appendChild(fill);
  }

  const label = doc.createElement("span");
  label.className = "t3-sv-progress-text";
  label.textContent = formatProgressCounts(progress);

  wrap.appendChild(track);
  wrap.appendChild(label);
  return wrap;
}

function renderStatusPillDom(doc, value, label, tone) {
  const resolvedTone = safeTone(tone);
  const span = doc.createElement("span");
  span.className = "t3-sv-status";
  span.setAttribute("data-tone", resolvedTone);
  const dot = doc.createElement("span");
  dot.className = "t3-sv-status-dot";
  dot.style.background = getToneCssVar(resolvedTone);
  dot.setAttribute("aria-hidden", "true");
  const text = doc.createElement("span");
  text.textContent = typeof label === "string" && label.trim().length > 0 ? label : value;
  span.appendChild(dot);
  span.appendChild(text);
  return span;
}

function renderBadgeDom(doc, label, tone) {
  const span = doc.createElement("span");
  span.className = "t3-sv-badge";
  span.setAttribute("data-tone", safeTone(tone));
  span.textContent = label;
  return span;
}

/**
 * Create a native T3 DOM renderer controller for `StatusViewSpecV1`.
 * Strict security:
 * - Zero `innerHTML` with untrusted content.
 * - `href` and `icon_url` strictly require `http:`/`https:`.
 * - `<a>` uses `rel="noopener noreferrer"` and `target="_blank"`.
 * - `<img>` uses `referrerpolicy="no-referrer"`.
 * - `thread_link` and `action_ref` render as `<button type="button">` routed through host callbacks.
 */
export function createStatusViewRenderer(initialOptions = {}) {
  let options = { ...initialOptions };
  const doc = options.document ?? globalThis.document;
  const root = doc.createElement("div");
  root.className = "t3-status-view";
  root.setAttribute("data-t3-surface-schema", STATUS_VIEW_SCHEMA_ID);
  if (options.theme) {
    root.setAttribute("data-t3-sv-theme", options.theme);
  }

  let currentSpec = null;
  let lastSurfaceId = null;
  let renderAbort = null;
  const sortState = new Map();
  const expandedState = new Map();

  function listen(target, type, handler) {
    if (renderAbort && typeof AbortController === "function") {
      target.addEventListener(type, handler, { signal: renderAbort.signal });
    } else {
      target.addEventListener(type, handler);
    }
  }

  function buildContext(sectionId, itemId) {
    return {
      ...(sectionId !== undefined ? { sectionId } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
    };
  }

  function emitLink(href, sectionId, itemId) {
    if (!isSafeStatusViewHttpUrl(href)) return;
    const ctx = buildContext(sectionId, itemId);
    if (typeof options.onOpenLink === "function") {
      options.onOpenLink(href, ctx);
    } else if (typeof options.onAction === "function") {
      options.onAction({ kind: "open_link", href, ...ctx });
    }
  }

  function emitThread(threadLink, sectionId, itemId) {
    const ctx = buildContext(sectionId, itemId);
    if (typeof options.onOpenThread === "function") {
      options.onOpenThread(threadLink, ctx);
      return;
    }
    if (typeof options.onAction === "function") {
      options.onAction({ kind: "open_thread", threadLink, ...ctx });
      return;
    }
    defaultOpenThread(threadLink);
  }

  function emitActionRef(actionRef, sectionId, itemId) {
    const ctx = buildContext(sectionId, itemId);
    options.onAction?.({ kind: "action_ref", actionRef, ...ctx });
  }

  function canHandleActionRef(actionRef) {
    if (typeof actionRef !== "string" || !actionRef.trim()) return false;
    if (typeof options.canHandleAction === "function") {
      return Boolean(options.canHandleAction({ kind: "action_ref", actionRef: actionRef.trim() }));
    }
    return typeof options.onAction === "function";
  }

  function canHandleThreadLink(threadLink) {
    if (typeof threadLink !== "string" || !threadLink.trim()) return false;
    if (typeof options.canHandleAction === "function") {
      return Boolean(options.canHandleAction({ kind: "open_thread", threadLink: threadLink.trim() }));
    }
    return true;
  }

  function createSafeLink(label, href, sectionId, itemId) {
    if (!isSafeStatusViewHttpUrl(href)) {
      const span = doc.createElement("span");
      span.textContent = label;
      return span;
    }
    const a = doc.createElement("a");
    a.className = "t3-sv-link";
    a.setAttribute("href", href);
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
    a.textContent = label;
    if (typeof options.onOpenLink === "function" || typeof options.onAction === "function") {
      listen(a, "click", (ev) => {
        ev.preventDefault();
        emitLink(href, sectionId, itemId);
      });
    }
    return a;
  }

  function createSafeIcon(iconUrl) {
    if (!iconUrl || !isSafeStatusViewHttpUrl(iconUrl)) return null;
    const img = doc.createElement("img");
    img.className = "t3-sv-icon";
    img.setAttribute("alt", "");
    img.setAttribute("aria-hidden", "true");
    img.setAttribute("referrerpolicy", "no-referrer");
    img.setAttribute("src", iconUrl);
    return img;
  }

  function createHostActionButton(label, kind, value, sectionId, itemId) {
    if (kind === "action" && !canHandleActionRef(value)) {
      return null;
    }
    if (kind === "thread" && !canHandleThreadLink(value)) {
      return null;
    }
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "t3-sv-action-btn";
    btn.setAttribute(kind === "thread" ? "data-thread-link" : "data-action-ref", value);
    btn.textContent = label;
    listen(btn, "click", () => {
      if (kind === "thread") {
        emitThread(value, sectionId, itemId);
      } else {
        emitActionRef(value, sectionId, itemId);
      }
    });
    return btn;
  }

  function renderTableSection(section) {
    const el = doc.createElement("section");
    el.className = "t3-sv-section";
    el.setAttribute("data-section-id", section.id);
    el.setAttribute("data-section-kind", "table");

    if (section.title) {
      const h = doc.createElement("h3");
      h.className = "t3-sv-section-title";
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement("p");
      p.className = "t3-sv-section-desc";
      p.textContent = section.description;
      el.appendChild(p);
    }
    if (section.rows.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "t3-sv-empty";
      empty.textContent = section.empty_label ?? "No rows match the current filter.";
      el.appendChild(empty);
      return el;
    }

    const activeSort = sortState.get(section.id) ?? section.sort;
    const sortedRows = activeSort
      ? [...section.rows].sort((r1, r2) => {
          const cmp = compareCellValues(r1.cells[activeSort.column], r2.cells[activeSort.column]);
          return activeSort.direction === "desc" ? -cmp : cmp;
        })
      : section.rows;

    const wrap = doc.createElement("div");
    wrap.className = "t3-sv-table-wrap";
    const table = doc.createElement("table");
    table.className = "t3-sv-table";

    const thead = doc.createElement("thead");
    const headRow = doc.createElement("tr");
    for (const col of section.columns) {
      const th = doc.createElement("th");
      th.setAttribute("scope", "col");
      if (col.align) th.setAttribute("data-align", col.align);
      if (col.sortable) {
        const isSorted = activeSort?.column === col.id;
        th.setAttribute(
          "aria-sort",
          isSorted ? (activeSort.direction === "asc" ? "ascending" : "descending") : "none",
        );
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "t3-sv-sort-btn";
        btn.setAttribute("data-focus-key", `sort:${section.id}:${col.id}`);
        const arrow = isSorted ? (activeSort.direction === "asc" ? " ▲" : " ▼") : "";
        btn.textContent = `${col.label}${arrow}`;
        listen(btn, "click", () => {
          const nextDir = isSorted && activeSort.direction === "asc" ? "desc" : "asc";
          sortState.set(section.id, { column: col.id, direction: nextDir });
          render();
        });
        th.appendChild(btn);
      } else {
        th.textContent = col.label;
      }
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = doc.createElement("tbody");
    for (const row of sortedRows) {
      const tr = doc.createElement("tr");
      tr.setAttribute("data-row-id", row.id);
      if (row.tone) tr.setAttribute("data-tone", safeTone(row.tone));

      section.columns.forEach((col, colIdx) => {
        const td = doc.createElement("td");
        if (col.align) td.setAttribute("data-align", col.align);
        const val = row.cells[col.id];

        if (colIdx === 0) {
          const icon = createSafeIcon(row.icon_url);
          if (icon) {
            td.appendChild(icon);
            td.appendChild(doc.createTextNode(" "));
          }
        }

        if (val === null || val === undefined) {
          td.appendChild(doc.createTextNode("—"));
        } else if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
          if (colIdx === 0 && row.href && isSafeStatusViewHttpUrl(row.href)) {
            td.appendChild(createSafeLink(String(val), row.href, section.id, row.id));
          } else {
            td.appendChild(doc.createTextNode(String(val)));
          }
        } else {
          switch (val.kind) {
            case "badge":
              td.appendChild(renderBadgeDom(doc, val.label, val.tone));
              break;
            case "status":
              td.appendChild(renderStatusPillDom(doc, val.value, val.label, val.tone));
              break;
            case "progress":
              td.appendChild(renderProgressDom(doc, val.progress, row.tone));
              break;
            case "link":
              td.appendChild(createSafeLink(val.label, val.href, section.id, row.id));
              break;
            case "time": {
              const formatted = formatTimeCell(val.at, val.label);
              const timeEl = doc.createElement("time");
              timeEl.setAttribute("datetime", val.at);
              timeEl.setAttribute("title", formatted.title);
              timeEl.textContent = formatted.text;
              td.appendChild(timeEl);
              break;
            }
          }
        }

        if (colIdx === 0 && row.thread_link) {
          const btn = createHostActionButton("Thread", "thread", row.thread_link, section.id, row.id);
          if (btn) {
            td.appendChild(doc.createTextNode(" "));
            td.appendChild(btn);
          }
        } else if (colIdx === 0 && row.action_ref) {
          const btn = createHostActionButton("Open", "action", row.action_ref, section.id, row.id);
          if (btn) {
            td.appendChild(doc.createTextNode(" "));
            td.appendChild(btn);
          }
        }

        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    wrap.appendChild(table);
    el.appendChild(wrap);
    return el;
  }

  function renderTreeNodesDom(sectionId, nodes, depth) {
    const ul = doc.createElement("ul");
    ul.className = depth === 0 ? "t3-sv-tree" : "t3-sv-tree-children";
    ul.setAttribute("role", depth === 0 ? "tree" : "group");

    for (const node of nodes) {
      const li = doc.createElement("li");
      li.setAttribute("role", "treeitem");
      li.setAttribute("data-node-id", node.id);

      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const stateKey = `${sectionId}:${node.id}`;
      const isExpanded = expandedState.has(stateKey)
        ? expandedState.get(stateKey)
        : (node.expanded ?? true);

      if (hasChildren) {
        li.setAttribute("aria-expanded", String(isExpanded));
      }

      const row = doc.createElement("div");
      row.className = "t3-sv-tree-row";

      if (hasChildren) {
        const toggle = doc.createElement("button");
        toggle.type = "button";
        toggle.className = "t3-sv-tree-toggle";
        toggle.setAttribute("data-focus-key", `tree-toggle:${sectionId}:${node.id}`);
        toggle.setAttribute("aria-label", isExpanded ? `Collapse ${node.label}` : `Expand ${node.label}`);
        toggle.textContent = isExpanded ? "▾" : "▸";
        listen(toggle, "click", () => {
          expandedState.set(stateKey, !isExpanded);
          render();
        });
        row.appendChild(toggle);
      }

      const icon = createSafeIcon(node.icon_url);
      if (icon) row.appendChild(icon);

      if (node.ref) {
        const refEl = doc.createElement("span");
        refEl.className = "t3-sv-tree-ref";
        refEl.textContent = node.ref;
        row.appendChild(refEl);
      }

      if (node.href && isSafeStatusViewHttpUrl(node.href)) {
        const link = createSafeLink(node.label, node.href, sectionId, node.id);
        link.className = `${link.className} t3-sv-tree-label`;
        row.appendChild(link);
      } else {
        const label = doc.createElement("span");
        label.className = "t3-sv-tree-label";
        label.textContent = node.label;
        row.appendChild(label);
      }

      if (node.status) {
        row.appendChild(renderStatusPillDom(doc, node.status.value, node.status.label, node.status.tone));
      }
      if (node.priority !== undefined) {
        row.appendChild(renderBadgeDom(doc, String(node.priority), "neutral"));
      }
      if (Array.isArray(node.badges)) {
        for (const badge of node.badges) {
          row.appendChild(renderBadgeDom(doc, badge.label, badge.tone));
        }
      }
      if (node.thread_link) {
        const btn = createHostActionButton("Thread", "thread", node.thread_link, sectionId, node.id);
        if (btn) row.appendChild(btn);
      } else if (node.action_ref) {
        const btn = createHostActionButton("Open", "action", node.action_ref, sectionId, node.id);
        if (btn) row.appendChild(btn);
      }
      if (node.progress) {
        row.appendChild(renderProgressDom(doc, node.progress, node.status?.tone));
      }
      if (node.meta) {
        const meta = doc.createElement("span");
        meta.className = "t3-sv-tree-meta";
        meta.textContent = node.meta;
        row.appendChild(meta);
      }

      li.appendChild(row);
      if (hasChildren && isExpanded) {
        li.appendChild(renderTreeNodesDom(sectionId, node.children, depth + 1));
      }
      ul.appendChild(li);
    }

    return ul;
  }

  function renderTreeSection(section) {
    const el = doc.createElement("section");
    el.className = "t3-sv-section";
    el.setAttribute("data-section-id", section.id);
    el.setAttribute("data-section-kind", "tree");

    if (section.title) {
      const h = doc.createElement("h3");
      h.className = "t3-sv-section-title";
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement("p");
      p.className = "t3-sv-section-desc";
      p.textContent = section.description;
      el.appendChild(p);
    }
    if (section.nodes.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "t3-sv-empty";
      empty.textContent = section.empty_label ?? "No items to display.";
      el.appendChild(empty);
      return el;
    }
    el.appendChild(renderTreeNodesDom(section.id, section.nodes, 0));
    return el;
  }

  function renderProgressSection(section) {
    const el = doc.createElement("section");
    el.className = "t3-sv-section";
    el.setAttribute("data-section-id", section.id);
    el.setAttribute("data-section-kind", "progress");

    if (section.title) {
      const h = doc.createElement("h3");
      h.className = "t3-sv-section-title";
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement("p");
      p.className = "t3-sv-section-desc";
      p.textContent = section.description;
      el.appendChild(p);
    }
    if (section.items.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "t3-sv-empty";
      empty.textContent = section.empty_label ?? "No progress items.";
      el.appendChild(empty);
      return el;
    }

    const list = doc.createElement("div");
    list.className = "t3-sv-progress-list";
    for (const item of section.items) {
      const card = doc.createElement("div");
      card.className = "t3-sv-progress-item";
      card.setAttribute("data-item-id", item.id);

      const row = doc.createElement("div");
      row.className = "t3-sv-progress-row";
      if (item.href && isSafeStatusViewHttpUrl(item.href)) {
        row.appendChild(createSafeLink(item.label, item.href, section.id, item.id));
      } else {
        const lbl = doc.createElement("strong");
        lbl.textContent = item.label;
        row.appendChild(lbl);
      }
      if (item.subtitle) {
        const sub = doc.createElement("span");
        sub.className = "t3-sv-section-desc";
        sub.textContent = item.subtitle;
        row.appendChild(sub);
      }
      if (item.action_ref) {
        const btn = createHostActionButton("Open", "action", item.action_ref, section.id, item.id);
        if (btn) row.appendChild(btn);
      }
      card.appendChild(row);
      card.appendChild(renderProgressDom(doc, item.progress, item.tone));
      list.appendChild(card);
    }
    el.appendChild(list);
    return el;
  }

  function renderChartSection(section) {
    const el = doc.createElement("section");
    el.className = "t3-sv-section";
    el.setAttribute("data-section-id", section.id);
    el.setAttribute("data-section-kind", "chart");
    el.setAttribute("data-chart-type", section.chart_type);

    if (section.title) {
      const h = doc.createElement("h3");
      h.className = "t3-sv-section-title";
      h.textContent = section.title;
      el.appendChild(h);
    }
    if (section.description) {
      const p = doc.createElement("p");
      p.className = "t3-sv-section-desc";
      p.textContent = section.description;
      el.appendChild(p);
    }

    const allPoints = section.series.flatMap((s) => s.points);
    if (allPoints.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "t3-sv-empty";
      empty.textContent = section.empty_label ?? "No chart data.";
      el.appendChild(empty);
      return el;
    }

    const chartWrap = doc.createElement("div");
    chartWrap.className = "t3-sv-chart";
    const unitSuffix = section.unit ? ` ${section.unit}` : "";

    if (section.chart_type === "donut") {
      const slices = [];
      for (const series of section.series) {
        const seriesTone = series?.tone;
        for (const pt of series?.points ?? []) {
          slices.push({
            label:
              section.series.length > 1 && series?.label
                ? `${series.label} · ${pt.label}`
                : pt.label,
            value: pt.value,
            tone: pt.tone ?? seriesTone,
          });
        }
      }
      const total = slices.reduce((acc, s) => acc + s.value, 0);
      const wrap = doc.createElement("div");
      wrap.className = "t3-sv-chart-donut-wrap";

      const svg = doc.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 120 120");
      svg.setAttribute("width", "120");
      svg.setAttribute("height", "120");
      svg.setAttribute("class", "t3-sv-chart-svg");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", section.title ?? "Status distribution chart");

      const r = 44;
      const circumference = 2 * Math.PI * r;
      let offset = 0;

      if (total > 0) {
        for (const slice of slices) {
          if (slice.value <= 0) continue;
          const frac = slice.value / total;
          const dash = frac * circumference;
          const circle = doc.createElementNS(SVG_NS, "circle");
          circle.setAttribute("cx", "60");
          circle.setAttribute("cy", "60");
          circle.setAttribute("r", String(r));
          circle.setAttribute("fill", "none");
          circle.setAttribute("stroke", getToneCssVar(safeTone(slice.tone)));
          circle.setAttribute("stroke-width", "16");
          circle.setAttribute("stroke-dasharray", `${dash} ${circumference - dash}`);
          circle.setAttribute("stroke-dashoffset", String(-offset));
          circle.setAttribute("transform", "rotate(-90 60 60)");
          svg.appendChild(circle);
          offset += dash;
        }
      }

      const centerText = doc.createElementNS(SVG_NS, "text");
      centerText.setAttribute("x", "60");
      centerText.setAttribute("y", "64");
      centerText.setAttribute("text-anchor", "middle");
      centerText.setAttribute("fill", "currentColor");
      centerText.setAttribute("font-size", "16");
      centerText.setAttribute("font-weight", "600");
      centerText.textContent = String(total);
      svg.appendChild(centerText);

      const legend = doc.createElement("div");
      legend.className = "t3-sv-chart-legend";
      for (const slice of slices) {
        const item = doc.createElement("div");
        item.className = "t3-sv-chart-legend-item";
        const dot = doc.createElement("span");
        dot.className = "t3-sv-status-dot";
        dot.style.background = getToneCssVar(safeTone(slice.tone));
        dot.setAttribute("aria-hidden", "true");
        const txt = doc.createElement("span");
        txt.textContent = `${slice.label}: ${slice.value}${unitSuffix}`;
        item.appendChild(dot);
        item.appendChild(txt);
        legend.appendChild(item);
      }

      wrap.appendChild(svg);
      wrap.appendChild(legend);
      chartWrap.appendChild(wrap);
    } else if (section.chart_type === "line" || section.chart_type === "sparkline") {
      const w = 320;
      const h = section.chart_type === "sparkline" ? 56 : 120;
      const pad = 10;
      const maxVal = Math.max(...allPoints.map((p) => p.value), 1);

      const svg = doc.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      svg.setAttribute("class", "t3-sv-chart-svg");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", section.title ?? "Trend chart");

      for (const series of section.series) {
        if (series.points.length === 0) continue;
        const stepX = series.points.length > 1 ? (w - pad * 2) / (series.points.length - 1) : 0;
        const coords = series.points.map((pt, idx) => {
          const x = pad + idx * stepX;
          const y = h - pad - (pt.value / maxVal) * (h - pad * 2);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        const poly = doc.createElementNS(SVG_NS, "polyline");
        poly.setAttribute("fill", "none");
        poly.setAttribute("stroke", getToneCssVar(safeTone(series.tone ?? "info")));
        poly.setAttribute("stroke-width", "2");
        poly.setAttribute("points", coords.join(" "));
        svg.appendChild(poly);
      }
      chartWrap.appendChild(svg);
    } else if (section.chart_type === "stacked_bar") {
      const bars = doc.createElement("div");
      bars.className = "t3-sv-chart-bars";
      for (const series of section.series) {
        const sum = Math.max(series.points.reduce((acc, p) => acc + p.value, 0), 1);
        const row = doc.createElement("div");
        row.className = "t3-sv-chart-bar-row";
        const lbl = doc.createElement("span");
        lbl.className = "t3-sv-chart-bar-label";
        lbl.textContent = series.label;
        const track = doc.createElement("div");
        track.className = "t3-sv-chart-bar-track";
        for (const pt of series.points) {
          if (pt.value <= 0) continue;
          const seg = doc.createElement("div");
          seg.className = "t3-sv-progress-fill";
          seg.style.width = `${(pt.value / sum) * 100}%`;
          seg.style.background = getToneCssVar(safeTone(pt.tone ?? series.tone));
          seg.title = `${pt.label}: ${pt.value}${unitSuffix}`;
          track.appendChild(seg);
        }
        const totalEl = doc.createElement("span");
        totalEl.className = "t3-sv-progress-text";
        totalEl.textContent = `${series.points.reduce((acc, p) => acc + p.value, 0)}${unitSuffix}`;
        row.appendChild(lbl);
        row.appendChild(track);
        row.appendChild(totalEl);
        bars.appendChild(row);
      }
      chartWrap.appendChild(bars);
    } else {
      const maxVal = Math.max(...allPoints.map((p) => p.value), 1);
      const bars = doc.createElement("div");
      bars.className = "t3-sv-chart-bars";
      for (const series of section.series) {
        for (const pt of series.points) {
          const row = doc.createElement("div");
          row.className = "t3-sv-chart-bar-row";
          const lbl = doc.createElement("span");
          lbl.className = "t3-sv-chart-bar-label";
          lbl.textContent = pt.label;
          const track = doc.createElement("div");
          track.className = "t3-sv-chart-bar-track";
          const fill = doc.createElement("div");
          fill.className = "t3-sv-progress-fill";
          fill.style.width = `${(pt.value / maxVal) * 100}%`;
          fill.style.background = getToneCssVar(safeTone(pt.tone ?? series.tone ?? "info"));
          track.appendChild(fill);
          const val = doc.createElement("span");
          val.className = "t3-sv-progress-text";
          val.textContent = `${pt.value}${unitSuffix}`;
          row.appendChild(lbl);
          row.appendChild(track);
          row.appendChild(val);
          bars.appendChild(row);
        }
      }
      chartWrap.appendChild(bars);
    }

    el.appendChild(chartWrap);
    return el;
  }

  function render() {
    const activeEl = doc.activeElement;
    const focusKey =
      activeEl &&
      typeof activeEl.getAttribute === "function" &&
      (typeof root.contains === "function" ? root.contains(activeEl) : true)
        ? activeEl.getAttribute("data-focus-key")
        : null;

    renderAbort?.abort();
    renderAbort = typeof AbortController === "function" ? new AbortController() : null;

    while (root.firstChild) {
      root.removeChild(root.firstChild);
    }
    if (!currentSpec) {
      root.removeAttribute("data-t3-surface-id");
      return;
    }

    root.setAttribute("data-t3-surface-id", currentSpec.surface_id);

    const header = doc.createElement("header");
    header.className = "t3-sv-header";
    const title = doc.createElement("h2");
    title.className = "t3-sv-title";
    title.textContent = currentSpec.title;
    header.appendChild(title);

    if (currentSpec.subtitle) {
      const sub = doc.createElement("p");
      sub.className = "t3-sv-subtitle";
      sub.textContent = currentSpec.subtitle;
      header.appendChild(sub);
    }
    if (currentSpec.summary) {
      const sum = doc.createElement("p");
      sum.className = "t3-sv-summary";
      sum.textContent = currentSpec.summary;
      header.appendChild(sum);
    }
    root.appendChild(header);

    if (currentSpec.query) {
      const qBar = doc.createElement("div");
      qBar.className = "t3-sv-query-bar";
      const addChip = (text, tone) => {
        const chip = doc.createElement("span");
        chip.className = "t3-sv-chip";
        if (tone) chip.setAttribute("data-tone", tone);
        chip.textContent = text;
        qBar.appendChild(chip);
      };
      if (currentSpec.query.projects?.length) {
        addChip(`Projects: ${currentSpec.query.projects.join(", ")}`);
      }
      if (currentSpec.query.labels?.length) {
        addChip(`Labels: ${currentSpec.query.labels.join(", ")}`);
      }
      if (currentSpec.query.statuses?.length) {
        addChip(`Status: ${currentSpec.query.statuses.join(", ")}`);
      }
      if (currentSpec.query.text) {
        addChip(`Search: "${currentSpec.query.text}"`);
      }
      if (currentSpec.query.truncated) {
        const totalTxt =
          currentSpec.query.total_matching !== undefined
            ? ` of ${currentSpec.query.total_matching}`
            : "";
        addChip(`Truncated${totalTxt}`, "warning");
      } else if (currentSpec.query.total_matching !== undefined) {
        addChip(`${currentSpec.query.total_matching} matching`);
      }
      if (qBar.childNodes.length > 0) {
        root.appendChild(qBar);
      }
    }

    if (Array.isArray(currentSpec.metrics) && currentSpec.metrics.length > 0) {
      const grid = doc.createElement("div");
      grid.className = "t3-sv-metrics";
      for (const metric of currentSpec.metrics) {
        const card = doc.createElement("div");
        card.className = "t3-sv-metric";
        card.setAttribute("data-metric-id", metric.id);
        card.setAttribute("data-tone", safeTone(metric.tone));

        const lbl = doc.createElement("span");
        lbl.className = "t3-sv-metric-label";
        lbl.textContent = metric.label;

        const val = doc.createElement("span");
        val.className = "t3-sv-metric-value";
        val.textContent = metric.unit ? `${metric.value} ${metric.unit}` : String(metric.value);

        card.appendChild(lbl);
        card.appendChild(val);

        if (metric.delta) {
          const d = doc.createElement("span");
          d.className = "t3-sv-metric-delta";
          d.textContent = metric.delta;
          card.appendChild(d);
        }
        grid.appendChild(card);
      }
      root.appendChild(grid);
    }

    for (const section of currentSpec.sections) {
      switch (section.kind) {
        case "table":
          root.appendChild(renderTableSection(section));
          break;
        case "tree":
          root.appendChild(renderTreeSection(section));
          break;
        case "progress":
          root.appendChild(renderProgressSection(section));
          break;
        case "chart":
          root.appendChild(renderChartSection(section));
          break;
      }
    }

    if (focusKey && typeof root.querySelectorAll === "function") {
      let target = null;
      for (const el of root.querySelectorAll("[data-focus-key]")) {
        if (el && el.getAttribute?.("data-focus-key") === focusKey) {
          target = el;
          break;
        }
      }
      if (target && typeof target.focus === "function") {
        target.focus();
      }
    }
  }

  function update(spec, nextOptions) {
    if (nextOptions) {
      options = { ...options, ...nextOptions };
      if (options.theme) {
        root.setAttribute("data-t3-sv-theme", options.theme);
      } else {
        root.removeAttribute("data-t3-sv-theme");
      }
    }
    if (!spec) {
      currentSpec = null;
      lastSurfaceId = null;
      sortState.clear();
      expandedState.clear();
      render();
      return;
    }
    const validation = validateStatusViewSpecV1(spec);
    if (!validation.ok) {
      currentSpec = null;
      render();
      return;
    }
    if (lastSurfaceId !== null && lastSurfaceId !== validation.value.surface_id) {
      sortState.clear();
      expandedState.clear();
    }
    lastSurfaceId = validation.value.surface_id;
    currentSpec = validation.value;
    render();
  }

  return {
    element: root,
    update,
    setOptions(next) {
      options = { ...options, ...next };
      if (options.theme) {
        root.setAttribute("data-t3-sv-theme", options.theme);
      } else {
        root.removeAttribute("data-t3-sv-theme");
      }
      render();
    },
    destroy() {
      renderAbort?.abort();
      renderAbort = null;
      currentSpec = null;
      while (root.firstChild) root.removeChild(root.firstChild);
    },
  };
}

const FIBER_OUTPUT_KEYS = [
  "structuredContent",
  "output",
  "result",
  "rawOutput",
  "toolResult",
  "payload",
  "structuredPayload",
  "toolData",
  "tool",
  "part",
  "entry",
  "item",
  "data",
  "content",
  "value",
];

const FIBER_SKIP_KEYS = new Set([
  "input",
  "rawInput",
  "arguments",
  "args",
  "params",
  "parameters",
  "children",
  "_owner",
  "_store",
  "return",
  "child",
  "sibling",
  "alternate",
  "stateNode",
  "ref",
]);

function extractSpecFromNestedObject(rootValue, maxDepth = 4) {
  if (rootValue === null || rootValue === undefined) return null;
  const visited = new Set();
  const queue = [{ value: rootValue, depth: 0 }];
  let inspected = 0;
  const MAX_INSPECTED = 64;

  while (queue.length > 0 && inspected < MAX_INSPECTED) {
    const { value, depth } = queue.shift();
    if (value === null || value === undefined) continue;
    if (typeof value === "string") {
      if (value.includes(STATUS_VIEW_SCHEMA_ID)) {
        const spec = extractStatusViewSpecV1(value);
        if (spec) return spec;
      }
      continue;
    }
    if (typeof value !== "object") continue;
    if (visited.has(value)) continue;
    visited.add(value);
    inspected += 1;

    const direct = extractStatusViewSpecV1(value);
    if (direct) return direct;

    if (depth >= maxDepth) continue;
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, 16);
      for (let i = 0; i < limit; i += 1) {
        const item = value[i];
        if (item !== null && item !== undefined && (typeof item === "object" || typeof item === "string")) {
          queue.push({ value: item, depth: depth + 1 });
        }
      }
      continue;
    }

    for (const k of FIBER_OUTPUT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(value, k) && !FIBER_SKIP_KEYS.has(k)) {
        const nextVal = value[k];
        if (nextVal !== null && nextVal !== undefined && (typeof nextVal === "object" || typeof nextVal === "string")) {
          queue.push({ value: nextVal, depth: depth + 1 });
        }
      }
    }
  }
  return null;
}

const MAX_SECTION_LABEL_LENGTH = 40;
const INPUT_LABEL_RE = /^(input|args|arguments|params|parameters|request)\b/i;
const OUTPUT_LABEL_RE = /^(output|result|response|structured\s*content)\b/i;
const PARAM_KEY_LABEL_RE = /^[a-z][a-z0-9_.-]{0,31}$/i;

function getSectionLabelText(el) {
  if (!el) return "";
  const aria = el.getAttribute?.("aria-label") ?? "";
  if (aria) return aria.trim();
  const attrType =
    el.getAttribute?.("data-tool-section")
    ?? el.getAttribute?.("data-section")
    ?? el.getAttribute?.("data-part")
    ?? el.getAttribute?.("data-testid")
    ?? "";
  if (attrType) return attrType.trim();
  return "";
}

function getPreviousElementSibling(el) {
  if (!el) return null;
  if (el.previousElementSibling) return el.previousElementSibling;
  const parent = el.parentNode;
  if (parent && Array.isArray(parent.childNodes)) {
    const idx = parent.childNodes.indexOf(el);
    for (let i = idx - 1; i >= 0; i -= 1) {
      const candidate = parent.childNodes[i];
      if (candidate && candidate.nodeType === 1) {
        return candidate;
      }
    }
  }
  return null;
}

function isLikelyToolOutputNode(el) {
  if (!el || typeof el !== "object") return false;
  let cur = el;
  let depth = 0;
  while (cur && depth < 6) {
    const label = getSectionLabelText(cur);
    if (label) {
      if (/\b(output|result|response|structured-?content)\b/i.test(label)
        && !/\b(input|args|arguments|params|parameters|raw-?input)\b/i.test(label)) {
        return true;
      }
      if (/\b(input|args|arguments|params|parameters|raw-?input)\b/i.test(label)) {
        return false;
      }
    }
    const cls = typeof cur.className === "string" ? cur.className : "";
    if (/\b(tool-?output|tool-?result)\b/i.test(cls)
      && !/\b(tool-?input|tool-?args|tool-?params)\b/i.test(cls)) {
      return true;
    }
    if (/\b(tool-?input|tool-?args|tool-?params)\b/i.test(cls)) {
      return false;
    }
    const sib = getPreviousElementSibling(cur);
    if (sib) {
      const sibText = (sib.textContent ?? "").trim();
      if (sibText && sibText.length <= MAX_SECTION_LABEL_LENGTH) {
        if (OUTPUT_LABEL_RE.test(sibText)) return true;
        if (INPUT_LABEL_RE.test(sibText)) return false;
      }
    }
    cur = cur.parentNode;
    depth += 1;
  }
  return false;
}

function hasNonOutputParameterLabel(el) {
  if (!el || typeof el !== "object") return false;
  let cur = el;
  let depth = 0;
  while (cur && depth < 4) {
    const sib = getPreviousElementSibling(cur);
    if (sib) {
      const sibText = (sib.textContent ?? "").trim().replace(/:$/, "");
      if (sibText && sibText.length <= MAX_SECTION_LABEL_LENGTH) {
        if (OUTPUT_LABEL_RE.test(sibText)) return false;
        if (INPUT_LABEL_RE.test(sibText) || PARAM_KEY_LABEL_RE.test(sibText)) return true;
      }
    }
    cur = cur.parentNode;
    depth += 1;
  }
  return false;
}

function isLikelyToolInputNode(el) {
  if (!el || typeof el !== "object") return false;
  let cur = el;
  let depth = 0;
  while (cur && depth < 6) {
    const label = getSectionLabelText(cur);
    if (label) {
      if (/\b(input|args|arguments|params|parameters|raw-?input)\b/i.test(label)
        && !/\b(output|result|response)\b/i.test(label)) {
        return true;
      }
      if (/\b(output|result|response)\b/i.test(label)) {
        return false;
      }
    }
    const cls = typeof cur.className === "string" ? cur.className : "";
    if (/\b(tool-?input|tool-?args|tool-?params)\b/i.test(cls)
      && !/\b(tool-?output|tool-?result)\b/i.test(cls)) {
      return true;
    }
    if (/\b(tool-?output|tool-?result)\b/i.test(cls)) {
      return false;
    }
    // Check immediate preceding sibling heading/label inside the same container.
    const sib = getPreviousElementSibling(cur);
    if (sib) {
      const sibText = (sib.textContent ?? "").trim();
      if (sibText && sibText.length <= MAX_SECTION_LABEL_LENGTH) {
        if (INPUT_LABEL_RE.test(sibText)) return true;
        if (OUTPUT_LABEL_RE.test(sibText)) return false;
      }
    }
    cur = cur.parentNode;
    depth += 1;
  }
  return false;
}

function findToolCallScope(el) {
  if (!el || typeof el.closest !== "function") return null;
  for (const sel of [
    "[data-tool-call-id]",
    "[data-tool-call]",
    "[data-work-entry-id]",
    "[data-message-id]",
    "[data-testid='tool-call']",
    "[data-testid='work-entry']",
    ".tool-call",
    "article",
  ]) {
    try {
      const match = el.closest(sel);
      if (match) return match;
    } catch {
      // Ignore unsupported selectors in minimal test stubs.
    }
  }
  return null;
}

function hasMountedSurfaceInScope(scope, surfaceId) {
  if (!scope || typeof scope.querySelectorAll !== "function") return false;
  const mounts = scope.querySelectorAll(`.${MOUNT_CLASS}`);
  if (!mounts) return false;
  for (const m of mounts) {
    if (m && m.getAttribute?.("data-t3-surface-id") === surfaceId) {
      return true;
    }
  }
  return false;
}

const mountedByFiberOwner = new WeakMap();
const STATUS_SELECTORS = ["[data-structured-content]", "[data-t3-status-view]", "pre"];
const STATUS_CANDIDATE = STATUS_SELECTORS.join(", ");

function extractSpecFromElementPayload(el) {
  if (!el) return null;

  // Check explicit data attribute carrying serialized structuredContent/spec.
  const structuredAttr = el.getAttribute?.("data-structured-content")
    ?? el.getAttribute?.("data-t3-status-view");
  if (typeof structuredAttr === "string" && structuredAttr.includes(STATUS_VIEW_SCHEMA_ID)) {
    const spec = extractStatusViewSpecV1(structuredAttr);
    if (spec) return { spec, owner: null, source: "attr" };
  }

  // Fallback to raw textContent (JSON mirror in <pre>/<code>).
  const rawText = el.textContent ?? "";
  if (rawText.includes(STATUS_VIEW_SCHEMA_ID)) {
    const fromText = extractStatusViewSpecV1(rawText);
    if (fromText) return { spec: fromText, owner: null, source: "text" };
  }

  // Check React Fiber props/state on the element (tool result structuredContent alongside plain-text fallback).
  if (typeof el === "object") {
    const visitedFibers = new Set();
    for (const key of Object.keys(el)) {
      if (!key.startsWith("__reactProps$") && !key.startsWith("__reactFiber$")) continue;
      let cur = el[key];
      let depth = 0;
      const isFiber = key.startsWith("__reactFiber$");
      while (cur && typeof cur === "object" && depth < 20) {
        if (visitedFibers.has(cur)) break;
        visitedFibers.add(cur);
        const candidates = isFiber
          ? [cur.memoizedProps, cur.pendingProps]
          : [cur];
        for (const source of candidates) {
          if (!source || typeof source !== "object") continue;
          const spec = extractSpecFromNestedObject(source, 5);
          if (spec) return { spec, owner: cur, source: "fiber" };
        }
        if (isFiber && cur.memoizedState && typeof cur.memoizedState === "object") {
          let hook = cur.memoizedState;
          let hookDepth = 0;
          const visitedHooks = new Set();
          while (hook && typeof hook === "object" && hookDepth < 16 && !visitedHooks.has(hook)) {
            visitedHooks.add(hook);
            if (hook.memoizedState !== undefined && hook.memoizedState !== null) {
              const fromHook = extractSpecFromNestedObject(hook.memoizedState, 5);
              if (fromHook) return { spec: fromHook, owner: cur, source: "fiber" };
            }
            hook = hook.next;
            hookDepth += 1;
          }
        }
        cur = isFiber ? cur.return : null;
        depth += 1;
      }
    }
  }

  return null;
}

function scoreStatusViewCandidate(entry) {
  let score = 0;
  if (entry.source === "attr") score += 400;
  else if (entry.source === "text") score += 300;
  if (entry.isOutput) score += 200;
  if (entry.source === "fiber" && entry.isParamLabeled && !entry.isOutput) score -= 200;
  return score;
}

/**
 * Idempotently scan a DOM root for `<pre><code>` blocks or elements with
 * `structuredContent` (attribute or React props) containing a valid
 * `agent-surfaces.status-view.v1` JSON payload and mount a native status-view
 * card directly before the raw block (wrapping the raw block in a collapsed
 * `<details>` toggle so the underlying JSON/fallback remains accessible).
 */
export function enhanceStatusViewElements(rootNode, options = {}, scopes = [rootNode]) {
  const doc = options.document ?? rootNode?.ownerDocument ?? globalThis.document;
  if (!rootNode || !doc || typeof rootNode.querySelectorAll !== "function") {
    return [];
  }
  const seen = new Set();
  // Keep the original root for cross-scope deduplication. Include a newly
  // inserted <pre> itself, which querySelectorAll on that node would miss.
  for (const selector of STATUS_SELECTORS) {
    for (const scope of scopes) {
      if (!rootNode.contains?.(scope) && rootNode !== scope) continue;
      if (scope !== rootNode && scope.closest?.(selector) === scope) seen.add(scope);
      for (const node of scope.querySelectorAll(selector)) seen.add(node);
    }
  }
  const candidates = [...seen];
  if (scopes.length > 1) {
    // Mutation delivery order need not be DOM order (e.g. prepend).
    candidates.sort((a, b) => {
      const position = a.compareDocumentPosition?.(b);
      return position & 2 ? 1 : position & 4 ? -1 : 0;
    });
  }

  // Extract & rank all eligible candidates BEFORE mounting or deduplicating so
  // parameter/input <pre> blocks (e.g. `projects: [...]`) that share an ancestor
  // tool-call React Fiber never steal the mount from the actual output container.
  const extractedEntries = [];
  for (let order = 0; order < candidates.length; order += 1) {
    const node = candidates[order];
    if (!node || node.getAttribute?.(ENHANCED_ATTR) === "true") continue;
    if (node.closest?.(`.${MOUNT_CLASS}`)) continue;
    if (isLikelyToolInputNode(node)) continue;

    const extracted = extractSpecFromElementPayload(node);
    if (!extracted) continue;
    const { spec, owner, source } = extracted;
    const isOutput = isLikelyToolOutputNode(node);
    const isParamLabeled = source === "fiber" && !isOutput && hasNonOutputParameterLabel(node);

    const scope = findToolCallScope(node);
    extractedEntries.push({
      node,
      spec,
      owner,
      source,
      scope,
      isOutput,
      isParamLabeled,
      order,
      score: scoreStatusViewCandidate({ source, isOutput, isParamLabeled }),
    });
  }

  // Sort highest-priority output containers first; for equal scores (e.g. multiple
  // unlabeled fiber-backed <pre> blocks in one tool call), prefer the later DOM node
  // because tool inputs precede tool outputs.
  extractedEntries.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.order - a.order;
  });

  const mounted = [];

  for (const entry of extractedEntries) {
    const { node, spec, owner, scope } = entry;
    if (!node || node.getAttribute?.(ENHANCED_ATTR) === "true") continue;
    if (node.closest?.(`.${MOUNT_CLASS}`)) continue;

    if (scope && hasMountedSurfaceInScope(scope, spec.surface_id)) {
      node.setAttribute(ENHANCED_ATTR, "true");
      continue;
    }

    if (owner) {
      const ownerMounts = mountedByFiberOwner.get(owner);
      const existingMount = ownerMounts?.get(spec.surface_id);
      if (existingMount && (typeof rootNode.contains !== "function" || rootNode.contains(existingMount))) {
        node.setAttribute(ENHANCED_ATTR, "true");
        continue;
      }
    }

    node.setAttribute(ENHANCED_ATTR, "true");
    const parent = node.parentNode;
    if (!parent) continue;

    const mount = doc.createElement("div");
    mount.className = MOUNT_CLASS;
    mount.setAttribute("data-t3-surface-id", spec.surface_id);

    const controller = createStatusViewRenderer({ ...options, document: doc });
    controller.update(spec);
    mount.appendChild(controller.element);

    const details = doc.createElement("details");
    details.className = "t3-sv-raw-toggle";
    const summary = doc.createElement("summary");
    summary.textContent = "Raw status-view JSON";
    details.appendChild(summary);

    parent.insertBefore(mount, node);
    parent.removeChild(node);
    details.appendChild(node);
    mount.appendChild(details);

    if (owner) {
      let ownerMounts = mountedByFiberOwner.get(owner);
      if (!ownerMounts) {
        ownerMounts = new Map();
        mountedByFiberOwner.set(owner, ownerMounts);
      }
      const id = spec.surface_id;
      ownerMounts.set(id, mount);
      const destroy = controller.destroy;
      controller.destroy = () => {
        if (ownerMounts.get(id) === mount) ownerMounts.delete(id);
        destroy();
      };
    }

    mounted.push(controller);
  }

  return mounted;
}

/**
 * Install a MutationObserver on `doc.body` (or `target`) that idempotently
 * enhances newly rendered `agent-surfaces.status-view.v1` tool outputs.
 */
export function installStatusViewObserver(options = {}) {
  const doc = options.document ?? globalThis.document;
  const win = options.window ?? globalThis.window;
  const target = options.target ?? doc?.body ?? null;
  if (!doc || !target) return () => {};

  const controllers = new Set();
  const pruneDetached = () => {
    for (const ctrl of controllers) {
      const el = ctrl.element;
      const connected =
        typeof el?.isConnected === "boolean"
          ? el.isConnected
          : (typeof target.contains === "function" ? target.contains(el) : true);
      if (!connected) {
        ctrl.destroy();
        controllers.delete(ctrl);
      }
    }
  };
  for (const ctrl of enhanceStatusViewElements(target, options)) controllers.add(ctrl);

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
    for (const ctrl of enhanceStatusViewElements(target, options, scopes)) controllers.add(ctrl);
  };
  const observer = new MO((records = []) => {
    if (disposed) return;
    let removed = false;
    for (const record of records) {
      let node = record.target;
      if (record.type === "characterData") {
        // React can reuse a label and change only its Text node. Reject
        // streaming text before reading a subtree or walking ancestors.
        if (node.length > MAX_SECTION_LABEL_LENGTH) continue;
        const text = node.data.trim();
        if (!INPUT_LABEL_RE.test(text) && !OUTPUT_LABEL_RE.test(text)) continue;
        node = node.parentElement;
        if (!node) continue;
      }
      if (node.closest?.(`.${MOUNT_CLASS}`)) continue;
      const tag = node.tagName?.toUpperCase();
      if (tag === "TEXTAREA" || tag === "INPUT" || node.isContentEditable === true
        || node.closest?.('textarea, input, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) continue;
      if (!removed && record.removedNodes?.length) {
        removed = Array.from(record.removedNodes).some(n => n.nodeType === 1);
      }
      if (!record.removedNodes?.length && record.addedNodes?.length
        && Array.from(record.addedNodes).every(n => n.closest?.(`.${MOUNT_CLASS}`))) continue;

      // A changed input/output label can affect the ranking of siblings
      // sharing a tool Fiber. Re-evaluate that call as a unit.
      // A reused timeline row can also have a label and payload without
      // a tool wrapper. Limit discovery to that row without grouping its
      // independent tool calls for surface deduplication.
      const scope = findToolCallScope(node) ?? node.closest?.("[data-timeline-row-id]");
      if (scope && target.contains(scope)) {
        if (!scope.matches || scope.matches(STATUS_CANDIDATE) || scope.querySelector(STATUS_CANDIDATE)) {
          dirty.add(scope);
        }
        continue;
      }
      if (record.type === "characterData") continue;
      for (const selector of STATUS_SELECTORS) {
        const parent = node.closest?.(selector);
        if (parent && target.contains(parent)) dirty.add(parent);
      }
      for (const added of record.addedNodes ?? []) {
        if (added.nodeType === 1 && !added.closest?.(`.${MOUNT_CLASS}`)) dirty.add(added);
      }
    }
    if (removed) {
      // A hidden tab can suspend frame callbacks across many replacements.
      // Sweep once per delivery, even if a whole list was replaced.
      for (const scope of dirty) if (!target.contains(scope)) dirty.delete(scope);
    }
    if (!records.length || (removed && controllers.size)) prune = true;
    if (frame !== null || (!prune && !dirty.size)) return;
    frame = win?.requestAnimationFrame ? win.requestAnimationFrame(flush) : setTimeout(flush, 16);
  });
  observer.observe(target, { childList: true, subtree: true, characterData: true });

  return () => {
    disposed = true;
    observer.disconnect();
    if (frame !== null) {
      if (win?.requestAnimationFrame) win.cancelAnimationFrame?.(frame);
      else clearTimeout(frame);
    }
    dirty.clear();
    for (const ctrl of controllers) ctrl.destroy();
    controllers.clear();
  };
}
