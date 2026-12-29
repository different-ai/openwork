import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { moduleSet, moduleView, type ModuleView } from "@openwork/types/modules";
import { compose, createPartHost, PublicPart, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";
import type { ArtifactFileService } from "../src/react-app/domains/session/artifacts/artifact-file-service";

const ownDom = !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
const { artifactDeclarations } = await import("../src/react-app/kernel/modules/manifest-ui");
const { ArtifactGallery } = await import("../src/react-app/domains/dashboard/artifact-gallery");
const { artifactRows, groupArtifacts, selectedArtifact } = await import("../src/react-app/domains/dashboard/artifacts-workspace");
const { ArtifactIcon } = await import("../src/react-app/domains/session/artifacts/artifact-icon");
const { ArtifactPanel } = await import("../src/react-app/domains/session/artifacts/artifact-panel");
const { openTargetFromWorkspaceFile } = await import("../src/react-app/domains/session/artifacts/open-target");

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
  container.remove();
  queries.clear();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDom) await GlobalRegistrator.unregister();
});

function composition(artifacts: UI["artifacts"]) {
  const app: ClientApp = {
    id: "example", version: "1", name: "Example",
    sources: [{
      id: "reviewed", version: "1", name: "Reviewed", digest: "test", files: [], entry: "client.tsx",
      permissions: [], features: { collection: { ui: { artifacts } } },
    }],
  };
  return compose(app, { app, workspaceId: "workspace", recording: false });
}

async function mount(children: ReactNode) {
  const host = createPartHost();
  await act(async () => root.render(<PublicParts environment={{ host }}>
    <QueryClientProvider client={queries}><PlatformProvider value={createDefaultPlatform()}>
      <TooltipProvider>{children}</TooltipProvider>
    </PlatformProvider></QueryClientProvider>
  </PublicParts>));
  return {
    host,
    async apply(artifacts: UI["artifacts"]) {
      const { parts, report } = composition(artifacts);
      expect(report.features[0]?.error).toBeUndefined();
      await act(async () => host.commit(parts));
    },
    restore: () => act(async () => host.commit(new Map())),
  };
}

const registry = moduleView.parse({
  id: "organizer", version: "1", name: "Organizer", hosting: "client", permissions: ["artifacts.style"], reason: "Gallery layout",
  modifications: { "artifacts.search": { placeholder: "Find an item" } },
  actions: [{ id: "list", title: "List", kind: "layout", layout: "list" }, { id: "grid", title: "Grid", kind: "layout", layout: "grid" }],
  placements: [{ target: "artifacts.search", position: "after", action: "list" }],
  surfaces: { artifacts: { layout: "grid" } },
});
const rows = artifactRows([], [], [], ["Budget", "Tasks"].map(title => ({
  id: title.toLowerCase(), title, columns: ["Item", "Value"], rows: [["Private cell", "1"]], origin: "private",
})));

function Gallery({ modules = [registry], previews }: { modules?: ModuleView[]; previews?: Map<string, number> }) {
  const { presentation, searchHint } = artifactDeclarations(modules, { previews });
  const [layout, setLayout] = useState(presentation?.layout);
  const [search, setSearch] = useState("");
  const [id, setId] = useState<string | null>(null);
  return <ModulesContext.Provider value={{ current: () => true, enabled: true, modules, previews, layout: layout ?? null, setLayout, revision: 1, run: async () => "" }}>
    <ArtifactGallery active layout={layout} showLayoutControls searchHint={searchHint} searchInput={null} search={search}
      onSearch={setSearch} loading={false} hasRows groups={groupArtifacts(rows, search)} selected={selectedArtifact(rows, id)}
      detailVisible onSelect={row => setId(row.id)} creating={false} onCreate={() => {}} />
  </ModulesContext.Provider>;
}

function get<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = container): T {
  const element = parent.querySelector<T>(selector);
  if (!element) throw new Error("Expected element " + selector);
  return element;
}

test("competing search replacements leave the native filter usable until a preview is approved", async () => {
  const modules = moduleSet.parse(["alpha", "beta"].map(id => ({
    id, version: "1", name: id, permissions: ["artifacts.style"], reason: "Change the gallery layout",
    actions: [{ id: "grid", title: id + " grid", kind: "layout", layout: "grid" }],
    placements: [{ target: "artifacts.search", position: "replace", action: "grid" }],
  }))).map(module => moduleView.parse({ ...module, hosting: "client" }));
  const search = '[data-public-ui="artifacts.search"]';
  const replacement = '[data-public-ui="registry/beta/placement/0"]';
  for (const ordered of [modules, [...modules].reverse()]) {
    await mount(<Gallery modules={ordered} previews={new Map([["beta", 1]])} />);
    expect(container.querySelector(search)).toBeNull();
    expect(get(replacement).textContent).toBe("beta grid");
    await mount(<Gallery modules={ordered} />);
    expect(container.querySelector("[data-module-action]")).toBeNull();
    const input = get<HTMLInputElement>(search);
    expect(input.placeholder).toBe("Search artifacts");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "bud");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(get("li").textContent).toContain("Budget");
    expect(container.querySelectorAll("li")).toHaveLength(1);
  }
});

test("gallery composition preserves registry placements, native selection and a focused filter when restored", async () => {
  const { host, apply, restore } = await mount(<Gallery />);
  const input = get<HTMLInputElement>('[data-public-ui="artifacts.search"]');
  expect(input.placeholder).toBe("Find an item");
  const placement = get('[data-public-ui="registry/organizer/placement/0"]');
  expect(placement.textContent).toBe("List");
  expect(host.count("artifacts.gallery.collection.row")).toBe(2);
  await act(async () => get('[aria-label="Open Budget"]').click());
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "bud");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.count("artifacts.gallery.collection.row")).toBe(1);
  const seen: unknown[] = [];
  await apply({ gallery: {
    search: { placeholder: "Look up a report" },
    toolbar: { after: [{ id: "filtered", render: ({ searching }) => searching ? <strong>Filtered</strong> : null }] },
    collection: {
      wrap: ({ children, count }) => <article data-count={count}>{children}</article>,
      group: { label: "My reports" },
      row: {
        icon: () => <i data-symbol="" />,
        after: [{ id: "selected", render: props => { seen.push(props); return props.selected ? <b>Selected</b> : null; } }],
      },
    },
  } });
  expect(input.placeholder).toBe("Look up a report");
  expect(get("strong").textContent).toBe("Filtered");
  expect(get('article[data-count="1"] section[aria-label="My reports"] h2').textContent).toBe("My reports");
  expect(get('li [aria-current="true"] [data-symbol]')).toBeDefined();
  expect(get("li b").textContent).toBe("Selected");
  expect(seen.at(-1)).toMatchObject({ kind: "tracker", grid: true, pinned: false, selected: true });
  expect(JSON.stringify(seen)).not.toContain("Budget");
  expect(JSON.stringify(seen)).not.toContain("Private cell");
  await act(async () => placement.click());
  expect(get("[data-artifacts-layout]").getAttribute("data-artifacts-layout")).toBe("list");
  expect(seen.at(-1)).toMatchObject({ grid: false, selected: true });
  input.focus();
  await restore();
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("bud");
  expect(input.placeholder).toBe("Find an item");
  expect(get("li [aria-current=true]").textContent).toBe("Budget");
  expect(get("h2").textContent).toBe("Yours");
  expect(container.querySelector("article, [data-symbol], strong, li b")).toBeNull();
  expect(get('[data-public-ui="registry/organizer/placement/0"]')).toBe(placement);
});

test("the file icon retains the type color and caller sizing through a glyph change and restore", async () => {
  const { apply, restore } = await mount(<ArtifactIcon type="sheet" className="size-5" />);
  const original = container.innerHTML;
  await apply({ fileIcon: { icon: ({ className }) => <i className={className} />, wrap: ({ children, preview }) => <span data-kind={preview}>{children}</span> } });
  const icon = get('span[data-kind="sheet"] i');
  expect(icon.classList.contains("text-green-9")).toBe(true);
  expect(icon.classList.contains("size-5")).toBe(true);
  expect(icon.classList.contains("size-3.5")).toBe(false);
  await restore();
  expect(container.innerHTML).toBe(original);
});

test("panel changes preserve private content, accessible naming, read-only restrictions and live view controls", async () => {
  const target = openTargetFromWorkspaceFile("private/report.md");
  if (!target) throw new Error("Missing file target");
  const unexpected = async () => { throw new Error("Unexpected file operation"); };
  const client: ArtifactFileService = {
    readWorkspaceFile: mock(async () => ({ path: target.value, content: "# Private report", bytes: 16, updatedAt: 1 })),
    downloadWorkspaceFile: unexpected, writeWorkspaceFile: unexpected, writeWorkspaceBinaryFile: unexpected,
  };
  const close = mock(() => {});
  const { host, apply, restore } = await mount(<ArtifactPanel readOnly tabNamesFile client={client}
    sessionId="chat" workspaceRoot="" workspaceId="workspace" onClose={close}
    tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />);
  for (let i = 0; i < 50 && !container.querySelector(".markdown-content"); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  const preview = get(".markdown-content");
  const code = get('[data-testid="file-view-code"]');
  const observed: unknown[] = [];
  await apply({ panel: {
    before: [{ id: "observe", render: props => { observed.push(props); return null; } }],
    heading: { after: [{ id: "metadata", render: props => { observed.push(props); return null; } }] },
    view: { option: { render: ({ mode, native }) => mode === "code" ? "Source" : native } },
    reload: { label: "Refresh report" }, close: { label: "Dismiss report" },
    options: { icon: () => <i data-options="" />, download: { label: "Save a copy" } },
  } });
  expect(observed).toContainEqual({ preview: "markdown", accessibleOnly: true });
  expect(observed).toContainEqual({ preview: "markdown", readOnly: true, editing: false, loading: false, failed: false });
  expect(JSON.stringify(observed)).not.toContain("private");
  expect(JSON.stringify(observed)).not.toContain("report");
  expect(host.count("artifacts.panel.edit")).toBe(0);
  expect(host.count("artifacts.panel.treeToggle")).toBe(0);
  expect(get("h3.sr-only").textContent).toBe("report.md");
  expect(get(".markdown-content")).toBe(preview);
  expect(get('[aria-label="Refresh report"]')).toBeDefined();
  expect(get('[aria-label="Artifact actions"] [data-options]')).toBeDefined();
  const options = get('[aria-label="Artifact actions"]');
  await act(async () => { options.focus(); options.click(); });
  const download = get('[role="menuitem"]', document);
  expect(download.textContent?.trim()).toBe("Save a copy");
  expect(host.count("artifacts.panel.options.reveal")).toBe(0);
  expect(host.count("artifacts.panel.options.openExternal")).toBe(0);
  await act(async () => {
    download.focus();
    download.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(options.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement === options).toBe(true);
  expect(code.textContent).toBe("Source");
  await act(async () => code.click());
  expect(code.getAttribute("aria-pressed")).toBe("true");
  await restore();
  expect(code.textContent).toBe("Code");
  expect(code.getAttribute("aria-pressed")).toBe("true");
  expect(client.readWorkspaceFile).toHaveBeenCalledTimes(1);
  await act(async () => get('[aria-label="Close artifact"]').click());
  expect(close).toHaveBeenCalledTimes(1);
});

test("editing a sheet survives toolbar and panel additions and their removal without a save or refetch", async () => {
  const target = openTargetFromWorkspaceFile("private/table.csv");
  if (!target) throw new Error("Missing sheet target");
  const unexpected = mock(async () => { throw new Error("Unexpected file operation"); });
  const client: ArtifactFileService = {
    readWorkspaceFile: mock(async () => ({ path: target.value, content: "Original", bytes: 8, updatedAt: 1 })),
    downloadWorkspaceFile: unexpected, writeWorkspaceFile: unexpected, writeWorkspaceBinaryFile: unexpected,
  };
  const sheet = <ArtifactPanel client={client} workspaceRoot="" workspaceId="workspace"
    sessionId="chat" onClose={() => {}} tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />;
  const { host, apply, restore } = await mount(
    <PublicPart path="session.layout" required={["transcript", "composer"]}
      value={{ pane: "primary", streaming: false, readOnly: false, slots: { transcript: sheet, composer: <footer /> } }}>
      {({ slots }) => <>{slots.transcript}{slots.composer}</>}
    </PublicPart>
  );
  for (let i = 0; i < 100 && container.querySelector<HTMLInputElement>("td input")?.value !== "Original"; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  const cell = get<HTMLInputElement>("td input");
  expect(cell.value).toBe("Original");
  await act(async () => {
    cell.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(cell, "Draft");
    cell.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await apply({ panel: {
    before: [{ id: "type", render: ({ preview }) => <b>{preview}</b> }],
    toolbar: { after: [{ id: "mode", render: ({ readOnly }) => <i>{readOnly ? "Locked" : "Editable"}</i> }] },
    close: { label: "Close preview" },
  } });
  expect(get("b").textContent).toBe("sheet");
  expect(get("i").textContent).toBe("Editable");
  expect(get('[aria-label="Close preview"]')).toBeDefined();
  expect(get("td input")).toBe(cell);
  expect(document.activeElement).toBe(cell);
  await restore();
  expect(get("td input")).toBe(cell);
  expect(cell.value).toBe("Draft");
  expect(document.activeElement).toBe(cell);
  expect([...container.querySelectorAll("button")].find(button => button.textContent === "Save")?.disabled).toBe(false);
  expect(client.readWorkspaceFile).toHaveBeenCalledTimes(1);
  expect(unexpected).not.toHaveBeenCalled();

  const app = { id: "office", name: "Office", version: "2" };
  const layout = compose({ ...app, sources: [{ ...app, entry: "app.tsx", digest: "approved", files: [], permissions: [],
    features: { tablet: { ui: { session: { layout: { render: ({ native }) => <article>{native}</article> } } } } },
  }] }, { app, workspaceId: "workspace", recording: false });
  await act(async () => host.commit(layout.parts));
  expect(host.deferred("session.layout")).toBe(true);
  expect(container.querySelector("article")).toBeNull();
  expect(get("td input")).toBe(cell);
  expect(cell.value).toBe("Draft");
  expect(client.readWorkspaceFile).toHaveBeenCalledTimes(1);
  const discard = [...container.querySelectorAll("button")].find(button => button.textContent === "Discard");
  if (!discard) throw new Error("Missing discard");
  await act(async () => { discard.click(); });
  expect(host.deferred("session.layout")).toBe(false);
  expect(container.querySelector("article")).not.toBeNull();
  expect(unexpected).not.toHaveBeenCalled();
});

test("untyped contributions cannot replace live panel state or take over private file actions", () => {
  for (const invalid of [{ render: () => null }, { wrap: () => null }, { options: { download: { action: () => {} } } }]) {
    const result = composition({ panel: Object.assign({ heading: {} }, invalid as unknown) });
    expect(result.report.features[0]?.error).toBeDefined();
    expect(result.parts.size).toBe(0);
  }
});
