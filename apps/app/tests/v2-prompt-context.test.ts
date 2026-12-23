import { describe, expect, test } from "bun:test";
import type { Part } from "@opencode-ai/sdk/v2/client";

import { mapV2UserPart, v2AcknowledgementText, v2PromptText } from "../src/app/lib/opencode-v2-adapter";
import { attachmentNoteFilenames, attachmentNoteText, composeV2Prompt, splitV2Prompt } from "../src/app/lib/v2-prompt-context";
import { composerAttachmentsToWorkspaceFileParts } from "../src/react-app/domains/session/sync/attachment-file-part";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";

const inbox = ".opencode/openwork/inbox/chat-attachments/session";
const clip = { filename: "demo #1%.mp4", workspacePath: `${inbox}/one-demo #1%.mp4`, url: `file:///workspace/${inbox}/one-demo%20%231%25.mp4`, bytes: 1_024 };

const legacyNote = [
  "Attached files were copied into this worker workspace for tool access:",
  `- ${clip.filename} (1 KB): ${clip.workspacePath} (${clip.url})`,
  "Use these paths with Read/Bash/MCP/Docling when a tool needs the file bytes.",
  "You cannot view video, audio or other binary files directly; inspect or edit them through Bash with command-line tools such as ffmpeg.",
].join("\n");

const expectedClip = { filename: clip.filename, mime: "application/octet-stream", url: clip.url, bytes: clip.bytes };

function reload(text: string) {
  const stored: Part = { id: "part", sessionID: "session", messageID: "message", type: "text", text };
  const parts = mapV2UserPart(stored);
  const [message] = snapshotToUIMessages({
    messages: [{ info: { id: "message", sessionID: "session", role: "user", time: { created: 1 } }, parts }],
  } as unknown as Parameters<typeof snapshotToUIMessages>[0]);
  return { parts, message };
}

describe("V2 attachment context", () => {
  test("writes one filename and path per distinct file without media guidance or redundant URLs", () => {
    const other = { ...clip, url: clip.url.replace("/one-", "/two-") };
    const note = attachmentNoteText([clip, clip, other]);
    expect(note).toBe([
      "Workspace attachments:",
      `- ${clip.filename} (1 KB): "/workspace/${clip.workspacePath}"`,
      `- ${clip.filename} (1 KB): "/workspace/${clip.workspacePath.replace("/one-", "/two-")}"`,
    ].join("\n"));
    const context = [note, "Recording findings:\n- The demo shows the settings panel."];
    const split = splitV2Prompt(composeV2Prompt("Summarize", context));
    expect(split.context).toBe(context.join("\n\n"));
    expect(split.attachments).toEqual([expectedClip, { ...expectedClip, url: other.url }]);
    expect(attachmentNoteText([])).toBe("");
  });

  test("does not mistake ordinary user text for attachment context", () => {
    const text = "Workspace attachments:\n- please send me the source files";
    expect(splitV2Prompt(text)).toEqual({ segments: [{ kind: "text", text }], context: null, attachments: [] });
  });

  test("round-trips Windows paths and keeps the inline attachment marker", () => {
    const url = `file:///C:/My%20Workspace/${inbox}/one-demo%20%231%25.mp4`;
    const note = attachmentNoteText([{ ...clip, url }]);
    expect(note).toContain(`"C:/My Workspace/${clip.workspacePath}"`);
    expect(attachmentNoteFilenames(note)).toEqual([clip.filename]);
    const prompt = v2PromptText([
      { type: "text", text: "Review " },
      { type: "file", filename: clip.filename, mime: "video/mp4", url },
      { type: "text", text: note, synthetic: true },
    ]);
    expect(prompt).toStartWith(`Review <attachment>${clip.filename}</attachment>`);
    expect(reload(prompt).message?.parts.map((part) => part.type)).toEqual(["text", "file"]);
    expect(splitV2Prompt(prompt).attachments).toEqual([{ ...expectedClip, url }]);
  });

  test("legacy wrapped and bare notes still recover attachment links without showing the note", () => {
    const text = `Review <attachment>${clip.filename}</attachment>`;
    for (const note of [legacyNote, legacyNote.split("\n").slice(0, -1).join("\n")]) {
      expect(attachmentNoteFilenames(note)).toEqual([clip.filename]);
      for (const prompt of [composeV2Prompt(text, [note]), `${text}${note}`]) {
        expect(splitV2Prompt(prompt).attachments).toEqual([expectedClip]);
        expect(reload(prompt).message?.parts.map((part) => part.type)).toEqual(["text", "file"]);
      }
    }
  });

  test("uploaded audio/video references survive serialization and history reload", async () => {
    const files = [new File(["demo"], "clip.mp4", { type: "video/mp4" }), new File(["demo"], "voice.mp3", { type: "audio/mpeg" })];
    const result = await composerAttachmentsToWorkspaceFileParts({
      attachments: files.map((file) => ({ id: file.name, name: file.name, mimeType: file.type, size: file.size, kind: "file", file })),
      workspaceRoot: "/workspace",
      sessionId: "session",
      createId: () => "one",
      endpoint: { workspaceId: "workspace", client: { uploadInbox: async (_, file, options) => ({ ok: true, bytes: file.size, path: options?.path ?? file.name }) } },
    });
    if (!result) throw new Error("expected uploaded attachments");
    expect(result.files).toEqual([null, null]);
    const parts = [{ type: "text", text: "Summarize" } as const, result.note];
    const prompt = v2PromptText(parts);
    expect(prompt).not.toContain("file://");
    const restored = reload(prompt);
    expect(restored.message?.parts.filter((part) => part.type === "file").map(({ filename, url }) => ({ filename, url }))).toEqual(
      files.map((file) => ({ filename: file.name, url: `file:///workspace/${inbox}/one-${file.name}` })),
    );
    expect(v2AcknowledgementText(restored.parts)).toBe(v2AcknowledgementText(parts));
  });
});
