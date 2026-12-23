import { afterEach, expect, test } from "bun:test";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";
import { CLOUD_ENGINE_PATH, registerCloudEngine } from "../src/react-app/kernel/cloud-engine";

const originalFetch = globalThis.fetch;
const cloudBase = `https://den.example.test${CLOUD_ENGINE_PATH}`;
const localBase = "http://127.0.0.1:9/workspace/ws_1/opencode2";
const sessionID = "ses_fixture";
const messageID = "msg_prompt";
const inline = { name: "inline.png", mime: "IMAGE/PNG", uri: "media:placeholder", source: { type: "inline" } };

function mockMessages<T extends { id: string }>(...messages: T[]) {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (request: Request) => {
      const pathname = new URL(request.url).pathname;
      return Response.json({ data: pathname.endsWith("/message") ? messages : messages.find((message) => pathname.endsWith(`/${message.id}`)) });
    },
  });
}

afterEach(() => { globalThis.fetch = originalFetch; });

test("Cloud history shows the user text and only downloadable chips in original attachment order", async () => {
  const dataUri = "data:text/plain;base64,YWJj";
  const files = [
    inline,
    { name: "skipped.txt", mime: "text/x#invalid", uri: dataUri },
    { name: "photo.png", mime: "text/plain", uri: dataUri },
    { name: "notes.txt", mime: "TEXT/PLAIN", uri: dataUri },
  ];
  mockMessages({
    id: messageID, type: "user", text: "Read these", files,
    metadata: { openworkStoredFiles: [null, null, { name: "photo.png", mime: "IMAGE/PNG", length: 9000 }, { name: "other.txt", mime: "text/csv" }] },
  });
  const dispose = registerCloudEngine({ baseUrl: cloudBase, orgId: "org-fixture", token: "fixture" });
  try {
    const client = createClientV2(cloudBase, undefined, {});
    const history = await client.session.messages({ sessionID });
    const message = await client.session.message({ sessionID, messageID });
    expect(history.data).toHaveLength(1);
    expect(message.data?.parts).toEqual(history.data?.[0]?.parts);
    const [mapped] = snapshotToUIMessages({ messages: history.data ?? [] });
    expect(mapped?.parts.map((part) => part.type === "file"
      ? [part.type, part.filename, part.mediaType, part.url]
      : part.type === "text" ? [part.type, part.text] : [part.type])).toEqual([
      ["text", "Read these"],
      ["file", "inline.png", "image/png", `openwork-cloud-file:${sessionID}/${messageID}/0`],
      ["file", "photo.png", "image/png", `openwork-cloud-file:${sessionID}/${messageID}/2`],
      ["file", "notes.txt", "text/plain", `openwork-cloud-file:${sessionID}/${messageID}/3`],
    ]);
    expect(JSON.stringify(mapped)).not.toContain(dataUri);
    expect(JSON.stringify(mapped)).not.toContain(inline.uri);
  } finally {
    dispose();
  }
});

test("Cloud history shows a folder file by its path and never shows an unsafe one", async () => {
  const dataUri = "data:text/plain;base64,YWJj";
  const chips = async (names: string[]) => {
    mockMessages({
      id: messageID, type: "user", text: "Review", files: names.map((name) => ({ name, mime: "text/plain", uri: dataUri })),
      metadata: { openworkStoredFiles: [{ name: "site/css/style.css", mime: "text/css", length: 9000 }] },
    });
    const history = await createClientV2(cloudBase, undefined, {}).session.messages({ sessionID });
    const [mapped] = snapshotToUIMessages({ messages: history.data ?? [] });
    return mapped?.parts.flatMap((part) => part.type === "file" ? [[part.filename, part.mediaType, part.url]] : []);
  };
  const dispose = registerCloudEngine({ baseUrl: cloudBase, orgId: "org-fixture", token: "fixture" });
  try {
    expect(await chips(["site/css/style.css", "site/index.html", "notes.txt"])).toEqual([
      ["site/css/style.css", "text/css", `openwork-cloud-file:${sessionID}/${messageID}/0`],
      ["site/index.html", "text/plain", `openwork-cloud-file:${sessionID}/${messageID}/1`],
      ["notes.txt", "text/plain", `openwork-cloud-file:${sessionID}/${messageID}/2`],
    ]);
    for (const unsafe of ["site/../secret.txt", "/site/secret.txt", "site//secret.txt", "site\\secret.txt"]) {
      expect(await chips(["site/index.html", unsafe])).toEqual([]);
    }
    expect(await chips([`${"d/".repeat(16)}deep.txt`, "notes.txt"])).toEqual([
      ["notes.txt", "text/plain", `openwork-cloud-file:${sessionID}/${messageID}/1`],
    ]);
  } finally {
    dispose();
  }
});

test("an inline-only Cloud attachment needs no manifest; the same local turn keeps its previous parts", async () => {
  mockMessages({ id: messageID, type: "user", text: " \n", files: [inline] });
  const dispose = registerCloudEngine({ baseUrl: cloudBase, orgId: "org-fixture", token: "fixture" });
  try {
    const local = await createClientV2(localBase, "/workspace", {}).session.messages({ sessionID });
    const cloud = await createClientV2(cloudBase, undefined, {}).session.messages({ sessionID });
    expect(local.data?.[0]?.parts).toEqual([{ id: `${messageID}:0`, messageID, sessionID, type: "text", text: " \n" }]);
    expect(cloud.data?.[0]?.parts).toMatchObject([{
      type: "file", filename: "inline.png", mime: "image/png", url: `openwork-cloud-file:${sessionID}/${messageID}/0`,
    }]);
  } finally {
    dispose();
  }
});
