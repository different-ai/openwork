import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SANDBOX_USES,
  sandboxDecisionReasonSchema,
  sandboxLinkProblemSchema,
  sandboxLinkSourceSchema,
  type SandboxLink,
  type SandboxLinkManager,
} from "@openwork/types/den/sandbox-link";
import {
  changeSandboxLinkDraft,
  makeSandboxLinkDraft,
  sameSandboxLinkAddress,
  sandboxLinkKeyRequired,
  sandboxLinkMaskedKeyLabel,
  sandboxLinkSectionState,
  sandboxLinkTestMessage,
  sandboxUseLabel,
  sandboxUseStateLabel,
  savedSandboxLinkInput,
  validateSandboxLinkDraft,
} from "./sandbox-link-presentation";

const saved: SandboxLink = {
  url: "https://sandbox.example",
  projectId: "example-project",
  template: "example-template",
  portMode: "native",
  contractCommit: null,
  hasApiKey: true,
  updatedAt: "2026-12-10T00:00:00.000Z",
};
const fakeKey = "example-project-key";

test("each test outcome has distinct plain copy without problem codes or IDs", () => {
  const problems = sandboxLinkProblemSchema.options;
  const messages = problems.map((problem) => sandboxLinkTestMessage({ ok: false, problem }));
  assert.equal(new Set(messages).size, problems.length);
  for (const message of messages) {
    assert.match(message, /^[A-Z].+\. .+\.$/);
    assert.doesNotMatch(message, /undefined|\bids?\b|_/i);
    for (const problem of problems) assert.equal(message.includes(problem), false);
  }
  assert.match(sandboxLinkTestMessage({ ok: true, problem: null }), /^Connection works\./);
  assert.match(sandboxLinkTestMessage({ ok: false, problem: null }), /Try again\.$/);
});

test("each use and every reason have a plain label, including when a deployment sets the server", () => {
  assert.deepEqual(SANDBOX_USES.map(sandboxUseLabel), [
    "Workbot computers",
    "Agent, Slack assistant and Automation computers",
    "Cloud computers and OpenWork Web",
    "Tools on registered cloud computers",
  ]);
  assert.deepEqual(sandboxDecisionReasonSchema.options.map((reason) => sandboxUseStateLabel({ backend: "builtin", reason }, "organization")), [
    "On OpenWork's servers",
    "On OpenWork's servers. Not available on your own server yet.",
    "On OpenWork's servers. Turned off for this organization.",
  ]);
  assert.equal(sandboxUseStateLabel({ backend: "builtin", reason: null }, "none"), "On OpenWork's servers");
  assert.equal(sandboxUseStateLabel({ backend: "differently", reason: null }, "organization"), "On your server");
  assert.equal(sandboxUseStateLabel({ backend: "differently", reason: null }, "deployment"), "On the deployment's server");
});

test("source chooses the display mode and config, permissions and editability control locks", () => {
  const expectedModes = { organization: "saved", deployment: "deployment", none: "empty" };
  const inputs: { managedBy: SandboxLinkManager | null; editable: boolean; canManage: boolean; lock: "config" | "permission" | "unavailable" | null }[] = [
    { managedBy: "admin", editable: true, canManage: true, lock: null },
    { managedBy: "admin", editable: true, canManage: false, lock: "permission" },
    { managedBy: "admin", editable: false, canManage: true, lock: "unavailable" },
    { managedBy: "admin", editable: false, canManage: false, lock: "permission" },
    { managedBy: null, editable: true, canManage: true, lock: null },
    { managedBy: null, editable: true, canManage: false, lock: "permission" },
    { managedBy: null, editable: false, canManage: true, lock: "unavailable" },
    { managedBy: null, editable: false, canManage: false, lock: "permission" },
    { managedBy: "config", editable: true, canManage: true, lock: "config" },
    { managedBy: "config", editable: true, canManage: false, lock: "config" },
    { managedBy: "config", editable: false, canManage: true, lock: "config" },
    { managedBy: "config", editable: false, canManage: false, lock: "config" },
  ];
  for (const source of sandboxLinkSourceSchema.options) {
    for (const { managedBy, editable, canManage, lock } of inputs) {
      assert.deepEqual(sandboxLinkSectionState({ source, managedBy, editable }, canManage), { mode: expectedModes[source], lock });
    }
  }
});

test("the saved key label is fixed and a saved test never sends a key", () => {
  const withExtraKey = { ...saved, apiKey: fakeKey };
  const label = sandboxLinkMaskedKeyLabel(withExtraKey.hasApiKey);
  assert.match(label, /^Saved •+$/);
  assert.equal(label.includes(fakeKey), false);
  assert.equal(sandboxLinkMaskedKeyLabel(false), "Not saved");
  assert.equal(makeSandboxLinkDraft(withExtraKey).apiKey, "");
  assert.equal(Object.hasOwn(savedSandboxLinkInput(withExtraKey), "apiKey"), false);
});

test("only an unchanged address with a saved key can omit the key", () => {
  assert.equal(sandboxLinkKeyRequired(saved.url, null), true);
  assert.equal(sandboxLinkKeyRequired(saved.url, { ...saved, hasApiKey: false }), true);
  assert.equal(sandboxLinkKeyRequired(saved.url, saved), false);
  assert.equal(sandboxLinkKeyRequired(" HTTPS://SANDBOX.EXAMPLE:443/// ", saved), false);
  assert.equal(sandboxLinkKeyRequired("https://other.example", saved), true);
  assert.equal(sandboxLinkKeyRequired("https://sandbox.example/other", saved), true);
  assert.equal(sameSandboxLinkAddress(saved.url, "https://sandbox.example:8443"), false);
  const unchanged = makeSandboxLinkDraft(saved);
  const result = validateSandboxLinkDraft(unchanged, saved);
  assert.ok("input" in result);
  assert.equal(Object.hasOwn(result.input, "apiKey"), false);
  for (const [draft, link] of [[unchanged, null], [{ ...unchanged, url: "https://other.example" }, saved]] as const) {
    const invalid = validateSandboxLinkDraft(draft, link);
    assert.ok("field" in invalid);
    assert.equal(invalid.field, "apiKey");
  }
});

test("the draft drops the typed key when the address changes, even if the address is later restored", () => {
  const draft = { ...makeSandboxLinkDraft(saved), apiKey: fakeKey };
  const unchanged = changeSandboxLinkDraft(draft, "url", " HTTPS://SANDBOX.EXAMPLE:443/// ");
  assert.equal(unchanged.apiKey === fakeKey, true);
  const changed = changeSandboxLinkDraft(unchanged, "url", "https://other.example");
  assert.equal(changed.apiKey, "");
  assert.equal(changeSandboxLinkDraft(changed, "url", saved.url).apiKey, "");
});

test("address validation accepts HTTPS and rejects credentials, query, fragment and plain HTTP", () => {
  const draft = { ...makeSandboxLinkDraft(saved), apiKey: fakeKey };
  for (const url of ["sandbox.example", "http://sandbox.example", "http://localhost", "https://name:secret@sandbox.example", "https://sandbox.example?#", "https://sandbox.example/?", "https://sandbox.example/#"]) {
    const result = validateSandboxLinkDraft({ ...draft, url }, null);
    assert.ok("field" in result);
    assert.equal(result.field, "url");
  }
  const result = validateSandboxLinkDraft({ ...draft, url: " https://SANDBOX.example/path/// " }, null);
  assert.ok("input" in result);
  assert.equal(result.input.url, "https://sandbox.example/path");
  assert.equal(result.input.apiKey === fakeKey, true);
});

test("server version is optional and otherwise must be 40 hexadecimal characters", () => {
  const draft = makeSandboxLinkDraft(saved);
  for (const contractCommit of ["a".repeat(39), "a".repeat(41), "g".repeat(40)]) {
    const result = validateSandboxLinkDraft({ ...draft, contractCommit }, saved);
    assert.ok("field" in result);
    assert.equal(result.field, "contractCommit");
  }
  const empty = validateSandboxLinkDraft(draft, saved);
  assert.ok("input" in empty);
  assert.equal(empty.input.contractCommit, null);
  const valid = validateSandboxLinkDraft({ ...draft, contractCommit: ` ${"AB12".repeat(10)} ` }, saved);
  assert.ok("input" in valid);
  assert.equal(valid.input.contractCommit, "ab12".repeat(10));
});
