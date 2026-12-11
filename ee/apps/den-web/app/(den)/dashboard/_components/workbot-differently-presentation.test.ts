import assert from "node:assert/strict";
import { test } from "node:test";
import { workbotDifferentlyProblemSchema, type WorkbotDifferentlyConnection } from "@openwork/types/den/workbot-differently";
import {
  differentlyDraft,
  differentlyKeyRequired,
  differentlyMaskedKeyLabel,
  differentlySavedInput,
  differentlyTestMessage,
  sameDifferentlyAddress,
  validateDifferentlyDraft,
} from "./workbot-differently-presentation";

const saved: WorkbotDifferentlyConnection = {
  url: "https://differently.example",
  projectId: "example-project",
  template: "example-template",
  portMode: "native",
  contractCommit: null,
  hasApiKey: true,
  updatedAt: "2026-12-10T00:00:00.000Z",
};
const fakeKey = "example-project-key";

test("each test outcome has distinct plain copy without problem codes or IDs", () => {
  const problems = workbotDifferentlyProblemSchema.options;
  const messages = problems.map((problem) => differentlyTestMessage({ ok: false, problem }));
  assert.equal(new Set(messages).size, problems.length);
  for (const message of messages) {
    assert.match(message, /^[A-Z].+\. .+\.$/);
    assert.doesNotMatch(message, /undefined|\bids?\b|_/i);
    for (const problem of problems) assert.equal(message.includes(problem), false);
  }
  assert.match(differentlyTestMessage({ ok: true, problem: null }), /^Connection works\./);
  assert.match(differentlyTestMessage({ ok: false, problem: null }), /Try again\.$/);
});

test("the saved key label is fixed and a saved test never sends a key", () => {
  const withExtraKey = { ...saved, apiKey: fakeKey };
  const label = differentlyMaskedKeyLabel(withExtraKey.hasApiKey);
  assert.match(label, /^Saved •+$/);
  assert.equal(label.includes(fakeKey), false);
  assert.equal(differentlyMaskedKeyLabel(false), "Not saved");
  assert.equal(differentlyDraft(withExtraKey).apiKey, "");
  assert.equal(Object.hasOwn(differentlySavedInput(withExtraKey), "apiKey"), false);
});

test("only an unchanged address with a saved key can omit the key", () => {
  assert.equal(differentlyKeyRequired(saved.url, null), true);
  assert.equal(differentlyKeyRequired(saved.url, { ...saved, hasApiKey: false }), true);
  assert.equal(differentlyKeyRequired(saved.url, saved), false);
  assert.equal(differentlyKeyRequired(" HTTPS://DIFFERENTLY.EXAMPLE:443/// ", saved), false);
  assert.equal(differentlyKeyRequired("https://other.example", saved), true);
  assert.equal(differentlyKeyRequired("https://differently.example/other", saved), true);
  assert.equal(sameDifferentlyAddress(saved.url, "https://differently.example:8443"), false);
  const unchanged = differentlyDraft(saved);
  const result = validateDifferentlyDraft(unchanged, saved);
  assert.ok("input" in result);
  assert.equal(Object.hasOwn(result.input, "apiKey"), false);
  for (const [draft, connection] of [[unchanged, null], [{ ...unchanged, url: "https://other.example" }, saved]] as const) {
    const invalid = validateDifferentlyDraft(draft, connection);
    assert.ok("field" in invalid);
    assert.equal(invalid.field, "apiKey");
  }
});

test("address validation accepts HTTPS and rejects credentials, query, fragment and plain HTTP", () => {
  const draft = { ...differentlyDraft(saved), apiKey: fakeKey };
  for (const url of ["differently.example", "http://differently.example", "http://localhost", "https://name:secret@differently.example", "https://differently.example?#", "https://differently.example/?", "https://differently.example/#"]) {
    const result = validateDifferentlyDraft({ ...draft, url }, null);
    assert.ok("field" in result);
    assert.equal(result.field, "url");
  }
  const result = validateDifferentlyDraft({ ...draft, url: " https://DIFFERENTLY.example/path/// " }, null);
  assert.ok("input" in result);
  assert.equal(result.input.url, "https://differently.example/path");
  assert.equal(result.input.apiKey === fakeKey, true);
});

test("server version is optional and otherwise must be 40 hexadecimal characters", () => {
  const draft = differentlyDraft(saved);
  for (const contractCommit of ["a".repeat(39), "a".repeat(41), "g".repeat(40)]) {
    const result = validateDifferentlyDraft({ ...draft, contractCommit }, saved);
    assert.ok("field" in result);
    assert.equal(result.field, "contractCommit");
  }
  const empty = validateDifferentlyDraft(draft, saved);
  assert.ok("input" in empty);
  assert.equal(empty.input.contractCommit, null);
  const valid = validateDifferentlyDraft({ ...draft, contractCommit: ` ${"AB12".repeat(10)} ` }, saved);
  assert.ok("input" in valid);
  assert.equal(valid.input.contractCommit, "ab12".repeat(10));
});
