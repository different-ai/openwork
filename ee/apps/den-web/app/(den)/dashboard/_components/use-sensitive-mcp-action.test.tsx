import assert from "node:assert/strict";
import test from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { installDashboardHost } from "../../_lib/dashboard-host";
import { useSensitiveMcpAction } from "./use-sensitive-mcp-action";

test("connector credentials and one-use authorization links never enter Query, including during a save", async () => {
  GlobalRegistrator.register({ url: "https://web.example.test" });
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  const online = onlineManager.isOnline();
  const list = ["mcp-connections"];
  const credential = "synthetic-credential";
  const signed = "https://provider.example.test/auth?state=synthetic-once";
  let page = "/dashboard/mcp-connections/example";
  const close = installDashboardHost({
    scopeKey: "one", organizationId: "example",
    location: () => new URL(page, "https://den.example.test"),
    navigate: () => assert.fail("the caller owns navigation"),
    request: async () => assert.fail("the test supplies a local action"),
  });
  let calls = 0;
  let release: () => void = () => undefined;
  let run: (input: string) => Promise<string>;
  let pending = false;
  let pendingId: string | undefined;
  function Form() {
    const action = useSensitiveMcpAction("example", {
      mutationFn: async (input: string) => {
        calls++;
        assert.equal(input, credential);
        await new Promise<void>(resolve => { release = resolve; });
        return signed;
      },
      authorizationId: () => "connector",
      onSuccess: () => client.invalidateQueries({ queryKey: list }),
    });
    run = action.mutateAsync;
    pending = action.isPending;
    pendingId = action.variables;
    return null;
  }
  function checkCaches() {
    assert.equal(client.getMutationCache().getAll().length, 0);
    assert.doesNotMatch(JSON.stringify(client.getQueryCache().getAll().map(row => row.state)), /synthetic-/);
  }
  try {
    client.setQueryData(list, []);
    await act(async () => root.render(<QueryClientProvider client={client}><Form /></QueryClientProvider>));
    const execute = run!;
    let attempt = Promise.resolve("");
    await act(async () => { attempt = execute(credential); });
    checkCaches();
    assert.equal(run!, execute);
    assert.equal(pending, true);
    assert.equal(pendingId, "connector");
    await assert.rejects(execute(credential), /progress/i);
    await act(async () => { release(); assert.equal(await attempt, signed); });
    assert.equal(client.getQueryState(list)?.isInvalidated, true);
    assert.equal(pending, false);
    assert.equal(pendingId, undefined);
    checkCaches();
    onlineManager.setOnline(false);
    await assert.rejects(execute(credential), /offline/i);
    onlineManager.setOnline(true);
    assert.equal(calls, 1);
    await act(async () => { attempt = execute(credential); });
    page = "/dashboard/plugins";
    await act(async () => { release(); await assert.rejects(attempt, /changed/i); });
    assert.equal(pending, false);
    await act(async () => { attempt = execute(credential); });
    await act(async () => root.render(null));
    release();
    await assert.rejects(attempt, /changed/i);
    close();
    await assert.rejects(execute(credential), /ended/i);
    assert.equal(calls, 3);
    checkCaches();
  } finally {
    release();
    close();
    onlineManager.setOnline(online);
    await act(async () => root.unmount());
    client.clear();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    await GlobalRegistrator.unregister();
  }
});
