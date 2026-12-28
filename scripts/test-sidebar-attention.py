"""Run the sidebar lifecycle cases in Chelator Firefox.

Set CHELATOR_PROFILE_URL and T3CODE_THREAD_ID. If the profile can only reach
a specific port, set SIDEBAR_TEST_PORT. Pass each built client directory
as an argument. The mock server only substitutes the shell and detail inputs
in memory, so the normal React subscriptions and badge renderer run unchanged.
"""

import contextlib
import functools
import importlib.util
import os
from pathlib import Path
import sys
import threading
import time
import urllib.error
import urllib.parse


spec = importlib.util.spec_from_file_location("smoke", Path(__file__).with_name("smoke-test-built-bundle.py"))
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def fixture_bundle(code):
    # The two pinned clients have different compiled atom and registry names.
    if "km.threadShellsAtom" in code:
        atom, get, registry, shells, projects = "oo", "vf", "Y", "km", "g_"
        inputs = "km.threadShellsAtom,$d.connectedEnvironmentIdsAtom,E1.quietThreadAtom,$d.environmentIdsAtom,void 0,g_.projectsAtom"
        changes = [
            ("Qt=yg(Yt)", "Qt=(yg(Yt),vf(testRows))"),
            ("let nt=Yo().filter(tt)", "let nt=(Yo(),vf(testConnected)).filter(tt)"),
        ]
    else:
        atom, get, registry, shells, projects = "Vf", "oi", "X", "Qm", "lg"
        inputs = "Qm.threadShellsAtom,yl.connectedEnvironmentIdsAtom,Gm.quietThreadAtom,yl.environmentIdsAtom,void 0,lg.projectsAtom"
        changes = [
            ("nn=Kee($t)", "nn=(Kee($t),oi(testRows))"),
            ("connectedEnvironmentIds:st,optimisticDrop:We,threads:cn",
             "connectedEnvironmentIds:oi(testConnected),optimisticDrop:We,threads:cn"),
        ]
    setup = f"""
    const testRows={atom}(window.initialRows),testConnected={atom}(["e"]),testProjects={atom}(["No project","Tasks"].map(title=>({{
      environmentId:"e",id:title,title,name:title,workspaceRoot:"/w/"+title,scripts:[]
    }}))),
          testDetail={atom}(null),testEmpty={atom}(null),testKnown={atom}(["e"]);
    window.setRows=rows=>{registry}.set(testRows,rows);
    window.connect=ids=>{registry}.set(testConnected,ids);
    window.detail=value=>{registry}.set(testDetail,value);
    """
    changes.extend([
        (f"return {get}({shells}.threadShellsAtom);}}", f"return {get}(testRows);}}"),
        (f"return {get}({projects}.projectsAtom);}}", f"return {get}(testProjects);}}"),
        ("const trialPendingAtom=", setup + "const trialPendingAtom="),
        (inputs, 'testRows,testConnected,ref=>ref.threadId==="work"?testDetail:testEmpty,testKnown,void 0,testProjects'),
    ])
    for before, after in changes:
        if code.count(before) != 1:
            raise ValueError(f"Unexpected sidebar bundle signature {before!r}")
        code = code.replace(before, after)
    return code.encode()


@contextlib.contextmanager
def firefox():
    profile = os.environ["CHELATOR_PROFILE_URL"].rstrip("/")
    tid = urllib.parse.unquote(os.environ["T3CODE_THREAD_ID"])
    holder = "t3-" + tid
    lease = profile + "/lease/" + urllib.parse.quote(holder, safe="")
    request = smoke.http_json
    with contextlib.ExitStack() as stack:
        request("POST", profile + "/lease", {"threadId": tid, "holder": holder, "ttlSeconds": 180})
        stack.callback(request, "DELETE", lease)
        request("POST", profile + "/start", {})
        deadline = time.monotonic() + 120
        while True:
            try:
                context = request("POST", lease + "/context", {})
                break
            except urllib.error.HTTPError as error:
                if error.code != 503 or time.monotonic() >= deadline:
                    raise
                time.sleep(1)
        url = context["webdriverUrl"]
        headers = {"Authorization": "Bearer " + context["token"]}
        stack.callback(request, "DELETE", url, headers=headers)

        def post(path, **payload):
            result = request("POST", url + path, payload, headers)["value"]
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result["message"])
            return result

        yield post


SETUP = """
(() => {
const iso = ms => new Date(ms).toISOString();
const now = Date.now() - 30000;
const row = (id, title) => ({
  id, title, environmentId:"e", projectId:id==="inbox"?"No project":"Tasks", source:{id,title,projectId:id==="inbox"?"No project":"Tasks"},
  createdAt:iso(now), updatedAt:iso(now), lastActivityAt:iso(now), latestUserMessageAt:iso(now),
  archivedAt:null, settledOverride:null, settledAt:null, snoozedAt:null, snoozedUntil:null, pinnedAt:null, status:"idle",
  runtime:null, session:null, latestRun:null, latestTurn:null, branch:null, worktreePath:null, group:null,
  delegatedFrom:null, handoff:null, issues:[], links:[], pendingRequestCount:0, pendingGuestMessageCount:0,
  pendingSubagentRequest:null, interactionMode:"default", runtimeMode:"full-access", hasPendingApprovals:false,
  tags:[], pullRequests:[], linkedPullRequests:[], providerThreads:[], providerInstanceHistory:[],
  providerInstanceId:"codex", modelSelection:{instanceId:"codex",model:"m"},
  lineage:{parentThreadId:null,relationshipToParent:null,rootThreadId:id}, hasPendingUserInput:true
});
const inbox = row("inbox", "Inbox"), work = row("work", "Work");
window.request = (id, offset=0) => ({id,kind:"user_input",status:"pending",createdAt:iso(now+offset)});
window.shell = (id, settled=false, offset=0) => setRows([inbox, {
  ...work, updatedAt:iso(now+offset), settledOverride:settled?"settled":null,
  source:{...work.source,pendingRuntimeRequest:id?request(id,offset):null}
}]);
window.show = (requests, offset=0) => detail({projection:{
  thread:{id:"work",title:"Work"},runtimeRequests:requests,turnItems:[],messages:[],runs:[],updatedAt:iso(now+offset)
}});
window.question = {chatKey:"e:work",state:"needs_input",questionId:"a"};
window.approval = {chatKey:"e:work",state:"needs_approval",approvalId:"b"};
import("/assets/widget-attention.mjs").then(m=>{
  window.send = (items,mode="replace") => m.getWidgetAttentionStore().applyMessage("feed",{
    protocol:m.WIDGET_PROTOCOL,type:"t3:widget_attention",mode,items
  });
});
window.initialRows = [inbox,work];
})();
"""

READ = """
const kind = id => {
  const row = document.querySelector('[data-thread-item="e:'+id+'"]');
  return row ? row.querySelector('.t3-attention-icons')?.dataset.t3AttentionKind ?? null : "absent";
};
return [kind("work"), kind("inbox"), document.documentElement.classList.contains("dark"),
  ...window.__t3SmokeErrors,...window.__t3SmokeConsoleErrors];
"""


def run_cases(post, origin, theme):
    def js(script):
        return post("/execute/sync", script=script, args=[])

    def expect(action, work, inbox=None):
        js(action)
        expected = [work, work if inbox is None and work != "absent" else inbox, theme == "dark"]
        deadline = time.monotonic() + 5
        while True:
            time.sleep(0.1)
            actual = js(READ)
            if actual == expected:
                return
            if time.monotonic() >= deadline:
                raise AssertionError((theme, action[:80], expected, actual, js("return document.body.innerText.slice(0,400)")))

    post("/url", url=origin + "/?theme=" + theme)
    assert "Firefox/" in js("return navigator.userAgent")
    expect("void 0", None)
    expect("send([question,approval])", "both")
    expect('send([{...question,status:"answered"}],"patch")', "approval")
    expect('send([{...question,questionId:"new"}])', "input")
    expect('send([{...question,status:"answered"}],"patch")', "input")
    expect('send([]);shell("first");show([request("first")])', "input")
    expect("show([],1000)", None)
    expect("detail(null);connect([]);setRows([])", "absent", "absent")
    expect('connect(["e"])', "absent", "absent")
    expect('shell("first")', None)
    expect("setRows([])", "absent", "absent")
    expect('shell("first")', None)
    expect('show([request("first")],500)', None)
    expect("detail(null)", None)
    expect('show([],1000);shell("later",false,2000)', "input")
    expect("detail(null)", "input")
    expect('show([request("later",2000)],3000)', "input")
    expect('shell("later",true,2000)', "absent")
    expect('shell("timed",false,4000);show([{...request("timed",4000),expiresAt:Date.now()+1500}],4500)', "input")
    expect("void 0", None)
    expect("detail(null)", None)
    expect('shell("offline",false,5000);show([{...request("offline",5000),expiresAt:Date.now()+1500}],5500)', "input")
    expect("detail(null)", "input")
    expect("void 0", None)
    expect('shell("offline",false,5000)', None)


def run(client, post):
    main, = (client / "assets").glob("main-*.js")
    code = main.read_text()
    bundle = fixture_bundle(code)

    class Handler(smoke.MockT3Handler):
        client_dir = client
        server_version = "0.1.17-nightly.20261218.6431" if "km.threadShellsAtom" in code else "0.1.19-nightly.20261226.6820"

        def do_GET(self):
            if self.path.partition("?")[0] != "/assets/" + main.name:
                return super().do_GET()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(len(bundle)))
            self.end_headers()
            self.wfile.write(bundle)

    host = smoke.detect_bind_host("")
    handler = functools.partial(Handler, directory=str(client))
    port = int(os.environ.get("SIDEBAR_TEST_PORT", "0"))
    with smoke.ThreadingTCPServer((host, port), handler) as server, contextlib.ExitStack() as stack:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        for theme in ("light", "dark"):
            run_cases(post, f"http://{host}:{server.server_address[1]}", theme)
            print(Handler.server_version, theme, "passed", flush=True)


if __name__ == "__main__":
    if not sys.argv[1:]:
        sys.exit("Specify the built client directories")
    smoke.ERROR_HOOK = "<script>localStorage.clear()</script>" + smoke.ERROR_HOOK + """<script>
    const theme=new URLSearchParams(location.search).get("theme");
    localStorage.setItem("t3code:sidebar:section-expanded:v1", JSON.stringify({pending:true,everything:true}));
    localStorage.setItem("t3code:theme", theme);
    localStorage.setItem("t3code:theme-follow-system", "false");
    localStorage.setItem("t3code:theme-appearance-mode", theme);
    """ + SETUP + "</script>"
    with firefox() as post:
        post("/window/rect", width=1120, height=870)
        for directory in sys.argv[1:]:
            run(Path(directory), post)
