import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UIMessage } from "ai";
import { act } from "react";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("a link in an agent's chat opens through the chat's own link handler, like any other chat", async () => {
  const { RemoteTranscriptView } = await import("../src/react-app/design-system/readonly-transcript-view");
  const { OpenTargetProvider } = await import("../src/lib/target-provider");
  const { PlatformProvider } = await import("../src/react-app/kernel/platform");
  const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
  const opened: string[] = [];
  const messages: UIMessage[] = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "Look at https://www.linkedin.com/in/someone" }] },
    { id: "a1", role: "assistant", parts: [{ type: "text", text: "Here is the [profile](https://www.linkedin.com/in/someone)." }] },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);
  try {
    await act(async () => {
      root.render(
        <PlatformProvider value={{ platform: "web" }}>
          <LocalProvider>
            <OpenTargetProvider sessionId="ses_agent" onOpenTarget={(target) => { opened.push(target.value); }}>
              <RemoteTranscriptView threadKey="agent" messages={messages} running={false} showThinking={false} developerMode={false} />
            </OpenTargetProvider>
          </LocalProvider>
        </PlatformProvider>,
      );
    });
    await act(async () => { await Bun.sleep(30); });
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a[href*='linkedin.com']")];
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
    }
    expect(opened.length).toBe(links.length);
    expect(opened.every((value) => value.includes("linkedin.com/in/someone"))).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
