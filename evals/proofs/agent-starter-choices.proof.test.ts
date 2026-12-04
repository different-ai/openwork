import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { agentStarterChoices } from "../worlds/agent-starter-choices.ts";

const test = spec.world(agentStarterChoices, {
  timeout: 420_000,
  resources: { surfaces: ["appWeb"], services: ["den"] },
});

const starters = [
  ["Watch a Slack channel and file what's missing", "Watch #bugs in Slack. For each new bug, check Linear and file it if it's missing."],
  ["Send me a summary every morning", "Every weekday morning, read my Slack mentions and my open Linear issues and tell me what needs me today."],
  ["Keep an eye on something every hour", "Every hour during the workday, check "],
  ["Something else", ""],
];

test("an owner can choose a starter or begin typing their own agent instructions", async ({ user, probe, step, evidence }) => {
  for (const [label, prompt] of starters) {
    await step(`the owner opens a new agent for ${label}`, async () => {
      await user.click({ role: "button", label: "Start a new agent" });
      await user.see({ role: "button", label: /Something else$/ });
      const choices = (await probe.dom("[data-agent-choice]")).elements.length;
      expect(choices).toBe(4);
      evidence.recordAssertionEvidence("All four choices are offered", `${choices} choices`, choices === 4);
      await user.screenshot();
    });
    await step(`after: ${label} dismisses the card and leaves ${prompt ? "its starter prompt" : "an empty focused field"}`, async () => {
      await user.click({ role: "button", label: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") });
      await user.notSee({ label: /Something else$/, role: "button" }, { timeoutMs: 5_000 });
      const editor = await probe.dom('[contenteditable="true"][aria-label^="Message "]');
      expect(editor.elements).toHaveLength(1);
      expect(editor.elements[0]?.text).toBe(prompt.trimEnd());
      expect((await probe.composer()).draftText).toBe(prompt);
      if (!prompt) expect((await probe.dom('[contenteditable="true"]:focus')).elements).toHaveLength(1);
      evidence.recordAssertionEvidence("The choice dismisses without changing its prompt", `card hidden; input ${JSON.stringify(editor.elements[0]?.text)}${!prompt ? "; input focused" : ""}`, editor.elements.length === 1 && editor.elements[0]?.text === prompt.trimEnd() && (prompt !== "" || editor.elements[0]?.focused === true));
      await user.screenshot();
      if (!prompt) {
        await user.press("M");
        expect((await probe.composer()).draftText).toBe("M");
        expect((await probe.dom("[data-agent-choices]")).elements).toHaveLength(0);
      }
    });
  }
});
