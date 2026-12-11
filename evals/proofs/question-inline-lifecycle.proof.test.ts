import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { questionInlineLifecycle } from "../worlds/question-inline-lifecycle.ts";

const test = spec.world(questionInlineLifecycle, {
  timeout: 180_000,
  needs: { commands: ["bun"] },
  resources: { surfaces: ["appWeb"], services: ["mock"] },
});

const COMPACT_MAX_PX = 130;
const MAX_TRAILING_GAP_PX = 48;
const CARD = '[data-composer-interaction="question"]';
const THREAD_CARD = `[data-thread-scroll] ${CARD} section[data-question-variant="thread"]`;
const ANSWER = '[data-thread-scroll] button';
const SEND = { role: "button", text: /^Send$/ } as const;
const WAIT_MS = 40_000;
const CUSTOM_CHOICE = "Something else…";

test("a person can answer an inline question, or stop and leave no question behind", async ({ world, user, probe, step, evidence }) => {
  const open = async (sessionId: string) => {
    const session = { testId: `sidebar-session-${sessionId}` };
    await user.see(session, { timeoutMs: WAIT_MS });
    await user.click(session);
    await user.see("composer", { editable: true, timeoutMs: WAIT_MS });
  };
  const send = async ({ sessionId, prompt }: { sessionId: string; prompt: string }) => {
    await open(sessionId);
    await user.type("composer", prompt);
    await user.press("Enter");
  };
  const cardCount = async () => (await probe.dom(CARD)).elements.length;
  const waitForNoCard = () => probe.eventually(cardCount, {
    within: WAIT_MS, label: "the question clears", until: count => count === 0,
  });
  const film = await world.startFilm();

  try {
    await step("then: the agent writes a product update without asking a question", async () => {
      await film?.caption("direct");
      await send(world.direct);
      await user.see({ text: world.direct.reply }, { timeoutMs: WAIT_MS });
      const count = await cardCount();
      evidence.recordAssertionEvidence("The update needs no question", `Open questions: ${count}. The full two-sentence update is visible.`, count === 0);
      await user.screenshot();
      expect(count).toBe(0);
      await film?.hold();
    });

    await step("then: one compact question appears at the end of the conversation", async () => {
      await film?.caption("pending");
      await send(world.ask);
      await user.see({ text: world.ask.question }, { timeoutMs: WAIT_MS });
      await user.see("composer", { editable: true });
      const [count, sections, questions, radios, lists] = await Promise.all([
        cardCount(), probe.dom(THREAD_CARD), probe.dom(`${THREAD_CARD} [data-question-text]`),
        probe.dom(`${THREAD_CARD} button[role="radio"]`), probe.dom(`[data-thread-scroll] [data-thread-history-complete]:has(${CARD})`),
      ]);
      const height = sections.elements[0]?.rect.height ?? Infinity;
      const bottomGap = Math.abs((lists.elements[0]?.rect.bottom ?? Infinity) - (sections.elements[0]?.rect.bottom ?? 0));
      const options = radios.elements.map(option => option.text).filter(text => text !== CUSTOM_CHOICE);
      const ok = count === 1 && sections.elements.length === 1 && height > 0 && height <= COMPACT_MAX_PX
        && bottomGap < MAX_TRAILING_GAP_PX && questions.elements[0]?.text === world.ask.question
        && options.length === world.ask.options.length && options.every((option, index) => option.startsWith(world.ask.options[index]!));
      evidence.recordAssertionEvidence("The compact question leaves the composer editable", `Open questions: ${count}; in the conversation: ${sections.elements.length}; height: ${height}px (maximum ${COMPACT_MAX_PX}px); gap after question: ${bottomGap}px; options: ${options.join(", ")}.`, ok);
      await user.screenshot();
      expect(count).toBe(1);
      expect(sections.elements).toHaveLength(1);
      expect(height).toBeGreaterThan(0);
      expect(height).toBeLessThanOrEqual(COMPACT_MAX_PX);
      expect(bottomGap).toBeLessThan(MAX_TRAILING_GAP_PX);
      expect(questions.elements.map(element => element.text)).toEqual([world.ask.question]);
      expect(options).toEqual(world.ask.options.map(option => expect.stringMatching(new RegExp(`^${option}`))));
      await user.see({ role: "button", text: /^Skip$/ });
      await film?.hold();
    });

    await step("after: sending the selected answer clears the question and resumes the work", async () => {
      await film?.caption("answer");
      await user.click({ role: "radio", label: /^Video/ });
      await user.see({ text: world.ask.question });
      const stillPending = await cardCount();
      await user.click(SEND);
      await user.see({ text: "You answered · Video" }, { timeoutMs: WAIT_MS });
      await user.see({ text: world.ask.reply }, { timeoutMs: WAIT_MS });
      const count = await waitForNoCard();
      const rows = (await probe.dom(ANSWER)).elements.map(element => element.text).filter(text => text.startsWith("You answered · "));
      evidence.recordAssertionEvidence("Choosing alone does not send; Send continues the work", `Open questions: ${stillPending} after choosing, ${count} after Send. Answer: ${rows.join(", ")}. The agent replied and carried on.`, stillPending === 1 && count === 0 && rows.length === 1 && rows[0]?.includes("You answered · Video"));
      await user.screenshot();
      expect(stillPending).toBe(1);
      expect(count).toBe(0);
      expect(rows).toEqual([expect.stringContaining("You answered · Video")]);
      await film?.hold();
    });

    await step("when: the person stops while the agent is waiting for an answer", async () => {
      await film?.caption("stop");
      await send(world.stop);
      await user.see({ text: world.stop.question }, { timeoutMs: WAIT_MS });
      const stop = { role: "button", label: "Stop" } as const;
      await user.see(stop);
      const before = await cardCount();
      await film?.hold();
      await user.click(stop);
      const after = await waitForNoCard();
      await user.see({ text: `Not answered · ${world.stop.question}` }, { timeoutMs: WAIT_MS });
      await user.notSee({ text: /failed/ }, { timeoutMs: 1_000 });
      evidence.recordAssertionEvidence("Stopping clears a pending question", `Open questions: ${before} before Stop, ${after} after Stop. The transcript says the question was not answered, not that something failed.`, before === 1 && after === 0);
      await user.screenshot();
      expect(before).toBe(1);
      expect(after).toBe(0);
      await film?.hold();
    });

    await step("after: the stopped question stays gone when the person reopens the conversation", async () => {
      await user.reload();
      await film?.caption("stop");
      await open(world.stop.sessionId);
      await user.see({ text: world.stop.prompt }, { timeoutMs: WAIT_MS });
      await user.see({ role: "button", label: "Run task" }, { timeoutMs: WAIT_MS });
      await user.notSee({ text: world.stop.question }, { timeoutMs: 2_500 });
      const count = await cardCount();
      evidence.recordAssertionEvidence("Reloading does not bring the question back", `The stopped conversation is visible again. Open questions: ${count}.`, count === 0);
      await user.screenshot();
      expect(count).toBe(0);
      await film?.hold();
    });

    await step("then: a question can accept several choices at once", async () => {
      await film?.caption("multi");
      await send(world.multi);
      await user.see({ text: world.multi.question }, { timeoutMs: WAIT_MS });
      const options = (await probe.dom(`${THREAD_CARD} button[role="checkbox"]`)).elements.map(option => option.text).filter(text => text !== CUSTOM_CHOICE);
      await user.click({ role: "checkbox", label: /^Product/ });
      await user.click({ role: "checkbox", label: /^Support/ });
      const selected = (await probe.dom(`${THREAD_CARD} button[role="checkbox"][aria-checked="true"]`)).elements.map(option => option.text);
      evidence.recordAssertionEvidence("Product and Support are both selected before sending", `Checkboxes: ${options.join(", ")}. Selected: ${selected.join(", ")}.`, options.join() === world.multi.options.join() && selected.join() === "Product,Support");
      await user.screenshot();
      expect(options).toEqual(world.multi.options);
      expect(selected).toEqual(["Product", "Support"]);
      await film?.hold();
    });

    await step("after: both choices stay in the transcript and the digest work continues", async () => {
      await user.click(SEND);
      await user.see({ text: /^You answered · .*Product.*Support/ }, { timeoutMs: WAIT_MS });
      await user.see({ text: world.multi.reply }, { timeoutMs: WAIT_MS });
      const count = await waitForNoCard();
      const rows = (await probe.dom(ANSWER)).elements.map(element => element.text).filter(text => text.startsWith("You answered · "));
      evidence.recordAssertionEvidence("The transcript keeps both answers", `Open questions: ${count}. Answer: ${rows.join(", ")}. The agent replied and carried on.`, count === 0 && rows.length === 1 && /^You answered · .*Product.*Support/.test(rows[0] ?? ""));
      await user.screenshot();
      expect(count).toBe(0);
      expect(rows).toEqual([expect.stringMatching(/^You answered · .*Product.*Support/)]);
      await film?.hold();
    });
  } finally {
    await film?.stop();
  }
});
