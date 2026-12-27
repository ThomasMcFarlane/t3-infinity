"""Unit tests for src/patch-auto-reauth.py across 0.1.17 and 0.1.19 layouts."""

import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
PATCHER_PATH = SRC / "patch-auto-reauth.py"


def load_patcher():
    return runpy.run_path(str(PATCHER_PATH))


def make_synthetic_owner_window_0117() -> str:
    return (
        '/* header */\n'
        'var TW=null;function YZt(){if(typeof window>`u`)return Promise.resolve(null);'
        'let e=window.desktopBridge;'
        'return e?(TW??=e.getLocalEnvironmentBearerToken().catch(e=>{throw TW=null,e}),TW):Promise.resolve(null)}\n'
        'var O3n=N(`desktop.connectionPlatform.loadSecondaryConnectionRegistration`)'
        '(function*(e){let t=yield*_1(()=>xa());return t});\n'
        'var te=N(`clientRuntime.connection.remote.authorizeDirectDpop`)(function*(e){'
        'let a=yield*E(r),s=yield*i(a);'
        'if(sf(s)&&s.failure._tag===`EnvironmentAuthInvalidError`&&s.failure.reason===`invalid_credential`'
        '&&s.failure.credentialFailureReason!==`session_revoked`&&s.failure.dpopFailureReason===void 0'
        '&&(a=yield*E(r,a.accessToken),s=yield*i(a)),sf(s)){'
        'let e=s.failure;return yield*e._tag===`ConnectionBlockedError`?e:ZA(e,`direct`)}'
        'return {socketUrl:s.success}});\n'
        'var j0t=N(`EnvironmentSupervisor.make`)(function*(e,t){'
        'let n=e.target;'
        'let $e=Y0(function*(e){return yield*Re,yield*c0(a0(e).pipe(V1(!1)),E1(function*(){for(;;){'
        'let e=yield*ax(p);switch(e._tag){case`Wakeup`:return FM(e.reason);'
        'case`ConnectRequested`:case`DisconnectRequested`:case`RetryRequested`:case`NetworkChanged`:return!1}}}))}),'
        'et=Re.pipe(F1(ax(p)),F0({while:e=>e._tag===`BetterRouteAvailable`}),B1(e=>e._tag===`Wakeup`&&FM(e.reason))),'
        'tt=Y0(function*(){'
        'let e=0,t=0,r=!1,i=0,a=null,o=Rd(),s=()=>{e=0,t=0,r=!1,i=0,o=Rd()},c=!1;for(;;){'
        'let l=yield*dS(m,!1);l&&(s(),a=null);let u=yield*lS(f);'
        'if(!u.desired){s(),a=null,yield*_e,yield*ye(D0t(u,Ze)),yield*et;continue}'
        'let p=e+1;let _={established:!1,stable:!1,failure:{attemptSpan:Rd(),error:null}};'
        'if(_.established&&(a=null,_.stable&&s()),_._tag===`Interrupted`){_.resetRetry&&(s(),c=!0);continue}'
        'let y=_.failure.attemptSpan,b=_.failure.error;'
        'if(_.established||(a=b),b._tag===`ConnectionBlockedError`){'
        'let e=yield*lS(f);yield*ye({desired:e.desired,network:e.network,phase:`blocked`,stage:null,'
        'attempt:p,generation:Ze,lastFailure:b,retryAt:null,refusedRouteIds:xA}),(yield*et)&&s();continue}'
        'let C=1000;let w=yield*lS(f);yield*ye({desired:w.desired,network:w.network,phase:`backoff`,stage:null,'
        'attempt:p,generation:Ze,lastFailure:a,retryAt:(yield*V_)+C,refusedRouteIds:xA}),(yield*$e(C))&&s()'
        '}});return tt});\n'
    )


def make_synthetic_owner_window_0119() -> str:
    return (
        '/* header 0.1.19 */\n'
        'async function nK(){let e=typeof window>`u`?void 0:window.desktopBridge;'
        'return e?e.getLocalEnvironmentBearerToken():null}\n'
        'var COn=N(`desktop.connectionPlatform.loadSecondaryConnectionRegistration`)'
        '(function*(e){let t=yield*G_(()=>ma());return t});\n'
        'var ie=N(`clientRuntime.connection.remote.authorizeDirectDpop`)(function*(e){'
        'let a=yield*ne(r),s=yield*i(a);'
        'if(tf(s)&&s.failure._tag===`EnvironmentAuthInvalidError`&&s.failure.reason===`invalid_credential`'
        '&&s.failure.credentialFailureReason!==`session_revoked`&&s.failure.dpopFailureReason===void 0'
        '&&(a=yield*ne(r,a.accessToken),s=yield*i(a)),tf(s)){'
        'let e=s.failure;return yield*e._tag===`ConnectionBlockedError`?e:nO(e,`direct`)}'
        'return {socketUrl:s.success}});\n'
        'var Xvt=N(`EnvironmentSupervisor.make`)(function*(e,t){'
        'let n=e.target;'
        'let et=S0(function*(e){return yield*Le,yield*L1(P1(e).pipe(g1(!1)),t1(function*(){for(;;){'
        'let e=yield*g8(f);switch(e._tag){case`Wakeup`:return oA(e.reason);'
        'case`ConnectRequested`:case`DisconnectRequested`:case`RetryRequested`:case`NetworkChanged`:return!1}}}))}),'
        'tt=Le.pipe(u1(g8(f)),l0({while:e=>e._tag===`BetterRouteAvailable`}),h1(e=>e._tag===`Wakeup`&&oA(e.reason))),'
        'nt=S0(function*(){'
        'let e=0,t=0,r=!1,i=0,a=null,o=Ad(),s=()=>{e=0,t=0,r=!1,i=0,o=Ad()},c=!1;for(;;){'
        'let l=yield*FE(p,!1);l&&(s(),a=null);let u=yield*NE(d);'
        'if(!u.desired){s(),a=null,yield*he,yield*_e(fA(u,Qe)),yield*tt;continue}'
        'let h=e+1;let _={established:!1,stable:!1,failure:{attemptSpan:Ad(),error:null}};'
        'if(_.established&&(a=null,_.stable&&s()),_._tag===`Interrupted`){_.resetRetry&&(s(),c=!0);continue}'
        'let y=_.failure.attemptSpan,b=_.failure.error;'
        'if(_.established||(a=b),b._tag===`ConnectionBlockedError`){'
        'let e=yield*NE(d);yield*_e({desired:e.desired,network:e.network,phase:`blocked`,stage:null,'
        'attempt:h,generation:Qe,lastFailure:b,retryAt:null,refusedRouteIds:kD}),(yield*tt)&&s();continue}'
        'let C=1000;let w=yield*NE(d);yield*_e({desired:w.desired,network:w.network,phase:`backoff`,stage:null,'
        'attempt:h,generation:Qe,lastFailure:a,retryAt:(yield*s_)+C,refusedRouteIds:kD}),(yield*et(C))&&s()'
        '}});return nt});\n'
    )


class AutoReauthPatcherTests(unittest.TestCase):
    def test_identifies_owner_window_bundles(self):
        ns = load_patcher()
        self.assertTrue(ns["is_owner_window_bundle"](make_synthetic_owner_window_0117()))
        self.assertTrue(ns["is_owner_window_bundle"](make_synthetic_owner_window_0119()))
        self.assertFalse(ns["is_owner_window_bundle"]("export const unrelated = 1;"))

    def test_transforms_0117_and_0119_synthetic_bundles_with_valid_js(self):
        ns = load_patcher()
        for label, sample, promise_fn, clock_fn, reset_body in (
            ("0.1.17", make_synthetic_owner_window_0117(), "_1", "V_", "e=0,t=0,r=!1,i=0,o=Rd()"),
            ("0.1.19", make_synthetic_owner_window_0119(), "G_", "s_", "e=0,t=0,r=!1,i=0,o=Ad()"),
        ):
            transformed = ns["AUTO_REAUTH_IMPORTS"] + ns["transform_owner_window"](sample)
            self.assertIn("trialComputeAutoReauthDecision", transformed)
            self.assertIn("trialShouldRetryDirectDpopFailure", transformed)
            self.assertIn("trialAttemptBootstrapReauth", transformed)
            self.assertIn("trialAuthRetries=0", transformed)

            # Finding 1: 0.1.17 cached bearer promise must be un-cached
            if label == "0.1.17":
                self.assertNotIn("TW??=", transformed)
                self.assertIn("return e?e.getLocalEnvironmentBearerToken():Promise.resolve(null)", transformed)

            # Finding 2: s() must NOT reset trialAuthRetries; only manual retry, disconnect, and stable connection do
            self.assertIn(f"s=()=>{{{reset_body}}}", transformed)
            self.assertIn("l&&(s(),trialAuthRetries=0,a=null)", transformed)
            self.assertIn("if(!u.desired){s(),trialAuthRetries=0,a=null,", transformed)
            self.assertIn("_.stable&&(s(),trialAuthRetries=0)", transformed)
            self.assertIn("trialWaitAuthBackoff=", transformed)
            self.assertIn("trialWaitAuthBlocked=", transformed)
            self.assertIn("yield*trialWaitAuthBackoff(trialAuthDelay)", transformed)
            self.assertIn("yield*trialWaitAuthBlocked()", transformed)

            # Finding 3: bootstrap exchange passes Effect AbortSignal and races DisconnectRequested/RetryRequested
            self.assertIn(f"{promise_fn}(r=>trialAttemptBootstrapReauth(e,t,{{signal:r}}))", transformed)
            self.assertIn("const trialBootstrap=yield*trialRunBootstrap(n,b);", transformed)
            self.assertIn("if(trialBootstrap?.interruptedBy)continue;", transformed)

            self.assertIn(f"retryAt:(yield*{clock_fn})+trialAuthDelay", transformed)
            self.assertIn("trialDpopAction===`retry_proof`", transformed)

            with tempfile.TemporaryDirectory() as tmp:
                mjs = Path(tmp) / f"ownerWindow-{label}.mjs"
                mjs.write_text(transformed)
                res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
                self.assertEqual(res.returncode, 0, f"{label} syntax check failed: {res.stderr}")

    def test_registered_in_build_assets(self):
        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn('"auto-reauth"', build_assets)

    def test_real_upstream_0117_and_0119_bundles_if_present(self):
        ns = load_patcher()
        for label, client_dir in (
            ("0.1.17", Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client")),
            ("0.1.19", Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-infinity/review-pr112-r1/up-0119/client")),
        ):
            assets = client_dir / "assets"
            if not assets.is_dir():
                continue
            matches = [p for p in sorted(assets.glob("*.js")) if ns["is_owner_window_bundle"](p.read_text())]
            self.assertEqual(len(matches), 1, f"Expected 1 ownerWindow bundle in {label}, got {matches}")
            patched = ns["AUTO_REAUTH_IMPORTS"] + ns["transform_owner_window"](matches[0].read_text())
            self.assertIn("trialComputeAutoReauthDecision", patched)
            self.assertIn("trialShouldRetryDirectDpopFailure", patched)
            self.assertIn("trialWaitAuthBackoff=", patched)
            self.assertIn("trialWaitAuthBlocked=", patched)
            self.assertIn("trialRunBootstrap=", patched)
            if label == "0.1.17":
                self.assertNotIn("TW??=", patched)
            with tempfile.TemporaryDirectory() as tmp:
                mjs = Path(tmp) / f"real-ownerWindow-{label}.mjs"
                mjs.write_text(patched)
                res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
                self.assertEqual(res.returncode, 0, f"Real {label} syntax check failed: {res.stderr}")


if __name__ == "__main__":
    unittest.main()
