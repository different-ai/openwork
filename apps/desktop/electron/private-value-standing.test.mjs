// What the terminal block covers and how far each answer to a card reaches: this once, this chat, or always for the
// signed-in member. Every store here is a temporary folder and every policy is made up; nothing reads this
// computer's own settings, and no value is ever written.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createPrivateValues, createPrivateValueSourceStore, privateValueEventReport, privateValueGeneralPurpose, privateValueReport, privateValueReportedTarget, privateValueSourcesNamed } from "./private-values.mjs";
import { createPrivateValueStandingStore, privateValueAccountKey } from "./private-value-standing.mjs";

const SITE = "https://app.example";
const HOME = "/Users/example";
const MEMBER = { baseUrl: "https://den.example", organizationId: "org_1", memberId: "member_1" };
const OTHER_MEMBER = { ...MEMBER, memberId: "member_2" };
const BW = { field: "password", command: ["/opt/homebrew/bin/bw", "get", "password", "example.com"] };
const OP = { field: "password", command: ["op", "read", "op://Private/Example/password"] };
const READ_FILE = { field: "password", command: ["/bin/cat", `${HOME}/.config/tool/token`] };
const SCRIPT = { field: "token", command: ["node", "-e", "console.log(process.env.TOKEN)"] };
const ASKED = { field: "text", ask: "Account number" };
const DENY_TERMINAL = { action: "private_value_terminal", resource: "*", effect: "deny", source: "Everyone" };
const rule = (action, effect, resource = "*", source = "Everyone") => ({ action, resource, effect, source });

const empty = { commands: [], grants: [], places: [], askAnyway: [] };
const offers = (card) => card.limits.decision.offers.filter((o) => o.available).map((o) => o.scope);
const seedExact = (standing, target, field, command, site) => standing.grant(MEMBER, [{ key: JSON.stringify([target, field, command]), site, field, command }]);

async function world({ rules = [DENY_TERMINAL], scope = MEMBER, enabled = true, answer = { approved: true, values: [null], keep: [false] }, folder } = {}) {
  const dir = folder ?? await mkdtemp(path.join(os.tmpdir(), "pv-standing-"));
  const state = { policy: /** @type {unknown} */ ({ enabled, rules, scope }), switches: { commands: true, paste: true, keep: true }, asked: [], records: [], events: [],
    answer: /** @type {unknown} */ (answer), chat: [], onAsk: /** @type {(() => void) | null} */ (null) };
  const standing = createPrivateValueStandingStore({ directory: path.join(dir, "standing"), now: () => 1_000 });
  const sources = createPrivateValueSourceStore({ file: path.join(dir, "sources.json") });
  const values = createPrivateValues({
    readPolicy: async () => { if (state.policy instanceof Error) throw state.policy; return state.policy; },
    switches: { read: async () => ({ ...state.switches }), write: async (next) => { state.switches = { ...next }; } },
    approveValues: async (sessionId, request) => { state.asked.push({ sessionId, ...request }); state.onAsk?.(); return typeof state.answer === "function" ? state.answer(request) : state.answer; },
    grants: { list: () => state.chat, remove: () => { state.chat = []; return true; } },
    sources, standing,
    secrets: { listAllKept: () => [], forgetAllKept: () => {}, forget: () => false },
    onRecord: (record) => state.records.push(record),
    onEvent: (event) => state.events.push(event),
    now: () => 0,
    policyMs: 0,
  });
  const approve = (fills, site = SITE, sessionId = "chat") => values.approve(sessionId, { site, fills }, new AbortController().signal);
  const use = (target, fills, sessionId = "chat") => values.approve(sessionId, { use: target, fills, workspace: HOME }, new AbortController().signal);
  return { dir, values, state, standing, sources, approve, use, done: () => rm(dir, { recursive: true, force: true }) };
}

test("a program that holds private values is kept out whole; a general-purpose one only with the arguments it was named with", async () => {
  for (const name of ["sh", "bash", "node", "python3", "python3.12", "cat", "ssh", "openssl", "git", "curl", "CAT"]) assert.equal(privateValueGeneralPurpose(name), true, name);
  for (const name of ["bw", "op", "infisical", "pbpaste", "security", "vault-cli", "pass", "gh", "aws", "my-secrets"]) assert.equal(privateValueGeneralPurpose(name), false, name);
  assert.deepEqual(privateValueSourcesNamed([BW.command, READ_FILE.command, SCRIPT.command, ["C:\\Tools\\vault-cli.exe", "read"], ["sh"]]), {
    programs: ["bw", "vault-cli"],
    commands: [["cat", `${HOME}/.config/tool/token`], ["node", "-e", "console.log(process.env.TOKEN)"], ["sh"]],
  });

  const { values, approve, done } = await world();
  await approve([BW, READ_FILE]);
  await approve([SCRIPT]);
  assert.deepEqual(await values.terminal(), { blocked: true, source: "Everyone", programs: ["bw"], commands: [["cat", `${HOME}/.config/tool/token`], ["node", "-e", "console.log(process.env.TOKEN)"]] });
  await done();
});

test("naming a general-purpose program as a source never keeps the whole program out, in this chat or another, now or after a restart", async () => {
  const first = await world({ answer: { approved: false, values: [], keep: [] } });
  await first.approve([SCRIPT], SITE, "chat one");
  const restarted = await world({ folder: first.dir });
  const block = await restarted.values.terminal();
  assert.deepEqual(block.programs, [], "node itself is not fill-only");
  assert.deepEqual(block.commands, [["node", "-e", "console.log(process.env.TOKEN)"]], "the command it was named with still is, after a restart and in every chat");
  await first.done();
});

test("an older file of program names is read as it was written and nothing in it is dropped; of those, only programs that hold private values are refused whole", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pv-legacy-"));
  const file = path.join(dir, "sources.json");
  await writeFile(file, JSON.stringify({ programs: ["bw", "cat", "node", "sh"] }));
  const store = createPrivateValueSourceStore({ file });
  assert.deepEqual(await store.list(), { programs: ["bw", "cat", "node", "sh"], commands: [] });
  await store.add(privateValueSourcesNamed([READ_FILE.command, ["op", "read", "x"]]));
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { programs: ["bw", "cat", "node", "op", "sh"], commands: [["cat", `${HOME}/.config/tool/token`]] });
  // An older OpenWork reads the same file and still finds every program it wrote.
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).programs.filter((name) => ["bw", "cat", "node", "sh"].includes(name)), ["bw", "cat", "node", "sh"]);

  const { values, done } = await world({ folder: dir });
  assert.deepEqual(await values.terminal(), { blocked: true, source: "Everyone", programs: ["bw", "op"], commands: [["cat", `${HOME}/.config/tool/token`]] });
  const listed = (await values.list()).terminal;
  assert.deepEqual(listed.programs.map((entry) => [entry.program, entry.general === true, entry.removable]), [["bw", false, false], ["cat", true, true], ["node", true, true], ["op", false, false], ["sh", true, true]]);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).programs, ["bw", "cat", "node", "op", "sh"], "reading and listing rewrite nothing");
  await done();
});

test("the terminal block is in force only with the feature on and the organization's block confirmed", async () => {
  /** @type {Array<[string, { enabled?: boolean, rules?: unknown[], broken?: unknown }, boolean]>} */
  const matrix = [
    ["feature off, no rule", { enabled: false, rules: [] }, false],
    ["feature off, a stale block still delivered", { enabled: false, rules: [DENY_TERMINAL] }, false],
    ["feature on, Den's default block for Everyone", { rules: [DENY_TERMINAL] }, true],
    ["feature on, a team's block", { rules: [rule("private_value_terminal", "deny", "*", "Finance")] }, true],
    ["feature on, the organization allows the terminal", { rules: [rule("private_value_terminal", "allow")] }, false],
    ["feature on, an allow after a block: the last rule decides", { rules: [DENY_TERMINAL, rule("private_value_terminal", "allow", "*", "Finance")] }, false],
    ["feature on, a block after an allow", { rules: [rule("private_value_terminal", "allow"), rule("private_value_terminal", "deny", "*", "Finance")] }, true],
    ["feature on, no terminal rule delivered", { rules: [rule("private_value_fill", "ask")] }, false],
    ["the rules cannot be read", { broken: new Error("offline") }, false],
    ["an answer that is not a confirmed yes", { broken: { enabled: "true", rules: [DENY_TERMINAL] } }, false],
  ];
  for (const [name, { enabled = true, rules = [], broken }, blocked] of matrix) {
    const { values, state, sources, done } = await world({ enabled, rules });
    await sources.add({ programs: ["bw"], commands: [["cat", "/secrets/token"]] });
    if (broken !== undefined) state.policy = broken;
    const block = await values.terminal();
    assert.equal(block.blocked, blocked, name);
    if (blocked) assert.deepEqual([block.programs, block.commands], [["bw"], [["cat", "/secrets/token"]]], name);
    else assert.deepEqual(block, { blocked: false }, name);
    // Whatever the answer, what was named stays on disk: turning the feature back on finds it again.
    assert.deepEqual(await sources.list(), { programs: ["bw"], commands: [["cat", "/secrets/token"]] }, name);
    await done();
  }
});

test("Settings lists what is kept out of the terminal, and only a general-purpose program recorded whole can be removed while the organization's block holds", async () => {
  const { values, state, sources, done } = await world();
  await sources.add({ programs: ["bw", "cat", "python3"], commands: [["node", "print-token.mjs"]] });
  const listed = (await values.list()).terminal;
  assert.deepEqual(listed, { kept: true, setBy: "Everyone",
    programs: [
      { id: JSON.stringify(["program", "bw"]), program: "bw", removable: false },
      { id: JSON.stringify(["program", "cat"]), program: "cat", general: true, removable: true },
      { id: JSON.stringify(["program", "python3"]), program: "python3", general: true, removable: true },
    ],
    commands: [{ id: JSON.stringify(["command", ["node", "print-token.mjs"]]), command: "node print-token.mjs", removable: false }] });
  assert.deepEqual(await values.remove("source", listed.programs[0].id), { ok: false }, "a program that holds private values stays out while the organization says so");
  assert.deepEqual(await values.remove("source", listed.commands[0].id), { ok: false }, "so does the exact command a general-purpose program was named with");
  assert.deepEqual(await values.remove("source", listed.programs[1].id), { ok: true });
  assert.deepEqual(await values.remove("source", listed.programs[1].id), { ok: false });
  for (const id of ["not json", JSON.stringify(["program"]), JSON.stringify(["folder", "x"]), JSON.stringify(["command", "cat"])]) assert.deepEqual(await values.remove("source", id), { ok: false }, id);
  assert.deepEqual((await values.terminal()).programs, ["bw"]);
  assert.deepEqual((await sources.list()).programs, ["bw", "python3"]);
  assert.deepEqual(state.events, [{ at: 0, kind: "terminal_source_removed", program: "cat" }]);

  state.policy = { enabled: true, rules: [rule("private_value_terminal", "allow")], scope: MEMBER };
  const allowed = (await values.list()).terminal;
  assert.equal(allowed.kept, false);
  assert.deepEqual(allowed.programs.map((entry) => entry.removable), [true, true]);
  assert.deepEqual(await values.remove("source", allowed.commands[0].id), { ok: true });
  await done();
});

test("once and this chat keep nothing on disk; a legacy Always still covers exactly its source and use until removed", async () => {
  const once = await world();
  assert.equal((await once.approve([OP])).approved, true);
  assert.deepEqual(offers(once.state.asked[0]), ["once", "chat", "always"]);
  once.state.answer = { approved: true, values: [null], keep: [false], scope: "chat" };
  await once.approve([OP]);
  assert.deepEqual(await once.standing.read(MEMBER), empty);
  assert.equal(once.state.asked.length, 2, "the host keeps this chat's grant in memory only");
  assert.deepEqual(once.state.events, []);
  await once.done();

  const { values, state, approve, use, standing, dir, done } = await world({ answer: { approved: true, values: [null], keep: [false], scope: "always" } });
  await seedExact(standing, ["site", SITE], "password", OP.command, SITE);
  assert.equal((await approve([OP])).scope, "always");
  assert.deepEqual(state.events, []);
  const [grant] = (await standing.read(MEMBER)).grants;
  assert.deepEqual([grant.site, grant.field, grant.command, grant.at], [SITE, "password", OP.command, 1_000]);
  assert.deepEqual(await approve([OP], SITE, "another chat"), { approved: true, values: [null], keep: [false], scope: "always" });
  assert.equal(state.asked.length, 0, "the same source into the same field on the same site, in any chat, is not asked again");

  // Anything else about it is a new approval.
  state.answer = { approved: false, values: [], keep: [] };
  const run = { kind: "run", command: ["gh", "api", "user"] };
  const request = { kind: "request", method: "GET", url: "https://api.example/v1/me", origin: "https://api.example", digest: "a".repeat(64) };
  const changed = [
    () => approve([OP], "https://other.example"),
    () => approve([{ ...OP, field: "text" }]),
    () => approve([{ ...OP, command: [...OP.command, "--reveal"] }]),
    () => approve([{ ...OP, command: ["op", "read", "op://Private/Other/password"] }]),
    () => approve([{ ...OP, command: ["/usr/local/bin/op", ...OP.command.slice(1)] }]),
    () => approve([OP, BW]),
    () => approve([ASKED]),
    () => use(run, [{ field: "$PASSWORD", command: OP.command }]),
    () => use(request, [{ field: "header Authorization", command: OP.command }]),
  ];
  for (const [index, ask] of changed.entries()) {
    assert.equal((await ask()).approved, false, `change ${index}`);
    assert.equal(state.asked.length, 1 + index, `change ${index} raised a card`);
  }

  // Kept across a restart, and for this member alone.
  const restarted = await world({ folder: dir, answer: { approved: false, values: [], keep: [] } });
  assert.equal((await restarted.approve([OP])).scope, "always");
  assert.deepEqual(restarted.state.asked, []);
  const someoneElse = await world({ folder: dir, scope: OTHER_MEMBER, answer: { approved: false, values: [], keep: [] } });
  assert.equal((await someoneElse.approve([OP])).approved, false);
  assert.equal(someoneElse.state.asked.length, 1, "another member on this computer inherits nothing");
  const signedOut = await world({ folder: dir, scope: null, answer: { approved: false, values: [], keep: [] } });
  await signedOut.approve([OP]);
  assert.deepEqual(offers(signedOut.state.asked[0]), ["once", "chat"], "with no verified member no standing approval is offered");

  // Listed with no value, and gone once removed.
  const listed = (await values.list()).always;
  assert.deepEqual(listed, [{ id: `standing:${grant.id}`, scope: "always", sessionId: "", site: SITE, field: "password", command: OP.command.join(" "), at: 1_000, blocked: false }]);
  assert.deepEqual(await values.remove("always", "standing:not-a-grant"), { ok: false });
  assert.deepEqual(await values.remove("always", listed[0].id), { ok: true });
  assert.deepEqual(state.events.at(-1), { at: 0, kind: "always_revoked", target: SITE, field: "password", program: "op" });
  const before = state.asked.length;
  await approve([OP]);
  assert.equal(state.asked.length, before + 1, "after it is removed the card is back");
  await done();
});

test("a legacy Always for a program or a request covers that exact command or that exact request", async () => {
  const { state, use, standing, done } = await world({ answer: { approved: true, values: [null], keep: [false], scope: "always" } });
  const token = { field: "$DEPLOY_TOKEN", command: OP.command };
  const run = { kind: "run", command: ["node", "deploy.mjs", "--env", "staging"] };
  const request = { kind: "request", method: "POST", url: "https://api.example/v1/deploy", origin: "https://api.example", digest: "a".repeat(64) };
  const header = { field: "header Authorization", command: OP.command };
  await seedExact(standing, ["run", run.command], token.field, OP.command, `run ${run.command.join(" ")}`);
  await seedExact(standing, ["request", request.method, request.url, request.digest], header.field, OP.command, `${request.method} ${request.url}`);
  assert.equal((await use(run, [token])).scope, "always");
  assert.equal((await use(request, [header])).scope, "always");
  assert.equal(state.asked.length, 0);
  state.answer = { approved: false, values: [], keep: [] };
  const others = [
    [{ kind: "run", command: ["node", "deploy.mjs", "--env", "production"] }, [token]],
    [{ kind: "run", command: ["node", "deploy.mjs", "--env staging"] }, [token]],
    [{ kind: "run", command: ["node", "other.mjs", "--env", "staging"] }, [token]],
    [run, [{ ...token, field: "$OTHER" }]],
    [{ ...request, digest: "b".repeat(64) }, [header]],
    [{ ...request, method: "PUT" }, [header]],
    [{ ...request, url: "https://api.example/v1/other" }, [header]],
    [request, [{ ...header, field: "request body" }]],
  ];
  for (const [index, [target, fills]] of others.entries()) {
    await use(target, fills);
    assert.equal(state.asked.length, 1 + index, `use ${index} raised a card`);
  }
  // The old exact approval does not cover a request with an unknown shape.
  const { digest, ...shapeless } = request;
  assert.equal((await use(shapeless, [header])).approved, false);
  await use({ ...request, seal: [{ name: "API_TOKEN", from: "access_token", for: "https://api.example" }] }, [{ field: "request body", command: OP.command }]);
  assert.deepEqual(offers(state.asked.at(-1)), ["once"]);
  await done();
});

test("an Always never outranks the organization or the person's own switch, and nothing pasted or keyed can be made standing", async () => {
  const { values, state, approve, standing, done } = await world({ answer: { approved: true, values: [null], keep: [false], scope: "always" } });
  await approve([OP]);
  assert.equal(state.asked.length, 1);

  for (const [name, rules, code] of [
    ["the site is blocked", [DENY_TERMINAL, rule("private_value_fill", "deny", "app.example")], "values_blocked"],
    ["the command is blocked", [DENY_TERMINAL, rule("private_value_command", "deny", "op *")], "value_command_blocked"],
  ]) {
    state.policy = { enabled: true, rules, scope: MEMBER };
    const refused = await approve([OP]);
    assert.deepEqual([refused.approved, refused.refused?.code], [false, code], name);
    assert.equal((await values.list()).secrets[0].uses[0].blocked, true, name);
  }
  assert.equal(state.asked.length, 1);

  state.policy = { enabled: true, rules: [DENY_TERMINAL, rule("private_value_fill", "ask")], scope: MEMBER };
  await approve([OP]);
  assert.equal(state.asked.length, 2, "an organization that asks every time gets its card, whatever was kept");
  assert.deepEqual(offers(state.asked[1]), ["once"]);
  assert.equal((await values.list()).organization.fills, "ask");

  state.policy = { enabled: false, rules: [], scope: MEMBER };
  assert.deepEqual(await approve([OP]), { approved: false, values: [], keep: [] }, "with the feature off nothing is used, kept or not");
  assert.equal((await standing.read(MEMBER)).places.length, 1, "and what was kept is not thrown away by a flag");

  state.policy = { enabled: true, rules: [DENY_TERMINAL], scope: MEMBER };
  assert.equal((await approve([OP])).scope, "always");
  assert.deepEqual(await values.setSwitch("commands", false), { ok: true });
  assert.deepEqual(await standing.read(MEMBER), empty);
  assert.equal(state.events.at(-1).kind, "always_revoked");
  assert.equal((await approve([OP])).refused?.code, "value_commands_off");
  await values.setSwitch("commands", true);

  // Asked for always where it cannot be: the use is approved once and nothing is kept.
  for (const fills of [[ASKED], [{ ...BW, needs: "BW_SESSION" }, { unlock: "BW_SESSION", program: BW.command[0], ask: "Bitwarden session key" }]]) {
    state.answer = { approved: true, values: fills.map(() => "made-up-pasted-value"), keep: fills.map(() => false), scope: "always" };
    assert.equal((await approve(fills)).approved, true);
    assert.deepEqual(offers(state.asked.at(-1)), ["once", "chat"]);
  }
  assert.deepEqual((await standing.read(MEMBER)).grants, []);
  await done();
});

test("a sign-in that changes while the card is open keeps nothing for either member", async () => {
  const { state, approve, standing, done } = await world({ answer: { approved: true, values: [null], keep: [false], scope: "always", remember: [true] } });
  state.onAsk = () => { state.policy = { enabled: true, rules: [DENY_TERMINAL], scope: OTHER_MEMBER }; };
  assert.equal((await approve([OP])).approved, true, "the card's yes still covers this one use");
  assert.deepEqual(await standing.read(MEMBER), empty);
  assert.deepEqual(await standing.read(OTHER_MEMBER), empty);
  assert.deepEqual(state.events, []);
  await done();
});

test("a remembered command is a named source across chats and grants nothing: its card is still shown", async () => {
  const { values, state, approve, standing, dir, done } = await world({ answer: { approved: true, values: [null, null], keep: [false, false], remember: [true, false] } });
  await approve([OP, BW]);
  assert.deepEqual((await standing.read(MEMBER)).commands, [], "the layered card never adds remembered commands");
  const entry = await standing.remember(MEMBER, { command: OP.command, label: `password · ${SITE}` });
  assert.deepEqual([entry.command, entry.label, entry.at], [OP.command, `password · ${SITE}`, 1_000]);
  assert.deepEqual(state.events, []);
  assert.deepEqual(await values.remembered(), [{ label: `password · ${SITE}`, command: OP.command }]);

  const later = await world({ folder: dir, answer: { approved: false, values: [], keep: [] } });
  assert.equal((await later.approve([OP], SITE, "a later chat")).approved, false, "remembered is not approved: the person said no on its card");
  assert.deepEqual(later.state.asked[0].fills, [{ ...OP, remembered: true }], "the card says the person asked to remember this exact command");
  await later.approve([{ ...OP, command: [...OP.command, "--reveal"] }]);
  assert.deepEqual(later.state.asked[1].fills, [{ ...OP, command: [...OP.command, "--reveal"] }], "a command that only looks like it is not marked");
  assert.deepEqual((await later.standing.read(MEMBER)).grants, []);

  const listed = (await values.list()).remembered;
  assert.deepEqual(listed, [{ id: entry.id, label: `password · ${SITE}`, command: OP.command.join(" "), at: 1_000, blocked: false }]);
  state.policy = { enabled: true, rules: [DENY_TERMINAL, rule("private_value_command", "deny", "op *")], scope: MEMBER };
  assert.equal((await values.list()).remembered[0].blocked, true);
  assert.deepEqual(await values.remembered(), [], "a command the organization blocks is not offered to the agent");
  assert.deepEqual(await values.remove("remembered", "not-an-entry"), { ok: false });
  assert.deepEqual(await values.remove("remembered", entry.id), { ok: true });
  assert.deepEqual(state.events.at(-1), { at: 0, kind: "command_forgotten", program: "op" });
  assert.deepEqual(await standing.read(MEMBER), empty);
  assert.deepEqual(await (await world({ folder: dir, scope: null })).values.remembered(), []);
  await done();
});

test("nothing kept on disk holds a value, and a file that was changed by hand is never a grant", async () => {
  const pasted = "made-up-pasted-value-7f3a";
  const { state, approve, standing, dir, done } = await world({ answer: { approved: true, values: [null], keep: [false], scope: "always", remember: [true] } });
  await approve([OP]);
  state.answer = { approved: true, values: [pasted], keep: [true], scope: "always", remember: [true] };
  await approve([ASKED]);
  const files = await readdir(path.join(dir, "standing"));
  assert.deepEqual(files, [`${privateValueAccountKey(MEMBER)}.json`]);
  const written = await readFile(path.join(dir, "standing", files[0]), "utf8");
  assert.doesNotMatch(written + await readFile(path.join(dir, "sources.json"), "utf8"), new RegExp(pasted));
  assert.deepEqual(Object.keys(JSON.parse(written)).sort(), ["askAnyway", "commands", "grants", "places", "version"]);

  for (const broken of ["{not json", JSON.stringify({ version: 2, commands: [], grants: [] }), JSON.stringify({ version: 1, commands: [], grants: [{ id: "x", key: "k", site: SITE, field: "password", command: OP.command, at: 0 }] }),
    JSON.stringify({ version: 1, commands: [], grants: [{ id: "00000000-0000-4000-8000-000000000000", key: "k", site: SITE, field: "password", command: "op read", at: 0 }] })]) {
    await writeFile(path.join(dir, "standing", files[0]), broken);
    await assert.rejects(standing.read(MEMBER));
    assert.equal(await standing.covers(MEMBER, ["k"]).catch(() => false), false);
    state.answer = { approved: false, values: [], keep: [] };
    const before = state.asked.length;
    assert.equal((await approve([OP])).approved, false);
    assert.equal(state.asked.length, before + 1, "the card is asked");
    assert.deepEqual(offers(state.asked.at(-1)), ["once", "chat"], "and offers nothing standing while the store cannot be read");
  }
  for (const scope of [null, {}, { ...MEMBER, memberId: "" }, { ...MEMBER, baseUrl: "https://user:secret@den.example" }, { ...MEMBER, baseUrl: "file:///den" }]) assert.equal(privateValueAccountKey(scope), null);
  await done();
});

test("the audit log is told how long each yes held and which program or site, never an argument, a path or a value", async () => {
  const { values, state, approve, use, done } = await world({ answer: { approved: true, values: [null], keep: [false], scope: "always" } });
  await approve([OP]);
  values.note("chat", { site: SITE, field: "password", source: "command", program: "op", result: "filled" });
  values.note("chat", { site: SITE, field: "password", source: "command", program: "op", result: "value_mismatch" });
  assert.deepEqual(state.records.map((record) => [record.result, record.approval]), [["filled", "always"], ["value_mismatch", "always"]]);
  assert.deepEqual(privateValueReport(state.records[0], "report-id-1"), { id: "report-id-1", at: "1970-01-01T00:00:00.000Z", site: SITE, field: "password", source: "command", program: "op", result: "filled", approval: "always", secret: "the value from op", decidedBy: { layer: "member", name: "You" }, automatic: false });

  const run = { kind: "run", command: ["/usr/local/bin/node", "deploy.mjs", "--token-file", "/Users/example/private/path", "--note", "two words"] };
  state.answer = { approved: true, values: [null], keep: [false] };
  await use(run, [{ field: "$DEPLOY_TOKEN", command: OP.command }]);
  // The use is noted with its command quoted for reading, as the program runner shows it.
  values.note("chat", { site: "run /usr/local/bin/node deploy.mjs --token-file /Users/example/private/path --note 'two words'", field: "$DEPLOY_TOKEN", source: "command", program: "op", result: "filled" });
  const reported = privateValueReport(state.records.at(-1), "report-id-2");
  assert.deepEqual([reported.site, reported.approval], ["run node", "once"]);
  assert.doesNotMatch(JSON.stringify(reported), /deploy\.mjs|private\/path|token-file|two words/);
  assert.equal(privateValueReportedTarget("POST https://api.example/v1/users/12345/keys"), "POST https://api.example");
  assert.equal(privateValueReportedTarget(SITE), SITE);

  const report = privateValueEventReport({ at: 0, kind: "always_granted", target: "run /usr/local/bin/node deploy.mjs --env staging", field: "$DEPLOY_TOKEN", program: "/opt/homebrew/bin/op" }, "report-id-3");
  assert.deepEqual(report, { id: "report-id-3", at: "1970-01-01T00:00:00.000Z", kind: "always_granted", target: "run node", field: "$DEPLOY_TOKEN", program: "op" });
  assert.deepEqual(privateValueEventReport({ at: 0, kind: "terminal_source_removed", program: "cat" }, "report-id-4"), { id: "report-id-4", at: "1970-01-01T00:00:00.000Z", kind: "terminal_source_removed", program: "cat" });
  await done();
});
