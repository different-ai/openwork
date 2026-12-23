import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createDenClient } from "../src/app/lib/den";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("checking a Slack channel does not send, and Allow saves only the verified destination", async () => {
  const { AgentSlackPosting } = await import("../src/react-app/domains/agents/agent-slack-posting");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const saves: string[] = [];
  let posts = 0;
  const denBaseUrl = "https://den.example.test";
  const client = {
    ...createDenClient({ baseUrl: denBaseUrl }),
    checkAgentSlackPosting: async (_org: string, _agent: string, target?: { teamId: string; channelId: string }) => ({
      workspaces: ["T00000001"], channel: target?.teamId === "T00000001" && target.channelId === "C00000001" ? "updates" : null,
    }),
    testAgentSlackPosting: async () => { posts++; return { messageTs: "1.00" }; },
  };
  const runtime = { organizationId: "org", principal: "member", denBaseUrl, client };
  const cache = new QueryClient();
  const click = async (label: string) => {
    const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
    expect(button).toBeDefined();
    await act(async () => { button!.click(); await Bun.sleep(20); });
  };
  await act(async () => root.render(<QueryClientProvider client={cache}>
    <AgentSlackPosting runtime={runtime} agentId="agent" tools={[]} saving={false} onChange={(name, access) => saves.push(name + "=" + access)} />
  </QueryClientProvider>));
  await click("Add channel");
  await act(async () => { await Bun.sleep(20); });
  const input = host.querySelector<HTMLInputElement>("input[data-slot=input]")!;
  const fill = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await fill("D00000001");
  expect(host.textContent).not.toContain("Allow");
  await fill("C00000001");
  await click("Check channel");
  expect(host.textContent).toContain("#updates");
  await click("Allow");
  expect(saves).toEqual(["slack_post:agent:T00000001:C00000001=allow"]);
  await fill("C00000002");
  expect(host.textContent).not.toContain("#updates");
  expect(posts).toBe(0);
  await act(async () => root.unmount());
  cache.clear();
  host.remove();
});
