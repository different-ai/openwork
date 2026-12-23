import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createDenClient } from "../src/app/lib/den";
import type { AgentsRuntime } from "../src/react-app/domains/agents/agents-runtime";
import { useAgentImages } from "../src/react-app/domains/agents/use-agent-images";
const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("agent images upload encoded bytes, preserve previews for retry, and reject invalid files", async () => {
  let calls = 0;
  let fail = false;
  const client = { ...createDenClient({ baseUrl: "https://den.example.test" }),
    uploadPersonalAgentThreadImage: async (_org: string, _agent: string, input: { name: string; mediaType: string; data: string }) => {
      calls++;
      expect(input).toEqual({ name: "image.png", mediaType: "image/png", data: "cGl4ZWxz" });
      if (fail) throw new Error("offline");
      return { id: `fl_${"a".repeat(32)}`, name: input.name, mediaType: "image/png" as const, size: 6 };
    },
  };
  const runtime: AgentsRuntime = { client, organizationId: "org", principal: "member", denBaseUrl: "https://den.example.test", workspaceId: "workspace", selectedSessionId: "session",
    createSession: async () => null, openSession: () => {}, sessionState: async () => "open", renameSession: () => {} };
  let images!: ReturnType<typeof useAgentImages>;
  function Harness() { images = useAgentImages(runtime, "agent"); return null; }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => { root.render(<Harness />); });
    await act(async () => { await images.onAdd([new File(["pixels"], "image.png", { type: "image/png" })]); });
    expect(images.items).toHaveLength(1);
    expect(images.items[0].url).toBe("data:image/png;base64,cGl4ZWxz");
    const sent = images.items;
    await act(async () => { images.clear(); });
    expect(images.items).toHaveLength(0);
    await act(async () => { images.restore(sent); });
    expect(images.items).toEqual(sent);
    await act(async () => { await images.onAdd([new File(["svg"], "image.svg", { type: "image/svg+xml" })]); });
    expect(calls).toBe(1);
    expect(images.error).toContain("PNG");
    await act(async () => { await images.onAdd(Array(4).fill(new File(["x"], "x.png", { type: "image/png" }))); });
    expect(calls).toBe(1);
    expect(images.error).toContain("4 images");
    await act(async () => { images.onRemove(sent[0].id); });
    expect(images.items).toHaveLength(0);
    fail = true;
    await act(async () => { await images.onAdd([new File(["pixels"], "image.png", { type: "image/png" })]); });
    expect(images.error).toContain("Try again");
    expect(images.busy).toBe(false);
    expect(images.items).toHaveLength(0);
  } finally { await act(async () => root.unmount()); }
});
