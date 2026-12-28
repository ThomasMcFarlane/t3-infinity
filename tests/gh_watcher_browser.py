"""Run from the repository root with CHELATOR_PROFILE_URL pointing at Firefox.

python3 tests/gh_watcher_browser.py <built-client-directory> <screenshot-directory>
"""

import base64
import copy
import functools
import hashlib
import json
import os
from pathlib import Path
import queue
import runpy
import subprocess
import sys
import threading
import time
from urllib.parse import unquote

smoke = runpy.run_path("scripts/smoke-test-built-bundle.py")
http = smoke["http_json"]


class Handler(smoke["MockT3Handler"]):
    def do_GET(self):
        if self.path != "/events":
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        stream = queue.Queue()
        self.server.streams.put(stream)
        try:
            while (event := stream.get(timeout=30)) is not None:
                event_id = f"{event['generation']}:{event['sequence']}"
                frame = f"event: {event['type']}\nid: {event_id}\ndata: {json.dumps(event)}\n\n"
                self.wfile.write(frame.encode())
                self.wfile.flush()
        except (OSError, queue.Empty):
            return


def check(ctx, server, theme, output):
    def command(path, **args):
        return http("POST" if args else "GET", ctx["webdriverUrl"] + path, args or None,
                    headers={"Authorization": "Bearer " + ctx["token"]})["value"]

    def js(script, *args):
        return command("/execute/sync", script=script, args=args)

    def until(condition):
        deadline = time.monotonic() + 12
        while not js(f"return Boolean({condition})"):
            if time.monotonic() >= deadline:
                raise AssertionError(condition)
            time.sleep(0.05)

    def shot(name):
        assert js("return document.documentElement.classList.contains(arguments[0])", theme)
        (output / f"{theme}-{name}.png").write_bytes(base64.b64decode(command("/screenshot")))

    host, port = server.server_address
    command("/window/rect", width=1280, height=900)
    command("/url", url=f"http://{host}:{port}/")
    # Let the app apply its saved appearance before selecting a test theme.
    until("""document.querySelector('[data-sidebar="sidebar"], [data-slot="sidebar"], .t3-footer-new-group-item, ul[role="presentation"]')""")
    js("""
        const html = document.documentElement;
        html.classList.remove("dark", "light");
        html.classList.add(arguments[0]);
        html.dataset.theme = html.style.colorScheme = arguments[0];
        const panel = document.createElement("div");
        panel.className = "gh-view gh-footer";
        panel.style.cssText = "position:fixed;bottom:0;left:0;background:var(--background);z-index:2147483647";
        document.body.append(panel);
        window.widget = panel;
        window.clicks = [];
        panel.addEventListener("click", e => {
          const a = e.target.closest("a");
          if (a) { e.preventDefault(); e.stopImmediatePropagation(); clicks.push(a.href); }
        }, true);
        import("/assets/gh-watcher-widget.mjs").then(({mountGhWatcher}) => {
          window.stopWidget = mountGhWatcher(panel, "/events");
        });
    """, theme)
    initial = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        'import {workflowSnapshot} from "./tests/gh-watcher-fixture.mjs"; console.log(JSON.stringify(workflowSnapshot()))',
    ]))
    row = initial["rows"][0]
    build, deploy = row["github"]["checks"]["items"]
    stream = server.streams.get(timeout=12)
    stream.put(initial)
    until("widget.dataset.status === 'Live'")
    js("""
        widget.querySelector(".gh-pill").click();
        widget.querySelector(".gh-row").click();
        widget.querySelector(".gh-checks a").focus();
    """)
    assert js("return document.activeElement.href") == build["url"]
    shot("focused")
    updated = copy.deepcopy(row)
    checks = updated["github"]["checks"]
    checks["state"] = "pending"
    checks["counts"].update(failed=0, passed=1, pending=1, skipped=0, neutral=0)
    workflow = checks["items"][0]
    workflow["state"] = workflow["jobs"][0]["state"] = workflow["jobs"][0]["steps"][0]["state"] = "passed"
    stream.put(dict(type="upsert", schemaVersion=1, generation="r2", sequence=2,
                    observedAt=initial["observedAt"], row=updated))
    until(f"widget.querySelector('.gh-checks a').href === {json.dumps(deploy['url'])}")
    assert js("return document.activeElement.href") == build["url"]
    shot("reordered")
    keys = [{"type": action, "value": "\ue007"} for action in ("keyDown", "keyUp")]
    command("/actions", actions=[{"type": "key", "id": "keyboard", "actions": keys}])
    assert js("return clicks") == [build["url"]]
    print(theme, "Enter activated", build["url"])

    latest = copy.deepcopy(row)
    latest["github"]["pr"]["headSha"] = "123456789"
    stream.put(dict(initial, sequence=6, rows=[latest]))
    until("widget.querySelector('.gh-row').textContent.includes('Checks unverified for 1234567')")
    assert js("return document.activeElement === widget.querySelector('.gh-row')")
    shot("new-head")
    stream.put(None)
    until("widget.dataset.status === 'Offline'")
    replay = server.streams.get(timeout=12)
    replay.put(initial)
    # A new connection proves the replay was processed and rejected.
    fresh = server.streams.get(timeout=12)
    replay.put(None)
    assert js("return widget.dataset.status") != "Live"
    assert js("return widget.querySelectorAll('.gh-row').length") == 1
    assert js("return widget.querySelector('.gh-row').textContent.includes('Checks unverified for 1234567')")
    assert js("return !widget.querySelector('.gh-checks')")
    shot("replay")
    fresh.put(dict(initial, generation="r3", rows=initial["rows"][1:]))
    until("widget.dataset.status === 'Live' && widget.querySelectorAll('.gh-row').length === 2")
    shot("restart")
    print(theme, "r2:6 retained after r2:1 replay, r3:1 accepted", js("return navigator.userAgent"))
    js("stopWidget()")
    fresh.put(None)


def main(client, output):
    output.mkdir(parents=True, exist_ok=True)
    Handler.client_dir = client
    handler = functools.partial(Handler, directory=str(client))
    profile = os.environ["CHELATOR_PROFILE_URL"].rstrip("/")
    thread = unquote(os.environ.get("T3CODE_THREAD_ID", f"gh-watcher-{os.getpid()}"))
    holder = "watcher-" + hashlib.sha256(thread.encode()).hexdigest()
    lease = f"{profile}/lease/{holder}"
    port = int(os.environ.get("SMOKE_BIND_PORT", "8967"))
    with smoke["ThreadingTCPServer"]((smoke["detect_bind_host"](""), port), handler) as server:
        server.streams = queue.Queue()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        http("POST", profile + "/lease", dict(holder=holder, threadId=thread, ttlSeconds=180))
        try:
            http("POST", profile + "/start", {})
            ctx = http("POST", lease + "/context", {})
            try:
                for theme in ("light", "dark"):
                    check(ctx, server, theme, output)
            finally:
                http("DELETE", ctx["webdriverUrl"], headers={"Authorization": "Bearer " + ctx["token"]})
        finally:
            http("DELETE", lease)
            server.shutdown()


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
