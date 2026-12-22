import { expect, test } from "bun:test";
import { CLOUD_CHAT_MAX_FILES, CLOUD_CHAT_MAX_FILE_BYTES, cloudChatTurnSchema } from "@openwork/types/den/remote-sessions";
import type { ComposerAttachment } from "../src/app/types";
import { prepareCloudDraft } from "../src/react-app/domains/session/chat/cloud-draft";

function attachment(id: string, file: File): ComposerAttachment {
  return { id, file, name: file.name, mimeType: file.type, size: file.size, kind: "file", previewUrl: "blob:preview-only" };
}

function draft(text: string, attachments: ComposerAttachment[] = []) {
  return { draft: text, attachments, mentions: {} };
}

test("preserves resolved text, code, Markdown, and ordinary slash paths", async () => {
  const text = "    code\n\nSee **notes** in /shared/notes.txt or file:///private/notes.txt.\n";
  expect(await prepareCloudDraft(draft(text), text)).toEqual({ prompt: text });
});

test("encodes only submitted files in order, retaining duplicate safe names", async () => {
  const first = attachment("first", new File(["first"], "data.csv"));
  const second = attachment("second", new File(["second"], "data.csv", { type: "TEXT/CSV; charset=utf-8" }));
  const raw = "Compare these files: [attachment second][attachment first]";
  const result = await prepareCloudDraft(draft(raw, [first, second]), raw);
  expect(result).toEqual({ prompt: "Compare these files: ", files: [
    { name: "data.csv", mime: "text/csv", data: "Zmlyc3Q=" },
    { name: "data.csv", mime: "text/csv", data: "c2Vjb25k" },
  ] });
  expect(cloudChatTurnSchema.safeParse(result).success).toBe(true);
});

test("supports attachment-only turns with binary data spanning multiple chunks", async () => {
  const bytes = Uint8Array.from({ length: 75_001 }, (_, index) => index % 256);
  const raw = "[attachment binary]";
  const result = await prepareCloudDraft(draft(raw, [attachment("binary", new File([bytes], "archive.bin"))]), raw);
  expect(result.prompt).toBe("See the attached file.");
  expect(result.files?.[0]?.data).toBe(Buffer.from(bytes).toString("base64"));
});

test("does not interpret attachment lookalikes introduced by pasted or skill text", async () => {
  const raw = "[pasted text 1] [attachment selected]";
  const pasted = "`[attachment sample]`\n /shared/report.md [link](https://example.com)";
  const result = await prepareCloudDraft(draft(raw, [attachment("selected", new File(["x"], "x.txt"))]), `${pasted} [attachment selected]`);
  expect(result.prompt).toBe(`${pasted} `);
});

test("keeps filename text out of the prompt and reports failed reads without exposing details", async () => {
  const raw = "[attachment file]";
  const file = new File(["data"], "first\nnext.txt");
  const result = await prepareCloudDraft(draft(raw, [attachment("file", file)]), raw);
  expect(result.prompt).toBe("See the attached file.");
  expect(result.files?.[0]?.name).toBe("first_next.txt");

  class UnreadableFile extends File {
    override async arrayBuffer(): Promise<ArrayBuffer> { throw new Error("Private read error details"); }
  }
  const unreadable = new UnreadableFile(["data"], "notes.txt");
  await expect(prepareCloudDraft(draft(raw, [attachment("file", unreadable)]), raw)).rejects.toThrow("Remove it and attach it again.");
});

test("rejects invalid draft limits before reading any bytes", async () => {
  let reads = 0;
  class TestFile extends File {
    override get size() { return CLOUD_CHAT_MAX_FILE_BYTES / 2 + 1; }
    override async arrayBuffer() { reads++; return new ArrayBuffer(0); }
  }
  const file = new TestFile([], "report.txt");
  const selected = attachment("file", file);
  await expect(prepareCloudDraft(draft("Compare", [selected, selected]), "Compare")).rejects.toThrow("over 20 MiB");
  await expect(prepareCloudDraft(draft("Compare", Array(CLOUD_CHAT_MAX_FILES + 1).fill(selected)), "Compare")).rejects.toThrow("up to 20");
  await expect(prepareCloudDraft(draft("Read", [selected]), "x".repeat(100_001))).rejects.toThrow("too long");
  expect(reads).toBe(0);
});

test("rejects an empty turn instead of sending internal attachment markers", async () => {
  const raw = "[attachment missing]";
  await expect(prepareCloudDraft(draft(raw), raw)).rejects.toThrow("Write a message or attach a file");
});
