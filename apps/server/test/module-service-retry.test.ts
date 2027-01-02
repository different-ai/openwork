import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHost, listen } from "../../../packages/module-host/index.mjs";
import { withRequest } from "../../../packages/module-host/rpc.mjs";
import { readRelease } from "../../../packages/module-host/source/release.mjs";
import { remote } from "../../../packages/module-host/source/rpc-client.mjs";
import { demoBoard } from "../../../examples/modules/composition/adapters/board.mjs";
import { demoModel } from "../../../examples/modules/composition/adapters/demo-model.mjs";
import { functions, planner, setup } from "../../../examples/modules/composition/test/setup.mjs";
import { sales } from "../../../examples/modules/composition/sales/service.mjs";
import { submitVisit, visitIntent } from "../../../examples/modules/composition/sales/requests.ts";
import { createServiceBroker } from "../src/module-services.js";

const log = "sales.log@1", approve = "sales.approve@1", board = "sales.board@1";
const visit = { customer: "Sample", outcome: "Follow up", note: "" };
const digest = "a".repeat(64);
const signal = new AbortController().signal;

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "visit-retry-"));
  const filename = join(directory, "test.sqlite");
  t.after(() => rm(directory, { recursive: true, force: true }));
  const org = "local", app = "workspace", actions = [board, log, approve];
  const seen: { operation: string; request: string }[] = [];
  const drop = new Map<string, "before" | "after">();
  let allowed = true;
  async function start() {
    const host = createHost({ filename });
    host.register(sales);
    const reviewers = (reviewers: string[]) => host.configure(org, { permitted: actions, rules: { sales: { reviewers } } });
    reviewers(["reviewer"]);
    host.install(org, app, { allowed: actions });
    const server = await listen({
      discover: host.discover,
      async invoke(secret: string, operation: string, input: unknown, request: string) {
        seen.push({ operation, request });
        const failure = drop.get(operation);
        drop.delete(operation);
        if (failure === "before") throw new Error("Unavailable");
        const result = await host.invoke(secret, operation, input, request, true);
        if (failure === "after") throw new Error("Lost acknowledgement");
        return result;
      },
    });
    function client(actor: string, source: string) {
      host.account(org, actor, { kind: "person", member: actor, allowed: actions });
      const token = host.issue({ org, actor, app, actions });
      const broker = createServiceBroker(JSON.stringify({
        origin: server.origin, digest, scope: "local", token, member: actor, provider: null,
        services: { field: [board, log], office: [board, approve] },
      }), { allowed: async () => allowed, voice: async () => { throw new Error("Unexpected speech"); } });
      return (operation: string, input: unknown = {}, signal?: AbortSignal, requestId?: string) =>
        broker(digest, new Request("http://127.0.0.1/modules/services/" + digest, {
          method: "POST", signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source, operation, input, requestId }),
        }));
    }
    return {
      client, reviewers, seen, drop, setAllowed(value: boolean) { allowed = value; },
      close: async () => { await server.close(); host.close(); },
    };
  }
  let active = await start();
  t.after(() => active.close());
  return { ...active, async restart() { await active.close(); active = await start(); return active; } };
}

test("lost save and approval acknowledgements reconcile without invoking either write again", async t => {
  const services = await fixture(t);
  const field = services.client("seller", "field");
  const office = services.client("reviewer", "office");
  const entry = visitIntent("seller", { operation: log, input: visit });
  services.drop.set(log, "after");
  const result = await submitVisit(field, entry, signal, "send");
  assert.equal(result.confirmed, true);
  assert.equal(result.board.rows.length, 1);
  const { key, revision } = result.board.rows[0];
  const approval = visitIntent("reviewer", { operation: approve, input: { key, revision } });
  services.drop.set(approve, "after");
  const confirmed = await submitVisit(office, approval, signal, "send");
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.board.rows[0].value.status, "Approved");
  assert.equal(confirmed.board.rows[0].revision, 2);
  assert.deepEqual(services.seen.map(item => item.operation), [log, board, approve, board]);
  assert.equal(services.seen[0].request, services.seen[1].request);
  assert.notEqual(services.seen[0].request, entry.requestId);
  assert.equal(services.seen[2].request, services.seen[3].request);
  assert.equal((await submitVisit(office, approval, signal, "retry")).confirmed, true);
  assert.equal(services.seen.filter(item => item.operation === approve).length, 1);
  assert.equal((await office(approve, approval.change.input, signal, approval.requestId)).revision, 2);
  services.reviewers([]);
  await assert.rejects(office(approve, approval.change.input, signal, approval.requestId), { status: 403 });
  await assert.rejects(office(board, { receipt: approval.change }, signal, approval.requestId), { status: 403 });
});

test("retries check first, require an available receipt service and keep one ID after transport loss", async t => {
  const services = await fixture(t);
  const field = services.client("seller", "field");
  const entry = visitIntent("seller", { operation: log, input: visit });
  services.drop.set(log, "before");
  assert.equal((await submitVisit(field, entry, signal, "send")).confirmed, false);
  services.drop.set(board, "before");
  await assert.rejects(submitVisit(field, entry, signal, "retry"), { status: 502 });
  assert.deepEqual(services.seen.map(item => item.operation), [log, board, board]);
  assert.equal((await submitVisit(field, entry, signal, "check")).confirmed, false);
  assert.equal((await submitVisit(field, entry, signal, "retry")).confirmed, true);
  assert.deepEqual(services.seen.map(item => item.operation), [log, board, board, board, board, log, board]);
  assert.equal(new Set(services.seen.map(item => item.request)).size, 1);
  const second = visitIntent("seller", { operation: log, input: visit });
  services.drop.set(log, "after");
  services.drop.set(board, "before");
  await assert.rejects(submitVisit(field, second, signal, "send"), { status: 502 });
  const restored = await services.restart();
  const resumed = restored.client("seller", "field");
  const reconciled = await submitVisit(resumed, second, signal, "retry");
  assert.equal(reconciled.confirmed, true);
  assert.equal(reconciled.board.rows.length, 2);
  assert.deepEqual(services.seen.slice(-3).map(item => item.operation), [log, board, board]);
  assert.equal((await resumed(log, visit, signal, second.requestId)).revision, 1);
  assert.equal((await resumed(board)).rows.length, 2);
});

test("canonical input, caller, source, operation and live scope constrain duplicate POSTs", async t => {
  const services = await fixture(t);
  const field = services.client("seller", "field");
  const other = services.client("other", "field");
  const office = services.client("seller", "office");
  const intent = visitIntent("seller", { operation: log, input: visit });
  const { requestId, change } = intent;
  for (const invalid of [undefined, "", "a".repeat(97), "secret/path"]) {
    await assert.rejects(field(log, visit, signal, invalid), { status: 400 });
  }
  await assert.rejects(office(log, visit, signal, requestId), { status: 403 });
  assert.equal(services.seen.length, 0);
  const replies = await Promise.all(Array.from({ length: 5 }, () => field(log, visit, signal, requestId)));
  assert.equal(new Set(replies.map(value => value.key)).size, 1);
  assert.equal((await field(log, { note: " ", customer: visit.customer, outcome: visit.outcome }, signal, requestId)).key, replies[0].key);
  const changed = { ...visit, customer: "Different" };
  await assert.rejects(field(log, changed, signal, requestId), { status: 409 });
  await assert.rejects(field(board, { receipt: { operation: log, input: changed } }, signal, requestId), { status: 409 });
  assert.equal((await office(board, { receipt: change }, signal, requestId)).confirmed, false);
  const foreign = await other(board, { receipt: change }, signal, requestId);
  assert.deepEqual(foreign.rows, []);
  assert.equal(foreign.confirmed, false);
  await assert.rejects(submitVisit(other, intent, signal, "retry"), /account changed/);
  assert.deepEqual((await other(board)).rows, []);
  assert.notEqual((await other(log, visit, signal, requestId)).key, replies[0].key);
  assert.equal((await field(board)).rows.length, 1);
  const count = services.seen.length;
  services.setAllowed(false);
  await assert.rejects(field(log, visit, signal, requestId), { status: 403 });
  await assert.rejects(field(board, { receipt: change }, signal, requestId), { status: 403 });
  assert.equal(services.seen.length, count);
});

test("a reviewed board advertises optional moves and requires one intent per provider write", async t => {
  const host = await setup({ board: demoBoard({ writable: true }) }, planner);
  t.after(host.close);
  const broker = createServiceBroker(JSON.stringify(host.binding), {
    allowed: async () => true, voice: async () => { throw new Error("Unexpected audio"); },
  });
  const url = "http://127.0.0.1/modules/services/" + host.release;
  const inventory = () => broker(host.release, new Request(url));
  const move = (requestId?: string, source = "board") => broker(host.release, new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, operation: "board.move@1", requestId, input: { id: "task-0", column: "doing", revision: "1" } }),
  }));
  assert.deepEqual((await inventory()).services.board, ["board.list@1", "board.move@1"]);
  await assert.rejects(move(), { status: 400 });
  await assert.rejects(move("once", "other"), { status: 403 });
  const result = await move("once");
  assert.equal(result.revision, "2");
  assert.deepEqual(await move("once"), result);
  host.restrictBoard();
  assert.deepEqual((await inventory()).services.board, ["board.list@1"]);
  await assert.rejects(move("once"), { status: 403 });
});

type Inference = (request: { operation: string; payload: { text: string } }, ctx: { signal: AbortSignal }) => Promise<unknown>;

async function handoffServices(t: TestContext, inference: Inference, { limit = 2, allowed = async () => true } = {}) {
  const starting = setup({ limit, inference }, functions);
  t.after(async () => (await starting).close());
  const host = await starting;
  t.signal.throwIfAborted();
  const access = { allowed, voice: async () => { throw new Error("Unexpected speech"); } };
  const broker = createServiceBroker(JSON.stringify(host.binding), access);
  const url = "http://127.0.0.1/modules/services/" + host.release;
  const send = (source: string, operation: string, input: unknown, signal?: AbortSignal, requestId?: string) =>
    broker(host.release, new Request(url, {
      method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, operation, input, requestId }),
    }));
  const { review } = readRelease(host.directory, host.release);
  const handoff = review.services.find((source: { id: string }) => source.id === "handoff");
  const { saveHandoff, summarize } = Object.fromEntries(handoff.functions.map((fn: { name: string }) =>
    [fn.name, remote(send.bind(null, handoff.id), fn)]));
  return { host, access, broker, url, send, saveHandoff, summarize };
}

test("typed handoff retries recover a metered result only after the broker rechecks live access", async t => {
  let allowed = true;
  const prompts: string[] = [];
  const { host, access, broker, url, send, saveHandoff, summarize } = await handoffServices(t, async request => {
    prompts.push(request.payload.text);
    allowed = false;
    return demoModel(request);
  }, { limit: 1, allowed: async () => allowed });
  const inventory = await broker(host.release, new Request(url));
  assert.deepEqual(inventory.services.handoff, [
    "rpc-handoff.count-words@1", "rpc-handoff.download-handoff@1", "rpc-handoff.read-handoff@1",
    "rpc-handoff.save-handoff@1", "rpc-handoff.summarize@1",
  ]);
  const id = "current", text = "Delivery on Tuesday. Call ahead.";
  const action = "rpc-handoff.summarize@1", requestId = "note:summary";
  const denied = { status: 403, code: "module_service_denied" };
  const other = createServiceBroker(JSON.stringify({ ...host.binding, member: "other" }), access);
  await assert.rejects(other(host.release, new Request(url)), denied);
  await assert.rejects(broker(digest, new Request(url)), denied);
  await assert.rejects(send("office", action, { id }, signal, requestId), denied);
  await assert.rejects(send("handoff", "gateway.chat@1", { text }, signal, requestId), denied);
  await assert.rejects(send("handoff", action, { id }), { status: 400, code: "module_service_invalid" });
  assert.deepEqual(prompts, []);
  assert.deepEqual(await saveHandoff(id, text, 0), { member: "seller", text, revision: 1 });

  const retry = withRequest(summarize, { requestId, signal });
  await assert.rejects(retry(id, 1), denied);
  assert.deepEqual(prompts, [text]);
  assert.equal((await host.usage()).spent, 1);
  await assert.rejects(retry(id, 1), denied);
  allowed = true;
  assert.deepEqual(await retry(id, 1), { summary: "Delivery on Tuesday", cents: 1, revision: 1 });
  await assert.rejects(retry(id, 2), { status: 409, code: "service_conflict" });
  await assert.rejects(summarize(id, 1), { status: 409, code: "service_conflict" });
  assert.deepEqual(prompts, [text]);
  const usage = await host.usage();
  assert.equal(usage.charges.length, 1);
  assert.equal(usage.spent, 1);
  assert.equal(usage.reserved, 0);
  host.revoke();
  await assert.rejects(retry(id, 1), denied);
});

test("cancelling a typed broker call reaches the provider over HTTP and blocks an uncertain retry", { timeout: 10_000 }, async t => {
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  let attempts = 0;
  const { host, saveHandoff, summarize } = await handoffServices(t, async (request, { signal }) => {
    attempts++;
    if (attempts > 1) return demoModel(request);
    started.resolve();
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        cancelled.resolve();
        reject(signal.reason);
      }, { once: true });
    });
  });
  const id = "current", requestId = "note:cancel";
  await saveHandoff(id, "Waiting for delivery.", 0);
  const lifetime = new AbortController();
  const pending = withRequest(summarize, { requestId, signal: lifetime.signal })(id, 1);
  await started.promise;
  lifetime.abort();
  await Promise.all([assert.rejects(pending), cancelled.promise]);
  await assert.rejects(withRequest(summarize, { requestId })(id, 1), { status: 409, code: "service_conflict" });
  assert.equal(attempts, 1);
  const usage = await host.usage();
  assert.equal(usage.spent, 0);
  assert.equal(usage.reserved, 1);
  assert.equal(usage.charges[0].status, "pending");
});

test("a local account preview binds the broker to one verified installation and organization", async t => {
  const { host, access, url } = await handoffServices(t, demoModel);
  const inventory = (organizationId: string, installation: string, accountPreview = true) =>
    createServiceBroker(JSON.stringify({ ...host.binding, localAccount: { organizationId, installation } }), { ...access, accountPreview })(
      host.release, new Request(url));
  await assert.rejects(inventory("local", "workspace", false), { status: 403 });
  const missingBinding = createServiceBroker(JSON.stringify(host.binding), { ...access, accountPreview: true });
  await assert.rejects(missingBinding(host.release, new Request(url)), { status: 403 });
  assert.ok((await inventory("local", "workspace")).services.handoff?.length);
  await assert.rejects(inventory("local", "other"), { status: 403 });
  await assert.rejects(inventory("other", "workspace"), { status: 403 });
});
