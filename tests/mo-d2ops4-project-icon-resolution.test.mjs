import assert from "node:assert/strict";
import test from "node:test";

import {
  buildProjectIconsMetadata,
  enrichHostApprovalsWithContext,
} from "../src/composer-widget-slot.mjs";
import { resolveContextProjectIconUrl } from "../src/momento-api-client.mjs";
import { enrichHostApprovalsForPill } from "../src/native-bottom-pill.mjs";
import { buildProjectLookup, resolveProjectIconUrl } from "../src/t3-transcript-rail.mjs";

const DYNACOM_CLUSTER_ICON = "data:image/png;base64,RFlOQUNPTUNMVVNURVI=";
const THOMAS_CLUSTER_ICON = "data:image/png;base64,VEhPTUFTQ0xVU1RFUg==";
const MOMENTO_ICON = "data:image/png;base64,TU9NRU5UT1VOSVFVRQ==";

test("mo-d2ops4: buildProjectIconsMetadata omits colliding bare display names across orgs", () => {
  const projects = [
    {
      id: "proj-dynacom-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/DynacomSolutions/.cluster",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/.cluster" },
      iconUrl: DYNACOM_CLUSTER_ICON,
    },
    {
      id: "proj-thomas-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/ThomasMcFarlane/.cluster",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/.cluster" },
      iconUrl: THOMAS_CLUSTER_ICON,
    },
    {
      id: "proj-momento",
      title: "Momento",
      environmentId: "hq0",
      workspaceRoot: "/repos/DynacomSolutions/Momento",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/Momento" },
      iconUrl: MOMENTO_ICON,
    },
  ];

  const meta = buildProjectIconsMetadata(projects, {
    activeProjectKey: "ThomasMcFarlane/.cluster",
    activeProjectName: ".cluster",
  });

  // Canonical owner/repo keys keep their distinct icons.
  assert.equal(meta.projectIcons["DynacomSolutions/.cluster"], DYNACOM_CLUSTER_ICON);
  assert.equal(meta.projectIcons["ThomasMcFarlane/.cluster"], THOMAS_CLUSTER_ICON);
  // Colliding bare basename MUST NOT be populated.
  assert.equal(Object.prototype.hasOwnProperty.call(meta.projectIcons, ".cluster"), false);
  // Unambiguous single-repo basename keeps working.
  assert.equal(meta.projectIcons.Momento, MOMENTO_ICON);
  // Active project resolves strictly to ThomasMcFarlane/.cluster.
  assert.equal(meta.projectIconUrl, THOMAS_CLUSTER_ICON);
});

test("mo-d2ops4: buildProjectIconsMetadata blocks bare name even when one colliding repo lacks an icon", () => {
  const projects = [
    {
      id: "proj-dynacom-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/DynacomSolutions/.cluster",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/.cluster" },
      iconUrl: DYNACOM_CLUSTER_ICON,
    },
    {
      id: "proj-thomas-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/ThomasMcFarlane/.cluster",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/.cluster" },
      iconUrl: null,
    },
  ];

  const meta = buildProjectIconsMetadata(projects, {
    activeProjectKey: "ThomasMcFarlane/.cluster",
    activeProjectName: ".cluster",
  });

  assert.equal(meta.projectIcons["DynacomSolutions/.cluster"], DYNACOM_CLUSTER_ICON);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.projectIcons, ".cluster"), false);
  // Must NOT steal DynacomSolutions/.cluster's icon via activeProjectName=".cluster".
  assert.equal(meta.projectIconUrl, null);
});

test("mo-d2ops4: resolveContextProjectIconUrl enforces canonical owner/repo matching across icon maps", () => {
  const context = {
    projectKey: "DynacomSolutions/.cluster",
    projectName: ".cluster",
    projectIconUrl: DYNACOM_CLUSTER_ICON,
    projectIcons: {
      "DynacomSolutions/.cluster": DYNACOM_CLUSTER_ICON,
      "ThomasMcFarlane/.cluster": THOMAS_CLUSTER_ICON,
      ".cluster": DYNACOM_CLUSTER_ICON,
      "DynacomSolutions/Momento": MOMENTO_ICON,
    },
  };
  const serverProjectIcons = {
    ".cluster": DYNACOM_CLUSTER_ICON,
  };

  // Exact canonical owner/repo keys resolve cleanly.
  assert.equal(
    resolveContextProjectIconUrl("DynacomSolutions/.cluster", context, null, null, serverProjectIcons),
    DYNACOM_CLUSTER_ICON,
  );
  assert.equal(
    resolveContextProjectIconUrl("ThomasMcFarlane/.cluster", context, null, null, serverProjectIcons),
    THOMAS_CLUSTER_ICON,
  );
  // Case-insensitive canonical match works.
  assert.equal(
    resolveContextProjectIconUrl("thomasmcfarlane/.cluster", context, null, null, serverProjectIcons),
    THOMAS_CLUSTER_ICON,
  );
  // Ambiguous bare key ".cluster" MUST return null (never guess Dynacom over Thomas).
  assert.equal(
    resolveContextProjectIconUrl(".cluster", context, null, null, serverProjectIcons),
    null,
  );
  // Unlisted org sharing basename ".cluster" MUST NOT fall back to bare ".cluster".
  assert.equal(
    resolveContextProjectIconUrl("OtherOrg/.cluster", context, null, null, serverProjectIcons),
    null,
  );
  // Unambiguous single repo basename still resolves.
  assert.equal(
    resolveContextProjectIconUrl("Momento", context, null, null, serverProjectIcons),
    MOMENTO_ICON,
  );
});

test("mo-d2ops4: resolveContextProjectIconUrl does not steal another org icon when server map has only bare key", () => {
  const context = {
    projectKey: "ThomasMcFarlane/.cluster",
    projectName: ".cluster",
    projectIcons: {
      "DynacomSolutions/.cluster": DYNACOM_CLUSTER_ICON,
    },
  };
  const serverProjectIcons = {
    ".cluster": DYNACOM_CLUSTER_ICON,
  };

  assert.equal(
    resolveContextProjectIconUrl("ThomasMcFarlane/.cluster", context, null, null, serverProjectIcons),
    null,
  );
  assert.equal(
    resolveContextProjectIconUrl("DynacomSolutions/.cluster", context, null, null, serverProjectIcons),
    DYNACOM_CLUSTER_ICON,
  );
});

test("mo-d2ops4: enrichHostApprovalsForPill never leaks wrong org icon via basename or activeProject", () => {
  const context = {
    chatKey: "hq0:thread-1",
    threadId: "thread-1",
    projectKey: "DynacomSolutions/.cluster",
    projectName: ".cluster",
    projectIconUrl: DYNACOM_CLUSTER_ICON,
    projectIcons: {
      "DynacomSolutions/.cluster": DYNACOM_CLUSTER_ICON,
      "ThomasMcFarlane/.cluster": THOMAS_CLUSTER_ICON,
      ".cluster": DYNACOM_CLUSTER_ICON,
    },
  };

  const enriched = enrichHostApprovalsForPill([
    {
      requestId: "req-dynacom",
      chatKey: "hq0:thread-2",
      projectKey: "DynacomSolutions/.cluster",
      projectName: ".cluster",
    },
    {
      requestId: "req-thomas",
      chatKey: "hq0:thread-3",
      projectKey: "ThomasMcFarlane/.cluster",
      projectName: ".cluster",
    },
    {
      requestId: "req-other-same-chat",
      chatKey: "hq0:thread-1",
      projectKey: "OtherOrg/.cluster",
      projectName: ".cluster",
    },
    {
      requestId: "req-ambiguous-bare",
      chatKey: "hq0:thread-4",
      projectName: ".cluster",
    },
  ], context);

  assert.equal(enriched[0].projectIconUrl, DYNACOM_CLUSTER_ICON);
  assert.equal(enriched[1].projectIconUrl, THOMAS_CLUSTER_ICON);
  assert.equal(enriched[2].projectIconUrl, null);
  assert.equal(enriched[3].projectIconUrl, null);
});

test("mo-d2ops4: transcript rail buildProjectLookup refuses ambiguous bare title across distinct orgs", () => {
  const projects = [
    {
      id: "proj-a",
      environmentId: "hq0",
      title: ".cluster",
      workspaceRoot: "/repos/DynacomSolutions/.cluster",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/.cluster" },
      iconUrl: DYNACOM_CLUSTER_ICON,
    },
    {
      id: "proj-b",
      environmentId: "hq0",
      title: ".cluster",
      workspaceRoot: "/repos/ThomasMcFarlane/.cluster",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/.cluster" },
      iconUrl: THOMAS_CLUSTER_ICON,
    },
  ];
  const lookup = buildProjectLookup(projects);

  // Ambiguous bare title/label returns null.
  assert.equal(
    resolveProjectIconUrl({
      source: { label: ".cluster" },
      projectLookup: lookup,
    }),
    null,
  );
  // Explicit owner/repo resolves strictly.
  assert.equal(
    resolveProjectIconUrl({
      source: { projectKey: "DynacomSolutions/.cluster", label: ".cluster" },
      projectLookup: lookup,
    }),
    DYNACOM_CLUSTER_ICON,
  );
  assert.equal(
    resolveProjectIconUrl({
      source: { projectKey: "ThomasMcFarlane/.cluster", label: ".cluster" },
      projectLookup: lookup,
    }),
    THOMAS_CLUSTER_ICON,
  );
});

test("mo-d2ops4 R1 #1: buildProjectIconsMetadata counts activeProjectKey as basename owner", () => {
  const projects = [
    {
      id: "proj-dynacom-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/DynacomSolutions/.cluster",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/.cluster" },
      iconUrl: DYNACOM_CLUSTER_ICON,
    },
  ];

  const meta = buildProjectIconsMetadata(projects, {
    activeProjectKey: "ThomasMcFarlane/.cluster",
    activeProjectName: ".cluster",
  });

  assert.equal(meta.projectIcons["DynacomSolutions/.cluster"], DYNACOM_CLUSTER_ICON);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.projectIcons, ".cluster"), false);
  // Active ThomasMcFarlane/.cluster must NOT inherit DynacomSolutions/.cluster icon via name fallback.
  assert.equal(meta.projectIconUrl, null);
});

test("mo-d2ops4 R1 #2: enrichHostApprovalsWithContext blocks cross-org icon leaks in embed helper", () => {
  const context = {
    chatKey: "hq0:thread-1",
    threadId: "thread-1",
    projectKey: "DynacomSolutions/.cluster",
    projectName: ".cluster",
    projectIconUrl: DYNACOM_CLUSTER_ICON,
    projectIcons: {
      "DynacomSolutions/.cluster": DYNACOM_CLUSTER_ICON,
      "ThomasMcFarlane/.cluster": THOMAS_CLUSTER_ICON,
      ".cluster": DYNACOM_CLUSTER_ICON,
    },
  };

  const enriched = enrichHostApprovalsWithContext([
    {
      requestId: "req-dynacom",
      chatKey: "hq0:thread-2",
      projectKey: "DynacomSolutions/.cluster",
      projectName: ".cluster",
    },
    {
      requestId: "req-thomas-same-chat",
      chatKey: "hq0:thread-1",
      projectKey: "ThomasMcFarlane/.cluster",
      projectName: ".cluster",
    },
    {
      requestId: "req-other-same-chat",
      chatKey: "hq0:thread-1",
      projectKey: "OtherOrg/.cluster",
      projectName: ".cluster",
    },
    {
      requestId: "req-ambiguous-bare",
      chatKey: "hq0:thread-4",
      projectName: ".cluster",
    },
  ], context);

  assert.equal(enriched[0].projectIconUrl, DYNACOM_CLUSTER_ICON);
  assert.equal(enriched[1].projectIconUrl, THOMAS_CLUSTER_ICON);
  assert.equal(enriched[2].projectIconUrl, undefined);
  assert.equal(enriched[3].projectIconUrl, undefined);

  // When activeProjectKey is missing, an item with its own explicit owner/repo key
  // must NOT silently inherit activeProjectIconUrl.
  const enrichedNoActiveKey = enrichHostApprovalsWithContext([
    {
      requestId: "req-explicit-no-active-key",
      chatKey: "hq0:thread-1",
      projectKey: "ThomasMcFarlane/.cluster",
      projectName: ".cluster",
    },
  ], {
    chatKey: "hq0:thread-1",
    threadId: "thread-1",
    projectName: ".cluster",
    projectIconUrl: DYNACOM_CLUSTER_ICON,
    projectIcons: {},
  });
  assert.equal(enrichedNoActiveKey[0].projectIconUrl, undefined);
});

test("mo-d2ops4 R1 #3: transcript rail buildProjectLookup treats shared-slug folder aliases as one repo", () => {
  const T3_ICON = "data:image/png;base64,VDNJTkZJTklUWQ==";
  const projects = [
    {
      id: "proj-hq0",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/repositories/ThomasMcFarlane/t3-custom-frontend",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/t3-infinity" },
      iconUrl: T3_ICON,
    },
    {
      id: "proj-hq1",
      environmentId: "hq1",
      title: "t3-infinity",
      workspaceRoot: "/repositories/ThomasMcFarlane/t3-custom-frontend",
      repositoryIdentity: null,
      iconUrl: T3_ICON,
    },
  ];
  const lookup = buildProjectLookup(projects);

  assert.equal(
    resolveProjectIconUrl({
      source: { label: "t3-infinity" },
      projectLookup: lookup,
    }),
    T3_ICON,
  );
});

test("mo-d2ops4 R1 #4: buildProjectIconsMetadata deduplicates displayNameOwners across shared-slug aliases", () => {
  const T3_ICON = "data:image/png;base64,VDNJTkZJTklUWQ==";
  const projects = [
    {
      id: "proj-hq0",
      title: "t3-infinity",
      environmentId: "hq0",
      workspaceRoot: "/repositories/ThomasMcFarlane/t3-custom-frontend",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/t3-infinity" },
      iconUrl: T3_ICON,
    },
    {
      id: "proj-hq1",
      title: "t3-infinity",
      environmentId: "hq1",
      workspaceRoot: "/repositories/ThomasMcFarlane/t3-custom-frontend",
      repositoryIdentity: null,
      iconUrl: T3_ICON,
    },
  ];

  const meta = buildProjectIconsMetadata(projects);
  assert.equal(meta.projectIcons["ThomasMcFarlane/t3-infinity"], T3_ICON);
  assert.equal(meta.projectIcons["t3-infinity"], T3_ICON);
});

test("mo-d2ops4 R1 #5: resolveContextProjectIconUrl resolves unambiguous bare name when only projectIconUrl is set", () => {
  const context = {
    projectKey: "DynacomSolutions/Momento",
    projectName: "Momento",
    projectIconUrl: MOMENTO_ICON,
  };

  assert.equal(
    resolveContextProjectIconUrl("Momento", context),
    MOMENTO_ICON,
  );
  // Conflicting org key still must not steal context projectIconUrl.
  assert.equal(
    resolveContextProjectIconUrl("ThomasMcFarlane/Momento", context),
    null,
  );
  // Ambiguous bare name with conflicting canonical in icon map still returns null.
  assert.equal(
    resolveContextProjectIconUrl("Momento", {
      ...context,
      projectIcons: {
        "DynacomSolutions/Momento": MOMENTO_ICON,
        "ThomasMcFarlane/Momento": THOMAS_CLUSTER_ICON,
      },
    }),
    null,
  );
});

test("mo-d2ops4 R1 #6 & #8: enrichHostApprovalsForPill falls back from unmatched alias to unambiguous name and guards missing activeProjectKey", () => {
  const T3_ICON = "data:image/png;base64,VDNJTkZJTklUWQ==";
  const context = {
    chatKey: "hq0:thread-1",
    threadId: "thread-1",
    projectKey: null,
    projectName: ".cluster",
    projectIconUrl: DYNACOM_CLUSTER_ICON,
    projectIcons: {
      "ThomasMcFarlane/t3-infinity": T3_ICON,
      "t3-infinity": T3_ICON,
      "DynacomSolutions/.cluster": DYNACOM_CLUSTER_ICON,
      ".cluster": DYNACOM_CLUSTER_ICON,
    },
  };

  const enriched = enrichHostApprovalsForPill([
    {
      // #6: unmatched alias key falls back to unambiguous projectName "t3-infinity".
      requestId: "req-alias",
      chatKey: "hq0:thread-2",
      projectKey: "ThomasMcFarlane/t3-custom-frontend",
      projectName: "t3-infinity",
    },
    {
      // #6 safety: unmatched conflicting org key must NOT fall back to bare ".cluster".
      requestId: "req-conflict-alias",
      chatKey: "hq0:thread-3",
      projectKey: "OtherOrg/.cluster",
      projectName: ".cluster",
    },
    {
      // #8: missing activeProjectKey must NOT let an item with explicit owner/repo inherit activeProjectIconUrl.
      requestId: "req-explicit-no-active",
      chatKey: "hq0:thread-1",
      projectKey: "OtherOrg/unlisted-repo",
      projectName: "unlisted-repo",
    },
  ], context);

  assert.equal(enriched[0].projectIconUrl, T3_ICON);
  assert.equal(enriched[1].projectIconUrl, null);
  assert.equal(enriched[2].projectIconUrl, null);
});

test("mo-d2ops4 R2 #1: lookupMapIcon never lets an item with its own owner/repo key inherit another org's icon via bare title", () => {
  const DYN_WEB_ICON = "data:image/png;base64,RFlOV0VC";
  const context = {
    chatKey: "hq0:thread-1",
    threadId: "thread-1",
    projectKey: "Dyn/website",
    projectName: "website",
    projectIconUrl: DYN_WEB_ICON,
    projectIcons: {
      "Dyn/website": DYN_WEB_ICON,
    },
  };
  const items = [
    {
      requestId: "req-dyn-web",
      chatKey: "hq0:thread-2",
      projectKey: "Dyn/website",
      projectName: "website",
    },
    {
      requestId: "req-tho-site-titled-website",
      chatKey: "hq0:thread-3",
      projectKey: "Tho/site",
      projectName: "website",
    },
  ];

  const slotEnriched = enrichHostApprovalsWithContext(items, context);
  assert.equal(slotEnriched[0].projectIconUrl, DYN_WEB_ICON);
  assert.equal(slotEnriched[1].projectIconUrl, undefined);

  const pillEnriched = enrichHostApprovalsForPill(items, context);
  assert.equal(pillEnriched[0].projectIconUrl, DYN_WEB_ICON);
  assert.equal(pillEnriched[1].projectIconUrl, null);
});

test("mo-d2ops4 R2 #2: buildProjectIconsMetadata registers activeProjectName in displayNameOwners", () => {
  const projects = [
    {
      id: "proj-dyn-cluster",
      title: "Cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/Dyn/.cluster",
      repositoryIdentity: { nameWithOwner: "Dyn/.cluster" },
      iconUrl: DYNACOM_CLUSTER_ICON,
    },
  ];

  const meta = buildProjectIconsMetadata(projects, {
    activeProjectKey: "Tho/.cluster",
    activeProjectName: "Cluster",
  });

  assert.equal(meta.projectIcons["Dyn/.cluster"], DYNACOM_CLUSTER_ICON);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.projectIcons, "Cluster"), false);
  // Active Tho/.cluster titled "Cluster" must NOT steal Dyn/.cluster's icon.
  assert.equal(meta.projectIconUrl, null);
  assert.ok(meta.ambiguousProjectNames?.includes("cluster"));
  assert.ok(meta.ambiguousProjectNames?.includes(".cluster"));

  // Folder alias of the same repo whose title differs from basename still resolves.
  const T3_ICON = "data:image/png;base64,VDNJTkZJTklUWQ==";
  const aliasMeta = buildProjectIconsMetadata([
    {
      id: "proj-t3",
      title: "t3-infinity",
      environmentId: "hq0",
      workspaceRoot: "/repositories/Tho/t3-custom-frontend",
      repositoryIdentity: { nameWithOwner: "Tho/t3-infinity" },
      iconUrl: T3_ICON,
    },
  ], {
    activeProjectKey: "Tho/t3-custom-frontend",
    activeProjectName: "t3-infinity",
  });
  assert.equal(aliasMeta.projectIconUrl, T3_ICON);
});

test("mo-d2ops4 R2 #3: resolveContextProjectIconUrl blocks bare name colliding with an iconless repo in another org", () => {
  const meta = buildProjectIconsMetadata([
    {
      id: "proj-dyn-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/Dyn/.cluster",
      repositoryIdentity: { nameWithOwner: "Dyn/.cluster" },
      iconUrl: DYNACOM_CLUSTER_ICON,
    },
    {
      id: "proj-tho-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/Tho/.cluster",
      repositoryIdentity: { nameWithOwner: "Tho/.cluster" },
      iconUrl: null,
    },
  ]);

  assert.ok(meta.ambiguousProjectNames?.includes(".cluster"));
  // Bare ".cluster" must return null when ambiguousProjectNames or knownProjectSlugs includes iconless Tho/.cluster.
  assert.equal(
    resolveContextProjectIconUrl(".cluster", {
      projectIcons: meta.projectIcons,
      ambiguousProjectNames: meta.ambiguousProjectNames,
    }),
    null,
  );
  assert.equal(
    resolveContextProjectIconUrl(".cluster", {
      projectIcons: { "Dyn/.cluster": DYNACOM_CLUSTER_ICON },
      knownProjectSlugs: ["Dyn/.cluster", "Tho/.cluster"],
    }),
    null,
  );
  // Explicit canonical slug still resolves to Dyn/.cluster.
  assert.equal(
    resolveContextProjectIconUrl("Dyn/.cluster", {
      projectIcons: meta.projectIcons,
      ambiguousProjectNames: meta.ambiguousProjectNames,
      knownProjectSlugs: ["Dyn/.cluster", "Tho/.cluster"],
    }),
    DYNACOM_CLUSTER_ICON,
  );
  // Both slot and pill forward ambiguousProjectNames from context.
  const sharedCtx = {
    chatKey: "hq0:thread-1",
    projectIcons: meta.projectIcons,
    ambiguousProjectNames: meta.ambiguousProjectNames,
  };
  assert.equal(
    enrichHostApprovalsWithContext([{ requestId: "r1", chatKey: "hq0:thread-2", projectName: ".cluster" }], sharedCtx)[0].projectIconUrl,
    undefined,
  );
  assert.equal(
    enrichHostApprovalsForPill([{ requestId: "r1", chatKey: "hq0:thread-2", projectName: ".cluster" }], sharedCtx)[0].projectIconUrl,
    null,
  );
});

test("mo-d2ops4 R3: unified bareNameOwners index blocks cross-channel basename/title icon leaks and keeps alias working", () => {
  const DYN_ICON = "data:image/png;base64,RFlO";
  const THO_ICON = "data:image/png;base64,VEhP";
  const mkProj = (org, repo, title, iconUrl) => ({
    id: `${org}/${repo}`,
    title,
    environmentId: "hq0",
    workspaceRoot: `/repositories/${org}/${repo}`,
    repositoryIdentity: { nameWithOwner: `${org}/${repo}` },
    iconUrl,
  });

  // Case 1: Dyn/website (titled Site, no icon) + Tho/web (titled website, has icon)
  // -> lookup Dyn/website returns null.
  const meta1 = buildProjectIconsMetadata([
    mkProj("Dyn", "website", "Site", null),
    mkProj("Tho", "web", "website", THO_ICON),
  ]);
  assert.ok(meta1.ambiguousProjectNames?.includes("website"));
  assert.equal(resolveContextProjectIconUrl("Dyn/website", meta1), null);
  assert.equal(meta1.projectIcons?.website, undefined);

  // Case 2: Dyn/website unlisted + Tho/web (titled website, has icon)
  // -> lookup Dyn/website returns null via bareNameOwners.
  const meta2 = buildProjectIconsMetadata([
    mkProj("Tho", "web", "website", THO_ICON),
  ]);
  assert.equal(meta2.ambiguousProjectNames, null);
  assert.equal(meta2.bareNameOwners?.website, "tho/web");
  assert.equal(resolveContextProjectIconUrl("Dyn/website", meta2), null);
  assert.equal(resolveContextProjectIconUrl("Tho/web", meta2), THO_ICON);

  // Case 3: Item Tho/site titled website with only Dyn/website listed
  // -> returns null in both slot and pill.
  const meta3 = buildProjectIconsMetadata([
    mkProj("Dyn", "website", "website", DYN_ICON),
  ]);
  const ctx3 = {
    chatKey: "hq0:thread-1",
    projectIcons: meta3.projectIcons,
    ambiguousProjectNames: meta3.ambiguousProjectNames,
    bareNameOwners: meta3.bareNameOwners,
  };
  const item3 = [{ requestId: "r-tho-site", chatKey: "hq0:thread-2", projectKey: "Tho/site", projectName: "website" }];
  assert.equal(enrichHostApprovalsWithContext(item3, ctx3)[0].projectIconUrl, undefined);
  assert.equal(enrichHostApprovalsForPill(item3, ctx3)[0].projectIconUrl, null);

  // Also verify title-only owner (Dyn/web titled website) cannot leak to Tho/site or Tho/website
  // when bareNameOwners is forwarded.
  const metaTitleOnly = buildProjectIconsMetadata([
    mkProj("Dyn", "web", "website", DYN_ICON),
  ]);
  const ctxTitleOnly = {
    chatKey: "hq0:thread-1",
    projectIcons: metaTitleOnly.projectIcons,
    ambiguousProjectNames: metaTitleOnly.ambiguousProjectNames,
    bareNameOwners: metaTitleOnly.bareNameOwners,
  };
  for (const slug of ["Tho/site", "Tho/website"]) {
    const it = [{ requestId: `r-${slug}`, chatKey: "hq0:thread-2", projectKey: slug, projectName: "website" }];
    assert.equal(enrichHostApprovalsWithContext(it, ctxTitleOnly)[0].projectIconUrl, undefined);
    assert.equal(enrichHostApprovalsForPill(it, ctxTitleOnly)[0].projectIconUrl, null);
  }

  // Case 4: Bare website when Dyn/website titled Site (has icon) and Tho/web titled website (no icon)
  // -> returns null (ambiguous across title & basename).
  const meta4 = buildProjectIconsMetadata([
    mkProj("Dyn", "website", "Site", DYN_ICON),
    mkProj("Tho", "web", "website", null),
  ]);
  assert.ok(meta4.ambiguousProjectNames?.includes("website"));
  assert.equal(resolveContextProjectIconUrl("website", meta4), null);
  assert.equal(meta4.projectIcons?.website, undefined);

  // Known alias (t3-custom-frontend <-> t3-infinity) still resolves within same org.
  const aliasMeta = buildProjectIconsMetadata([
    mkProj("Tho", "t3-infinity", "t3-infinity", THO_ICON),
  ]);
  const aliasCtx = {
    chatKey: "hq0:thread-1",
    projectIcons: aliasMeta.projectIcons,
    ambiguousProjectNames: aliasMeta.ambiguousProjectNames,
    bareNameOwners: aliasMeta.bareNameOwners,
  };
  const aliasItem = [{ requestId: "r-alias", chatKey: "hq0:thread-2", projectKey: "Tho/t3-custom-frontend", projectName: "t3-infinity" }];
  assert.equal(enrichHostApprovalsWithContext(aliasItem, aliasCtx)[0].projectIconUrl, THO_ICON);
  assert.equal(enrichHostApprovalsForPill(aliasItem, aliasCtx)[0].projectIconUrl, THO_ICON);
});

test("mo-d2ops4 R3 perf: buildProjectIconsMetadata keeps stable ambiguousProjectNames and bareNameOwners references", () => {
  const DYN_ICON = "data:image/png;base64,RFlO";
  const THO_ICON = "data:image/png;base64,VEhP";
  const makeList = () => ([
    {
      id: "dyn-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repositories/Dyn/.cluster",
      repositoryIdentity: { nameWithOwner: "Dyn/.cluster" },
      iconUrl: DYN_ICON,
    },
    {
      id: "tho-cluster",
      title: ".cluster",
      environmentId: "hq0",
      workspaceRoot: "/repositories/Tho/.cluster",
      repositoryIdentity: { nameWithOwner: "Tho/.cluster" },
      iconUrl: THO_ICON,
    },
    {
      id: "dyn-web",
      title: "website",
      environmentId: "hq0",
      workspaceRoot: "/repositories/Dyn/web",
      repositoryIdentity: { nameWithOwner: "Dyn/web" },
      iconUrl: DYN_ICON,
    },
  ]);

  const a = buildProjectIconsMetadata(makeList());
  const b = buildProjectIconsMetadata(makeList());
  assert.equal(a.projectIcons, b.projectIcons);
  assert.equal(a.projectMetaById, b.projectMetaById);
  assert.equal(a.ambiguousProjectNames, b.ambiguousProjectNames);
  assert.equal(a.bareNameOwners, b.bareNameOwners);
});
