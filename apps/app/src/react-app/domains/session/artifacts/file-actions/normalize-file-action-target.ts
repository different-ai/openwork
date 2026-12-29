import type { FileUIPart } from "ai";
import type { FileActionNativeTarget, FileActionTarget } from "@/components/ui/file-actions/types";
import { isChatAttachmentUrl, workspaceInboxPath } from "../../sync/attachment-file-part";
import { localPathName, parseLocalPathReference, resolveLocalPath, type LocalPathContext } from "../local-path";
import { classifyOpenTarget, openTargetFromUrl, openTargetVerification, type OpenTarget } from "../open-target";
import { contextualizeFileTarget } from "../path-reference-context";
import { nativeFileActionForAbsolutePath, openTargetFromLocalPath, type FileOrigin } from "../resolve-open-target";
import { t } from "@/i18n";

type NormalizeContext = LocalPathContext & { origin: FileOrigin; sourceSessionId?: string; literalReference?: string };

function workspaceRelative(path: string) {
  return !/^(?:[\\/]|~[\\/]|[A-Za-z]:)|[\u0000-\u001f\u007f]/.test(path) && path.split(/[/\\]/).every((segment) => segment !== "" && !/^\.{1,2}\s*$/.test(segment));
}

export function isFileActionUrl(url: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function getNativeTarget(target: OpenTarget, context: NormalizeContext): FileActionNativeTarget | undefined {
  if (context.origin !== "local") return undefined;
  const verified = openTargetVerification(target) === "verified-present";
  const reference = workspaceRelative(target.value)
    ? { path: target.value, anchor: "relative", bare: false } as const
    : parseLocalPathReference(target.value);
  const referencedPath = reference && target.fileScope !== "conversation" && (verified || reference.anchor !== "relative")
    ? resolveLocalPath(reference, context) : null;
  const absolute = (verified ? target.resolvedPath : undefined) ?? referencedPath;
  const native = absolute ? nativeFileActionForAbsolutePath(context.workspaceRoot, absolute) : null;
  return native && (verified || native.action === "reveal") ? { path: native.path, access: native.action } : undefined;
}

export function normalizeFileActionTarget(target: OpenTarget, context: NormalizeContext): FileActionTarget {
  if (target.kind === "url") {
    return isFileActionUrl(target.value) ? { kind: "url", url: target.value, name: target.name } : { kind: "unsupported", name: target.name };
  }
  const verification = openTargetVerification(target);
  const native = getNativeTarget(target, context);
  const file = { name: target.name, preview: target.preview, verification, native, sourceSessionId: context.sourceSessionId };
  const literal = context.literalReference ?? target.value;
  if (workspaceRelative(target.value) && (target.fileScope || verification === "verified-present")) {
    return { ...file, kind: "scoped-file", path: target.value, scope: target.fileScope ?? "workspace", reference: literal };
  }
  return { ...file, kind: "reference", reference: literal, pathHints: target.pathHints };
}

export function normalizeMarkdownFileActionTarget(occurrence: {
  href: string;
  decode?: boolean;
  directory?: string | null;
  target?: OpenTarget;
}, context: NormalizeContext): FileActionTarget {
  if (occurrence.href.trim().startsWith("#")) return { kind: "unsupported", name: occurrence.href };
  const reference = openTargetFromLocalPath(occurrence.href, { decode: occurrence.decode });
  const target = occurrence.target ?? openTargetFromUrl(occurrence.href) ?? reference;
  if (!target) return { kind: "unsupported", name: occurrence.href };
  return normalizeFileActionTarget(contextualizeFileTarget(target, occurrence.directory ?? null), { ...context, literalReference: reference?.value });
}

export function normalizeWorkspaceTreeFileActionTarget(entry: { path: string }, context: NormalizeContext): FileActionTarget {
  const { path } = entry;
  const name = localPathName(path);
  if (!workspaceRelative(path)) return { kind: "unsupported", name };
  return normalizeFileActionTarget({
    id: `file:${path}`, kind: "file", value: path, name, preview: classifyOpenTarget(path, "file"),
    confidence: 100, reason: "workspace tree", fileScope: "workspace", verification: "verified-present",
  }, context);
}

export function normalizeCompactFileActionTarget(row: OpenTarget, context: NormalizeContext): FileActionTarget {
  return normalizeFileActionTarget(row, context);
}

export function normalizeAttachmentFileActionTarget(part: Pick<FileUIPart, "url" | "filename">, context: NormalizeContext): FileActionTarget {
  const { url } = part;
  const file = /^file:/i.test(url) ? openTargetFromLocalPath(url) : null;
  const name = part.filename || file?.name || (url.startsWith("data:") ? t("common.attached_file") : url || t("composer.file_kind"));
  if (/^(blob|data):/i.test(url)) return { kind: "inline-download", url, name };
  if (file && isChatAttachmentUrl(url)) {
    const marker = `/${workspaceInboxPath("chat-attachments")}/`;
    const index = file.value.lastIndexOf(marker);
    if (index >= 0) {
      const path = file.value.slice(index + 1);
      if (workspaceRelative(path)) {
        return normalizeFileActionTarget({
          ...file, name, value: path, fileScope: "workspace", verification: "unverified",
        }, context);
      }
    }
  }
  if (file) return normalizeFileActionTarget({ ...file, name }, context);
  return isFileActionUrl(url) ? { kind: "url", url, name } : { kind: "unsupported", name };
}
