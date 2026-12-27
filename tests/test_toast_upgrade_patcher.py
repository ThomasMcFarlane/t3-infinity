import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCHER_PATH = ROOT / "src" / "patch-toast-upgrade.py"


def load_patcher():
    spec = importlib.util.spec_from_file_location("patch_toast_upgrade", PATCHER_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestToastUpgradePatcher(unittest.TestCase):
    def test_real_upstream_bundles_0117_and_0119(self):
        patcher = load_patcher()
        targets = (
            (
                "0.1.17",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client/assets"),
            ),
            (
                "0.1.19",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-infinity/review-pr112-r1/up-0119/client/assets"),
            ),
        )
        checked = 0
        for label, assets_dir in targets:
            if not assets_dir.is_dir():
                continue
            main_src = next(assets_dir.glob("main-*.js")).read_text()
            ow_src = next(assets_dir.glob("ownerWindow-*.js")).read_text()
            sp_src = next(assets_dir.glob("SettingsPanels-*.js")).read_text()

            main_patched = patcher.MAIN_IMPORTS + patcher.transform_main(main_src)
            ow_patched = patcher.OWNER_WINDOW_IMPORTS + patcher.transform_owner_window(ow_src)
            sp_patched = patcher.SETTINGS_IMPORTS + patcher.transform_settings_panels(sp_src)

            self.assertIn("t3NotificationToast:!0", main_patched, f"{label} main must tag notification toast")
            self.assertIn("timeout:0", main_patched, f"{label} main must delegate auto-dismiss timer")
            self.assertIn("trialToastCountdownBar", ow_patched, f"{label} ownerWindow must mount countdown bar")
            self.assertIn("followConfiguredDuration:!0", ow_patched, f"{label} ownerWindow must follow live duration config")
            self.assertIn("trialClearToastPauseState(t.id)", ow_patched, f"{label} ownerWindow must clear pause state on manual close")
            self.assertIn("trialToastSplitActionButton", ow_patched, f"{label} ownerWindow must mount split button")
            self.assertIn('aria-label":`Close notification`', ow_patched, f"{label} ownerWindow must label close button")
            self.assertIn(
                "onPointerEnter:t.data?.t3NotificationToast?()=>trialSetToastHoverPaused(t.id,!0):void 0",
                ow_patched,
                f"{label} ownerWindow must guard hover pause on notification toasts only",
            )
            self.assertIn("trialToastDurationSettingsRow", sp_patched, f"{label} SettingsPanels must render duration row")

            with tempfile.TemporaryDirectory() as tmp:
                for name, content in (
                    (f"main-{label}.mjs", main_patched),
                    (f"ownerWindow-{label}.mjs", ow_patched),
                    (f"SettingsPanels-{label}.mjs", sp_patched),
                ):
                    p = Path(tmp) / name
                    p.write_text(content)
                    res = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True)
                    self.assertEqual(res.returncode, 0, f"{name} failed node --check: {res.stderr}")
            checked += 1

        if checked == 0:
            self.skipTest("No cached upstream 0.1.17/0.1.19 bundles available on this host")

    def test_synthetic_transforms_0117_and_0119(self):
        patcher = load_patcher()
        for label, main_old, ow_parts, sp_old in (
            (
                "0.1.17",
                patcher.V0117_MAIN_TOAST_OLD,
                (
                    patcher.V0117_OW_ROOT_OLD,
                    patcher.V0117_OW_TIMER_OLD,
                    patcher.V0117_OW_CLOSE_OLD,
                    patcher.V0117_OW_W9N_CALL_OLD,
                    patcher.V0117_OW_W9N_SIG_OLD,
                    patcher.V0117_OW_ACTION_OLD,
                ),
                patcher.V0117_SP_OLD,
            ),
            (
                "0.1.19",
                patcher.V0119_MAIN_TOAST_OLD,
                (
                    patcher.V0119_OW_ROOT_OLD,
                    patcher.V0119_OW_TIMER_OLD,
                    patcher.V0119_OW_CLOSE_OLD,
                    patcher.V0119_OW_HIN_CALL_OLD,
                    patcher.V0119_OW_HIN_SIG_OLD,
                    patcher.V0119_OW_ACTION_OLD,
                ),
                patcher.V0119_SP_OLD,
            ),
        ):
            main_out = patcher.transform_main(main_old)
            ow_out = patcher.transform_owner_window(" ".join(ow_parts))
            sp_out = patcher.transform_settings_panels(sp_old)
            self.assertIn("t3NotificationToast:!0", main_out, label)
            self.assertIn("trialToastCountdownBar", ow_out, label)
            self.assertIn("followConfiguredDuration:!0", ow_out, label)
            self.assertIn("trialClearToastPauseState(t.id)", ow_out, label)
            self.assertIn(
                "onPointerEnter:t.data?.t3NotificationToast?()=>trialSetToastHoverPaused(t.id,!0):void 0",
                ow_out,
                label,
            )
            self.assertIn("trialToastSplitActionButton", ow_out, label)
            self.assertIn('aria-label":`Close notification`', ow_out, label)
            self.assertIn("trialToastDurationSettingsRow", sp_out, label)

        with self.assertRaises(ValueError):
            patcher.transform_main("no anchor here")
        with self.assertRaises(ValueError):
            patcher.transform_owner_window("no anchor here")
        with self.assertRaises(ValueError):
            patcher.transform_settings_panels("no anchor here")

    def test_css_injected_in_chat_splits(self):
        chat_splits = (ROOT / "src" / "chat_splits.py").read_text()
        self.assertIn('/assets/toast-upgrade.css', chat_splits)

    def test_build_assets_registers_toast_upgrade(self):
        build_assets = (ROOT / "src" / "build-assets.py").read_text()
        self.assertIn('"toast-upgrade"', build_assets)


if __name__ == "__main__":
    unittest.main()
