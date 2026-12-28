import { checksFor, githubLink, states, summary, targetName } from "./gh-watcher-model.mjs";

export function el(doc, tag, className, ...children) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(child => child != null));
  return node;
}

export function githubIcon(doc) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "gh-icon");
  const path = doc.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", "M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.48-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.73-.49.05-.48.05-.48.81.05 1.24.83 1.24.83.71 1.23 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.96 0-.88.32-1.59.83-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.66 7.66 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.52.56.83 1.27.83 2.15 0 3.08-1.88 3.75-3.66 3.95.29.25.54.74.54 1.49v2.19c0 .21.14.46.55.38A8 8 0 0 0 8 0Z");
  svg.append(path);
  return svg;
}

const badges = new Map(Object.entries({
  failed: ["✕", "Failed", "bad"], failing: ["✕", "Failing", "bad"],
  pending: ["◷", "Pending", "warn"], passed: ["✓", "Passed", "ok"], passing: ["✓", "Passing", "ok"],
  skipped: ["⊘", "Skipped", "skip"], neutral: ["⊖", "Neutral", "neutral"],
  unverified: ["?", "Checks unverified", "warn"], none: ["◌", "No checks"],
  open: ["⑂", "Open", "ok"], closed: ["⊗", "Closed", "bad"], draft: ["◌", "Draft"],
  merged: ["⑂", "Merged", "info"], approved: ["✓", "Approved", "ok"],
  changes_requested: ["!", "Changes requested", "bad"], review_required: ["◎", "Review required", "warn"],
  commented: ["◫", "Commented"], dismissed: ["⊘", "Dismissed"], undecided: ["◌", "No review decision"],
  mergeable: ["✓", "Mergeable", "ok"], conflicting: ["⚠", "Conflicts", "bad"],
  blocked: ["⊘", "Blocked", "warn"], unknown: ["?", "Merge unknown"],
  stale: ["◷", "Stale", "warn"], offline: ["⚠", "Offline", "warn"],
}));

export function badge(doc, key, label) {
  const [icon, name, tone = "muted"] = badges.get(key) ?? ["?", "Unknown"];
  const glyph = el(doc, "span", "gh-glyph", icon);
  glyph.setAttribute("aria-hidden", "true");
  return el(doc, "span", "gh-badge gh-" + tone, glyph, label ?? name);
}

function link(doc, name, raw, path = []) {
  const href = githubLink(raw);
  if (!href) return el(doc, "span", "", name);
  const a = el(doc, "a", "", name, " ↗");
  a.href = href;
  a.dataset.focusKey = JSON.stringify(["link", path, href]);
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.setAttribute("aria-label", name + " on GitHub");
  a.addEventListener("click", event => {
    const bridge = doc.defaultView?.desktopBridge;
    if (typeof bridge?.openExternal === "function") {
      event.preventDefault();
      bridge.openExternal(href);
    }
  });
  return a;
}

const clocks = ["Asia/Bangkok", "Europe/London"].map(timeZone => ({
  date: new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric" }),
  time: new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", timeZoneName: "short" }),
}));

export function dualTime(doc, raw, today = new Date()) {
  if (!raw) return "Unknown";
  const value = new Date(raw);
  if (!Number.isFinite(value.getTime())) return "Unknown";
  const dates = clocks.map(clock => clock.date.format(value));
  const showDates = dates[0] !== dates[1] || clocks.some((clock, i) => clock.date.format(today) !== dates[i]);
  const times = clocks.map(clock => clock.time.format(value).replace("GMT+7", "ICT")
    .replace("GMT+1", "BST"));
  const full = times.map((time, i) => dates[i] + " " + time).join(" / ");
  const node = el(doc, "time", "", showDates ? full.replaceAll(" " + today.getFullYear() + " ", " ") : times.join(" / "));
  node.dateTime = value.toISOString();
  node.title = full;
  return node;
}

export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "Duration unavailable";
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return (minutes >= 60 ? Math.floor(minutes / 60) + "h " : "") + minutes % 60 + "m " + String(seconds % 60).padStart(2, "0") + "s";
}

function itemDuration(item) {
  return duration(item.durationMs ?? (Date.parse(item.completedAt ?? item.endedAt) - Date.parse(item.startedAt)));
}

function checkList(doc, items, level = 0, expand = false, parent = []) {
  const list = el(doc, "ul", "gh-checks");
  const sorted = level ? items : [...items].sort((a, b) => states.indexOf(a.state) - states.indexOf(b.state));
  for (const item of sorted) {
    const children = level === 0 ? item.jobs : level === 1 ? item.steps : null;
    const key = [...parent, item.id || githubLink(item.url) || item.name];
    const line = el(doc, "span", "gh-check", badge(doc, item.state), link(doc, item.name, item.url, key));
    if (level === 0 && ["workflow", "check", "status"].includes(item.kind)) line.append(el(doc, "small", "", item.kind));
    if (item.conclusion && item.conclusion !== item.state) line.append(el(doc, "small", "", item.conclusion.replaceAll("_", " ")));
    if (level < 2) line.append(el(doc, "small", "gh-duration", itemDuration(item)));
    const li = el(doc, "li");
    if (children?.length) {
      const toggle = el(doc, "summary", "", line);
      toggle.dataset.focusKey = JSON.stringify(["summary", key]);
      const details = el(doc, "details", "", toggle, checkList(doc, children, level + 1, expand, key));
      details.dataset.key = JSON.stringify(key);
      details.open = expand || item.state === "failed";
      toggle.addEventListener("keydown", event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        details.open = event.key === "ArrowRight";
      });
      li.append(details);
    } else li.append(line);
    list.append(li);
  }
  return list;
}

function countsText(counts) {
  return states.filter(key => counts[key]).map(key => counts[key] + " " + key).join(" · ");
}

export function checkBadges(doc, row) {
  const checks = checksFor(row);
  if (checks.state === "unverified") {
    const sha = row.github.pr?.headSha;
    return [badge(doc, "unverified", "Checks unverified" + (sha ? " for " + sha.slice(0, 7) : ""))];
  }
  const counts = checks.counts;
  const result = states.filter(key => counts[key]).map(key => badge(doc, key, counts[key] + " " + key));
  return result.length ? result : [badge(doc, checks.state)];
}

const outcomes = new Map(Object.entries({
  success: "✓ Succeeded", failure: "✕ Failed", matched: "✓ Matched", timeout: "◷ Timed out",
  cancelled: "⊘ Cancelled", error: "⚠ Error", merged: "⑂ PR merged", closed: "⊗ PR closed",
}));

function condition(wait) {
  if (wait.mode === "checks") return "checks";
  if (!Array.isArray(wait.kinds) || !wait.kinds.length) return "any PR event";
  return wait.kinds.map(kind => kind === "merged" ? "merge" : kind === "closed" ? "close" : kind.replaceAll("_", " ")).join(" or ");
}

function waitLine(doc, wait, detail) {
  const node = el(doc, "span", "gh-wait");
  if (!wait) return el(doc, "span", "gh-wait", "Unknown");
  const at = raw => dualTime(doc, raw);
  const request = condition(wait);
  if (wait.phase === "active") {
    node.append(el(doc, "span", "gh-ring"), "Waiting for " + request + " since ", at(wait.startedAt));
    if (wait.deadlineAt) node.append(" · times out ", at(wait.deadlineAt));
  } else if (wait.phase === "finished") {
    node.append("Finished · " + (outcomes.get(wait.outcome) ?? "Unknown"));
    if (wait.matchedKind) node.append(" " + wait.matchedKind.replaceAll("_", " "));
    node.append(" (waited for " + request + ")");
    if (wait.endedAt) node.append(" at ", at(wait.endedAt));
  } else {
    node.append(wait.phase === "stale" ? "◷ Stale · last heartbeat " : "? Unknown · wait lost at ", at(wait.heartbeatAt));
    if (detail) node.append(" · " + request + " since ", at(wait.startedAt));
  }
  if (detail && wait.changesOnly) node.append(" · changes only");
  if (detail && wait.since) node.append(" · since ", at(wait.since));
  return node;
}

export function waitSummary(doc, wait) {
  if (wait.phase === "idle") return el(doc, "span", "gh-wait", "Ⅱ Idle. No command is waiting");
  const primary = wait.items.filter(item => item.phase === wait.phase)
    .sort((a, b) => Date.parse(b.endedAt ?? b.startedAt) - Date.parse(a.endedAt ?? a.startedAt))[0];
  const line = waitLine(doc, primary, false);
  const others = wait.items.length - 1;
  if (others > 0) line.append(" · " + others + (others === 1 ? " other wait" : " other waits"));
  if (wait.activeCount > 1) line.append(" · " + wait.activeCount + " active");
  return line;
}

export function rowHeader(doc, row) {
  const { target, github, wait } = row;
  const name = targetName(row);
  const title = github.pr?.title ?? name;
  const pin = el(doc, "span", "gh-pin", target.saved ? "⚑" : "⚐");
  pin.setAttribute("role", "img");
  pin.setAttribute("aria-label", target.saved ? "Saved" : "Not saved");
  const identity = el(doc, "span", "gh-identity", el(doc, "strong", "gh-ellipsis", title));
  if (github.pr?.title) identity.append(el(doc, "small", "gh-ellipsis", name));
  identity.title = title;
  const badges = el(doc, "span", "gh-badges");
  if (target.kind === "pr" || target.kind === "branch") {
    badges.append(github.lifecycle === "none" ? badge(doc, "none", "No PR") : badge(doc, github.lifecycle));
  }
  badges.append(...checkBadges(doc, row));
  if (github.pr) badges.append(badge(doc, github.reviewDecision ?? "undecided"), badge(doc, github.mergeState ?? "unknown"));
  if (row.source && row.source.state !== "live") badges.append(badge(doc, "stale"));
  return [pin, identity, badges, waitSummary(doc, wait)];
}

export function rowDetail(doc, row, { transcript = false } = {}) {
  const { github, target, wait } = row;
  const { pr } = github;
  const checks = checksFor(row);
  const panel = el(doc, "div", "gh-detail");
  const main = el(doc, "div", "gh-main", el(doc, "strong", "", pr?.title),
    el(doc, "div", "", link(doc, targetName(row), pr?.url)));
  if (pr?.headRef || pr?.headSha) main.append(el(doc, "code", "", pr.headRef, " ", pr.headSha?.slice(0, 7)));
  main.append(el(doc, "div", "", target.saved ? "Saved watch " + (target.watchNames ?? []).join(", ") : "Not saved. This row leaves when its waits expire."));
  const sha = checks.verifiedSha?.slice(0, 7);
  main.append(el(doc, "h4", "", "Checks" + (sha ? " for " + sha : "")));
  if (!transcript) main.append(...checkBadges(doc, row));
  if (checks.state === "unverified") main.append(el(doc, "p", "", "Checks for the new commit are not confirmed yet."));
  else if (checks.items.length) main.append(checkList(doc, checks.items, 0, transcript));
  else main.append(el(doc, "p", "", "No checks reported for this commit."));
  const extra = el(doc, "div", "gh-extra");
  if (pr) {
    extra.append(el(doc, "h4", "", "Reviews"), badge(doc, github.reviewDecision ?? "undecided"));
    for (const review of pr.reviews ?? []) {
      extra.append(el(doc, "div", "", link(doc, review.author || "Reviewer", review.url), " ", badge(doc, review.state),
        review.submittedAt ? dualTime(doc, review.submittedAt) : null));
    }
    if (!pr.reviews?.length) extra.append(el(doc, "p", "", "No submitted reviews."));
    if (pr.reviewsTruncated) extra.append(el(doc, "p", "", "Showing latest reviews only."));
    extra.append(el(doc, "h4", "", "Merge"), badge(doc, github.mergeState ?? "unknown"));
    if (github.mergeState === "unknown") extra.append("The relay does not report mergeability yet.");
    if (github.mergeState === "conflicting") extra.append("The branch has conflicts with the base.");
    if (github.mergeState === "blocked") extra.append("A branch rule blocks the merge.");
    if (pr.merged) extra.append(dualTime(doc, pr.merged.at), " ", pr.merged.sha?.slice(0, 7) ?? "", " ", pr.merged.by ?? "");
  }
  extra.append(el(doc, "h4", "", "Waits"));
  if (!wait.items.length) extra.append(waitSummary(doc, wait));
  for (const finished of [false, true]) {
    const group = wait.items.filter(item => (item.phase === "finished") === finished);
    if (group.length) extra.append(el(doc, "small", "", finished ? "Recent" : "Active"));
    for (const item of group) extra.append(waitLine(doc, item, true));
  }
  extra.append(el(doc, "h4", "", "Source · relay"));
  if (row.source && row.source.state !== "live") extra.append("Data is possibly out of date. ");
  const updated = row.updatedAt ?? row.source?.fetchedAt;
  if (updated) extra.append("Last update ", dualTime(doc, updated));
  panel.append(main, extra);
  return panel;
}

export function buildCiWatchCard(doc, card) {
  const rows = card.rows;
  const { counts, label, state } = summary(rows);
  const root = el(doc, "details", "gh-view gh-card");
  root.setAttribute("data-t3-transcript-card", "ci_watch");
  const name = rows.length === 1 ? targetName(rows[0]) : label;
  const title = el(doc, "strong", "gh-ellipsis", name);
  title.title = name;
  const header = el(doc, "summary", "gh-card-header", githubIcon(doc), title, badge(doc, state));
  if (card.source.state !== "live") header.append(badge(doc, "stale"));
  const waits = rows.flatMap(row => row.wait.items);
  const active = waits.filter(wait => wait.phase === "active");
  const finished = waits.filter(wait => wait.phase === "finished" && wait.endedAt);
  const selected = active.length ? active : finished;
  if (selected.length) {
    const start = Math.min(...selected.map(wait => Date.parse(wait.startedAt)));
    const end = active.length ? null : Math.max(...finished.map(wait => Date.parse(wait.endedAt)));
    const clock = el(doc, "span", "gh-duration");
    const tick = () => { clock.textContent = duration((end ?? Date.now()) - start); };
    tick();
    header.append(clock);
    if (active.length) {
      const timer = doc.defaultView.setInterval(() => {
        if (!root.isConnected) doc.defaultView.clearInterval(timer);
        else tick();
      }, 1000);
    }
  }
  const bar = el(doc, "span", "gh-progress");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", countsText(counts) || (state === "unverified" ? "Checks unverified" : "No checks"));
  for (const key of states) {
    if (!counts[key]) continue;
    const segment = el(doc, "span", "gh-" + key);
    segment.style.flexGrow = String(counts[key]);
    segment.title = counts[key] + " " + key;
    bar.append(segment);
  }
  header.append(bar);
  root.append(header);
  root.addEventListener("toggle", () => {
    if (root.open && root.childElementCount === 1) {
      root.append(el(doc, "div", "gh-card-heading", "As of ", dualTime(doc, card.observedAt)));
      for (const row of rows) {
        const [, , badges, waits] = rowHeader(doc, row);
        root.append(el(doc, "div", "gh-card-heading", badges, waits), rowDetail(doc, row, { transcript: true }));
      }
    }
  });
  return root;
}
