import type { CloudChatFile, CloudChatTurn } from "@openwork/types/den/remote-sessions";
import { assertCloudFileLimits, cloudFileInfo, cloudTurnPrompt } from "@/react-app/kernel/cloud-chat-send";
import type { ComposerSessionState } from "../surface/composer-state-store";
import { resolveAttachmentFileMetadata } from "../sync/attachment-file-part";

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

  const sources = attachments.map(({ file, path }) => {
    const { filename, mime } = resolveAttachmentFileMetadata(file);
    return { file, metadata: cloudFileInfo(filename, mime, path) };
  });

  const paths = sources.flatMap(({ metadata }) => metadata.path ? [metadata.path] : []);
  if (new Set(paths).size !== paths.length) {
    throw new Error("Two attachments have the same folder path. Remove one and try again.");
  }

  const files: CloudChatFile[] = [];
  for (const { file, metadata } of sources) {
    try {
      files.push({ ...metadata, data: encodeBase64(await file.arrayBuffer()) });
    } catch {
      throw new Error("Couldn’t read an attachment. Remove it and attach it again.");
    }
  }
  return { prompt, files };
}
