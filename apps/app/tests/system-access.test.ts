import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
const { systemAccess } = await import("../src/react-app/kernel/modules/system-access");
afterAll(() => {
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  Reflect.deleteProperty(navigator, "userActivation");
  Reflect.deleteProperty(document, "hidden");
  return GlobalRegistrator.unregister();
});

function fixture(decisions: boolean[], placement = "local") {
  const controller = new AbortController();
  const commands: unknown[][] = [];
  const prompts: string[] = [];
  let reads = 0;
  const gesture = { isActive: true };
  Object.defineProperty(navigator, "userActivation", { value: gesture, configurable: true });
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    meta: { platform: "darwin" },
    async invokeDesktop(command: string, ...args: string[]) {
      commands.push([command, ...args]);
      if (command === "computerStatus") return {
        placement, enabled: true, entry: { name: "OpenWork Computer Use", ours: true }, targetId: "local",
        readiness: "setup-required", permissions: { accessibility: ++reads >= 3, screenRecording: false },
      };
      if (command === "computerSetup") return { setupId: "guide-1" };
    },
  });
  const stages: string[] = [];
  const access = systemAccess("Demo", { accessibility: "Check app navigation" }, () => true, controller.signal, (guide, signal) => {
    prompts.push(`${guide.permission} for ${guide.name} via ${guide.helper}`);
    const closed = new AbortController();
    signal.addEventListener("abort", () => closed.abort(), { once: true });
    return { started: Promise.resolve(decisions.shift() ?? false), closed: closed.signal, close: () => closed.abort(),
      show: stage => { stages.push(stage); if (stage === "waiting" && decisions.shift() === false) closed.abort(); } };
  }, async () => {});
  return { stages, commands, prompts, access, controller, gesture };
}

test("only declared permissions, current users, user gestures and this Mac are eligible", async () => {
  const f = fixture([], "remote");
  expect(await f.access.request("screenRecording")).toMatchObject({ reason: "undeclared" });
  f.gesture.isActive = false;
  expect(await f.access.request("accessibility")).toMatchObject({ reason: "gesture" });
  expect(f.commands).toEqual([]);
  f.gesture.isActive = true;
  expect(await f.access.request("accessibility")).toMatchObject({ reason: "unsupported" });
  expect(f.prompts).toEqual([]);
  f.controller.abort();
  expect(await f.access.request("accessibility")).toMatchObject({ reason: "revoked" });
});

test("the guide notices the grant by itself and never treats opening Settings as success", async () => {
  const f = fixture([true]);
  expect(await f.access.request("accessibility")).toEqual({ ok: true });
  expect(f.prompts).toEqual(["accessibility for Demo via OpenWork Computer Use"]);
  expect(f.stages).toEqual(["waiting", "on"]);
  expect(f.commands).toEqual([["computerStatus"], ["computerSetup", "accessibility", "single"], ["computerStatus"], ["computerStatus"], ["computerDismissSetup", "guide-1"]]);
  expect(await f.access.request("accessibility")).toEqual({ ok: true });
  expect(f.prompts).toHaveLength(1);
});

test("cancellation never opens the guide or dismisses a different setup", async () => {
  const f = fixture([false]);
  expect(await f.access.request("accessibility")).toMatchObject({ reason: "cancelled" });
  expect(f.commands).toEqual([["computerStatus"]]);
  const g = fixture([true, false]);
  expect(await g.access.request("accessibility")).toMatchObject({ reason: "cancelled" });
  expect(g.commands.at(-1)).toEqual(["computerDismissSetup", "guide-1"]);
});
