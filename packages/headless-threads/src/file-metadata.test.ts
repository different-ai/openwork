import assert from "node:assert/strict";
import test from "node:test";

import { createHeadlessThreadClient, toTranscript, type HeadlessFetch } from "./index.js";

function client(engine: "v1" | "v2", fetch: HeadlessFetch) {
  return createHeadlessThreadClient({ baseUrl: "https://worker.invalid", workspaceId: "fixture", token: "fixture", engine, fetch });
}

const validFile = { name: "notes.txt", mime: "TEXT/PLAIN", data: "REDACT_ME", source: { path: "/private/path" } };
const mediaFile = { name: "notes.txt", mime: "text/csv", uri: "media:REDACT_ME", bytes: 40 };

function v2Client(messages: unknown[]) {
  return client("v2", async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/session/active")) return Response.json({ data: {} });
    if (path.endsWith("/message")) return Response.json({ data: messages });
    assert.ok(path.endsWith("/session/ses_fixture"));
    return Response.json({ data: { id: "ses_fixture" } });
  });
}

test("v2 snapshots and transcripts keep attachment-only turns with ordered, metadata-only files", async () => {
  const thread = v2Client([
    { id: "msg_reply", type: "assistant", content: [{ type: "text", text: "Reply" }], files: [validFile] },
    { id: "msg_prompt", type: "user", text: "", files: [validFile, mediaFile] },
  ]);
  const snapshot = await thread.getThreadSnapshot("ses_fixture");
  const transcript = toTranscript(snapshot);
  const files = [
    { name: "notes.txt", mime: "text/plain" },
    { name: "notes.txt", mime: "text/csv" },
  ];
  assert.deepEqual(snapshot.messages.map(({ id, files }) => ({ id, files })), [
    { id: "msg_prompt", files },
    { id: "msg_reply", files: undefined },
  ]);
  assert.equal(snapshot.messages[1]?.parentId, "msg_prompt");
  assert.deepEqual(transcript.messages.map(({ text, files }) => ({ text, files })), [
    { text: "", files },
    { text: "Reply", files: undefined },
  ]);
  assert.doesNotMatch(JSON.stringify({ snapshot, transcript }), /REDACT_ME|private\/path/);
});

test("v2 reads a folder file back with its path and plain file name", async () => {
  const thread = v2Client([{
    id: "msg_folder",
    type: "user",
    text: "Review this",
    files: [validFile, { ...validFile, name: "site/css/style.css", mime: "text/plain" }],
    metadata: { openworkStoredFiles: [null, { name: "site/css/style.css", mime: "text/css", length: 9000 }] },
  }]);
  const transcript = await thread.exportTranscript("ses_fixture");
  assert.deepEqual(transcript.messages[0]?.files, [
    { name: "notes.txt", mime: "text/plain" },
    { name: "style.css", mime: "text/css", path: "site/css/style.css" },
  ]);
  for (const name of ["site/../style.css", "/site/style.css", "site//style.css", "site\\style.css", `${"d/".repeat(16)}style.css`]) {
    const unsafe = await v2Client([{ id: "msg_unsafe", type: "user", text: "Hello", files: [{ ...validFile, name }] }]).exportTranscript("ses_fixture");
    assert.ok(unsafe.messages.every((message) => !("files" in message)), name);
  }
});

test("v2 keeps the prompt but omits malformed lists rather than changing file indexes", async () => {
  const thread = v2Client([
    { id: "msg_bad_name", type: "user", text: "Hello", files: [{ ...validFile, name: "../notes.txt" }, mediaFile] },
    { id: "msg_bad_mime", type: "user", text: "Hi", files: [{ ...validFile, mime: "https://invalid" }] },
    { id: "msg_plain", type: "user", text: "Untouched" },
  ]);
  const transcript = await thread.exportTranscript("ses_fixture");
  assert.deepEqual(transcript.messages.map(({ text }) => text), ["Untouched", "Hi", "Hello"]);
  assert.ok(transcript.messages.every((message) => !("files" in message)));
});

test("v1 file parts retain their old shape without v2 metadata", async () => {
  const thread = client("v1", async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/session/status")) return Response.json({});
    if (path.endsWith("/todo")) return Response.json([]);
    if (path.endsWith("/message")) return Response.json([{
      info: { id: "msg_prompt", role: "user" },
      parts: [{ id: "part_file", type: "file", url: "data:text/plain;base64,REDACT_ME", mime: "text/plain" }],
      files: [validFile],
    }]);
    assert.ok(path.endsWith("/session/ses_fixture"));
    return Response.json({ id: "ses_fixture" });
  });
  const snapshot = await thread.getThreadSnapshot("ses_fixture");
  assert.deepEqual(snapshot.messages[0]?.parts, [{ id: "part_file", type: "file" }]);
  assert.ok(snapshot.messages.every((message) => !("files" in message)));
  assert.ok(toTranscript(snapshot).messages.every((message) => !("files" in message)));
});
