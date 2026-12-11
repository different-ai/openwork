import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { questionRealThreads } from "../worlds/question-real-threads.ts";

const test = spec.world(questionRealThreads, {
  timeout: 600_000,
  needs: { commands: ["bun"] },
  resources: { surfaces: ["appWeb"], services: ["mock"] },
});

type World = Awaited<ReturnType<typeof questionRealThreads>>;
type Thread = World["disk"];
type Turn = Thread["turns"][number];
type Asked = Turn & { say: string; ask: NonNullable<Turn["ask"]> };
type Replied = Turn & { reply: string };

const CARD = '[data-composer-interaction="question"]';
const THREAD_CARD = `[data-thread-scroll] ${CARD} section[data-question-variant="thread"]`;
const SEND = { role: "button", text: /^Send$/ } as const;
const NEXT = { role: "button", text: /^Next$/ } as const;
const SKIP = { role: "button", text: /^Skip$/ } as const;
const STOP = { role: "button", label: "Stop" } as const;
const WAIT_MS = 60_000;
const CUSTOM_CHOICE = "Something else…";
// The boxed card this replaced was 283 px tall with three short options and 362 px with five.
// An option is one 28 px line when its description fits and wraps when it does not; nothing is cut off.
const OPTION_LINE_PX = 28;
const OPTION_MAX_LINES = 4;
const CARD_MAX_PX = 320;
const STREAM_WATCH_MIN_CHARS = 200;

const captions = {
  plain: "1 · A real session, replayed: three ordinary turns, no question (scripted model)",
  streams: "2 · Turn 4 · the reply streams in first, then the question appears right under it",
  several: "3 · Pick several, Send · it folds to one line and the work continues",
  goesOn: "4 · The thread carries on after the answer · nothing is left waiting",
  described: "5 · Another real session · a long reply, then one choice · every description shown in full",
  finished: "6 · Answered, finished, reloaded · no question comes back",
  two: "7 · One ask, two questions · 1 of 2, then 2 of 2",
  late: "8 · A question late in a long thread · one pick, Send",
  typed: "9 · Next turn, next question · “Something else…” takes a typed answer",
  message: "10 · Real, July: it asks about a “core fix” it never described · the person types back instead",
  skip: "11 · It asks again, still nothing explained · Skip · only then does the explanation come",
  explained: "12 · Same request, current wording (written for this demo): it explains, says what it assumes, keeps going",
  stop: "13 · Stop while it waits · no question left behind, even after reload",
  resume: "14 · “continue” · the agent goes ahead on its recommended option",
};

const exact = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const starts = (text: string) => new RegExp(`^${exact(text).source}`);

// A stretch of one rendered line of the agent's markdown, free of markup.
function shown(markdown: string, line: "first" | "last") {
  const lines = markdown.split("\n").map(text => text.trim()).filter(text => text && !text.startsWith("```") && !/^\|[-| ]+\|$/.test(text));
  const pieces = ((line === "first" ? lines[0] : lines.at(-1)) ?? "").replace(/^(\d+\.|[-*]|#+)\s+/, "").split(/\*\*|`|\|/).map(piece => piece.trim());
  const piece = line === "first" ? pieces.find(text => text.length >= 12) : pieces.reduce((longest, text) => text.length > longest.length ? text : longest, "");
  if (!piece) throw new Error(`No plain text in: ${markdown.slice(0, 80)}`);
  return piece;
}

function asked(turn: Turn | undefined): Asked {
  if (!turn?.say || !turn.ask) throw new Error(`This turn asks nothing: ${turn?.user}`);
  return { ...turn, say: turn.say, ask: turn.ask };
}

function replied(turn: Turn | undefined): Replied {
  if (!turn?.reply) throw new Error(`This turn has no reply: ${turn?.user}`);
  return { ...turn, reply: turn.reply };
}

test("real conversations replay with the question inline, and no question outlives its turn", async ({ world, user, probe, step, evidence }) => {
  const film = await world.startFilm();
  const typing = film ? { intervalMs: 14 } : undefined;

  const open = async ({ sessionId }: Thread) => {
    const session = { testId: `sidebar-session-${sessionId}` };
    // The sidebar lists the six most recent sessions; the oldest of the seven sits behind "Show 1 more".
    await probe.eventually(() => probe.dom('[data-testid^="sidebar-session-"]'), { within: WAIT_MS, label: "the sidebar lists the sessions", until: list => list.elements.length > 0 });
    if ((await probe.dom(`[data-testid="${session.testId}"]`)).elements.length === 0) await user.click({ text: /^Show \d+ more$/ });
    await user.see(session, { timeoutMs: WAIT_MS });
    await user.click(session);
    await user.see("composer", { editable: true, timeoutMs: WAIT_MS });
  };
  const send = async (text: string) => {
    await user.type("composer", text, typing);
    await user.press("Enter");
  };
  // Reading the page never moves it. user.see would centre the text it finds, and the
  // conversation has to stay where the app itself put it.
  const reads = (text: string) => probe.eventually(() => probe.has(text), { within: WAIT_MS, label: `the conversation shows "${text.slice(0, 60)}"`, until: Boolean });
  const cardCount = async () => (await probe.dom(CARD)).elements.length;
  const wholeQuestionInView = async () => {
    // The message box covers the foot of the conversation, so its top edge is the fold.
    const [view, box, card] = await Promise.all([probe.dom("[data-thread-scroll]"), probe.dom("[data-composer-root]"), probe.dom(THREAD_CARD)]);
    const frame = view.elements[0]?.rect;
    const fold = box.elements[0]?.rect.top;
    const rect = card.elements[0]?.rect;
    return frame !== undefined && fold !== undefined && rect !== undefined && rect.top >= frame.top && rect.bottom <= Math.min(frame.bottom, fold);
  };
  const noCard = () => probe.eventually(cardCount, { within: WAIT_MS, label: "the question clears", until: count => count === 0 });
  const idle = () => user.see({ role: "button", label: "Run task" }, { timeoutMs: WAIT_MS });
  const rows = async (prefix: string) => (await probe.dom("[data-thread-scroll] button, [data-thread-scroll] [data-unanswered-question]")).elements
    .map(element => element.text).filter(text => text.startsWith(prefix));
  const row = (prefix: string, wanted: RegExp) => probe.eventually(() => rows(prefix), { within: WAIT_MS, label: `a "${prefix}" line`, until: lines => lines.some(line => wanted.test(line)) });

  // A plain turn: the agent replies and asks nothing.
  const plainTurn = async (turn: Turn | undefined) => {
    if (!turn || turn.ask) throw new Error("Expected a turn without a question.");
    await send(turn.user);
    await reads(shown(replied(turn).reply, "last"));
    await idle();
    return cardCount();
  };

  // A turn that asks: the agent's text streams first, then one question appears at the end of the conversation.
  // A short lead-in can finish before it is sampled, so only the longer replies are watched mid-stream.
  const askTurn = async (turn: Asked, title: string, sendTurn = true) => {
    if (sendTurn) await send(turn.user);
    const first = turn.ask[0]!;
    await reads(shown(turn.say, "first"));
    const whileStreaming = turn.say.length >= STREAM_WATCH_MIN_CHARS ? await cardCount() : 0;
    await reads(first.question);
    await user.see("composer", { editable: true });
    const inView = await probe.eventually(wholeQuestionInView, { within: 10_000, label: "the whole question scrolls into view", until: Boolean });
    const role = first.multiple ? "checkbox" : "radio";
    const [count, sections, options, page, cutOff] = await Promise.all([
      cardCount(), probe.dom(THREAD_CARD), probe.dom(`${THREAD_CARD} button[role="${role}"]`), probe.text(), world.cutOffOptionText(),
    ]);
    const height = sections.elements[0]?.rect.height ?? Infinity;
    const offered = options.elements.filter(option => option.text !== CUSTOM_CHOICE);
    const lines = offered.map(option => Math.round(option.rect.height / OPTION_LINE_PX));
    const textAt = page.indexOf(shown(turn.say, "last"));
    const questionAt = page.indexOf(first.question);
    const whole = first.options.map(option => `${option.label} ${option.description}`);
    const ok = inView && whileStreaming === 0 && count === 1 && sections.elements.length === 1 && height <= CARD_MAX_PX && Math.max(...lines) <= OPTION_MAX_LINES
      && cutOff === 0 && textAt >= 0 && questionAt > textAt && offered.length === whole.length && offered.every((option, index) => option.text === whole[index]);
    evidence.recordAssertionEvidence(title, `Open questions while the reply was still streaming: ${whileStreaming}; once it finished: ${count}. The agent wrote ${turn.say.length} characters before asking; the question sits after that text, in the conversation, and all of it is in view. Height ${height}px. Every option shows its whole description: ${cutOff} cut off, lines per option ${lines.join(", ")} (descriptions of ${first.options.map(option => option.description.length).join(", ")} characters). Options: ${first.options.map(option => option.label).join(" | ")}.`, ok);
    await user.screenshot();
    expect(inView).toBe(true);
    expect(whileStreaming).toBe(0);
    expect(count).toBe(1);
    expect(sections.elements).toHaveLength(1);
    expect(height).toBeLessThanOrEqual(CARD_MAX_PX);
    expect(Math.max(...lines)).toBeLessThanOrEqual(OPTION_MAX_LINES);
    expect(cutOff).toBe(0);
    expect(textAt).toBeGreaterThanOrEqual(0);
    expect(questionAt).toBeGreaterThan(textAt);
    expect(offered.map(option => option.text)).toEqual(whole);
    return role;
  };

  // After an answer: one "You answered" line, the reply that followed, and no open question.
  const continued = async (turn: Turn, answer: RegExp, title: string) => {
    // Move the pointer off the conversation so no hover hint covers the reply.
    await user.hover("composer");
    const answers = await row("You answered · ", answer);
    await reads(shown(replied(turn).reply, "last"));
    const count = await noCard();
    evidence.recordAssertionEvidence(title, `Open questions: ${count}. Answer lines: ${answers.join(" / ")}. The agent's next reply is on screen.`, count === 0 && answers.some(text => answer.test(text)));
    await user.screenshot();
    expect(count).toBe(0);
    expect(answers).toContainEqual(expect.stringMatching(answer));
  };

  try {
    await step("then: three ordinary turns of a real session get plain replies and no question", async () => {
      await film?.caption(captions.plain);
      await open(world.disk);
      const counts = [await plainTurn(world.disk.turns[0]), await plainTurn(world.disk.turns[1]), await plainTurn(world.disk.turns[2])];
      evidence.recordAssertionEvidence("Ordinary turns ask nothing", `Open questions after each of the three replies: ${counts.join(", ")}.`, counts.every(count => count === 0));
      await user.screenshot();
      expect(counts).toEqual([0, 0, 0]);
      await film?.hold();
    });

    await step("then: on the fourth turn the reply streams first and the question appears under it", async () => {
      await film?.caption(captions.streams);
      await askTurn(asked(world.disk.turns[3]), "Mid-thread, the question follows the reply text");
      await film?.hold(3_500);
    });

    await step("after: picking two options and sending folds the question into one line and the cleanup continues", async () => {
      await film?.caption(captions.several);
      const turn = asked(world.disk.turns[3]);
      const [prune, , worktrees] = turn.ask[0]!.options;
      await user.click({ role: "checkbox", label: starts(prune!.label) });
      await user.click({ role: "checkbox", label: starts(worktrees!.label) });
      const picked = (await probe.dom(`${THREAD_CARD} button[role="checkbox"][aria-checked="true"]`)).elements.length;
      const pending = await cardCount();
      await film?.hold(1_500);
      await user.click(SEND);
      await continued(turn, /^You answered · Prune worktrees.*Also remove old worktrees/, "Both picks are kept and the cleanup result follows");
      expect(picked).toBe(2);
      expect(pending).toBe(1);
      await film?.hold();
    });

    await step("then: the same thread takes another turn with nothing left waiting", async () => {
      await film?.caption(captions.goesOn);
      const count = await plainTurn(world.disk.turns[4]);
      const answers = await rows("You answered · ");
      evidence.recordAssertionEvidence("The thread continues after the answered question", `Open questions: ${count}. The earlier answer is still one line: ${answers.join(" / ")}.`, count === 0 && answers.length === 1);
      await user.screenshot();
      expect(count).toBe(0);
      expect(answers).toHaveLength(1);
      await film?.hold();
    });

    await step("then: a long reply is followed by one choice with a line per option", async () => {
      await film?.caption(captions.described);
      await open(world.finder);
      expect(await plainTurn(world.finder.turns[0])).toBe(0);
      await askTurn(asked(world.finder.turns[1]), "A single choice with descriptions stays compact");
      await film?.hold(3_500);
    });

    await step("after: the answer is sent, the thread finishes, and a reload brings no question back", async () => {
      await film?.caption(captions.finished);
      const turn = asked(world.finder.turns[1]);
      await user.click({ role: "radio", label: starts(turn.ask[0]!.options[0]!.label) });
      await user.click(SEND);
      await continued(turn, /^You answered · Move all to ~\/Desktop-Archive/, "The single pick is kept and the move starts");
      expect(await plainTurn(world.finder.turns[2])).toBe(0);
      await film?.hold(1_500);
      await user.reload();
      await film?.caption(captions.finished);
      await open(world.finder);
      await reads(shown(replied(world.finder.turns[2]).reply, "last"));
      await idle();
      const count = await cardCount();
      evidence.recordAssertionEvidence("A finished conversation has no question after reload", `The whole thread is back on screen. Open questions: ${count}.`, count === 0);
      await user.screenshot();
      expect(count).toBe(0);
      await film?.hold();
    });

    await step("then: one ask with two questions is answered one at a time", async () => {
      await film?.caption(captions.two);
      await open(world.search);
      const turn = asked(world.search.turns[0]);
      await askTurn(turn, "The first of two questions is inline and compact");
      const [icon, improvements] = turn.ask;
      await reads("Question 1 of 2");
      await film?.hold();
      await user.click({ role: "radio", label: starts(icon!.options[0]!.label) });
      await user.click(NEXT);
      await reads(improvements!.question);
      await reads("Question 2 of 2");
      const second = await cardCount();
      await user.click({ role: "checkbox", label: starts(improvements!.options[0]!.label) });
      await film?.hold(1_500);
      await user.click(SEND);
      await continued(turn, /^You answered · Search icon.*Grouped results/, "Both answers are kept in one line");
      expect(second).toBe(1);
      await film?.hold();
    });

    await step("then: a question late in a thread is answered with one pick", async () => {
      await film?.caption(captions.late);
      await open(world.node);
      expect(await plainTurn(world.node.turns[0])).toBe(0);
      const turn = asked(world.node.turns[1]);
      await askTurn(turn, "The question follows the explanation");
      await film?.hold();
      await user.click({ role: "radio", label: starts(turn.ask[0]!.options[0]!.label) });
      await user.click(SEND);
      await continued(turn, /^You answered · Bundle standalone Node binary/, "The pick is kept and the work continues");
      await film?.hold();
    });

    await step("then: the next question in the same thread takes a typed answer", async () => {
      await film?.caption(captions.typed);
      const turn = asked(world.node.turns[2]);
      await askTurn(turn, "A second question appears after the next reply");
      await user.click({ role: "radio", label: starts(CUSTOM_CHOICE) });
      await user.type({ placeholder: "Type your answer here..." }, "is it iat a good option tbh?", typing);
      await film?.hold(1_500);
      await user.press("Enter");
      await continued(turn, /^You answered · is it iat a good option tbh\?/, "The typed answer is kept and the agent replies to it");
      const answers = await rows("You answered · ");
      expect(answers).toHaveLength(2);
      await film?.hold();
    });

    await step("when: a real question names a fix the agent never described, and the person types back instead of picking", async () => {
      await film?.caption(captions.message);
      await open(world.formats);
      const [first, second] = world.formats.turns;
      await askTurn(asked(first), "A real question with nothing explained above it");
      await film?.hold(3_500);
      await send(second!.user);
      await row("Not answered · ", exact(first!.ask![0]!.question));
      await askTurn(asked(second), "The message went out and the first question stepped aside", false);
      const unanswered = await rows("Not answered · ");
      await user.notSee({ text: /failed/ }, { timeoutMs: 1_000 });
      expect(unanswered).toEqual([`Not answered · ${first!.ask![0]!.question}`]);
      await film?.hold();
    });

    await step("when: the person skips the next question and has to ask what is being suggested", async () => {
      await film?.caption(captions.skip);
      const [, second, third] = world.formats.turns;
      await film?.hold(2_000);
      await user.click(SKIP);
      const count = await noCard();
      await row("Not answered · ", exact(second!.ask![0]!.question));
      await idle();
      await film?.hold(1_500);
      const after = await plainTurn(third);
      const unanswered = await rows("Not answered · ");
      evidence.recordAssertionEvidence("Skip leaves one quiet line and the thread carries on", `Open questions after Skip: ${count}; after the next reply: ${after}. Not answered lines: ${unanswered.length}.`, count === 0 && after === 0 && unanswered.length === 2);
      await user.screenshot();
      await user.notSee({ text: /failed/ }, { timeoutMs: 1_000 });
      expect(count).toBe(0);
      expect(after).toBe(0);
      expect(unanswered).toHaveLength(2);
      await film?.hold(3_500);
    });

    await step("then: the same request under the current wording gets the explanation first and no question", async () => {
      await film?.caption(captions.explained);
      await open(world.formatsExplained);
      const turn = replied(world.formatsExplained.turns[0]);
      const count = await plainTurn(turn);
      const before = asked(world.formats.turns[0]);
      evidence.recordAssertionEvidence("Explained first, no question", `In July the agent wrote ${before.say.length} characters and then asked “${before.ask[0]!.question}”. Here the reply is ${turn.reply.length} characters that say what it found, what it will change and what it assumes. Open questions: ${count}. This reply was written for the demo; how a live model behaves is measured separately.`, count === 0);
      await user.screenshot();
      expect(count).toBe(0);
      await film?.hold(5_000);
    });

    await step("when: the person stops the run while a question waits, then reloads", async () => {
      await film?.caption(captions.stop);
      await open(world.installer);
      const turn = asked(world.installer.turns[0]);
      await askTurn(turn, "The question waits while the run is still going");
      await user.see(STOP);
      await film?.hold();
      await user.click(STOP);
      const afterStop = await noCard();
      const line = exact(turn.ask[0]!.question);
      await row("Not answered · ", line);
      await user.notSee({ text: /failed/ }, { timeoutMs: 1_000 });
      await film?.hold(1_500);
      await user.reload();
      await film?.caption(captions.stop);
      await open(world.installer);
      await row("Not answered · ", line);
      await idle();
      const afterReload = await cardCount();
      evidence.recordAssertionEvidence("Stop clears the question for good", `Open questions after Stop: ${afterStop}; after reload: ${afterReload}. The transcript says the question was not answered, not that something failed.`, afterStop === 0 && afterReload === 0);
      await user.screenshot();
      expect(afterStop).toBe(0);
      expect(afterReload).toBe(0);
      await film?.hold();
    });

    await step("after: the person says continue and the agent goes ahead without asking again", async () => {
      await film?.caption(captions.resume);
      const count = await plainTurn(world.installer.turns[1]);
      evidence.recordAssertionEvidence("The stopped thread continues", `The agent replied with its plan. Open questions: ${count}.`, count === 0);
      await user.screenshot();
      expect(count).toBe(0);
      await film?.hold(3_000);
    });
  } finally {
    await film?.stop();
  }
});
