import type { ComposerAttachment } from "@/app/types";
import { resolveAttachmentFileMetadata } from "../../sync/attachment-file-part";

export type FolderFile = { file: File; path: string };

export type FolderSelection = {
  name: string;
  files: FolderFile[];
  skipped: number;
  more: boolean;
};

export type FolderSource =
  | { kind: "picked"; files: readonly File[] }
  | { kind: "dropped"; entry: FileSystemDirectoryEntry };

export type FolderReview = (folder: FolderSelection, attached: readonly ComposerAttachment[]) => Promise<boolean>;

export const FOLDER_SCAN_LIMIT = 2000;

const SYSTEM_NAMES = new Set(["node_modules", "__MACOSX", "Thumbs.db", "desktop.ini"]);

function isLeftOut(name: string) {
  return name.startsWith(".") || SYSTEM_NAMES.has(name);
}

function byPath(first: FolderFile, second: FolderFile) {
  return first.path < second.path ? -1 : first.path > second.path ? 1 : 0;
}

export function pickedFolder(files: readonly File[]): FolderSelection | null {
  const leftOut = new Set<string>();
  const kept: FolderFile[] = [];
  let name = "";
  for (const file of files) {
    const segments = file.webkitRelativePath.split("/");
    if (segments.length < 2 || !segments[0]) continue;
    name ||= segments[0];
    const first = segments.findIndex((segment, index) => index > 0 && isLeftOut(segment));
    if (first > 0) leftOut.add(segments.slice(0, first + 1).join("/"));
    else kept.push({ file, path: file.webkitRelativePath });
  }
  if (!name) return null;
  kept.sort(byPath);
  return { name, files: kept.slice(0, FOLDER_SCAN_LIMIT), skipped: leftOut.size, more: kept.length > FOLDER_SCAN_LIMIT };
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

async function listEntries(directory: FileSystemDirectoryEntry) {
  const reader = directory.createReader();
  const entries: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return entries;
    entries.push(...batch);
  }
}

export async function droppedFolder(root: FileSystemDirectoryEntry): Promise<FolderSelection> {
  const files: FolderFile[] = [];
  const pending = [{ entry: root, path: root.name }];
  let skipped = 0;
  let more = false;
  for (let directory = pending.shift(); directory && !more; directory = pending.shift()) {
    for (const entry of await listEntries(directory.entry)) {
      if (isLeftOut(entry.name)) {
        skipped += 1;
        continue;
      }
      const path = `${directory.path}/${entry.name}`;
      if (isDirectoryEntry(entry)) {
        pending.push({ entry, path });
      } else if (isFileEntry(entry)) {
        if (files.length >= FOLDER_SCAN_LIMIT) {
          more = true;
          break;
        }
        files.push({ file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)), path });
      }
    }
  }
  files.sort(byPath);
  return { name: root.name, files, skipped, more };
}

export function readDrop(transfer: DataTransfer | null): { folders: FileSystemDirectoryEntry[]; files: File[] } {
  const folders: FileSystemDirectoryEntry[] = [];
  const files: File[] = [];
  for (const item of Array.from(transfer?.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry();
    const file = item.getAsFile();
    if (entry && isDirectoryEntry(entry)) folders.push(entry);
    else if (file) files.push(file);
  }
  return { folders, files };
}

export async function addFolder(source: FolderSource, target: {
  review: FolderReview;
  attached: () => readonly ComposerAttachment[];
  attach: (attachments: ComposerAttachment[]) => void;
  unreadable: () => void;
}) {
  let folder: FolderSelection | null;
  try {
    folder = source.kind === "picked" ? pickedFolder(source.files) : await droppedFolder(source.entry);
  } catch {
    folder = null;
  }
  if (!folder) {
    target.unreadable();
    return;
  }
  if (!await target.review(folder, target.attached())) return;
  target.attach(folder.files.map(({ file, path }) => {
    const metadata = resolveAttachmentFileMetadata(file);
    return {
      id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      name: file.name,
      mimeType: metadata.mime,
      size: file.size,
      kind: metadata.kind,
      file,
      previewUrl: metadata.kind === "image" ? URL.createObjectURL(file) : undefined,
      path: `${path.slice(0, path.lastIndexOf("/") + 1)}${metadata.filename}`,
    };
  }));
}

export function attachmentTokens(attachments: readonly ComposerAttachment[]) {
  return attachments.map(({ id }) => `[attachment ${id}]`).join("");
}
