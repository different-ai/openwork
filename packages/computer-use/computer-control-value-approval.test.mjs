// Approval of fields filled with values the agent never sees: one card for every field of a call, each command
// shown whole and each pasted value taken from the card alone, and an "always" that covers exactly the same
// command into the same kind of field on the same site, never anything pasted.
import assert from "node:assert/strict";
import { test } from "node:test";

import { COMPUTER_PROTOCOL, createComputerControl } from "./computer-control.mjs";

const SITE = "https://app.example";
const PASSWORD = { field: "password", command: ["op", "read", "op://Private/Example/password"] };
const CODE = { field: "number", command: ["/opt/homebrew/bin/bw", "get", "totp", "example.com"] };
const ASKED = { field: "password", ask: "Example password" };
// A command that reads its session key from the environment, and the row that asks the person for that key.
const LOCKED = { field: "password", command: ["/opt/homebrew/bin/bw", "get", "password", "example.com"], needs: "BW_SESSION" };
const KEY = { unlock: "BW_SESSION", program: "/opt/homebrew/bin/bw", ask: "Bitwarden session key" };
const NO = { approved: false, values: [], keep: [] };
const yes = (values = [null], keep = values.map(() => false)) => ({ approved: true, values, keep });
/** A yes that holds for the chat: as the card was answered, and as a later use that raises no card reports it. */
const forChat = (values = [null]) => ({ ...yes(values), scope: "chat" });
const standing = (values = [null]) => ({ ...forChat(values), asked: false });

function broker() {
  /** @type {Array<{ sessionId: string, request: import("./computer-control.mjs").ComputerRequest | null }>} */
  const shown = [];
  const control = createComputerControl({
    adapters: [{ id: "local", label: "This computer", placement: "local", protocol: COMPUTER_PROTOCOL,
      readiness: async () => ({ readiness: "ready", detail: "" }), connect: async () => { throw new Error("No app is opened in this test."); } }],
    onRequest: (sessionId, request) => { shown.push({ sessionId, request }); },
  });
  /** Starts an approval and resolves with the card it raised, once it is on screen. */
  const ask = async (input) => {
    const before = shown.length;
    const answer = "fills" in input ? control.approveValues(input) : control.approveCredential(input);
    for (let turn = 0; turn < 50 && shown.length === before; turn++) await new Promise((resolve) => setImmediate(resolve));
    return { answer, request: shown.at(-1)?.request ?? null, raised: shown.length > before };
  };
  return { control, shown, ask };
}

const decision = (chat = true, always = true) => ({
  title: { secrets: ["DEPLOY_TOKEN"], action: "fill", place: "app.example", field: "password" },
  state: "First use in this chat.",
  offers: [
    { scope: "once", label: "Allow once", covers: "This use", available: true },
    { scope: "chat", label: "Allow for this chat", covers: "This site in this chat", available: chat },
    { scope: "always", label: "Always allow on app.example", covers: "This site across chats", available: always },
  ],
  suggested: chat ? "chat" : "once", trace: [{ layer: "chat", name: "This chat", text: "First use in this chat.", effect: "asks", decisive: true }],
  changedBy: "You can change this in Settings.",
});

test("a card with a host decision ignores an earlier exact grant without deleting it", async () => {
  const { control, ask } = broker();
  const input = { sessionId: "chat", use: { kind: "run", command: ["deploy"] }, fills: [{ field: "$DEPLOY_TOKEN", ask: "Deploy token", kept: true }] };
  const first = await ask(input);
  await control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id });
  assert.deepEqual(await first.answer, forChat());
  const before = control.listValueGrants();
  const limits = { decision: { ...decision(), title: { secrets: ["DEPLOY_TOKEN"], action: "run", place: "deploy" } } };
  for (const fills of [input.fills, [{ field: "$DEPLOY_TOKEN", ask: "Deploy token" }]]) {
    const card = await ask({ ...input, fills, limits });
    assert.equal(card.raised, true);
    await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: card.request.id });
    assert.deepEqual(await card.answer, NO);
  }
  assert.deepEqual(control.listValueGrants(), before);
});

test("a decision supplies the card's offers and only the host remembers a scoped answer", async () => {
  const { control, ask } = broker();
  for (const [choice, available, scope] of [["always", true, "chat"], ["always", false, null], ["always_everywhere", true, "always"], ["always_everywhere", false, null]]) {
    const offered = decision(choice === "always" ? available : true, available);
    const limits = { decision: offered, paste: false, keep: false, everywhere: true, remember: true };
    const card = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD], limits });
    assert.equal(card.request.standing, false);
    assert.deepEqual(card.request.credential, { decision: offered, site: SITE, fills: [PASSWORD], paste: false, keep: false });
    await control.answerRequest({ sessionId: "chat", answer: choice, id: card.request.id });
    assert.deepEqual(await card.answer, { ...yes(), ...(scope ? { scope } : {}) });
    assert.deepEqual(control.listValueGrants(), []);
  }
});

test("a scoped answer to a host decision returns what the person pasted and chose to keep", async () => {
  const { control, ask, shown } = broker();
  const card = await ask({ sessionId: "chat", site: SITE, fills: [ASKED], limits: { decision: decision(true, false) } });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: card.request.id }), /Paste the value first/);
  await control.answerRequest({ sessionId: "chat", answer: "always", id: card.request.id, values: ["pasted-example"], keep: [true] });
  assert.deepEqual(await card.answer, { ...yes(["pasted-example"], [true]), scope: "chat" });
  assert.equal(JSON.stringify(shown).includes("pasted-example"), false);
  assert.deepEqual(control.listValueGrants(), []);
});

test("a malformed decision is refused without showing any card", async () => {
  const { control, shown } = broker();
  const good = decision();
  for (const bad of [null, {}, { ...good, state: "x".repeat(401) }, { ...good, suggested: "sometimes" },
    { ...good, title: { ...good.title, action: "copy" } }, { ...good, title: { ...good.title, secrets: Array(7).fill("key") } },
    { ...good, offers: [...good.offers, good.offers[0]] }, { ...good, offers: [{ ...good.offers[0], available: "yes" }] },
    { ...good, notice: { tone: "ok", text: "Allowed" } }, { ...good, trace: Array(9).fill(good.trace[0]) },
    { ...good, trace: [{ ...good.trace[0], layer: "site" }] }, { ...good, trace: [{ ...good.trace[0], effect: "changes" }] },
    { ...good, trace: [{ ...good.trace[0], secret: "not a decision field" }] }]) {
    assert.deepEqual(await control.approveValues({ sessionId: "chat", site: SITE, fills: [PASSWORD], limits: { decision: bad } }), NO);
  }
  assert.deepEqual(shown, []);
});

test("the card lists every command with its field and the exact site, and may be made standing", async () => {
  const { control, ask } = broker();
  const { answer, request } = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD, CODE] });
  assert.equal(request?.reason, "credential");
  assert.equal(request?.standing, undefined);
  assert.deepEqual(request?.credential, { site: SITE, fills: [PASSWORD, CODE] });
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: request.id });
  assert.deepEqual(await answer, yes([null, null]));
});

test("declining answers no, and allowing once asks again the next time", async () => {
  const { control, ask } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: first.request.id });
  assert.deepEqual(await first.answer, NO);
  const second = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: second.request.id });
  assert.deepEqual(await second.answer, yes());
  const third = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(third.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: third.request.id });
  assert.deepEqual(await third.answer, NO);
});

test("always covers exactly the same command into the same kind of field on the same site, in this chat", async () => {
  const { control, ask } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD, CODE] });
  await control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id });
  assert.deepEqual(await first.answer, forChat([null, null]));
  // The same commands, together or one at a time, raise no card.
  for (const fills of [[PASSWORD, CODE], [CODE], [PASSWORD]]) {
    const again = await ask({ sessionId: "chat", site: SITE, fills });
    assert.deepEqual([again.raised, await again.answer], [false, standing(fills.map(() => null))]);
  }
  // Anything else about it does: another site, another field, another argument, another chat, or one new command.
  const others = [
    { sessionId: "chat", site: "https://other.example", fills: [PASSWORD] },
    { sessionId: "chat", site: SITE, fills: [{ ...PASSWORD, field: "text" }] },
    { sessionId: "chat", site: SITE, fills: [{ ...PASSWORD, command: [...PASSWORD.command, "--reveal"] }] },
    { sessionId: "chat", site: SITE, fills: [{ ...PASSWORD, command: ["op", "read", "op://Private/Other/password"] }] },
    { sessionId: "another chat", site: SITE, fills: [PASSWORD] },
    { sessionId: "chat", site: SITE, fills: [PASSWORD, { field: "text", command: ["pass", "show", "example"] }] },
    { sessionId: "chat", site: SITE, fills: [PASSWORD, ASKED] },
  ];
  for (const input of others) {
    const other = await ask(input);
    assert.equal(other.raised, true, JSON.stringify(input));
    assert.deepEqual(other.request.credential, { site: input.site, fills: input.fills });
    await control.answerRequest({ sessionId: input.sessionId, answer: "dismiss", id: other.request.id });
    assert.deepEqual(await other.answer, NO);
  }
});

test("a standing answer for commands and one for typed credentials never cover each other", async () => {
  const { control, ask } = broker();
  const typed = await ask({ sessionId: "chat", site: SITE });
  await control.answerRequest({ sessionId: "chat", answer: "always", id: typed.request.id });
  assert.equal(await typed.answer, true);
  const command = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(command.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "always", id: command.request.id });
  assert.deepEqual(await command.answer, forChat());
  const secret = await ask({ sessionId: "chat", site: SITE, secret: { label: "Billing sign-in", kind: "password", field: "password" } });
  assert.equal(secret.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: secret.request.id });
  assert.equal(await secret.answer, false);
});

test("fills that cannot be shown whole, or a site that is not an exact https origin, are refused without asking", async () => {
  const { control, shown } = broker();
  const refused = [
    null, "op read", [], {}, [null], [PASSWORD.command],
    [{ command: PASSWORD.command }],
    [{ field: "", command: PASSWORD.command }],
    [{ field: "x".repeat(81), command: PASSWORD.command }],
    [{ field: "password", command: "op read op://Private/Example/password" }],
    [{ field: "password", command: [] }],
    [{ field: "password", command: ["./op", "read"] }],
    [{ field: "password", command: ["op", "read\nmore"] }],
    [{ field: "password", command: ["op", 7] }],
    Array.from({ length: 7 }, () => PASSWORD),
    [{ field: "password" }],
    [{ field: "password", ask: "" }],
    [{ field: "password", ask: " Example password" }],
    [{ field: "password", ask: "x".repeat(81) }],
    [{ field: "password", ask: "Example‮password" }],
    [{ field: "password", ask: "Example\npassword" }],
    [{ field: "password", ask: 7 }],
    [{ ...PASSWORD, ask: "Example password" }],
    [{ ...PASSWORD, kept: true }],
    [{ ...ASKED, kept: false }],
    [{ ...ASKED, kept: "yes" }],
    // A key row comes after the fields, names a safe variable, and is read by exactly one listed program.
    [KEY],
    [KEY, LOCKED],
    [LOCKED],
    [LOCKED, KEY, KEY],
    [LOCKED, { ...KEY, program: "bw" }],
    [LOCKED, { ...KEY, unlock: "OTHER_KEY" }],
    [LOCKED, { ...KEY, unlock: "PATH" }],
    [{ ...LOCKED, needs: "PATH" }, { ...KEY, unlock: "PATH" }],
    [LOCKED, { ...KEY, ask: "" }],
    [LOCKED, { ...KEY, kept: false }],
    [LOCKED, { ...KEY, field: "password" }],
    [LOCKED, { ...KEY, command: LOCKED.command }],
    [{ ...ASKED, needs: "BW_SESSION" }, KEY],
    [PASSWORD, KEY],
  ];
  for (const fills of refused) assert.deepEqual(await control.approveValues({ sessionId: "chat", site: SITE, fills }), NO, JSON.stringify(fills));
  for (const site of ["http://app.example", `${SITE}/sign-in`, "app.example", "http://127.0.0.1:3000", undefined]) {
    assert.deepEqual(await control.approveValues({ sessionId: "chat", site, fills: [PASSWORD] }), NO, String(site));
  }
  for (const use of [{ kind: "run", command: ["./deploy"] }, { kind: "run", command: ["gh"], cwd: "/" }, { kind: "shell", command: ["gh"] },
    { kind: "request", method: "GET", url: "http://api.example/x", origin: "http://api.example" },
    { kind: "request", method: "GET", url: "https://api.example/x?token=1", origin: "https://api.example" },
    { kind: "request", method: "GET", url: "https://api.example/x", origin: "https://other.example" },
    { kind: "request", method: "TRACE", url: "https://api.example/x", origin: "https://api.example" }]) {
    assert.deepEqual(await control.approveValues({ sessionId: "chat", use, fills: [PASSWORD] }), NO, JSON.stringify(use));
  }
  assert.equal(shown.length, 0);
});

test("a value used outside a page shows the program or the request in place of a site, and Always covers exactly that use", async () => {
  const { control, ask } = broker();
  const run = { kind: "run", command: ["gh", "api", "user"] };
  const token = { field: "$GH_TOKEN", command: PASSWORD.command };
  const first = await ask({ sessionId: "chat", use: run, fills: [token] });
  assert.deepEqual(first.request.credential, { use: run, fills: [token] });
  await control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id });
  assert.deepEqual(await first.answer, forChat([null]));
  assert.deepEqual(await control.approveValues({ sessionId: "chat", use: run, fills: [token] }), standing([null]));
  const other = await ask({ sessionId: "chat", use: { kind: "run", command: ["gh", "api", "orgs"] }, fills: [token] });
  assert.equal(other.raised, true, "another command asks again");
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: other.request.id });
  // Arguments are compared one by one: two commands that read alike when joined are not the same command.
  const joined = await ask({ sessionId: "chat", use: { kind: "run", command: ["gh", "api user"] }, fills: [token] });
  assert.equal(joined.raised, true, "a command whose arguments only read alike asks again");
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: joined.request.id });
  const request = { kind: "request", method: "POST", url: "https://api.example/v1/login", origin: "https://api.example" };
  const sent = await ask({ sessionId: "chat", use: request, fills: [{ field: "header Authorization", ask: "Example token" }] });
  assert.deepEqual(sent.request.credential.use, request);
  assert.equal(sent.request.standing, false);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: sent.request.id });

  const sealing = { ...request, seal: [{ name: "API_TOKEN", from: "access_token", for: "https://api.example" }] };
  const sealed = await ask({ sessionId: "chat", use: sealing, fills: [{ field: "request body", command: PASSWORD.command }] });
  assert.deepEqual(sealed.request.credential.use, sealing);
  assert.equal(sealed.request.standing, false, "a request that keeps a value never offers Always");
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: sealed.request.id });
  for (const seal of [[{ name: "lower", from: "a", for: "https://api.example" }], [{ name: "A", from: "a", for: "http://api.example" }], [{ name: "A", from: "a" }]]) {
    assert.deepEqual(await control.approveValues({ sessionId: "chat", use: { ...request, seal }, fills: [{ field: "request body", command: PASSWORD.command }] }), NO, JSON.stringify(seal));
  }
});

test("a value kept for this chat can be made standing for exactly the command or the request it was approved for, and asks again once it has to be pasted", async () => {
  const { control, ask } = broker();
  const kept = { field: "$GEMINI_API_KEY", ask: "Gemini API key", kept: true };
  const probe = { kind: "run", command: ["/usr/local/bin/node", "probe-history.mjs"] };
  const first = await ask({ sessionId: "chat", use: probe, fills: [kept] });
  assert.equal(first.request.standing, undefined);
  await control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id });
  assert.deepEqual(await first.answer, forChat([null]));
  const reworded = { ...kept, ask: "Gemini API key (same as before)" };
  assert.deepEqual(await control.approveValues({ sessionId: "chat", use: probe, fills: [reworded] }), standing([null]), "the same command does not ask, however the value is worded");
  assert.deepEqual(control.listValueGrants().map(({ sessionId, site, field, command, kept: fromKept }) => [sessionId, site, field, command, fromKept]),
    [["chat", "run /usr/local/bin/node probe-history.mjs", "$GEMINI_API_KEY", undefined, true]]);
  for (const [why, input] of [
    ["another script of the same program", { sessionId: "chat", use: { kind: "run", command: ["/usr/local/bin/node", "probe-signature.mjs"] }, fills: [kept] }],
    ["the same program found another way", { sessionId: "chat", use: { kind: "run", command: ["node", "probe-history.mjs"] }, fills: [kept] }],
    ["one more argument", { sessionId: "chat", use: { kind: "run", command: [...probe.command, "--upload"] }, fills: [kept] }],
    ["another program", { sessionId: "chat", use: { kind: "run", command: ["python3", "probe.py"] }, fills: [kept] }],
    ["another variable", { sessionId: "chat", use: probe, fills: [{ ...kept, field: "$OTHER_KEY" }] }],
    ["another chat", { sessionId: "other", use: probe, fills: [kept] }],
    ["a key to paste beside it", { sessionId: "chat", use: probe, fills: [kept, { field: "$SECOND", ask: "Second key" }] }],
  ]) {
    const card = await ask(input);
    assert.equal(card.raised, true, why);
    await control.answerRequest({ sessionId: input.sessionId, answer: "dismiss", id: card.request.id });
  }
  const pastedAgain = await ask({ sessionId: "chat", use: probe, fills: [{ field: "$GEMINI_API_KEY", ask: "Gemini API key" }] });
  assert.equal(pastedAgain.request.standing, false);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: pastedAgain.request.id, values: ["pasted-again"], keep: [true] });
  await pastedAgain.answer;
  const after = await ask({ sessionId: "chat", use: probe, fills: [kept] });
  assert.equal(after.raised, true, "an Always ends when its value had to be pasted again");
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: after.request.id });

  const digest = "a".repeat(64);
  const request = { kind: "request", method: "GET", url: "https://api.example/v1/models", origin: "https://api.example", digest };
  const header = { field: "header Authorization", ask: "Example token", kept: true };
  const sent = await ask({ sessionId: "chat", use: request, fills: [header] });
  assert.deepEqual(sent.request.credential.use, request);
  await control.answerRequest({ sessionId: "chat", answer: "always", id: sent.request.id });
  await sent.answer;
  assert.deepEqual(await control.approveValues({ sessionId: "chat", use: request, fills: [header] }), standing([null]), "the same request does not ask");
  for (const [why, use] of [
    ["another request to the same site", { ...request, method: "POST", url: "https://api.example/v1/chat" }],
    ["the same address with another query, header or body", { ...request, digest: "b".repeat(64) }],
    ["another site", { ...request, url: "https://other.example/v1/models", origin: "https://other.example" }],
  ]) {
    const card = await ask({ sessionId: "chat", use, fills: [header] });
    assert.equal(card.raised, true, why);
    await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: card.request.id });
  }
  for (const bad of ["A".repeat(64), "a".repeat(63), 7]) {
    assert.deepEqual(await control.approveValues({ sessionId: "chat", use: { ...request, digest: bad }, fills: [header] }), NO, String(bad));
  }
  const everyTime = await ask({ sessionId: "chat", use: request, fills: [header], limits: { everyTime: true } });
  assert.equal(everyTime.raised, true, "an organization that asks every time still does");
  assert.equal(everyTime.request.standing, false);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: everyTime.request.id });
  const page = await ask({ sessionId: "chat", site: SITE, fills: [{ ...ASKED, kept: true }] });
  assert.equal(page.request.standing, false, "a kept value typed into a page still asks every time");
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: page.request.id });
});

test("the typed-credential question takes no fills: a card of commands is only ever raised as one", async () => {
  const { control, ask } = broker();
  const typed = await ask({ sessionId: "chat", site: SITE });
  assert.deepEqual(typed.request.credential, { site: SITE });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: typed.request.id, values: ["hunter2-pasted"] }), /takes no pasted value/);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: typed.request.id });
  assert.equal(await typed.answer, false);
});

test("the card carries only the field and source of what it was given", async () => {
  const { control, ask } = broker();
  const { answer, request } = await ask({ sessionId: "chat", site: SITE, fills: [{ ...PASSWORD, value: "never shown", env: { MADE_UP: "x" } }, { ...ASKED, value: "never shown" }] });
  assert.deepEqual(request.credential, { site: SITE, fills: [PASSWORD, ASKED] });
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: request.id });
  assert.deepEqual(await answer, NO);
});

test("a value the person is asked for comes back with their yes, from the card alone, and is never standing", async () => {
  const { control, ask, shown } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD, ASKED] });
  assert.equal(first.request.standing, false);
  assert.deepEqual(first.request.credential, { site: SITE, fills: [PASSWORD, ASKED] });
  // A yes without the value, a value that is too short, and an "always" are each refused: the card stays up.
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id }), /Paste the value first/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, "abc"] }), /4 to 4096/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, { toString: () => "hunter2-pasted" }] }), /4 to 4096/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: ["hunter2-pasted"] }), /request changed/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, "hunter2-pasted"], keep: [true] }), /request changed/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id, values: [null, "hunter2-pasted"] }), /used once/);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, "hunter2-pasted"], keep: [true, true] });
  // Keeping is for a value asked for by name: never for the command's field beside it.
  assert.deepEqual(await first.answer, yes([null, "hunter2-pasted"], [false, true]));
  // Nothing about the answer is in what was shown, and the same request asks again.
  assert.equal(JSON.stringify(shown).includes("hunter2-pasted"), false);
  const second = await ask({ sessionId: "chat", site: SITE, fills: [ASKED] });
  assert.equal(second.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: second.request.id, });
  assert.deepEqual(await second.answer, NO);
});

test("a value pasted in place of a command is used once: it cannot be made standing", async () => {
  const { control, ask } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(first.request.standing, undefined);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id, values: ["hunter2-pasted"] }), { message: "A pasted value is used once. Choose Fill." });
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: ["hunter2-pasted"], keep: [true] });
  assert.deepEqual(await first.answer, yes(["hunter2-pasted"], [false]));
  const second = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(second.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: second.request.id });
});

test("a value kept for this chat still asks, and needs nothing pasted", async () => {
  const { control, ask } = broker();
  const kept = { ...ASKED, kept: true };
  const first = await ask({ sessionId: "chat", site: SITE, fills: [kept] });
  assert.equal(first.request.standing, false);
  assert.deepEqual(first.request.credential, { site: SITE, fills: [kept] });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id }), /used once/);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id });
  assert.deepEqual(await first.answer, yes());
  const second = await ask({ sessionId: "chat", site: SITE, fills: [kept] });
  assert.equal(second.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: second.request.id, values: ["another-pasted"], keep: [false] });
  assert.deepEqual(await second.answer, yes(["another-pasted"]));
});

test("a declined or timed-out card returns nothing that was pasted", async () => {
  const { control, ask } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [ASKED] });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "dismiss", id: first.request.id, values: ["hunter2-pasted"] }), /takes no pasted value/);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: first.request.id });
  assert.deepEqual(await first.answer, NO);
});

test("a key a command needs is its own row, comes back with the yes from the card alone, and is never standing", async () => {
  const { control, ask, shown } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [{ ...LOCKED, value: "never shown" }, CODE, { ...KEY, value: "never shown", env: { MADE_UP: "x" } }] });
  assert.equal(first.request.standing, false);
  assert.deepEqual(first.request.credential, { site: SITE, fills: [LOCKED, CODE, KEY] });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id }), /Paste the value first/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, null, "abc"] }), /4 to 4096/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, null, "two\nlines"] }), /one line/);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id, values: [null, null, "made-up-session-key"] }), /used once/);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id, values: [null, null, "made-up-session-key"], keep: [true, true, true] });
  // Keeping is for the key: never for a command's field.
  assert.deepEqual(await first.answer, yes([null, null, "made-up-session-key"], [false, false, true]));
  assert.equal(JSON.stringify(shown).includes("made-up-session-key"), false);
});

test("a kept key still asks, and no key is needed once the field of every command that reads it was pasted instead", async () => {
  const { control, ask } = broker();
  const kept = { ...KEY, kept: true };
  const first = await ask({ sessionId: "chat", site: SITE, fills: [LOCKED, kept] });
  assert.equal(first.request.standing, false);
  assert.deepEqual(first.request.credential, { site: SITE, fills: [LOCKED, kept] });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id }), /used once/);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: first.request.id });
  assert.deepEqual(await first.answer, yes([null, null]));
  const again = await ask({ sessionId: "chat", site: SITE, fills: [LOCKED, kept] });
  assert.equal(again.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: again.request.id });

  const second = await ask({ sessionId: "chat", site: SITE, fills: [LOCKED, CODE, KEY] });
  // The other command reads no key, so pasting over the one that does leaves nothing to unlock.
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: second.request.id, values: ["hunter2-pasted", null, null] });
  assert.deepEqual(await second.answer, yes(["hunter2-pasted", null, null]));
  const third = await ask({ sessionId: "chat", site: SITE, fills: [LOCKED, { ...LOCKED, field: "text" }, KEY] });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: third.request.id, values: ["hunter2-pasted", null, null] }), /Paste the value first/);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: third.request.id });
});

test("limits narrow the card: asked every time offers no Always and ignores one given before, and nothing pasted or kept is taken", async () => {
  const { control, ask } = broker();
  const first = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  await control.answerRequest({ sessionId: "chat", answer: "always", id: first.request.id });
  await first.answer;
  const every = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD], limits: { everyTime: true } });
  assert.deepEqual([every.raised, every.request.standing], [true, false]);
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always", id: every.request.id }), { message: "Your organization asks you to approve each fill. Choose Fill." });
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: every.request.id });
  assert.deepEqual(await every.answer, yes());

  const noPaste = await ask({ sessionId: "other", site: SITE, fills: [PASSWORD], limits: { paste: false, keep: false } });
  assert.deepEqual(noPaste.request.credential, { site: SITE, fills: [PASSWORD], paste: false, keep: false });
  await assert.rejects(control.answerRequest({ sessionId: "other", answer: "allow", id: noPaste.request.id, values: ["hunter2-pasted"] }), /turned off/);
  await control.answerRequest({ sessionId: "other", answer: "allow", id: noPaste.request.id });
  assert.deepEqual(await noPaste.answer, yes());

  const noKeep = await ask({ sessionId: "other", site: SITE, fills: [ASKED], limits: { keep: false } });
  assert.deepEqual(noKeep.request.credential, { site: SITE, fills: [ASKED], keep: false });
  await control.answerRequest({ sessionId: "other", answer: "allow", id: noKeep.request.id, values: ["hunter2-pasted"], keep: [true] });
  assert.deepEqual(await noKeep.answer, yes(["hunter2-pasted"], [false]));
});

test("every Always is listed with its chat, site, field and command, and ends one at a time or all at once", async () => {
  const { control, ask } = broker();
  for (const [sessionId, fills] of [["chat", [PASSWORD, CODE]], ["other", [PASSWORD]]]) {
    const card = await ask({ sessionId, site: SITE, fills });
    await control.answerRequest({ sessionId, answer: "always", id: card.request.id });
    await card.answer;
  }
  const listed = control.listValueGrants();
  assert.deepEqual(listed.map(({ sessionId, site, field, command }) => [sessionId, site, field, command]),
    [["chat", SITE, "password", PASSWORD.command], ["chat", SITE, "number", CODE.command], ["other", SITE, "password", PASSWORD.command]]);
  assert.equal(new Set(listed.map((grant) => grant.id)).size, 3);
  assert.equal(control.removeValueGrant("not json"), false);
  assert.equal(control.removeValueGrant(JSON.stringify(["chat", "nothing"])), false);
  assert.equal(control.removeValueGrant(listed[0].id), true);
  assert.equal(control.removeValueGrant(listed[0].id), false);
  // The command whose Always ended asks again; the one beside it and the other chat's do not.
  assert.equal((await ask({ sessionId: "chat", site: SITE, fills: [CODE] })).raised, false);
  assert.equal((await ask({ sessionId: "other", site: SITE, fills: [PASSWORD] })).raised, false);
  const again = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(again.raised, true);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: again.request.id });
  assert.equal(control.removeValueGrant(), true);
  assert.deepEqual(control.listValueGrants(), []);
  const all = await ask({ sessionId: "other", site: SITE, fills: [PASSWORD] });
  assert.equal(all.raised, true);
  await control.answerRequest({ sessionId: "other", answer: "dismiss", id: all.request.id });
});

test("three answers to a card of commands: once, this chat, or always, which the host keeps and this broker never does", async () => {
  const { control, ask } = broker();
  const plain = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(plain.request.credential.everywhere, undefined, "always in every chat is offered only where the host can keep it");
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always_everywhere", id: plain.request.id }), /not available for this request/);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: plain.request.id });
  assert.deepEqual(await plain.answer, yes());

  const offered = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD], limits: { everywhere: true } });
  assert.equal(offered.request.credential.everywhere, true);
  await control.answerRequest({ sessionId: "chat", answer: "always_everywhere", id: offered.request.id });
  assert.deepEqual(await offered.answer, { ...yes(), scope: "always" });
  // The broker holds nothing for it: the next card is raised again unless the host answers from what it kept.
  const next = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD], limits: { everywhere: true } });
  assert.equal(next.raised, true);
  assert.deepEqual(control.listValueGrants(), []);
  await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: next.request.id });

  // Never with anything that lives in memory alone or that the organization asks about every time.
  for (const [why, input] of [
    ["a pasted value", { site: SITE, fills: [ASKED], limits: { everywhere: true } }],
    ["a value kept for the chat", { use: { kind: "run", command: ["node", "probe.mjs"] }, fills: [{ field: "$KEY", ask: "Key", kept: true }], limits: { everywhere: true } }],
    ["a key for a command", { site: SITE, fills: [LOCKED, KEY], limits: { everywhere: true } }],
    ["an organization that asks every time", { site: SITE, fills: [PASSWORD], limits: { everywhere: true, everyTime: true } }],
    ["a request that keeps a value", { use: { kind: "request", method: "POST", url: "https://api.example/token", origin: "https://api.example", seal: [{ name: "API_TOKEN", from: "access_token", for: "https://api.example" }] }, fills: [{ field: "request body", command: PASSWORD.command }], limits: { everywhere: true } }],
  ]) {
    const card = await ask({ sessionId: "chat", ...input });
    assert.equal(card.request.credential.everywhere, undefined, why);
    await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "always_everywhere", id: card.request.id }), /not available for this request/, why);
    await control.answerRequest({ sessionId: "chat", answer: "dismiss", id: card.request.id });
  }
});

test("a command is remembered only when the person ticks it, only where the host offers it, and never for a row they pasted over", async () => {
  const { control, ask } = broker();
  const remembered = { ...PASSWORD, remembered: true };
  const card = await ask({ sessionId: "chat", site: SITE, fills: [remembered, CODE, ASKED], limits: { remember: true } });
  assert.deepEqual(card.request.credential, { site: SITE, fills: [remembered, CODE, ASKED], remember: true });
  await assert.rejects(control.answerRequest({ sessionId: "chat", answer: "allow", id: card.request.id, values: [null, null, "pasted-number"], remember: [true] }), /request changed/);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: card.request.id, values: [null, "pasted-over-code", "pasted-number"], remember: [true, true, true] });
  assert.deepEqual(await card.answer, { ...yes([null, "pasted-over-code", "pasted-number"]), remember: [true, false, false] });

  const quiet = await ask({ sessionId: "chat", site: SITE, fills: [PASSWORD] });
  assert.equal(quiet.request.credential.remember, undefined);
  await control.answerRequest({ sessionId: "chat", answer: "allow", id: quiet.request.id, remember: [true] });
  assert.deepEqual(await quiet.answer, yes(), "a tick the card never offered is not taken");

  const both = await ask({ sessionId: "chat", site: SITE, fills: [CODE], limits: { remember: true, everywhere: true } });
  await control.answerRequest({ sessionId: "chat", answer: "always", id: both.request.id, remember: [true] });
  assert.deepEqual(await both.answer, { ...forChat(), remember: [true] }, "remembering a command and Always are two separate answers");
  for (const fills of [[{ ...ASKED, remembered: true }], [{ ...PASSWORD, remembered: false }], [LOCKED, { ...KEY, remembered: true }]]) {
    const refused = await ask({ sessionId: "other", site: SITE, fills });
    if (refused.raised) await control.answerRequest({ sessionId: "other", answer: "dismiss", id: refused.request.id });
    if (fills.length === 1) assert.equal(refused.raised, false, JSON.stringify(fills));
  }
});
