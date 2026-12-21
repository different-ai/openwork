import { afterEach, expect, mock, test } from "bun:test";
import { CLOUD_CHAT_MAX_FILES, CLOUD_CHAT_MAX_FILE_BYTES } from "@openwork/types/den/remote-sessions";
import type { ComposerAttachment, ComposerDraft } from "../src/app/types";
import type { DenClient } from "../src/app/lib/den";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { cloudInlineAttachments } from "../src/react-app/domains/session/chat/cloud-draft";
import { reviewCloudFolder } from "../src/react-app/domains/session/chat/cloud-folder";
import { addFolder, attachmentTokens } from "../src/react-app/domains/session/surface/composer/folder-attachments";
import { draftToParts } from "../src/react-app/domains/session/sync/draft-parts";
import { CLOUD_ENGINE_PATH, registerCloudEngine } from "../src/react-app/kernel/cloud-engine";

const baseUrl = `https://den.example.test${CLOUD_ENGINE_PATH}`;
const orgId = "org-a";
const sessionID = "ses_fixture";
const model = { providerID: "openwork", modelID: "model-a" };
const originalFetch = globalThis.fetch;
const disposers: Array<() => void> = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const dispose of disposers.splice(0)) dispose();
});

function cloud() {
  const engineRequests: string[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      engineRequests.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(null, { status: 404 });
    },
  });
  const createCloudChat = mock<DenClient["createCloudChat"]>(async (_org, chat) => ({ sessionId: chat.sessionId, title: chat.title }));
  const getCloudChatBinding = mock<DenClient["getCloudChatBinding"]>(async () => ({
    computerId: "computer-a", revision: "rev-1", label: "Laptop", folder: "/work",
  }));
  const remoteSessionAction = mock<DenClient["remoteSessionAction"]>(async (_org, _action, input) => ({
    state: "accepted", sessionId: input.sessionId, messageId: input.messageId,
  }));
  disposers.push(registerCloudEngine({ baseUrl, orgId, token: "token-a", den: { createCloudChat, getCloudChatBinding, remoteSessionAction } }));
  return { client: createClientV2(baseUrl, undefined, {}), getCloudChatBinding, remoteSessionAction, engineRequests };
}

function attachment(file: File, path?: string): ComposerAttachment {
  return { id: `att-${path ?? file.name}`, name: file.name, mimeType: file.type, size: file.size, kind: "file", file, ...(path ? { path } : {}) };
}

function draft(text: string, attachments: ComposerAttachment[]): ComposerDraft {
  return { mode: "prompt", parts: [], attachments, text, resolvedText: text.replace(/\[attachment [^\]]+\]/g, "") };
}

function picked(path: string, content: string, type: string) {
  const file = new File([content], path.slice(path.lastIndexOf("/") + 1), { type });
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
}

function sized(name: string, size: number) {
  const file = new File(["x"], name, { type: "text/plain" });
  Object.defineProperty(file, "size", { value: size });
  let reads = 0;
  file.arrayBuffer = async () => { reads += 1; return new ArrayBuffer(0); };
  return { file, reads: () => reads };
}

async function send(client: ReturnType<typeof cloud>["client"], composed: ComposerDraft) {
  const parts = await draftToParts(composed, "", sessionID, cloudInlineAttachments);
  return client.session.promptAsync({ sessionID, messageID: "msg_given", model, parts });
}

test("a Cloud workspace sends an attached file inline through Den, with no workspace upload", async () => {
  const { client, remoteSessionAction, engineRequests } = cloud();
  const notes = attachment(new File(["first"], "data.csv", { type: "TEXT/CSV; charset=utf-8" }));
  const parts = await draftToParts(draft(`Compare [attachment ${notes.id}] with last week`, [notes]), "", sessionID, cloudInlineAttachments);
  expect(parts).toEqual([
    { type: "text", text: "Compare " },
    { type: "file", url: "data:text/csv;base64,Zmlyc3Q=", filename: "data.csv", mime: "text/csv" },
    { type: "text", text: " with last week" },
  ]);
  const sent = await client.session.promptAsync({ sessionID, messageID: "msg_given", model, parts });
  expect(sent.error).toBeUndefined();
  expect(remoteSessionAction.mock.calls.map(([org, action, input]) => [org, action, input])).toEqual([[orgId, "send", {
    sessionId: sessionID,
    cloudChat: true,
    prompt: "Compare  with last week",
    messageId: "msg_given",
    expectedBindingRevision: "rev-1",
    files: [{ name: "data.csv", mime: "text/csv", data: "Zmlyc3Q=" }],
    model: { providerId: "openwork", modelId: "model-a" },
  }]]);
  expect(Object.keys(remoteSessionAction.mock.calls[0]?.[2].files?.[0] ?? {}).sort()).toEqual(["data", "mime", "name"]);
  expect(engineRequests).toEqual([]);

  const alone = await send(client, draft(`[attachment ${notes.id}]`, [notes]));
  expect(alone.error).toBeUndefined();
  expect(remoteSessionAction.mock.calls[1]?.[2].prompt).toBe("See the attached file.");
});

test("a folder added on a Cloud workspace reaches Den with each file's path", async () => {
  const { client, remoteSessionAction, engineRequests } = cloud();
  const added: ComposerAttachment[] = [];
  const loose = attachment(new File(["notes"], "notes.txt", { type: "text/plain" }));
  await addFolder({ kind: "picked", files: [
    picked("site/index.html", "<p>", "text/html"),
    picked("site/css/style.css", "body{}", "text/css"),
    picked("site/.DS_Store", "", ""),
    picked("site/node_modules/pkg/index.js", "x", "text/javascript"),
  ] }, {
    review: async (folder, attached) => {
      const verdict = reviewCloudFolder(folder, attached);
      expect(verdict.problem).toBeNull();
      expect(folder.skipped).toBe(2);
      return true;
    },
    attached: () => [loose],
    attach: (next) => { added.push(...next); },
    unreadable: () => { throw new Error("unexpected unreadable folder"); },
  });
  const attachments = [loose, ...added];
  const sent = await send(client, draft(`Review [attachment ${loose.id}]${attachmentTokens(added)}`, attachments));
  expect(sent.error).toBeUndefined();
  expect(remoteSessionAction.mock.calls.map(([org, action, input]) => [org, action, input])).toEqual([[orgId, "send", {
    sessionId: sessionID,
    cloudChat: true,
    prompt: "Review ",
    messageId: "msg_given",
    expectedBindingRevision: "rev-1",
    files: [
      { name: "notes.txt", mime: "text/plain", data: "bm90ZXM=" },
      { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" },
      { name: "index.html", path: "site/index.html", mime: "text/html", data: "PHA+" },
    ],
    model: { providerId: "openwork", modelId: "model-a" },
  }]]);
  expect(engineRequests).toEqual([]);
});

test("over-limit and unsafe attachments are refused before anything is read or requested", async () => {
  const { client, getCloudChatBinding, remoteSessionAction, engineRequests } = cloud();
  const refusal = async (attachments: ComposerAttachment[]) => {
    try {
      await send(client, draft(attachments.map(({ id }) => `[attachment ${id}]`).join(""), attachments));
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : null;
    }
  };
  const many = Array.from({ length: CLOUD_CHAT_MAX_FILES + 1 }, (_, index) => sized(`f${index}.txt`, 1));
  expect(await refusal(many.map(({ file }) => attachment(file)))).toBe("Send up to 20 attachments at a time.");
  const heavy = [sized("a.bin", CLOUD_CHAT_MAX_FILE_BYTES / 2), sized("b.bin", CLOUD_CHAT_MAX_FILE_BYTES / 2 + 1)];
  expect(await refusal(heavy.map(({ file }) => attachment(file))))
    .toBe("Attachments are over 20 MiB in total. Remove a file or choose a smaller one.");
  const unsafe = sized("style.css", 1);
  expect(await refusal([attachment(unsafe.file, "site/../style.css")]))
    .toBe("An attachment has an unsupported file name or type. Rename or replace it and try again.");
  const twice = [sized("style.css", 1), sized("style.css", 1)];
  expect(await refusal(twice.map(({ file }, index) => ({ ...attachment(file, "site/style.css"), id: `att-${index}` }))))
    .toBe("Two attachments have the same folder path. Remove one and try again.");

  expect([...many, ...heavy, unsafe, ...twice].map(({ reads }) => reads())).toEqual(Array.from({ length: many.length + 5 }, () => 0));
  expect(getCloudChatBinding).not.toHaveBeenCalled();
  expect(remoteSessionAction).not.toHaveBeenCalled();
  expect(engineRequests).toEqual([]);
});

test("the generic client refuses a repeated or unsafe folder path itself", async () => {
  const { client, remoteSessionAction } = cloud();
  const file = { type: "file", filename: "style.css", mime: "text/css", url: "data:text/css;base64,Ym9keXt9" };
  const message = async (parts: Parameters<typeof client.session.promptAsync>[0]["parts"]) => {
    const { error } = await client.session.promptAsync({ sessionID, model, parts });
    return error instanceof Error ? error.message : null;
  };
  expect(await message([{ ...file, path: "site/style.css" }, { ...file, path: "site/style.css" }]))
    .toBe("Two attachments have the same folder path. Remove one and try again.");
  expect(await message([{ ...file, path: "/site/style.css" }]))
    .toBe("An attachment has an unsupported file name or type. Rename or replace it and try again.");
  expect(remoteSessionAction).not.toHaveBeenCalled();
  expect(await message([{ ...file, path: "site/style.css" }, { ...file, path: "site/css/style.css" }, file])).toBeNull();
  expect(remoteSessionAction.mock.calls[0]?.[2].files).toEqual([
    { name: "style.css", path: "site/style.css", mime: "text/css", data: "Ym9keXt9" },
    { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" },
    { name: "style.css", mime: "text/css", data: "Ym9keXt9" },
  ]);
});
