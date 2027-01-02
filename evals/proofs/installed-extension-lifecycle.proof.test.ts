import { spec } from "@openwork/testkit";
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions";
import { expect } from "vitest";
import { seededOrganizationId } from "../worlds/organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";

const test = spec.world(async (seed, { place }) => {
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Use a disposable local Den.");
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, env: { DEN_DEPLOYMENT: "cloud" },
    org: { name: "Design studio", members: { member: { name: "Studio member" } } },
  });
  const organizationId = await seededOrganizationId(seed, den.admin);
  const flag = await seed.api(den.admin, "/v1/admin/features/openworkModules", { method: "PUT", body: JSON.stringify({ enabled: true }) });
  if (!flag.response.ok) throw new Error("Cannot enable extensions.");
  async function install(id: string, name: string, version = "1.0.0") {
    const code = `export default function ({ react: { createElement: el } }) {
      const label = ${JSON.stringify(name)}
      function Page() {
        return el("section", { className: "mx-auto max-w-2xl p-8" },
          el("h1", { className: "mb-4 text-xl font-semibold" }, label),
          el("textarea", { "aria-label": "Draft", rows: 8, className: "w-full rounded-lg border p-4 text-sm" }))
      }
      return { features: { main: { sidebar: { label, link: "notes" }, content: { notes: { label, render: Page } } } } }
    }`;
    const release = extensionRelease.parse({
      format: 1, id, name, version, permissions: [], requiredPermissions: [],
      client: { abi: 1, code, sha256: await sha256(code) },
    });
    const change = version === "1.0.0" ? { expectedRevision: 0, audience: { mode: "everyone" } }
      : { expectedRevision: 1, expectedAudienceRevision: 1 };
    const result = await seed.api(den.admin, "/v1/org/extensions", {
      method: "PUT", body: JSON.stringify({ organizationId, id, release, approvedDigest: await extensionDigest(release), ...change }),
    });
    if (!result.response.ok) throw new Error(`Installing ${name} failed with HTTP ${result.response.status}.`);
  }
  await install("notebook", "Meeting notes");
  await install("checklist", "Checklist");
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "member", name: "extension-lifecycle", workspacePath: seed.tmpPath("notes"),
    engine: "v2", headless: true, mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
  });
  return {
    app, home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session",
    updateChecklist: () => install("checklist", "Project checklist", "2.0.0"),
    updateNotes: () => install("notebook", "Team notes", "2.0.0"),
  };
}, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

test("extensions update in place while a member keeps typing, and an open page asks first", async ({ world, user, probe, step, evidence }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const field = { role: "textbox", label: "Draft" } as const;
  const draft = "Confirm the workshop date with the design team.";
  const update = { text: "Meeting notes has an update. Anything unsaved on this page will be lost." };
  await step("before: the member writes a draft in Meeting notes with Checklist installed", async () => {
    await user.resizeViewport({ width: 1280, height: 850, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see(button("Checklist"), { timeoutMs: 45_000 });
    await user.click(button("Meeting notes"));
    await user.type(field, draft);
    await user.see(field, { value: draft });
    await user.screenshot();
  });
  await step("after: Project checklist replaces Checklist without a refresh and the focused draft stays", async () => {
    await world.updateChecklist();
    await user.see(button("Project checklist"), { timeoutMs: 35_000 });
    await user.notSee(button("Checklist"));
    await user.notSee(update);
    const focused = (await probe.dom('textarea[aria-label="Draft"]:focus')).elements.length;
    evidence.recordAssertionEvidence("The draft keeps focus while another extension is replaced", `Focused drafts: ${focused}`, focused === 1);
    expect(focused).toBe(1);
    await user.see(field, { value: draft });
    await user.screenshot();
  });
  await step("after: an update to the open page waits and keeps the draft", async () => {
    await world.updateNotes();
    await user.see(update, { timeoutMs: 35_000 });
    await user.see(button("Meeting notes"));
    await user.see(field, { value: draft });
    await user.screenshot();
  });
  await step("the member chooses Update and Team notes opens in the same place", async () => {
    const before = await probe.hash();
    await user.click(button("Update Meeting notes"));
    await user.see(button("Team notes"), { timeoutMs: 15_000 });
    await user.notSee(update);
    const after = await probe.hash();
    evidence.recordAssertionEvidence("The updated page opens at the same address", `${before} → ${after}`, after === before);
    expect(after).toBe(before);
    await user.see(field, { value: "" });
    await user.screenshot();
  });
});
