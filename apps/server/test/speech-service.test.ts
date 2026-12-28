import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTranscriptionService, type TranscriptionTarget } from "../src/extensions/speech-service.js";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

const target: TranscriptionTarget = {
  version: 1, organizationId: "org_example", inferenceProviderId: "ipr_example", modelId: "short-audio",
  denOrigin: "https://den.example", gatewayOrigin: "https://gateway.example", upstreamOrigin: "https://speech.example",
  revision: "clips-1", priceMicroUsd: 20_000,
};
const session = { baseUrl: target.denOrigin, orgId: target.organizationId, token: "fixture-member" };
const route = "/experimental/models/transcribe";
const gateway = "/api/v1/providers/ipr_example";
const connect = "/v1/inference-providers/ipr_example/connect";
const requestId = "0123456789abcdef0123456789abcdef";
const receipt = { "x-openwork-cost-micro-usd": "20000", "x-openwork-transcription-revision": "clips-1",
  "x-openwork-request-id": requestId, "x-openwork-transcription-settlement": "recorded" };
const connected = (origin = target.gatewayOrigin) => ({
  inferenceProvider: {
    id: target.inferenceProviderId, apiKey: "ow_gw_fixture", credentialStatus: "ready", status: "active",
    providerConfig: { options: { baseURL: origin + gateway } }, models: [{ upstreamModelId: target.modelId }],
  },
});
function wav(samples = 1600) {
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16_000, 24);
  data.writeUInt32LE(32_000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  data.writeInt16LE(1234, 44);
  return data;
}
const clip = (body = wav(), language = "en") => new Request(`http://localhost${route}`, {
  method: "POST", headers: { "content-type": "audio/wav", "x-openwork-language": language }, body,
});
const options = { targets: [target], currentSession: () => session, confirm: async () => true };

test("the embedded HTTP server requires the host and fresh consent for each clip, even in auto mode", async t => {
  const requests: { url: string; auth?: string; body: string }[] = [];
  const fixture = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = req.url ?? "";
    res.setHeader("content-type", "application/json");
    if (url === connect || url === gateway + "/extensions/v1/audio/transcriptions") {
      requests.push({ url, auth: req.headers.authorization, body });
      if (url === connect) return res.end(JSON.stringify(connected(origin)));
      res.writeHead(200, receipt);
      return res.end(JSON.stringify({ text: "Morning" }));
    }
    res.end("{}");
  }).listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => { fixture.close(); fixture.closeAllConnections(); });
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const root = await realpath(await mkdtemp(join(tmpdir(), "clip-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = { ...target, denOrigin: origin, gatewayOrigin: origin };
  const approvals: unknown[] = [];
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json",
    logRequests: false, engineAutoUpgrade: false, trustedDenOrigin: origin, transcriptionTargets: [selected],
    confirmTranscription: async facts => {
      approvals.push(facts);
      return Object.isFrozen(facts) && approvals.length === 2;
    },
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  t.after(() => app.stop());
  const local = `http://127.0.0.1:${app.port}`;
  const host = { "x-openwork-host-token": config.hostToken };
  const send = (auth: Record<string, string> = host) => fetch(local + route, {
    method: "POST", body: wav(), headers: { ...auth, "content-type": "audio/wav", "x-openwork-language": "en" },
  });
  assert.equal((await send({ authorization: "Bearer fixture" })).status, 401);
  assert.equal((await send()).status, 403);
  const signedIn = await fetch(local + "/den-session", {
    method: "PUT", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify({ ...session, baseUrl: origin }),
  });
  assert.equal(signedIn.status, 204);
  assert.equal((await send({ ...host, "x-openwork-approved": "true" })).status, 403);
  assert.equal(requests.length, 0);
  const reply = await send();
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get("cache-control"), "no-store");
  assert.deepEqual(await reply.json(), { text: "Morning", requestId, revision: "clips-1", priceMicroUsd: 20_000 });
  assert.deepEqual(approvals, Array(2).fill({ ...selected, language: "en", durationMs: 100 }));
  assert.deepEqual(requests.map(r => [r.url, r.auth]), [
    [connect, "Bearer fixture-member"], [gateway + "/extensions/v1/audio/transcriptions", "Bearer ow_gw_fixture"],
  ]);
  assert.equal(requests[0].body, "");
  assert.deepEqual(JSON.parse(requests[1].body), {
    model: "short-audio", language: "en", wavBase64: wav().toString("base64"),
    quote: { revision: "clips-1", priceMicroUsd: 20_000, upstreamOrigin: target.upstreamOrigin },
  });
  config.readOnly = true;
  assert.equal((await send()).status, 403);
  assert.equal(approvals.length, 2);
});

test("invalid origins, duplicate bindings and invalid WAVs fail before any consent or network request", async () => {
  let calls = 0;
  const service = createTranscriptionService({ ...options, confirm: async () => { calls++; return false; } });
  for (const change of [{ gatewayOrigin: "http://remote.example" }, { denOrigin: "https://user@den.example" },
    { upstreamOrigin: "https://speech.example/another" }, { priceMicroUsd: 1.1 }]) {
    assert.throws(() => createTranscriptionService({ ...options, targets: [{ ...target, ...change }] }), /Invalid/);
  }
  assert.throws(() => createTranscriptionService({ ...options, targets: [target, target] }), /Duplicate/);
  const stereo = wav();
  stereo.writeUInt16LE(2, 22);
  for (const request of [clip(stereo), clip(wav(480_001)), clip(wav(), "eng"), clip(Buffer.alloc(44)),
    new Request("https://local.example/?allowed=1", clip())]) {
    await assert.rejects(service.handle(request), { code: "invalid_clip" });
  }
  assert.equal(calls, 0);
});

test("absent, failed or stale approval cannot send the clip; a pending prompt cancels on shutdown", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return Response.json(connected()); };
  let active = { ...session };
  const input = { ...options, fetcher, currentSession: () => active };
  for (const confirm of [undefined, async () => { throw new Error("private"); },
    async () => { active.token = "other"; return true; }]) {
    await assert.rejects(createTranscriptionService({ ...input, confirm }).handle(clip()), { code: "transcription_denied" });
  }
  const prompt = Promise.withResolvers<AbortSignal>();
  const service = createTranscriptionService({ ...input, confirm: async (_, signal) => {
    prompt.resolve(signal);
    return new Promise<boolean>(() => {});
  } });
  const pending = service.handle(clip());
  const signal = await prompt.promise;
  await assert.rejects(service.handle(clip()), { status: 409 });
  service.close();
  await assert.rejects(pending, { status: 403 });
  assert.ok(signal.aborted);
  assert.equal(calls, 0);
});

test("a changed account, unready connection or different Gateway cannot receive audio", async () => {
  const pending = connected();
  pending.inferenceProvider.credentialStatus = "member_auth_required";
  for (const record of [connected("https://other.example"), pending, connected()]) {
    let calls = 0;
    const active = { ...session };
    const service = createTranscriptionService({ ...options, currentSession: () => active, fetcher: async (_, init) => {
      calls++;
      assert.equal(init?.redirect, "error");
      if (record.inferenceProvider.credentialStatus === "ready" && record.inferenceProvider.providerConfig.options.baseURL.startsWith(target.gatewayOrigin)) active.orgId = "org_changed";
      return Response.json(record);
    } });
    await assert.rejects(service.handle(clip()), error => [403, 503].includes(Reflect.get(error as object, "status")));
    assert.equal(calls, 1);
  }
});

test("unsettled responses keep only a safe reference for checking the charge", async () => {
  for (const reference of [requestId, "not-an-id", "ow_gw_fixture"]) {
    const service = createTranscriptionService({ ...options, fetcher: async url => {
      if (url.endsWith(connect)) return Response.json(connected());
      const headers = new Headers({ ...receipt, "x-openwork-request-id": reference });
      headers.delete("x-openwork-transcription-settlement");
      return Response.json({ text: "private" }, { headers });
    } });
    await assert.rejects(service.handle(clip()), { status: 502, code: "transcription_unconfirmed",
      details: reference === requestId ? { requestId } : undefined });
  }
});

test("ambiguous delivery never retries or returns unverified words, provider errors or credentials", async () => {
  for (const response of [
    Response.json({ text: "private" }), Response.json({ text: "ow_gw_fixture" }, { headers: receipt }),
    Response.json({ text: "private" }, { headers: { ...receipt, "x-openwork-cost-micro-usd": "20001" } }),
    Response.json({ text: "private" }, { headers: { ...receipt, "x-openwork-transcription-revision": "other" } }),
    Response.json({ text: "a".repeat(65_536) }, { headers: receipt }), new Response("private", { status: 500 }),
    Response.redirect("https://other.example"), null,
  ]) {
    let calls = 0;
    const service = createTranscriptionService({ ...options, fetcher: async (url, init) => {
      if (url.endsWith(connect)) return Response.json(connected());
      calls++;
      assert.equal(init?.redirect, "error");
      if (!response) throw new Error("private");
      return response;
    } });
    await assert.rejects(service.handle(clip()), { status: 502, code: "transcription_unconfirmed",
      message: "Could not confirm transcription. Check model usage before trying again." });
    assert.equal(calls, 1);
  }
});
