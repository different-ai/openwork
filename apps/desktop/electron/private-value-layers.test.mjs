import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { COMPUTER_PROTOCOL, createComputerControl } from "../../../packages/computer-use/computer-control.mjs";
import { createPrivateValueStandingStore, privateValueAccountKey } from "./private-value-standing.mjs";
import { createPrivateValues, createPrivateValueSwitchStore, privateValueEventReport, privateValueReport } from "./private-values.mjs";

const member = { organizationId: "org", memberId: "member", baseUrl: "https://example.com" };
const source = ["/opt/tools/op", "read", "op://Deploy/source-argument"];
const fill = { field: "$DEPLOY_TOKEN", command: source };
const workspace = "/workspace/one";
const run = (command = ["./deploy.sh"], dir = workspace) => ({ names: ["DEPLOY_TOKEN"], workspace: dir, use: { kind: "run", command }, fills: [fill] });
const send = (host = "api.example.com") => ({ names: ["DEPLOY_TOKEN"], use: { kind: "request", method: "POST", origin: `https://${host}`, url: `https://${host}/private-route`, digest: "a".repeat(64) }, fills: [{ field: "header Authorization", command: source }] });
const page = (host) => ({ names: ["DEPLOY_TOKEN"], site: `https://${host}`, fills: [{ ...fill, field: "password" }] });
const rule = (dial, extra = {}) => ({ id: "default", secret: "*", place: "*", dial, ...extra });
const layers = (everyone = [], teams = []) => ({ version: 1, organization: "Acme", everyone, teams });
const offered = (card) => card.limits.decision.offers.filter((o) => o.available).map((o) => o.scope);

async function host(t, approveValues) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pv-layers-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storeDir = path.join(dir, "standing");
  const standing = createPrivateValueStandingStore({ directory: storeDir });
  const switches = createPrivateValueSwitchStore({ file: path.join(dir, "switches.json") });
  const state = { policy: { enabled: true, scope: member, rules: [], layers: layers() }, cards: [], records: [], events: [], changes: [], scope: undefined, yes: true, pasted: [], onCard: () => {} };
  const values = createPrivateValues({ readPolicy: async () => { if (!state.policy) throw new Error("Unavailable"); return state.policy; }, switches, standing,
    approveValues: approveValues ?? (async (_sid, card) => {
      state.cards.push(card); state.onCard();
      return { approved: state.yes, values: card.fills.map((_, i) => state.pasted[i] ?? null), keep: card.fills.map(() => false), scope: state.scope };
    }), grants: { list: () => [], remove: () => false }, secrets: { listAllKept: () => [], forget: () => false, forgetAllKept: () => {} },
    onRecord: (r) => state.records.push(r), onEvent: (e) => state.events.push(e), onChange: (id) => state.changes.push(id),
  });
  return { values, state, standing, dir, file: path.join(storeDir, `${privateValueAccountKey(member)}.json`),
    use: (req = run(), sid = "chat") => values.approve(sid, req, new AbortController().signal),
    last: async (sid = "chat") => (await values.chat(sid)).receipts.at(-1),
    team: (dial, extra) => { state.policy.layers = layers([], [{ name: "Engineering", rules: [rule(dial, extra)] }]); } };
}

test("the broker approves exact run arguments up to 16,384 joined characters", async (t) => {
  const cards = [];
  const control = createComputerControl({
    adapters: [{ id: "local", label: "This computer", placement: "local", protocol: COMPUTER_PROTOCOL,
      readiness: async () => ({ readiness: "ready", detail: "" }), connect: async () => { throw new Error("No app is opened in this test."); } }],
    onRequest: (sessionId, request) => {
      if (!request) return;
      cards.push(request);
      return control.answerRequest({ sessionId, id: request.id, answer: "allow" });
    },
  });
  const { use } = await host(t, (sessionId, card, signal) => control.approveValues({ sessionId, ...card }, { signal }));
  const program = "deploy.sh";
  const script = "a".repeat(8_192);
  const tail = "b".repeat(16_384 - program.length - script.length - 2);
  const tooLong = run([program, script, `${tail}b`]);
  assert.equal((await use(tooLong)).approved, false);
  assert.equal(cards.length, 0);

  const requested = run([program, script, tail]);
  assert.equal((await use(requested)).approved, true);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].credential.use, requested.use);
});

test("a chat approval follows the same secret to other programs here, not into another chat", async (t) => {
  const { use, values, state, last } = await host(t);
  state.scope = "chat";
  assert.equal((await use()).scope, "chat");
  const decision = state.cards[0].limits.decision;
  assert.equal(decision.suggested, "chat");
  assert.deepEqual(decision.title, { secrets: ["DEPLOY_TOKEN"], action: "run", place: "deploy.sh" });
  assert.deepEqual(decision.trace.map((s) => s.layer), ["organization", "team", "member", "chat"]);
  assert.equal((await last()).decided, "You allowed for this chat");
  await use(run(["second.sh", "other-argument"]));
  assert.equal(state.cards.length, 1);
  assert.equal((await last()).decided, "Allowed by you for this chat");
  assert.deepEqual((await values.chat("chat")).keys.map((k) => [k.secret, k.scope, k.uses, k.stoppable]), [["DEPLOY_TOKEN", "chat", 2, true]]);
  await use(run(), "another");
  assert.equal(state.cards.length, 2);
  const grant = (await values.list()).secrets[0].uses.find((g) => g.sessionId === "chat");
  assert.ok(await values.remove("grant", grant.id).then((r) => r.ok));
  assert.equal((await values.chat("chat")).keys.length, 0);
  assert.equal((await values.chat("another")).keys.length, 1);
  await use();
  assert.equal(state.cards.length, 3);
});

test("a workspace-only Infisical project does not cost an approval from the wrong directory", async (t) => {
  const { use, state, dir } = await host(t);
  state.scope = "chat";
  const home = path.join(dir, "home");
  await mkdir(home);
  t.mock.method(os, "homedir", () => home);
  t.mock.property(process, "env", {});
  await writeFile(path.join(dir, ".infisical.json"), "{}");
  const read = ["infisical", "secrets", "get", "DEPLOY_TOKEN", "--plain"];
  const request = (command) => ({ ...run(["node", "status.js"], dir), fills: [{ ...fill, command }] });
  assert.equal((await use(request(read))).refused?.code, "source_needs_project");
  assert.equal(state.cards.length, 0);

  const scoped = [...read, "--projectId=example"];
  assert.equal((await use(request(scoped))).scope, "chat");
  assert.deepEqual(state.cards[0].fills[0].command, scoped);
  await use(request(scoped));
  assert.equal(state.cards.length, 1, "the same source is covered for this chat");
  process.env.INFISICAL_PROJECT_ID = "example";
  assert.equal((await use(request(read), "configured")).scope, "chat");
  delete process.env.INFISICAL_PROJECT_ID;
  assert.equal(state.cards.length, 2, "a configured environment needs no project hint");
  assert.equal((await use(request(read), "configured")).scope, "chat");
  assert.equal(state.cards.length, 2, "existing approvals are not re-prompted");
  await writeFile(path.join(home, ".infisical.yaml"), "");
  await use(request(read));
  assert.equal(state.cards.length, 3, "a different source does not inherit approval by token name");
});

test("a command-backed HTTPS request checks existing authentication before a new card", async (t) => {
  const { use, state, values } = await host(t);
  const request = send();
  const first = await use({ ...request, checkExistingAuth: true });
  assert.equal(first.refused?.code, "check_existing_auth");
  assert.equal(state.cards.length, 0);
  assert.deepEqual((await values.chat("chat")).receipts, []);
  assert.equal((await use(request)).approved, true);
  assert.equal(state.cards.length, 1);
});

test("a prior approval is not evidence that a sensitive input is missing", async (t) => {
  const { use, state, values, team, dir } = await host(t);
  state.scope = "chat";
  await writeFile(path.join(dir, ".infisical.json"), "{}");
  const request = { ...run(["node", "proof.mjs"], dir), fills: [{ field: "$DEPLOY_TOKEN", command: ["/bin/sh", "-c", "cd /project && vault-cli read deploy"] }] };
  const check = () => use({ ...request, checkExistingAuth: true });
  const first = await check();
  assert.equal(first.refused?.code, "check_existing_auth");
  assert.match(first.refused.error, /signed-in CLI/);
  assert.doesNotMatch(first.refused.error, /vault-cli|DEPLOY_TOKEN/);
  assert.equal(state.cards.length, 0);
  assert.deepEqual((await values.chat("chat")).receipts, []);
  assert.equal((await use(request)).scope, "chat");
  const before = (await values.chat("chat")).receipts;
  assert.equal((await check()).refused?.code, "check_existing_auth");
  assert.deepEqual((await values.chat("chat")).receipts, before);
  assert.equal((await use(request)).approved, true);
  assert.equal(state.cards.length, 1);
  team("blocked");
  assert.equal((await check()).refused?.code, "value_run_blocked");
  assert.equal(state.cards.length, 1);
});

test("standing program approvals are per workspace and account, distinct and individually removable", async (t) => {
  const { use, values, state, last } = await host(t);
  state.scope = "always";
  await use();
  await use(run(["other.sh"]), "another");
  assert.equal(state.cards.length, 1);
  assert.equal((await last("another")).decided, "Always allowed by you");
  assert.deepEqual(await values.remembered(), [], "a grant does not advertise its command to the model");
  await use(run(["other.sh"], "/workspace/two"), "another");
  assert.equal(state.cards.length, 2);
  const keys = (await values.chat("another")).keys;
  assert.equal(keys.length, 2);
  assert.deepEqual(await values.stopKey("another", keys[1].id), { ok: true });
  await use(run(["new.sh"], "/workspace/two"));
  assert.equal(state.cards.length, 3);
  await use();
  assert.equal(state.cards.length, 3);
  state.policy.scope = { ...member, memberId: "other" };
  await use();
  assert.equal(state.cards.length, 4);
  assert.equal((await values.chat("another")).receipts.length, 0);
});

test("a website approval covers pages and requests on that host but not a different website", async (t) => {
  const { use, state } = await host(t);
  state.scope = "always";
  await use(send());
  await use(page("api.example.com"), "another");
  assert.equal(state.cards.length, 1);
  await use(send("other.example.com"));
  assert.equal(state.cards.length, 2);
});

test("neither a programs grant nor hands-off grants access to a new website named by a program", async (t) => {
  const { use, values, state } = await host(t);
  state.scope = "chat";
  await use();
  await use(run(["deploy.sh", "https://api.example.com/path"]));
  assert.equal(state.cards.length, 2);
  await use(run(["deploy.sh", "https://api.example.com/else"]));
  assert.equal(state.cards.length, 2);
  await values.setHandsOff("chat", true);
  await use(run(["deploy.sh", "https://other.example.com"]));
  assert.equal(state.cards.length, 3);
  await use(run(["ssh", "example.com"]));
  assert.deepEqual(offered(state.cards.at(-1)), ["once"]);
  const n = state.cards.length;
  await use(run(["deploy.sh", "a\u200Bb"]));
  assert.equal(state.cards.length, n + 1);
  assert.deepEqual(offered(state.cards.at(-1)), ["once"]);
});

test("hands-off is per chat, can be stopped from its receipt, and follows the current organization bound", async (t) => {
  const { use, values, state, last } = await host(t);
  assert.equal((await values.chat("chat")).handsOff.on, false);
  assert.deepEqual(await values.setHandsOff("chat", true), { ok: true });
  await use();
  assert.equal(state.cards.length, 0);
  const used = await last();
  assert.equal(used.decided, "Allowed by hands-off mode in this chat");
  await use(send());
  assert.equal(state.cards.length, 1);
  assert.deepEqual(await values.receiptAction("chat", used.id, "stop"), { ok: true });
  assert.equal((await values.chat("chat")).handsOff.on, false);
  assert.deepEqual(state.events.map((e) => e.kind), ["hands_off_enabled", "hands_off_disabled"]);
  await values.setHandsOff("chat", true);
  state.policy.layers = layers([rule("ask_every_time")]);
  await use();
  assert.equal(state.cards.length, 2);
  assert.deepEqual(offered(state.cards.at(-1)), ["once"]);
  assert.match(state.cards.at(-1).limits.decision.lock, /Everyone at Acme/);
  assert.deepEqual(await values.setHandsOff("chat", true), { ok: false });
  assert.equal((await values.chat("chat")).handsOff.on, false);
  state.policy.layers = layers([rule("blocked")]);
  assert.deepEqual(await values.setHandsOff("chat", true), { ok: false });
  assert.equal((await use()).approved, false);
});

test("a team's pre-approval is attributed to it; a member can ask anyway unless the rule is locked", async (t) => {
  const { use, values, state, team, last } = await host(t);
  team("pre_approved");
  await use();
  assert.equal(state.cards.length, 0);
  const row = await last();
  assert.deepEqual([row.decided, row.offer, row.automatic], ["Allowed by Engineering", "ask_next_time", true]);
  const key = (await values.chat("chat")).keys[0];
  assert.deepEqual([key.scope, key.stoppable], ["organization", false]);
  assert.deepEqual(await values.stopKey("chat", key.id), { ok: false });
  assert.deepEqual(await values.receiptAction("chat", row.id, "ask_next_time"), { ok: true });
  assert.equal((await last()).done, "asking");
  await use(run(), "another");
  assert.equal(state.cards.length, 1);
  team("pre_approved", { locked: true });
  await use();
  assert.equal(state.cards.length, 1);
  assert.equal((await last()).offer, null);
  assert.deepEqual(await values.receiptAction("chat", (await last()).id, "ask_next_time"), { ok: false });
  assert.deepEqual(await values.remove("ask_anyway", (await values.list()).secrets[0].id), { ok: true });
  assert.deepEqual(state.events.map((e) => e.kind), ["ask_anyway_set", "ask_anyway_cleared"]);
});

test("a blocked use cannot show a card and request access and undo are bound to its receipt", async (t) => {
  const { use, values, state, team, last } = await host(t);
  team("blocked");
  assert.equal((await use()).refused.code, "value_run_blocked");
  assert.match((await use(send())).refused.error, /Engineering.*Tell the person/);
  const row = await last();
  assert.deepEqual([row.state, row.offer, row.decided], ["blocked", "request_access", "Engineering blocks this"]);
  assert.deepEqual(await values.receiptAction("wrong", row.id, "request_access"), { ok: false });
  assert.deepEqual(await values.receiptAction("chat", row.id, "request_access"), { ok: true });
  assert.equal((await last()).done, "requested");
  assert.deepEqual(await values.receiptAction("chat", row.id, "undo"), { ok: true });
  assert.equal((await last()).done, null);
  assert.deepEqual(state.events.map((e) => e.kind), ["access_requested", "access_request_withdrawn"]);
  assert.equal(state.cards.length, 0);
});

test("hidden characters, in any displayed part, and requests that seal a secret are always once-only", async (t) => {
  const { use, state, team } = await host(t);
  state.scope = "always";
  await use();
  team("pre_approved");
  for (const req of [run(["deploy.sh", "a\u200Bb"]), { ...run(), fills: [{ ...fill, command: ["op", "read\u202Ex"] }] }, { ...run(), names: ["DEPLOY\u200B_TOKEN"] }, { ...send(), use: { ...send().use, url: "https://api.example.com/\u200B" } }]) {
    const n = state.cards.length;
    assert.equal((await use(req)).scope, undefined);
    assert.equal(state.cards.length, n + 1);
    assert.deepEqual(offered(state.cards.at(-1)), ["once"]);
    assert.match(state.cards.at(-1).limits.decision.notice.text, /hidden characters/);
  }
  const sealed = { ...send(), use: { ...send().use, seal: [{ name: "NEXT_TOKEN", from: "token", for: "https://api.example.com" }] } };
  await use(sealed);
  assert.deepEqual(offered(state.cards.at(-1)), ["once"]);
  assert.match(state.cards.at(-1).limits.decision.notice.text, /keeps a value/);
});

test("even pre-approved uses need a card for a paste; chat scope keeps pasted rows and unlocks by position", async (t) => {
  const { use, state, team, values } = await host(t);
  team("pre_approved"); state.scope = "chat"; state.pasted = ["pasted-fixture", null, "unlock-fixture"];
  const req = { ...run(), names: ["DEPLOY_TOKEN", "OTHER_TOKEN", null], fills: [{ field: "$DEPLOY_TOKEN", ask: "Token" }, { ...fill, field: "$OTHER_TOKEN", needs: "VAULT_KEY" }, { unlock: "VAULT_KEY", program: source[0], ask: "Unlock key" }] };
  const answer = await use(req);
  assert.equal(state.cards.length, 1);
  assert.deepEqual(answer.keep, [true, false, true]);
  assert.deepEqual(offered(state.cards[0]), ["once", "chat"]);
  assert.deepEqual((await values.chat("chat")).receipts[0].secrets, ["DEPLOY_TOKEN", "OTHER_TOKEN"]);
  await use({ ...req, fills: req.fills.map((f) => f.ask ? { ...f, kept: true } : f) });
  assert.equal(state.cards.length, 1);
  state.pasted = ["substitute-fixture"];
  team("member_always"); state.scope = "always";
  const other = await use(run(), "other");
  assert.equal(other.scope, undefined, "pasting instead does not grant the unrun source command");
  assert.deepEqual(await values.remembered(), []);
});

test("policy must parse before use, and the open card cannot outlive a block, a switch or a shorter ceiling", async (t) => {
  const { use, state, team, values } = await host(t);
  state.scope = "always";
  state.onCard = () => team("blocked");
  assert.equal((await use()).refused.code, "value_run_blocked");
  team("member_always"); state.onCard = () => team("ask_every_time");
  assert.equal((await use()).scope, undefined);
  assert.deepEqual(await values.remembered(), []);
  team("member_always"); state.onCard = () => { state.policy.layers = { version: 1 }; };
  assert.equal((await use()).approved, false);
  assert.equal((await use()).approved, false);
  state.policy = null;
  assert.equal((await use()).approved, false);
  assert.equal(state.cards.length, 3);
});

test("the member's default chooses the primary offer, persists, and cannot exceed the administrator's bound", async (t) => {
  const { use, state, values, team } = await host(t);
  assert.deepEqual(await values.setAsk("remember"), { ok: true });
  await use();
  assert.equal(state.cards[0].limits.decision.suggested, "always");
  assert.deepEqual((await values.list()).ask, { dial: "remember", max: "remember" });
  team("member_chat");
  assert.deepEqual(await values.setAsk("remember"), { ok: false });
  await use();
  assert.equal(state.cards[1].limits.decision.suggested, "chat");
  assert.equal((await values.list()).ask.max, "per_chat");
  assert.ok(state.events.some((e) => e.kind === "ask_setting_changed" && e.setting === "remember"));
});

test("audit reports and receipts identify the decision without values, source arguments, request paths or workspace paths", async (t) => {
  const { use, state, values, team } = await host(t);
  const req = send();
  state.scope = "always";
  await use(req);
  const note = (result) => values.note("chat", { site: `POST ${req.use.url}`, field: "header Authorization", program: source[0], source: "command", result });
  note("filled");
  await use(req);
  note("request_failed");
  team("blocked"); await use(req);
  const chat = await values.chat("chat");
  assert.deepEqual(chat.receipts.map((r) => [r.state, !!r.failed]), [["approved", false], ["used", true], ["blocked", false]]);
  await values.receiptAction("chat", chat.receipts.at(-1).id, "request_access");
  for (const r of state.records) { assert.equal(typeof r.automatic, "boolean"); assert.ok(r.decidedBy.layer); assert.equal(r.secret, "DEPLOY_TOKEN"); assert.ok(r.approval); }
  assert.equal(state.records[1].automatic, true);
  const reports = state.records.map((r) => privateValueReport(r, "report-id"));
  assert.equal(reports[0].decidedBy.name, "You");
  const settings = await values.list();
  assert.equal(settings.secrets[0].name, "DEPLOY_TOKEN");
  assert.deepEqual(settings.activity.map((a) => a.result), ["blocked", "failed", "used"]);
  team("member_always"); state.scope = "chat"; state.pasted = ["pasted-fixture"];
  await use({ ...run(), fills: [{ field: "$DEPLOY_TOKEN", ask: "Deploy token" }] });
  values.note("chat", { site: "run ./deploy.sh", field: "$DEPLOY_TOKEN", source: "paste", result: "filled" });
  const serialized = JSON.stringify([state.records.map((r) => privateValueReport(r, "report-id")), state.events.map((e) => privateValueEventReport(e, "event-id")), (await values.chat("chat")).receipts, state.records, state.events]);
  assert.doesNotMatch(serialized, /source-argument|private-route|\/opt\/tools|op:\/\/Deploy|\/workspace\/one|pasted-fixture/);
  assert.ok(state.changes.includes("chat"));
});

test("a legacy file still approves its exact use; any invalid new entry invalidates the whole file", async (t) => {
  const { use, state, standing, file, values } = await host(t);
  const key = JSON.stringify([["site", "https://example.com"], "password", source]);
  const [legacy] = await standing.grant(member, [{ key, site: "https://example.com", field: "password", command: source }]);
  const old = JSON.stringify({ version: 1, commands: [], grants: [legacy] });
  await writeFile(file, old);
  assert.equal((await use(page("example.com"))).scope, "always");
  assert.equal(state.cards.length, 0);
  assert.equal((await values.list()).secrets[0].uses[0].kind, "exact");
  assert.equal(await readFile(file, "utf8"), old);
  const p = { id: legacy.id, command: source, secret: `command:${JSON.stringify(source)}`, name: "DEPLOY_TOKEN", place: "programs", workspace, at: 1 };
  for (const invalid of [{ places: null }, { places: [{ ...p, secret: "*" }] }, { places: [{ ...p, workspace: "" }] }, { places: [{ ...p, command: ["another"] }] }, { places: [{ ...p, place: "site:example.com/path", workspace: undefined }] }, { askAnyway: [1] }]) {
    await writeFile(file, JSON.stringify({ ...JSON.parse(old), ...invalid }));
    await assert.rejects(standing.read(member));
    state.yes = false;
    assert.equal((await use(page("example.com"))).approved, false);
    assert.deepEqual(offered(state.cards.at(-1)), ["once", "chat"]);
  }
});

test("a standing write failure lowers the answer to once; disabling commands ends both chat and standing grants", async (t) => {
  const { use, values, state, standing } = await host(t);
  const save = standing.grantPlaces;
  standing.grantPlaces = async () => { throw new Error("Disk unavailable"); };
  state.scope = "always";
  assert.equal((await use()).scope, undefined);
  assert.equal((await values.chat("chat")).receipts.at(-1).approval, "once");
  assert.deepEqual(await values.remembered(), []);
  standing.grantPlaces = save;
  await use();
  state.scope = "chat"; await use(send());
  assert.equal((await values.chat("chat")).keys.length, 2);
  await Promise.all([values.setSwitch("commands", false), values.setAsk("every_time")]);
  assert.equal((await use()).refused.code, "value_commands_off");
  assert.deepEqual((await standing.read(member)).places, []);
  await values.setSwitch("commands", true);
  assert.equal((await values.chat("chat")).keys.length, 0);
  assert.equal((await values.list()).ask.dial, "every_time");
});

test("a late failure marks the receipt of that request, not another request at the same website", async (t) => {
  const { use, values } = await host(t);
  const req = send();
  await use(req);
  await use({ ...req, use: { ...req.use, url: `${req.use.origin}/another-route` } });
  values.note("chat", { site: `POST ${req.use.url}`, source: "command", field: "header Authorization", result: "request_failed" });
  assert.deepEqual((await values.chat("chat")).receipts.map((r) => !!r.failed), [true, false]);
});

test("receipts are bounded per chat; stopping an approval does not discard its history", async (t) => {
  const { use, state, values } = await host(t);
  state.scope = "chat"; await use();
  for (let i = 0; i < 53; i++) await use();
  const { receipts, keys } = await values.chat("chat");
  assert.equal(receipts.length, 50);
  assert.equal(keys[0].uses, 54);
  assert.deepEqual(await values.receiptAction("chat", receipts.at(-1).id, "stop"), { ok: true });
  const chat = await values.chat("chat");
  assert.equal(chat.receipts.at(-1).done, "stopped");
  assert.deepEqual(chat.keys, []);
  await use(); assert.equal(state.cards.length, 2);
});
