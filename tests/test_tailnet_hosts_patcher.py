import json
import runpy
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCHER = ROOT / "src" / "patch-tailnet-hosts.py"


class TailnetHostsPatcherTest(unittest.TestCase):
    def setUp(self):
        self.mod = runpy.run_path(str(PATCHER))

    def _run_patched(self, sample: str, fn_name: str, cases: list[dict]) -> list[bool]:
        patched = self.mod["patch_direct_upload_connection_bundle"](sample)
        js = f"""
        function directKind(hostname, tailscale = false) {{
          const h = hostname.toLowerCase();
          if (h === "localhost" || h === "127.0.0.1") return "loopback";
          if (tailscale || h.endsWith(".ts.net")) return "tailnet";
          if (h.endsWith(".lan")) return "lan";
          return "public";
        }}
        {patched}
        const cases = {json.dumps(cases)};
        const out = cases.map((c) => {fn_name}(c.conn, c.tailscalePeer));
        console.log(JSON.stringify(out));
        """
        out = subprocess.check_output(["node", "-e", js], text=True)
        return json.loads(out)

    def test_strict_hostname_and_protocol_validation_backticks(self):
        sample = (
            "function Ab(e,t=!1){let n=e?.target._tag;"
            "if(n!==`PrimaryConnectionTarget`&&n!==`BearerConnectionTarget`)return!1;"
            "try{let r=directKind(new URL(e.httpBaseUrl).hostname,t);"
            "return r===`loopback`||r===`lan`||r===`tailnet`||r===`vpn`}"
            "catch{return!1}}"
        )
        cases = [
            # Allowed: strict https://*.dynacom.dev and https://dynacom.dev
            {"conn": {"target": {"_tag": "PrimaryConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev/"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://t3.hq1.dynacom.dev:443/api"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://dynacom.dev"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://T3.HQ0.DYNACOM.DEV/"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev./"}, "expected": True},
            # Upstream behavior preserved for existing direct routes
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "http://127.0.0.1:3773/"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://node.ts.net/"}, "expected": True},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://custom.example/"}, "tailscalePeer": True, "expected": True},
            # Rejected: non-HTTPS schemes
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "http://t3.hq0.dynacom.dev"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "http://dynacom.dev/"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "ws://t3.hq0.dynacom.dev/"}, "expected": False},
            # Rejected: lookalike / substring / credential / query / fragment spoofing
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://evil-dynacom.dev"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://dynacom.dev.attacker.com"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev.attacker.com/"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://dynacom.dev@attacker.com/"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://attacker.com/?next=t3.hq0.dynacom.dev"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://attacker.com/#t3.hq0.dynacom.dev"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev../"}, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "https://example.com"}, "expected": False},
            # Rejected: non-direct connection target tags
            {"conn": {"target": {"_tag": "RelayConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev"}, "expected": False},
            {"conn": {"target": {"_tag": "SshConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev"}, "expected": False},
            # Rejected: null / malformed URL
            {"conn": None, "expected": False},
            {"conn": {"target": {"_tag": "BearerConnectionTarget"}, "httpBaseUrl": "not-a-url"}, "expected": False},
        ]
        actual = self._run_patched(
            sample,
            "Ab",
            [{"conn": c["conn"], "tailscalePeer": c.get("tailscalePeer", False)} for c in cases],
        )
        for case, got in zip(cases, actual):
            self.assertEqual(got, case["expected"], f"Case failed: {case}")

    def test_matches_double_quoted_and_false_literal_variant(self):
        sample = (
            'function Xy(conn,ts=false){let tag=conn?.target._tag;'
            'if(tag!=="PrimaryConnectionTarget"&&tag!=="BearerConnectionTarget")return false;'
            'try{let kind=directKind(new URL(conn.httpBaseUrl).hostname,ts);'
            'return kind==="loopback"||kind==="lan"||kind==="tailnet"||kind==="vpn"}'
            'catch{return false}}'
        )
        actual = self._run_patched(
            sample,
            "Xy",
            [
                {"conn": {"target": {"_tag": "PrimaryConnectionTarget"}, "httpBaseUrl": "https://t3.hq0.dynacom.dev"}, "tailscalePeer": False},
                {"conn": {"target": {"_tag": "PrimaryConnectionTarget"}, "httpBaseUrl": "http://t3.hq0.dynacom.dev"}, "tailscalePeer": False},
                {"conn": {"target": {"_tag": "PrimaryConnectionTarget"}, "httpBaseUrl": "https://evil-dynacom.dev"}, "tailscalePeer": False},
            ],
        )
        self.assertEqual(actual, [True, False, False])

    def test_raises_when_signature_missing_or_ambiguous(self):
        with self.assertRaises(ValueError):
            self.mod["patch_direct_upload_connection_bundle"]("function noop(){}")

        sample = (
            "function Ab(e,t=!1){let n=e?.target._tag;"
            "if(n!==`PrimaryConnectionTarget`&&n!==`BearerConnectionTarget`)return!1;"
            "try{let r=directKind(new URL(e.httpBaseUrl).hostname,t);"
            "return r===`loopback`||r===`lan`||r===`tailnet`||r===`vpn`}"
            "catch{return!1}}"
        )
        with self.assertRaises(ValueError):
            self.mod["patch_direct_upload_connection_bundle"](sample + ";" + sample)

    def test_patch_tailnet_hosts_registers_with_build_assets_contract(self):
        sample = (
            "function Ab(e,t=!1){let n=e?.target._tag;"
            "if(n!==`PrimaryConnectionTarget`&&n!==`BearerConnectionTarget`)return!1;"
            "try{let r=directKind(new URL(e.httpBaseUrl).hostname,t);"
            "return r===`loopback`||r===`lan`||r===`tailnet`||r===`vpn`}"
            "catch{return!1}}"
        )
        calls = []

        def fake_patch_bundle(name, replacements, *, matcher=None):
            calls.append((name, matcher(sample), matcher("function noop(){}")))
            out = sample
            for fn in replacements:
                out = fn(out)
            self.assertIn("dynacom.dev", out)

        self.mod["patch_tailnet_hosts"](fake_patch_bundle, lambda *_args: None)
        self.assertEqual(calls, [("isDirectUploadConnection", True, False)])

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
            matches = [
                p for p in sorted(assets_dir.glob("*.js"))
                if self.mod["DIRECT_UPLOAD_CONNECTION_RE"].search(p.read_text(errors="ignore"))
            ]
            self.assertEqual(len(matches), 1, f"{label}: expected 1 isDirectUploadConnection bundle")
            patched = self.mod["patch_direct_upload_connection_bundle"](matches[0].read_text())
            self.assertIn(".dynacom.dev", patched)


if __name__ == "__main__":
    unittest.main()
