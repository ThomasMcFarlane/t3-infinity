import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PrepareError, replaceOnce } from "./workspace.mjs";

export function readBrand(path) {
  const brand = JSON.parse(readFileSync(path, "utf8"));
  if (
    !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(brand.applicationId) ||
    !/^[a-z][a-z0-9]+$/.test(brand.scheme) ||
    !brand.name ||
    !brand.notice
  ) {
    throw new PrepareError("Invalid mobile identity");
  }
  return brand;
}

export function applyBrand(out, brand) {
  const root = join(out, "apps/mobile");
  const changed = [];
  function edit(file, pairs) {
    const path = join(root, file);
    let source = readFileSync(path, "utf8");
    for (const [before, after] of pairs) {
      source = replaceOnce(source, before, after, file + " " + before);
    }
    writeFileSync(path, source);
    changed.push(file);
  }
  // Apply to every variant. A developer's local .env must never opt back into upstream OTA.
  edit("app.config.ts", [
    ["name: variant.appName,", "name: " + JSON.stringify(brand.name) + ","],
    ['slug: "t3-code",', 'slug: "t3-infinity",'],
    ["scheme: variant.scheme,", "scheme: " + JSON.stringify(brand.scheme) + ","],
    ["  : variant.iosBundleIdentifier;", "  : " + JSON.stringify(brand.applicationId) + ";"],
    ["    icon: variant.assets.iosIcon,", '    icon: "./branding/icon.png",'],
    ["package: variant.androidPackage,", "package: " + JSON.stringify(brand.applicationId) + ","],
    [
      "  icon: variant.assets.appIcon,\n  userInterfaceStyle",
      '  icon: "./branding/icon.png",\n  userInterfaceStyle',
    ],
    ["    icon: variant.assets.appIcon,", '    icon: "./branding/icon.png",'],
    [
      "    adaptiveIcon: {",
      '    adaptiveIcon: {\n      foregroundImage: "./assets/infinity/adaptive-foreground.png",\n      monochromeImage: "./assets/infinity/monochrome-mark.png",\n      backgroundImage: "./assets/infinity/adaptive-background.png",\n      backgroundColor: "#14183b",',
    ],
    [
      'const androidAdaptiveForeground = "./assets/android-icon-foreground.png";',
      'const androidAdaptiveForeground = "./assets/infinity/monochrome-mark.png";',
    ],
    [
      "icon: variant.assets.androidNotificationIcon,",
      'icon: "./assets/infinity/notification-icon.png",',
    ],
    [
      "Object.assign(process.env, repoEnv);",
      'Object.assign(process.env, repoEnv, { T3CODE_MOBILE_UPDATES_ENABLED: "0" });',
    ],
  ]);
  const name = ["T3 Code", brand.name];
  edit("src/components/CompactBrandTitle.tsx", [
    ['const WORDMARK_SUFFIX = "Code";', 'const WORDMARK_SUFFIX = "Infinity";'],
  ]);
  for (const file of [
    "components/BrandMark.tsx",
    "components/CompactBrandTitle.tsx",
    "features/connection/WelcomeRouteScreen.tsx",
    "features/home/HomeRouteScreen.tsx",
    "features/layout/workspace/WorkspaceListHeader.android.tsx",
    "features/layout/workspace/ListSearchToolbar.android.tsx",
    "features/layout/workspace/WorkspaceRootScreen.tsx",
    "features/threads/ThreadNavigationSidebar.tsx",
  ])
    edit("src/" + file, [name]);
  writeFileSync(
    join(root, "src/features/infinity/brand.json"),
    JSON.stringify(brand, null, 2) + "\n",
  );
  return changed;
}
