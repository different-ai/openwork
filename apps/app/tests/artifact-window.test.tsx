import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register({ url: "https://app.example/" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
let enabled = true;
let identityVerified = true;
let opened: { onReady: (slot: HTMLElement) => void; onClosed: () => void } | null = null;
let disposed = 0;

mock.module("@/react-app/infra/floating-window", () => ({
  canFloat: () => true,
  openFloatingWindow: (options: NonNullable<typeof opened>) => {
    opened = options;
    return () => { disposed += 1; };
  },
}));
mock.module("../src/react-app/domains/apps/use-apps", () => ({
  useAppsIdentity: () => ({ identityVerified, principalId: "member", scope: ["den", "org"] }),
}));
mock.module("../src/react-app/domains/cloud/use-org-feature", () => ({
  useOrgFeatureState: () => ({ enabled, resolved: true }),
}));

const { ArtifactWindow } = await import("../src/react-app/shell/artifact-window");
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const server = createOpenworkServerClient({ baseUrl: "https://workspace.example" });
let root: Root | undefined;

function fixture(platform = "darwin") {
  Reflect.set(window, "__OPENWORK_ELECTRON__", { meta: { platform } });
  const container = document.createElement("div");
  document.body.append(container);
  const renderer = createRoot(container);
  root = renderer;
  const render = (artifactKey = "example") => act(() => renderer.render(<WorkspaceProvider
    client={null} workspaceId="workspace" selectedWorkspaceRoot="/workspace" openworkServerClient={server}>
    <TooltipProvider>
      <ArtifactWindow title="Example artifact" artifactKey={artifactKey}>
        {(control) => <><p>Example preview</p>{control}</>}
      </ArtifactWindow>
    </TooltipProvider>
  </WorkspaceProvider>));
  const trigger = () => container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]');
  return { container, render, trigger };
}

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  opened = null;
  disposed = 0;
  enabled = true;
  identityVerified = true;
});
afterAll(() => { mock.restore(); return GlobalRegistrator.unregister(); });

test("keeps the preview docked without eligibility or when the flag is off", async () => {
  const { container, render, trigger } = fixture("linux");
  await render();
  expect(trigger()).toBeNull();
  expect(container.textContent).toContain("Example preview");
  Reflect.set(window, "__OPENWORK_ELECTRON__", { meta: { platform: "darwin" } });
  identityVerified = false;
  await render();
  expect(trigger()).toBeNull();
  identityVerified = true;
  enabled = false;
  await render();
  expect(trigger()?.getAttribute("aria-disabled")).toBe("true");
  await act(() => trigger()?.click());
  expect(opened).toBeNull();
});

test("moves the preview, redocks on close, and closes the window when the switch goes off", async () => {
  const { container, render, trigger } = fixture();
  const popup = document.implementation.createHTMLDocument("Artifact");
  const slot = popup.body.appendChild(popup.createElement("div"));
  await render();
  await act(() => trigger()?.click());
  expect(container.textContent).toContain("Example preview");
  await act(() => opened?.onReady(slot));
  expect(container.textContent).not.toContain("Example preview");
  expect(container.textContent).toContain("Focus window");
  expect(slot.textContent).toContain("Example preview");
  await act(() => opened?.onClosed());
  expect(container.textContent).toContain("Example preview");
  expect(slot.textContent).toBe("");
  await act(() => trigger()?.click());
  await act(() => opened?.onReady(slot));
  enabled = false;
  await render();
  expect(disposed).toBe(1);
  expect(slot.textContent).toBe("");
  expect(container.textContent).toContain("Example preview");
});

test("closes an open artifact window when the selected artifact changes", async () => {
  const { container, render, trigger } = fixture();
  const popup = document.implementation.createHTMLDocument("Artifact");
  const slot = popup.body.appendChild(popup.createElement("div"));
  await render();
  await act(() => trigger()?.click());
  await act(() => opened?.onReady(slot));
  await render("another");
  expect(disposed).toBe(1);
  expect(slot.textContent).toBe("");
  expect(container.textContent).toContain("Example preview");
});
