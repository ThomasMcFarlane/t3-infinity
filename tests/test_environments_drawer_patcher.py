import importlib.util
from pathlib import Path
import unittest

SRC_DIR = Path(__file__).resolve().parent.parent / "src"
PATCHER_PATH = SRC_DIR / "patch-environments-drawer.py"
spec = importlib.util.spec_from_file_location("patch_environments_drawer", PATCHER_PATH)
patch_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch_mod)


class EnvironmentsDrawerPatcherTests(unittest.TestCase):
    def test_patches_real_upstream_0117_and_0119_bundles(self):
        bundles = [
            (
                "0.1.17",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client/assets"),
                "TrialEnvironmentsFooterToggle",
                "TrialPersistentEnvironmentsPanel",
                "T=(0,Q.jsx)(ose,{})",
            ),
            (
                "0.1.19",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-infinity/review-pr112-r1/up-0119/client/assets"),
                "TrialEnvironmentsFooterToggle",
                "TrialPersistentEnvironmentsPanel",
                "O=(0,Q.jsx)(XW,{})",
            ),
        ]
        tested = 0
        for label, assets_dir, toggle_sym, panel_sym, removed_overload in bundles:
            main_files = list(assets_dir.glob("main-*.js"))
            if not main_files:
                continue
            tested += 1
            raw = main_files[0].read_text()
            patched = patch_mod.transform_main(raw)
            self.assertIn(toggle_sym, patched, f"{label} missing footer toggle")
            self.assertIn(panel_sym, patched, f"{label} missing persistent panel")
            self.assertIn("TRIAL_ENV_POPOVER_OPEN_KEY", patched, f"{label} missing popover persistence")
            self.assertNotIn(removed_overload, patched, f"{label} still mounts standalone overload button")
            if label == "0.1.19":
                self.assertIn("usePrimaryEnvironmentId:bf", patched, "0.1.19 must bind bf primary hook")
        if tested == 0:
            self.skipTest("Upstream 0.1.17/0.1.19 bundles not present on this host")

    def test_patch_environments_drawer_registers_modules(self):
        calls = []
        modules = []

        def fake_patch_bundle(name, replacements, *, prefix=""):
            calls.append((name, len(replacements), prefix))

        def fake_add_module(src, dst):
            modules.append((src, dst))

        patch_mod.patch_environments_drawer(fake_patch_bundle, fake_add_module)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], "main")
        self.assertIn("environments-drawer.mjs", calls[0][2])
        self.assertIn(("environments-drawer.mjs", "environments-drawer.mjs"), modules)
        self.assertIn(("environments-drawer.css", "environments-drawer.css"), modules)


if __name__ == "__main__":
    unittest.main()
