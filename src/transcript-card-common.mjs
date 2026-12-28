export const STATUS_MAP = Object.freeze({
  open: "Open",
  pending: "Open",
  waiting: "Open",
  answered: "Answered",
  resolved: "Answered",
  approved: "Approved",
  granted: "Approved",
  denied: "Declined",
  declined: "Declined",
  rejected: "Declined",
  expired: "Expired",
  timed_out: "Expired",
  "timed-out": "Expired",
  closed: "Closed",
  cancelled: "Closed",
  canceled: "Closed",
  dismissed: "Closed",
});

export const TERMINAL_STATUS_LABELS = new Set(["Answered", "Approved", "Declined", "Denied", "Expired", "Closed"]);

export const STATUS_TONE_MAP = Object.freeze({
  Open: "open",
  Answered: "done",
  Approved: "done",
  Declined: "denied",
  Denied: "denied",
  Expired: "expired",
  Closed: "closed",
});

export function normaliseStatusLabel(raw, fallback = "Open") {
  if (typeof raw !== "string") return fallback;
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(STATUS_MAP, key) ? STATUS_MAP[key] : fallback;
}

export function normaliseKeyPart(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isGroupedListProps(props) {
  if (!props || typeof props !== "object") return false;
  for (const key of ["entries", "items", "tools", "toolCalls", "rows", "workEntries"]) {
    if (Array.isArray(props[key]) && props[key].length > 1) return true;
  }
  return false;
}

export function isToolToggleElement(el) {
  if (!el || typeof el.getAttribute !== "function") return false;
  if (el.closest?.("[data-t3-card-host]")) return false;
  const tag = String(el.tagName ?? "").toUpperCase();
  return (tag === "BUTTON" || el.getAttribute("role") === "button") && el.getAttribute("aria-expanded") !== null;
}

export function currentFiber(fiber) {
  // React can leave the host node pointing at the previous commit after reuse.
  if (!fiber?.alternate) return fiber;
  let root = fiber;
  while (root.return) root = root.return;
  return root.stateNode?.current === root.alternate ? fiber.alternate : fiber;
}
