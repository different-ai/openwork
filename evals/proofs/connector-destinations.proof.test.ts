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
const add = { role: "button", label: "Add connector" } as const;

test("a signed-out person chooses where a connector works and changes who can use a local one once sharing is on", async ({ world, user, probe, step, evidence }) => {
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
    await user.screenshot();
  });
  const row = (name: string) => ({ role: "button", label: new RegExp(`^Who can use ${name}:`) }) as const;
  const who = async (name: string, access: string) => user.see({ role: "button", label: `Who can use ${name}: ${access}` }, wait);
  await step("by default, local connectors cannot be shared", async () => {
    await user.press(process.platform === "darwin" ? "Meta+N" : "Control+N");
    await user.see("composer", { ...wait, editable: true });
    await user.click({ role: "button", label: "Library" });
    await onThisComputer("Context7");
    await onThisComputer("project-files");
    const controls = (await probe.dom("[data-connector-access]")).elements.length;
    evidence.recordAssertionEvidence("No access controls while the feature is off", `${controls} controls`, controls === 0);
    expect(controls).toBe(0);
    await user.screenshot();
  });
  await step("with sharing on, every connector says who can use it", async () => {
    await world.allowSharing();
    await user.reload();
    await who("Context7", "This computer");
    await user.notSee(row("project-files"));
    await user.click(row("Context7"));
    await user.see({ text: "On all your devices" });
    await user.notSee({ text: "Everyone at Example Studio" });
    await user.screenshot();
  });
  await step("choosing Only you adds it to the account and shares nothing", async () => {
    await user.click({ text: "On all your devices" });
    await who("Context7", "Only you");
    const account = await world.accountConnectors();
    evidence.recordAssertionEvidence("One private connector", JSON.stringify(account), account.length === 1 && !account[0]?.orgWide && account[0]?.teams === 0);
    expect(account).toEqual([{ name: "Context7", url: "https://mcp.context7.com/mcp", orgWide: false, teams: 0 }]);
    await user.screenshot();
  });
  await step("sharing with a team names it on the row", async () => {
    await user.click(row("Context7"));
    await user.click({ text: "People or teams…" });
    await user.click({ role: "button", label: "Add team" }, wait);
    await user.click({ text: "Design" });
    await user.screenshot();
    await user.click({ role: "button", label: "Share with Design" });
    await who("Context7", "Design");
    expect((await world.accountConnectors())[0]?.teams).toBe(1);
    await user.screenshot();
  });
  await step("selected connectors change together", async () => {
    await user.hover({ text: "Search product docs with richer context." });
    await user.click({ role: "checkbox", label: "Select Context7" });
    await user.click({ role: "checkbox", label: "Select Notion" });
    await user.see({ text: "2 selected" });
    await user.screenshot();
    await user.click({ role: "button", label: /Change access$/ });
    await user.click({ text: "On all your devices" });
    await who("Context7", "Only you");
    await who("Notion", "Only you");
    const account = (await world.accountConnectors()).map(({ name, orgWide, teams }) => ({ name, orgWide, teams })).sort((a, b) => a.name.localeCompare(b.name));
    evidence.recordAssertionEvidence("Both are private to this person", JSON.stringify(account), account.length === 2 && account.every((item) => !item.orgWide && item.teams === 0));
    expect(account).toEqual([{ name: "Context7", orgWide: false, teams: 0 }, { name: "Notion", orgWide: false, teams: 0 }]);
    await user.screenshot();
  });
  await step("This computer asks first, then removes only the account copy", async () => {
    await user.click(row("Context7"));
    await user.see({ text: "On all your devices" });
    await user.press("Home");
    await user.press("Enter");
    await user.see({ text: "Keep Context7 only on this computer?" });
    await user.screenshot();
    await user.click({ role: "button", label: "Remove from account" });
    await who("Context7", "This computer");
    expect((await world.accountConnectors()).map((item) => item.name)).toEqual(["Notion"]);
  });
  await step("Add connector opens the catalog once signed in", async () => {
    await user.click(add);
    await user.see({ testId: "library-connector-catalog" }, wait);
    await user.notSee({ testId: "add-connector" });
    await user.screenshot();
  });
});
