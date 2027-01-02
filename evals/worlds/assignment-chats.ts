import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { allocateFreePorts } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { startChatHost } from "../../ee/apps/headless-runner/cloud-chats/host.mjs";
import { startTestModel } from "../../ee/apps/headless-runner/cloud-chats/test-model.mjs";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { signedInAppWeb } from "./signed-in-app-web.ts";

export async function assignmentChats(seed: Seed) {
  return launchAssignments(seed);
}

export const question = "Which recording check should we add?";
export const suggestion = "Play back a ten-second audio sample before recording.";

type ModelStep = {
  prompt: string;
  offered(name: string): boolean;
  messages: { role: string }[];
  toolCall(name: string, input: Record<string, string>, pause?: number): unknown;
};

export async function sessionMessages(seed: Seed) {
  let requests = 0, replies = 0, arrivals = 0;
  let privateFollowUp = false;
  const producer = Promise.withResolvers<void>();
  const world = await launchAssignments(seed, ({ prompt, offered, messages, toolCall }) => {
    if (messages.at(-1)?.role === "tool") return { delta: { content: "Review message sent." }, finish: "stop" };
    if (prompt === "Keep the checklist in this chat.") {
      privateFollowUp = !offered("message_peer") && !offered("reply_to_peer");
      return { delta: { content: "Your checklist is still here." }, finish: "stop" };
    }
    if (prompt.startsWith("Ask the producer which recording check") && offered("message_peer")) {
      requests++;
      return toolCall("message_peer", { to: "launch", text: question, requestId: "recording" });
    }
    if (prompt.includes(question) && offered("reply_to_peer")) {
      const id = JSON.stringify(messages).match(/\bmsg_[a-f0-9]{32}\b/)?.[0];
      if (!id) return;
      replies++;
      return producer.promise.then(() => toolCall("reply_to_peer", { inReplyTo: id, text: suggestion, requestId: "sound" }));
    }
    if (prompt.includes(suggestion)) {
      arrivals++;
      return { delta: { content: "Added the audio playback check to the guide." }, finish: "stop" };
    }
  });
  return {
    ...world, activity: () => ({ requests, replies, arrivals, privateFollowUp }), finishReview: () => producer.resolve(),
    [Symbol.asyncDispose]() { producer.resolve(); return world[Symbol.asyncDispose](); },
  };
}

async function launchAssignments(seed: Seed, extend?: (request: ModelStep) => unknown) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL) throw new Error("This proof needs an isolated Den.");
  const stack = new AsyncDisposableStack();
  try {
    const root = await mkdtemp(join(tmpdir(), "assignment-chats-"));
    stack.defer(() => rm(root, { recursive: true, force: true }));
    const out = join(root, "office.json");
    const { stdout } = await promisify(execFile)(process.execPath, ["packages/cli/bin/openwork.mjs", "extensions", "build",
      "examples/modules/swarm-office", "--out", out, "--json"], { cwd: resolve(import.meta.dirname, "../..") });
    const approvedDigest = z.object({ digest: z.string() }).parse(JSON.parse(stdout)).digest;
    const release = JSON.parse(await readFile(out, "utf8"));
    const token = crypto.randomUUID();
    const [api, web, webPort] = await allocateFreePorts(3);
    if (!api || !web || !webPort) throw new Error("Three local ports are required.");
    const callbackToken = crypto.randomUUID();
    const modelOptions = { port: 0, extend };
    const model = await startTestModel(modelOptions);
    stack.defer(() => model.close());
    const host = await startChatHost({ root, env: {
      OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MODEL_URL: model.url,
      ...(extend && { OPENWORK_CHAT_DEN_TOKEN: callbackToken, OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${api}` }),
      OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_KEY: "local-no-key",
    } });
    stack.defer(() => host.close());
    const den = await seed.den({ web: !extend, ports: { api, web }, trustedOrigins: [`http://127.0.0.1:${webPort}`],
      org: { name: "Creative team", ...(extend && { members: { teammate: { name: "Teammate" } } }) }, env: {
      DEN_DEPLOYMENT: "cloud", DEN_OPENWORK_WEB_ENABLED: "true", OPENWORK_CHAT_CELL_URL: host.url,
      ...(extend && { OPENWORK_CHAT_DEN_TOKEN: callbackToken }),
      OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MODEL_ID: "local-test",
    } });
    const organizationId = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true, cloudChats: true });
    const { currentMember: { id } } = z.object({ currentMember: z.object({ id: z.string() }) }).parse((await seed.api(den.admin, "/v1/org")).body);
    async function write(url: string, method: string, data: object) {
      const result = await seed.api(den.admin, url, { method, body: JSON.stringify(data) });
      if (!result.response.ok) throw new Error(`${url} returned ${result.response.status}`);
    }
    await write(`/v1/admin/organizations/${organizationId}/openwork-web-access`, "PUT", { enabled: true, reason: "Test private chats locally" });
    const seat = (enabled: boolean) => write(`/v1/members/${id}/openwork-web`, "POST", { enabled });
    await seat(true);
    if (extend) {
      const result = await seed.api(den.members.teammate, "/v1/org");
      const teammate = z.object({ currentMember: z.object({ id: z.string() }) }).parse(result.body).currentMember;
      await write(`/v1/members/${teammate.id}/openwork-web`, "POST", { enabled: true });
    }
    await write("/v1/org/extensions", "PUT", { organizationId, id: release.id, release, approvedDigest,
      expectedRevision: 0, audience: { mode: "members", members: [id] } });
    const app = extend ? (await signedInAppWeb(seed, {
      den, webPort, name: "session-messages", workspacePath: seed.tmpPath("interviews"), engine: "v2", headless: true,
      mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
    })).app : await seed.desktop({ den, as: "admin", workspace: false });
    return {
      app, seat,
      async count(member: "owner" | "teammate" = "owner") {
        const result = await seed.api(member === "owner" ? den.admin : den.members.teammate, "/v1/cloud/chats");
        return z.object({ chats: z.array(z.unknown()) }).parse(result.body).chats.length;
      },
      [Symbol.asyncDispose]: () => stack.disposeAsync(),
    };
  } catch (error) { await stack.disposeAsync(); throw error; }
}
