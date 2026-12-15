import { mkdir, realpath } from "node:fs/promises";
import { addInitScript } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

export async function cloudChatsWorld(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, { web: false, env: { DEN_DEPLOYMENT: "cloud" }, org: { name: "Planning team" } });
  await enableOrganizationCapabilities(seed, den.admin, { cloudChats: true });
  const root = seed.tmpPath("research");
  await mkdir(root, { recursive: true });
  const { app } = await signedInAppWeb(seed, { den, webPort, workspacePath: await realpath(root), name: "cloud-chats", engine: "v1", env: { PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false" } });
  // Den signs in the user and resolves the real rollout. Only the cloud HTTP responses
  // are fixtures; no billable machine or model is involved in the UI proof.
  await addInitScript(app.client, () => {
    const original = window.fetch.bind(window);
    const sessionId = "ses_planning";
    const title = "Plan the team offsite";
    const messages = [{ id: "msg_request", role: "user", text: "What’s left to organize for the offsite?" },
      { id: "msg_reply", role: "assistant", text: "The venue is booked. We still need a lunch headcount and a departure time." }];
    if (decodeURIComponent(location.href).includes("remote:cloud:ses_planning")) messages.push(
      { id: "msg_followup", role: "user", text: "Leave the time open for now." },
      { id: "msg_next", role: "assistant", text: "I’ll leave the departure time open until the team confirms." },
      { id: "msg_web", role: "user", text: "Web update: the headcount is 18." },
    );
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (!path.startsWith("/v1/cloud/chats") && !path.startsWith("/v1/remote-sessions/")) return original(input, init);
      const req = new Request(input instanceof Request ? input.clone() : input, init);
      if (path === "/v1/cloud/chats" && req.method === "GET") return Response.json({ chats: [{ sessionId, title }, { sessionId: "ses_notes", title: "Review launch notes" }], nextCursor: null });
      if (path === `/v1/cloud/chats/${sessionId}/computer` && req.method === "GET") return Response.json({ computerId: null, label: null, folder: null, revision: null });
      if (path === "/v1/cloud/chats/computers" && req.method === "GET") return Response.json({ computers: [] });
      if (path === "/v1/cloud/chats/composer" && req.method === "GET") return Response.json({ modelId: "local-test", agents: ["build", "plan"] });
      if (!path.startsWith("/v1/remote-sessions/") || req.method !== "POST") return original(input, init);
      const body = await req.clone().json();
      if (path.endsWith("/status") && body.threads?.[0]?.sessionId === sessionId) return Response.json({ threads: [{
        ref: sessionId, changed: true, version: `rev${messages.length}`, target: "cloud", state: "idle", waitingFor: null, title,
        computerId: null, computerLabel: null, sessionId, workspaceId: "workspace", messageCount: messages.length, preview: null, error: null, observedAt: Date.now(),
      }], retryAfterMs: null });
      if (body.sessionId !== sessionId || body.cloudChat !== true) return original(input, init);
      if (path.endsWith("/send") && body.messageId?.startsWith("msg_")) {
        messages.push({ id: body.messageId, role: "user", text: body.prompt }, { id: "msg_next", role: "assistant", text: "I’ll leave the departure time open until the team confirms." });
        return Response.json({ target: "cloud", sessionId, state: "accepted", messageId: body.messageId });
      }
      if (path.endsWith("/read")) return Response.json({ target: "cloud", sessionId, title, messages, messageCount: messages.length, nextCursor: null });
      return original(input, init);
    };
  });
  return { app, den };
}
