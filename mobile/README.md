# T3 Infinity for Android

**Unofficial fork of T3 Code. T3 Tools, Inc. does not endorse or maintain this app and has no affiliation with it.**

This build starts from the [native Expo and React Native app](https://github.com/pingdotgg/t3code/tree/8f88ab7b7c497713360bb7b6cd888e9d49809b8a/apps/mobile). It keeps the upstream navigation, pairing, terminal, composer and local modules. It uses a separate Android package (`dev.dynacom.t3infinity`), the `t3infinity` scheme and Infinity artwork. It disables upstream Expo updates and does not register the upstream verified web links.

## Install a preview

Download `T3-Infinity.apk` and `T3-Infinity.apk.sha256` from the same [GitHub release](https://github.com/ThomasMcFarlane/t3-infinity/releases). Verify the download with `sha256sum --check T3-Infinity.apk.sha256`. Open the APK on Android or run `adb install -r T3-Infinity.apk`. The JavaScript bundle ships inside the APK. You can keep the official app installed.

**Preview signing uses the publicly known Expo development key.** Anyone with that key can sign a compatible update. Install only from this repository's trusted builds. A future switch to a private key can require a fresh install and pairing. The name retains “T3”, which needs consideration under the [upstream trademark policy](https://github.com/pingdotgg/t3code/blob/8f88ab7b7c497713360bb7b6cd888e9d49809b8a/TRADEMARK.md).

## Use the app

Pair with a server from the native connection screen. The home drawer uses the Momento inbox. In a thread, the drawer uses that thread and its related work. The phone needs network access to Momento and an authorised network identity. The mobile client uses the same in-memory token exchange as the desktop client. To select a different service, set `EXPO_PUBLIC_MOMENTO_ORIGIN` to a supported origin at build time. This is a public build variable. Never put credentials in it.

Tap the clock, question mark or shield to open a list. Tap a row to read it and act. Back returns to the list. **All alerts** combines the lists. Filters cover severity, project, type and local read state. Read markers stay on the device. A changed item becomes unread. Live updates run while the screen is active. A transient outage keeps the previous list visible during retries.

## Reproduce the APK

Use Node 24, the pnpm version pinned by upstream, JDK 21 and the Android SDK with its build tools and NDK. Set `ANDROID_HOME` and use a fresh directory outside this checkout. Run the following commands from the repository root.

```sh
node --test mobile/tests/*.test.mjs
node mobile/scripts/prepare.mjs --out "$WORK"
node mobile/scripts/verify.mjs "$WORK"
(
  cd "$WORK"
  pnpm install --frozen-lockfile --prefer-offline --filter=@t3tools/mobile...
  pnpm exec effect-tsgo tsc -p apps/mobile/tsconfig.json --noEmit
)
bash mobile/scripts/build-apk.sh "$WORK"
```

The build script regenerates the Android directory in the prepared tree. It runs Gradle's release build, verifies the APK signature, package, label and embedded bundle, and writes the APK and checksum to `$WORK`. Pull requests upload a workflow artefact. Selected main builds, Android tags and manual runs on main publish prereleases. No release credentials are available to the build step.

## Update upstream

Change the SHA and tag in [upstream.json](upstream.json) together. Review upstream licensing, the Expo config, Android plugins and links. Regenerate each numbered patch against the pinned sources. Patch 03 preserves the remote hostname fallback while avoiding an upstream TypeScript diagnostic. New files belong under [overlay](overlay). The preparation script rejects file collisions and missing or duplicate brand anchors. [shared.json](shared.json) lists the modules copied byte for byte, including the composer bridge imported by the Momento client.

Test a single item and multiple items on each tab, incoming questions while typing, approval scope and expiry, a reconnect, cold launch and a second install alongside the official app. Keep the [upstream licence](https://github.com/pingdotgg/t3code/blob/8f88ab7b7c497713360bb7b6cd888e9d49809b8a/LICENSE) and third-party notices with distributions.

## Organise Chats on Android and iOS

Select **Order** to choose Groups, Projects or the native list. Choose Custom, Status, Alphabetical, Last updated or Date created. Each section also has its own order. Use the options beside a chat or section to pin it or move it up or down. Tap a heading to expand or collapse it. A selected chat stays visible.

Select **+ Group** to create an empty group. The options beside a chat let you assign it, move it to another group or remove it. The options beside a group let you rename or delete it. Deleting a group keeps the chats. Select **Keep pending in group** to leave chats that need a reply in that group.

**Needs input** shows chats with open questions or pending approvals. The question mark and shield can appear together. In the section options, tap **Needs input: Subthreads** to switch to **Top-level only** and hide delegated chats. The parent still shows that it needs a reply. Select the filter again to return to the full list. The existing search, environment and project filters still apply.

### What synchronises

On connections with thread groups enabled and permission to edit, the app reads the server group on each thread and sends changes through the native group command. A group with no members has no server record. The device stores empty groups, local assignments on unsupported connections, order, pins, collapse state and filters in SQLite.

The Infinity desktop extension stores its separate custom group definitions and assignments in browser local storage under `t3code:sidebar:custom-groups:v1`. The pinned server has no account API for that data. Recreate browser-only groups on the phone. Server-backed thread groups appear automatically.
