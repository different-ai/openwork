import assert from "node:assert/strict";
import { test } from "node:test";
import { privateValuePlacePatternError, privateValueSecretPatternError, resolvePrivateValueUse, type PrivateValueDial, type PrivateValueRule } from "@openwork/types/den/private-value-layers";
import {
  buildPreviewInput, builtInDefault, defaultRule, moveRoute, putRoute, readPattern, removeRule, ruleChanges, ruleLabel,
  setDefaultRule, teamRuleState, writePattern, type PreviewPolicy, type PreviewRequest, type PreviewTeam,
} from "./private-value-rules";

const defaultAt = (dial: PrivateValueDial, locked = false): PrivateValueRule => ({ ...builtInDefault, dial, locked });
const dev: PrivateValueRule = { id: "dev00001", secret: "source:op", place: "programs", dial: "pre_approved" };
const deploy: PrivateValueRule = { id: "deploy01", secret: "DEPLOY_TOKEN", place: "site:api.example.com", dial: "ask_every_time" };
const req: PreviewRequest = { name: "DEPLOY_TOKEN", source: "command", program: "op", destination: "program", command: "deploy --test", url: "https://api.example.com", handsOff: false };
const policy = (...privateValueRules: PrivateValueRule[]): PreviewPolicy => ({ privateValueRules, settings: {} });
const team = (scopeId: string, ...rules: PrivateValueRule[]): PreviewTeam => ({ name: scopeId, scopeId, ...policy(...rules) });

function preview(everyone: PreviewPolicy, teams: PreviewTeam[] = [], changes: Partial<PreviewRequest> = {}) {
  const result = buildPreviewInput("Acme", everyone, teams, { ...req, ...changes });
  assert.ok("input" in result);
  return resolvePrivateValueUse(result.input);
}

test("Everyone's built-in default is not a stored rule until changed", () => {
  assert.equal(defaultRule([dev]), undefined);
  assert.deepEqual(setDefaultRule([dev], builtInDefault, false), [dev]);
  const updated = setDefaultRule([dev], defaultAt("member_chat"), false);
  assert.deepEqual(updated, [defaultAt("member_chat"), dev]);
  assert.equal(defaultRule(updated)?.id, "default");
  assert.deepEqual(setDefaultRule(updated, builtInDefault, false), [dev]);
  assert.deepEqual(setDefaultRule([dev], defaultAt("member_always", true), false), [defaultAt("member_always", true), dev]);
});

test("teams inherit until they set their own default, including an explicit Member decides", () => {
  const everyone = [defaultAt("member_chat")];
  assert.equal(teamRuleState(everyone, undefined, builtInDefault).dial, "member_chat");
  const changed = setDefaultRule([dev], builtInDefault, true);
  assert.deepEqual(changed, [builtInDefault, dev]);
  assert.equal(teamRuleState(everyone, defaultRule(changed), builtInDefault).dial, "member_always");
  assert.deepEqual(setDefaultRule(changed, null, true), [dev]);
});

test("editing a route keeps its position; invalid sources and destinations return the shared errors", () => {
  assert.deepEqual(putRoute([dev], deploy, false), { rules: [dev, deploy] });
  const next = { ...dev, note: "Development only" };
  assert.deepEqual(putRoute([dev, deploy], next, true), { rules: [next, deploy] });
  const secret = "source:/op", place = "site:https://example.com/path";
  assert.deepEqual(putRoute([], { ...dev, secret }, false), { error: privateValueSecretPatternError(secret) });
  assert.deepEqual(putRoute([], { ...dev, place }, false), { error: privateValuePlacePatternError(place) });
  assert.ok("error" in putRoute([], builtInDefault, false));
  assert.ok("error" in putRoute([dev], dev, false));
  assert.ok("error" in putRoute([], { ...dev, note: "x".repeat(201) }, false));
  assert.deepEqual(removeRule([dev, deploy], dev.id), [deploy]);
});

test("the 50-rule limit applies to creating the default and to routes, not edits", () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ ...dev, id: `rule${i}` }));
  assert.ok("error" in putRoute(full, deploy, false));
  assert.equal(setDefaultRule(full, defaultAt("blocked"), false), full);
  assert.ok("rules" in putRoute(full, { ...full[0], dial: "member_chat" }, true));
});

test("reordering never moves a route before the default", () => {
  const saved = [builtInDefault, dev, deploy];
  assert.deepEqual(moveRoute(saved, deploy.id, -1), [builtInDefault, deploy, dev]);
  assert.equal(moveRoute(saved, dev.id, -1), saved);
  assert.equal(moveRoute(saved, builtInDefault.id, 1), saved);
  assert.deepEqual(moveRoute([dev, deploy], dev.id, 1), [deploy, dev]);
});

test("dirty scope counts distinguish route content and order from a no-op", () => {
  assert.equal(ruleChanges([dev], [{ ...dev, locked: false }]), 0);
  assert.equal(ruleChanges([dev], [{ ...dev, locked: true }]), 1);
  assert.equal(ruleChanges([dev, deploy], [deploy, dev]), 1);
  assert.equal(ruleChanges([dev, deploy], [deploy]), 1);
  assert.equal(ruleChanges([deploy], [builtInDefault, deploy]), 1);
});

test("a team cannot loosen the same route Everyone locked", () => {
  const locked = { ...dev, id: "everyone1", dial: "member_chat", locked: true } as const;
  assert.deepEqual(teamRuleState([locked], dev, dev), { inherited: locked, dial: "member_chat", notInForce: true });
  assert.equal(teamRuleState([{ ...locked, locked: false }], dev, dev).notInForce, false);
  assert.equal(teamRuleState([locked], { ...dev, dial: "blocked" }, dev).dial, "blocked");
  assert.equal(teamRuleState([locked], deploy, deploy).notInForce, false);
});

test("every selector round-trips and has a plain-English label", () => {
  const sources = [["*", "Any private value"], ["pasted", "Values pasted by the member"], ["source:op", "Values from op"], ["DEPLOY_*", "DEPLOY_*"], ["op read *", "op read *"]];
  const destinations = [["*", "anywhere"], ["programs", "for programs"], ["program:deploy *", "for deploy *"], ["sites", "on any website"],
    ["site:api.example.com", "on api.example.com"], ["requests", "in requests to any website"], ["request:*.example.com", "in requests to *.example.com"],
    ["pages", "on pages of any website"], ["page:example.com", "on pages of example.com"]];
  for (const [secret, name] of sources) for (const [place, where] of destinations) {
    assert.equal(ruleLabel({ secret, place }), `${name}, ${where}`);
    for (const [kind, pattern] of [["secret", secret], ["place", place]] as const) {
      const parsed = readPattern(kind, pattern);
      assert.equal(writePattern(parsed.kind, parsed.text), pattern);
    }
  }
});

test("preview resolves the current draft for Everyone, the selected team, and the strictest of several teams", () => {
  const org = policy(defaultAt("member_chat"));
  assert.equal(preview(policy(defaultAt("blocked"))).result, "blocked");
  assert.equal(preview(policy(defaultAt("ask_every_time")), [], { handsOff: true }).ceiling, "once");
  const capped = preview(org);
  assert.equal(capped.result, "ask");
  assert.deepEqual(capped.offers.filter((o) => o.available).map((o) => o.scope), ["once", "chat"]);
  const engineering = team("Engineering", dev);
  assert.equal(preview(org, [engineering]).result, "auto");
  assert.equal(preview(org, [engineering]).by.name, "Engineering");
  assert.equal(preview(org, [engineering, team("Finance", defaultAt("blocked"))]).by.name, "Finance");
  assert.equal(preview(org, [engineering, team("Support")]).result, "ask");
  assert.equal(preview(org, [engineering], { program: "other" }).result, "ask");
});

test("hands-off mode runs an ordinary program, not a request to a new website", () => {
  assert.equal(preview(policy(), [], { handsOff: true }).result, "auto");
  for (const destination of ["request", "page"] as const) {
    const checked = preview(policy(), [], { destination, handsOff: true });
    assert.equal(checked.result, "ask");
    assert.match(checked.summary, /New website/);
    assert.equal(checked.trace.filter((step) => step.decisive).length, 1);
  }
});

test("a blanket pre-approval does not pre-approve a new website; a matching website rule does", () => {
  const any = defaultAt("pre_approved");
  const site = { ...deploy, dial: "pre_approved" } as const;
  assert.equal(preview(policy(any), [], { destination: "request" }).result, "ask");
  assert.equal(preview(policy(any, site), [], { destination: "request" }).result, "auto");
  assert.equal(preview(policy(any, site), [], { destination: "request", url: "https://other.example.com" }).result, "ask");
});

test("command previews keep quoted arguments together and never auto-allow hidden characters", () => {
  const result = buildPreviewInput("Acme", policy(), [], { ...req, command: 'deploy --label "release candidate"' });
  assert.ok("input" in result && result.input.use.place.kind === "program");
  assert.deepEqual(result.input.use.place.command, ["deploy", "--label", "release candidate"]);
  assert.ok("error" in buildPreviewInput("Acme", policy(), [], { ...req, command: 'deploy "' }));
  for (const hidden of ["\t", "\u200b", "\ufeff"]) {
    const checked = preview(policy(defaultAt("pre_approved")), [], { command: `deploy${hidden}` });
    assert.equal(checked.result, "ask");
    assert.equal(checked.ceiling, "once");
  }
});

test("the preview respects existing source and destination permissions even with a pre-approved rule", () => {
  assert.equal(preview({ ...policy(dev), settings: { privateValueCommands: { decision: "deny" } } }).result, "blocked");
  assert.equal(preview({ ...policy(dev), settings: { privateValueRuns: { block: ["deploy *"] } } }).result, "blocked");
  const checked = preview({ ...policy({ ...deploy, dial: "pre_approved" }), settings: { privateValueFills: { decision: "ask" } } }, [], { destination: "page" });
  assert.equal(checked.result, "ask");
  assert.equal(checked.ceiling, "once");
  assert.equal(checked.by.name, "Everyone at Acme");
});

test("preview fields never need a real secret, and incomplete requests return no outcome", () => {
  assert.ok("error" in buildPreviewInput("Acme", policy(), [], { ...req, name: "" }));
  assert.ok("error" in buildPreviewInput("Acme", policy(), [], { ...req, destination: "request", url: "not a URL" }));
  const pasted = buildPreviewInput("Acme", policy(), [], { ...req, source: "pasted" });
  assert.ok("input" in pasted);
  assert.deepEqual(pasted.input.use.secrets, [{ key: "pasted:DEPLOY_TOKEN", name: "DEPLOY_TOKEN", source: { kind: "pasted" } }]);
});
