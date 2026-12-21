import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { workbotAdminPaneWorld } from "../worlds/workbot-admin-pane.ts";

const test = spec.world(workbotAdminPaneWorld, {
  timeout: 600_000,
  needs: { commands: ["pnpm"] },
  resources: { surfaces: ["web"], services: ["den"] },
});

const WITHIN = 45_000;
const SETTINGS = "/dashboard/workbot-settings";
const sidebar = { role: "link", label: "Workbot settings", testId: "dashboard-nav-workbot-settings" } as const;
const workbotTab = { role: "tab", label: "Workbot" } as const;
const picker = { role: "combobox", label: "Editing settings for" } as const;
const defaults = { text: /Teams use these defaults unless/ };

test("an owner opens Everyone’s Workbot settings from Manage and changes and restores Engineering’s Workbot name", async ({ world, user, probe, step, evidence }) => {
  const owner = user.on(world.owner);
  const page = probe.on(world.owner);
  const engineering = `${SETTINGS}?team=${encodeURIComponent(world.team.id)}`;
  const engineeringOnly = { text: `Changes here apply only to ${world.team.name}.` };
  const route = () => page.url().then((href) => {
    const { pathname, search, hash } = new URL(href);
    return `${pathname}${search}${hash}`;
  });
  const waitForRoute = (destination: string, label: string) => page.eventually(route, {
    within: WITHIN,
    label,
    until: (seen) => seen === destination,
  });

  await step("before: Engineering’s team page offers a shortcut instead of a second editor", async () => {
    const shortcut = { role: "link", label: "Open Workbot settings for Engineering", testId: "team-workbot-settings-link" } as const;
    await owner.see(shortcut, { timeoutMs: WITHIN });
    await owner.notSee(workbotTab, { timeoutMs: 1_000 });
    const targets = await page.linkTargets('[data-testid="team-workbot-settings-link"]');
    const goesToEngineering = targets.length === 1 && targets[0] === new URL(engineering, world.webUrl).href;
    evidence.recordAssertionEvidence("Engineering has one Workbot settings shortcut", `${targets.length} shortcut; it points to Engineering in the standalone editor, and there is no Workbot tab.`, goesToEngineering);
    expect(goesToEngineering).toBe(true);
    await owner.screenshot();
  });

  await step("after: the sidebar opens Workbot settings for Everyone", async () => {
    await owner.see(sidebar, { timeoutMs: WITHIN });
    await owner.click(sidebar);
    await owner.see({ role: "heading", label: "Workbot settings" }, { timeoutMs: WITHIN });
    await owner.see(picker, { value: "Everyone", timeoutMs: WITHIN });
    await owner.see(defaults, { timeoutMs: WITHIN });
    await owner.see({ role: "heading", label: "General" }, { timeoutMs: WITHIN });
    const address = await waitForRoute(SETTINGS, "the settings address has no team selected");
    evidence.recordAssertionEvidence("Manage opens Everyone by default", `The audience is Everyone, General is visible, and the address is ${address}.`, address === SETTINGS);
    await owner.screenshot();
  });

  await step("after: searching and choosing Engineering opens its inherited settings", async () => {
    await owner.click(picker);
    await owner.see({ role: "option", label: "Everyone" }, { timeoutMs: WITHIN });
    await owner.type(picker, "Engin", { replace: true });
    const option = { role: "option", label: world.team.name } as const;
    await owner.see(option, { timeoutMs: WITHIN });
    const whileSearching = await route();
    expect(whileSearching).toBe(SETTINGS);
    await owner.click(option);
    const afterSelection = await waitForRoute(engineering, "the settings address identifies Engineering");
    await owner.see(picker, { value: world.team.name, timeoutMs: WITHIN });
    await owner.see(engineeringOnly, { timeoutMs: WITHIN });
    await owner.see({ text: "From Everyone" }, { timeoutMs: WITHIN });
    evidence.recordAssertionEvidence("The audience changes only after choosing the team", "Typing did not change the address. Choosing Engineering added its team parameter and showed inherited settings.", whileSearching === SETTINGS && afterSelection === engineering);
    await owner.screenshot();
  });

  await step("save a team name, verify it after reload and restore the default", async () => {
    const name = { testId: "team-workbot-name-input" } as const;
    const reset = { role: "button", label: "Use Everyone's setting for Name" } as const;
    await owner.type(name, "Forge", { replace: true });
    await owner.click({ role: "button", label: "Save name" });
    await owner.see(reset, { timeoutMs: WITHIN });
    await owner.reload();
    await owner.see(name, { value: "Forge", timeoutMs: WITHIN });
    await owner.click(reset);
    await owner.see(name, { value: "Workbot", timeoutMs: WITHIN });
  });

  await step("then: refreshing keeps Engineering, while a fresh sidebar click opens Everyone", async () => {
    await owner.reload();
    await owner.see(engineeringOnly, { timeoutMs: WITHIN });
    const afterRefresh = await waitForRoute(engineering, "the refreshed address still points to Engineering");
    await owner.click(sidebar);
    await owner.see(defaults, { timeoutMs: WITHIN });
    const afterSidebarClick = await waitForRoute(SETTINGS, "the sidebar reset the audience to Everyone");
    evidence.recordAssertionEvidence("A team link is durable but the sidebar does not remember the last team", "Refresh kept Engineering; clicking Workbot settings again returned to Everyone with no team parameter.", afterRefresh === engineering && afterSidebarClick === SETTINGS);
  });

  await step("after: saved Teams links still open the intended audience", async () => {
    await owner.navigate(world.legacyTeamUrl);
    await owner.see(engineeringOnly, { timeoutMs: WITHIN });
    const fromTeamBookmark = await waitForRoute(engineering, "the old Workbot tab link opened Engineering");
    await owner.navigate(world.legacyEveryoneUrl);
    await owner.see(defaults, { timeoutMs: WITHIN });
    const fromEveryoneBookmark = await waitForRoute(`${SETTINGS}#agent-health`, "the old Everyone link kept the agent health bookmark");
    evidence.recordAssertionEvidence("Existing bookmarks keep their audience and destination", "The old Engineering link selected Engineering; the old Everyone link kept the agent health fragment.", fromTeamBookmark === engineering && fromEveryoneBookmark === `${SETTINGS}#agent-health`);
  });

  await step("after: a stale team link cannot open Everyone’s editor by accident", async () => {
    await owner.navigate(new URL(`${SETTINGS}?team=missing-team`, world.webUrl).href);
    await owner.see({ text: /This team isn't available/ }, { timeoutMs: WITHIN });
    await owner.see({ role: "link", label: /Open Everyone.s settings/ }, { timeoutMs: WITHIN });
    await owner.notSee({ testId: "team-workbot" }, { timeoutMs: 1_000 });
    const editors = (await page.dom('[data-testid="team-workbot"]')).elements.length;
    evidence.recordAssertionEvidence("An unavailable team does not fall back to Everyone", `The team notice and explicit link to Everyone were visible; ${editors} settings editors were mounted.`, editors === 0);
    expect(editors).toBe(0);
    await owner.screenshot();
  });

  await step("then: a member without settings access cannot open the editor from a shared link", async () => {
    const member = user.on(world.member);
    await member.see({ testId: "dashboard-nav-home" }, { timeoutMs: WITHIN });
    await member.notSee(sidebar, { timeoutMs: 1_000 });
    await member.navigate(new URL(engineering, world.webUrl).href);
    const memberPage = probe.on(world.member);
    await memberPage.eventually(async () => new URL(await memberPage.url()).pathname, {
      within: WITHIN, label: "the member returns to Home", until: (path) => path === "/dashboard",
    });
    await member.see({ testId: "dashboard-nav-home" }, { timeoutMs: WITHIN });
    await member.notSee({ testId: "team-workbot" }, { timeoutMs: 1_000 });
    const editors = (await probe.on(world.member).dom('[data-testid="team-workbot"]')).elements.length;
    evidence.recordAssertionEvidence("The shared link does not grant settings access", `The ordinary member had no Workbot settings entry, returned to Home, and had ${editors} settings editors mounted.`, editors === 0);
    expect(editors).toBe(0);
    await member.screenshot();
  });
});
