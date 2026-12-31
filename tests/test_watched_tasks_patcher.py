"""Unit tests for src/patch-watched-tasks.py (mo-aenf56)."""

import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUNTIME_PATCHER = runpy.run_path(str(ROOT / "src" / "patch-runtime-versions.py"))
WATCHED_PATCHER = runpy.run_path(str(ROOT / "src" / "patch-watched-tasks.py"))


class WatchedTasksPatcherTest(unittest.TestCase):
    def test_transform_after_runtime_versions_0_1_17(self):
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
        out = WATCHED_PATCHER["transform_watched_tasks"](RUNTIME_PATCHER["transform_chat_details"](sample))
        self.assertIn("const TrialWatchedTasksSection=createWatchedTasksComponent(Z,$.jsx,$.jsxs,null);", out)
        self.assertEqual(
            out.count("(0,$.jsx)(TrialWatchedTasksSection,{threadId:n.threadId,environmentId:n.environmentId})"),
            2,
        )

    def test_transform_after_runtime_versions_0_1_19(self):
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
        out = WATCHED_PATCHER["transform_watched_tasks"](RUNTIME_PATCHER["transform_chat_details"](sample))
        self.assertIn("const TrialWatchedTasksSection=createWatchedTasksComponent(Z,$.jsx,$.jsxs,null);", out)
        self.assertEqual(
            out.count("(0,$.jsx)(TrialWatchedTasksSection,{threadId:n.threadId,environmentId:n.environmentId})"),
            2,
        )

    def test_transform_wires_create_portal_when_present(self):
        sample = (
            "function zF(e){return null}"
            'function PP(e){'
            'const portal=(0,CE.createPortal)(null,document.body);'
            'const a=(0,$.jsx)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
            'className:G(`absolute z-20`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
            'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
            '"data-thread-details-panel":`inline`,children:K});'
            'const b=(0,$.jsx)(`div`,{"data-density":k,"data-thread-details-panel":`popover`,children:K});'
            'return [portal,a,b];}'
        )
        out = WATCHED_PATCHER["transform_watched_tasks"](RUNTIME_PATCHER["transform_chat_details"](sample))
        self.assertIn(
            "const TrialWatchedTasksSection=createWatchedTasksComponent(Z,$.jsx,$.jsxs,{createPortal:CE.createPortal});",
            out,
        )

    def test_transform_errors_on_missing_anchor(self):
        with self.assertRaises(ValueError):
            WATCHED_PATCHER["transform_watched_tasks"]("function other(){}")


if __name__ == "__main__":
    unittest.main()
