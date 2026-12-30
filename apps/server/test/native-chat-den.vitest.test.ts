import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { createComputersDen } from "../src/computers/den.js";
import { nativeShellUnavailable, prepareNativeShell } from "../src/computers/native-chat.js";
import type { RunnerCredential } from "../src/computers/runner-credential.js";

const path = "/v1/computer-terminals/chat";
const runner = { baseUrl: "https://runner.example.test/api/den", token: "fixture-runner-token" };
const member = { baseUrl: "https://member.example.test", orgId: "fixture-org", token: "fixture-member-token" };
const target = { id: `rdv_${"1".repeat(26)}`, label: "Build laptop", platform: "darwin", grantId: "10000000-abcd-4000-8000-000000000001" };
const input = { command: "pwd", workdir: "/fixture/project", timeoutMs: 2_000 };
const done = { state: "done", output: "/fixture/project\n", truncated: true, exitCode: 7 };
const running = { state: "running" };
const cancelled = { state: "cancelled" };

function fixture() {
  let credential: RunnerCredential | null = runner;
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => { throw new Error("Unexpected request"); },
  );
  const den = createComputersDen(() => member, { runnerCredential: () => credential, fetch });
  const posted = () => fetch.mock.calls.flatMap(([, init]) => typeof init?.body === "string" ? [JSON.parse(init.body)] : []);
  return {
    den, fetch, posted,
    setCredential(value: RunnerCredential | null) { credential = value; },
    run(signal = new AbortController().signal) {
      return den.runNative(target.id, target.grantId, input, signal);
    },
  };
}

afterEach(() => vi.restoreAllMocks());

test("discovers targets only with the runner credential at its configured Den base path", async () => {
  const f = fixture();
  f.setCredential(null);
  expect(await f.den.nativeTargets()).toEqual([]);
  await expect(f.run()).rejects.toThrow("Nothing ran");
  expect(f.fetch).not.toHaveBeenCalled();

  f.setCredential({ ...runner, baseUrl: `${runner.baseUrl}/` });
  f.fetch.mockResolvedValueOnce(Response.json({ computers: [target] }));
  expect(await f.den.nativeTargets()).toEqual([target]);
  expect(f.fetch).toHaveBeenCalledExactlyOnceWith(`${runner.baseUrl}${path}`, expect.objectContaining({
    method: "GET", redirect: "manual", credentials: "omit", cache: "no-store",
    headers: { Accept: "application/json", Authorization: `Bearer ${runner.token}`, "X-OpenWork-Native-Jobs": "2" },
  }));
});

test.each([
  { baseUrl: "http://den.example.test", token: runner.token },
  { baseUrl: `${runner.baseUrl}?redirect=elsewhere`, token: runner.token },
  { baseUrl: runner.baseUrl, token: "bad\ntoken" },
])("rejects unsafe runner settings before contacting Den", async credential => {
  const f = fixture();
  f.setCredential(credential);
  await expect(f.den.nativeTargets()).rejects.toThrow("couldn't check access");
  await expect(f.run()).rejects.toThrow("couldn't check access");
  expect(f.fetch).not.toHaveBeenCalled();
});

test("never follows a real HTTP redirect carrying runner authorization", async () => {
  const received: Array<{ path?: string; authorization?: string; cookie?: string }> = [];
  const server = createServer((request, response) => {
    received.push({ path: request.url, authorization: request.headers.authorization, cookie: request.headers.cookie });
    if (request.url === path) response.writeHead(307, { Location: "/redirected" });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback address");
    const den = createComputersDen(() => null, { runnerCredential: () => ({ ...runner, baseUrl: `http://127.0.0.1:${address.port}` }) });
    await expect(den.nativeTargets()).rejects.toThrow("couldn't check access");
    expect(received).toEqual([{ path, authorization: `Bearer ${runner.token}`, cookie: undefined }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("native feature off or network failure leaves legacy computer listing and routing enabled", async () => {
  const f = fixture();
  f.fetch
    .mockResolvedValueOnce(Response.json({ self: null, computers: [] }))
    .mockResolvedValueOnce(Response.json({ error: "feature_disabled" }, { status: 404 }))
    .mockRejectedValueOnce(new Error(`Connection failed for ${runner.token}`))
    .mockResolvedValueOnce(Response.json({ state: "running", id: "legacy-job", expiresAt: "2026-11-26T18:00:00Z" }));
  expect(await f.den.status()).toBe("enabled");
  expect(await f.den.nativeTargets()).toEqual([]);
  await expect(f.den.nativeTargets()).rejects.toThrow("couldn't check access");
  expect(await f.den.status()).toBe("enabled");
  const queue = f.den.sourceQueue();
  expect(queue).not.toBeNull();
  const call = { tool: "shell", input: { command: "pwd", cwd: "/workspace" } } as const;
  expect(await queue?.enqueue(target.id, call, new AbortController().signal)).toMatchObject({ state: "running" });
  expect(f.fetch.mock.calls.at(-1)?.[0]).toBe(`${runner.baseUrl}/v1/computer-sources/computers/${target.id}/commands`);
});

test.each([
  { computers: [{ ...target, grantId: "invalid-grant" }] },
  { computers: [target, target] },
  { computers: [{ ...target, id: `native:${target.id}` }] },
  { computers: [{ id: target.id, label: target.label, platform: target.platform }] },
])("does not grant access from an invalid target list", async payload => {
  const f = fixture();
  f.fetch.mockResolvedValueOnce(Response.json(payload));
  await expect(f.den.nativeTargets()).rejects.toThrow("couldn't check access");
});

test("submits exactly one run with Den's limits, retries a transient poll on the same job, and returns the result", async () => {
  const f = fixture();
  const command = "x".repeat(8_192);
  const workdir = "/build files/".padEnd(1_024, "a");
  // Valid JSON can use more wire bytes than the decoded output limit.
  const output = "\0".repeat(32_000);
  f.fetch
    .mockResolvedValueOnce(Response.json(running))
    .mockResolvedValueOnce(new Response("Temporarily offline", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...done, output }));
  const maxInput = prepareNativeShell(false, "shell", { command, workdir });
  await expect(f.den.runNative(target.id, target.grantId.toUpperCase(), maxInput, new AbortController().signal))
    .resolves.toEqual({ output, truncated: done.truncated, exitCode: done.exitCode, logId: expect.any(String) });
  const id = f.posted()[0]?.id;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  const ids = { id, computerId: target.id, grantId: target.grantId };
  expect(f.posted()).toEqual([
    { ...ids, action: "run", command, workdir, timeoutMs: 120_000 },
    { ...ids, action: "poll" },
    { ...ids, action: "poll" },
  ]);
  for (const [url, init] of f.fetch.mock.calls) {
    expect(url).toBe(`${runner.baseUrl}${path}`);
    expect(init).toMatchObject({
      method: "POST", redirect: "manual", credentials: "omit",
      headers: { Accept: "application/json", Authorization: `Bearer ${runner.token}`, "Content-Type": "application/json" },
    });
  }
});

test.each([
  { command: "x".repeat(96_001) },
  { command: " " },
  { command: "x\0" },
  { command: "pwd", workdir: "x".repeat(1_025) },
  { command: "pwd", workdir: "  " },
  { command: "pwd", workdir: "dir\nnext" },
  { command: "pwd", workdir: "x\0" },
  { command: "pwd", timeoutMs: 0 },
  { command: "pwd", timeoutMs: 1.5 },
  { command: "pwd", timeoutMs: 2_147_483_648 },
  { command: "pwd", action: "cancel" },
])("rejects invalid command fields locally", async fields => {
  const f = fixture();
  await expect(f.den.runNative(target.id, target.grantId, { ...input, ...fields }, new AbortController().signal)).rejects.toThrow("invalid. Nothing ran");
  expect(f.fetch).not.toHaveBeenCalled();
});

test("rejects invalid job targets and a pre-aborted caller without a request", async () => {
  const f = fixture();
  const signal = new AbortController().signal;
  await expect(f.den.runNative(`${target.id}\n`, target.grantId, input, signal)).rejects.toThrow("Nothing ran");
  await expect(f.den.runNative(target.id, "invalid-grant", input, signal)).rejects.toThrow("Nothing ran");
  await expect(f.run(AbortSignal.abort(new Error(runner.token)))).rejects.toThrow("cancelled before it ran");
  expect(f.fetch).not.toHaveBeenCalled();
});

test.each([
  [404, "feature_disabled", "turned off. Nothing ran"],
  [403, "forbidden", nativeShellUnavailable],
  [410, "terminal_gone", nativeShellUnavailable],
] as const)("treats an explicit Den refusal (%s) as no dispatch to the host", async (status, error, message) => {
  const f = fixture();
  f.fetch.mockResolvedValueOnce(Response.json({ error, message: runner.token }, { status }));
  await expect(f.run()).rejects.toThrow(message);
  expect(f.fetch).toHaveBeenCalledOnce();
});

test("does not replay an ambiguously dispatched run; it cancels that job without leaking network details", async () => {
  const f = fixture();
  f.fetch
    .mockRejectedValueOnce(new Error(`Connection lost for ${runner.token}`))
    .mockResolvedValueOnce(Response.json(cancelled));
  await expect(f.run()).rejects.toThrow(/^OpenWork lost contact with the native chat command\. A stop was requested\.$/);
  const [run, cancel] = f.posted();
  expect(f.posted()).toHaveLength(2);
  expect(cancel).toEqual({ action: "cancel", id: run.id, grantId: run.grantId, computerId: run.computerId });
});

test("a second consecutive failed poll triggers cleanup rather than indefinitely retrying", async () => {
  const f = fixture();
  f.fetch
    .mockResolvedValueOnce(Response.json(running))
    .mockRejectedValueOnce(new Error("Network reset"))
    .mockResolvedValueOnce(new Response(null, { status: 504 }))
    .mockResolvedValueOnce(Response.json(done));
  await expect(f.run()).rejects.toThrow("The command had already finished");
  expect(f.posted().map(body => body.action)).toEqual(["run", "poll", "poll", "cancel"]);
});

test("rejects excess UTF-8 output and cancels instead of returning it to the chat", async () => {
  const f = fixture();
  f.fetch
    .mockResolvedValueOnce(Response.json({ ...done, output: "é".repeat(16_001) }))
    .mockResolvedValueOnce(Response.json(cancelled));
  await expect(f.run()).rejects.toThrow("lost contact");
  expect(f.posted().map(body => body.action)).toEqual(["run", "cancel"]);
});

test("cuts off an oversized streaming reply without waiting for the rest of the body", async () => {
  const f = fixture();
  const discard = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(256 * 1_024 + 1)); },
    cancel: discard,
  });
  f.fetch.mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(Response.json(cancelled));
  await expect(f.run()).rejects.toThrow("lost contact");
  expect(discard).toHaveBeenCalledOnce();
  expect(f.posted().map(body => body.action)).toEqual(["run", "cancel"]);
});

test("discards a target list from a retired credential and validates its replacement afresh", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<Response>();
  f.fetch.mockImplementationOnce(() => pending.promise);
  const targets = f.den.nativeTargets();
  f.setCredential({ ...runner, token: "replacement-token" });
  pending.resolve(Response.json({ computers: [target] }));
  await expect(targets).rejects.toThrow("couldn't check access");
  f.fetch.mockResolvedValueOnce(Response.json({ computers: [] }));
  await expect(f.den.nativeTargets()).resolves.toEqual([]);
});

test("credential rotation during a run rejects the stale reply without polling or cancelling with either credential", async () => {
  const f = fixture();
  const reading = Promise.withResolvers<void>();
  const rotate = Promise.withResolvers<void>();
  f.fetch.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      reading.resolve();
      await rotate.promise;
      controller.enqueue(new TextEncoder().encode(JSON.stringify(done)));
      controller.close();
    },
  }, { highWaterMark: 0 })));
  const result = f.run();
  await reading.promise;
  f.setCredential({ baseUrl: "https://new-runner.example.test", token: "replacement-token" });
  rotate.resolve();
  await expect(result).rejects.toThrow("couldn't confirm that it stopped");
  expect(f.posted().map(body => body.action)).toEqual(["run"]);
});

test("interrupts a stuck send, uses a fresh signal for cancellation, and releases a late response", async () => {
  const f = fixture();
  const controller = new AbortController();
  const late = Promise.withResolvers<Response>();
  const discarded = Promise.withResolvers<void>();
  f.fetch.mockImplementationOnce(() => late.promise).mockResolvedValueOnce(Response.json(cancelled));
  const result = f.run(controller.signal);
  controller.abort();
  await expect(result).rejects.toThrow("interrupted. A stop was requested");
  expect(f.posted().map(body => body.action)).toEqual(["run", "cancel"]);
  const [sent, cleanup] = f.fetch.mock.calls;
  expect(sent?.[1]?.signal?.aborted).toBe(true);
  expect(cleanup?.[1]?.signal?.aborted).toBe(false);

  late.resolve(new Response(new ReadableStream({ cancel: () => discarded.resolve() })));
  await discarded.promise;
});

test("the run deadline interrupts a stuck request and cleanup has its own finite deadline", async () => {
  const f = fixture();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => timeout(ms === 3_500 ? 100 : ms));
  const stalled = new Promise<Response>(() => {});
  f.fetch.mockReturnValue(stalled);
  await expect(f.den.runNative(target.id, target.grantId, { ...input, timeoutMs: 20 }, new AbortController().signal))
    .rejects.toThrow("timed out. OpenWork couldn't confirm that it stopped");
  expect(f.posted().map(body => body.action)).toEqual(["run", "cancel"]);
  expect(f.fetch.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
});

test("a discovery deadline releases a response body that stalls after headers", async () => {
  const f = fixture();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(40));
  const discard = vi.fn();
  f.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel: discard })));
  await expect(f.den.nativeTargets()).rejects.toThrow("couldn't check access");
  expect(discard).toHaveBeenCalledOnce();
});
