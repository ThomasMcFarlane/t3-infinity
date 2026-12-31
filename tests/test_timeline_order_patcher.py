import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path

PATCHER_PATH = Path(__file__).resolve().parents[1] / "src" / "patch-timeline-order.py"

SAMPLE_0117 = (
    "function $pe(e,t){"
    "let c=0,s=new Map,l=[],r=!0,n={visibleTurnItems:[]};"
    "return c===s.size?(r&&l.push(...WY({...e,visibleTurnItems:e.visibleTurnItems.slice(n.visibleTurnItems.length)})),l):null}"
    "function eme(e,t=null){"
    "let n=t===null?null:$pe(e,t);"
    "if(n!==null)return{input:e,entries:n};"
    "let r=WY(e);"
    "if(t===null||!yn(e.attachmentUrlById,t.input.attachmentUrlById))return{input:e,entries:r};"
    "let i=new Map(t.entries.flatMap(e=>e.kind===`message`?[[e.id,e]]:[]));"
    "return{input:e,entries:r.map(e=>{if(e.kind!==`message`||e.projectedItem===void 0)return e;"
    "let t=i.get(e.id);return t?.projectedItem===e.projectedItem?t.attempt===e.attempt?t:{...e,message:t.message}:e})}}"
    "var marker={optimisticMessages:[],anchoredMessages:[],visibleTurnItems:[]};"
)

SAMPLE_0119 = (
    "function Bne(e,t){"
    "let c=0,s=new Map,l=[],r=!0,n={visibleTurnItems:[]};"
    "return c===s.size?(r&&l.push(...Nx({...e,visibleTurnItems:e.visibleTurnItems.slice(n.visibleTurnItems.length)})),l):null}"
    "function Hne(e,t=null){"
    "let n=t===null?null:Bne(e,t);"
    "if(n!==null)return{input:e,entries:n};"
    "let r=Nx(e,t===null?void 0:Vne(e,t));"
    "if(t===null||!Sc(e.attachmentUrlById,t.input.attachmentUrlById))return{input:e,entries:r};"
    "let i=new Map(t.entries.flatMap(e=>e.kind===`message`?[[e.id,e]]:[]));"
    "return{input:e,entries:r.map(e=>{if(e.kind!==`message`||e.projectedItem===void 0)return e;"
    "let t=i.get(e.id);return t?.projectedItem===e.projectedItem?t.attempt===e.attempt?t:{...e,message:t.message}:e})}}"
    "var marker={optimisticMessages:[],anchoredMessages:[],visibleTurnItems:[]};"
)


class TimelineOrderPatcherTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = runpy.run_path(str(PATCHER_PATH))
        cls.transform = staticmethod(cls.mod["transform_timeline_order"])
        cls.matcher = staticmethod(cls.mod["is_timeline_projection_bundle"])
        cls.patch_fn = staticmethod(cls.mod["patch_timeline_order"])

    def _assert_js_syntax(self, code: str):
        with tempfile.NamedTemporaryFile("w", suffix=".mjs", delete=False) as fh:
            fh.write(self.mod["IMPORTS"] + code)
            tmp_path = fh.name
        try:
            subprocess.run(["node", "--check", tmp_path], check=True)
        finally:
            Path(tmp_path).unlink(missing_ok=True)

    def test_patches_0117_shape(self):
        self.assertTrue(self.matcher(SAMPLE_0117))
        patched = self.transform(SAMPLE_0117)
        self.assertEqual(patched.count("normalizeTimelineEntries("), 4)
        self.assertIn("normalizeTimelineEntries(l)):null}", patched)
        self.assertIn("entries:normalizeTimelineEntries(n)}", patched)
        self.assertIn("let r=normalizeTimelineEntries(WY(e));", patched)
        self.assertIn("__t3JevFoldedKey", patched)
        self._assert_js_syntax(patched)

    def test_patches_0119_shape(self):
        self.assertTrue(self.matcher(SAMPLE_0119))
        patched = self.transform(SAMPLE_0119)
        self.assertEqual(patched.count("normalizeTimelineEntries("), 4)
        self.assertIn("normalizeTimelineEntries(l)):null}", patched)
        self.assertIn("entries:normalizeTimelineEntries(n)}", patched)
        self.assertIn("let r=normalizeTimelineEntries(Nx(e,t===null?void 0:Vne(e,t)));", patched)
        self._assert_js_syntax(patched)

    def test_matcher_rejects_unrelated_bundle_with_same_property_names(self):
        unrelated = "const x={optimisticMessages:[],anchoredMessages:[],visibleTurnItems:[]};"
        self.assertFalse(self.matcher(unrelated))

    def test_rejects_missing_incremental_anchor(self):
        only_wrapper = SAMPLE_0117.split("function eme(", 1)[1]
        with self.assertRaises(ValueError):
            self.transform("function eme(" + only_wrapper)

    def test_rejects_missing_wrapper_anchor(self):
        only_inc = SAMPLE_0117.split("function eme(", 1)[0]
        with self.assertRaises(ValueError):
            self.transform(only_inc)

    def test_rejects_duplicate_anchors(self):
        with self.assertRaises(ValueError):
            self.transform(SAMPLE_0117 + SAMPLE_0119)

    def test_registers_module_matcher_and_prefix(self):
        added = []
        patched = []

        def add_module(src, dst):
            added.append((src, dst))

        def patch(name, transforms, prefix="", matcher=None):
            patched.append((name, transforms, prefix, matcher))

        self.patch_fn(patch, add_module)
        self.assertEqual(added, [("timeline-order.mjs", "timeline-order.mjs")])
        self.assertEqual(len(patched), 1)
        self.assertEqual(patched[0][0], "timeline-projection")
        self.assertIn("normalizeTimelineEntries", patched[0][2])
        self.assertTrue(callable(patched[0][3]))


if __name__ == "__main__":
    unittest.main()
