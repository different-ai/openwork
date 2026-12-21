import assert from "node:assert/strict";
import test from "node:test";
import { MAX_SCHEMA_SIZE_BOUND, providerSafeToolSchema, providerSchemaProblems } from "./provider-safe-tool-schema.ts";

test("copies schema nodes, dropping only oversized numeric size bounds", () => {
  const limit = MAX_SCHEMA_SIZE_BOUND;
  const text = Object.freeze({ type: "string", minLength: limit, maxLength: limit + 1, description: "Kept" });
  const array = Object.freeze({
    type: "array", minItems: limit + 1, maxItems: limit + 2, items: text,
    contains: { minLength: limit + 1, maxLength: "annotation" },
  });
  const schema = Object.freeze({
    type: "object", properties: Object.freeze({ maxLength: array }),
    required: ["maxLength"], examples: [{ maxLength: limit + 1 }], additionalProperties: false,
    $defs: { text },
  });
  assert.equal(providerSchemaProblems(schema).length, 5);
  const sanitized = providerSafeToolSchema(schema);
  const expectedText = { type: "string", minLength: limit, description: "Kept" };
  assert.deepEqual(sanitized, {
    ...schema, properties: { maxLength: { type: "array", items: expectedText, contains: { maxLength: "annotation" } } },
    $defs: { text: expectedText },
  });
  assert.notEqual(sanitized, schema);
  assert.deepEqual(providerSchemaProblems(sanitized), []);
  assert.equal(providerSchemaProblems(schema).length, 5);
});

test("keeps root combinators and references for the provider check to report", () => {
  const schema = {
    type: "object", anyOf: [{ properties: { value: { $ref: "#/$defs/text", maxLength: MAX_SCHEMA_SIZE_BOUND + 1 } } }],
    $defs: { text: { type: "string" } },
  };
  const sanitized = providerSafeToolSchema(schema);
  assert.deepEqual(sanitized.anyOf, [{ properties: { value: { $ref: "#/$defs/text" } } }]);
  assert.deepEqual(providerSchemaProblems(sanitized), ["top-level anyOf", "$ref at /anyOf/0/properties/value"]);
});
