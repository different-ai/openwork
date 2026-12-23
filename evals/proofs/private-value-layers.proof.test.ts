import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import type { Target } from "@openwork/testkit";
import { privateValuesAdminWorld } from "../worlds/private-values.ts";

const test = spec.world(privateValuesAdminWorld, {
  timeout: 900_000,
  resources: {
    surfaces: ["web", "desktop"],
    services: ["den", "mock"],
    nativeReason: "The desktop's main process decides each use from the organization's rules, runs the command that prints the value and gives it to the program; a browser tab has none of that.",
  },
});

const card: Target = { testId: "session-computer-request" };
const id = (name: string): Target => ({ testId: `session-computer-credential-${name}` });

test("a person allows a key for one chat and later scripts run without a prompt, a new website still asks, and an admin's rules bound all of it", async ({ world, user, agent, probe, step, evidence }) => {
  const sessionId = world.session.sessionId;
  const admin = user.on(world.web);
  const adminPage = probe.on(world.web);
  const agentSaw: string[] = [];
  const lines = async (selector: string) => (await probe.dom(selector)).elements.map((element) => element.text.replace(/\s+/g, " ").trim());
  const count = async (selector: string) => (await probe.dom(selector)).elements.length;
  const cards = () => count('[data-testid="session-computer-request"]');
  const receipts = () => lines('[data-testid="session-private-value-receipt"]');
  const script = (label: string) => ["/bin/sh", "-c", `printf "${label} length=%s" "\${#BILLING_PASSWORD}"`];
  const run = (label: string, item: "billing/password" | "billing/email" = "billing/password") => agent.privateValues({
    sessionId, args: { values: [{ name: "BILLING_PASSWORD", command: world.vaultRead(item) }], run: { command: script(label) } },
  }).then((reply) => { agentSaw.push(JSON.stringify(reply)); return reply; });
  const request = () => agent.privateValues({
    sessionId, args: { values: [{ name: "BILLING_PASSWORD", command: world.vaultRead("billing/password") }], request: { method: "GET", url: `${world.signInUrl}status`, headers: { "X-Billing-Key": "{{BILLING_PASSWORD}}" } } },
  }).then((reply) => { agentSaw.push(JSON.stringify(reply)); return reply; });
  const saveInDen = async () => {
    await admin.click("Save changes");
    await adminPage.eventually(async () => (await adminPage.dom('[data-testid="agent-permissions-save-bar"]')).elements.length, {
      within: 30_000, label: "Den has saved the change", until: (bars) => bars === 0,
    });
  };
  const chooseDial = async (label: string) => {
    await admin.click({ testId: "private-value-rule-dial" });
    await admin.click({ role: "option", label });
  };

  await step("before: the admin has set nothing, so Den shows the built-in rule: the member decides", async () => {
    await admin.see({ testId: "private-value-rules" }, { timeoutMs: 90_000 });
    const rule = (await adminPage.dom('[data-testid="private-value-rule"]')).elements.map((element) => element.text.replace(/\s+/g, " ").trim());
    evidence.recordAssertionEvidence("Den's Browser tab lists the rule for any private value", rule.join(" | ").slice(0, 300), rule.length === 1 && rule[0].includes("Member decides"));
    await admin.screenshot();
    expect(rule).toHaveLength(1);
    expect(rule[0]).toContain("Any private value, anywhere");
    await agent.run("session.open", { sessionId });
    if (await probe.has("Not now")) await user.click({ role: "button", label: "Not now" });
    await user.see("composer", { editable: true, timeoutMs: 60_000 });
  });

  await step("after: the first script that needs the key asks one question, with the suggested answer and its other choices in one button", async () => {
    const running = await probe.eventually(async () => {
      const attempt = run("first");
      const shown = await probe.eventually(cards, { within: 8_000, label: "a prompt", until: (found) => found > 0 }).then(() => true, () => false);
      if (shown) return { attempt };
      await attempt;
      return null;
    }, { within: 150_000, label: "the desktop has private values on and asks", until: (found) => found !== null });
    if (!running) throw new Error("The desktop never asked about the first script.");
    const title = (await lines('[data-testid="session-computer-credential-title"]')).join(" ");
    const shell = (await probe.dom('[data-testid="session-computer-credential-primary"] button')).elements.map((element) => element.text.replace(/\s+/g, " ").trim());
    const outside = await count('[data-testid="session-computer-request"] button[aria-label="More choices"]:not([data-testid="session-computer-credential-primary"] *)');
    await user.screenshot();
    await user.click(id("more"));
    await user.see(id("menu"));
    const menu = await lines('[data-testid="session-computer-credential-menu"] [role="menuitem"]');
    await user.screenshot();
    await user.press("Escape");
    await user.click(id("always"));
    const ran = await running.attempt;
    evidence.recordAssertionEvidence("One question, one split primary button, three single-line choices",
      `title: ${JSON.stringify(title)}; buttons inside the primary shell: ${JSON.stringify(shell)}; chevrons outside it: ${outside}; menu rows: ${JSON.stringify(menu)}; the script ran ok=${ran.ok} output=${JSON.stringify(String(ran.output ?? ""))}`,
      ran.ok === true && shell.length === 2 && outside === 0 && menu.length === 3);
    expect(title).toBe("Use BILLING_PASSWORD to run sh?");
    expect(shell[0]).toContain("Allow for this chat");
    expect(shell).toHaveLength(2);
    expect(outside).toBe(0);
    expect(menu).toEqual(["Allow once", "Allow for this chat", "Always allow in this workspace"]);
    expect(ran).toMatchObject({ ok: true, exitCode: 0 });
    expect(String(ran.output)).toBe(`first length=${world.password.length}`);
  });

  await step("after: a different script with the same key runs without a prompt, and the chat says who allowed it", async () => {
    const vaultBefore = world.vaultRuns().length;
    const ran = await run("second");
    const asked = await cards();
    await user.see({ testId: "session-private-value-pill" });
    const pill = (await lines('[data-testid="session-private-value-pill"]')).join(" ");
    await user.click({ testId: "session-private-value-pill" });
    const keys = await probe.eventually(() => lines('[data-testid="session-private-value-key"]'), { within: 15_000, label: "the pill lists the allowed key", until: (found) => found.length >= 1 });
    await user.screenshot();
    await user.press("Escape");
    const rows = await receipts();
    evidence.recordAssertionEvidence("A second command with the allowed key shows no prompt, adds no line to the thread, and the keys pill says who allowed it",
      `ok=${ran.ok} output=${JSON.stringify(String(ran.output ?? ""))}; prompts shown: ${asked}; vault runs for it: ${world.vaultRuns().length - vaultBefore}; thread receipts: ${JSON.stringify(rows)}; pill: ${JSON.stringify(pill)}; keys: ${JSON.stringify(keys)}`,
      ran.ok === true && asked === 0 && rows.length === 0 && keys[0]?.includes("Allowed by you") === true);
    await user.screenshot();
    expect(ran).toMatchObject({ ok: true, exitCode: 0 });
    expect(String(ran.output)).toBe(`second length=${world.password.length}`);
    expect(asked).toBe(0);
    expect(rows).toEqual([]);
    expect(keys[0]).toContain("BILLING_PASSWORD");
    expect(keys[0]).toContain("Allowed by you");
    expect(pill).toContain("1 key");
  });

  await step("the same key going to a website for the first time still asks, and saying no uses nothing", async () => {
    const sending = request();
    await user.see(card, { timeoutMs: 30_000 });
    const title = (await lines('[data-testid="session-computer-credential-title"]')).join(" ");
    await user.screenshot();
    await user.click(id("dismiss"));
    const refused = await sending;
    evidence.recordAssertionEvidence("A chat-wide yes for programs does not cover a website", `title: ${JSON.stringify(title)}; the agent got ok=${refused.ok} code=${refused.code}`, refused.ok === false && title.includes("send a request to"));
    expect(title).toContain("Use BILLING_PASSWORD to send a request to");
    expect(refused).toMatchObject({ ok: false, code: "credential_declined" });
  });

  await step("the person turns on hands-off for this chat, and a key that was never asked about runs in a script without a prompt", async () => {
    await user.click({ testId: "session-private-value-pill" });
    await user.see({ testId: "session-private-value-hands-off" });
    await user.screenshot();
    await user.click({ testId: "session-private-value-hands-off" });
    await user.press("Escape");
    const ran = await run("third", "billing/email");
    const asked = await cards();
    const pill = await probe.eventually(() => lines('[data-testid="session-private-value-pill"]'), { within: 15_000, label: "the pill says hands-off", until: (found) => found.join(" ").includes("Hands-off") });
    const website = request();
    await user.see(card, { timeoutMs: 30_000 });
    await user.click(id("dismiss"));
    const stillAsked = await website;
    evidence.recordAssertionEvidence("Hands-off covers programs in this chat and never a new website",
      `script ok=${ran.ok}; prompts shown for it: ${asked}; pill: ${JSON.stringify(pill)}; the website request then asked and was declined: code=${stillAsked.code}`,
      ran.ok === true && asked === 0 && stillAsked.code === "credential_declined");
    await user.screenshot();
    expect(ran).toMatchObject({ ok: true, exitCode: 0 });
    expect(asked).toBe(0);
    expect(pill.join(" ")).toContain("Hands-off");
    expect(stillAsked).toMatchObject({ ok: false, code: "credential_declined" });
  });

  await step("the admin sets Ask every time and locks it; the next script asks again with one choice and names who set it, and hands-off no longer applies", async () => {
    await chooseDial("Ask every time");
    await admin.click({ testId: "private-value-rule-lock" });
    await admin.screenshot();
    await saveInDen();
    const asking = await probe.eventually(async () => {
      const attempt = run("fourth");
      const shown = await probe.eventually(cards, { within: 8_000, label: "a prompt", until: (found) => found > 0 }).then(() => true, () => false);
      if (!shown) { await attempt; return null; }
      return { attempt };
    }, { within: 90_000, label: "the desktop has the admin's rule and asks again", until: (found) => found !== null });
    const lock = (await lines('[data-testid="session-computer-credential-lock"]')).join(" ");
    const chevrons = await count('[data-testid="session-computer-credential-more"]');
    const once = (await lines('[data-testid="session-computer-credential-allow"]')).join(" ");
    await user.screenshot();
    await user.click(id("allow"));
    const ran = await asking?.attempt;
    evidence.recordAssertionEvidence("A locked Ask every time removes every longer choice and says who set it",
      `lock line: ${JSON.stringify(lock)}; primary: ${JSON.stringify(once)}; chevrons: ${chevrons}; after Allow once the script ran ok=${ran?.ok}`,
      lock.includes("asks you every time") && chevrons === 0 && ran?.ok === true);
    expect(lock).toMatch(/^Everyone at .+ asks you every time\.$/);
    expect(once).toContain("Allow once");
    expect(chevrons).toBe(0);
    expect(ran).toMatchObject({ ok: true, exitCode: 0 });
  });

  await step("the admin blocks private values; the script is refused before any prompt and the chat offers to request access", async () => {
    await chooseDial("Blocked");
    await saveInDen();
    const refused = await probe.eventually(() => run("fifth"), { within: 90_000, label: "the desktop refuses under the admin's block", until: (reply) => reply.ok === false && reply.code === "value_run_blocked" });
    const asked = await cards();
    const rows = await probe.eventually(receipts, { within: 15_000, label: "the blocked receipt is shown", until: (found) => found.some((row) => row.includes("was not used") && row.includes("blocks this")) });
    await user.click({ testId: "session-private-value-receipt-action" });
    const requested = await probe.eventually(receipts, { within: 15_000, label: "access was requested", until: (found) => found.some((row) => row.includes("Access requested")) });
    await user.screenshot();
    evidence.recordAssertionEvidence("A block is decided before the person is asked, and is said in neutral words with who set it",
      `the agent got ok=${refused.ok} code=${refused.code} error=${JSON.stringify(String(refused.error ?? "").slice(0, 160))}; prompts shown: ${asked}; receipt: ${JSON.stringify(rows.at(-1))}; after Request access: ${JSON.stringify(requested.at(-1))}`,
      refused.code === "value_run_blocked" && asked === 0);
    expect(refused).toMatchObject({ ok: false, code: "value_run_blocked" });
    expect(String(refused.error)).toContain("Blocked by Everyone at");
    expect(asked).toBe(0);
    expect(requested.at(-1)).toContain("Access requested");
  });

  await step("Settings shows the person's own Ask choice capped by the organization, and every use with who decided it; the audit log names the deciding layer and never a value", async () => {
    await agent.run("settings.panel.open", { panel: "general" });
    await agent.run("settings.panel.open", { panel: "permissions" });
    await user.see({ testId: "settings-private-values-ask" }, { timeoutMs: 30_000 });
    const askLock = (await lines('[data-testid="settings-private-values-ask-lock"]')).join(" ");
    const activity = await lines('[data-testid="settings-private-values-activity-row"]');
    await user.screenshot();
    const filled = await probe.eventually(() => world.auditedFills("private_value.filled"), { within: 60_000, label: "the audit log has the uses", until: (events) => events.length >= 3 });
    const everything = [...agentSaw, ...filled, ...activity, askLock].join("\n");
    const leaked = [world.password, world.email].some((value) => everything.includes(value));
    const byChat = filled.filter((event) => event.includes('"layer":"chat"')).length;
    evidence.recordAssertionEvidence("Settings and the audit log say who decided each use, without a value or a command's arguments",
      `Ask lock: ${JSON.stringify(askLock)}; activity rows: ${activity.length}, first: ${JSON.stringify(activity[0])}; audited uses: ${filled.length}, decided by the chat layer: ${byChat}, marked automatic: ${filled.filter((event) => event.includes('"automatic":true')).length}; a value anywhere: ${leaked}; "billing/password" in the audit log: ${filled.some((event) => event.includes("billing/password"))}`,
      !leaked && byChat >= 1 && activity.length >= 5);
    expect(askLock).toContain("Blocked by Everyone at");
    expect(activity.length).toBeGreaterThanOrEqual(5);
    expect(activity.join(" ")).toContain("Used without asking");
    expect(byChat).toBeGreaterThanOrEqual(1);
    expect(filled.some((event) => event.includes('"automatic":true'))).toBe(true);
    expect(filled.some((event) => event.includes("billing/password"))).toBe(false);
    expect(leaked).toBe(false);
  });
});
