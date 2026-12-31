import type {
  AgentPartInput,
  FilePartInput,
  TextPartInput,
} from "@opencode-ai/sdk/v2/client";

import type { ComposerDraft, ComposerPart } from "@/app/types";
import {
  composerAttachmentsToWorkspaceFileParts,
  type ChatAttachmentWorkspaceEndpoint,
  type InlineAttachmentParts,
} from "./attachment-file-part";
import type { MediaAnalysisModel } from "./media-understanding";
import {
  firstLineLocalFileParts,
  isReadInlineablePath,
  joinWorkspaceRelativePath,
  toFileUrl,
} from "./prompt-file-parts";
import {
  COMPOSER_DRAFT_TOKEN_RE,
  composerPillFromPart,
  composerPillPromptParts,
  parseComposerPillToken,
  type ComposerPill,
} from "../surface/composer/composer-pills";
import { readExtensionItem } from "@/react-app/kernel/modules/extension-items";
import { commandNoteParts } from "./unknown-command";
import { decodeComposerMentionValue } from "../surface/composer/mention-encoding";

function pastedTextPart(text: string): TextPartInput {
  return { type: "text", text, metadata: { openworkPastedText: true } };
}

async function pillParts(pill: ComposerPill) {
  const [visible, instruction] = composerPillPromptParts(pill);
  if (pill.kind !== "extension-item") return [visible, instruction];
  return [visible, { ...instruction, text: `${instruction.text}\n${await readExtensionItem(pill)}` }];
}

export async function draftToParts(
  draft: ComposerDraft,
  workspaceRoot: string,
  sessionId: string,
  endpoint: ChatAttachmentWorkspaceEndpoint | InlineAttachmentParts | null,
  mediaAnalysis?: { model: MediaAnalysisModel; assertCurrent?: () => void },
) {
  const parts: Array<TextPartInput | FilePartInput | AgentPartInput> = [];
  const root = workspaceRoot.trim();

  const toAbsolutePath = (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("/")) return trimmed;
    if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return trimmed;
    if (!root) return "";
    return joinWorkspaceRelativePath(root, trimmed);
  };

  const filenameFromPath = (path: string) => {
    const normalized = path.replace(/\\/g, "/");
    const segments = normalized.split("/").filter(Boolean);
    return segments[segments.length - 1] ?? "file";
  };

  const visibleOffset = () => parts.reduce((total, part) => {
    if (part.type === "text") return part.synthetic ? total : total + part.text.length;
    if (part.type === "agent") return total + part.name.length + 1;
    if (part.type === "file" && part.source?.type === "file") return total + part.source.text.value.length;
    return total;
  }, 0);

  const fileMentionPart = (absolute: string, mentionPath: string): FilePartInput => {
    const value = `@${mentionPath}`;
    const start = visibleOffset();
    return {
      type: "file",
      mime: "text/plain",
      url: toFileUrl(absolute),
      filename: filenameFromPath(mentionPath),
      source: { type: "file", path: absolute, text: { value, start, end: start + value.length } },
    };
  };

  const attachmentFileById = new Map<string, FilePartInput>();
  const inline = endpoint && "inline" in endpoint ? endpoint : null;
  const mentionFile = (path: string) => {
    if (inline) {
      parts.push({ type: "text", text: `@${path}` });
      if (path.startsWith("/shared/")) {
        parts.push({ type: "text", synthetic: true,
          text: `The user refers to ${JSON.stringify(path)} on the selected computer. Use this exact path in its shared folder.` });
        return;
      }
      parts.push({
        type: "text", synthetic: true,
        text: `The user refers to an earlier attachment named ${JSON.stringify(path)} in this chat. Use the chat copy. If it is unavailable or ambiguous, ask them to attach it again. Do not open a same-named file on the computer.`,
      });
      return;
    }
    const absolute = toAbsolutePath(path);
    if (!absolute) return;
    if (!isReadInlineablePath(absolute)) parts.push({ type: "text", text: absolute });
    else parts.push(fileMentionPart(absolute, path));
  };
  const workspace = endpoint && !("inline" in endpoint) ? endpoint : null;
  if (draft.attachments.length > 0 && inline) {
    const files = await inline.inline(draft.attachments);
    for (const [index, attachment] of draft.attachments.entries()) {
      const filePart = files[index];
      if (filePart) attachmentFileById.set(attachment.id, filePart);
    }
  } else if (draft.attachments.length > 0) {
    if (!workspace) {
      throw new Error("Workspace endpoint is unavailable; attachments could not be copied for tool access.");
    }
    const uploaded = await composerAttachmentsToWorkspaceFileParts({
      attachments: draft.attachments,
      endpoint: workspace,
      sessionId,
      workspaceRoot: root,
      ...(mediaAnalysis ? { mediaAnalysis: {
        ...mediaAnalysis,
        question: (draft.resolvedText || draft.text).replace(/\[attachment [^\]]+\]/g, "").trim()
          || "Summarize the recording and note the times of important events.",
      } } : {}),
    });
    if (uploaded) {
      parts.push(uploaded.note);
      if (uploaded.mediaContext) parts.push(uploaded.mediaContext);
      for (const [index, attachment] of draft.attachments.entries()) {
        const filePart = uploaded.files[index];
        if (filePart) attachmentFileById.set(attachment.id, filePart);
      }
    }
  }

  const hasAttachmentTokens = /\[attachment [^\]]+\]/.test(draft.text);
  if (hasAttachmentTokens || attachmentFileById.size > 0) {
    const pasteByLabel = new Map(
      draft.parts
        .filter((part): part is Extract<ComposerPart, { type: "paste" }> => part.type === "paste")
        .map((part) => [part.label, part.text] as const),
    );
    const segments = draft.text.split(COMPOSER_DRAFT_TOKEN_RE);
    for (const [index, segment] of segments.entries()) {
      if (!segment) continue;
      const pill = parseComposerPillToken(segment);
      if (pill) {
        parts.push(...await pillParts(pill));
        continue;
      }
      const attachmentMatch = segment.match(/^\[attachment (.+)\]$/);
      if (attachmentMatch?.[1]) {
        const filePart = attachmentFileById.get(attachmentMatch[1]);
        if (filePart) {
          parts.push(filePart);
          attachmentFileById.delete(attachmentMatch[1]);
        }
        continue;
      }
      const pasteMatch = segment.match(/^\[pasted text (.+)\]$/);
      if (pasteMatch?.[1]) {
        const pasted = pasteByLabel.get(pasteMatch[1]);
        if (pasted) parts.push(pastedTextPart(pasted));
        continue;
      }
      if (segment.startsWith("@")) {
        const value = decodeComposerMentionValue(segment.slice(1));
        const mentionPart = draft.parts.find((part) =>
          (part.type === "agent" && part.name === value)
          || (part.type === "computer" && part.target === value
            && (index <= 1 && !segments[0] || /\s$/.test(segments[index - 1] ?? "")))
          || (part.type === "file" && part.path === value),
        );
        if (mentionPart?.type === "agent") {
          parts.push({ type: "agent", name: mentionPart.name });
          continue;
        }
        if (mentionPart?.type === "computer") {
          parts.push(...composerPillPromptParts(composerPillFromPart(mentionPart)));
          continue;
        }
        if (mentionPart?.type === "file") {
          mentionFile(mentionPart.path);
          continue;
        }
      }
      parts.push({ type: "text", text: segment });
    }
    for (const filePart of attachmentFileById.values()) {
      parts.push(filePart);
    }
  } else {
    for (const part of draft.parts) {
      if (part.type === "text") {
        parts.push({ type: "text", text: part.text });
        continue;
      }
      if (part.type === "paste") {
        parts.push(pastedTextPart(part.text));
        continue;
      }
      if (part.type === "agent") {
        parts.push({ type: "agent", name: part.name });
        continue;
      }
      if (part.type === "skill" || part.type === "connect-skill" || part.type === "connector" || part.type === "computer" || part.type === "session" || part.type === "personal-agent" || part.type === "extension-item") {
        parts.push(...await pillParts(composerPillFromPart(part)));
        continue;
      }
      if (part.type === "file") {
        mentionFile(part.path);
      }
    }
  }

  parts.push(...firstLineLocalFileParts(draft.resolvedText ?? draft.text, root));
  parts.push(...commandNoteParts(draft));

  return parts;
}
