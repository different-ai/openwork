import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { cloudInlineAttachments } from "../src/react-app/domains/session/chat/cloud-draft";
import { draftToParts } from "../src/react-app/domains/session/sync/draft-parts";

const session = "ses_here";

test("an earlier Cloud attachment stays a chat reference when the workspace has no root", async () => {
  const parts = await draftToParts({
    text: "Read @team%20notes.txt", mode: "prompt", attachments: [],
    parts: [{ type: "text", text: "Read " }, { type: "file", path: "team notes.txt" }],
  }, "", session, cloudInlineAttachments);
  expect(parts).toContainEqual({ type: "text", text: "@team notes.txt" });
  expect(parts.some(part => part.type === "file")).toBe(false);
  expect(JSON.stringify(parts)).toContain("earlier attachment");
});

test("Cloud only suggests named attachments of this chat, newest first, including subfolders", async () => {
  const { cloudAttachmentNames } = await import("../src/react-app/domains/session/chat/cloud-file-mentions");
  const file = (filename: string, id = session, message = "msg_a") => ({
    type: "file" as const, filename, mediaType: "text/plain", url: `openwork-cloud-file:${id}/${message}/0`,
  });
  const messages: UIMessage[] = [
    { role: "user", id: "msg_a", parts: [file("a.txt"), file("private.txt", "ses_previous"), file("other.txt", session, "msg_b"),
      { ...file("disk.txt"), url: "file:///disk.txt" }, file("../outside"), file("project/b.txt")] },
    { role: "assistant", id: "msg_a", parts: [file("generated.txt")] },
    { role: "user", id: "msg_c", parts: [file("a.txt", session, "msg_c")] },
  ];
  expect(cloudAttachmentNames(session, messages)).toEqual(["a.txt", "project/b.txt"]);
  expect(cloudAttachmentNames("ses_next", messages)).toEqual([]);
});

test("mixing an earlier Cloud mention with a fresh upload only transfers the newly attached bytes", async () => {
  const parts = await draftToParts({
    text: "@project/plan.md [attachment fresh]", mode: "prompt",
    attachments: [{ id: "fresh", kind: "file", name: "new.txt", mimeType: "text/plain", size: 1, file: new File(["x"], "new.txt", { type: "text/plain" }) }],
    parts: [{ type: "file", path: "project/plan.md" }],
  }, "", session, cloudInlineAttachments);
  expect(parts).toContainEqual({ type: "text", text: "@project/plan.md" });
  const files = parts.filter(part => part.type === "file");
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ filename: "new.txt", url: "data:text/plain;base64,eA==" });
});
