"""Unit tests for src/patch-runtime-versions.py (mo-eqr79r)."""

import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCHER = runpy.run_path(str(ROOT / "src" / "patch-runtime-versions.py"))


class RuntimeVersionsPatcherTest(unittest.TestCase):
    def test_transform_main_tooltip(self):
        sample = (
            "function lY(e){return (0,Q.jsxs)(w,{title:n.title,footer:T,"
            "children:[E,D,O,k,A,j,M,N,P,F]})}"
        )
        out = PATCHER["transform_main_tooltip"](sample)
        self.assertIn("createRuntimeTooltipComponent(Z,Q.jsx)", out)
        self.assertIn("(0,Q.jsx)(TrialRuntimeTooltipSummary,{threadId:n.id,environmentId:n.environmentId})", out)

    def test_transform_chat_details(self):
        sample = (
            "function zF(e){return null}"
            'function PP(e){'
            'const a=(0,$.jsx)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
            'className:G(`absolute z-20`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
            'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
            '"data-thread-details-panel":`inline`,children:K});'
            'const b=(0,$.jsx)(`div`,{"data-density":k,"data-thread-details-panel":`popover`,children:K});'
            'return [a,b];}'
        )
        out = PATCHER["transform_chat_details"](sample)
        self.assertIn("createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,null)", out)
        self.assertIn("t3-rt-panel-stack absolute z-20 flex flex-col gap-2", out)
        self.assertIn("t3-rt-panel-stack flex flex-col gap-2", out)
        self.assertEqual(
            out.count("(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId})"),
            2,
        )

    def test_transform_main_tooltip_0_1_19(self):
        sample = (
            "function MG(e){return (0,Q.jsxs)(w,{title:n.title,footer:T,"
            "children:[E,D,O,k,A,j,M,N,P,F]})}"
        )
        out = PATCHER["transform_main_tooltip"](sample)
        self.assertIn("createRuntimeTooltipComponent(Z,Q.jsx)", out)
        self.assertIn("(0,Q.jsx)(TrialRuntimeTooltipSummary,{threadId:n.id,environmentId:n.environmentId})", out)

    def test_transform_chat_details_0_1_19(self):
        sample = (
            "function yF(e){return null}"
            'function PP(e){'
            'const a=(0,$.jsx)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
            'className:Ds(`absolute z-20`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
            'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
            '"data-thread-details-panel":`inline`,children:G});'
            'const b=(0,$.jsx)(`div`,{"data-density":k,"data-thread-details-panel":`popover`,children:G});'
            'return [a,b];}'
        )
        out = PATCHER["transform_chat_details"](sample)
        self.assertIn("createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,null)", out)
        self.assertIn("t3-rt-panel-stack absolute z-20 flex flex-col gap-2", out)
        self.assertIn("t3-rt-panel-stack flex flex-col gap-2", out)
        self.assertEqual(
            out.count("(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId})"),
            2,
        )

    def test_tooltip_memo_tracks_the_thread_when_the_title_is_unchanged(self):
        sample = (
            "function MG(e){return t[49]!==n.title?(I=(0,Q.jsxs)(w,{title:n.title,footer:T,"
            "children:[E,D,O,k,A,j,M,N,P,F]}),t[49]=n.title,t[50]=I):I=t[50]}"
            "function lY(e){return e.split(' ')}"
        )
        out = PATCHER["transform_main_tooltip"](sample)
        self.assertIn("createRuntimeTooltipComponent(Z,Q.jsx);\nfunction MG(e)", out)
        self.assertIn("t[49]!==n?", out)
        self.assertIn("t[49]=n,", out)

    def test_transform_errors_on_missing_anchor(self):
        with self.assertRaises(ValueError):
            PATCHER["transform_main_tooltip"]("function other(){}")
        with self.assertRaises(ValueError):
            PATCHER["transform_chat_details"]("function other(){}")


if __name__ == "__main__":
    unittest.main()
