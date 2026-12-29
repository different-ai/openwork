import { expect, test } from "bun:test";
import { v2AcknowledgementText } from "../src/app/lib/opencode-v2-adapter";
import type { ComposerDraft } from "../src/app/types";
import { draftToParts } from "../src/react-app/domains/session/sync/draft-parts";
import { closestCommandName, resolveDraftCommand } from "../src/react-app/domains/session/sync/unknown-command";

const commands = [{ name: "review" }, { name: "deals" }];
const list = async () => commands;

function typed(text: string, name: string): ComposerDraft {
  return {
    messageId: "msg_1", mode: "prompt", attachments: [], text, resolvedText: text,
    parts: [{ type: "text", text }], command: { name, arguments: text.slice(name.length + 2) },
  };
}

test("an unknown command goes to the agent as the message the person typed, with a hidden note", async () => {
  const draft = await resolveDraftCommand(typed("/deal today", "deal"), list);
  expect(draft.command).toBeUndefined();
  const parts = await draftToParts(draft, "/workspace", "ses_1", null);
  expect(parts[0]).toEqual({ type: "text", text: "/deal today" });
  expect(parts).toHaveLength(2);
  const note = parts[1];
  if (note?.type !== "text") throw new Error("Missing note");
  expect(note.synthetic).toBe(true);
  expect(note.text).toContain('"/deal" is not a command or skill in this workspace, so no command ran');
  expect(note.text).toContain("/deals");
  expect(v2AcknowledgementText(parts)).toBe("/deal today");
});

test("a message that only happens to start with a slash has no suggestion", async () => {
  const draft = await resolveDraftCommand(typed("/zzzzqqq how are you", "zzzzqqq"), list);
  expect(draft.unknownCommand).toEqual({ name: "zzzzqqq", suggestion: undefined });
  const parts = await draftToParts(draft, "/workspace", "ses_1", null);
  expect(JSON.stringify(parts[1])).not.toContain("closest available");
});

test("known commands still run and ordinary messages carry no note or lookup", async () => {
  const known = typed("/deals today", "deals");
  expect(await resolveDraftCommand(known, list)).toBe(known);
  const plain: ComposerDraft = { ...typed("hello", "x"), command: undefined };
  let lookups = 0;
  expect(await resolveDraftCommand(plain, async () => { lookups += 1; return commands; })).toBe(plain);
  expect(lookups).toBe(0);
  expect(await draftToParts(plain, "/workspace", "ses_1", null)).toHaveLength(1);
});

test("a command list that is empty, failing or stuck leaves the command as typed", async () => {
  const draft = typed("/deal today", "deal");
  expect(await resolveDraftCommand(draft, async () => [])).toBe(draft);
  expect(await resolveDraftCommand(draft, async () => { throw new Error("offline"); })).toBe(draft);
  expect(await resolveDraftCommand(draft, () => new Promise(() => {}), 10)).toBe(draft);
});

test("suggestions cover typos and shortened names", () => {
  expect(closestCommandName("delas", commands)).toBe("deals");
  expect(closestCommandName("rev", commands)).toBe("review");
});
