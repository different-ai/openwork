import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import { CLOUD_CHAT_MAX_FILES, CLOUD_CHAT_MAX_FILE_BYTES, cloudChatTurnSchema } from "@openwork/types/den/remote-sessions";

import type { ComposerAttachment } from "../src/app/types";
import type { PlusMenuInput } from "../src/react-app/domains/session/surface/composer/composer-plus-menu-model";
import type { FolderReview, FolderSelection } from "../src/react-app/domains/session/surface/composer/folder-attachments";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AttachmentFileChip } = await import("../src/components/chat/composer-pill");
const { parseRemoteRead } = await import("../src/lib/remote-session-thread");
const { remoteTranscriptToUIMessages } = await import("../src/lib/remote-transcript-messages");
const { prepareCloudDraft } = await import("../src/react-app/domains/session/chat/cloud-draft");
const { ConfirmCloudFolder, reviewCloudFolder, useCloudFolderReview } = await import("../src/react-app/domains/session/chat/cloud-folder");
const { renderAttachmentFileChipDom, shortenAttachmentPath } = await import("../src/react-app/domains/session/surface/composer/composer-chips");
const { buildPlusMenuModel } = await import("../src/react-app/domains/session/surface/composer/composer-plus-menu-model");
const { FOLDER_SCAN_LIMIT, addFolder, droppedFolder, pickedFolder } = await import("../src/react-app/domains/session/surface/composer/folder-attachments");
const { pendingMessageParts } = await import("../src/react-app/domains/session/surface/use-displayed-messages");
const { cloudChatSendInput } = await import("../src/react-app/kernel/cloud-chat-send");

let mounted: { host: HTMLElement; root: Root } | null = null;
afterEach(async () => {
  if (!mounted) return;
  const { host, root } = mounted;
  await act(async () => root.unmount());
  host.remove();
  mounted = null;
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function render(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, root };
  await act(async () => root.render(node));
  return host;
}

function picked(path: string, content = "x", type = "") {
  const file = new File([content], path.slice(path.lastIndexOf("/") + 1), { type });
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
}

function loose(name: string) {
  const file = new File(["x"], name);
  Object.defineProperty(file, "webkitRelativePath", { value: "" });
  return file;
}

function sized(path: string, size: number) {
  const file = picked(path);
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function folder(paths: string[], overrides: Partial<FolderSelection> = {}): FolderSelection {
  return { name: "site", files: paths.map(path => ({ file: picked(path), path })), skipped: 0, more: false, ...overrides };
}

function attached(file: File, path?: string): ComposerAttachment {
  return { id: `att-${path ?? file.name}`, file, name: file.name, mimeType: file.type, size: file.size, kind: "file", ...(path ? { path } : {}) };
}

type Tree = { [name: string]: Tree | string };

function directory(name: string, tree: Tree, batch = 2): FileSystemDirectoryEntry {
  const entries = Object.entries(tree).map(([child, value]) => typeof value === "string"
    ? { name: child, isFile: true, isDirectory: false, file: (resolve: (file: File) => void) => resolve(new File([value], child)) }
    : directory(child, value, batch));
  return Object.assign(Object.create(null), {
    name,
    isFile: false,
    isDirectory: true,
    createReader() {
      let offset = 0;
      return {
        readEntries(resolve: (found: unknown[]) => void) {
          resolve(entries.slice(offset, offset + batch));
          offset += batch;
        },
      };
    },
  });
}

const menuInput: PlusMenuInput = {
  view: { kind: "root" }, query: "", skills: [], connectors: [], plugins: [], agents: [], commands: [], files: ["notes/plan.md"], recentIds: [],
};

test("the menu offers a folder only where the surface supports it, directly under Attach a file", () => {
  const kinds = (input: PlusMenuInput) => buildPlusMenuModel(input).groups.map(group => [group.id, group.items.map(item => item.kind)]);
  expect(buildPlusMenuModel({ ...menuInput, folders: false })).toEqual(buildPlusMenuModel(menuInput));
  expect(JSON.stringify(buildPlusMenuModel(menuInput))).not.toContain("attach-folder");
  expect(kinds(menuInput)[0]).toEqual(["attach", ["attach"]]);
  expect(kinds({ ...menuInput, folders: true })[0]).toEqual(["attach", ["attach", "attach-folder"]]);
  expect(kinds({ ...menuInput, query: "plan" }).at(-1)).toEqual(["files", ["file", "attach"]]);
  expect(kinds({ ...menuInput, query: "plan", folders: true }).at(-1)).toEqual(["files", ["file", "attach", "attach-folder"]]);
});

test("a picked folder keeps each file's path and leaves out hidden and system items", () => {
  const selection = pickedFolder([
    picked("site/index.html"),
    picked("site/css/style.css"),
    picked("site/.DS_Store"),
    picked("site/.git/HEAD"),
    picked("site/.git/objects/ab/cd"),
    picked("site/node_modules/left-pad/index.js"),
    picked("site/node_modules/left-pad/package.json"),
    picked("site/assets/.cache/tmp.bin"),
    picked("site/assets/Thumbs.db"),
    picked("site/assets/logo.png"),
  ]);
  expect(selection?.name).toBe("site");
  expect(selection?.files.map(({ path, file }) => [path, file.name])).toEqual([
    ["site/assets/logo.png", "logo.png"],
    ["site/css/style.css", "style.css"],
    ["site/index.html", "index.html"],
  ]);
  expect(selection?.skipped).toBe(5);
  expect(selection?.more).toBe(false);
  expect(pickedFolder([loose("loose.txt")])).toBeNull();
  expect(pickedFolder([])).toBeNull();
  expect(pickedFolder([picked(".config/settings.json")])?.files.map(({ path }) => path)).toEqual([".config/settings.json"]);
});

test("a dropped folder is read in full with the same paths and the same items left out", async () => {
  const selection = await droppedFolder(directory("site", {
    "index.html": "<p>",
    ".DS_Store": "",
    css: { "style.css": "body{}", "print.css": "@media print{}", ".hidden": { "x.css": "" } },
    ".git": { HEAD: "ref" },
    node_modules: { "left-pad": { "index.js": "" } },
    assets: { img: { "logo.png": "png" } },
    empty: {},
  }));
  expect(selection.name).toBe("site");
  expect(selection.files.map(({ path, file }) => [path, file.name])).toEqual([
    ["site/assets/img/logo.png", "logo.png"],
    ["site/css/print.css", "print.css"],
    ["site/css/style.css", "style.css"],
    ["site/index.html", "index.html"],
  ]);
  expect(selection.skipped).toBe(4);
  expect(selection.more).toBe(false);

  const many = Object.fromEntries(Array.from({ length: FOLDER_SCAN_LIMIT + 5 }, (_, index) => [`f${index}.txt`, ""]));
  const huge = await droppedFolder(directory("huge", many, 500));
  expect(huge.files).toHaveLength(FOLDER_SCAN_LIMIT);
  expect(huge.more).toBe(true);
});

test("a folder within the limits is ready, with its size", () => {
  const verdict = reviewCloudFolder({ ...folder([]), files: [
    { file: sized("site/a.txt", 1024), path: "site/a.txt" },
    { file: sized("site/b/c.txt", 2048), path: "site/b/c.txt" },
  ] }, []);
  expect(verdict.problem).toBeNull();
  expect(verdict.bytes).toBe(3072);
});

test("a folder over a limit is refused whole, with the limit and what to do", () => {
  const over = Array.from({ length: CLOUD_CHAT_MAX_FILES + 1 }, (_, index) => `site/f${index}.txt`);
  expect(reviewCloudFolder(folder(over), []).problem)
    .toBe("“site” has 21 files. A message can include up to 20 files. Choose a smaller folder, or attach fewer files.");
  expect(reviewCloudFolder(folder(over.slice(0, 18)), [attached(picked("a.txt")), attached(picked("b.txt")), attached(picked("c.txt"))]).problem)
    .toBe("“site” has 18 files and this message already has 3. A message can include up to 20 files. Choose a smaller folder, or attach fewer files.");
  expect(reviewCloudFolder(folder(over.slice(0, 17)), [attached(picked("a.txt")), attached(picked("b.txt")), attached(picked("c.txt"))]).problem).toBeNull();
  expect(reviewCloudFolder(folder([], { more: true, files: folder(["site/a.txt"]).files }), []).problem)
    .toBe("“site” has more than 2,000 files. A message can include up to 20 files. Choose a smaller folder, or attach fewer files.");

  const heavy = { ...folder([]), files: [{ file: sized("site/video.mov", CLOUD_CHAT_MAX_FILE_BYTES + 1024 * 1024), path: "site/video.mov" }] };
  expect(reviewCloudFolder(heavy, []).problem)
    .toBe("“site” is 21 MB. A message can include up to 20 MB of files. Choose a smaller folder, or attach fewer files.");
  const half = { ...folder([]), files: [{ file: sized("site/half.bin", CLOUD_CHAT_MAX_FILE_BYTES / 2), path: "site/half.bin" }] };
  expect(reviewCloudFolder(half, [attached(sized("other.bin", CLOUD_CHAT_MAX_FILE_BYTES / 2))]).problem).toBeNull();
  expect(reviewCloudFolder(half, [attached(sized("other.bin", CLOUD_CHAT_MAX_FILE_BYTES / 2 + 1024 * 1024))]).problem)
    .toBe("“site” is 10 MB and this message already has 11 MB. A message can include up to 20 MB of files. Choose a smaller folder, or attach fewer files.");

  expect(reviewCloudFolder(folder([]), []).problem).toBe("There are no files to add in “site”.");
  expect(reviewCloudFolder(folder(["site/a.txt"]), [attached(picked("site/a.txt"), "site/a.txt")]).problem)
    .toBe("“site/a.txt” is already attached to this message. Remove it first, or choose a different folder.");
  for (const path of ["site/what?/a.txt", `site/${"d/".repeat(16)}a.txt`, `site/${"n".repeat(300)}/a.txt`]) {
    expect(reviewCloudFolder(folder(["site/ok.txt", path]), []).problem)
      .toBe(`“${path}” can’t be sent because of its name or how deep it sits in the folder. Rename or move it, or attach the other files one by one.`);
  }
});

test("adding a folder attaches every file with its path only after it is confirmed", async () => {
  const files = [picked("site/index.html", "<p>", "text/html"), picked("site/css/style.css", "body{}", "text/css"), picked("site/.DS_Store")];
  const seen: FolderSelection[] = [];
  const outcomes: ComposerAttachment[][] = [];
  const target = (accept: boolean) => ({
    review: (async (selection) => { seen.push(selection); return accept; }) satisfies FolderReview,
    attached: () => [],
    attach: (next: ComposerAttachment[]) => { outcomes.push(next); },
    unreadable: () => { throw new Error("unexpected unreadable folder"); },
  });
  await addFolder({ kind: "picked", files }, target(false));
  expect(outcomes).toEqual([]);
  await addFolder({ kind: "picked", files }, target(true));
  expect(seen.map(({ skipped }) => skipped)).toEqual([1, 1]);
  expect(outcomes).toHaveLength(1);
  expect(outcomes[0]?.map(({ name, path, mimeType, kind, size }) => ({ name, path, mimeType, kind, size }))).toEqual([
    { name: "style.css", path: "site/css/style.css", mimeType: "text/css", kind: "file", size: 6 },
    { name: "index.html", path: "site/index.html", mimeType: "text/html", kind: "file", size: 3 },
  ]);
  expect(new Set(outcomes[0]?.map(({ id }) => id)).size).toBe(2);

  let unreadable = 0;
  await addFolder({ kind: "picked", files: [loose("loose.txt")] }, { ...target(true), unreadable: () => { unreadable += 1; } });
  expect(unreadable).toBe(1);
  expect(outcomes).toHaveLength(1);
});

function ReviewHarness({ expose }: { expose: (review: FolderReview) => void }) {
  const { review, dialog } = useCloudFolderReview();
  expose(review);
  return dialog;
}

test("an over-limit folder attaches nothing and says why; a confirmed folder is added once", async () => {
  let review: FolderReview | null = null;
  await render(<ReviewHarness expose={(next) => { review = next; }} />);
  const run = async (selection: FolderSelection, press: string) => {
    const outcomes: ComposerAttachment[][] = [];
    let done: Promise<void> = Promise.resolve();
    await act(async () => {
      done = addFolder({ kind: "picked", files: selection.files.map(({ file }) => file) }, {
        review: (folderSelection, attachments) => review ? review(folderSelection, attachments) : Promise.resolve(false),
        attached: () => [],
        attach: (next) => { outcomes.push(next); },
        unreadable: () => {},
      });
    });
    const dialog = document.querySelector("[data-cloud-folder-review]");
    const state = dialog?.getAttribute("data-cloud-folder-review");
    const text = dialog?.textContent ?? "";
    const buttons = [...(dialog?.querySelectorAll("button") ?? [])].map(button => button.textContent).filter(label => label !== "Close");
    const button = [...(dialog?.querySelectorAll("button") ?? [])].find(candidate => candidate.textContent === press);
    await act(async () => { button?.click(); await done; });
    return { state, text, buttons, outcomes, open: Boolean(document.querySelector("[data-cloud-folder-review]")) };
  };

  const over = folder(Array.from({ length: CLOUD_CHAT_MAX_FILES + 1 }, (_, index) => `site/f${index}.txt`));
  const blocked = await run(over, "OK");
  expect(blocked.state).toBe("blocked");
  expect(blocked.text).toContain("Can’t add “site”");
  expect(blocked.text).toContain("“site” has 21 files. A message can include up to 20 files. Choose a smaller folder, or attach fewer files. Nothing was attached.");
  expect(blocked.buttons).toContain("OK");
  expect(blocked.buttons).not.toContain("Add folder");
  expect(blocked.outcomes).toEqual([]);
  expect(blocked.open).toBe(false);

  const ready = folder(["site/index.html", "site/css/style.css"]);
  const cancelled = await run(ready, "Cancel");
  expect(cancelled.state).toBe("ready");
  expect(cancelled.outcomes).toEqual([]);
  const added = await run(ready, "Add folder");
  expect(added.outcomes.map(next => next.map(({ path }) => path))).toEqual([["site/css/style.css", "site/index.html"]]);
  expect(added.open).toBe(false);
});

test("the confirmation names the folder, its files and size, and says it is a copy", async () => {
  const verdict = reviewCloudFolder({ name: "site", skipped: 3, more: false, files: [
    { file: sized("site/index.html", 1024), path: "site/index.html" },
    { file: sized("site/css/style.css", 512 * 1024), path: "site/css/style.css" },
  ] }, []);
  await render(<ConfirmCloudFolder verdict={verdict} close={() => {}} add={() => {}} />);
  const dialog = document.querySelector('[data-cloud-folder-review="ready"]');
  expect(dialog?.textContent).toContain("Add “site” to this message?");
  expect(dialog?.textContent).toContain("2 files, 513 KB. A copy is sent with this message. Later changes on your device won’t sync.");
  expect(dialog?.textContent).toContain("3 hidden or system items were left out.");
  expect([...(dialog?.querySelectorAll("li") ?? [])].map(item => item.textContent)).toEqual(["site/index.html", "site/css/style.css"]);

  const single = reviewCloudFolder({ name: "notes", skipped: 1, more: false, files: [{ file: sized("notes/a.txt", 10), path: "notes/a.txt" }] }, []);
  await act(async () => mounted?.root.render(<ConfirmCloudFolder verdict={single} close={() => {}} add={() => {}} />));
  const text = document.querySelector('[data-cloud-folder-review="ready"]')?.textContent ?? "";
  expect(text).toContain("1 file, 10 B.");
  expect(text).toContain("1 hidden or system item was left out.");
});

test("the send request carries each folder file's path and leaves other files exactly as before", async () => {
  const flat = attached(new File(["first"], "data.csv", { type: "text/csv" }));
  const nested = attached(new File(["body{}"], "style.css", { type: "text/css" }), "site/css/style.css");
  const turn = await prepareCloudDraft({ draft: "Review [attachment a][attachment b]", attachments: [flat, nested], mentions: {} }, "Review ");
  expect(turn.files).toEqual([
    { name: "data.csv", mime: "text/csv", data: "Zmlyc3Q=" },
    { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" },
  ]);
  expect(Object.keys(turn.files?.[0] ?? {}).sort()).toEqual(["data", "mime", "name"]);
  expect(cloudChatTurnSchema.safeParse(turn).success).toBe(true);
  const request = cloudChatSendInput({ sessionId: "ses_fixture", messageId: "msg_fixture", expectedBindingRevision: null, turn });
  expect(request.files).toEqual(turn.files);
  expect(JSON.parse(JSON.stringify(request)).files[1].path).toBe("site/css/style.css");

  const plain = await prepareCloudDraft({ draft: "[attachment a]", attachments: [flat], mentions: {} }, "");
  expect(JSON.stringify(plain)).toBe(JSON.stringify({ prompt: "See the attached file.", files: [{ name: "data.csv", mime: "text/csv", data: "Zmlyc3Q=" }] }));

  await expect(prepareCloudDraft({ draft: "", attachments: [nested, { ...nested, id: "again" }], mentions: {} }, "Review"))
    .rejects.toThrow("Two attachments have the same folder path. Remove one and try again.");
  await expect(prepareCloudDraft({ draft: "", attachments: [attached(new File(["x"], "a.txt"), "site/../a.txt")], mentions: {} }, "Review"))
    .rejects.toThrow("unsupported file name");
});

test("chips show a folder file's path, shortened in the middle, with the full path on hover", async () => {
  const long = "site/assets/images/marketing/2026/launch/hero-banner.png";
  expect(shortenAttachmentPath("site/css/style.css")).toBe("site/css/style.css");
  expect(shortenAttachmentPath(long)).toBe("site/…/launch/hero-banner.png");
  expect(shortenAttachmentPath("site/a-very-long-file-name-that-keeps-going-and-going.txt")).toBe("site/a-very…oing-and-going.txt");
  expect(shortenAttachmentPath(`site/deep/${"n".repeat(40)}.txt`)).toBe("site/…/nnnn…nnnnnnnnnnnnnn.txt");

  const dom = document.createElement("span");
  renderAttachmentFileChipDom(dom, { filename: "hero-banner.png", mime: "image/png", bytes: 2048, path: long });
  expect(dom.textContent).toContain("site/…/launch/hero-banner.png");
  const plain = document.createElement("span");
  renderAttachmentFileChipDom(plain, { filename: "hero-banner.png", mime: "image/png", bytes: 2048 });
  const unchanged = document.createElement("span");
  renderAttachmentFileChipDom(unchanged, { filename: "hero-banner.png", mime: "image/png", bytes: 2048, path: undefined });
  expect(plain.outerHTML).toBe(unchanged.outerHTML);
  expect(plain.textContent).toContain("hero-banner.png");
  expect(plain.textContent).not.toContain("site/");

  const host = await render(<>
    <AttachmentFileChip filename="hero-banner.png" mime="image/png" path={long} />
    <AttachmentFileChip filename="notes.txt" mime="text/plain" />
  </>);
  const [nested, flat] = [...host.querySelectorAll<HTMLElement>("[data-attachment-chip]")];
  expect(nested?.title).toBe(long);
  expect(nested?.textContent).toContain("site/…/launch/hero-banner.png");
  expect(flat?.title).toBe("notes.txt");
  expect(flat?.textContent).toContain("notes.txt");
});

test("history and the message being sent show the same path", () => {
  const outcome = parseRemoteRead({ messages: [{
    id: "msg_user", role: "user", text: "Review", createdAt: 1_000,
    files: [{ name: "style.css", mime: "text/css", path: "site/css/style.css" }, { name: "notes.txt", mime: "text/plain", path: "../notes.txt" }],
  }] });
  if (outcome.kind !== "page") throw new Error("expected a page");
  expect(outcome.page.messages[0]?.files).toEqual([
    { name: "style.css", mime: "text/css", path: "site/css/style.css" },
    { name: "notes.txt", mime: "text/plain" },
  ]);
  const [message] = remoteTranscriptToUIMessages(outcome.page.messages, { running: false, cloudSessionId: "ses_0123456789abcdef0123456789abcdef" });
  expect(message?.parts.flatMap(part => part.type === "file" ? [part.filename] : [])).toEqual(["site/css/style.css", "notes.txt"]);

  const nested = attached(new File(["body{}"], "style.css", { type: "text/css" }), "site/css/style.css");
  const server = [{ type: "file" as const, filename: "site/css/style.css", mediaType: "text/css", url: "openwork-cloud-file:ses_fixture/msg_fixture/0" }];
  const { parts } = pendingMessageParts("Review", [nested], server);
  expect(parts.filter(part => part.type === "file").map(part => part.type === "file" ? part.filename : null)).toEqual(["site/css/style.css"]);
});
