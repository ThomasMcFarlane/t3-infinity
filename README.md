# T3 Infinity

T3 Infinity (`t3-infinity`) provides custom frontend patches and an ML-DSA-44
signed asset server for [T3 Code](https://github.com/pingdotgg/t3code) Desktop.

**[T3 Infinity for Android](mobile/README.md)** is an unofficial native fork of T3 Code. T3 Tools, Inc. does not endorse or maintain it and has no affiliation with it.

![Sidebar with permanent Inbox row, line-art section icons, custom group hover menu, and right-anchored New group footer button](docs/images/sidebar-groups.png)

All screenshots and recordings use example projects and threads only.

## Supported T3 Desktop release

This repository targets T3 Desktop nightly `0.1.17-nightly.20261218.6431`
(upstream commit
[`6da2eccc26c15a661ef1247c0630867f341a4308`](https://github.com/pingdotgg/t3code/commit/6da2eccc26c15a661ef1247c0630867f341a4308)).

The asset builder (`src/build-assets.py`) copies an upstream T3 client bundle,
applies all patches with strict single-anchor checks, and writes a SHA-256
asset manifest (`assets.json`). A missing anchor stops the build.

## Features

### Unified reorderable sidebar groups, hover menu, and line-art icons

- **Permanent top `Inbox` row**: stays pinned at the top of the sidebar with a
  tray icon and live connection status, separate from section groups.
- **Unified group model with sticky stacking**: built-in sections (**Pending**,
  **Working**, **Everything else**, **Snoozed**, and **Settled**) and custom
  groups (including the default **Orchestrators** group, which can be renamed,
  re-iconed, or deleted) share one reorderable list with no locked top section.
  Pin any section to stack its header cleanly at the top while scrolling;
  unpinned headers stick directly underneath.
- **Curated grey line-art icons**: every built-in section displays a subtle
  line-art icon, and custom groups support a searchable icon picker (1,700+
  Lucide line-art icons and custom game icons across categories) via
  **Change icon…** or the **New group** modal.
- **Hover `…` section menu**: hover or focus any section header to open the
  `…` popover with **Pin section**, **Compact mode** (single-line rows with
  project icon, truncated title, and status dot), **Hide 'Orchestrator' suffix**
  (per-group toggle), plus **Change icon…**, **Rename**, and **Delete** for
  custom groups.
- **Hover-freeze stability**: hovering over the sidebar freezes section
  re-bucketing so rows never jump under the cursor while you click or drag.
- **Right-anchored `New group` button**: create named custom groups from the
  sidebar footer without cluttering the thread list.

![Animated demo showing the sidebar hover menu, custom group icon picker, compact mode toggle, and sticky section pinning](docs/images/sidebar-groups-demo.gif)

### Per-group thread pinning and intra-group drag-to-sort

- **Drag threads across any group**: drag any thread onto a custom group header
  or empty group drop target to assign it, or remove the override to return it
  to its default section.
- **Persisted intra-group drag-to-sort**: drop a thread above or below another
  row inside the same group using the crisp insertion indicator. Custom order
  persists per group in `localStorage`.
- **Per-group thread pinning**: right-click a thread and select **Pin in group**
  (or **Unpin in group**) to keep priority rows at the top of that specific
  group with a pin indicator, independent of other groups.

![Animated demo showing dragging a thread into a custom group, reordering rows with the insertion line, and pinning a thread at the top of its group](docs/images/sidebar-drag-sort.gif)

### Expandable orchestrator tree and recursive `Show more` / `Show less`

- **Orchestrator grouping across all sections**: new `<name> Orchestrator`
  threads are seeded once into the default **Orchestrators** custom group and
  can be moved freely to any other group or **Everything else** via
  drag-and-drop or the **Move to group** context menu, while continuing to nest
  same-project threads underneath in date-descending order.
- **Hover-only chevron and clean indentation**: hover an orchestrator row to
  reveal its `>` / `v` chevron. Expanded child threads render cleanly indented
  without redundant project icons or `sub` badges.
- **Active child and ancestor highlighting**: selecting a nested child thread
  highlights the active child and applies a subtle ancestor tint to its parent
  chain.
- **Recursive `Show more` / `Show less`**: direct `delegate_task` worker
  subthreads (same-environment and cross-environment) tuck behind an inline
  **Show more** toggle per parent thread and collapse cleanly with **Show less**.
  Collapsed branches still keep the active chat and split-pane chats visible.

![Expanded orchestrator tree showing indented permanent child threads, active child highlight, ancestor tint, and revealed delegate_task worker subthreads](docs/images/sidebar-tree.png)

![Animated demo showing hover-only chevron expansion, selecting a nested child thread, and toggling Show more and Show less for worker subthreads](docs/images/sidebar-tree-demo.gif)

### Split chat panes

- Right-click a sidebar thread and select **Open in new panel** (**Left**,
  **Right**, **Top**, or **Bottom**) to open it beside the current chat.
- Each pane shows one independent chat with its own breadcrumb controls to drag,
  maximise, restore, or close the pane. Closing a pane leaves its agent running.
- Drag the handle left of the project icon in a pane's breadcrumb to the edge
  of another pane to split, or drop in the centre to replace that pane's chat.
- Drag a divider or focus it and use the arrow keys to resize panes. Hold Cmd
  on macOS (Ctrl on other systems) to move all aligned dividers on the same
  line. The workspace saves and restores the layout per Desktop profile.

![Side-by-side two-pane split chat view with independent threads and breadcrumb controls](docs/images/split-panes.png)

![Open two threads in new panels from the sidebar context menu](docs/media/split-panes.gif)

![Drag the dividers to resize panes](docs/media/resize-panes.gif)

![Drag a pane by its breadcrumb handle and drop it in the centre of another pane to replace that chat](docs/media/move-pane.gif)

### Pinned-above-composer widget slot (`t3.widget.v1`)

- Renders a generic `<ComposerWidgetSlot />` directly above each chat pane's
  composer (independent per split pane), 100% dynamically driven by agents at
  runtime.
- Agents can pin inline sandboxed HTML widgets or `http(s)` embed URLs above
  their owning pane's composer via either trusted `html_render` `postMessage`
  (`t3:pin_widget` / `t3:unpin_widget`) or assistant chat directives
  (`[[pin-widget:...]]` / `[[unpin-widget:...]]`, stripped from rendered
  markdown).
- Widgets expand or collapse cleanly above the composer, push the transcript up
  without clipping, persist per thread in `localStorage` across reloads, and
  can draft or submit messages into their owning pane (`t3:draft_message` /
  `t3:send_message`). See [docs/composer-widget-slot.md](docs/composer-widget-slot.md)
  for the full protocol and security rules.

![Live Build Queue widget card pinned directly above the chat composer inside the chat column](docs/images/composer-widget-slot.png)

![Animated demo showing an agent pinning a live Build Queue widget above the composer, updating status, and collapsing and expanding the card](docs/images/composer-widget-slot.gif)

### Agent-to-user reply chips

- Parses line-level `[[reply:id=<id>]]`, `[[reply:"<excerpt>"]]`, and
  `[[reply:id=<id> "<excerpt>"]]` markers in assistant messages (ignoring fenced
  code blocks and suppressing partial markers while streaming) into clickable
  reply chips above each response block.
- Clicking a chip scrolls the timeline to the referenced prior user message and
  highlights the matched excerpt via the CSS Custom Highlight API, falling back
  to pulsing the full message. See [docs/reply-chips.md](docs/reply-chips.md)
  for syntax and examples.

![Assistant response with clickable reply chips referencing and highlighting exact excerpts in the user message](docs/images/reply-chips.png)

![Animated demo showing hovering and clicking assistant reply chips to jump and highlight referenced excerpts in the user message](docs/images/reply-chips-demo.gif)

### Voice input reconnect and auto-reload guard

- **Voice reconnect preservation**: active voice capture stays alive when the
  server reconnects transiently. Audio capture continues locally and
  transcribes once the connection returns; stopping while offline preserves the
  buffered audio for **Retry**.
- **Manual update popup (reload guard)**: when a new frontend version or chunk
  mismatch is detected, the client does not reload automatically (even when
  idle). It displays a non-disruptive floating **New version available** popup
  with **Reload** and dismiss (**×**) controls so typing, voice input, and
  reading are never interrupted. Dismissing keeps that version hidden until a
  newer build is deployed. On T3 Desktop (`window.desktopBridge` /
  `t3code:` protocol), `beforeunload` stays armed even when idle so Electron
  pod-roll `reloadIgnoringCache()` calls are blocked and surface the popup
  instead of wiping the window; only clicking **Reload** or pressing
  Desktop reload shortcuts (`Cmd+R`,
  `Ctrl+R`, `Cmd+Shift+R`, `Ctrl+Shift+R`, `F5`) temporarily bypasses the
  guard (Electron's `QuitHold.ts` also handles `Cmd+Q` in `before-input-event`
  and destroys the window after 1s; `Cmd+Q` is kept as harmless
  belt-and-suspenders). Standard web browsers (`http:` / `https:`) only guard
  `beforeunload` while voice input, an unsent draft, or recent typing is active,
  and shortcut bypasses never disable that guard on web.

![Floating New version available popup with Reload and dismiss buttons deferring reload until the user confirms](docs/images/reload-guard.png)

### Provider ordering

- Use the arrow buttons in **Settings → Providers** to change provider order in
  both Settings and the model picker. The order is saved per environment in
  local browser storage.

![Move a provider down in Settings and see the new order in the model picker](docs/media/provider-order.gif)

## Usage

### Requirements

- Python 3.11+ (for `src/build-assets.py`)
- Node.js 24+ (required for built-in ML-DSA-44 `node:crypto` signing)

### 1. Generate an ML-DSA-44 signing key

Generate a PKCS#8 DER key and base64-encode it into a file:

```bash
node -e '
const { generateKeyPairSync } = require("node:crypto");
const { privateKey } = generateKeyPairSync("ml-dsa-44");
const der = privateKey.export({ format: "der", type: "pkcs8" });
process.stdout.write(der.toString("base64"));
' > signing-key.b64
```

### 2. Build patched assets

```bash
python3 -B src/build-assets.py /path/to/upstream/t3/client ./dist
```

### 3. Run the signed asset server

```bash
ASSET_DIR=./dist \
FRONTEND_HOST="<host>:5173" \
FRONTEND_PORT=5173 \
METRICS_PORT=9464 \
SIGNING_KEY_FILE=./signing-key.b64 \
node src/server.mjs
```

The server prints the ML-DSA-44 public key fingerprint on startup and opens
two ports by default.

- `FRONTEND_PORT` (5173) serves signed assets, `/t3-infinity-config.json`,
  `/t3-infinity-version.json` and the `/@t3code/desktop-frontend` SSE watch.
  Each GET requires a T3 Desktop challenge.
- `METRICS_PORT` (9464) serves `/healthz`, `/readyz`, Prometheus `/metrics`,
  and the optional authenticated diagnostics endpoint (including its CORS
  preflight).

Use the same signing key on all replicas. Desktop checks each signed asset
against the instance ID from its watch. The server hashes the public key for
this ID so that a request can reach a different replica during a rollout.
The update prompt reads `/t3-infinity-version.json` separately. Its version
comes from the build metadata in `index.html` or the SHA-256 of `assets.json`.

On SIGTERM the server closes its watches so the pod can drain.
[T3 Desktop 0.1.17](https://github.com/pingdotgg/t3code/blob/6da2eccc26c15a661ef1247c0630867f341a4308/apps/desktop/src/app/DesktopCustomFrontend.ts#L121-L136)
and [0.1.19](https://github.com/pingdotgg/t3code/blob/1be7e267b44342544bbde1aceb999282330f6e98/apps/desktop/src/app/DesktopCustomFrontend.ts#L121-L136)
request a window reload after a successful reconnect even if the ID is unchanged.

Verify health and signature handshake:

```bash
FRONTEND_HOST="<host>:5173" FRONTEND_PORT=5173 node src/health.mjs
```

### Optional remote bundles

Leave `BUNDLE_STORE_URL` unset to serve local files as above. To update the UI
without restarting the relay, publish a built directory to an HTTP(S) bucket.
Use HTTPS outside trusted networks. Only trusted publishers should have write
access. The relay signs assets which match the store's manifest.

```bash
ASSET_DIR=./dist \
BUNDLE_STORE_URL=https://store.example.com/bundles \
BUNDLE_VERSION=release-123 \
BUNDLE_AUTH_TOKEN_FILE=./write-token \
node src/publish-bundle.mjs
```

Use a fresh release ID for each attempt. The ID accepts letters, digits, dots,
underscores and hyphens, except for `.` and `..`. The publisher accepts
`BUNDLE_AUTH_TOKEN` when no token file is set. It reads the current pointer's
ETag before upload, puts each file from `ASSET_DIR/client` under
`releases/<version>/client/`, then writes `releases/<version>/manifest.json`.
The manifest contains `buildVersion` from the HTML metadata (or the release ID)
and an `assets` array of relative `name`, byte `size` and hex SHA-256 `digest`.

The final PUT replaces `current.json` atomically. For example, the pointer
for this release is

```json
{"version":"release-123","manifest":"releases/release-123/manifest.json","manifestSha256":"<sha256 of the exact manifest bytes>","assetCount":1234}
```

The bucket must support GET, PUT, strong ETags and conditional writes.
New objects use `If-None-Match: *`. Updates to the pointer use `If-Match`.
If another writer wins, check the active release before publishing again.
An interrupted upload can leave unreferenced objects in the bucket.

Set the same `BUNDLE_STORE_URL` on the relay and optionally specify
`BUNDLE_AUTH_TOKEN_FILE` with a read-only Bearer token. The relay checks
`current.json` at startup and uses `If-None-Match` on subsequent polls.
`BUNDLE_POLL_INTERVAL_MS` defaults to 15000 with a minimum of 1000.
`BUNDLE_REQUEST_TIMEOUT_MS` defaults to 15000 per request on both sides.
Redirects are disabled.

The relay checks the exact manifest bytes against `manifestSha256`, checks
`assetCount` and requires `index.html` and its local asset references. Every
JS, MJS and CSS file in the manifest can be an entry point. The relay checks
relative and root-relative module imports, re-exports, literal dynamic imports,
CSS `@import` rules and local `url()` references. It ignores computed module
names and external URLs. References cannot escape the bundle root.
The relay streams each file through SHA-256 verification and reads one script
or stylesheet at a time as text before it switches releases.
The relay retains the manifest and discards the old release's cached files.
It fetches each uncached file again and verifies its size and digest before
signing the response. Keep active release objects available. If a read fails
or the bytes have changed, the relay returns HTTP 502 for that request.

The least recently used cache holds up to 48 MiB of verified files by default.
Set `BUNDLE_CACHE_MAX_BYTES` to change the byte budget or use zero to disable
caching. Allow memory for in-flight responses as well. Each release can contain up to
4096 assets, 64 MiB per file and 256 MiB in total. The pointer and manifest
limits are 8 KiB and 2 MiB. No cache directory is needed.
The relay keeps serving the previous snapshot on failure and retries on the
next poll. A verified local build can serve during startup. Otherwise
`/readyz` on the metrics port returns 503 until the first successful sync.

The Desktop watch stays open and
`/t3-infinity-version.json` returns the new build in its `version` field for
the manual refresh prompt. On the metrics port, `/metrics` reports
`t3_bundle_reload_total` by result (`ok`, `error`, `noop`),
`t3_bundle_last_reload_timestamp_seconds` for the last successful swap and
`t3_bundle_active_assets`.

### 4. Connect T3 Desktop

In T3 Desktop, select **View → Use Custom Frontend** and enter
`http://<host>:5173`. Compare the dialog fingerprint with the fingerprint in
the server startup log before trusting the server.

## Renderer diagnostics

Use `?t3PerfCapture=1` to show the snapshot button. The console hook
`await window.__t3InfinityPerfCapture()` captures five seconds and returns the
report and delivery status. Loading the module starts no observers. Calling
`window.__t3InfinityPerfCapture.start()` arms one two-second long-task
detection window. More than 300 ms of distinct long tasks triggers a snapshot,
with a five-minute cooldown. A visibility change cancels detection.

Capture stays local by default. Inspect the latest snapshot from the button,
console or automatic trigger in `window.__t3InfinityPerf`. Delivery is
`disabled` without both a token and a valid collector URL. The signed Desktop
proxy and frontend listener accept GET requests only.

For private collection, set `perfReportUrl` in `T3_INFINITY_CONFIG_FILE` or
override it with `T3_INFINITY_PERF_REPORT_URL`. The signed
`/t3-infinity-config.json` exposes this URL to the renderer. Use an absolute
HTTP(S) URL to the private metrics listener (default port 9464) ending in
`/t3-infinity-perf-report`, without credentials, query or fragment. Prefer HTTPS.
The session override `window.__T3_INFINITY_PERF_REPORT_URL` takes precedence
over signed config. The `createPerfCapture({ perfReportUrl })` option takes
precedence over both.

Set `PERF_REPORT_ORIGIN` to the exact renderer origin and `PERF_REPORT_TOKEN`
to a private bearer of at least 16 characters. Supply the matching token in
`window.__T3_INFINITY_PERF_TOKEN` only in a trusted diagnostic session. Keep
it out of assets, config and URLs. The metrics listener accepts a CORS
`OPTIONS` preflight and a POST of at most 256 KiB of JSON. Only this listener
serves `GET /t3-infinity-perf-reports`. Reads and writes require the configured
origin and bearer. Each has its own five-second default interval per address.
The server reserves a write slot before it parses the body. It keeps the newest 20 reports
in memory. Sampled self time estimates use the profiler interval and the leaf
frame of each sample. Frame and resource IDs apply within one trace. Browsers
without these performance APIs still report frame timing and active animations.

## Testing

```bash
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -v
```

To run the relay tests with the real Desktop builds, use `src/build-assets.py`
to prepare the `0.1.17` and `0.1.19` output directories under a common parent.
Set `T3_DESKTOP_BUILDS` to that parent when you run `npm test`. The tests omit
the main module and `structured-envelopes.mjs` in turn and check that the relay
continues to serve the previous version on the same Desktop watch connection.

### Mandatory pre-rollout real-browser smoke test

Before merging or rolling out any bundle patch, run the real-browser smoke test
against the built `0.1.17` client bundle to verify `fde` mounts cleanly across
desktop and mobile routes with zero uncaught errors, `ReferenceError`s, or
`console.error` calls:

```bash
UPSTREAM_CLIENT_DIR=/path/to/upstream/t3/client \
CHELATOR_PROFILE_URL=http://<browser-profile-endpoint> \
npm run smoke-test
```

## License

MIT
