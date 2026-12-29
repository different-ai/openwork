import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { compose, createPartHost, PublicParts, type ClientApp, type Release, type UI } from "@openwork/ui/modules";
import { review } from "../../../packages/module-host/source/build.mjs";
import { eject } from "../../../packages/module-host/source/eject.mjs";
import { ProviderRow } from "../src/react-app/domains/settings/pages/provider-rows";

const path = "settings.providers.row";
async function loadRow(): Promise<ClientApp> {
  const dir = await mkdtemp(join(tmpdir(), "provider-view-"));
  try {
    await eject(path, join(dir, "row"));
    const config = join(dir, "deployment.json");
    await writeFile(config, JSON.stringify({
      organizationId: "local", apps: [{ id: "office", name: "Office", version: "1.0.0", modules: ["row"] }],
    }));
    const { client } = await review(config);
    const code = client.replace(/from "(react(?:\/jsx-runtime)?)"/g, (_: string, peer: string) =>
      "from " + JSON.stringify(import.meta.resolve(peer)));
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try {
      const { default: load } = await import(url);
      const release: Release = await load("office");
      return release.apps[0];
    } finally {
      URL.revokeObjectURL(url);
    }
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

const owned = await loadRow();
type Row = NonNullable<NonNullable<NonNullable<UI["settings"]>["providers"]>["row"]>;
function plan(row?: Row, renderer?: string) {
  const sources = [...owned.sources];
  if (row) sources.push({
    id: "extra", name: "Extra", version: "1.0.0", digest: "test", entry: "row.tsx", files: [], permissions: [],
    features: {}, exports: { settings: { providers: { row } } },
  });
  const app = { ...owned, sources };
  const choose = renderer ? { [path + ".render"]: renderer } : {};
  const result = compose(app, { app, workspaceId: "test", recording: false }, { choose });
  expect(result.report.features.every(feature => !feature.error)).toBe(true);
  return result.parts;
}

let container: HTMLElement, root: Root, host: ReturnType<typeof createPartHost>;
let ownsDom: boolean, previous: unknown;
beforeEach(() => {
  ownsDom = !GlobalRegistrator.isRegistered;
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  host = createPartHost();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

test.each([false, true])("the ejected provider matches native markup and keeps focused actions during child edits, audience %p", async audience => {
  const signIn = mock(() => {});
  const ref = createRef<HTMLButtonElement>();
  await act(async () => root.render(<PublicParts environment={{ host }}>
    <ProviderRow providerId="example" scope="organization" name="Native" audience={audience}
      modelCount={3} quota={<em>Quota</em>} tile={<i>Tile</i>} status="Sign in required" meta="Details" aside="3 models"
      actions={<button ref={ref} onClick={signIn}>Sign in</button>} />
  </PublicParts>));
  const native = container.innerHTML;
  const initial = plan();
  const owner = initial.get(path)?.render;
  if (!owner) throw new Error("The ejected row failed to load");
  expect(owner.owner).toBe("my-provider-row/layout");
  await act(async () => host.commit(initial));
  expect(host.errors(path)).toBe(0);
  expect(container.innerHTML).toBe(native);
  const button = ref.current;
  if (!button) throw new Error("Missing sign-in control");
  button.focus();
  const edit: Row = {
    label: "Reviewed",
    usage: { after: [{ id: "usage", render: ({ modelCount, quota }) => <b>{modelCount} available {quota}</b> }] },
  };
  await act(async () => host.commit(plan(edit)));
  expect(container.textContent).toContain("Reviewed");
  expect(container.querySelector("b")?.textContent).toBe("3 available Quota");
  expect(container.querySelector("b")?.closest(".hidden")).toBeNull();
  expect(container.textContent?.includes("Details")).toBe(!audience);
  expect(container.textContent?.includes("3 models")).toBe(!audience);
  expect(document.activeElement).toBe(button);
  await act(async () => host.commit(initial));
  expect(ref.current).toBe(button);
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
  expect(signIn).toHaveBeenCalledTimes(1);
  await act(async () => host.commit(plan(edit, "openwork")));
  expect(host.count(owner.id)).toBe(0);
  expect(container.querySelector("em")?.textContent).toBe("Quota");
  await act(async () => host.commit(new Map()));
  expect(container.innerHTML).toBe(native);
});

test.each(["status", "actions", "duplicate"])("a bad replacement restores private props and protected controls for %s", async missing => {
  const custom: Row = { render: props => {
    const { status, actions } = props.slots;
    return <article data-fields={Object.keys(props).join(",")}>
      {missing === "status" ? null : status}
      {missing === "actions" ? null : actions}
      {missing === "duplicate" ? <div>{actions}</div> : null}
    </article>;
  } };
  const parts = plan(custom, "extra/main");
  const row = (both: boolean) => <PublicParts environment={{ host }} plan={parts}>
    <ProviderRow providerId="example" scope="device" name="Example" className="px-1" testId="private-row"
      status={both || missing === "actions" ? "Managed" : null}
      actions={both || missing === "status" ? <button disabled>Manage</button> : null} />
  </PublicParts>;
  await act(async () => root.render(row(false)));
  const article = container.querySelector("article");
  expect(article).toBeTruthy();
  expect(host.errors(path)).toBe(0);
  expect(article?.dataset.fields).not.toMatch(/className|mergeClassName|testId/);
  await act(async () => root.render(row(true)));
  expect(host.errors(path)).toBe(1);
  expect(container.querySelector("article")).toBeNull();
  const restored = container.querySelector('[data-testid="private-row"]');
  expect(restored?.classList.contains("px-1")).toBe(true);
  expect(restored?.classList.contains("px-4")).toBe(false);
  expect(restored?.textContent).toContain("Managed");
  expect(restored?.querySelectorAll("button:disabled")).toHaveLength(1);
});
