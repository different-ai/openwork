/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Root } from "react-dom/client";

const ownedDom = !GlobalRegistrator.isRegistered;
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/", settings: {
  disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true, handleDisabledFileLoadingAsSuccess: true,
} });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { createOpenworkServerClient, OpenworkServerError } = await import("../src/app/lib/openwork-server");
const { openTargetFromWorkspaceFile } = await import("../src/react-app/domains/session/artifacts/open-target");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { ArtifactPanel } = await import("../src/react-app/domains/session/artifacts/artifact-panel");
const { runnablePage } = await import("../src/react-app/domains/session/artifacts/runnable-page");

const page = `<!DOCTYPE html><html><head><title>Lumen</title>
<link rel="stylesheet" href="style.css?v=2"><link rel="stylesheet" media="print" href="../shared/print.css"><link rel="stylesheet" href="https://example.com/font.css">
<link rel="stylesheet" href="/root.css"><link rel="icon" href="icon.png">
</head><body><h1>Lumen</h1><script src="./js/script.js"></script><script src="//cdn.example.com/lib.js"></script><script>window.inline = 1</script></body></html>`;
const files: Record<string, string> = {
  "site/index.html": page,
  "site/style.css": "h1 { color: rebeccapurple }",
  "shared/print.css": "h1 { color: black }",
  "site/js/script.js": 'document.title = "</script><b>ran"',
};

let container: HTMLDivElement;
let root: Root;
let queries: QueryClient;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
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
  if (ownedDom) await GlobalRegistrator.unregister();
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
async function eventually(check: () => void) {
  for (let attempt = 0; ; attempt += 1) {
    try { check(); return; }
    catch (error) { if (attempt === 100) throw error; }
    await settle();
  }
}

test("a page's own stylesheets and scripts are inlined from beside it, and everything else is left alone", async () => {
  const asked: string[] = [];
  const html = await runnablePage(page, "site/index.html", async path => {
    asked.push(path);
    const text = files[path];
    if (text === undefined) throw new Error("missing");
    return text;
  });
  expect(asked.sort()).toEqual(["shared/print.css", "site/js/script.js", "site/style.css"]);
  const result = new DOMParser().parseFromString(html, "text/html");
  expect([...result.querySelectorAll("style")].map(style => [style.getAttribute("media"), style.textContent])).toEqual([
    [null, files["site/style.css"]], ["print", files["shared/print.css"]],
  ]);
  expect([...result.querySelectorAll("link")].map(link => link.getAttribute("href"))).toEqual(["https://example.com/font.css", "/root.css", "icon.png"]);
  expect([...result.querySelectorAll("script")].map(script => script.getAttribute("src"))).toEqual([null, "//cdn.example.com/lib.js", null]);
  expect(html).toContain('document.title = "<\\/script><b>ran"');
  expect(result.querySelector("b")).toBeNull();
});

test("a reference cannot climb out of the workspace, and absolute file paths keep their folder", async () => {
  const asked: string[] = [];
  const read = async (path: string) => { asked.push(path); return "x"; };
  await runnablePage('<link rel="stylesheet" href="../../secrets.css"><script src="..\\..\\x.js"></script><script src="a/../../../b.js"></script>', "site/index.html", read);
  expect(asked).toEqual([]);
  await runnablePage('<script src="a/../../b.js"></script>', "site/index.html", read);
  expect(asked.splice(0)).toEqual(["b.js"]);
  await runnablePage('<link rel="stylesheet" href="../theme.css"><script src="app.js"></script>', "/shared/site/index.html", read);
  expect(asked.sort()).toEqual(["/shared/site/app.js", "/shared/theme.css"]);
});

test("a page with nothing to inline, or whose files cannot be read, is shown as written", async () => {
  expect(await runnablePage("<h1>Hi</h1>", "index.html", async () => { throw new Error("unused"); })).toBe("<h1>Hi</h1>");
  expect(await runnablePage(page, "site/index.html", async () => { throw new Error("offline"); })).toBe(page);
});

async function openPage(runPages: boolean | undefined) {
  const server = createOpenworkServerClient({ baseUrl: "https://worker.example.test" });
  const readWorkspaceFile = mock<typeof server.readWorkspaceFile>(async (_workspace, path) => {
    const content = files[path];
    if (content === undefined) throw new OpenworkServerError(404, "not_found", "File not found");
    return { path, content, bytes: content.length, updatedAt: 10 };
  });
  const target = openTargetFromWorkspaceFile("site/index.html");
  if (!target) throw new Error("no target");
  await act(async () => {
    root.render(<QueryClientProvider client={queries}><PlatformProvider value={createDefaultPlatform()}><TooltipProvider>
      <ArtifactPanel client={{ ...server, readWorkspaceFile }} workspaceId="work" workspaceRoot="/fixture/workspace" sessionId="chat" onClose={() => {}}
        runPages={runPages} tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />
    </TooltipProvider></PlatformProvider></QueryClientProvider>);
  });
  await eventually(() => expect(container.querySelector("iframe")).not.toBeNull());
  await settle();
  return { frame: container.querySelector("iframe"), reads: readWorkspaceFile.mock.calls };
}

test("with Cloud chats off the file panel shows the page exactly as before: the file as written and one read", async () => {
  for (const runPages of [undefined, false]) {
    const { frame, reads } = await openPage(runPages);
    expect(frame?.getAttribute("srcdoc")).toBe(page);
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(reads.map(call => call[1])).toEqual(["site/index.html"]);
    await act(async () => root.render(null));
    queries.clear();
  }
});

test("with Cloud chats on the file panel shows a web page running with its own stylesheet and script", async () => {
  const { frame, reads } = await openPage(true);
  await eventually(() => expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("rebeccapurple"));
  expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
  const shown = container.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
  expect(shown).toContain("document.title");
  expect(shown).not.toContain('href="style.css');
  expect(reads.map(call => call[1]).sort()).toEqual(["shared/print.css", "site/index.html", "site/js/script.js", "site/style.css"]);
  expect(reads.every(call => call[0] === "work" && call[2]?.sessionId === "chat")).toBe(true);
});
