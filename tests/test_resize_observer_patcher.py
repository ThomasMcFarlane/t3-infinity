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

    def test_matches_real_0117_and_0119_upstream_bundles_when_present(self):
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
            obs_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["OBSERVE_RESIZE_RE"].search(p.read_text(errors="ignore"))
            ]
            ll_matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["LEGEND_LIST_RO_RE"].search(p.read_text(errors="ignore"))
            ]
            self.assertEqual(len(obs_matches), 1, f"{label}: expected 1 observeResize bundle")
            self.assertEqual(len(ll_matches), 1, f"{label}: expected 1 LegendList RO bundle")
            self.assertIn("requestAnimationFrame(f)", self.mod["patch_observe_resize_bundle"](obs_matches[0].read_text()))
            self.assertIn("requestAnimationFrame(run)", self.mod["patch_legend_list_ro_bundle"](ll_matches[0].read_text()))


if __name__ == "__main__":
    unittest.main()
