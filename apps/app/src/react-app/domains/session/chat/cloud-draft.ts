import type { FilePartInput } from "@opencode-ai/sdk/v2/client";
import type { CloudChatFile, CloudChatTurn } from "@openwork/types/den/remote-sessions";
import type { ComposerAttachment } from "@/app/types";
import { assertCloudFileLimits, assertCloudFilePaths, cloudFileInfo, cloudTurnPrompt } from "@/react-app/kernel/cloud-chat-send";
import type { ComposerSessionState } from "../surface/composer-state-store";
import { resolveAttachmentFileMetadata, type InlineAttachmentParts } from "../sync/attachment-file-part";
import { t } from "@/i18n";

const ATTACHMENT_MARKER = /\[attachment [^\]\r\n]+\]/g;

function encodeBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 3 * 8192;
  let data = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    data += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return data;
}

async function cloudFiles(attachments: readonly ComposerAttachment[]): Promise<CloudChatFile[]> {
  assertCloudFileLimits(attachments.map(({ file }) => file.size));
  const sources = attachments.map(({ file, path }) => {
    const { filename, mime } = resolveAttachmentFileMetadata(file);
    return { file, metadata: cloudFileInfo(filename, mime, path) };
  });
  assertCloudFilePaths(sources.map(({ metadata }) => metadata));

  const files: CloudChatFile[] = [];
  for (const { file, metadata } of sources) {
    try {
      files.push({ ...metadata, data: encodeBase64(await file.arrayBuffer()) });
    } catch {
      throw new Error(t("session.couldnt_read_an_attachment_remove_it_and"));
    }
  }
  return files;
}

export const cloudInlineAttachments: InlineAttachmentParts = {
  async inline(attachments) {
    return (await cloudFiles(attachments)).map(({ name, mime, data, path }): FilePartInput & { path?: string } => ({
      type: "file",
      url: `data:${mime};base64,${data}`,
      filename: name,
      mime,
      ...(path ? { path } : {}),
    }));
  },
};

export async function prepareCloudDraft(
  submitted: Pick<ComposerSessionState, "draft" | "attachments" | "mentions">,
  resolved: string,
): Promise<CloudChatTurn> {
  const { attachments } = submitted;
  assertCloudFileLimits(attachments.map(({ file }) => file.size));

  const markers = new Set(submitted.draft.match(ATTACHMENT_MARKER));
  const text = resolved.replace(ATTACHMENT_MARKER, (marker) => markers.has(marker) ? "" : marker);
  const prompt = cloudTurnPrompt(text, attachments.length);
  if (!attachments.length) return { prompt };
  return { prompt, files: await cloudFiles(attachments) };
}
