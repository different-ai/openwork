import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { chatReconnectDecision } from "../worlds/chat-reconnect-decision.ts";

const test = spec.world(chatReconnectDecision, {
  timeout: 300_000,
  needs: { commands: ["bun"] },
  resources: { surfaces: ["appWeb"], services: ["den", "mock"] },
});

const CARD = '[data-thread-scroll] [data-testid="desktop-connection-card"]';
const WAIT_MS = 60_000;

test("a sign-in that stopped working can be fixed or skipped from the chat", async ({ world, user, probe, step, evidence }) => {
  const buttons = async () => (await probe.dom(`${CARD} button`)).elements.map(button => button.text);
  const ask = async (turn: { sessionId: string; prompt: string; reply: string }) => {
    await world.prepare(turn);
    const row = { testId: `sidebar-session-${turn.sessionId}` };
    await user.see(row, { timeoutMs: WAIT_MS });
    await user.click(row);
    await user.see("composer", { editable: true, timeoutMs: WAIT_MS });
    await user.type("composer", turn.prompt);
    await user.press("Enter");
    return probe.eventually(buttons, { within: WAIT_MS, label: "the sign-in card offers a decision", until: found => found.length >= 2 || found.includes("Continue") });
  };
  const signIn = async (label: string, reply: string) => {
    const since = new Date().toISOString();
    await user.click({ role: "button", text: label });
    await world.signedInSince(since);
    await world.returnToOpenWork();
    await user.see({ text: reply }, { timeoutMs: WAIT_MS });
    await user.screenshot();
    expect(await world.notionSignedIn()).toBe(true);
  };

  await step("given: the first sign-in from the card answers the question and the work continues", async () => {
    expect(await ask(world.turns.connect)).toEqual(["Skip", "Authenticate"]);
    await signIn("Authenticate", world.turns.connect.reply);
  });

  await step("when: that sign-in stops working, the card offers Reconnect, which signs in again and continues", async () => {
    await world.expireSignIn();
    const offered = await ask(world.turns.reconnect);
    evidence.recordAssertionEvidence("The card offers a working decision", `Buttons: ${offered.join(", ")}.`, offered.join() === "Skip,Reconnect Notion");
    await user.screenshot();
    expect(offered).toEqual(["Skip", "Reconnect Notion"]);
    await signIn("Reconnect Notion", world.turns.reconnect.reply);
  });

  await step("when: it stops working again, Skip continues without another sign-in", async () => {
    await world.expireSignIn();
    expect(await ask(world.turns.skip)).toEqual(["Skip", "Reconnect Notion"]);
    const before = await world.signIns();
    await user.click({ role: "button", text: /^Skip$/ });
    await user.see({ text: world.turns.skip.reply }, { timeoutMs: WAIT_MS });
    await user.screenshot();
    expect(await world.signIns()).toBe(before);
  });
});
