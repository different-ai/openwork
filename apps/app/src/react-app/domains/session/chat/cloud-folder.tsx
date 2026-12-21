import { useCallback, useRef, useState } from "react";
import { CLOUD_CHAT_MAX_FILES, CLOUD_CHAT_MAX_FILE_BYTES } from "@openwork/types/den/remote-sessions";
import { formatAttachmentBytes } from "@/app/lib/v2-prompt-context";
import type { ComposerAttachment } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cloudFileInfo } from "@/react-app/kernel/cloud-chat-send";
import { FOLDER_SCAN_LIMIT, type FolderReview, type FolderSelection } from "../surface/composer/folder-attachments";
import { resolveAttachmentFileMetadata } from "../sync/attachment-file-part";

export type CloudFolderVerdict = {
  folder: FolderSelection;
  bytes: number;
  problem: string | null;
};

const SMALLER = "Choose a smaller folder, or attach fewer files.";

function count(total: number, one: string, many: string) {
  return `${total.toLocaleString("en-US")} ${total === 1 ? one : many}`;
}

function folderProblem(folder: FolderSelection, bytes: number, attached: readonly ComposerAttachment[]) {
  const name = `“${folder.name}”`;
  if (!folder.files.length) return `There are no files to add in ${name}.`;
  if (folder.more) {
    return `${name} has more than ${count(FOLDER_SCAN_LIMIT, "file", "files")}. A message can include up to ${CLOUD_CHAT_MAX_FILES} files. ${SMALLER}`;
  }
  if (attached.length + folder.files.length > CLOUD_CHAT_MAX_FILES) {
    const already = attached.length ? ` and this message already has ${attached.length}` : "";
    return `${name} has ${count(folder.files.length, "file", "files")}${already}. A message can include up to ${CLOUD_CHAT_MAX_FILES} files. ${SMALLER}`;
  }
  const attachedBytes = attached.reduce((total, attachment) => total + attachment.file.size, 0);
  if (attachedBytes + bytes > CLOUD_CHAT_MAX_FILE_BYTES) {
    const already = attachedBytes ? ` and this message already has ${formatAttachmentBytes(attachedBytes)}` : "";
    return `${name} is ${formatAttachmentBytes(bytes)}${already}. A message can include up to ${formatAttachmentBytes(CLOUD_CHAT_MAX_FILE_BYTES)} of files. ${SMALLER}`;
  }
  const taken = new Set(attached.flatMap(({ path }) => path ? [path] : []));
  for (const { file, path } of folder.files) {
    const { filename, mime } = resolveAttachmentFileMetadata(file);
    let sent = path;
    try {
      sent = cloudFileInfo(filename, mime, path).path ?? path;
    } catch {
      return `“${path}” can’t be sent because of its name or how deep it sits in the folder. Rename or move it, or attach the other files one by one.`;
    }
    if (taken.has(sent)) return `“${path}” is already attached to this message. Remove it first, or choose a different folder.`;
    taken.add(sent);
  }
  return null;
}

export function reviewCloudFolder(folder: FolderSelection, attached: readonly ComposerAttachment[]): CloudFolderVerdict {
  const bytes = folder.files.reduce((total, { file }) => total + file.size, 0);
  return { folder, bytes, problem: folderProblem(folder, bytes, attached) };
}

export function ConfirmCloudFolder({ verdict, close, add }: { verdict: CloudFolderVerdict; close: () => void; add: () => void }) {
  const { folder, bytes, problem } = verdict;
  const leftOut = folder.skipped
    ? `${count(folder.skipped, "hidden or system item was", "hidden or system items were")} left out.`
    : null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent data-cloud-folder-review={problem ? "blocked" : "ready"}>
      <DialogHeader>
        <DialogTitle>{problem ? `Can’t add “${folder.name}”` : `Add “${folder.name}” to this message?`}</DialogTitle>
        <DialogDescription>
          {problem
            ? `${problem} Nothing was attached.`
            : `${count(folder.files.length, "file", "files")}, ${formatAttachmentBytes(bytes)}. A copy is sent with this message. Later changes on your device won’t sync.`}
        </DialogDescription>
      </DialogHeader>
      {problem ? null : <ul className="max-h-48 overflow-auto rounded-lg bg-muted px-3 py-2 text-sm">
        {folder.files.map(({ path }) => <li key={path} className="wrap-anywhere py-0.5">{path}</li>)}
      </ul>}
      {leftOut ? <p className="text-sm text-muted-foreground">{leftOut}</p> : null}
      <DialogFooter>
        {problem ? <Button onClick={close}>OK</Button> : <>
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button onClick={add}>Add folder</Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

type Pending = { verdict: CloudFolderVerdict; resolve: (added: boolean) => void };

export function useCloudFolderReview() {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);
  const finish = useCallback((added: boolean) => {
    current.current?.resolve(added);
    current.current = null;
    setPending(null);
  }, []);
  const review = useCallback<FolderReview>((folder, attached) => new Promise<boolean>((resolve) => {
    current.current?.resolve(false);
    const verdict = reviewCloudFolder(folder, attached);
    current.current = { verdict, resolve: added => resolve(added && !verdict.problem) };
    setPending(current.current);
  }), []);
  const dialog = pending
    ? <ConfirmCloudFolder verdict={pending.verdict} close={() => finish(false)} add={() => finish(true)} />
    : null;
  return { review, dialog };
}
