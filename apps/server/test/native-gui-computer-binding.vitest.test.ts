import { afterEach, beforeEach, expect, test, vi } from "vitest";
import nativeContext from "../src/opencode-plugins/openwork-context-v2.js";

const bridge = vi.hoisted(() => vi.fn());
vi.mock("../src/opencode-plugins/approval-loopback-fetch.js", () => ({ approvalLoopbackFetch: bridge }));

type Context = Parameters<typeof nativeContext.setup>[0];
type Editor = Parameters<Parameters<Context["tool"]["transform"]>[0]>[0];
type NativeTool = Parameters<Editor["add"]>[0];
const browser = { url: "http://127.0.0.1:9/browser", token: "browser" };
const sandbox = { url: "http://127.0.0.1:9/sandbox", token: "sandbox" };
const root = { location: { directory: "/root-workspace" } };
const cleanups: (() => Promise<void>)[] = [];

async function setup(options: { get?: NonNullable<NonNullable<Context["session"]>["get"]>; checkBinding?: boolean } = {}) {
  const tools = new Map<string, NativeTool>();
  const stop = await nativeContext.setup({
    options: { url: "http://127.0.0.1:9/read", token: "read", browser, ...(options.checkBinding === false ? {} : { sandbox }) },
    location: { directory: "/child-workspace" },
    session: {
      get: options.get ?? (async ({ sessionID }) => sessionID === "child" ? { parentID: "root", title: "Child agent" } : root),
      async hook() { return { async dispose() {} }; },
    },
    tool: {
      async transform(register) { register({ add: tool => tools.set(tool.name, tool) }); return { async dispose() {} }; },
      async hook() { return { async dispose() {} }; },
    },
    skill: { async transform() { return { async dispose() {} }; }, async reload() {} },
  });
  cleanups.push(stop);
  return (name: string, sessionID = "child") => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Missing ${name}`);
    return tool.execute({}, { sessionID, signal: new AbortController().signal });
  };
}

const calledBridge = (url: string) => bridge.mock.calls.some(([destination]) => destination === url);
beforeEach(() => { bridge.mockReset(); });
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

test("a bound child or root chat cannot use the local native GUI bridge", async () => {
  bridge.mockImplementation(async () => Response.json({ binding: { id: "rdv_remote", provider: "openwork_desktop" } }));
  const run = await setup();
  for (const name of ["computer_open", "computer_act", "computer_run", "computer_close", ...(process.platform === "win32" ? [] : ["computer_script"])]) {
    await expect(run(name)).rejects.toThrow("Desktop app tools aren't available on the selected computer");
  }
  await expect(run("computer_act", "root")).rejects.toThrow("Nothing ran on this computer");
  expect(calledBridge(browser.url)).toBe(false);
  expect(bridge).toHaveBeenCalledWith(sandbox.url, expect.objectContaining({
    body: JSON.stringify({ operation: "computer-binding", directory: "/root-workspace", sessionId: "root" }),
  }));
});

test.each([null, { id: "local-sandbox", provider: "microsandbox" }])("a local binding (%j) preserves native GUI access, including child chat attribution", async binding => {
  bridge.mockImplementation(async url => url === sandbox.url ? Response.json({ binding }) : Response.json({ content: [] }));
  const run = await setup();
  await expect(run("computer_act")).resolves.toEqual({ content: [] });
  expect(bridge).toHaveBeenLastCalledWith(browser.url, expect.objectContaining({
    body: JSON.stringify({ name: "computer_act", input: {}, sessionId: "child", rootSessionId: "root", agentName: "Child agent" }),
  }));
});

test("a chat switched from local to remote cannot reuse its open local GUI session", async () => {
  let binding: { id: string; provider: string } | null = null;
  bridge.mockImplementation(async url => url === sandbox.url ? Response.json({ binding }) : Response.json({ content: [] }));
  const run = await setup();
  await run("computer_open");
  binding = { id: "rdv_remote", provider: "openwork_desktop" };
  await expect(run("computer_act")).rejects.toThrow("Desktop app tools aren't available on the selected computer");
  binding = null;
  await run("computer_act");
  expect(bridge.mock.calls.map(([url]) => url)).toEqual([sandbox.url, browser.url, sandbox.url, sandbox.url, browser.url]);
});

test("missing ancestry, a failed lookup, or an invalid response never falls back to the native GUI bridge", async () => {
  const orphan = await setup({ get: async () => undefined });
  await expect(orphan("computer_act")).rejects.toThrow("couldn't check where this chat runs");
  expect(bridge).not.toHaveBeenCalled();
  const run = await setup();
  bridge.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json({})).mockRejectedValueOnce(new Error("unavailable"));
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(run("computer_act")).rejects.toThrow("couldn't check where this chat runs");
  }
  expect(calledBridge(browser.url)).toBe(false);
});

test("built-in browser tools and native GUI without computer routing are unchanged", async () => {
  bridge.mockImplementation(async () => Response.json({ content: [] }));
  await expect((await setup())("browser_act")).resolves.toEqual({ content: [] });
  await expect((await setup({ checkBinding: false }))("computer_act")).resolves.toEqual({ content: [] });
  expect(calledBridge(sandbox.url)).toBe(false);
});
