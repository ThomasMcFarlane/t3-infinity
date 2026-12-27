import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCHER = ROOT / "src" / "patch-legacy-pill-toggle.py"


class LegacyPillTogglePatcherTests(unittest.TestCase):
    def test_registers_module_and_patches_labs_bundle(self):
        mod = runpy.run_path(str(PATCHER))
        added = []
        patched = []

        def add_module(source, target):
            added.append((source, target))

        def patch_bundle(name, replacements, *, prefix="", matcher=None):
            patched.append((name, replacements, prefix, matcher))

        mod["patch_legacy_pill_toggle"](patch_bundle, add_module)
        self.assertEqual(added, [("legacy-pill-toggle.mjs", "legacy-pill-toggle.mjs")])
        self.assertEqual([item[0] for item in patched], ["_chat.settings.labs"])
        self.assertIn("./legacy-pill-toggle.mjs", patched[0][2])

    def test_transform_labs_real_0117_and_0119_bundles(self):
        mod = runpy.run_path(str(PATCHER))
        transform = mod["transform_labs"]
        prefix = mod["LABS_IMPORTS"]

        bundles = [
            (
                "0.1.17",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client/assets/_chat.settings.labs-ClMiTE7e.js"),
            ),
            (
                "0.1.19",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-infinity/review-pr112-r1/up-0119/client/assets/_chat.settings.labs-CyXX-OUu.js"),
            ),
        ]

        checked = 0
        for label, path in bundles:
            if not path.is_file():
                continue
            with self.subTest(version=label):
                source = path.read_text(encoding="utf-8")
                output = prefix + transform(source)
                self.assertIn("TrialLegacyMomentoPillSetting", output)
                self.assertIn("trialCreateLegacyMomentoPillSettingRow", output)
                self.assertIn("trialGetLegacyMomentoPillStore", output)
                if label == "0.1.17":
                    self.assertIn("React:G,jsx:K.jsx,SettingsRow:B,Switch:y", output)
                else:
                    self.assertIn("Hq as TrialReactMod", output)
                    self.assertIn("React:e(TrialReactMod(),1),jsx:G.jsx,SettingsRow:I,Switch:D", output)
                with tempfile.NamedTemporaryFile(suffix=".mjs", mode="w", encoding="utf-8") as tmp:
                    tmp.write(output)
                    tmp.flush()
                    res = subprocess.run(["node", "--check", tmp.name], capture_output=True, text=True)
                    self.assertEqual(res.returncode, 0, res.stderr)
                checked += 1

        if checked == 0:
            self.skipTest("No upstream 0.1.17/0.1.19 _chat.settings.labs bundles present locally")


if __name__ == "__main__":
    unittest.main()
