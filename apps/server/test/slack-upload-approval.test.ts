import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../src/errors.js";
import { createFileSendApprovals, type FileSendPolicy, type FileSendRequest } from "../src/file-send-approval.js";
import { createV2ContextBridge } from "../src/opencode-v2-context-bridge.js";
import { serve } from "../src/serve-node.js";

const directory = "/work/slack-upload-test";
const caller = { directory, messageId: "msg_one", callId: "call_one", agent: "build" };
const sessionId = "ses_one";
const channelId = "C0TESTCHAN1";
const threadTs = "1700000000.000100";
const paths = ["chart-1.png", "chart-2.png", "chart-3.png", "chart-4.png"];
const channelUpload = { channelId, paths };
const threadUpload = { ...channelUpload, threadTs, initialComment: "Four charts.", connectionId: "emc_testSlack" };
const kind = "slack_upload_files";
const extensionPath = "/experimental/extensions/call";
const refusal = "nothing was uploaded to Slack";

async function uploadThroughBridge(input: unknown, options: {
  answer?: "once" | "reject";
  rules?: FileSendPolicy["rules"];
  sharedApproval?: boolean;
  policyEnabled?: boolean;
  caller?: typeof caller | null;
  sessionId?: string | null;
  wrongToken?: boolean;
} = {}) {
  const events: string[] = [];
  const approvalsAsked: Array<{ request: FileSendRequest; nothing: string }> = [];
  const prompts: Array<{ query: string; body: Record<string, unknown> }> = [];
  const sent: Array<{ path: string; method: string | undefined; body: unknown }> = [];
  let approvalError: unknown;
  const answer = options.answer;
  let stream: ReadableStreamDefaultController<string> | undefined;
  const engine = answer && await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    const url = new URL(request.url);
    if (request.headers.get("authorization") !== `Basic ${Buffer.from("opencode:test-password").toString("base64")}`) {
      return new Response(null, { status: 401 });
    }
    if (request.method === "GET" && url.pathname === "/api/event") {
      const body = new ReadableStream<string>({
        start(controller) {
          stream = controller;
          controller.enqueue('data: {"type":"server.connected","data":{}}\n\n');
        },
        cancel() { stream = undefined; },
      });
      return new Response(body.pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (request.method !== "POST" || url.pathname !== `/api/session/${sessionId}/permission` || !stream) {
      return new Response(null, { status: 404 });
    }
    prompts.push({ query: url.search, body: await request.json() as Record<string, unknown> });
    const id = "per_one";
    events.push(`reply:${answer}`);
    stream.enqueue(`data: ${JSON.stringify({ type: "permission.replied", data: { requestID: id, reply: answer } })}\n\n`);
    stream.close();
    return Response.json({ data: { id, effect: "ask" } });
  } });
  const approvals = createFileSendApprovals({
    policy: async () => ({
      enabled: options.policyEnabled ?? true, scope: { baseUrl: "https://den.example.test", organizationId: "org_one", memberId: "mem_one" },
      rules: options.rules ?? [],
    }),
    storageDir: `${directory}/.grants`,
  });
  const hostRequest = async () => {
    events.push("unapproved-host");
    return { ok: true };
  };
  const approvedRequest = async (path: string, init?: RequestInit) => {
    events.push("approved-host");
    sent.push({ path, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return { ok: true };
  };
  let bridge: Awaited<ReturnType<typeof createV2ContextBridge>> | undefined;
  try {
    bridge = await createV2ContextBridge(hostRequest,
      engine ? () => ({ url: `http://127.0.0.1:${engine.port}`, username: "opencode", password: "test-password" }) : undefined,
      undefined,
      options.sharedApproval === false ? undefined : {
        approvedRequest,
        approvals: {
          ...approvals,
          async approve(policy, request, nothing, ask) {
            events.push("approval");
            approvalsAsked.push({ request, nothing });
            try {
              const decision = await approvals.approve(policy, request, nothing, ask);
              events.push("approved");
              return decision;
            } catch (error) {
              approvalError = error;
              throw error;
            }
          },
        },
      });
    const response = await fetch(bridge.url, {
      method: "POST", signal: AbortSignal.timeout(5_000),
      headers: { Authorization: `Bearer ${options.wrongToken ? "wrong-token" : bridge.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "openwork_slack_upload", input,
        sessionId: options.sessionId === null ? undefined : options.sessionId ?? sessionId,
        caller: options.caller === null ? undefined : options.caller ?? caller,
      }),
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) as Record<string, unknown> : null;
    return { status: response.status, body, approvalsAsked, approvalError, prompts, sent, events };
  } finally {
    await bridge?.close();
    if (engine) await engine.stop();
  }
}

function expectedDispatch(args: unknown) {
  return [{ path: extensionPath, method: "POST", body: { extensionId: "openwork-cloud-uploads", action: kind, args, context: { directory } } }];
}

for (const [label, input, target, account] of [
  ["thread", threadUpload, `Slack thread ${threadTs} in ${channelId}`, threadUpload.connectionId],
  ["channel", channelUpload, `Slack channel ${channelId}`, undefined],
] as const) {
  test(`a v2 Slack ${label} upload dispatches all four files only after shared approval`, async () => {
    const result = await uploadThroughBridge(input, { answer: "once" });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body, { ok: true });
    assert.deepEqual(result.events, ["approval", "reply:once", "approved", "approved-host"]);
    assert.deepEqual(result.sent, expectedDispatch(input));
    assert.equal(result.approvalsAsked.length, 1);
    const { request, nothing } = result.approvalsAsked[0]!;
    assert.equal(nothing, refusal);
    assert.deepEqual({ kind: request.kind, paths: request.paths, account: request.account, everyTime: request.everyTime }, { kind, paths, account, everyTime: true });
    assert.equal(result.prompts.length, 1);
    const prompt = result.prompts[0]!;
    assert.equal(prompt.query, `?location[directory]=${encodeURIComponent(directory)}`);
    assert.equal(prompt.body.action, kind);
    assert.deepEqual(prompt.body.source, { type: "tool", messageID: caller.messageId, id: caller.callId });
    assert.equal(prompt.body.agent, caller.agent);
    const resources = prompt.body.resources as string[];
    assert.deepEqual(resources.slice(0, -1), paths);
    assert.match(resources.at(-1) ?? "", /^file-send-request:[0-9a-f]{32}$/);
    assert.deepEqual(prompt.body.metadata, {
      paths, target, ...("initialComment" in input ? { subject: input.initialComment } : {}),
      ...(account ? { connectionId: account } : {}), fileSend: { kind, remember: [] },
    });
  });
}

test("a v2 Slack upload without shared policy still asks the engine before the approved dispatch", async () => {
  const result = await uploadThroughBridge(threadUpload, { policyEnabled: false, answer: "once" });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.events, ["reply:once", "approved-host"]);
  assert.equal(result.prompts.length, 1);
  assert.deepEqual(result.prompts[0]!.body.metadata, {
    paths, subject: threadUpload.initialComment, target: `Slack thread ${threadTs} in ${channelId}`, connectionId: threadUpload.connectionId,
  });
  assert.deepEqual(result.sent, expectedDispatch(threadUpload));
});

test("a second identical Slack upload in the same chat asks again", async () => {
  const approvals = createFileSendApprovals({
    policy: async () => ({ enabled: true, scope: { baseUrl: "https://den.example.test", organizationId: "org_one", memberId: "mem_one" }, rules: [] }),
    storageDir: `${directory}/.grants`,
  });
  const policy = await approvals.policy();
  assert.ok(policy);
  const offered: string[][] = [];
  for (const _attempt of [1, 2]) {
    const decision = await approvals.approve(policy, {
      kind, directory, sessionId, paths, account: threadUpload.connectionId, everyTime: true,
    }, refusal, async prompt => {
      offered.push(prompt.metadata.fileSend.remember);
      assert.deepEqual(prompt.save, []);
      return "always";
    });
    assert.equal(decision, "once");
  }
  assert.deepEqual(offered, [[], []]);
});

test("declining a v2 Slack upload never dispatches the extension action", async () => {
  const result = await uploadThroughBridge(threadUpload, { answer: "reject" });
  assert.equal(result.status, 400);
  assert.equal(result.body?.error, `You declined this upload, so ${refusal}.`);
  assert.deepEqual(result.events, ["approval", "reply:reject"]);
  assert.deepEqual(result.sent, []);
});

test("a v2 Slack upload blocked by an administrator is neither prompted nor dispatched", async () => {
  const result = await uploadThroughBridge(threadUpload, {
    answer: "once", rules: [{ action: "file_send", resource: "*", effect: "deny", source: "Everyone" }],
  });
  assert.ok(result.approvalError instanceof ApiError);
  assert.equal(result.approvalError.status, 403);
  assert.equal(result.approvalError.code, "file_send_blocked");
  assert.equal(result.status, 400);
  assert.match(String(result.body?.error), /nothing was uploaded to Slack/);
  assert.deepEqual(result.events, ["approval"]);
  assert.deepEqual(result.prompts, []);
  assert.deepEqual(result.sent, []);
});

for (const [label, options] of [
  ["an approval surface", { sharedApproval: false }],
  ["caller", { caller: null, answer: "once" }],
  ["sessionId", { sessionId: null, answer: "once" }],
] as const) {
  test(`a v2 Slack upload without ${label} sends nothing`, async () => {
    const result = await uploadThroughBridge(channelUpload, options);
    assert.equal(result.status, 400);
    assert.match(String(result.body?.error), /cannot ask for your approval.*nothing was uploaded to Slack/);
    assert.deepEqual(result.events, []);
    assert.deepEqual(result.prompts, []);
    assert.deepEqual(result.sent, []);
  });
}

for (const [label, input, field] of [
  ["missing channelId", { paths }, "channelId"],
  ["channel name instead of ID", { ...channelUpload, channelId: "#general" }, "channelId"],
  ["malformed threadTs", { ...channelUpload, threadTs: "1700000000" }, "threadTs"],
  ["zero paths", { ...channelUpload, paths: [] }, "paths"],
  ["eleven paths", { ...channelUpload, paths: Array.from({ length: 11 }, (_, index) => `file-${index}.png`) }, "paths"],
  ["extra URL key", { ...channelUpload, url: "https://example.test/chart.png" }, "url"],
  ["non-emc connectionId", { ...channelUpload, connectionId: "slack" }, "connectionId"],
] as const) {
  test(`v2 Slack upload validation refuses ${label} before approval or dispatch`, async () => {
    const result = await uploadThroughBridge(input, { answer: "once" });
    assert.equal(result.status, 400);
    assert.match(String(result.body?.error), new RegExp(field));
    assert.deepEqual(result.events, []);
    assert.deepEqual(result.prompts, []);
    assert.deepEqual(result.sent, []);
  });
}

test("an unauthenticated v2 Slack upload is rejected before approval or dispatch", async () => {
  const result = await uploadThroughBridge(channelUpload, { answer: "once", wrongToken: true });
  assert.equal(result.status, 401);
  assert.deepEqual(result.events, []);
  assert.deepEqual(result.prompts, []);
  assert.deepEqual(result.sent, []);
});
