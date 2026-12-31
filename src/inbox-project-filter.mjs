/*
 * Shared Inbox project filter helpers for Desktop (NativeBottomPill) and Android (InfinityPill).
 * Zero dependencies so mobile/scripts/prepare.mjs can copy this module byte-for-byte.
 */

export const INBOX_PROJECT_FILTER_STORAGE_KEY = "t3-infinity.inbox.project-filter.v1";
export const INBOX_PROJECT_FILTER_LOCALE_STORAGE_KEY = "t3-infinity.inbox.project-filter-locale.v1";

/**
 * Supported locales for the Inbox project filter UI.
 * @typedef {"en-GB" | "th"} InboxFilterLocale
 */

export const INBOX_FILTER_LOCALE_OPTIONS = Object.freeze([
  Object.freeze({ code: "en-GB", flag: "🇬🇧", label: "English (UK)", nativeLabel: "English (UK)" }),
  Object.freeze({ code: "th", flag: "🇹🇭", label: "ไทย", nativeLabel: "ไทย" }),
]);

export function resolveInboxFilterLocale(locale) {
  if (typeof locale !== "string") return "en-GB";
  const normalized = locale.trim().toLowerCase().replaceAll("_", "-");
  if (normalized === "th" || normalized.startsWith("th-")) {
    return "th";
  }
  return "en-GB";
}

export const INBOX_PROJECT_FILTER_STRINGS = Object.freeze({
  "en-GB": Object.freeze({
    projectsButton: "Projects",
    projectsButtonCount: (count) => `Projects (${count})`,
    popoverTitle: "Filter by project",
    searchPlaceholder: "Search projects…",
    searchAriaLabel: "Search projects",
    clearButton: "Clear",
    clearButtonCount: (count) => `Clear (${count})`,
    noMatches: "No matching projects.",
    noProjects: "No projects in inbox.",
    emptyFiltered: "No items match the selected projects.",
    emptyQuestions: "No open questions in this scope.",
    emptyReadyForTest: "No ready for test items in this scope.",
    emptyApprovals: "No pending approvals in this scope.",
    emptyQuestionsFiltered: "No questions for the selected project(s).",
    emptyReadyForTestFiltered: "No ready for test items for the selected project(s).",
    emptyApprovalsFiltered: "No pending approvals for the selected project(s).",
    emptyAdrsFiltered: "No proposed ADRs for the selected project(s).",
    clearProjectFilterButton: "Clear project filter",
    closeLabel: "Close project filter",
    languageToggle: "ภาษาไทย",
    languageToggleAria: "Switch language to Thai",
    languageSelectAria: "Select language",
    promptsLabel: "Prompts",
    questionsLabel: "Questions",
    readyForTestLabel: "Ready for test",
    approvalsLabel: "Approvals",
  }),
  th: Object.freeze({
    projectsButton: "โปรเจกต์",
    projectsButtonCount: (count) => `โปรเจกต์ (${count})`,
    popoverTitle: "กรองตามโปรเจกต์",
    searchPlaceholder: "ค้นหาโปรเจกต์…",
    searchAriaLabel: "ค้นหาโปรเจกต์",
    clearButton: "ล้าง",
    clearButtonCount: (count) => `ล้าง (${count})`,
    noMatches: "ไม่พบโปรเจกต์ที่ตรงกัน",
    noProjects: "ไม่มีโปรเจกต์ในกล่องข้อความ",
    emptyFiltered: "ไม่มีรายการที่ตรงกับโปรเจกต์ที่เลือก",
    emptyQuestions: "ไม่มีคำถามที่เปิดอยู่ในขอบเขตนี้",
    emptyReadyForTest: "ไม่มีรายการพร้อมทดสอบในขอบเขตนี้",
    emptyApprovals: "ไม่มีการอนุมัติที่รอดำเนินการในขอบเขตนี้",
    emptyQuestionsFiltered: "ไม่มีคำถามสำหรับโปรเจกต์ที่เลือก",
    emptyReadyForTestFiltered: "ไม่มีรายการพร้อมทดสอบสำหรับโปรเจกต์ที่เลือก",
    emptyApprovalsFiltered: "ไม่มีการอนุมัติที่รอดำเนินการสำหรับโปรเจกต์ที่เลือก",
    emptyAdrsFiltered: "ไม่มี ADR ที่รอพิจารณาสำหรับโปรเจกต์ที่เลือก",
    clearProjectFilterButton: "ล้างตัวกรองโปรเจกต์",
    closeLabel: "ปิดตัวกรองโปรเจกต์",
    languageToggle: "English (UK)",
    languageToggleAria: "เปลี่ยนภาษาเป็นอังกฤษ (UK)",
    languageSelectAria: "เลือกภาษา",
    promptsLabel: "คำถาม",
    questionsLabel: "คำถาม",
    readyForTestLabel: "พร้อมทดสอบ",
    approvalsLabel: "การอนุมัติ",
  }),
});

export function getInboxFilterStrings(locale) {
  return INBOX_PROJECT_FILTER_STRINGS[resolveInboxFilterLocale(locale)];
}

/**
 * Only the global Inbox thread enables and applies the project filter.
 */
export function isInboxFilterScope(scope) {
  return typeof scope === "string" && scope.trim().toLowerCase() === "inbox";
}

function isSyntheticProject(trimmed) {
  if (!trimmed) return true;
  if (trimmed === "_questions") return true;
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 && trimmed.slice(slash + 1) === "_questions";
}

/**
 * Normalize a project identifier into a canonical lowercase key for matching.
 * Preserves `owner/repo` structure; returns null for empty or synthetic keys.
 */
export function normalizeInboxProjectDisplay(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || isSyntheticProject(trimmed)) return null;
  return trimmed;
}

export function canonicalizeProjectKey(value) {
  const display = normalizeInboxProjectDisplay(value);
  if (!display) return null;
  return display.toLowerCase();
}

export function isCanonicalOwnerRepo(value) {
  const display = normalizeInboxProjectDisplay(value);
  if (!display) return false;
  return /^[^/\s]+\/[^/\s]+$/.test(display);
}

/**
 * Extract the short repo name for compact display labels ONLY (never for icon matching).
 */
export function formatShortProjectLabel(projectKey) {
  const display = normalizeInboxProjectDisplay(projectKey);
  if (!display) return null;
  const slash = display.lastIndexOf("/");
  return slash >= 0 && slash < display.length - 1 ? display.slice(slash + 1) : display;
}

/**
 * Build a 1-2 character monogram for fallback project avatars when no real icon exists.
 */
export function buildProjectMonogram(projectKey) {
  const label = formatShortProjectLabel(projectKey) || normalizeInboxProjectDisplay(projectKey) || "?";
  const parts = label.split(/[-_.\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=\s]+$/i;

/**
 * Default URL sanitizer when a caller does not pass `sanitizeProjectIconUrl`.
 * Only permits safe raster `data:image/*;base64,...` URIs, relative same-origin
 * paths (`/foo`), and `https:` URLs (optionally restricted to `allowedOrigins`).
 */
export function sanitizeInboxIconUrl(rawUrl, allowedOrigins = null) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed;
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return null;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /\s/.test(trimmed)) return null;
    return trimmed;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (allowedOrigins) {
    const originsList = allowedOrigins instanceof Set
      ? [...allowedOrigins]
      : (Array.isArray(allowedOrigins) ? allowedOrigins : []);
    if (originsList.length > 0) {
      const normalized = new Set(
        originsList
          .filter((o) => typeof o === "string" && o.trim())
          .map((o) => {
            try {
              return new URL(o.trim()).origin.toLowerCase();
            } catch {
              return o.trim().toLowerCase();
            }
          }),
      );
      if (!normalized.has(parsed.origin.toLowerCase())) return null;
    }
  }
  return parsed.toString();
}

function defaultSanitizeIconUrl(rawUrl) {
  return sanitizeInboxIconUrl(rawUrl, null);
}

/**
 * Strictly resolve a project icon URL using exact canonical `owner/repo` matching.
 * Never falls back to bare repo short names when `projectKey` contains `/`, so
 * `orgA/app` can never collide with `orgB/app`.
 */
export function resolveStrictCanonicalProjectIconUrl(projectKey, iconSources = [], sanitizeFn = defaultSanitizeIconUrl) {
  const canonicalTarget = canonicalizeProjectKey(projectKey);
  if (!canonicalTarget) return null;
  const targetHasSlash = canonicalTarget.includes("/");
  const sources = Array.isArray(iconSources) ? iconSources : [iconSources];
  const sanitize = typeof sanitizeFn === "function" ? sanitizeFn : defaultSanitizeIconUrl;

  for (const map of sources) {
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    for (const [rawKey, rawVal] of Object.entries(map)) {
      const canonicalCandidate = canonicalizeProjectKey(rawKey);
      if (!canonicalCandidate) continue;
      if (canonicalCandidate.includes("/") !== targetHasSlash) continue;
      if (canonicalCandidate !== canonicalTarget) continue;
      const safe = sanitize(rawVal);
      if (safe) return safe;
    }
  }
  return null;
}

/**
 * Normalize a persisted or user-supplied list of selected project keys into
 * a deduplicated, sorted array of canonical lowercase keys.
 */
export function normalizeSelectedProjectKeys(raw) {
  if (!raw) return [];
  let iterable = [];
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      iterable = Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  } else if (raw instanceof Set || Array.isArray(raw)) {
    iterable = [...raw];
  } else {
    return [];
  }
  const seen = new Set();
  for (const entry of iterable) {
    const key = canonicalizeProjectKey(entry);
    if (key) seen.add(key);
  }
  return [...seen].sort();
}

export function toggleSelectedProjectKey(currentKeys, projectKey) {
  const canonical = canonicalizeProjectKey(projectKey);
  const next = new Set(normalizeSelectedProjectKeys(currentKeys));
  if (!canonical) return [...next].sort();
  if (next.has(canonical)) next.delete(canonical);
  else next.add(canonical);
  return [...next].sort();
}

/**
 * Check whether an item's project matches the active Inbox project filter.
 * When `selectedKeys` is empty, everything matches.
 * When `selectedKeys` is non-empty, items without a canonical project key do not match.
 */
export function matchesSelectedProjects(projectKey, selectedKeys) {
  const selected = selectedKeys instanceof Set
    ? selectedKeys
    : new Set(normalizeSelectedProjectKeys(selectedKeys));
  if (selected.size === 0) return true;
  const canonical = canonicalizeProjectKey(projectKey);
  if (!canonical) return false;
  return selected.has(canonical);
}

/**
 * Build the live project catalog for the Inbox Projects popover.
 * Each entry has canonicalKey, displayKey, shortLabel, projectName, iconUrl,
 * count (across all covered tabs), and per-tab counts (prompts, readyForTest, approvals).
 */
export function buildInboxProjectCatalog(items, options = {}) {
  const selectedKeys = normalizeSelectedProjectKeys(options.selectedKeys);
  const selectedSet = new Set(selectedKeys);
  const iconSources = Array.isArray(options.iconSources) ? options.iconSources : [];
  const resolveIcon = typeof options.resolveIconUrl === "function"
    ? options.resolveIconUrl
    : (key) => resolveStrictCanonicalProjectIconUrl(key, iconSources, options.sanitizeIconUrl);
  const fallbackNames = options.projectNames && typeof options.projectNames === "object"
    ? options.projectNames
    : null;

  const byKey = new Map();
  const iconMissKeys = new Set();
  const sanitizeItemIcon = (rawIcon) => (
    rawIcon
      ? (typeof options.sanitizeIconUrl === "function"
        ? options.sanitizeIconUrl(rawIcon)
        : defaultSanitizeIconUrl(rawIcon))
      : null
  );
  const ensureEntry = (rawKey, rawName = null, rawIcon = null) => {
    const display = normalizeInboxProjectDisplay(rawKey);
    const canonical = canonicalizeProjectKey(rawKey);
    if (!display || !canonical) return null;
    let entry = byKey.get(canonical);
    if (!entry) {
      const explicitIcon = sanitizeItemIcon(rawIcon);
      let iconUrl = explicitIcon;
      if (!iconUrl && !iconMissKeys.has(canonical)) {
        iconUrl = resolveIcon(display) ?? null;
        if (!iconUrl) iconMissKeys.add(canonical);
      }
      const nameCandidate = normalizeInboxProjectDisplay(rawName)
        ?? (fallbackNames ? normalizeInboxProjectDisplay(fallbackNames[display] ?? fallbackNames[canonical]) : null);
      entry = {
        canonicalKey: canonical,
        displayKey: display,
        shortLabel: formatShortProjectLabel(display) ?? display,
        projectName: nameCandidate,
        iconUrl: iconUrl ?? null,
        count: 0,
        promptsCount: 0,
        readyForTestCount: 0,
        approvalsCount: 0,
        selected: selectedSet.has(canonical),
      };
      byKey.set(canonical, entry);
    } else {
      // Prefer canonical owner/repo display string when upgrading from a bare name.
      if (!isCanonicalOwnerRepo(entry.displayKey) && isCanonicalOwnerRepo(display)) {
        entry.displayKey = display;
        entry.shortLabel = formatShortProjectLabel(display) ?? display;
        iconMissKeys.delete(canonical);
      }
      if (!entry.projectName && rawName) {
        entry.projectName = normalizeInboxProjectDisplay(rawName);
      }
      if (!entry.iconUrl) {
        const explicitIcon = sanitizeItemIcon(rawIcon);
        let iconUrl = explicitIcon;
        if (!iconUrl && !iconMissKeys.has(canonical)) {
          iconUrl = resolveIcon(entry.displayKey) ?? null;
          if (!iconUrl) iconMissKeys.add(canonical);
        }
        if (iconUrl) entry.iconUrl = iconUrl;
      }
    }
    return entry;
  };

  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== "object") continue;
    const entry = ensureEntry(item.projectKey, item.projectName, item.iconUrl);
    if (!entry) continue;
    entry.count += 1;
    if (item.category === "approval" || item.tab === "approval") {
      entry.approvalsCount += 1;
    } else if (item.category === "ready_for_test" || item.tab === "ready_for_test") {
      entry.readyForTestCount += 1;
    } else {
      entry.promptsCount += 1;
    }
  }

  // Keep currently selected projects visible (count 0) so users can uncheck them.
  for (const key of selectedSet) {
    if (!byKey.has(key)) {
      ensureEntry(key);
    }
  }

  return [...byKey.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.displayKey.localeCompare(b.displayKey);
  });
}

/**
 * Filter the project catalog by search query (case-insensitive substring match).
 */
export function filterInboxProjectsByQuery(catalog, query) {
  const list = Array.isArray(catalog) ? catalog : [];
  const trimmed = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!trimmed) return list;
  return list.filter((entry) => {
    if (!entry) return false;
    if (entry.canonicalKey && entry.canonicalKey.includes(trimmed)) return true;
    if (entry.displayKey && entry.displayKey.toLowerCase().includes(trimmed)) return true;
    if (entry.shortLabel && entry.shortLabel.toLowerCase().includes(trimmed)) return true;
    if (entry.projectName && entry.projectName.toLowerCase().includes(trimmed)) return true;
    return false;
  });
}

function readStorageRaw(storage, key) {
  if (!storage || !key) return null;
  try {
    if (typeof storage.getItemSync === "function") return storage.getItemSync(key);
    if (typeof storage.getItem === "function") return storage.getItem(key);
  } catch {
    return null;
  }
  return null;
}

function writeStorageRaw(storage, key, value) {
  if (!storage || !key) return false;
  try {
    if (value === null || value === undefined) {
      if (typeof storage.removeItemSync === "function") {
        storage.removeItemSync(key);
        return true;
      }
      if (typeof storage.removeItem === "function") {
        storage.removeItem(key);
        return true;
      }
      if (typeof storage.setItemSync === "function") {
        storage.setItemSync(key, "[]");
        return true;
      }
      if (typeof storage.setItem === "function") {
        storage.setItem(key, "[]");
        return true;
      }
      return false;
    }
    if (typeof storage.setItemSync === "function") {
      storage.setItemSync(key, value);
      return true;
    }
    if (typeof storage.setItem === "function") {
      storage.setItem(key, value);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function readPersistedInboxProjectFilter(storage, key = INBOX_PROJECT_FILTER_STORAGE_KEY) {
  return normalizeSelectedProjectKeys(readStorageRaw(storage, key));
}

export function writePersistedInboxProjectFilter(storage, keys, key = INBOX_PROJECT_FILTER_STORAGE_KEY) {
  const normalized = normalizeSelectedProjectKeys(keys);
  if (normalized.length === 0) {
    return writeStorageRaw(storage, key, null);
  }
  return writeStorageRaw(storage, key, JSON.stringify(normalized));
}

export function readPersistedInboxFilterLocale(storage, fallbackLocale = null, key = INBOX_PROJECT_FILTER_LOCALE_STORAGE_KEY) {
  const saved = readStorageRaw(storage, key);
  if (typeof saved === "string" && saved.trim()) {
    return resolveInboxFilterLocale(saved);
  }
  return resolveInboxFilterLocale(fallbackLocale);
}

export function writePersistedInboxFilterLocale(storage, locale, key = INBOX_PROJECT_FILTER_LOCALE_STORAGE_KEY) {
  return writeStorageRaw(storage, key, resolveInboxFilterLocale(locale));
}
