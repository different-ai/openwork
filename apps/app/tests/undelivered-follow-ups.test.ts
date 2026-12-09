import { expect, test } from "bun:test";
import type { ComposerSessionState } from "../src/react-app/domains/session/surface/composer-state-store";
import { composerWithWithdrawnFollowUps } from "../src/react-app/domains/session/surface/composer/undelivered-follow-ups";

function attachment(id: string, name: string) {
  return { id, name, mimeType: "text/plain", size: 4, kind: "file" as const, file: new File(["data"], name) };
}

const empty: ComposerSessionState = { draft: "", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null };

test("Stop hands back a follow-up this window sent with its files, mentions and pasted text", () => {
  const notes = attachment("att_notes", "notes.txt");
  const paste = { id: "paste_1", label: "pasted text 1", text: "long log", lines: 40 };
  const sent: ComposerSessionState = {
    draft: "Compare [attachment att_notes] with [pasted text 1] for @docs",
    attachments: [notes],
    mentions: { docs: "agent" },
    pasteParts: [paste],
    revertMessageId: null,
  };
  const current = { ...empty, draft: "Half-typed", attachments: [attachment("att_draft", "draft.png")], mentions: { me: "file" as const } };

  const restored = composerWithWithdrawnFollowUps(current, [{ id: "msg_sent", text: "Compare  with  for @docs" }], new Map([["msg_sent", sent]]));

  expect(restored.draft).toBe("Half-typed\n\nCompare [attachment att_notes] with [pasted text 1] for @docs");
  expect(restored.attachments.map((item) => item.id)).toEqual(["att_draft", "att_notes"]);
  expect(restored.attachments[1]?.file).toBe(notes.file);
  expect(restored.mentions).toEqual({ me: "file", docs: "agent" });
  expect(restored.pasteParts).toEqual([paste]);
});

test("a follow-up sent from elsewhere comes back as the text the engine held", () => {
  const restored = composerWithWithdrawnFollowUps(empty, [{ id: "msg_other", text: "From my phone" }, { id: "msg_blank", text: "  " }], new Map());

  expect(restored).toEqual({ ...empty, draft: "From my phone" });
});
