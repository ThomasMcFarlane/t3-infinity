#!/usr/bin/env bash
# Run after prepare.mjs and the frozen pnpm install. No credentials or Expo account required.
set -euo pipefail
root="$(cd "${1:?Pass the prepared directory}" && pwd)"
cd "$root/apps/mobile"
export CI=1 NODE_ENV=production APP_VARIANT=production EXPO_NO_GIT_STATUS=1
export T3CODE_MOBILE_UPDATES_ENABLED=0
pnpm exec expo prebuild --clean --platform android --no-install
cd android
manifest=app/src/main/AndroidManifest.xml
grep -q 'android:name="expo.modules.updates.ENABLED" android:value="false"' "$manifest"
grep -q 'android:scheme="t3infinity"' "$manifest"
grep -Fq 'android:host="app.t3.codes"' "$manifest"
grep -Fq 'android:pathPrefix="/threads/"' "$manifest"
grep -Fq 'android:autoVerify="true"' "$manifest"

if command -v ccache >/dev/null; then
  export CMAKE_C_COMPILER_LAUNCHER=ccache CMAKE_CXX_COMPILER_LAUNCHER=ccache
  trap 'ccache -s' EXIT
fi
# The Expo template signs this release variant with its development certificate.
# Count actual cache hits separately from up-to-date tasks. Preserve Gradle failures.
./gradlew --no-daemon --build-cache --info --console=plain :app:assembleRelease |
  awk '/^> Task / {tasks++; if ($NF == "FROM-CACHE") hits++}
       {print}
       END {printf "Gradle FROM-CACHE: %d of %d tasks\n", hits, tasks}'
apk=app/build/outputs/apk/release/app-release.apk
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Android SDK required}}"
tools="$(ls -d "$sdk"/build-tools/*/ | sort -V | tail -1)"
"${tools}apksigner" verify --verbose --print-certs "$apk"
"${tools}aapt" dump badging "$apk" > "$root/badging.txt"
grep -F "package: name='dev.dynacom.t3infinity'" "$root/badging.txt"
grep -F "application-label:'T3 Infinity'" "$root/badging.txt"
test "$(unzip -p "$apk" assets/index.android.bundle | wc -c)" -gt 0
cp "$apk" "$root/T3-Infinity.apk"
cd "$root"
sha256sum T3-Infinity.apk > T3-Infinity.apk.sha256
cat T3-Infinity.apk.sha256
