import json
import runpy
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCHER = ROOT / "src" / "patch-resize-observer.py"


class ResizeObserverPatcherTest(unittest.TestCase):
    def setUp(self):
        self.mod = runpy.run_path(str(PATCHER))

    def test_observe_resize_defers_flush_sync_to_raf(self):
        sample = (
            "function rn(e){let t=new Map;for(let n of e){t.set(n.sub,[n])}"
            "t.size!==0&&(0,en.flushSync)(()=>{for(let[e,n]of t)if(e.active)"
            "try{e.callback(n)}catch(e){queueMicrotask(()=>{throw e})}})}"
        )
        patched = self.mod["patch_observe_resize_bundle"](sample)
        self.assertIn("requestAnimationFrame(f)", patched)
        # Execute in Node to verify zero synchronous flushSync inside ResizeObserver callback
        js = f"""
        let flushCount = 0;
        let rafQueue = [];
        globalThis.requestAnimationFrame = (cb) => {{ rafQueue.push(cb); return rafQueue.length; }};
        const en = {{ flushSync: (fn) => {{ flushCount += 1; fn(); }} }};
        {patched}
        let called = 0;
        const sub = {{ active: true, callback: () => {{ called += 1; }} }};
        rn([{{ sub }}]);
        const syncState = {{ flushCount, called, rafPending: rafQueue.length }};
        for (const cb of rafQueue.splice(0)) cb();
        const afterRaf = {{ flushCount, called }};
        console.log(JSON.stringify({{ syncState, afterRaf }}));
        """
        out = subprocess.check_output(["node", "-e", js], text=True)
        res = json.loads(out)
        self.assertEqual(res["syncState"], {"flushCount": 0, "called": 0, "rafPending": 1})
        self.assertEqual(res["afterRaf"], {"flushCount": 1, "called": 1})

    def test_legend_list_ro_defers_and_coalesces_to_raf(self):
        sample = (
            "var Yc=null;function Xc(){return Yc||=new ResizeObserver(e=>{"
            "xc(()=>{for(let t of e){let e=Zc.get(t.target);if(e)for(let n of e)n(t)}})"
            "}),Yc}"
        )
        patched = self.mod["patch_legend_list_ro_bundle"](sample)
        self.assertIn("requestAnimationFrame(run)", patched)
        js = f"""
        let batchCalls = 0;
        let received = [];
        let rafQueue = [];
        let roCallback = null;
        globalThis.requestAnimationFrame = (cb) => {{ rafQueue.push(cb); return rafQueue.length; }};
        globalThis.ResizeObserver = class {{ constructor(cb) {{ roCallback = cb; }} observe() {{}} disconnect() {{}} }};
        const Zc = new Map();
        const target = {{ id: "row-1" }};
        Zc.set(target, new Set([(entry) => received.push(entry.height)]));
        function xc(fn) {{ batchCalls += 1; fn(); }}
        {patched}
        Xc();
        roCallback([{{ target, height: 100 }}]);
        roCallback([{{ target, height: 120 }}]);
        const syncState = {{ batchCalls, received: [...received], rafPending: rafQueue.length }};
        for (const cb of rafQueue.splice(0)) cb();
        const afterRaf = {{ batchCalls, received: [...received] }};
        console.log(JSON.stringify({{ syncState, afterRaf }}));
        """
        out = subprocess.check_output(["node", "-e", js], text=True)
        res = json.loads(out)
        self.assertEqual(res["syncState"], {"batchCalls": 0, "received": [], "rafPending": 1})
        self.assertEqual(res["afterRaf"], {"batchCalls": 1, "received": [120]})

    def test_legend_list_layout_ro_defers_and_cancels_on_cleanup(self):
        sample = (
            "function Pl(e,t,n){if(t===null)return;let r=new ResizeObserver(n),"
            "i=t===void 0?void 0:new MutationObserver(a);"
            "function a(){if(r.disconnect(),i?.disconnect(),r.observe(e),t!==void 0)"
            "for(let n=e;n&&n!==t;n=n.parentElement){let e=n.parentElement;"
            "e&&(r.observe(e),i?.observe(e,{childList:!0}));"
            "for(let e=n.previousElementSibling;e;e=e.previousElementSibling)r.observe(e)}n()}"
            "return a(),xl(t)&&t.addEventListener(`resize`,n),"
            "()=>{r.disconnect(),i?.disconnect(),xl(t)&&t.removeEventListener(`resize`,n)}}"
        )
        patched = self.mod["patch_legend_list_layout_ro_bundle"](sample)
        js = f"""
        let roCb = null;
        let rafQueue = new Map();
        let nextRaf = 1;
        let cancelled = [];
        globalThis.requestAnimationFrame = (cb) => {{ const id = nextRaf++; rafQueue.set(id, cb); return id; }};
        globalThis.cancelAnimationFrame = (id) => {{ cancelled.push(id); rafQueue.delete(id); }};
        globalThis.ResizeObserver = class {{ constructor(cb) {{ roCb = cb; }} observe() {{}} disconnect() {{}} }};
        globalThis.MutationObserver = class {{ observe() {{}} disconnect() {{}} }};
        const xl = () => false;
        {patched}
        let calls = 0;
        const dispose = Pl({{ parentElement: null, previousElementSibling: null }}, undefined, () => {{ calls += 1; }});
        const afterMount = calls;
        roCb([]);
        roCb([]);
        const syncState = {{ calls, rafPending: rafQueue.size }};
        for (const cb of [...rafQueue.values()]) cb();
        rafQueue.clear();
        const afterRaf = calls;
        roCb([]);
        dispose();
        console.log(JSON.stringify({{ afterMount, syncState, afterRaf, cancelledCount: cancelled.length, rafRemaining: rafQueue.size }}));
        """
        out = subprocess.check_output(["node", "-e", js], text=True)
        res = json.loads(out)
        self.assertEqual(res["afterMount"], 1)
        self.assertEqual(res["syncState"], {"calls": 1, "rafPending": 1})
        self.assertEqual(res["afterRaf"], 2)
        self.assertEqual(res["cancelledCount"], 1)
        self.assertEqual(res["rafRemaining"], 0)

    def test_scroll_area_viewport_and_content_ro_defer_and_preserve_initial_guard(self):
        sample = (
            "function setupViewport(e,M,F,P,D,u){"
            "let t=!1,n=new ResizeObserver(()=>{if(!t){t=!0;let n=M.current;"
            "if(n[0]===e.clientHeight&&n[1]===e.scrollHeight&&n[2]===e.clientWidth&&n[3]===e.scrollWidth)return}F()});"
            "return n.observe(e),P.start(0,()=>{let t=D(e,{subtree:!0});"
            "t.length!==0&&Promise.allSettled(t.map(e=>e.finished.then(u))).then(F).catch(()=>{})}),"
            "()=>{n.disconnect(),P.clear()}}"
            "function setupContent(l,u,o){"
            "let e=!1,t=new ResizeObserver(()=>{!e&&(e=!0,!u.current)||o()});"
            "return l.current&&t.observe(l.current),()=>{t.disconnect()}}"
        )
        patched = self.mod["patch_scroll_area_ro_bundle"](sample)
        js = f"""
        let roCbs = [];
        let rafQueue = new Map();
        let nextRaf = 1;
        let cancelled = [];
        globalThis.requestAnimationFrame = (cb) => {{ const id = nextRaf++; rafQueue.set(id, cb); return id; }};
        globalThis.cancelAnimationFrame = (id) => {{ cancelled.push(id); rafQueue.delete(id); }};
        globalThis.ResizeObserver = class {{ constructor(cb) {{ roCbs.push(cb); }} observe() {{}} disconnect() {{}} }};
        {patched}
        let vpCalls = 0;
        const el = {{ clientHeight: 100, scrollHeight: 200, clientWidth: 50, scrollWidth: 50 }};
        const disposeVp = setupViewport(el, {{ current: [100, 200, 50, 50] }}, () => {{ vpCalls += 1; }}, {{ start() {{}}, clear() {{}} }}, () => [], () => {{}});
        roCbs[0](); // initial unchanged dimensions -> skipped
        const afterInitialSkip = {{ vpCalls, rafPending: rafQueue.size }};
        roCbs[0](); // second call -> deferred to rAF
        roCbs[0](); // coalesced into same rAF
        const vpSync = {{ vpCalls, rafPending: rafQueue.size }};
        for (const cb of [...rafQueue.values()]) cb();
        rafQueue.clear();
        const vpAfterRaf = vpCalls;

        let ctCalls = 0;
        const disposeCt = setupContent({{ current: {{}} }}, {{ current: false }}, () => {{ ctCalls += 1; }});
        roCbs[1](); // initial call with u.current=false -> skipped
        const ctInitialSkip = {{ ctCalls, rafPending: rafQueue.size }};
        roCbs[1](); // second call -> deferred
        const ctSync = {{ ctCalls, rafPending: rafQueue.size }};
        disposeCt(); // cancels pending rAF before frame fires
        disposeVp();
        console.log(JSON.stringify({{ afterInitialSkip, vpSync, vpAfterRaf, ctInitialSkip, ctSync, cancelledCount: cancelled.length, rafRemaining: rafQueue.size }}));
        """
        out = subprocess.check_output(["node", "-e", js], text=True)
        res = json.loads(out)
        self.assertEqual(res["afterInitialSkip"], {"vpCalls": 0, "rafPending": 0})
        self.assertEqual(res["vpSync"], {"vpCalls": 0, "rafPending": 1})
        self.assertEqual(res["vpAfterRaf"], 1)
        self.assertEqual(res["ctInitialSkip"], {"ctCalls": 0, "rafPending": 0})
        self.assertEqual(res["ctSync"], {"ctCalls": 0, "rafPending": 1})
        self.assertEqual(res["cancelledCount"], 1)
        self.assertEqual(res["rafRemaining"], 0)

    def test_toast_ro_defers_and_coalesces_ro_and_mo_to_raf(self):
        sample = (
            "function setupToast(e,c){"
            "let t=new ResizeObserver(()=>c(!0)),n=new MutationObserver(()=>c(!0));"
            "return t.observe(e),n.observe(e,{childList:!0,subtree:!0,characterData:!0}),"
            "()=>{t.disconnect(),n.disconnect()}}"
        )
        patched = self.mod["patch_toast_ro_bundle"](sample)
        js = f"""
        let roCb = null, moCb = null;
        let rafQueue = new Map();
        let nextRaf = 1;
        let cancelled = [];
        globalThis.requestAnimationFrame = (cb) => {{ const id = nextRaf++; rafQueue.set(id, cb); return id; }};
        globalThis.cancelAnimationFrame = (id) => {{ cancelled.push(id); rafQueue.delete(id); }};
        globalThis.ResizeObserver = class {{ constructor(cb) {{ roCb = cb; }} observe() {{}} disconnect() {{}} }};
        globalThis.MutationObserver = class {{ constructor(cb) {{ moCb = cb; }} observe() {{}} disconnect() {{}} }};
        {patched}
        let calls = 0;
        const dispose = setupToast({{}}, () => {{ calls += 1; }});
        roCb();
        moCb();
        const syncState = {{ calls, rafPending: rafQueue.size }};
        for (const cb of [...rafQueue.values()]) cb();
        rafQueue.clear();
        const afterRaf = calls;
        roCb();
        dispose();
        console.log(JSON.stringify({{ syncState, afterRaf, cancelledCount: cancelled.length }}));
        """
        out = subprocess.check_output(["node", "-e", js], text=True)
        res = json.loads(out)
        self.assertEqual(res["syncState"], {"calls": 0, "rafPending": 1})
        self.assertEqual(res["afterRaf"], 1)
        self.assertEqual(res["cancelledCount"], 1)

    def test_matches_real_0117_and_0119_upstream_bundles_when_present(self):
        checked = 0
        for label, assets_dir in (
            (
                "0.1.17",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client/assets"),
            ),
            (
                "0.1.19",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-infinity/review-pr112-r1/up-0119/client/assets"),
            ),
        ):
            if not assets_dir.is_dir():
                continue
            checked += 1
            obs_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["OBSERVE_RESIZE_RE"].search(p.read_text(errors="ignore"))
            ]
            ll_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["LEGEND_LIST_RO_RE"].search(p.read_text(errors="ignore"))
            ]
            ll_layout_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["LEGEND_LIST_LAYOUT_RO_RE"].search(p.read_text(errors="ignore"))
            ]
            sa_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["SCROLL_AREA_VIEWPORT_RO_RE"].search(p.read_text(errors="ignore"))
            ]
            toast_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["TOAST_RO_RE"].search(p.read_text(errors="ignore"))
            ]
            self.assertEqual(len(obs_matches), 1, f"{label}: expected 1 observeResize bundle")
            self.assertEqual(len(ll_matches), 1, f"{label}: expected 1 LegendList RO bundle")
            self.assertEqual(len(ll_layout_matches), 1, f"{label}: expected 1 LegendList layout RO bundle")
            self.assertEqual(ll_matches[0], ll_layout_matches[0], f"{label}: LegendList ROs should live in same bundle")
            self.assertEqual(len(sa_matches), 1, f"{label}: expected 1 ScrollArea RO bundle")
            self.assertEqual(len(toast_matches), 1, f"{label}: expected 1 Toast RO bundle")
            self.assertIn("requestAnimationFrame(f)", self.mod["patch_observe_resize_bundle"](obs_matches[0].read_text()))
            ll_patched = self.mod["patch_legend_list_layout_ro_bundle"](
                self.mod["patch_legend_list_ro_bundle"](ll_matches[0].read_text())
            )
            self.assertIn("requestAnimationFrame(run)", ll_patched)
            self.assertIn("requestAnimationFrame(_rn)", ll_patched)
            self.assertIn("requestAnimationFrame(_rn)", self.mod["patch_scroll_area_ro_bundle"](sa_matches[0].read_text()))
            self.assertIn("requestAnimationFrame(_rn)", self.mod["patch_toast_ro_bundle"](toast_matches[0].read_text()))
        if checked == 0:
            self.skipTest("no local 0.1.17/0.1.19 upstream bundles available")


if __name__ == "__main__":
    unittest.main()
