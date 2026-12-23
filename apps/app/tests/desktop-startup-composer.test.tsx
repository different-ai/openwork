/** @jsxImportSource react */
import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { BootStateProvider, useBootState, useStartupComposer } = await import("../src/react-app/shell/boot-state");
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

test("only the mounted startup editor can reveal the shell and it stays focused across runtime and route readiness", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let boot!: ReturnType<typeof useBootState>;
  function Shell({ eligible, mounted }: { eligible: boolean; mounted: boolean }) {
    boot = useBootState();
    const startupRef = useStartupComposer(eligible);
    return mounted ? <div ref={startupRef}>
      <div contentEditable data-composer-editor />
      <button disabled={Boolean(startupRef)}>Send</button>
    </div> : null;
  }
  const render = (eligible: boolean, mounted: boolean) => act(async () => {
    root.render(<BootStateProvider><Shell eligible={eligible} mounted={mounted} /></BootStateProvider>);
  });
  try {
    await render(true, true);
    expect(boot.startupComposerMounted).toBe(false);
    await render(false, true);
    await act(async () => boot.setPhase("starting-engine"));
    expect(boot.startupComposerMounted).toBe(false);
    await render(true, false);
    expect(boot.startupComposerMounted).toBe(false);
    await render(true, true);
    expect(boot.startupComposerMounted).toBe(true);
    const editor = container.querySelector<HTMLElement>("[data-composer-editor]")!;
    expect(document.activeElement === editor).toBe(true);
    editor.textContent = "Still typing";
    expect(container.querySelector("button")?.disabled).toBe(true);
    await act(async () => boot.setError("Could not start the local engine."));
    expect(boot.phase).toBe("error");
    expect(container.querySelector("button")?.disabled).toBe(true);
    await act(async () => boot.setPhase("starting-engine"));
    await act(async () => boot.markReady());
    expect(container.querySelector("button")?.disabled).toBe(true);
    await act(async () => boot.markRouteReady());
    expect(container.querySelector("button")?.disabled).toBe(false);
    expect(boot.startupComposerMounted).toBe(false);
    expect(document.activeElement === editor).toBe(true);
    expect(editor.textContent).toBe("Still typing");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
