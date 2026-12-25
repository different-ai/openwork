import { useCallback, useRef, useState } from "react";
import { CLOUD_CHAT_MAX_FILES, CLOUD_CHAT_MAX_FILE_BYTES } from "@openwork/types/den/remote-sessions";
import { formatAttachmentBytes } from "@/app/lib/v2-prompt-context";
import type { ComposerAttachment } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cloudFileInfo } from "@/react-app/kernel/cloud-chat-send";
import { FOLDER_SCAN_LIMIT, type FolderReview, type FolderSelection } from "../surface/composer/folder-attachments";
import { resolveAttachmentFileMetadata } from "../sync/attachment-file-part";
import { t } from "@/i18n";

export type CloudFolderVerdict = {
  folder: FolderSelection;
  bytes: number;
  problem: string | null;
};

const SMALLER = () => t("session.choose_a_smaller_folder");

function count(total: number, one: string, many: string) {
  return `${total.toLocaleString("en-US")} ${total === 1 ? one : many}`;
}

function folderProblem(folder: FolderSelection, bytes: number, attached: readonly ComposerAttachment[]) {
  const name = `“${folder.name}”`;
  if (!folder.files.length) return t("session.there_are_no_files_to_add_in", { name });
  if (folder.more) {
    return t("session.has_more_than_a_message_can_include", { name, total: count(FOLDER_SCAN_LIMIT, "file", "files"), cloud_chat_max_files: CLOUD_CHAT_MAX_FILES, smaller: SMALLER() });
  }
  if (attached.length + folder.files.length > CLOUD_CHAT_MAX_FILES) {
    const already = attached.length ? ` ${t("session.and_this_message_already_has", { total: attached.length })}` : "";
    return t("session.has_a_message_can_include_up_to", { name, total: count(folder.files.length, "file", "files"), already, cloud_chat_max_files: CLOUD_CHAT_MAX_FILES, smaller: SMALLER() });
  }
  const attachedBytes = attached.reduce((total, attachment) => total + attachment.file.size, 0);
  if (attachedBytes + bytes > CLOUD_CHAT_MAX_FILE_BYTES) {
    const already = attachedBytes ? ` ${t("session.and_this_message_already_has_2", { attached_bytes: formatAttachmentBytes(attachedBytes) })}` : "";
    return t("session.is_a_message_can_include_up_to", { name, bytes: formatAttachmentBytes(bytes), already, cloud_chat_max_file_bytes: formatAttachmentBytes(CLOUD_CHAT_MAX_FILE_BYTES), smaller: SMALLER() });
  }
  const taken = new Set(attached.flatMap(({ path }) => path ? [path] : []));
  for (const { file, path } of folder.files) {
    const { filename, mime } = resolveAttachmentFileMetadata(file);
    let sent = path;
    try {
      sent = cloudFileInfo(filename, mime, path).path ?? path;
    } catch {
      return t("session.cant_be_sent_because_of_its_name", { path });
    }
    if (taken.has(sent)) return t("session.is_already_attached_to_this_message_remove", { path });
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
    ? t("session.left_out", { total: t("session.hidden_items_were", { count: folder.skipped }) })
    : null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent data-cloud-folder-review={problem ? "blocked" : "ready"}>
      <DialogHeader>
        <DialogTitle>{problem ? t("session.cant_add", { name: folder.name }) : t("session.add_to_this_message", { name: folder.name })}</DialogTitle>
        <DialogDescription>
          {problem
            ? t("session.nothing_was_attached", { problem })
            : t("session.a_copy_is_sent_with_this_message", { total: count(folder.files.length, "file", "files"), bytes: formatAttachmentBytes(bytes) })}
        </DialogDescription>
      </DialogHeader>
      {problem ? null : <ul className="max-h-48 overflow-auto rounded-lg bg-muted px-3 py-2 text-sm">
        {folder.files.map(({ path }) => <li key={path} className="wrap-anywhere py-0.5">{path}</li>)}
      </ul>}
      {leftOut ? <p className="text-sm text-muted-foreground">{leftOut}</p> : null}
      <DialogFooter>
        {problem ? <Button onClick={close}>{t("session.ok")}</Button> : <>
          <Button variant="outline" onClick={close}>{t("common.cancel")}</Button>
          <Button onClick={add}>{t("common.add_folder")}</Button>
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
