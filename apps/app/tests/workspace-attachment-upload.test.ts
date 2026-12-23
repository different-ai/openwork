import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { ComposerAttachment, ComposerDraft } from "../src/app/types";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { draftToParts } from "../src/react-app/domains/session/sync/draft-parts";

const base = "http://127.0.0.1:9";
const sessionID = "ses_1";

afterEach(() => mock.restore());

function draft(): ComposerDraft {
  const file = new File(["body{}"], "style.css", { type: "text/css" });
  const attachment: ComposerAttachment = { id: "attachment_1", name: file.name, mimeType: file.type, size: file.size, kind: "file", file };
  return { mode: "prompt", parts: [], attachments: [attachment], resolvedText: "Review", text: "Review [attachment attachment_1]" };
}

test("a workspace with a server client still copies attachments to its inbox and sends a file reference", async () => {
  const requests: { route: string; body: string }[] = [];
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    const route = `${request.method} ${target.pathname}`;
    const inboxPath = route.endsWith("/inbox") ? target.searchParams.get("path") : null;
    const body = await request.text();
    requests.push({ route, body: inboxPath === null ? body : `${inboxPath}=${body}` });
    if (inboxPath !== null) return Response.json({ ok: true, bytes: 6, path: inboxPath });
    if (request.method === "GET") return Response.json({ location: {}, data: { id: sessionID, agent: "build" } });
    return new Response(null, { status: 204 });
  });
  const client = createOpenworkServerClient({ baseUrl: base, token: "worker-fixture" });
  const parts = await draftToParts(draft(), "/workspace", sessionID, { client, workspaceId: "ws" });

  const [upload] = requests;
  expect(requests).toHaveLength(1);
  expect(upload?.route).toBe("POST /workspace/ws/inbox");
  expect(upload?.body).toMatch(/^chat-attachments\/ses_1\/[0-9a-f-]+-style\.css=body\{\}$/);
  const inboxPath = upload?.body.split("=")[0];
  const url = `file:///workspace/.opencode/openwork/inbox/${inboxPath}`;
  expect(parts.map((part) => part.type === "file" ? { ...part } : { type: part.type, synthetic: part.type === "text" ? part.synthetic : undefined })).toEqual([
    { type: "text", synthetic: true },
    { type: "text", synthetic: undefined },
    { type: "file", url, filename: "style.css", mime: "text/plain" },
  ]);
  expect(JSON.stringify(parts)).not.toContain("data:");

  const sent = await createClientV2(`${base}/workspace/ws/opencode2`, "/workspace", { token: "worker-fixture" })
    .session.promptAsync({ sessionID, model: { providerID: "openwork", modelID: "model-a" }, parts });
  expect(sent.error).toBeUndefined();
  expect(requests.map(({ route }) => route)).toEqual([
    "POST /workspace/ws/inbox",
    "POST /workspace/ws/opencode2/api/session/ses_1/model",
    "GET /workspace/ws/opencode2/api/session/ses_1",
    "GET /workspace/ws/opencode2/api/agent",
    "POST /workspace/ws/opencode2/api/session/ses_1/prompt",
  ]);
  const prompt = JSON.parse(requests.at(-1)?.body ?? "{}");
  expect(prompt.files).toBeUndefined();
  expect(prompt.text).toContain("<attachment>style.css</attachment>");
  expect(JSON.stringify(prompt)).not.toContain("base64");
});

test("a workspace with neither a server client nor inline delivery still refuses attachments", async () => {
  const fetched = spyOn(globalThis, "fetch");
  await expect(draftToParts(draft(), "/workspace", sessionID, null))
    .rejects.toThrow("Workspace endpoint is unavailable; attachments could not be copied for tool access.");
  expect(fetched).not.toHaveBeenCalled();
});

test("an inbox failure is identified as attachment preparation without exposing the filename", async () => {
  const { firstSubmitErrorReason } = await import("../src/react-app/domains/session/sync/first-submit-error");
  const client = { uploadInbox: async () => { throw new Error("workspace rejected the file"); } };
  const error = await draftToParts(draft(), "C:\\work", sessionID, { client, workspaceId: "ws" }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect(firstSubmitErrorReason(error)).toBe("attachment");
});
