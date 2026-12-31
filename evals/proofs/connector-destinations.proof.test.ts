import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { connectorDestinations } from "../worlds/connector-destinations.ts";

const test = spec.world((seed) => connectorDestinations(seed), {
  timeout: 600_000,
  resources: { surfaces: ["desktop"], services: ["den"], nativeReason: "Choosing where a connector works exists only in the signed-out desktop app." },
});
const wait = { timeoutMs: 60_000 };
const connectors = {
  linear: { role: "button", label: /^Linear\s*Plan sprints/ },
  context7: { role: "button", label: /^Context7/ },
  custom: { role: "button", label: /^Custom connector/ },
} as const;
const reviewed = (name: string) => `[data-review-connector="${name}"]`;
const add = { role: "button", label: "Add connector" } as const;

test("a signed-out person chooses where a connector works and reviews local ones after signing in", async ({ world, user, probe, step, evidence }) => {
  await user.resizeViewport({ width: 1180, height: 820, deviceScaleFactor: 1 });
  const onThisComputer = (name: string) => probe.eventually(() => probe.dom('[data-library-section="mac"]'), {
    label: `${name} is listed on this computer`, within: 60_000, until: (sections) => sections.elements.some((section) => section.text.includes(name)),
  });
  await step("Library leads with Add connector and never says MCP", async () => {
    await user.click({ role: "button", label: "Library" });
    await user.see(add, wait);
    await user.click(add);
    await user.see(connectors.linear, wait);
    await user.see(connectors.custom);
    const dialog = (await probe.dom('[data-testid="add-connector"]')).elements[0]?.text ?? "";
    evidence.recordAssertionEvidence("The setup dialog uses plain words", dialog, !dialog.includes("MCP"));
    expect(dialog).not.toContain("MCP");
    await user.screenshot();
  });
  await step("a connector can stay on this computer without an account", async () => {
    await user.click(connectors.context7);
    await user.see({ text: "Where do you want to use Context7?" });
    await user.see({ text: "Recommended" });
    await user.screenshot();
    await user.click({ role: "button", label: /^Just on this computer/ });
    await user.see({ text: "Context7 added to this computer." }, wait);
    await user.notSee({ testId: "add-connector" });
    const opened = await world.openedInBrowser();
    evidence.recordAssertionEvidence("No sign-in was started", `${opened.length} browser pages opened`, opened.length === 0);
    expect(opened).toEqual([]);
    await onThisComputer("Context7");
    await user.screenshot();
  });
  await step("a custom connector can run as a command on this computer", async () => {
    await user.click(add);
    await user.click(connectors.custom);
    await user.see({ text: "Where do you want to use this connector?" });
    await user.click({ role: "button", label: /^Just on this computer/ });
    await user.see({ text: "Add a custom connector" }, wait);
    await user.type({ label: "Name" }, "project-files");
    await user.click({ role: "button", label: "Command on this computer" });
    await user.type({ placeholder: "npx -y @modelcontextprotocol/server-sequential-thinking" }, world.localCommand);
    await user.screenshot();
    await user.click({ role: "button", label: "Add connector", nth: 1 });
    await onThisComputer("project-files");
    await user.screenshot();
  });
  await step("Access everywhere starts sign-in for the chosen connector", async () => {
    await user.click(add);
    await user.click(connectors.linear);
    await user.see({ text: "Sign in to use Linear on your devices and the web." });
    await user.screenshot();
    await user.click({ role: "button", label: /^Access everywhere/ });
    const opened = await probe.eventually(() => world.openedInBrowser(), { label: "Sign-in opens in the browser", within: 20_000, until: (urls) => urls.length > 0 });
    evidence.recordAssertionEvidence("One sign-in page opened", String(opened.length), opened.length === 1);
    expect(opened).toHaveLength(1);
    expect(await world.accountConnectors()).toEqual([]);
  });
  await step("signing in returns to setting up Linear, with no second choice", async () => {
    await user.click({ role: "button", label: "Account menu" });
    await user.click({ text: "Paste sign-in code" });
    await user.type({ label: "Sign-in link or one-time code" }, await world.signInCode());
    await user.click({ role: "button", label: "Finish sign-in" });
    await user.see({ testId: "library-connector-setup" }, wait);
    await user.see({ role: "button", label: "Sign in with Linear" }, wait);
    await user.notSee({ testId: "connector-account-review" });
    await user.screenshot();
  });
  await step("leaving setup offers an optional review of local connectors", async () => {
    await user.press(process.platform === "darwin" ? "Meta+N" : "Control+N");
    await user.see({ testId: "connector-account-review" }, wait);
    await user.see({ text: "Use your connectors everywhere?" });
    await user.see({ role: "button", label: "Not now" });
    const local = (await probe.dom(`${reviewed("project-files")} [aria-disabled="true"], ${reviewed("project-files")} [data-disabled]`)).elements.length;
    evidence.recordAssertionEvidence("A local command cannot be selected", `${local} locked checkbox`, local > 0);
    expect(local).toBeGreaterThan(0);
    expect(await world.accountConnectors()).toEqual([]);
    await user.screenshot();
  });
  await step("setting up one adds it for this person only and keeps the local copy", async () => {
    await user.click({ role: "button", label: "Set up Context7" });
    await user.see({ role: "button", label: "Done" }, wait);
    await user.screenshot();
    const account = await world.accountConnectors();
    evidence.recordAssertionEvidence("One personal connector, shared with nobody", JSON.stringify(account), account.length === 1 && !account[0]?.orgWide);
    expect(account).toEqual([{ name: "Context7", url: "https://mcp.context7.com/mcp", orgWide: false }]);
    await user.click({ role: "button", label: "Done" });
    await user.notSee({ testId: "connector-account-review" });
  });
  await step("the review does not come back, and Add connector goes straight to the catalog", async () => {
    await user.reload();
    await user.see("composer", { ...wait, editable: true });
    await user.notSee({ testId: "connector-account-review" });
    await user.click({ role: "button", label: "Library" });
    await onThisComputer("Context7");
    await onThisComputer("project-files");
    await user.see(add, wait);
    await user.click(add);
    await user.see({ testId: "library-connector-catalog" }, wait);
    await user.notSee({ testId: "add-connector" });
    await user.screenshot();
  });
});
