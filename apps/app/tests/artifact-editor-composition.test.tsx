import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { UI } from "@openwork/ui/modules";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { buildZip, utf8Bytes } from "@openwork/workbook";

const ownDom = !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditorView } = await import("@codemirror/view");
const { undo, redo } = await import("@codemirror/commands");
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { ArtifactSpreadsheetEditor } = await import("../src/react-app/domains/session/artifacts/artifact-spreadsheet-editor");
const { ArtifactTextEditor } = await import("../src/react-app/domains/session/artifacts/artifact-text-editor");
const { ArtifactOfficePreview } = await import("../src/react-app/domains/session/artifacts/artifact-office-preview");
const { HTMLPreview, PlainText, PreviewError, PreviewUnavailable, OfficePreviewLoading } = await import("../src/react-app/domains/session/artifacts/preview");

let container: HTMLDivElement;
let root: Root;
let queries: QueryClient;
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  queries.clear();
  container.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDom) await GlobalRegistrator.unregister();
});

type EditorChange = NonNullable<UI["artifacts"]>["editor"];
function plan(editor: EditorChange) {
  const app = { id: "office", version: "1", name: "Office" };
  return compose({ ...app, sources: [{
    id: "reviewed", version: "1", name: "Reviewed", digest: "test", files: [], entry: "client.tsx", permissions: [],
    features: { files: { ui: { artifacts: { editor } } } },
  }] }, { app, workspaceId: "workspace", recording: false });
}

async function mount(children: ReactNode) {
  let holds = 0;
  const host = createPartHost(undefined, undefined, () => {
    holds++;
    return () => { holds--; };
  });
  const environment = { host };
  const platform = createDefaultPlatform();
  const draw = (node: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment}>
      <QueryClientProvider client={queries}><PlatformProvider value={platform}>{node}</PlatformProvider></QueryClientProvider>
    </PublicParts>,
  ));
  await draw(children);
  return {
    draw, host, holds: () => holds,
    apply: async (change?: EditorChange) => {
      const { parts, report } = plan(change);
      expect(report.features[0]?.error).toBeUndefined();
      await act(async () => host.commit(parts));
    },
  };
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 100 && !ready(); i++) await act(async () => { await Bun.sleep(5); });
  expect(ready()).toBe(true);
}

function button(name: string) {
  const match = [...container.querySelectorAll("button")].find(item => item.textContent.trim() === name);
  if (!match) throw new Error("Missing button " + name);
  return match;
}

test("a live draft survives sheet contributions, a failed save and restoration, with one layout hold until discard", async () => {
  const pending = Promise.withResolvers<void>();
  const save = mock(() => pending.promise);
  const { apply, holds, host } = await mount(<ArtifactSpreadsheetEditor name="private.csv" content={{ kind: "text", data: "Original" }}
    onSave={save} onSaveStateChange={() => {}} />);
  await until(() => container.querySelector("input")?.value === "Original");
  const cell = container.querySelector("input");
  if (!cell) throw new Error("Missing cell");
  expect(holds()).toBe(0);
  await act(async () => {
    cell.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(cell, "Draft");
    cell.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(holds()).toBe(1);
  const action = mock(({ invoke }: { invoke: () => void }) => { invoke(); invoke(); });
  await apply({ spreadsheet: {
    grid: { before: [{ id: "size", render: props => <output>{JSON.stringify(props)}</output> }] },
    toolbar: {
      addRow: { label: "Add row", icon: () => <i />, action },
      addColumn: { render: ({ invoke, disabled }) => <button onClick={invoke} disabled={disabled}>Add field</button> },
      discard: { label: "Revert" }, save: { label: "Write changes" },
    },
    saveFailed: { after: [{ id: "retry", render: () => <b>Try again</b> }] },
  } });
  expect(document.activeElement).toBe(cell);
  expect(button("Add row").querySelector("i")).not.toBeNull();
  await act(async () => button("Add row").click());
  await act(async () => button("Add field").click());
  expect(action).toHaveBeenCalledTimes(1);
  expect(container.querySelectorAll("input")).toHaveLength(4);
  expect(host.count("artifacts.editor.spreadsheet.grid")).toBe(1);
  expect(JSON.parse(container.querySelector("output")?.textContent ?? "null")).toEqual({ readOnly: false, editsLocked: false, rows: 2, columns: 2 });
  await act(async () => button("Write changes").click());
  await until(() => save.mock.calls.length === 1 && cell.disabled);
  expect(button("Saving").disabled).toBe(true);
  expect(button("Revert").disabled).toBe(true);
  expect(button("Add row").disabled).toBe(true);
  expect(button("Add field").disabled).toBe(true);
  expect(holds()).toBe(1);
  await act(async () => pending.reject(new Error("Private failure")));
  await until(() => Boolean(container.querySelector('[role="alert"]')));
  expect(container.textContent).toContain("Try again");
  expect(container.textContent).not.toContain("Private failure");
  await apply();
  expect(container.querySelector("input")).toBe(cell);
  expect(cell.value).toBe("Draft");
  expect(button("Save").disabled).toBe(false);
  expect(holds()).toBe(1);
  await act(async () => button("Discard").click());
  expect(cell.value).toBe("Original");
  expect(container.querySelectorAll("input")).toHaveLength(1);
  expect(holds()).toBe(0);
  expect(save).toHaveBeenCalledTimes(1);
});

test("discarding after a failed save releases the layout hold even without a save-state listener", async () => {
  const pending = Promise.withResolvers<void>();
  const { holds } = await mount(<ArtifactSpreadsheetEditor name="sheet.csv" content={{ kind: "text", data: "Original" }} onSave={() => pending.promise} />);
  await until(() => container.querySelector("input")?.value === "Original");
  await act(async () => button("Row").click());
  await act(async () => button("Save").click());
  await until(() => container.textContent?.includes("Saving") === true);
  await act(async () => pending.reject(new Error("Save failed")));
  await until(() => !button("Discard").disabled);
  expect(holds()).toBe(1);
  await act(async () => button("Discard").click());
  expect(container.querySelectorAll("tr")).toHaveLength(1);
  expect(holds()).toBe(0);
});

test("read-only sheets do not mount edit controls and reject retained actions after permission changes", async () => {
  const content = { kind: "text", data: "Private" } as const;
  const sheet = (writable: boolean) => <ArtifactSpreadsheetEditor name="file.csv" content={content} onSave={writable ? () => {} : undefined} />;
  const { apply, draw, host } = await mount(sheet(true));
  let stale: (() => void) | undefined;
  await apply({ spreadsheet: { toolbar: { addRow: { render: ({ invoke, native }) => { stale = invoke; return native; } } } } });
  await until(() => Boolean(stale));
  await draw(sheet(false));
  await act(async () => { stale?.(); });
  expect(container.querySelectorAll("tr")).toHaveLength(1);
  expect(container.querySelector("input")?.readOnly).toBe(true);
  expect(container.querySelector("button")).toBeNull();
  expect(host.count("artifacts.editor.spreadsheet.toolbar.addRow")).toBe(0);
});

test("text contributions preserve CodeMirror selection, history and document ownership", async () => {
  const change = mock((value: string) => value);
  const { apply } = await mount(<ArtifactTextEditor language="markdown" value="Start" onChange={change} />);
  const node = container.querySelector<HTMLElement>(".cm-editor");
  const view = node && EditorView.findFromDOM(node);
  if (!view) throw new Error("Missing text view");
  await act(async () => {
    view.dispatch({ changes: { from: 5, insert: " draft" }, selection: { anchor: 6, head: 11 } });
  });
  await apply({ text: { before: [{ id: "mode", render: props => <output>{JSON.stringify(props)}</output> }] } });
  expect(container.querySelector("output")?.textContent).toBe('{"language":"markdown"}');
  expect(container.querySelector(".cm-editor")).toBe(node);
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("draft");
  await act(async () => { expect(undo(view)).toBe(true); });
  expect(view.state.doc.toString()).toBe("Start");
  await apply();
  await act(async () => { expect(redo(view)).toBe(true); });
  expect(view.state.doc.toString()).toBe("Start draft");
  expect(change).toHaveBeenCalledTimes(3);
  expect(container.querySelector(".cm-editor")).toBe(node);
});

test("web formatting item ownership leaves the native command and selection intact", async () => {
  const change = mock((value: string) => value);
  const { apply } = await mount(<ArtifactTextEditor language="markdown" value="Draft" onChange={change} />);
  const node = container.querySelector<HTMLElement>(".cm-editor");
  const view = node && EditorView.findFromDOM(node);
  if (!node || !view) throw new Error("Missing text view");
  await apply({ text: { formatMenu: { item: {
    render: ({ command, native }) => command === "bold" ? <b>Strong</b> : native,
  } } } });
  await act(async () => {
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    node.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 10, clientY: 10 }));
  });
  await until(() => Boolean(document.querySelector('[role="menuitem"] b')));
  const item = document.querySelector<HTMLElement>('[role="menuitem"] b');
  expect(item?.textContent).toBe("Strong");
  await act(async () => item?.click());
  expect(change).toHaveBeenCalledWith("**Draft**");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("Draft");
  await apply();
  expect(container.querySelector(".cm-editor")).toBe(node);
});

test("preview additions receive only public metadata and retain the same sandboxed frame through restore", async () => {
  const { apply } = await mount(<>
    <HTMLPreview type="text" content="<p>Private HTML</p>" title="Private title" />
    <PlainText content="Private body" />
    <PreviewError message="Private error" />
    <PreviewUnavailable />
    <OfficePreviewLoading visual />
  </>);
  const frame = container.querySelector("iframe");
  const extra = { id: "metadata", render: (props: object) => <output>{JSON.stringify(props)}</output> };
  await apply({
    preview: {
      html: { after: [extra] }, plainText: { after: [extra] }, error: { after: [extra] },
      unavailable: { label: "Use your file viewer" },
    },
    office: { loading: { label: "Opening document" } },
  });
  expect([...container.querySelectorAll("output")].map(el => el.textContent)).toEqual(['{"kind":"text"}', "{}", "{}"]);
  expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
  expect(container.querySelector("iframe")).toBe(frame);
  expect(container.textContent).toContain("Use your file viewer");
  expect(container.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Opening document");
  await apply();
  expect(container.querySelector("iframe")).toBe(frame);
  expect(container.textContent).toContain("Preview unavailable.");
});

test("Office slide heading replacement preserves the native slide and receives no document bytes", async () => {
  const bytes = new Uint8Array(await buildZip([{
    name: "ppt/slides/slide1.xml", data: utf8Bytes("<p:sld><a:p><a:t>Draft slide</a:t></a:p></p:sld>"),
  }])).buffer;
  const { apply } = await mount(<ArtifactOfficePreview format="pptx" bytes={bytes} />);
  await until(() => Boolean(container.textContent?.includes("Draft slide")));
  const slide = container.querySelector("li");
  await apply({ office: {
    before: [{ id: "format", render: props => <output>{JSON.stringify(props)}</output> }],
    slideNumber: { render: ({ number, count }) => <b>{number} of {count}</b> },
  } });
  expect(container.querySelector("output")?.textContent).toBe('{"format":"pptx"}');
  expect(container.querySelector("b")?.textContent).toBe("1 of 1");
  expect(container.querySelector("li")).toBe(slide);
  await apply();
  expect(container.querySelector("li")?.textContent).toContain("Slide 1");
  expect(container.textContent).toContain("Draft slide");
});

test("untyped changes cannot replace editor state, alter a sandbox or intercept save and discard", () => {
  const invalidChanges: object[] = [
    { text: { render: () => null } }, { code: { wrap: () => null } },
    { preview: { html: { render: () => null } } }, { preview: { html: { sandbox: "allow-same-origin" } } },
    { spreadsheet: { grid: { render: () => null } } }, { spreadsheet: { toolbar: { save: { action: () => {} } } } },
    { spreadsheet: { toolbar: { discard: { action: () => {} } } } },
  ];
  for (const invalid of invalidChanges) {
    const { parts, report } = plan(Object.assign({ office: {} }, invalid));
    expect(report.features[0]?.error).toBeDefined();
    expect(parts.size).toBe(0);
  }
});
