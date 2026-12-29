import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { configureProvider } from "../worlds/chat.ts";
import { isRecord } from "../worlds/library.ts";
import { seedReviewArtifacts } from "../worlds/artifacts-list-first.ts";
import { enableOrganizationCapabilities } from "../worlds/organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";

const moduleName = "Meeting notes";
const reason = "Add a meeting summary starter to the chat draft.";
const actionTitle = "Insert summary starter";
const snippet = "Summarize the decisions and list the next steps.";
const approval = { role: "button", label: "Allow module" } as const;
const action = { role: "button", label: actionTitle } as const;
const ready = { timeoutMs: 45_000 };

const test = spec.world(async (seed) => {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const { den, webPort } = await denForAppWeb(seed, {
    web: false,
    env: { DEN_DEPLOYMENT: "cloud", DEN_DASHBOARDS_ENABLED: "true", DEN_APP_MCP_SERVERS_ENABLED: "true" },
    org: { name: "Proof workspace", members: { member: { name: "Workspace member" } } },
  });
  const org = await enableOrganizationCapabilities(seed, den.admin, { appMcpServers: true });
  if (!den.members.member) throw new Error("The module test member is missing.");
  await seedReviewArtifacts(seed, den, org, den.members.member);
  const flag = await seed.api(den.admin, "/v1/admin/features/openworkModules", {
    method: "PUT", body: JSON.stringify({ enabled: true }),
  });
  if (!flag.response.ok) throw new Error(`Enable modules: HTTP ${flag.response.status}`);
  const hostToken = crypto.randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "member", name: "openwork-modules", workspacePath: seed.tmpPath("meeting-notes"),
    engine: "v2", headless: true,
    env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
  });
  const provider = app.mocks.agent;
  if (!provider) throw new Error("Missing local fixture model");
  await configureProvider(seed, app, workspace.workspaceId, "local-notes", "notes", {
    provider: { "local-notes": {
      npm: "@ai-sdk/openai-compatible", name: "Local fixture", options: { baseURL: `${provider.url}/v1`, apiKey: "local-fixture" },
      models: { notes: { name: "Notes fixture model" } },
    } },
  }, "v2");
  // Publish after the model picker is ready: the review makes the rest of the window inert.
  const installed = await seed.api(den.admin, "/v1/org/modules", {
    method: "PUT", body: JSON.stringify({
      expectedRevision: 0,
      moduleId: "meeting-notes",
      manifest: {
        id: "meeting-notes",
        name: moduleName,
        version: "1.0.0",
        permissions: ["composer.insert", "composer.style"],
        reason,
        surfaces: { composer: { buttons: ["summary-starter"], placeholder: "Write meeting notes" } },
        actions: [{ id: "summary-starter", title: actionTitle, kind: "insert", text: snippet }],
      },
    }),
  });
  if (!installed.response.ok) throw new Error(`Publish meeting notes: HTTP ${installed.response.status}`);
  return {
    app, home: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session`,
    installed: async () => (await seed.api(den.admin, "/v1/org/modules")).body,
    async addPrompt() {
      const result = await seed.api(den.admin, "/v1/org/modules", {
        method: "PUT", body: JSON.stringify({
          expectedRevision: 1, moduleId: "outline",
          manifest: {
            id: "outline", name: "Outline", version: "1", reason: "Use an outline prompt.",
            permissions: ["composer.style"], actions: [], surfaces: { composer: { placeholder: "Write an outline" } },
          },
        }),
      });
      if (!result.response.ok) throw new Error(`Publish outline: HTTP ${result.response.status}`);
    },
    async disable() {
      const change = await seed.api(den.admin, "/v1/admin/features/openworkModules", {
        method: "PUT", body: JSON.stringify({ enabled: false }),
      });
      if (!change.response.ok) throw new Error(`Disable modules: HTTP ${change.response.status}`);
    },
  };
}, { timeout: 360_000, resources: { surfaces: ["appWeb"], services: ["den", "mock"] } });

test("a member can allow a module and insert a starter without sending the draft", async ({ user, world, probe, step, evidence, agent }) => {
  await step("before: the installed module asks for permission without showing its composer button", async () => {
    await user.resizeViewport({ width: 1240, height: 860, deviceScaleFactor: 1 });
    await user.navigate(world.home);
    await user.see(approval, ready);
    await user.see({ text: moduleName }, ready);
    await user.see({ text: reason }, ready);
    const permission = "Insert text into your message draft.";
    await user.see({ text: permission }, ready);
    // Count mounted buttons as well: a dialog can hide background controls from role queries.
    const { elements: buttons } = await probe.dom("button");
    const labeled = await probe.dom(`button[aria-label="${actionTitle}"]`);
    const actionMissing = !buttons.some((button) => button.text === actionTitle) && labeled.elements.length === 0;
    evidence.recordAssertionEvidence("Meeting notes requests draft access before its button appears", `The review says “${permission}”; the insert button is ${actionMissing ? "absent" : "already present"}.`, actionMissing);
    expect(actionMissing).toBe(true);
    await user.screenshot();
  });

  await step("when the member allows the module, its button appears without changing the draft", async () => {
    await user.click(approval);
    await user.see(action, ready);
    await user.notSee(approval, { timeoutMs: 5_000 });
    await user.see("composer", { ...ready, editable: true });
    const draft = (await probe.composer()).draftText;
    evidence.recordAssertionEvidence("Allowing the module leaves the draft alone", `“${actionTitle}” is available; the draft is ${draft ? JSON.stringify(draft) : "empty"}.`, draft === "");
    expect(draft).toBe("");
    await user.screenshot();
  });

  await step("after: clicking the module button puts the starter in an editable, unsent draft", async () => {
    await user.click(action);
    await user.see("composer", { ...ready, editable: true });
    const state = await probe.eventually(() => probe.composer(), {
      within: 10_000, until: (value) => value.draftText === snippet, label: "the starter is in the draft",
    });
    const stayedInDraft = state.composerEditable && state.draftText === snippet && state.userMessageCount === 0;
    evidence.recordAssertionEvidence("The module inserts text without sending a message", `Draft: “${state.draftText}”; ${state.userMessageCount} sent messages.`, stayedInDraft);
    expect(stayedInDraft).toBe(true);
    await user.screenshot();
  });

  const preview = {
    id: "local-notes", name: "Local notes", version: "1", reason: "Preview a private writing tool and artifact layout on this device.",
    permissions: ["composer.style", "composer.insert", "artifacts.style", "library.add", "composer.read"],
    modifications: { "artifacts.search": { placeholder: "Find a saved note or artifact" } },
    placements: [{ target: "composer.button.send", position: "before", action: "stamp" }],
    surfaces: {
      artifacts: { layout: "list" },
      library: [
        { title: "Notes workspace", composer: true, buttons: ["count"] },
        { title: "Second draft", composer: true, buttons: ["count", "upper"], submit: "upper" },
      ],
    },
    actions: [
      { id: "stamp", title: "Add note", kind: "local", code: "return ' Note: ' + input.text.toUpperCase()", input: "text", result: "insert" },
      { id: "grid", title: "Show as grid", kind: "layout", layout: "grid" },
      { id: "count", title: "Count characters", kind: "local", input: "draft", code: "return 'Characters: ' + input.text.length" },
      { id: "upper", title: "Capitalize", kind: "local", input: "draft", code: "return input.text.toUpperCase()" },
    ],
  };
  await step("the agent previews an edit of an installed client module, then restores the original", async () => {
    const catalog = await agent.run("modules.inspect", { includeSchema: true });
    expect(catalog).toMatchObject({ schema: { properties: { modifications: {}, placements: {}, actions: {}, surfaces: {} } } });
    if (!isRecord(catalog) || !Array.isArray(catalog.installed) || !isRecord(catalog.installed[0])) throw new Error("Missing installed source.");
    const { hosting, ...source } = catalog.installed[0];
    expect(hosting).toBe("client");
    const replacement = { role: "button", label: "Start a private outline" } as const;
    await agent.run("modules.preview", { installedRevision: catalog.revision, manifest: {
      ...source, actions: [{ id: "summary-starter", title: replacement.label, kind: "insert", text: "Private outline" }],
    } });
    await user.see({ text: /This local edit replaces the installed module/ }, ready);
    await user.click(approval);
    await user.see(replacement, ready);
    await user.notSee(action);
    await user.screenshot();
    await agent.run("modules.discard");
    await user.see(action, ready);
    await user.notSee(replacement);
    expect((await probe.composer()).draftText).toBe(snippet);
    expect(await world.installed()).toMatchObject({ revision: 1, modules: [{ actions: [{ title: actionTitle }] }] });
  });
  const command = async (prefix: string) => {
    const actions = await agent.actions();
    const action = Array.isArray(actions) && actions.find(item => typeof item?.id === "string" && item.id.startsWith(prefix) && !item.disabled);
    if (!action) throw new Error(`Missing live action: ${prefix}`);
    return String(action.id);
  };
  await step("a local agent proposes client source and the member reviews it", async () => {
    await agent.run("modules.preview", { manifest: preview });
    await user.see(approval, ready);
    await user.notSee({ role: "button", label: "Add note" });
    await user.click(approval);
    await user.see({ role: "button", label: "Add note" }, ready);
    await user.screenshot();
  });
  await step("the agent invokes a discovered local program in the active composer", async () => {
    const id = await command("module.local-notes.stamp.toolbar.");
    await agent.run(id, { text: "private" });
    const state = await probe.composer();
    expect(state.draftText).toContain("Note: PRIVATE");
    expect(state.userMessageCount).toBe(0);
    evidence.recordAssertionEvidence("The client ran the program on supplied text", state.draftText, state.draftText.includes("Note: PRIVATE"));
    await user.screenshot();
  });
  await step("declining an edit keeps the original command; accepting it retires the old command", async () => {
    const prefix = "module.local-notes.stamp.toolbar.";
    const original = await command(prefix);
    const changed = { ...preview, actions: preview.actions.map(item => item.id === "stamp"
      ? { ...item, title: "Add heading", code: "return ' Heading: ' + input.text" } : item) };
    await agent.run("modules.preview", { manifest: changed });
    await user.click({ role: "button", label: "Not now" });
    await user.see({ role: "button", label: "Add note" }, ready);
    expect(await command(prefix)).toBe(original);
    await agent.run("modules.preview", { manifest: changed });
    await user.click(approval);
    await user.see({ role: "button", label: "Add heading" }, ready);
    const edited = await command(prefix);
    expect(edited).not.toBe(original);
    await agent.run(edited, { text: "Decisions" });
    const result = await probe.composer();
    expect(result.draftText).toContain("Heading: Decisions");
    expect(result.userMessageCount).toBe(0);
    await user.screenshot();
  });
  await step("the Library mounts a real editable composer for the module", async () => {
    await agent.run("library.open");
    await user.see({ text: "Notes workspace" }, ready);
    const composer = '[data-module-library="local-notes"] [data-composer-editor][contenteditable="true"]';
    await user.type({ role: "textbox", label: "Notes workspace" }, "hello");
    await user.press("Enter");
    await user.see({ role: "button", label: "Use draft" }, ready);
    await user.click({ role: "button", label: "Use draft" });
    await user.see({ text: "Characters: 5" }, ready);
    await user.type({ role: "textbox", label: "Second draft" }, "independent");
    await user.press("Enter");
    await user.click({ role: "button", label: "Use draft" });
    await user.see({ text: "INDEPENDENT" }, ready);
    await user.see({ text: "Characters: 5" }, ready);
    const draft = (await probe.dom(composer)).elements[0]?.text;
    expect(draft).toBe("hello");
    evidence.recordAssertionEvidence("A local action ran and left the Library draft intact", draft ?? "missing", draft === "hello");
    await user.screenshot();
  });
  await step("the agent switches the native Artifacts list to a grid and drops the preview", async () => {
    await agent.run("artifacts.open");
    await user.see({ role: "button", label: "Show as grid" }, ready);
    await user.see({ role: "button", label: "Open Project checklist" }, ready);
    await user.see({ role: "button", label: "Open Release notes" }, ready);
    expect((await probe.dom('input[placeholder="Find a saved note or artifact"]')).elements).toHaveLength(1);
    expect((await probe.dom('[data-artifacts-layout="list"] li')).elements.length).toBeGreaterThanOrEqual(2);
    await user.screenshot();
    const grid = await command("module.local-notes.grid.artifacts.");
    await agent.run(grid, {});
    const shown = (await probe.eventually(() => probe.dom('[data-artifacts-layout="grid"]'), {
      label: "the grid is active", within: 5000, until: state => state.elements.length === 1,
    })).elements.length;
    expect(shown).toBe(1);
    evidence.recordAssertionEvidence("The reviewed agent command switched the live Artifacts layout", `Grid regions: ${shown}`, shown === 1);
    await user.screenshot();
    expect(await world.installed()).toMatchObject({ revision: 1, modules: [{ id: "meeting-notes" }] });
    await agent.run("modules.discard");
    await user.notSee({ role: "button", label: "Show as grid" });
    expect((await probe.dom('input[placeholder="Search artifacts"]')).elements).toHaveLength(1);
    expect((await probe.dom("[data-artifacts-layout]")).elements.length).toBe(0);
    await user.screenshot();
  });
  await step("native Artifact commands still filter and open an item with the preview removed", async () => {
    await agent.run("artifacts.filter", { text: "checklist" });
    await user.notSee({ role: "button", label: "Open Release notes" });
    const results = await agent.run("artifacts.list");
    expect(results).toMatchObject({ search: "checklist", items: [{ title: "Project checklist" }] });
    if (!isRecord(results) || !Array.isArray(results.items) || !isRecord(results.items[0])) throw new Error("No filtered result.");
    await agent.run("artifacts.select", { id: results.items[0].id });
    await user.see({ role: "button", label: "Open in chat" }, ready);
    const selected = (await probe.dom('[data-artifacts-workspace] button[aria-current="true"]')).elements[0]?.text;
    evidence.recordAssertionEvidence("The agent selected the filtered native row", selected ?? "missing", selected === "Project checklist");
    expect(selected).toBe("Project checklist");
    await agent.run("artifacts.filter", { text: "" });
    await user.see({ role: "button", label: "Open Release notes" }, ready);
    await user.screenshot();
  });
  await step("before: one approved module supplies the composer prompt", async () => {
    await user.navigate(world.home);
    await user.see(action, ready);
    await user.click("composer");
    await user.press("Meta+A");
    await user.press("Backspace");
    await user.see({ text: "Write meeting notes" }, ready);
    expect((await probe.composer()).draftText).toBe("");
    expect((await probe.dom('[data-composer-editor][aria-placeholder="Write meeting notes"]')).elements).toHaveLength(1);
    await user.screenshot();
  });
  await step("after: two approved prompts restore the native prompt and keep the starter", async () => {
    await world.addPrompt();
    await user.see({ text: moduleName }, ready);
    await user.click(approval);
    await user.see({ text: "Outline" }, ready);
    await user.click(approval);
    await user.see(action, ready);
    await user.notSee(approval);
    await user.see({ text: "Describe your task..." }, ready);
    expect((await probe.dom('[data-composer-editor][aria-placeholder="Describe your task..."]')).elements).toHaveLength(1);
    expect(await agent.run("modules.ui.inspect", { path: "composer" })).toMatchObject({
      registryChoices: expect.arrayContaining([expect.objectContaining({
        target: "composer.placeholder", candidates: ["registry/meeting-notes", "registry/outline"], selected: "openwork", conflict: true,
      })]),
    });
    await user.screenshot();
  });
  await step("disabling modules withdraws the installed controls and commands in an open window", async () => {
    await world.disable();
    await probe.eventually(() => probe.dom("[data-module-action]"), {
      within: 30_000, until: value => value.elements.length === 0, label: "registry revalidation removes the installed controls",
    });
    await user.notSee(action);
    await user.see("composer", { ...ready, editable: true });
    const commands = await agent.actions();
    if (!Array.isArray(commands)) throw new Error("Missing action catalog after disabling modules.");
    const remaining = commands.filter(item => /^(modules?\.|artifacts\.(list|filter|select|open)$|library\.open$)/.test(item.id));
    evidence.recordAssertionEvidence("The live window returned to the native composer", `Remaining module commands: ${remaining.length}`, remaining.length === 0);
    expect(remaining).toHaveLength(0);
    await user.screenshot();
  });
});
