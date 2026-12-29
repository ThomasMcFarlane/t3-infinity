import assert from "node:assert/strict";
import test from "node:test";

import { buildProjectIconsMetadata } from "../src/composer-widget-slot.mjs";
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
