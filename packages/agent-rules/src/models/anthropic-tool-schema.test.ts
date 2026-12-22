import assert from "node:assert/strict";
import test from "node:test";
import { anthropicSafeToolSchema } from "./anthropic-tool-schema.ts";

const text = { type: "string" };
const alternatives = [
  { properties: { shared: text, first: text }, required: ["shared", "first"] },
  { properties: { shared: text, second: text }, required: ["shared", "second"] },
];

for (const key of ["anyOf", "oneOf"]) {
  test(`flattens ${key} and keeps requirements shared by every variant`, () => {
    assert.deepEqual(anthropicSafeToolSchema({ [key]: alternatives }), {
      type: "object",
      properties: { shared: text, first: text, second: text },
      required: ["shared"],
      description: "Provide fields matching exactly one input variant; variant required fields: (shared, first) or (shared, second).",
    });
  });
}

test("flattens allOf and recursively combines requirements across variants", () => {
  assert.deepEqual(anthropicSafeToolSchema({ allOf: [{ allOf: alternatives }] }), {
    type: "object",
    properties: { shared: text, first: text, second: text },
    required: ["shared", "first", "second"],
  });
});

test("leaves combinators inside properties untouched", () => {
  const schema = { type: "object", properties: { value: { anyOf: [text, { type: "number" }] } } };
  assert.equal(anthropicSafeToolSchema(schema), schema);
});
