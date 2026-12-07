import { expect, test } from "bun:test";
import { integrationMethods, providerFormState } from "../src/react-app/domains/connections/provider-auth/provider-methods";

test("v2 methods keep their stable IDs and only submit active form answers", () => {
  const methods = integrationMethods([{ id: "fixture", methods: [
    { type: "env", names: ["FIXTURE_TOKEN"] },
    { type: "key" },
    { type: "oauth", id: "enterprise", label: "Sign in", form: [
      { type: "string", key: "deployment", required: true, default: "public" },
      { type: "string", key: "host", required: true, when: [{ key: "deployment", op: "eq", value: "enterprise" }] },
      { type: "boolean", key: "managed", hidden: true, default: false },
    ] },
  ] }], "API key");
  expect(methods.fixture[0]).toEqual({ type: "api", label: "API key" });
  const method = methods.fixture[1];
  expect(method.methodID).toBe("enterprise");
  expect(providerFormState(method.form, { host: "stale" }).answer).toEqual({ deployment: "public", managed: false });
  expect(providerFormState(method.form, { deployment: "enterprise" }).ready).toBe(false);
  expect(providerFormState(method.form, { deployment: "enterprise", host: "example.test" }).answer)
    .toEqual({ deployment: "enterprise", host: "example.test", managed: false });
});
