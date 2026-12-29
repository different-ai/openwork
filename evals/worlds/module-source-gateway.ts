import { createServer } from "node:http";
import { setTimeout as record } from "node:timers/promises";
import { gatewayUsageLimitPolicySchema, gatewayUsageStatusSchema } from "@openwork/types/den/gateway-usage-limits";
import { queryDenDatabase, type Place, type Seed } from "@openwork/env";
import { readJson } from "../../packages/module-host/index.mjs";
import { setup } from "../../examples/modules/composition/test/setup.mjs";
import { localSpeech } from "../../examples/modules/workbench/sound/notes.mjs";
import { gatewayEnvironment, startAcmeGateway } from "../../worlds/lib/acme-gateway.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { isRecord } from "./library.ts";
import { speechSample } from "./module-speech.ts";

const name = "private-speech";
const model = {
  id: name, name: "Speech", attachment: true, reasoning: false, tool_call: false, structured_output: false, temperature: false,
  modalities: { input: ["audio"], output: ["text"] }, limit: { context: 2048, output: 256 }, cost: { input: 10, output: 0 },
};

async function speechUpstream(stack: AsyncDisposableStack) {
  const sample = await speechSample(stack);
  const transcribe = sample.speech ? localSpeech(sample.speech) : async () => ({ text: "Send the project notes tomorrow morning." });
  const key = crypto.randomUUID();
  const clips: number[] = [];
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== "POST" || request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
      if (request.headers.authorization !== "Bearer " + key) { response.writeHead(401).end(); return; }
      const data: unknown = await readJson(request);
      const message: unknown = isRecord(data) && data.model === name && Array.isArray(data.messages) && data.messages[0];
      const part: unknown = isRecord(message) && message.role === "user" && Array.isArray(message.content) && message.content[0];
      if (!isRecord(part) || part.type !== "input_audio" || !isRecord(part.input_audio) || part.input_audio.format !== "webm" || typeof part.input_audio.data !== "string") {
        response.writeHead(400).end(); return;
      }
      const clip = part.input_audio.data;
      const bytes = Buffer.from(clip, "base64");
      if (bytes.length < 40 || bytes.readUInt32BE(0) !== 0x1a45dfa3) { response.writeHead(400).end(); return; }
      clips.push(bytes.length);
      const { text } = await transcribe({ clip });
      const usage = { prompt_tokens: 1000, completion_tokens: 8, total_tokens: 1008 };
      const choices = [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }];
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: "chatcmpl-" + crypto.randomUUID(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model: name, choices, usage,
      }));
    } catch { response.writeHead(422).end(); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  stack.defer(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not start the local recording service.");
  return { base: "http://127.0.0.1:" + address.port, key, clips, wav: sample.wav, local: !!sample.speech };
}

export async function moduleSourceGateway(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Run against a disposable local Den.");
  await using setupStack = new AsyncDisposableStack();
  const upstream = await speechUpstream(setupStack);
  const gateway = await gatewayEnvironment(upstream.base);
  const env = { ...gateway.env, DEN_DEPLOYMENT: "cloud" };
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, env, org: { name: "Voice team", members: { member: { name: "Sales member" } } },
  });
  const db = den.database?.url;
  const member = den.members.member;
  if (!db || !new URL(db).pathname.startsWith("/openwork_eval_") || !member) throw new Error("Missing an isolated Gateway environment.");
  await startAcmeGateway(setupStack, db, { baseUrl: gateway.baseUrl, env });
  const flag = await seed.api(den.admin, "/v1/admin/features/openworkModules", { method: "PUT", body: JSON.stringify({ enabled: true }) });
  if (!flag.response.ok) throw new Error("Cannot enable the disposable feature.");
  const org = (await seed.api(member, "/v1/org?view=settings")).body;
  if (!isRecord(org) || !isRecord(org.currentMember) || !isRecord(org.organization) || typeof org.currentMember.userId !== "string" ||
    typeof org.organization.id !== "string" || typeof org.currentMember.id !== "string") throw new Error("Missing verified membership.");
  const actor = org.currentMember.userId;
  const membership = org.currentMember.id;
  const organizationId = org.organization.id;
  const admin = async (path: string, input: object) => {
    const reply = await seed.api(den.admin, path, { method: "POST", body: JSON.stringify(input) });
    if (!reply.response.ok) throw new Error("Gateway setup failed at " + path + " with HTTP " + reply.response.status);
    return reply.body;
  };
  const registered = await admin("/v1/inference-providers/custom", {
    name: "Team recordings", baseUrl: upstream.base + "/v1", apiKey: upstream.key, models: [model], memberIds: [membership],
  });
  const provider = isRecord(registered) && isRecord(registered.inferenceProvider) ? registered.inferenceProvider : null;
  if (typeof provider?.id !== "string") throw new Error("Missing the registered speech provider.");
  const providerId = provider.id;
  const access = await seed.api(member, "/v1/inference-providers/" + providerId + "/connect");
  const connection = isRecord(access.body) && isRecord(access.body.inferenceProvider) ? access.body.inferenceProvider : null;
  const alias = Array.isArray(connection?.models) && connection.models.filter(isRecord).find(entry =>
    entry.upstreamModelId === name || (isRecord(entry.config) && entry.config.id === name) || entry.name === model.name);
  if (!alias || typeof alias.id !== "string") throw new Error("No speech model was granted to the member. HTTP " + access.response.status);
  const policy = gatewayUsageLimitPolicySchema.parse(await admin("/v1/gateway/usage-limit-policies", {
    name: "One test clip", providerId, hardLimit: true, allowRequestReset: false, limits: [{ timeframe: "month", costUsd: "0.01" }],
  }));
  await admin("/v1/gateway/usage-limit-policies/" + policy.id + "/assignments", { memberId: membership });
  const services = await setup({
    actor, scope: { organizationId, denOrigin: new URL(den.ref.apiUrl).origin, userId: actor },
    denVoice: { providerId, model: alias.id, gatewayOrigin: gateway.baseUrl, token: member.token },
  });
  setupStack.defer(services.close);
  const hostToken = crypto.randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "member", name: "reviewed-voice", workspacePath: seed.tmpPath("voice"), engine: "v2", headless: true,
    fakeMicrophone: upstream.wav,
    env: { ...services.env, OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
  });
  const headers = { "x-openwork-host-token": hostToken, "content-type": "application/json" };
  const bound = await fetch(app.openworkUrl + "/den-session", {
    method: "PUT", headers, body: JSON.stringify({ baseUrl: den.ref.apiUrl, token: member.token, orgId: organizationId }),
  });
  if (!bound.ok) throw new Error("Could not verify the voice member.");
  const stack = setupStack.move();
  return {
    app, home: app.webUrl + "/workspace/" + workspace.workspaceId + "/session",
    mode: upstream.local ? "Local Whisper" : "Protocol fixture", clips: upstream.clips,
    recordSample: () => record(upstream.local ? 6500 : 600),
    async usage() {
      const limits = await seed.api(member, "/v1/gateway/usage-limits/me");
      const status = gatewayUsageStatusSchema.parse(limits.body);
      if (status.organizationId !== organizationId || status.memberId !== membership) throw new Error("Usage belongs to another account.");
      const bucket = status.providers?.find(item => item.providerId === providerId)?.buckets.find(b => b.policyId === policy.id);
      const requests = await queryDenDatabase(db,
        "SELECT status, total_tokens AS tokens, cost_micro_usd AS cost FROM gateway_request_logs WHERE organization_id = ? AND org_membership_id = ? AND gateway_provider_id = ? ORDER BY started_at",
        [organizationId, membership, providerId]);
      return { used: bucket?.usedMicroUsd, requests: requests.filter(isRecord).map(row => ({ status: Number(row.status), tokens: Number(row.tokens), cost: Number(row.cost) })) };
    },
    async repeat() {
      const clip = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(64)]).toString("base64");
      const response = await fetch(app.openworkUrl + "/modules/services/" + services.release, {
        headers, method: "POST", body: JSON.stringify({ source: "composer", operation: "dictation.transcribe@1", input: { clip } }),
      });
      await response.body?.cancel();
      return response.status;
    },
    async [Symbol.asyncDispose]() { await stack.disposeAsync(); },
  };
}
