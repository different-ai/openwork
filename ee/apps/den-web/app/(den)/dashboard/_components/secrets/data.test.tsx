import assert from "node:assert/strict";
import { test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { installDashboardHost } from "../../../_lib/dashboard-host";
import { useCreateOrgSecret, useRotateOrgSecret } from "./data";

test("creating and rotating a secret update its summary without retaining the value in either cache", async () => {
  GlobalRegistrator.register({ url: "https://web.example.test" });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  const list = ["org-secrets", "example"];
  const detail = ["org-secret-detail", "example", "sample"];
  const markers = ["synthetic-first", "synthetic-replacement"];
  const calls: string[] = [];
  let release: () => void = () => undefined;
  const close = installDashboardHost({
    scopeKey: "one", organizationId: "example",
    location: () => new URL("https://den.example.test/dashboard/secrets"),
    navigate: () => assert.fail("writing a secret does not navigate"),
    request: async (path, init) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.secretValue, markers[calls.length]);
      calls.push(init.method + " " + path);
      await new Promise<void>(resolve => { release = resolve; });
      return Response.json({
        secret: {
          id: "sample", name: "example", description: null, secretType: "http_header", executionBoundary: "cloud_only",
          targetHost: "fixture.example.test", targetCommand: null, headerName: null, headerPrefix: null, envName: null,
          loginUsername: null, keyProvider: "fixture", secretVersion: calls.length, lastUsedAt: null,
          blindUseSummary: { everyone: false, teams: 0, members: 0, agents: 0 }, createdAt: "", updatedAt: "",
        },
        blindUse: { everyone: false, teams: [], principals: [] }, rules: [],
      });
    },
  });
  let save = async () => 0;
  let pending = false;
  function Form() {
    const create = useCreateOrgSecret("example");
    const rotate = useRotateOrgSecret("example", "sample");
    pending = create.isPending || rotate.isPending;
    save = async () => {
      const saved = calls.length === 0
        ? await create.mutateAsync({ name: "example", secretType: "http_header", executionBoundary: "cloud_only", secretValue: markers[0] })
        : await rotate.mutateAsync(markers[1]);
      return saved.secret.secretVersion;
    };
    return null;
  }
  function checkCaches() {
    const states = [...client.getQueryCache().getAll(), ...client.getMutationCache().getAll()].map(row => row.state);
    assert.doesNotMatch(JSON.stringify(states), /synthetic-/);
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Form /></QueryClientProvider>));
    for (const version of [1, 2]) {
      client.setQueryData(list, []);
      let request = Promise.resolve(0);
      await act(async () => { request = save(); await new Promise(resolve => setTimeout(resolve, 0)); });
      checkCaches();
      assert.equal(pending, true);
      await act(async () => { release(); assert.equal(await request, version); });
      assert.equal(pending, false);
      assert.equal(client.getQueryState(list)?.isInvalidated, true);
      assert.equal(client.getQueryData<{ secret: { secretVersion: number } }>(detail)?.secret.secretVersion, version);
      checkCaches();
    }
    assert.deepEqual(calls, ["POST /v1/org/secrets", "PUT /v1/org/secrets/sample/value"]);
  } finally {
    release();
    close();
    await act(async () => root.unmount());
    client.clear();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    await GlobalRegistrator.unregister();
  }
});
