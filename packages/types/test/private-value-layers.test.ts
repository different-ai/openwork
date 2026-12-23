import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PRIVATE_VALUE_DIALS, PRIVATE_VALUE_SCOPES, normalizePrivateValueRules, privateValueGrantPlaces, privateValueGrantsFor,
  privateValueHandsOffBound, privateValueHiddenCharacters, privateValueLayersSchema, privateValueLegacyRules,
  privateValueMemberDialBound, privateValueOrgBound, privateValuePlaceName, privateValuePlacePatternError,
  privateValueRuleSchema, privateValueRulesSchema, privateValueSecretPatternError, privateValueUseQuestion, resolvePrivateValueUse,
  type PrivateValueDial, type PrivateValueLayers, type PrivateValuePlace, type PrivateValueRule, type PrivateValueSecretRef, type PrivateValueUseRef,
} from "../src/den/private-value-layers.ts";
import { decideAgentPermission } from "../src/den/agent-permissions.ts";
import { normalizeDesktopConfig } from "../src/den/desktop-policies.ts";
import { PRIVATE_VALUE_EVENT_KINDS, privateValueEventReportSchema, privateValueFillReportSchema } from "../src/den/private-value-fills.ts";

const secret: PrivateValueSecretRef = { key: 'command:["op","read","op://Finance/deploy"]', name: "DEPLOY_TOKEN", source: { kind: "command", command: ["/opt/homebrew/bin/op", "read", "op://Finance/deploy"] } };
const pasted: PrivateValueSecretRef = { key: "pasted:STRIPE_TEST", name: "STRIPE_TEST", source: { kind: "pasted" } };
const program = (command = ["/w1/deploy.sh"], workspace = "/w1"): PrivateValuePlace => ({ kind: "program", command, workspace });
const request = (host = "a.example.com"): PrivateValuePlace => ({ kind: "request", method: "GET", url: `https://${host}/status` });
const page = (host = "a.example.com"): PrivateValuePlace => ({ kind: "page", url: `https://${host}/signin`, field: "password" });
const use = (place = program(), secrets = [secret]): PrivateValueUseRef => ({ secrets, place });
const rule = (dial: PrivateValueDial, props: Partial<PrivateValueRule> = {}): PrivateValueRule => ({ id: dial, dial, place: "*", secret: "*", ...props });
const layers = (everyone: PrivateValueRule[] = [], teams: PrivateValueLayers["teams"] = []): PrivateValueLayers => ({ version: 1, organization: "Acme", everyone, teams });
const team = (rules: PrivateValueRule[], name = "Engineering") => ({ name, rules });
const member = { dial: "remember" as const, askAnyway: [], grants: [] };
const chat = { id: "c1", handsOff: false, grants: [] };
const defaults = { layers: null, use: use(), member, chat };
const resolve = (options: Partial<Parameters<typeof resolvePrivateValueUse>[0]> = {}) => resolvePrivateValueUse({ ...defaults, ...options });
const policy = (everyone: PrivateValueRule[], teams: PrivateValueLayers["teams"] = [], target = use()) => privateValueOrgBound({ layers: layers(everyone, teams), use: target });

for (const policy of [null, layers()]) {
  test(`members decide without rules (${policy ? "empty policy" : "no policy sent"})`, () => {
    const result = resolve({ layers: policy });
    assert.equal(privateValueOrgBound({ layers: policy, use: use() }).dial, "member_always");
    assert.equal(result.result, "ask");
    assert.equal(result.ceiling, "always");
    assert.equal(result.suggested, "always");
    assert.deepEqual(result.offers.map((o) => o.scope), PRIVATE_VALUE_SCOPES);
    assert.ok(result.offers.every((o) => o.available));
    assert.deepEqual(result.trace.map((step) => step.layer.layer), ["organization", "team", "member", "chat"]);
    assert.deepEqual(result.trace.filter((s) => s.decisive).map((s) => s.layer.name), ["This chat"]);
  });
}

test("the last match at each layer wins and the strictest matching team replaces Everyone", () => {
  const org = [rule("blocked"), rule("member_chat", { place: "programs" }), rule("pre_approved", { place: "sites" })];
  const engineering = team([rule("blocked"), rule("pre_approved"), rule("member_always", { place: "sites" })]);
  const finance = team([rule("ask_every_time")], "Finance");
  assert.equal(policy(org).dial, "member_chat");
  assert.equal(policy(org, [engineering]).dial, "pre_approved");
  for (const teams of [[engineering, finance], [finance, engineering]]) {
    assert.deepEqual(policy(org, teams).by, { layer: "team", name: "Finance" });
    assert.equal(policy(org, teams).dial, "ask_every_time");
  }
});

test("a locked organization floor admits stricter but not looser teams", () => {
  const everyone = [rule("member_chat", { locked: true })];
  for (const dial of PRIVATE_VALUE_DIALS) {
    const bound = policy(everyone, [team([rule(dial)])]);
    assert.equal(bound.dial, ["ask_every_time", "blocked"].includes(dial) ? dial : "member_chat");
    if (bound.dial === "member_chat") assert.deepEqual(bound.by, { layer: "organization", name: "Everyone at Acme" });
  }
  const pre = resolve({ layers: layers([rule("pre_approved", { locked: true })], [team([rule("pre_approved")])]), member: { ...member, askAnyway: [secret.key] } });
  assert.equal(pre.result, "auto");
  assert.equal(pre.by.layer, "organization");
});

test("bounds are resolved independently per secret before selecting the strictest", () => {
  const org = [rule("blocked", { secret: "pasted", locked: true }), rule("pre_approved", { secret: "DEPLOY_*" })];
  const teams = [team([rule("pre_approved")])];
  for (const secrets of [[secret, pasted], [pasted, secret]]) {
    const result = resolve({ layers: layers(org, teams), use: use(program(), secrets) });
    assert.equal(result.result, "blocked");
    assert.equal(result.lock, "Blocked by Everyone at Acme.");
    assert.ok(result.offers.every((o) => !o.available && o.lockedBy?.name === "Everyone at Acme" && o.lockedReason === result.lock));
  }
});

test("an unlocked pre-approval respects ask-anyway, and a lock on one secret cannot silence another", () => {
  const ask = { ...member, askAnyway: [secret.key] };
  const org = [rule("pre_approved", { secret: "pasted", locked: true }), rule("pre_approved", { secret: "DEPLOY_*" })];
  for (const secrets of [[secret], [secret, pasted], [pasted, secret]]) {
    const res = resolve({ layers: layers(org), use: use(program(), secrets), member: ask });
    assert.equal(res.summary, "You chose to be asked.");
    assert.equal(res.by.layer, "member");
  }
  const res = resolve({ layers: layers([], [team([rule("pre_approved", { locked: true })])]), member: ask });
  assert.equal(res.result, "auto");
  assert.equal(res.by.name, "Engineering");
  assert.match(res.lock ?? "", /Engineering/);
  assert.equal(res.trace.find((s) => s.decisive)?.locked, true);
});

test("approval ceilings and the member dial select the longest available choice at or below the preference", () => {
  for (const [dial, ceiling] of [["ask_every_time", "once"], ["member_chat", "chat"], ["member_always", "always"], ["pre_approved", "always"]] as const) {
    const res = resolve({ layers: layers([], [team([rule(dial)])]) });
    assert.equal(res.ceiling, ceiling);
    assert.equal(res.suggested, ceiling);
    for (const offer of res.offers.filter((o) => !o.available)) {
      assert.equal(offer.lockedBy?.name, "Engineering");
      assert.equal(offer.lockedReason, res.lock);
    }
    const shorter = resolve({ layers: layers([rule(dial)]), member: { ...member, dial: "every_time" } });
    assert.equal(shorter.suggested, "once");
  }
});

test("legacy asks and blocks are named, locked bounds and never loosen a stricter route", () => {
  for (const source of ["Everyone", "Finance"]) {
    const legacy = { effect: "ask" as const, source };
    const full = layers([rule("pre_approved")]);
    const res = resolve({ layers: full, legacy, chat: { ...chat, handsOff: true } });
    const who = source === "Everyone" ? "Everyone at Acme" : "Finance";
    assert.equal(res.result, "ask");
    assert.equal(res.by.name, who);
    assert.equal(res.lock, `${who} asks you every time.`);
    assert.deepEqual(res.offers.filter((o) => o.available).map((o) => o.scope), ["once"]);
    assert.equal(res.trace.find((s) => s.decisive)?.locked, true);
    assert.equal(resolve({ layers: layers([rule("blocked")]), legacy }).result, "blocked");
    assert.equal(resolve({ legacy: { effect: "deny", source } }).result, "blocked");
  }
});

test("hands-off only supplies a program approval within the effective ceiling", () => {
  const hands = { ...chat, handsOff: true };
  for (const dial of PRIVATE_VALUE_DIALS) {
    const res = resolve({ layers: layers([rule(dial)]), chat: hands });
    assert.equal(res.result, dial === "blocked" ? "blocked" : dial === "ask_every_time" ? "ask" : "auto");
    if (dial === "member_always" || dial === "member_chat") assert.equal(res.summary, "Allowed by hands-off mode in this chat.");
  }
  assert.equal(resolve({ chat: hands, member: { ...member, askAnyway: [secret.key] } }).result, "ask");
  for (const place of [request(), page(), program(["deploy", "--endpoint=https://a.example.com/path"])]) {
    assert.equal(resolve({ chat: hands, use: use(place) }).summary, "New website (a.example.com) still asks.");
  }
});

test("a transport with no readable host is once-only, even in hands-off mode or when pre-approved", () => {
  for (const transport of ["curl", "wget", "http", "https", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "netcat", "telnet", "ftp", "CURL.EXE"]) {
    const target = use(program([`/bin/${transport}`, "example.com"]));
    assert.deepEqual(privateValueGrantPlaces(target.place), { places: ["programs"], unknownSite: true });
    const res = resolve({ use: target, chat: { ...chat, handsOff: true }, layers: layers([rule("pre_approved")]) });
    assert.equal(res.result, "ask");
    assert.equal(res.ceiling, "once");
    assert.equal(res.offers[1]?.lockedReason, "OpenWork cannot tell which website this command reaches.");
    assert.deepEqual(privateValueGrantsFor(target, "chat", "c1"), []);
  }
});

test("every distinct host in program arguments is a separate destination", () => {
  const place = program(["curl", "--url=https://A.example.com:8443/path?next=https://b.example.com/", "http://a.example.com"]);
  assert.deepEqual(privateValueGrantPlaces(place), { places: ["programs", "site:a.example.com", "site:b.example.com"], unknownSite: false });
  const target = use(place, [secret, pasted]);
  const grants = privateValueGrantsFor(target, "chat", "c1");
  assert.equal(grants.length, 6);
  assert.ok(grants.every((g) => g.scope === "chat" && g.chat === "c1" && g.id === `chat:${g.secret}:${g.place}`));
  assert.deepEqual(privateValueGrantsFor(target, "once", "c1"), []);
  assert.deepEqual(privateValueGrantsFor(target, "chat", "c1"), grants);
  assert.equal(resolve({ use: target, chat: { ...chat, grants } }).result, "auto");
  for (const grant of grants) {
    const partial = grants.filter((g) => g !== grant);
    const res = resolve({ use: target, chat: { ...chat, grants: partial } });
    assert.equal(res.result, "ask");
    if (grant.place.startsWith("site:")) assert.equal(res.summary, `New website (${grant.place.slice(5)}) still asks.`);
  }
});

test("per-site grants may be combined with hands-off or a scoped program grant, never substituted for a different host", () => {
  const target = use(program(["deploy", "https://a.example.com/check"]));
  const site = privateValueGrantsFor(use(request()), "chat", "c1");
  assert.equal(resolve({ use: target, chat: { ...chat, grants: site, handsOff: true } }).result, "auto");
  assert.equal(resolve({ use: use(page()), chat: { ...chat, grants: site } }).result, "auto");
  assert.equal(resolve({ use: use(page("b.example.com")), chat: { ...chat, grants: site } }).result, "ask");
  const programs = privateValueGrantsFor(use(), "always", "c1");
  const mixed = resolve({ use: target, member: { ...member, grants: programs }, chat: { ...chat, grants: site } });
  assert.equal(mixed.result, "auto");
  assert.equal(mixed.grant?.id, site[0]?.id);
  assert.equal(resolve({ use: use(request()), member: { ...member, grants: programs } }).result, "ask");
  assert.equal(resolve({ use: target, member: { ...member, grants: programs } }).summary, "New website (a.example.com) still asks.");
  assert.equal(resolve({ use: target, layers: layers([rule("pre_approved", { place: "programs" })]) }).result, "ask");
});

test("chat and standing grants stay within chat, workspace, ceiling and secret identity", () => {
  const inChat = privateValueGrantsFor(use(), "chat", "c1");
  assert.equal(resolve({ chat: { ...chat, grants: inChat } }).by.layer, "chat");
  assert.equal(resolve({ chat: { ...chat, grants: inChat, id: "c2" } }).result, "ask");
  assert.equal(resolve({ chat: { ...chat, grants: inChat.map(({ chat, ...rest }) => rest) } }).result, "ask");
  const grants = privateValueGrantsFor(use(), "always", "c1");
  assert.equal(resolve({ member: { ...member, grants } }).summary, "Always allowed by you.");
  assert.equal(resolve({ member: { ...member, grants }, use: use(program(["deploy.sh"], "/w2")) }).result, "ask");
  assert.equal(resolve({ member: { ...member, grants }, use: use(program(), [pasted]) }).result, "ask");
  assert.equal(resolve({ member: { ...member, grants }, layers: layers([rule("member_chat")]) }).result, "ask");
  assert.equal(resolve({ member: { ...member, grants }, limits: { chatOnly: "No verified account." } }).result, "ask");
  assert.equal(resolve({ member: { ...member, grants, askAnyway: [secret.key] } }).by.layer, "member");
  const wildcard = grants.map((g) => ({ ...g, secret: "*" }));
  assert.equal(resolve({ member: { ...member, grants: wildcard }, use: use(program(), [secret, pasted]) }).result, "auto");
});

test("technical limits cannot be bypassed by any grant, admin pre-approval or hands-off", () => {
  const onceOnly = "Requests with hidden characters can only be allowed once.";
  for (const dial of PRIVATE_VALUE_DIALS.filter((dial) => dial !== "blocked")) {
    const res = resolve({ layers: layers([rule(dial)]), limits: { onceOnly, chatOnly: "No verified account." }, chat: { ...chat, grants: privateValueGrantsFor(use(), "chat", "c1"), handsOff: true } });
    assert.equal(res.result, "ask");
    assert.equal(res.ceiling, "once");
    assert.equal(res.suggested, "once");
    assert.equal(res.notice?.tone, "warning");
    assert.equal(res.offers[0]?.available, true);
    assert.ok(res.offers.slice(1).every((o) => !o.available && !o.lockedBy && o.lockedReason === onceOnly));
  }
  const chatOnly = "No verified account.";
  const res = resolve({ limits: { chatOnly } });
  assert.equal(res.ceiling, "chat");
  assert.equal(res.suggested, "chat");
  assert.deepEqual(res.offers.map((o) => o.available), [true, true, false]);
  assert.equal(res.offers[2]?.lockedReason, chatOnly);
  assert.equal(res.offers[2]?.lockedBy, undefined);
});

test("generic settings bounds use only rules for every secret and programs", () => {
  const specific = [rule("blocked", { place: "site:a.example.com" }), rule("blocked", { secret: "source:op" }), rule("blocked", { place: "program:deploy *" })];
  assert.deepEqual(privateValueHandsOffBound({ layers: layers(specific) }), { available: true });
  assert.deepEqual(privateValueMemberDialBound({ layers: layers(specific) }), { max: "remember" });
  for (const [dial, max, available] of [["blocked", "every_time", false], ["ask_every_time", "every_time", false], ["member_chat", "per_chat", true], ["pre_approved", "remember", true]] as const) {
    const input = { layers: layers(specific, [team([rule(dial, { place: "program:*" })])]) };
    assert.equal(privateValueHandsOffBound(input).available, available);
    const bound = privateValueMemberDialBound(input);
    assert.equal(bound.max, max);
    if (max !== "remember") assert.equal(bound.lockedBy?.name, "Engineering");
  }
  const old = { layers: null, legacy: { effect: "ask" as const, source: "Finance" } };
  assert.deepEqual(privateValueHandsOffBound(old), { available: false, lockedBy: { layer: "team", name: "Finance" }, reason: "Finance asks you every time." });
});

test("source, name, command line and destination patterns are case-insensitive star globs", () => {
  const matches = (secret: string, place: string, target: PrivateValueUseRef) => policy([rule("blocked", { secret, place })], [], target).dial === "blocked";
  for (const source of ["source:OP", "source:o*", "DEPLOY_*", "op READ op://finance/*", "/OPT/homebrew/bin/op READ *"]) {
    for (const place of ["programs", "program:DEPLOY.sh", "program:/w1/DEPLOY.*"]) assert.ok(matches(source, place, use()), `${source} → ${place}`);
  }
  assert.equal(matches("pasted", "*", use()), false);
  assert.ok(matches("pasted", "*", use(program(), [pasted])));
  assert.ok(matches("pasted", "*", use(program(), [{ ...pasted, source: { kind: "kept" } }])));
  assert.ok(matches("STRIPE_*", "sites", use(page(), [pasted])));
  assert.equal(matches("DEPLOY_?OKEN", "*", use()), false);
  assert.equal(matches("*a".repeat(95) + "Z", "programs", use(program(), [{ ...secret, name: "a".repeat(16000) }])), false);
  for (const destination of [request(), page()]) {
    for (const place of ["sites", "site:*.EXAMPLE.com", `${destination.kind}s`, `${destination.kind}:a.e*e.com`]) assert.ok(matches("*", place, use(destination)));
    const otherKind = destination.kind === "request" ? "page" : "request";
    assert.equal(matches("*", `${otherKind}:*.example.com`, use(destination)), false);
    assert.equal(matches("*", `${otherKind}s`, use(destination)), false);
  }
});

test("legacy conversion covers every place pattern and ignores secret-specific limits", () => {
  for (const [place, action, resource] of [
    ["programs", "private_value_run", "*"], ["program:deploy *", "private_value_run", "deploy *"],
    ["sites", "private_value_fill", "*"], ["requests", "private_value_fill", "*"], ["pages", "private_value_fill", "*"],
    ["site:example.com", "private_value_fill", "example.com"], ["request:*.example.com", "private_value_fill", "*.example.com"],
    ["page:a.example.com", "private_value_fill", "a.example.com"], ["site:a.*.com", "private_value_fill", "*"], ["page:*.a*.com", "private_value_fill", "*"],
  ] as const) {
    for (const [dial, effect] of [["blocked", "deny"], ["ask_every_time", "ask"], ["member_chat", "ask"]] as const) {
      const entries = privateValueLegacyRules(layers([], [team([rule(dial, { secret: "DEPLOY_*", place })])]));
      assert.ok(entries.some((e) => e.resource === resource && e.action === action && e.effect === effect && e.source === "Engineering"), place);
      assert.ok(entries.every((e) => e.effect === effect && e.action === action));
    }
  }
  assert.deepEqual(privateValueLegacyRules(layers([rule("member_always"), rule("pre_approved")])), []);
  assert.deepEqual(privateValueLegacyRules(layers([rule("blocked", { secret: "pasted" })])), [
    { action: "private_value_fill", effect: "deny", resource: "*", source: "Everyone" },
    { action: "private_value_run", effect: "deny", resource: "*", source: "Everyone" },
  ]);
});

test("legacy denial wins over a looser team's ask, including on a differently capitalized command", () => {
  const entries = privateValueLegacyRules(layers([rule("blocked", { place: "program:deploy*" })], [team([rule("ask_every_time")])]));
  for (const resource of ["DEPLOY.SH", "deploy.sh"]) assert.equal(decideAgentPermission(entries, "private_value_run", [resource]).effect, "deny");
  const secret = "op read op://Finance/*";
  const commands = privateValueLegacyRules(layers([rule("blocked", { secret })]));
  assert.ok(commands.every((r) => r.action === "private_value_command" || r.action === "private_value_paste"));
  assert.equal(decideAgentPermission(commands, "private_value_paste", ["*"]).effect, "deny");
  assert.ok(commands.some((r) => r.resource === secret));
  assert.equal(decideAgentPermission(commands, "private_value_command", ["OP read op://finance/deploy"]).effect, "deny");
});

test("strict wire schemas and lenient stored rules handle malformed values distinctly", () => {
  const good = rule("member_chat", { id: "A-rule_1", place: "request:a*.example.com", note: "Only in one chat." });
  assert.equal(privateValueRuleSchema.safeParse(good).success, true);
  for (const secret of ["", " ", "source:", "source:/bin/op", "DEPLOY\nTOKEN", "A".repeat(301), "DEPLOY\u202eTOKEN"]) {
    assert.ok(privateValueSecretPatternError(secret));
    assert.equal(privateValueRuleSchema.safeParse({ ...good, secret }).success, false);
  }
  for (const place of ["", " ", "site", "program:", "site:https://example.com", "site:a.example.com/path", "request:", "extension:foo", "page:foo..com", "program:go\n*"]) {
    assert.ok(privateValuePlacePatternError(place), place);
    assert.equal(privateValueRuleSchema.safeParse({ ...good, place }).success, false);
  }
  for (const data of [{ ...good, extra: true }, { ...good, id: "?" }, { ...good, note: "A".repeat(201) }, { ...good, locked: "yes" }]) assert.equal(privateValueRuleSchema.safeParse(data).success, false);
  assert.equal(privateValueRulesSchema.safeParse([good, good]).success, false);
  const many = Array.from({ length: 51 }, (_, i) => ({ ...good, id: `r${i}` }));
  assert.equal(privateValueRulesSchema.safeParse(many.slice(1)).success, true);
  assert.equal(privateValueRulesSchema.safeParse(many).success, false);
  assert.deepEqual(normalizePrivateValueRules([null, good, { ...good, dial: "blocked" }, "bad", { ...good, id: "second" }]), [good, { ...good, id: "second" }]);
  assert.equal(normalizePrivateValueRules(many).length, 50);
  assert.deepEqual(normalizePrivateValueRules({}), []);
  const valid = layers([good], [team([good])]);
  assert.ok(privateValueLayersSchema.safeParse(valid).success);
  for (const data of [{ ...valid, version: 2 }, { ...valid, extra: 1 }, { ...valid, organization: "" }, { ...valid, teams: [{ ...team([]), extra: true }] }, { ...valid, teams: Array.from({ length: 101 }, () => team([])) }]) {
    assert.equal(privateValueLayersSchema.safeParse(data).success, false);
  }
});

test("place names, questions and offers identify the secret and host without a URL path or command arguments", () => {
  assert.equal(privateValueUseQuestion(use(program(["/w1/deploy.sh", "staging"]))), "Use DEPLOY_TOKEN to run deploy.sh?");
  assert.equal(privateValueUseQuestion(use(request())), "Use DEPLOY_TOKEN to send a request to a.example.com?");
  assert.equal(privateValueUseQuestion(use(page())), "Use DEPLOY_TOKEN to fill the password field on a.example.com?");
  assert.equal(privateValuePlaceName(request("a.example.com:8443")), "a.example.com");
  assert.deepEqual(resolve().offers.map((o) => o.label), ["Allow once", "Allow for this chat", "Always allow in this workspace"]);
  assert.equal(resolve({ use: use(page()) }).offers[2]?.label, "Always allow on a.example.com");
  assert.equal(resolve({ use: use(page()) }).offers[1]?.covers, "DEPLOY_TOKEN on a.example.com in this chat. Other websites still ask.");
});

test("invisible characters count once per code point with no shared regex state", () => {
  const text = "x\u0000\u000b\u007f\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200f\u2028\u202e\u2060\u206f\u3164\ufe00\ufe0f\ufeff\uffa0\ufff9\ufffb\u{e0000}\u{e007f}y";
  assert.equal(privateValueHiddenCharacters(text), 24);
  assert.equal(privateValueHiddenCharacters("\n\t\r abc 123"), 0);
  assert.equal(privateValueHiddenCharacters(text), 24);
});

test("shown text containing hidden characters cannot auto-approve even without a caller-supplied cap", () => {
  for (const target of [use(program(["deploy.sh", "arg\u200b"])), use(request(), [{ ...secret, name: "DEPLOY\u200b_TOKEN" }]), use({ kind: "page", field: "password", url: "https://a.example.com/\u202e" })]) {
    const res = resolve({ use: target, layers: layers([rule("pre_approved", { locked: true })]), chat: { ...chat, handsOff: true } });
    assert.equal(res.result, "ask");
    assert.equal(res.ceiling, "once");
    assert.equal(res.notice?.tone, "warning");
    assert.deepEqual(privateValueGrantsFor(target, "always", "c1"), []);
  }
});

test("desktop config preserves even an invalid layers value for strict enforcement downstream", () => {
  for (const raw of [null, "invalid", { version: 99 }, layers()]) assert.deepEqual(normalizeDesktopConfig({ privateValueLayers: raw }).privateValueLayers, raw);
  assert.equal(Object.hasOwn(normalizeDesktopConfig({}), "privateValueLayers"), false);
});

test("audit schemas accept old reports plus new decisions and their bounded metadata", () => {
  const base = { id: "event-id", at: "2026-01-01T00:00:00Z" };
  const fill = { ...base, site: "https://example.com", field: "password", source: "command", result: "filled" };
  assert.ok(privateValueFillReportSchema.safeParse(fill).success);
  assert.ok(privateValueFillReportSchema.safeParse({ ...fill, secret: "DEPLOY_TOKEN", decidedBy: { layer: "team", name: "Finance" }, automatic: true, approval: "always" }).success);
  for (const extra of [{ secret: "" }, { secret: "x".repeat(201) }, { automatic: 1 }, { decidedBy: { layer: "workspace", name: "W" } }]) assert.equal(privateValueFillReportSchema.safeParse({ ...fill, ...extra }).success, false);
  for (const kind of PRIVATE_VALUE_EVENT_KINDS) assert.ok(privateValueEventReportSchema.safeParse({ ...base, kind, setting: "remember", secret: "DEPLOY_TOKEN" }).success);
  assert.equal(privateValueEventReportSchema.safeParse({ ...base, kind: "ask_setting_changed", setting: "x".repeat(41) }).success, false);
});

test("a team that sets no rule keeps Everyone's bound, so one looser team cannot loosen a member of two teams", () => {
  const everyone = [rule("member_chat")];
  const engineering = team([rule("pre_approved")]);
  const support = team([], "Support");
  assert.equal(policy(everyone, [engineering]).dial, "pre_approved");
  for (const teams of [[engineering, support], [support, engineering]]) {
    assert.equal(policy(everyone, teams).dial, "member_chat");
    assert.deepEqual(policy(everyone, teams).by, { layer: "organization", name: "Everyone at Acme" });
  }
});

test("allowing without asking covers a website only when the rule names that website", () => {
  for (const place of ["*", "sites", "requests", "site:*", "request:*.*", "site:*.com*"]) {
    const blanket = resolve({ use: use(request("new.example.com")), layers: layers([rule("pre_approved", { place })]) });
    assert.equal(blanket.result, "ask", place);
    assert.equal(blanket.ceiling, "always");
  }
  const named = resolve({ use: use(request("api.example.com")), layers: layers([rule("pre_approved", { place: "site:api.example.com" })]) });
  assert.equal(named.result, "auto");
  assert.deepEqual(named.by, { layer: "organization", name: "Everyone at Acme" });
  assert.equal(resolve({ use: use(page("other.example.com")), layers: layers([rule("pre_approved", { place: "site:api.example.com" })]) }).result, "ask");
  assert.equal(resolve({ use: use(request("api.example.com")), layers: layers([rule("pre_approved", { place: "site:*.example.com" })]) }).result, "auto");
  assert.equal(resolve({ use: use(program()), layers: layers([rule("pre_approved")]) }).result, "auto");
});

test("an always grant for programs never applies to a program without a known workspace", () => {
  const grant = { id: "g", secret: secret.key, place: "programs", scope: "always" as const };
  const nowhere: PrivateValuePlace = { kind: "program", command: ["/w1/deploy.sh"] };
  assert.equal(resolve({ use: use(nowhere), member: { ...member, grants: [grant] } }).result, "ask");
  assert.equal(resolve({ use: use(program(["/w1/deploy.sh"], "/w1")), member: { ...member, grants: [{ ...grant, workspace: "/w1" }] } }).result, "auto");
});

test("the admin page says that a blanket allow still asks for each new website", async () => {
  const { privateValueRuleMeans } = await import("../src/den/private-value-layers.ts");
  assert.match(privateValueRuleMeans({ dial: "pre_approved", place: "*" }), /website still asks/);
  assert.match(privateValueRuleMeans({ dial: "pre_approved", place: "sites" }), /name it in a rule/);
  assert.match(privateValueRuleMeans({ dial: "pre_approved", place: "site:*" }), /name it in a rule/);
  assert.equal(privateValueRuleMeans({ dial: "pre_approved", place: "programs" }), "Runs automatically, without asking. Members can still choose to be asked.");
  assert.equal(privateValueRuleMeans({ dial: "pre_approved", place: "site:api.example.com" }), "Runs automatically, without asking. Members can still choose to be asked.");
  assert.equal(privateValueRuleMeans({ dial: "blocked", place: "*" }), "Blocked before the member is asked.");
});

test("a script run by an interpreter is named by the script, and an inline command by the interpreter", () => {
  assert.equal(privateValuePlaceName({ kind: "program", command: ["python3", "-I", "/w1/scratch/summarize_vms.py"] }), "summarize_vms.py");
  assert.equal(privateValuePlaceName({ kind: "program", command: ["/usr/local/bin/node", "deploy.mjs", "--env", "staging"] }), "deploy.mjs");
  assert.equal(privateValuePlaceName({ kind: "program", command: ["/bin/sh", "-c", "printf %s done"] }), "sh");
  assert.equal(privateValuePlaceName({ kind: "program", command: ["./scripts/deploy.sh", "staging"] }), "deploy.sh");
  assert.equal(privateValueUseQuestion(use(program(["python3", "list_vms.py"]))), "Use DEPLOY_TOKEN to run list_vms.py?");
});

test("a reason that only shortens the longest choice is said on that choice, not as a notice on the card", () => {
  const capped = resolve({ limits: { chatOnly: "This program has no known workspace." } });
  assert.equal(capped.notice, undefined);
  assert.equal(capped.offers.find((offer) => offer.scope === "always")?.lockedReason, "This program has no known workspace.");
  assert.equal(resolve({ limits: { onceOnly: "A request that keeps a value from its answer asks every time." } }).notice?.tone, "neutral");
});
