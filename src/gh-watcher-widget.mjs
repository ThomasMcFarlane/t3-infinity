import { checksFor, connectDashboard, eventsUrl, rowPriority, summary, targetName } from "./gh-watcher-model.mjs";
import { badge, checkBadges, dualTime, el, githubIcon, rowDetail, rowHeader, waitSummary } from "./gh-watcher-view.mjs";

// Only trusted host configuration can select a feed. Never read a URL from a
// chat message, postMessage, dashboard row or transcript card.
export function createStickyWidgetRegistry(win = globalThis.window) {
  const listeners = new Set();
  let widgets = [];
  function register({ widgetId, eventsUrl: raw } = {}) {
    if (widgetId !== "gh-watcher") return;
    const url = eventsUrl(raw, win?.location?.href);
    if (url === (widgets[0]?.url ?? null)) return;
    widgets = url ? [{ widgetId, url, component: GhWatcherFooterTab }] : [];
    for (const listener of listeners) listener();
  }
  const onRegister = event => { if (event.detail) register(event.detail); };
  return {
    register,
    getSnapshot: () => widgets,
    subscribe(listener) {
      if (!listeners.size) win?.addEventListener?.("t3-sticky-widget-register", onRegister);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) win?.removeEventListener?.("t3-sticky-widget-register", onRegister);
      };
    },
  };
}

const feeds = new Map();
function subscribe(url, win, render) {
  let feed = feeds.get(url);
  if (!feed) {
    feed = { listeners: new Set(), status: "Connecting" };
    feeds.set(url, feed);
    feed.stop = connectDashboard(url, (status, data) => {
      feed.status = status;
      feed.data = data;
      if (feed.frame != null) return;
      feed.frame = win.requestAnimationFrame(() => {
        feed.frame = null;
        for (const listener of feed.listeners) listener(feed.status, feed.data);
      });
    }, win);
  }
  feed.listeners.add(render);
  render(feed.status, feed.data);
  return () => {
    feed.listeners.delete(render);
    if (feed.listeners.size) return;
    feed.stop();
    if (feed.frame != null) win.cancelAnimationFrame(feed.frame);
    feeds.delete(url);
  };
}

let nextId = 0;
function button(doc, className, text) {
  const node = el(doc, "button", className, text);
  node.type = "button";
  return node;
}

function changes(previous, current) {
  if (!previous || !current) return "";
  const before = new Map(previous.rows.map(row => [row.rowKey, row]));
  const messages = [];
  for (const row of current.rows) {
    const prior = before.get(row.rowKey);
    const name = targetName(row);
    if (checksFor(row).state === "failing" && (!prior || checksFor(prior).state !== "failing")) {
      messages.push(name + " checks failing.");
    }
    const waits = new Map(prior?.wait.items.map(w => [w.id, w.phase]));
    for (const wait of row.wait.items) {
      if (waits.get(wait.id) === wait.phase) continue;
      if (wait.phase === "active") messages.push(name + " wait started.");
      if (wait.phase === "finished") messages.push(name + " wait finished. " + (wait.outcome ?? "Unknown"));
    }
  }
  return messages.join(" ");
}

export function GhStatusPill(pill, status, data) {
  const doc = pill.ownerDocument;
  const { totals, waits, label } = summary(data?.rows ?? []);
  const parts = [githubIcon(doc), el(doc, "strong", "", "GH")];
  const description = ["gh-watcher", status];
  if (status === "Offline" || !data) {
    parts.push(el(doc, "span", "gh-ellipsis", status));
  } else {
    if (status !== "Live") parts.push(el(doc, "span", "gh-warn", status));
    if (waits) {
      parts[0] = el(doc, "span", "gh-ring");
      parts.push(el(doc, "span", "gh-wait-label", waits + " waiting"));
      description.push(waits + " active waits");
    }
    parts.push(el(doc, "span", data.rows.length ? "gh-total" : "", label));
    description.push(label);
    const counts = el(doc, "span", "gh-totals");
    for (const key of ["failing", "pending", "passing"]) {
      if (!totals[key]) continue;
      const text = totals[key] + " " + key;
      description.push(text);
      counts.append(badge(doc, key, text));
    }
    if (totals.unverified) description.push(totals.unverified + " with unverified checks");
    parts.push(counts);
  }
  pill.replaceChildren(...parts);
  pill.setAttribute("aria-label", description.join(", ") + ". Toggle status drawer.");
}

// Keep the controls mounted on updates. Preserve nested disclosure state
// and focus when the selected row receives fresh details.
function updateDetail(node, row) {
  const doc = node.ownerDocument;
  const old = new Map([...node.querySelectorAll("details")].map(d => [d.dataset.key, d.open]));
  const panel = rowDetail(doc, row);
  for (const details of panel.querySelectorAll("details")) {
    if (old.has(details.dataset.key)) details.open = old.get(details.dataset.key);
  }
  node.replaceChildren(panel);
}

export function GhStatusDrawer(drawer, collapse) {
  const doc = drawer.ownerDocument;
  const close = button(doc, "gh-close", "⌄");
  close.setAttribute("aria-label", "Collapse gh-watcher status");
  close.onclick = collapse;
  const heading = el(doc, "strong", "", "gh-watcher");
  heading.tabIndex = -1;
  const info = el(doc, "span", "gh-info");
  const banner = el(doc, "div", "gh-banner");
  banner.setAttribute("role", "status");
  const list = el(doc, "ul", "gh-list");
  const back = button(doc, "gh-back");
  drawer.replaceChildren(el(doc, "div", "gh-header", heading, info, back, close), banner, list);
  const entries = new Map();
  const expanded = new Set();
  let rows = [];
  function toggle(entry) {
    const { header, detail, row } = entry;
    if (expanded.delete(row.rowKey)) detail.replaceChildren();
    else {
      expanded.add(row.rowKey);
      updateDetail(detail, row);
    }
    detail.hidden = !expanded.has(row.rowKey);
    header.setAttribute("aria-expanded", String(!detail.hidden));
    back.hidden = !expanded.size;
  }
  back.onclick = () => {
    const first = entries.get(expanded.values().next().value);
    for (const key of expanded) toggle(entries.get(key));
    first?.header.focus();
  };
  function createEntry() {
    const header = button(doc, "gh-row");
    const detail = el(doc, "div");
    header.id = "gh-row-" + ++nextId;
    detail.id = header.id + "-detail";
    detail.hidden = true;
    detail.setAttribute("role", "region");
    detail.setAttribute("aria-labelledby", header.id);
    header.setAttribute("aria-controls", detail.id);
    header.setAttribute("aria-expanded", "false");
    const entry = { header, detail, li: el(doc, "li", "gh-entry", header, detail) };
    header.onclick = () => toggle(entry);
    header.onkeydown = event => {
      const index = rows.indexOf(entry.row);
      const to = new Map([["Home", 0], ["End", rows.length - 1], ["ArrowUp", index - 1], ["ArrowDown", index + 1]]);
      if (!to.has(event.key)) return;
      event.preventDefault();
      entries.get(rows[to.get(event.key)]?.rowKey)?.header.focus();
    };
    return entry;
  }
  return (status, data) => {
    const { label, waits } = summary(data?.rows ?? []);
    info.replaceChildren([waits ? waits + " waiting" : "", data ? label : "",
      data?.scope.kind === "local" ? "Local" : "", status].filter(Boolean).join(" · "));
    if (data) info.append(" · ", dualTime(doc, data.observedAt));
    info.title = data?.scope.kind === "local" ? "Not bound to a thread" : "";
    if (data?.scope.kind === "thread" && data.scope.label) info.append(" · ", data.scope.label);
    banner.hidden = !["Offline", "Refreshing", "Stale"].includes(status);
    if (status === "Offline") banner.replaceChildren("Disconnected.", ...(data ?
      [" Showing data from ", dualTime(doc, data.observedAt), ". Waits continue to run."] : []));
    if (status === "Refreshing") banner.replaceChildren("Reconnected. Refreshing.");
    if (status === "Stale") {
      const fetched = data.source.fetchedAt;
      banner.replaceChildren("GitHub data is stale", ...(fetched ? [" since ", dualTime(doc, fetched)] : []),
        ". Check results cannot be confirmed.");
    }
    list.setAttribute("aria-busy", String(!data && status === "Connecting"));
    const previous = rows;
    const focused = previous.findIndex(row => entries.get(row.rowKey).li.contains(doc.activeElement));
    const focusKey = doc.activeElement?.dataset?.focusKey;
    const latest = new Map((data?.rows ?? []).map(row => [row.rowKey, row]));
    const pinned = new Set(expanded);
    if (focused >= 0) pinned.add(previous[focused].rowKey);
    const time = row => Date.parse(row.updatedAt ?? row.source?.fetchedAt) || 0;
    rows = [...latest.values()].filter(row => !pinned.has(row.rowKey) || !entries.has(row.rowKey))
      .sort((a, b) => rowPriority(a) - rowPriority(b) || time(b) - time(a));
    previous.forEach(({ rowKey }, index) => {
      if (!latest.has(rowKey)) {
        entries.get(rowKey).li.remove();
        entries.delete(rowKey);
        expanded.delete(rowKey);
      } else if (pinned.has(rowKey)) rows.splice(index, 0, latest.get(rowKey));
    });
    if (!entries.size) list.replaceChildren();
    if (!rows.length) {
      if (data) list.append(el(doc, "li", "gh-empty", "No watched pull requests. Run gh-watcher wait or add a watch to see status here."));
      else if (status === "Connecting") {
        for (let i = 0; i < 3; i++) list.append(el(doc, "li", "gh-skeleton"));
      }
    }
    rows.forEach((row, index) => {
      const entry = entries.get(row.rowKey) ?? createEntry();
      entries.set(row.rowKey, entry);
      if (entry.row !== row) {
        entry.row = row;
        entry.header.replaceChildren(...rowHeader(doc, row));
        if (!entry.detail.hidden) updateDetail(entry.detail, row);
      }
      if (list.children[index] !== entry.li) list.insertBefore(entry.li, list.children[index] ?? null);
    });
    back.hidden = !expanded.size;
    back.textContent = "‹ All (" + rows.length + ")";
    if (focused >= 0 && !list.contains(doc.activeElement)) {
      // Rebuilding details and moving rows can both detach the focused node.
      // Never use a control's position after a status change has sorted checks.
      const entry = entries.get(previous[focused].rowKey);
      const matches = entry && focusKey ? [...entry.detail.querySelectorAll("summary, a")]
        .filter(control => control.dataset.focusKey === focusKey) : [];
      const target = matches.length === 1 ? matches[0] : entry?.header ?? entries.get(rows[focused]?.rowKey)?.header;
      (target ?? heading).focus({ preventScroll: true });
    }
  };
}

export function mountGhWatcher(root, url, watch = subscribe) {
  const doc = root.ownerDocument;
  const pill = button(doc, "gh-pill");
  const drawer = el(doc, "section", "gh-drawer");
  drawer.id = "gh-drawer-" + ++nextId;
  drawer.hidden = true;
  drawer.setAttribute("role", "region");
  drawer.setAttribute("aria-label", "gh-watcher status");
  const live = el(doc, "span", "gh-live");
  live.setAttribute("aria-live", "polite");
  pill.setAttribute("aria-controls", drawer.id);
  pill.setAttribute("aria-expanded", "false");
  root.replaceChildren(drawer, pill, live);
  let renderDrawer, status, data;
  function close() {
    renderDrawer = null;
    drawer.hidden = true;
    drawer.replaceChildren();
    pill.setAttribute("aria-expanded", "false");
    pill.focus();
  }
  pill.onclick = () => {
    if (renderDrawer) return close();
    drawer.hidden = false;
    pill.setAttribute("aria-expanded", "true");
    renderDrawer = GhStatusDrawer(drawer, close);
    renderDrawer(status, data);
    (drawer.querySelector(".gh-row") ?? drawer.querySelector(".gh-header strong")).focus();
  };
  root.onkeydown = event => {
    if (renderDrawer && event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  };
  const unsubscribe = watch(url, doc.defaultView, (connection, snapshot) => {
    const next = connection === "Live" && snapshot.source.state !== "live" ? "Stale" : connection;
    const announcement = changes(data, snapshot);
    const network = status !== next && next === "Offline" ? "Disconnected."
      : ["Offline", "Refreshing"].includes(status) && connection === "Live" ? "Reconnected." : "";
    if (network || announcement) live.textContent = [network, announcement].join(" ");
    status = next;
    data = snapshot;
    root.dataset.status = status;
    GhStatusPill(pill, status, data);
    renderDrawer?.(status, data);
  });
  return () => {
    unsubscribe();
    root.onkeydown = null;
    root.replaceChildren();
  };
}

export function GhWatcherFooterTab({ React, jsx, url }) {
  const ref = React.useRef(null);
  React.useEffect(() => mountGhWatcher(ref.current, url), [url]);
  return jsx("div", { className: "gh-view gh-footer", ref });
}
