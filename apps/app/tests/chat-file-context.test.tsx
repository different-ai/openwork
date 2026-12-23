/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DynamicToolUIPart, UIMessage } from "ai";

import { parseLocalPathReference } from "../src/react-app/domains/session/artifacts/local-path";
import { deriveSessionFileEvidence, type OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";
import { contextualizeFileTarget, directoryReference, precedingDirectory, sessionFileCandidate } from "../src/react-app/domains/session/artifacts/path-reference-context";
import { openTargetForHref, openTargetFromLocalPath, planFileOpen } from "../src/react-app/domains/session/artifacts/resolve-open-target";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { createFileActionController } from "../src/react-app/domains/session/artifacts/file-actions/run-file-action";
import { getFileEditorState } from "../src/react-app/domains/session/artifacts/file-actions/file-editor-state";
import type { OpenTargetFileActionController } from "../src/lib/target-provider";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { MarkdownBlock } = await import("../src/components/markdown/markdown");
const { OpenTargetProvider } = await import("../src/lib/target-provider");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { renderMarkdownHtml } = await import("../src/components/markdown/markdown-primitive");
const { ArtifactPanel } = await import("../src/react-app/domains/session/artifacts/artifact-panel");
const { AutomationRunDetails } = await import("../src/react-app/domains/automations/automation-run-details");
const { ClientlessFileActionsEnabled } = await import("../src/react-app/design-system/clientless-file-action-provider");
const { TooltipProvider } = await import("../src/components/ui/tooltip");

const HOME = "/Users/test";
const ROOT = `${HOME}/workspace`;
const DIRECTORY = "~/Desktop/OpenWork open-model benchmark/";
const ABS_DIRECTORY = `${HOME}/Desktop/OpenWork open-model benchmark/`;
const FILE = "results.csv";

function file(value: string, extra: Partial<OpenTarget> = {}): OpenTarget {
  const target = openTargetFromLocalPath(value);
  if (!target) throw new Error(`Invalid fixture path: ${value}`);
  return { ...target, ...extra };
}
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected fixture element or reference");
  return value;
}
function reference(value: string) {
  return required(parseLocalPathReference(value));
}
function markdownRoot(text: string) {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdownHtml(text, "chat");
  return root;
}

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function render(text: string, onOpenTarget: (target: OpenTarget) => void, streaming = false, targets: OpenTarget[] = []) {
  await act(async () => root?.render(
    <PlatformProvider value={createDefaultPlatform()}>
      <OpenTargetProvider workspaceRoot={ROOT} openTargets={targets} onOpenTarget={onOpenTarget} unifiedFileActionsEnabled={false}>
        <MarkdownBlock text={text} streaming={streaming} />
      </OpenTargetProvider>
    </PlatformProvider>,
  ));
}
async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}
function inline(index = 0) {
  return required(host.querySelectorAll<HTMLElement>("[data-openwork-inline-code-path]").item(index));
}
function link(index = 0) {
  return required(host.querySelectorAll<HTMLAnchorElement>("a[data-openwork-link-href]").item(index));
}
async function openMenu(element: Element, kind: "contextmenu" | "chevron") {
  if (kind === "chevron") await click(element);
  else await act(async () => {
    element.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  });
  expect(document.querySelector('[role="menuitem"]')).toBeNull();
  const button = Array.from(document.querySelectorAll("button")).find((node) => node.textContent?.trim() === "Open in panel");
  await click(required(button));
}

describe("directory reference context", () => {
  test("listed child folders don't replace the handoff directory for sibling reports", () => {
    const element = markdownRoot(`Files are in \`${DIRECTORY}\`:\n\n- \`scenes/\`\n- \`benchmark-report.md\`\n\nCode is in \`~/other-repo/\``);
    const report = required(element.querySelector("[data-openwork-inline-code-path]"));
    expect(precedingDirectory(element, report)).toBe(DIRECTORY);
  });

  test("directory link destinations decode once, while code directory names stay literal", () => {
    const linked = markdownRoot("[Outputs](results/Benchmark%20r%C3%A9sum%C3%A9/) then `report.md`");
    expect(precedingDirectory(linked, required(linked.querySelector("code")))).toBe("results/Benchmark résumé/");
    expect(directoryReference("file:///Users/test/literal%2520folder/", true)).toBe("/Users/test/literal%20folder/");
  });
  test("accepts explicit directories with spaces and Unicode, without decoding literal percent names", () => {
    expect(directoryReference(DIRECTORY)).toBe(DIRECTORY);
    expect(directoryReference(`${HOME}/résultats 模型/`)).toBe(`${HOME}/résultats 模型/`);
    expect(directoryReference("~/Desktop/literal%20folder/")).toBe("~/Desktop/literal%20folder/");
    for (const invalid of ["~/Desktop/folder", "folder", "../outside/", "docs/../../outside/", "~/../outside/", "https://example.test/files/", "//server/share/", "a\u0000b/"]) {
      expect(directoryReference(invalid)).toBeNull();
    }
  });

  test("only the nearest preceding explicit directory applies, even when two lists repeat the filename", () => {
    const element = markdownRoot(`Before: \`${FILE}\`\n\nSaved in \`${DIRECTORY}\`:\n\n- \`${FILE}\`\n- [report](report.md)\n\nNext: \`~/Desktop/other models/\`\n\n- \`${FILE}\`\n\nLater: \`~/Desktop/must not apply/\``);
    const nodes = Array.from(element.querySelectorAll("[data-openwork-inline-code-path], a[data-openwork-link-href]"));
    expect(nodes).toHaveLength(4);
    expect(nodes.map((node) => precedingDirectory(element, node))).toEqual([
      null, DIRECTORY, DIRECTORY, "~/Desktop/other models/",
    ]);
  });

  test("directory-looking fenced examples and ordinary prose never supply a base", () => {
    const element = markdownRoot(`The directory is ~/Desktop/not evidence/.\n\n\`\`\`text\n~/Desktop/example/\n\`\`\`\n\n\`${FILE}\``);
    expect(precedingDirectory(element, required(element.querySelector("[data-openwork-inline-code-path]")))).toBeNull();
  });

  test("context contributes a candidate, never rewrites a file identity or its explicit absolute/home path", () => {
    expect(contextualizeFileTarget(file(FILE), DIRECTORY)).toEqual(file(FILE, { pathHints: [`${DIRECTORY}${FILE}`] }));
    for (const target of [
      file(`${HOME}/Documents/${FILE}`), file(`~/Documents/${FILE}`),
      file(FILE, { fileScope: "conversation", resolvedPath: `${ROOT}/conversation/${FILE}` }),
      file(FILE, { fileScope: "workspace" }), file(FILE, { resolvedPath: `${ROOT}/exact/${FILE}` }),
    ]) {
      expect(contextualizeFileTarget(target, DIRECTORY)).toBe(target);
    }
    const target = file(FILE);
    expect(contextualizeFileTarget(target, null)).toBe(target);
    expect(openTargetFromLocalPath("../outside.csv")).toBeNull();
    expect(openTargetForHref("%2e%2e/outside.csv", [], ROOT)).toBeNull();
  });

  test("a unique session suffix is evidence, but bare mentions and ambiguous identities are not", () => {
    const target = file(`${ABS_DIRECTORY}${FILE}`);
    expect(sessionFileCandidate(reference(FILE), [target])).toBe(target);
    expect(sessionFileCandidate(reference(FILE), [target, { ...target }])).toEqual(target);
    expect(sessionFileCandidate(reference(FILE), [file(FILE)])).toBeNull();
    expect(sessionFileCandidate(reference(FILE), [target, file(`${ROOT}/other/${FILE}`)])).toBeNull();
    expect(sessionFileCandidate(reference(FILE), [file(`not-${FILE}`)])).toBeNull();
    expect(sessionFileCandidate(reference(FILE), [file(FILE, { fileScope: "workspace" }), file(FILE, { fileScope: "conversation" })])).toBeNull();
    expect(sessionFileCandidate(reference(`~/Desktop/${FILE}`), [target])).toBeNull();
  });
});

describe("chat file activation", () => {
  for (const streaming of [false, true]) {
    test(`inline mouse and Enter/Space activation retain the occurrence's directory (${streaming ? "streaming" : "settled"})`, async () => {
      const opened = mock<(target: OpenTarget) => void>();
      await render(`Saved to \`${DIRECTORY}\`:\n\n- \`${FILE}\`\n\nOther list: \`~/Desktop/other models/\`\n\n- \`${FILE}\`\n\nLater: \`~/Desktop/later/\``, opened, streaming);
      await click(inline(0));
      for (const key of ["Enter", " "]) {
        await act(async () => { inline(1).dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
      }
      expect(opened.mock.calls.map(([target]) => target.pathHints)).toEqual([
        [`${DIRECTORY}${FILE}`], ["~/Desktop/other models/results.csv"], ["~/Desktop/other models/results.csv"],
      ]);
      expect(opened.mock.calls.every(([target]) => target.value === FILE && target.exists === undefined && target.fileScope === undefined)).toBe(true);
    });

    test(`Markdown mouse and menu activation use the same occurrence, not a same-named artifact (${streaming ? "streaming" : "settled"})`, async () => {
      const opened = mock<(target: OpenTarget) => void>();
      const unrelated = file(FILE, { exists: true, fileScope: "workspace", resolvedPath: `${ROOT}/${FILE}` });
      await render(`\`${DIRECTORY}\`\n\n[report](${FILE})\n\n\`~/Desktop/other models/\`\n\n[report](${FILE})`, opened, streaming, [unrelated]);
      await click(link(0));
      await openMenu(link(1), "contextmenu");
      await openMenu(required(host.querySelector("[data-openwork-link-chevron]")), "chevron");
      expect(opened.mock.calls.map(([target]) => target.pathHints)).toEqual([
        [`${DIRECTORY}${FILE}`], ["~/Desktop/other models/results.csv"], [`${DIRECTORY}${FILE}`],
      ]);
      expect(opened.mock.calls.every(([target]) => target.fileScope === undefined)).toBe(true);
    });
  }

  test("a filename before the first directory is never assigned a later location", async () => {
    const opened = mock<(target: OpenTarget) => void>();
    await render(`\`${FILE}\` and [report](${FILE})\n\n\`${DIRECTORY}\``, opened);
    await click(inline());
    await click(link());
    expect(opened.mock.calls.map(([target]) => target.pathHints)).toEqual([undefined, undefined]);
  });

  test("literal inline percent names differ from once-decoded Markdown destinations, preserving spaces and Unicode", async () => {
    const opened = mock<(target: OpenTarget) => void>();
    await render(`\`${DIRECTORY}\`\n\n- \`model%20scores.csv\`\n- [encoded](model%20scores.csv)\n- [literal percent](model%2520scores.csv)\n- \`résumé 模型.csv\`\n- [Unicode](r%C3%A9sum%C3%A9%20%E6%A8%A1%E5%9E%8B.csv)`, opened);
    await click(inline(0));
    await click(link(0));
    await click(link(1));
    await click(inline(1));
    await click(link(2));
    expect(opened.mock.calls.map(([target]) => [target.value, target.pathHints])).toEqual([
      ["model%20scores.csv", [`${DIRECTORY}model%20scores.csv`]],
      ["model scores.csv", [`${DIRECTORY}model scores.csv`]],
      ["model%20scores.csv", [`${DIRECTORY}model%20scores.csv`]],
      ["résumé 模型.csv", [`${DIRECTORY}résumé 模型.csv`]],
      ["résumé 模型.csv", [`${DIRECTORY}résumé 模型.csv`]],
    ]);
  });

  test("explicit absolute and home references ignore preceding directories", async () => {
    const opened = mock<(target: OpenTarget) => void>();
    await render(`\`${DIRECTORY}\`\n\n\`${HOME}/Documents/${FILE}\` and [explicit](file://${HOME}/Documents/model%20scores.csv) and \`~/Documents/${FILE}\``, opened);
    await click(inline(0));
    await click(link());
    await click(inline(1));
    expect(opened.mock.calls.map(([target]) => target.value)).toEqual([`${HOME}/Documents/${FILE}`, `${HOME}/Documents/model scores.csv`, `~/Documents/${FILE}`]);
    expect(opened.mock.calls.every(([target]) => target.pathHints === undefined)).toBe(true);
  });

  test("invalid traversal references never activate", async () => {
    const opened = mock<(target: OpenTarget) => void>();
    await render(`\`${DIRECTORY}\`\n\n\`../outside.csv\` and [escape](%2e%2e/outside.csv) and \`docs/../../outside.csv\``, opened);
    for (const element of host.querySelectorAll("code, a")) await click(element);
    expect(opened).not.toHaveBeenCalled();
  });
});

test("video mentions show only the original reference until a video frame loads", async () => {
  const pending = markdownRoot("See `clips/missing.mp4` and [the cut](clips/cut.mov)");
  expect(pending.querySelectorAll("[hidden] video")).toHaveLength(2);
  expect([...pending.querySelectorAll("[data-openwork-video-fallback]")].map((node) =>
    node.closest("[hidden]") ? null : node.textContent)).toEqual(["clips/missing.mp4", "the cut"]);

  await render("[the cut](https://example.com/cut.mp4)", mock());
  const video = required(host.querySelector("video"));
  const fallback = required(host.querySelector<HTMLElement>("[data-openwork-video-fallback]"));
  expect(video.closest("[hidden]")).not.toBeNull();
  Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 360 } });
  video.dispatchEvent(new window.Event("loadedmetadata"));
  expect(video.closest("[hidden]")).not.toBeNull();
  video.dispatchEvent(new window.Event("loadeddata"));
  expect(video.closest("[hidden]")).toBeNull();
  expect(fallback.hidden).toBe(true);
  video.dispatchEvent(new window.Event("error"));
  expect(host.querySelector("video")).toBeNull();
  expect(host.textContent?.trim()).toBe("the cut");
});

test("streaming video references do not expand while the message is changing", async () => {
  await render("See [clip](https://example.com/clip.mp4) for", mock(), true);
  const video = required(host.querySelector("video"));
  Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 360 } });
  video.dispatchEvent(new window.Event("loadeddata"));
  expect(video.closest("[hidden]")).not.toBeNull();
  expect(required(host.querySelector("[data-openwork-video-fallback] a")).closest("[hidden]")).toBeNull();
});

test("failed or audio-only videos leave the original link in place", async () => {
  for (const event of ["error", "loadeddata"]) {
    await render(`[clip](https://example.com/${event}.mp4)`, mock());
    const video = required(host.querySelector("video"));
    const link = required(host.querySelector("[data-openwork-video-fallback] a"));
    video.dispatchEvent(new window.Event(event));
    expect(host.querySelector("video")).toBeNull();
    expect(host.querySelector("a")).toBe(link);
    expect(link.closest("[hidden]")).toBeNull();
  }
});

test("an outside-workspace video falls back to a contextual clickable reference without decoding literal code", async () => {
  const opened = mock((_target: OpenTarget) => {});
  await render(`Files are in \`${DIRECTORY}\`:\n\n- \`open-model-benchmark-full.mp4\`\n- \`literal%20video.mp4\`\n- [encoded video](clip%20full.mp4)`, opened);
  expect(host.querySelector("video")).toBeNull();
  await click(inline(0));
  expect(opened.mock.calls[0]?.[0]).toMatchObject({ value: "open-model-benchmark-full.mp4", pathHints: [`${DIRECTORY}open-model-benchmark-full.mp4`] });
  await click(inline(1));
  expect(opened.mock.calls[1]?.[0]).toMatchObject({ value: "literal%20video.mp4", pathHints: [`${DIRECTORY}literal%20video.mp4`] });
  await click(link());
  expect(opened.mock.calls[2]?.[0]).toMatchObject({ value: "clip full.mp4", pathHints: [`${DIRECTORY}clip full.mp4`] });
});

describe("contextual file open planning", () => {
  test("a disconnected local server can still reveal a verified contextual file", async () => {
    expect(await planFileOpen(contextualizeFileTarget(file(FILE), DIRECTORY), {
      origin: "local", workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true,
      findInWorkspace: async () => { throw new Error("Local runtime offline"); },
      findOnComputer: async (path) => path === `${ABS_DIRECTORY}${FILE}` ? path : null,
    })).toMatchObject({ kind: "native", path: `${ABS_DIRECTORY}${FILE}`, action: "reveal" });
  });
  test("checks contextual candidates exactly before the written path, unique evidence, and bounded workspace search", async () => {
    const lookups: Array<[string, boolean | undefined]> = [];
    const evidence = file(`${ROOT}/tool-output/${FILE}`);
    const searched = file(`nested/${FILE}`, { exists: true });
    const target = contextualizeFileTarget(file(FILE), DIRECTORY);
    const plan = await planFileOpen(target, {
      origin: "local", workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true, sessionTargets: [evidence],
      findInWorkspace: async (candidate, options) => {
        lookups.push([candidate.value, options?.search]);
        return options?.search ? searched : null;
      },
    });
    expect(lookups).toEqual([[`${ABS_DIRECTORY}${FILE}`, false], [FILE, false], [`tool-output/${FILE}`, false], [FILE, true]]);
    expect(plan).toEqual({ kind: "workspace", target: searched });
  });

  test("an exact contextual result wins over an unrelated same-named workspace file", async () => {
    const exact = file(`benchmarks/${FILE}`, { exists: true });
    const lookups: string[] = [];
    expect(await planFileOpen(contextualizeFileTarget(file(FILE), DIRECTORY), {
      origin: "local", workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true,
      findInWorkspace: async (candidate, options) => {
        lookups.push(candidate.value);
        return options?.search === false ? exact : file(`wrong/${FILE}`, { exists: true });
      },
    })).toEqual({ kind: "workspace", target: exact });
    expect(lookups).toEqual([`${ABS_DIRECTORY}${FILE}`]);
  });

  test("a unique successful tool path resolves a bare name before workspace search", async () => {
    const evidence = file(`${ABS_DIRECTORY}${FILE}`);
    const found = file(`artifacts/${FILE}`, { exists: true });
    const lookups: Array<[string, boolean | undefined]> = [];
    expect(await planFileOpen(file(FILE), {
      origin: "remote", workspaceRoot: ROOT, canOpenLocally: true, sessionTargets: [evidence],
      findInWorkspace: async (candidate, options) => {
        lookups.push([candidate.value, options?.search]);
        return candidate.value === evidence.value ? found : null;
      },
    })).toEqual({ kind: "workspace", target: found });
    expect(lookups).toEqual([[FILE, false], [evidence.value, false]]);
  });

  test("ambiguous session paths are ignored rather than choosing the first matching file", async () => {
    const lookups: Array<[string, boolean | undefined]> = [];
    const plan = await planFileOpen(file(FILE), {
      origin: "local", workspaceRoot: ROOT, canOpenLocally: true,
      sessionTargets: [file(`${ROOT}/a/${FILE}`), file(`${ROOT}/b/${FILE}`)],
      findInWorkspace: async (candidate, options) => { lookups.push([candidate.value, options?.search]); return null; },
    });
    expect(plan.kind).toBe("unavailable");
    expect(lookups).toEqual([[FILE, true]]);
  });

  test("the native existence callback advances past a missing hinted path to the next existing candidate", async () => {
    const checked: string[] = [];
    const workspace: Array<[string, boolean | undefined]> = [];
    const nativePath = `${HOME}/Documents/existing/${FILE}`;
    const plan = await planFileOpen(file(FILE, { pathHints: [`~/Desktop/missing/${FILE}`, nativePath] }), {
      origin: "local", workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true,
      findInWorkspace: async (candidate, options) => { workspace.push([candidate.value, options?.search]); return null; },
      findOnComputer: async (path) => { checked.push(path); return path === nativePath ? path : null; },
    });
    expect(checked).toEqual([`${HOME}/Desktop/missing/${FILE}`, nativePath]);
    expect(workspace).toEqual([[`${HOME}/Desktop/missing/${FILE}`, false], [nativePath, false]]);
    expect(plan).toMatchObject({ kind: "native", path: nativePath, action: "reveal" });
  });

  test("native canonical paths, not the hinted workspace prefix, decide open versus reveal", async () => {
    const canonical = `${HOME}/Documents/outside/${FILE}`;
    const checked: string[] = [];
    const plan = await planFileOpen(file(FILE, { pathHints: [`${ROOT}/linked/${FILE}`] }), {
      origin: "local", workspaceRoot: ROOT, canOpenLocally: true,
      findInWorkspace: async () => null,
      findOnComputer: async (path) => { checked.push(path); return canonical; },
    });
    expect(checked).toEqual([`${ROOT}/linked/${FILE}`]);
    expect(plan).toMatchObject({ kind: "native", path: canonical, action: "reveal" });
    expect(await planFileOpen(file(FILE), {
      origin: "local", workspaceRoot: ROOT, canOpenLocally: true,
      findOnComputer: async () => `${ROOT}/real/${FILE}`,
    })).toMatchObject({ kind: "native", path: `${ROOT}/real/${FILE}`, action: "open" });
  });

  test("an existence callback returning null never falls back to a guessed native path", async () => {
    expect(await planFileOpen(contextualizeFileTarget(file(FILE), DIRECTORY), {
      origin: "local", workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true,
      findInWorkspace: async () => null, findOnComputer: async () => null,
    })).toEqual({ kind: "unavailable", message: "OpenWork couldn't find this file on this computer." });
  });

  for (const origin of ["remote", "unknown"] satisfies Array<"remote" | "unknown">) {
    test(`${origin} origins never invoke this computer's existence callback or return native plans`, async () => {
      const native = mock(async (path: string) => path);
      const lookups: string[] = [];
      const plan = await planFileOpen(contextualizeFileTarget(file(FILE), DIRECTORY), {
        origin, workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true,
        sessionTargets: [file(`${ABS_DIRECTORY}${FILE}`)],
        findInWorkspace: async (candidate) => { lookups.push(candidate.value); return null; },
        findOnComputer: native,
      });
      expect(native).not.toHaveBeenCalled();
      expect(lookups[0]).toBe(`${DIRECTORY}${FILE}`);
      expect(plan).toEqual({ kind: "unavailable", message: "This file is on another machine or is no longer available." });
    });
  }

  test("scoped and resolved identities are exact-only and never rebound to context or another session suffix", async () => {
    for (const identity of [
      { fileScope: "conversation", resolvedPath: `${ROOT}/conversation/${FILE}` },
      { fileScope: "workspace" },
      { resolvedPath: `${ROOT}/original/${FILE}` },
    ] satisfies Partial<OpenTarget>[]) {
      const pinned = file(FILE, { exists: true, pathHints: [`${DIRECTORY}${FILE}`], ...identity });
      const lookups: Array<[string, boolean | undefined, OpenTarget["fileScope"]]> = [];
      expect(await planFileOpen(pinned, {
        origin: "remote", workspaceRoot: ROOT, canOpenLocally: true,
        sessionTargets: [file(`${ROOT}/unrelated/${FILE}`)],
        findInWorkspace: async (candidate, options) => {
          lookups.push([candidate.value, options?.search, candidate.fileScope]);
          return options?.search ? file(`wrong/${FILE}`, { exists: true }) : null;
        },
      })).toMatchObject({ kind: "unavailable" });
      expect(lookups).toEqual([[identity.fileScope ? FILE : identity.resolvedPath?.slice(ROOT.length + 1) ?? FILE, false, identity.fileScope]]);
    }
  });

  test("a conversation-scoped identity without an absolute path never probes the workspace-root decoy", async () => {
    const native = mock(async (path: string) => path);
    expect(await planFileOpen(file(FILE, { exists: true, fileScope: "conversation" }), {
      origin: "local", workspaceRoot: ROOT, canOpenLocally: true,
      findInWorkspace: async () => null, findOnComputer: native,
    })).toMatchObject({ kind: "unavailable" });
    expect(native).not.toHaveBeenCalled();
  });

  test("deleted verified references are rechecked without searching for a replacement", async () => {
    const target = file(FILE, { exists: true, fileScope: "conversation", resolvedPath: `${ROOT}/conversation/${FILE}` });
    const finder = mock(async (_candidate: OpenTarget, _options?: { search: boolean }) => null);
    const native = mock(async (_path: string) => null);
    const plan = await planFileOpen(target, {
      origin: "local", workspaceRoot: ROOT, canOpenLocally: true, findInWorkspace: finder, findOnComputer: native,
      sessionTargets: [file(`${ROOT}/replacement/${FILE}`)],
    });
    expect(plan).toMatchObject({ kind: "unavailable" });
    expect(finder).toHaveBeenCalledTimes(1);
    expect(finder.mock.calls[0]?.[1]).toEqual({ search: false });
    expect(native.mock.calls.map(([path]) => path)).toEqual([target.resolvedPath]);
  });

  test("invalid traversal hints are not sent to either resolver", async () => {
    const checked: string[] = [];
    const plan = await planFileOpen(file(FILE, { pathHints: ["../outside.csv", "~/../outside.csv", "docs/../../outside.csv"] }), {
      origin: "local", workspaceRoot: ROOT, homeDir: HOME, canOpenLocally: true,
      findInWorkspace: async (candidate) => { checked.push(candidate.value); return null; },
      findOnComputer: async (path) => { checked.push(path); return null; },
    });
    expect(plan.kind).toBe("unavailable");
    expect(checked).toEqual([FILE, `${ROOT}/${FILE}`]);
  });
});

function tool(toolName: string, input: unknown, output: unknown = {}): DynamicToolUIPart {
  return { type: "dynamic-tool", toolName, toolCallId: `${toolName}:${JSON.stringify(input)}`, state: "output-available", input, output };
}
function messages(...parts: UIMessage["parts"]): UIMessage[] {
  return [{ id: "assistant", role: "assistant", parts }];
}

describe("deriveSessionFileEvidence", () => {
  test("collects successful reads and writes from exact structured paths, nested results and patches", () => {
    const evidence = deriveSessionFileEvidence(messages(
      tool("functions.read", { path: `${ABS_DIRECTORY}source notes.md` }),
      tool("write", { filePath: `${ABS_DIRECTORY}résumé 模型.csv` }, { result: { path: `${ABS_DIRECTORY}generated.csv` } }),
      tool("edit", { filepath: `${ROOT}/edited.ts` }),
      tool("apply_patch", { patchText: `*** Begin Patch\n*** Add File: ${ROOT}/new.md\n+New\n*** Update File: ${ROOT}/old.md\n*** Move to: ${ROOT}/moved.md\n*** End Patch` }),
    ));
    expect(evidence.map((target) => target.value).sort()).toEqual([
      `${ABS_DIRECTORY}source notes.md`, `${ABS_DIRECTORY}résumé 模型.csv`, `${ABS_DIRECTORY}generated.csv`,
      `${ROOT}/edited.ts`, `${ROOT}/new.md`, `${ROOT}/old.md`, `${ROOT}/moved.md`,
    ].sort());
    expect(evidence.every((target) => target.kind === "file" && target.exists === undefined && target.fileScope === undefined)).toBe(true);
  });

  test("ignores discovery tools, failed and unfinished calls, ordinary prose and unstructured outputs", () => {
    const failed: DynamicToolUIPart = { type: "dynamic-tool", toolName: "read", toolCallId: "failed", state: "output-error", input: { path: `${ROOT}/failed.md` }, errorText: "Not found" };
    const pending: DynamicToolUIPart = { type: "dynamic-tool", toolName: "write", toolCallId: "pending", state: "input-available", input: { path: `${ROOT}/pending.md` } };
    expect(deriveSessionFileEvidence(messages(
      ...["glob", "grep", "search", "find", "functions.glob"].map((name) => tool(name, { path: `${ROOT}/discovery.md` }, { files: [`${ROOT}/discovered.md`] })),
      failed, pending,
      { type: "text", text: `Saved ${ROOT}/prose.md and \`${ROOT}/inline.md\`` },
      tool("shell", { command: `cat ${ROOT}/command.md` }, `Read ${ROOT}/output.md`),
    ))).toEqual([]);
  });

  test("tool results reporting an error are not successful file evidence", () => {
    expect(deriveSessionFileEvidence(messages(
      tool("read", { path: `${ROOT}/missing.md` }, { error: { type: "not_found", message: "Missing file" } }),
      { ...tool("read", { path: `${ROOT}/denied.md` }), callProviderMetadata: { openwork: { mcpResult: { isError: true, content: [] } } } },
    ))).toEqual([]);
  });

  test("actual file destination metadata wins over the originally requested path", () => {
    expect(deriveSessionFileEvidence(messages({
      ...tool("write", { filePath: "report.md" }),
      callProviderMetadata: { openwork: { fileDestination: `${ABS_DIRECTORY}report.md` } },
    })).map((target) => target.value)).toEqual([`${ABS_DIRECTORY}report.md`]);
    expect(deriveSessionFileEvidence(messages({
      ...tool("edit", { filePath: "/report.md" }),
      callProviderMetadata: { openwork: { workspacePaths: [{ requested: "/report.md", resolved: `${ROOT}/workspaces/real/report.md` }] } },
    })).map((target) => target.value)).toEqual([`${ROOT}/workspaces/real/report.md`]);
  });

  test("deduplicates touched paths and excludes invalid traversal and network shares", () => {
    const evidence = deriveSessionFileEvidence(messages(
      tool("read", { path: `${ABS_DIRECTORY}${FILE}` }),
      tool("write", { path: `${ABS_DIRECTORY}${FILE}` }, { path: `${ABS_DIRECTORY}${FILE}` }),
      tool("read", { files: ["../outside.csv", "~/../outside.csv", "//server/share.csv"] }),
    ));
    expect(evidence.map((target) => target.value)).toEqual([`${ABS_DIRECTORY}${FILE}`]);
  });
});

test("a reply shows an image the chat saved on this computer instead of a broken picture", async () => {
  const path = "~/Downloads/OpenWork/ses_1/Dolores Park postcard.png";
  const invokeDesktop = mock(async (command: string, input: { sessionId: string; path: string }) => {
    if (command !== "computerChatImage") throw new Error(`unexpected ${command}`);
    return input.path === path ? { data: new Uint8Array([137, 80, 78, 71]), contentType: "image/png" } : null;
  });
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop });
  try {
    await act(async () => root?.render(
      <PlatformProvider value={createDefaultPlatform()}>
        <OpenTargetProvider workspaceRoot={ROOT} sessionId="ses_1" openTargets={[]} onOpenTarget={() => {}}>
          <MarkdownBlock text={`Here it is:\n\n![Dolores Park postcard](<${path}>)`} />
        </OpenTargetProvider>
      </PlatformProvider>,
    ));
    const image = required(host.querySelector<HTMLImageElement>("img[data-openwork-image-path]"));
    // The file reference shows while the image loads.
    expect(host.querySelector("[data-openwork-image-fallback] [data-openwork-link-href]")).not.toBeNull();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(invokeDesktop).toHaveBeenCalledWith("computerChatImage", { sessionId: "ses_1", path });
    expect(image.src.startsWith("blob:")).toBe(true);
    await act(async () => { image.dispatchEvent(new window.Event("load")); });
    expect(host.querySelector("[data-openwork-image]")).toBeNull();
    expect(host.querySelector("[data-openwork-image-preview] img")).toBe(image);
    expect(host.querySelector("[data-openwork-image-fallback]")).toBeNull();
  } finally {
    Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  }
});

test("an image the chat cannot load stays a clickable file reference", async () => {
  await render("![missing](</Users/test/elsewhere/missing.png>)", () => {});
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(host.querySelector("[data-openwork-image-preview]")?.closest("[hidden]")).not.toBeNull();
  expect(host.querySelector("[data-openwork-image-fallback] [data-openwork-link-href]")).not.toBeNull();
});

function menuItems() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function menuItem(label: string) {
  return required(menuItems().find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label));
}

function button(label: string) {
  return required(Array.from(host.querySelectorAll<HTMLButtonElement>("button"))
    .find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label));
}

async function press(element: EventTarget, key: string, shiftKey = false) {
  const event = new window.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  await act(async () => { element.dispatchEvent(event); });
  return event;
}

async function contextMenu(element: EventTarget) {
  const event = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  await act(async () => { element.dispatchEvent(event); });
  return event;
}

async function waitFor(check: () => void) {
  for (let index = 0; index < 100; index += 1) {
    try {
      check();
      return;
    } catch (error) {
      if (index === 99) throw error;
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
  }
}

const queryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
const verified = (path: string, scope: "workspace" | "conversation" = "workspace") =>
  file(path, { fileScope: scope, verification: "verified-present", exists: true });

async function renderUnified(text: string, controller: OpenTargetFileActionController, options: {
  targets?: OpenTarget[];
  streaming?: boolean;
  queries?: QueryClient;
  onParentMenu?: () => void;
  onOpenTarget?: (target: OpenTarget) => void;
} = {}) {
  const contents = <div onContextMenu={options.onParentMenu} onKeyDown={options.onParentMenu}>
    <OpenTargetProvider unifiedFileActionsEnabled fileActionController={controller} workspaceRoot={ROOT} sessionId="chat" openTargets={options.targets} onOpenTarget={options.onOpenTarget}>
      <MarkdownBlock text={text} streaming={options.streaming} />
    </OpenTargetProvider>
  </div>;
  await act(async () => root?.render(options.queries ? <QueryClientProvider client={options.queries}>{contents}</QueryClientProvider> : contents));
}

describe("unified Markdown file actions", () => {
  test("untrusted file action markup never embeds linked videos, favicons, or Markdown images", () => {
    const html = renderMarkdownHtml("[clip](https://tracker.example/a.mp4) [site](https://evil.example/x) ![image](https://tracker.example/a.png) [file](report.txt)", "remote-file-actions");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("<img");
    expect(html).toContain('href="https://tracker.example/a.mp4"');
    expect(html).toContain('href="https://evil.example/x"');
    expect(html).toContain('data-openwork-link-chevron="report.txt"');
  });

  test("flag off preserves the legacy chevron label and inline code still announces Open", async () => {
    await render("[report](report.txt) and `report.txt`", () => {});
    expect(button("Open with").dataset.openworkLinkChevron).toBe("report.txt");
    expect(inline().getAttribute("aria-label")).toBe("Open report.txt");
    expect(inline().hasAttribute("aria-haspopup")).toBe(false);
  });

  test("ordinary chat web links defer context gestures to the message and preserve the primary open handler", async () => {
    const onParentMenu = mock();
    const onOpenTarget = mock();
    const controller = createFileActionController({ runtimeKey: "web-link", desktop: true });
    const url = "https://example.test/report";
    await renderUnified(`[report](${url})`, controller, { onParentMenu, onOpenTarget });
    expect((await contextMenu(link())).defaultPrevented).toBe(false);
    expect((await press(link(), "F10", true)).defaultPrevented).toBe(false);
    expect(onParentMenu).toHaveBeenCalledTimes(2);
    expect(menuItems()).toHaveLength(0);
    await click(link());
    expect(onOpenTarget).toHaveBeenCalledWith(expect.objectContaining({ kind: "url", value: url }));
  });
  test("the chevron, file right-click and both inline-code shortcuts stay occurrence-aware without a query provider", async () => {
    const expected = verified(`benchmarks/${FILE}`, "conversation");
    const unrelated = verified(FILE);
    const lookup = mock(async (_workspace: string, [target]: OpenTarget[]) => ({ items: [target?.value === expected.value ? expected : unrelated] }));
    const previewed = mock();
    const copied = mock(async (_value: string) => {});
    const parentMenu = mock();
    const controller = createFileActionController({
      runtimeKey: "remote", desktop: true, os: "macos", workspaceId: "work", workspaceRoot: ROOT, sessionId: "chat",
      client: { ...createOpenworkServerClient({ baseUrl: "https://remote.example" }), resolveArtifacts: lookup },
      copyText: copied, onPreview: previewed,
    });
    await renderUnified(`\`benchmarks/\`\n\n[report](${FILE}) and \`${FILE}\``, controller, { targets: [unrelated], onParentMenu: parentMenu });
    const chevron = button(`File actions for ${FILE}`);
    await click(chevron);
    expect(menuItems().map((node) => node.getAttribute("aria-label"))).toEqual(["Open in panel", "Download", "Copy relative path"]);
    expect(menuItem("Copy relative path").textContent).toContain("Relative to this chat's folder");
    await click(menuItem("Copy relative path"));
    expect(copied).toHaveBeenCalledWith(expected.value);
    expect(controller.runtime.origin).toBe("remote");
    for (const trigger of [() => contextMenu(link()), () => press(inline(), "F10", true), () => press(inline(), "ContextMenu"), () => contextMenu(inline())]) {
      expect((await trigger()).defaultPrevented).toBe(true);
      await click(menuItem("Open in panel"));
    }
    expect(parentMenu).not.toHaveBeenCalled();
    expect(previewed.mock.calls.map(([target, sessionId]) => [target.value, target.fileScope, sessionId]))
      .toEqual(Array.from({ length: 4 }, () => [expected.value, "conversation", "chat"]));
    expect(lookup.mock.calls.every(([, [target]]) => target?.value === expected.value)).toBe(true);
  });

  test("a streamed replacement keeps the opening geometry and Escape restores focus to the replacement chip", async () => {
    const target = verified("report.txt");
    const controller = createFileActionController({ runtimeKey: "stream", desktop: false, copyText: mock(async () => {}) });
    const text = "[report](report.txt)";
    await renderUnified(text, controller, { streaming: true, targets: [target] });
    const original = button("File actions for report.txt");
    const measure = mock(() => new DOMRect(39, 45, 12, 16));
    original.getBoundingClientRect = measure;
    original.focus();
    await click(original);
    expect(menuItem("Copy path")).toBeTruthy();
    await renderUnified(`${text} with streamed text`, controller, { streaming: true, targets: [target] });
    expect(original.isConnected).toBe(false);
    const replacement = button("File actions for report.txt");
    const measureReplacement = mock(() => new DOMRect(500, 500, 12, 16));
    replacement.getBoundingClientRect = measureReplacement;
    await act(async () => { window.dispatchEvent(new window.Event("resize")); });
    expect(menuItem("Copy path")).toBeTruthy();
    expect(measure).toHaveBeenCalledTimes(1);
    expect(measureReplacement).not.toHaveBeenCalled();
    await press(menuItem("Copy path"), "Escape");
    await waitFor(() => expect(document.activeElement).toBe(replacement));
    expect(menuItems()).toHaveLength(0);
  });

  test("an open chip menu cannot follow the same session ID into a different runtime", async () => {
    const leftCopy = mock(async (_path: string) => {});
    const rightCopy = mock(async (_path: string) => {});
    const left = createFileActionController({ runtimeKey: "left", desktop: false, copyText: leftCopy });
    const right = createFileActionController({ runtimeKey: "right", desktop: false, copyText: rightCopy });
    const text = "[report](report.txt)";
    await renderUnified(text, left);
    await click(button("File actions for report.txt"));
    expect(menuItem("Copy path")).toBeTruthy();
    await renderUnified(text, right);
    expect(menuItems()).toHaveLength(0);
    await click(button("File actions for report.txt"));
    await click(menuItem("Copy path"));
    expect(leftCopy).not.toHaveBeenCalled();
    expect(rightCopy).toHaveBeenCalledWith("report.txt");
  });

  test("Open with loads lazily using the exact verified native path and dispatches that named app", async () => {
    const nativePath = `${ROOT}/report.txt`;
    const app = { name: "Example Editor", appPath: "/Applications/Example.app", icon: null };
    const invoke = mock(async (command: string, ..._args: unknown[]) => {
      if (command === "__getApplicationsForFile") return [app];
      if (command === "__openWithApp") return undefined;
      throw new Error(`Unexpected IPC ${command}`);
    });
    const previous = Reflect.get(window, "__OPENWORK_ELECTRON__");
    Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: invoke });
    const queries = queryClient();
    try {
      const controller = createFileActionController({
        runtimeKey: "local", desktop: true, os: "macos", sessionId: "chat", workspaceId: "work", workspaceRoot: ROOT,
        client: createOpenworkServerClient({ baseUrl: "http://localhost:8765" }),
      });
      const targets = [verified("report.txt")];
      await renderUnified("[report](report.txt)", controller, { targets });
      await click(button("File actions for report.txt"));
      expect(menuItem("Open with")).toBeTruthy();
      expect(invoke).not.toHaveBeenCalled();
      await press(menuItem("Open with"), "Escape");
      await renderUnified("[report](report.txt)", controller, { queries, targets });
      await click(button("File actions for report.txt"));
      const submenu = menuItem("Open with");
      expect(submenu.getAttribute("aria-haspopup")).toBe("menu");
      await act(async () => { submenu.focus(); });
      expect((await press(submenu, "ArrowRight")).defaultPrevented).toBe(true);
      await waitFor(() => expect(menuItems().map((item) => item.textContent?.trim())).toContain(app.name));
      expect(invoke.mock.calls).toEqual([["__getApplicationsForFile", nativePath]]);
      await click(menuItem(app.name));
      expect(invoke.mock.calls).toEqual([["__getApplicationsForFile", nativePath], ["__openWithApp", nativePath, app.appPath, ROOT]]);
    } finally {
      Reflect.set(window, "__OPENWORK_ELECTRON__", previous);
      queries.clear();
    }
  });

  test("Automation Run Details keeps URLs as ordinary links and exposes a copy menu for linked and inline-code files", async () => {
    const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const url = "https://example.test/report";
    const codePath = "folder/notes & 'draft'.txt";
    try {
      await act(async () => root?.render(
        <ClientlessFileActionsEnabled.Provider value={true}>
          <AutomationRunDetails events={[]} result={`[file](notes%2520v1.txt) and \`${codePath}\` and [site](${url})`} />
        </ClientlessFileActionsEnabled.Provider>,
      ));
      await click(button("File actions for notes%20v1.txt"));
      expect(menuItems().map((node) => node.getAttribute("aria-label"))).toEqual(["Copy path"]);
      await click(menuItem("Copy path"));
      expect(copy).toHaveBeenCalledWith("notes%20v1.txt");
      expect(inline().getAttribute("aria-haspopup")).toBe("menu");
      expect(inline().getAttribute("aria-label")).toBe("File actions for notes & 'draft'.txt");
      expect((await press(inline(), "Enter")).defaultPrevented).toBe(true);
      expect(menuItems().map((node) => node.getAttribute("aria-label"))).toEqual(["Copy path"]);
      await click(menuItem("Copy path"));
      expect(copy).toHaveBeenCalledWith(codePath);
      const site = required(host.querySelector(`a[href="${url}"]`));
      expect(site.hasAttribute("data-openwork-link-href")).toBe(false);
      expect((await contextMenu(site)).defaultPrevented).toBe(false);
      expect(menuItems()).toHaveLength(0);
    } finally {
      copy.mockRestore();
    }
  });
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function panelFixture(runtimeKey: string, contents = "Initial text") {
  const bytes = new Uint8Array([0, 255, 120, 7]);
  const server = createOpenworkServerClient({ baseUrl: "https://remote.example" });
  const client = {
    ...server,
    readWorkspaceFile: mock<typeof server.readWorkspaceFile>(async (_workspace, path) => ({ path, content: contents, bytes: contents.length, updatedAt: 10 })),
    writeWorkspaceFile: mock<typeof server.writeWorkspaceFile>(async (_workspace, payload) => ({ ok: true, path: payload.path, bytes: payload.content.length, updatedAt: 11 })),
    downloadWorkspaceFile: mock<typeof server.downloadWorkspaceFile>(async (_workspace, path) => ({ data: bytes.buffer, contentType: "application/octet-stream", filename: path })),
  };
  const copyText = mock(async (_value: string) => {});
  const controller = createFileActionController({ runtimeKey, client, desktop: false, workspaceId: "work", sessionId: "chat", workspaceRoot: ROOT, copyText });
  const queries = queryClient();
  const renderPanel = async (target: OpenTarget, enabled = true, other?: OpenTarget) => {
    await act(async () => root?.render(
      <QueryClientProvider client={queries}>
        <PlatformProvider value={createDefaultPlatform()}>
          <TooltipProvider>
            <ArtifactPanel sessionId="chat" workspaceId="work" workspaceRoot={ROOT} client={client} onClose={() => {}}
              tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }}
              unifiedFileActionsEnabled={enabled} fileActionController={controller} />
            {other ? <OpenTargetProvider unifiedFileActionsEnabled={enabled} fileActionController={controller} openTargets={[other]}>
              <MarkdownBlock text={`[peer](${other.value})`} />
            </OpenTargetProvider> : null}
          </TooltipProvider>
        </PlatformProvider>
      </QueryClientProvider>,
    ));
  };
  return { bytes, client, controller, copyText, queries, renderPanel };
}

async function replaceEditorText(value: string) {
  await waitFor(() => expect(host.querySelector(".cm-editor")).not.toBeNull());
  const editor = required(EditorView.findFromDOM(required(host.querySelector<HTMLElement>(".cm-editor"))));
  await act(async () => { editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } }); });
}

function expectDisabled(item: HTMLElement, reason: string) {
  expect(item.getAttribute("aria-disabled")).toBe("true");
  const description = required(item.getAttribute("aria-describedby"));
  expect(item.querySelector(`[id="${description}"]`)?.textContent).toBe(reason);
}

describe("unified artifact header", () => {
  test("URL tabs keep browser and copy actions; flag off preserves Open externally", async () => {
    const fixture = panelFixture("url");
    const url = "https://example.test/artifact";
    const target = required(openTargetForHref(url, [], ROOT));
    const opened = spyOn(window, "open").mockReturnValue(null);
    try {
      await fixture.renderPanel(target);
      const trigger = button(`File actions for ${url}`);
      expect((await press(trigger, "F10", true)).defaultPrevented).toBe(true);
      expect(menuItems().map((item) => item.getAttribute("aria-label"))).toEqual(["Open in browser", "Copy link"]);
      await click(menuItem("Copy link"));
      expect(fixture.copyText).toHaveBeenCalledWith(url);
      expect((await contextMenu(trigger)).defaultPrevented).toBe(true);
      await click(menuItem("Open in browser"));
      expect(opened).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
      await fixture.renderPanel(target, false);
      await click(button("Artifact actions"));
      expect(menuItems().map((item) => item.textContent?.trim())).toEqual(["Open externally"]);
      expect(fixture.client.readWorkspaceFile).not.toHaveBeenCalled();
    } finally {
      opened.mockRestore();
      fixture.queries.clear();
    }
  });

  test("unsupported targets have no artifact actions trigger", async () => {
    const fixture = panelFixture("unsupported");
    const url = "mailto:example@example.test";
    const target: OpenTarget = { id: "unsupported", kind: "url", value: url, name: url, preview: "browser", confidence: 100, reason: "fixture" };
    try {
      await fixture.renderPanel(target);
      await waitFor(() => expect(host.textContent).toContain("URLs open in browser tabs."));
      expect(host.querySelector('[aria-label="Artifact actions"]')).toBeNull();
      expect(host.querySelector(`[aria-label="File actions for ${url}"]`)).toBeNull();
      expect(menuItems()).toHaveLength(0);
    } finally {
      fixture.queries.clear();
    }
  });

  for (const verification of ["unverified", "verification-error"] as const) {
    test(`an ${verification} chat-folder file without scope loads and flushes before download`, async () => {
      const fixture = panelFixture(verification);
      const target = file("notes.txt", { verification });
      const pending = deferred<void>();
      let persistedContent = "Only in the chat folder";
      function requireChatFolderFallback(path: string, sessionId?: string, fileScope?: string) {
        if (path !== target.value || sessionId !== "chat" || fileScope !== undefined) throw new Error("File not found");
      }
      fixture.client.readWorkspaceFile.mockImplementation(async (_workspace, path, options) => {
        requireChatFolderFallback(path, options?.sessionId, options?.fileScope);
        return { path, content: persistedContent, bytes: persistedContent.length, updatedAt: 10 };
      });
      fixture.client.writeWorkspaceFile.mockImplementation(async (_workspace, payload) => {
        requireChatFolderFallback(payload.path, payload.sessionId, payload.fileScope);
        await pending.promise;
        persistedContent = payload.content;
        return { ok: true, path: payload.path, bytes: payload.content.length, updatedAt: 11 };
      });
      fixture.client.downloadWorkspaceFile.mockImplementation(async (_workspace, path, options) => {
        requireChatFolderFallback(path, options?.sessionId, options?.fileScope);
        return { data: new TextEncoder().encode(persistedContent).buffer, contentType: "text/plain", filename: path };
      });
      const resolveFile = spyOn(fixture.client, "resolveArtifacts").mockRejectedValue(new Error("Header actions must use the open file"));
      const triggerDownload = spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      const blob = spyOn(URL, "createObjectURL");
      const identity = { runtimeKey: verification, workspaceId: "work", scope: "workspace", path: target.value } as const;
      try {
        await fixture.renderPanel(target);
        await waitFor(() => expect(host.querySelector(".cm-content")?.textContent).toBe("Only in the chat folder"));
        expect(fixture.client.readWorkspaceFile).toHaveBeenCalledWith("work", target.value, { sessionId: "chat", fileScope: undefined });
        await replaceEditorText("Unpersisted draft");
        expect(getFileEditorState(identity)?.status).toBe("dirty");
        await click(button("File actions for notes.txt"));
        await click(menuItem("Download"));
        expect(resolveFile).not.toHaveBeenCalled();
        expect(fixture.client.writeWorkspaceFile).toHaveBeenCalledWith("work", { path: target.value, content: "Unpersisted draft", baseUpdatedAt: 10, sessionId: "chat", fileScope: undefined });
        expect(getFileEditorState(identity)?.status).toBe("saving");
        expect(fixture.client.downloadWorkspaceFile).not.toHaveBeenCalled();
        await act(async () => { pending.resolve(); });
        expect(fixture.client.downloadWorkspaceFile).toHaveBeenCalledWith("work", target.value, { sessionId: "chat", fileScope: undefined });
        expect(triggerDownload).toHaveBeenCalledTimes(1);
        expect(await required(blob.mock.calls[0]?.[0]).text()).toBe("Unpersisted draft");
        expect(getFileEditorState(identity)).toBeUndefined();
      } finally {
        resolveFile.mockRestore();
        triggerDownload.mockRestore();
        blob.mockRestore();
        fixture.queries.clear();
      }
    });
  }

  test("a scoped header flushes and awaits text autosave before byte-exact download", async () => {
    const fixture = panelFixture("text-flush");
    const target = verified("notes.txt", "conversation");
    const pending = deferred<Awaited<ReturnType<typeof fixture.client.writeWorkspaceFile>>>();
    fixture.client.writeWorkspaceFile.mockReturnValueOnce(pending.promise);
    const triggerDownload = spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const blob = spyOn(URL, "createObjectURL");
    try {
      await fixture.renderPanel(target);
      await replaceEditorText("Draft v1");
      await click(button("File actions for notes.txt"));
      expect(menuItems().map((item) => item.getAttribute("aria-label"))).toEqual(["Download", "Copy relative path"]);
      await click(menuItem("Download"));
      expect(fixture.client.writeWorkspaceFile).toHaveBeenCalledWith("work", { path: "notes.txt", content: "Draft v1", baseUpdatedAt: 10, sessionId: "chat", fileScope: "conversation" });
      expect(fixture.client.downloadWorkspaceFile).not.toHaveBeenCalled();
      await replaceEditorText("Draft v2");
      expect(fixture.client.writeWorkspaceFile).toHaveBeenCalledTimes(1);
      await act(async () => { pending.resolve({ ok: true, path: target.value, bytes: 8, updatedAt: 12 }); });
      await waitFor(() => expect(fixture.client.downloadWorkspaceFile).toHaveBeenCalledWith("work", "notes.txt", { sessionId: "chat", fileScope: "conversation" }));
      expect(fixture.client.writeWorkspaceFile).toHaveBeenLastCalledWith("work", { path: "notes.txt", content: "Draft v2", baseUpdatedAt: 12, sessionId: "chat", fileScope: "conversation" });
      expect(triggerDownload).toHaveBeenCalledTimes(1);
      const downloaded = required(blob.mock.calls[0]?.[0]);
      expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(fixture.bytes);
      expect(fixture.controller.getEditorState(fixture.controller.normalizeTarget(target))).toBeUndefined();
    } finally {
      triggerDownload.mockRestore();
      blob.mockRestore();
      fixture.queries.clear();
    }
  });

  test("text save failure disables download, and Retry save recovers even after dismissing the error", async () => {
    const fixture = panelFixture("text-retry");
    const target = verified("notes.txt");
    fixture.client.writeWorkspaceFile.mockRejectedValueOnce(new Error("Write failed"));
    const triggerDownload = spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      await fixture.renderPanel(target);
      await replaceEditorText("Unsaved changes");
      await click(button("File actions for notes.txt"));
      await click(menuItem("Download"));
      await waitFor(() => expect(button("Retry save")).toBeTruthy());
      expect(button("Dismiss")).toBeTruthy();
      expect(fixture.client.downloadWorkspaceFile).not.toHaveBeenCalled();
      await click(button("File actions for notes.txt"));
      expectDisabled(menuItem("Download"), "Couldn't save your changes");
      expect(menuItem("Copy path").getAttribute("aria-disabled")).toBeNull();
      await press(menuItem("Copy path"), "Escape");
      await click(button("Dismiss"));
      await click(button("Retry save"));
      await waitFor(() => expect(fixture.controller.getEditorState(fixture.controller.normalizeTarget(target))).toBeUndefined());
      expect(fixture.client.writeWorkspaceFile).toHaveBeenCalledTimes(2);
      await click(button("File actions for notes.txt"));
      expect(menuItem("Download").getAttribute("aria-disabled")).toBeNull();
      await click(menuItem("Download"));
      expect(fixture.client.downloadWorkspaceFile).toHaveBeenCalledTimes(1);
    } finally {
      triggerDownload.mockRestore();
      fixture.queries.clear();
    }
  });

  test("reloading persisted text clears a failed draft, banner, and disabled Download", async () => {
    const fixture = panelFixture("text-reload");
    const target = verified("notes.txt");
    fixture.client.writeWorkspaceFile.mockRejectedValueOnce(new Error("Conflict"));
    const triggerDownload = spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      await fixture.renderPanel(target);
      await replaceEditorText("Failed draft");
      await click(button("File actions for notes.txt"));
      await click(menuItem("Download"));
      const identity = fixture.controller.normalizeTarget(target);
      await waitFor(() => expect(fixture.controller.getEditorState(identity)?.status).toBe("save-failed"));
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not save changes");
      await click(button("File actions for notes.txt"));
      expectDisabled(menuItem("Download"), "Couldn't save your changes");
      fixture.client.readWorkspaceFile.mockResolvedValueOnce({ path: target.value, content: "Reloaded text", bytes: 13, updatedAt: 12 });
      await act(async () => { await fixture.queries.invalidateQueries({ queryKey: ["artifact-panel"] }); });
      await waitFor(() => expect(host.querySelector(".cm-content")?.textContent).toBe("Reloaded text"));
      expect(fixture.controller.getEditorState(identity)).toBeUndefined();
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(menuItem("Download").getAttribute("aria-disabled")).toBeNull();
      await click(menuItem("Download"));
      expect(fixture.client.downloadWorkspaceFile).toHaveBeenCalledTimes(1);
      expect(fixture.client.writeWorkspaceFile).toHaveBeenCalledTimes(1);
    } finally {
      triggerDownload.mockRestore();
      fixture.queries.clear();
    }
  });

  test("spreadsheet dirty and failed state block persisted actions only for the exact file identity", async () => {
    const fixture = panelFixture("spreadsheet", "Color\nRed\n");
    const target = verified("table.csv", "conversation");
    const peer = verified(target.value, "workspace");
    const pending = deferred<Awaited<ReturnType<typeof fixture.client.writeWorkspaceFile>>>();
    fixture.client.writeWorkspaceFile.mockReturnValueOnce(pending.promise);
    try {
      await fixture.renderPanel(target, true, peer);
      await waitFor(() => expect(host.querySelector("table input")).not.toBeNull());
      await click(button("Row"));
      const identity = { runtimeKey: "spreadsheet", workspaceId: "work", scope: "conversation", path: target.value, conversationSessionId: "chat" } satisfies Parameters<typeof getFileEditorState>[0];
      expect(getFileEditorState(identity)).toEqual({ editor: "spreadsheet", status: "dirty" });
      expect(getFileEditorState({ ...identity, conversationSessionId: "other-chat" })).toBeUndefined();
      expect(getFileEditorState({ ...identity, runtimeKey: "other-runtime" })).toBeUndefined();
      const panelMenu = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((node) => node.getAttribute("aria-label") === "File actions for table.csv" && node.dataset.slot === "dropdown-menu-trigger");
      await click(required(panelMenu()));
      expectDisabled(menuItem("Download"), "Save changes first");
      await press(menuItem("Copy relative path"), "Escape");
      await click(required(host.querySelector("[data-openwork-link-chevron]")));
      expect(menuItem("Download").getAttribute("aria-disabled")).toBeNull();
      await press(menuItem("Copy path"), "Escape");
      await click(button("Save"));
      expect(getFileEditorState(identity)).toEqual({ editor: "spreadsheet", status: "saving" });
      await act(async () => { pending.reject(new Error("Spreadsheet write failed")); });
      await waitFor(() => expect(getFileEditorState(identity)).toEqual({ editor: "spreadsheet", status: "save-failed" }));
      await click(required(panelMenu()));
      expectDisabled(menuItem("Download"), "Couldn't save your changes");
      await fixture.renderPanel(verified("other.txt"));
      expect(getFileEditorState(identity)).toBeUndefined();
      await fixture.renderPanel(target, false);
      await click(button("Artifact actions"));
      expect(menuItems().map((item) => item.textContent?.trim())).toEqual(["Download"]);
    } finally {
      fixture.queries.clear();
    }
  });
});
