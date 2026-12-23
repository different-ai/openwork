import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { inlineQuestionFlow } from "../worlds/inline-question-flow.ts";

const test = spec.world(inlineQuestionFlow, {
  timeout: 240_000,
  needs: { commands: ["bun"] },
  resources: { surfaces: ["appWeb"], services: ["mock"] },
});

const CARD = '[data-composer-interaction="question"]';
const SUMMARY = '[data-thread-scroll] [data-testid="question-summary"]';
const WAIT_MS = 40_000;
const SKIP = { role: "button", text: /^Skip$/ } as const;
const SEND = { role: "button", text: /^Send$/ } as const;

test("an inline question stays answerable until it is settled, then stays as a read-only record", async ({ world, user, probe, step, evidence }) => {
  const open = async (chat: { sessionId: string }) => {
    const row = { testId: `sidebar-session-${chat.sessionId}` };
    await user.see(row, { timeoutMs: WAIT_MS });
    await user.click(row);
    await user.see("composer", { editable: true, timeoutMs: WAIT_MS });
  };
  const ask = async (chat: { sessionId: string; prompt: string }) => {
    await open(chat);
    await user.type("composer", chat.prompt);
    await user.press("Enter");
    await user.see({ text: world.place }, { timeoutMs: WAIT_MS });
  };
  const cards = async () => (await probe.dom(CARD)).elements.length;
  const settled = async (title: string, expected: string[]) => {
    await probe.eventually(cards, { within: WAIT_MS, label: "the question settles", until: count => count === 0 });
    const lines = await probe.eventually(async () => (await probe.dom(`${SUMMARY} dd`)).elements.map(element => element.text), {
      within: WAIT_MS, label: "the summary appears", until: found => found.length > 0,
    });
    await user.see({ text: world.activities });
    for (const answer of expected) await user.see({ text: answer });
    const kept = (await probe.dom(`${SUMMARY} dd`)).elements.map(element => element.text);
    const buttons = (await probe.dom(`${SUMMARY} button`)).elements.length;
    evidence.recordAssertionEvidence(title, `Recorded answers: ${lines.join(" | ")}; still shown after a pause: ${kept.join(" | ")}. Buttons in the record: ${buttons}.`, kept.join() === expected.join() && buttons === 0);
    await user.screenshot();
    expect(lines).toEqual(expected);
    expect(kept).toEqual(expected);
    expect(buttons).toBe(0);
  };

  await step("when: one question is answered and the person leaves the chat and returns, the second is still waiting", async () => {
    await ask(world.resume);
    await user.click({ role: "radio", label: /^Beach/ });
    await user.see({ text: "Question 2 of 2" });
    await open(world.typed);
    await open(world.resume);
    await user.see({ text: "Question 2 of 2" }, { timeoutMs: WAIT_MS });
    await user.screenshot();
    await user.click({ role: "checkbox", label: /^Games/ });
    await user.click({ role: "checkbox", label: /^Music/ });
    await user.click(SEND);
    await user.see({ text: world.resume.reply }, { timeoutMs: WAIT_MS });
    await settled("Both answers stay in the conversation", ["Beach", "Games, Music"]);
  });

  await step("when: the person types in the composer, the message answers the question on screen", async () => {
    await ask(world.typed);
    await user.type("composer", "Somewhere with shade");
    await user.press("Enter");
    await user.see({ text: world.typed.reply }, { timeoutMs: WAIT_MS });
    await settled("The typed message is the answer", ["Somewhere with shade", "Skipped"]);
    const messages = (await probe.dom('[data-message-role="user"]')).elements.length;
    expect(messages).toBe(1);
  });

  await step("when: every question is skipped, the assistant still continues", async () => {
    await ask(world.skipped);
    await user.click(SKIP);
    await user.see({ text: "Question 2 of 2" });
    await user.click(SKIP);
    await user.see({ text: world.skipped.reply }, { timeoutMs: WAIT_MS });
    await settled("Skipped questions are recorded", ["Skipped", "Skipped"]);
  });

  await step("when: the app reloads the question is still answerable; after Stop it is a record", async () => {
    await ask(world.stopped);
    await user.reload();
    await open(world.stopped);
    await user.see({ text: world.place }, { timeoutMs: WAIT_MS });
    expect(await cards()).toBe(1);
    await user.click({ role: "button", label: "Stop" });
    await settled("A stopped question reads as not answered", ["Not answered", "Not answered"]);
    await user.reload();
    await open(world.stopped);
    await settled("The record survives a reload", ["Not answered", "Not answered"]);
  });
});
