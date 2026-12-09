import type { FileActionOs, FileActionPreview, FileActionTarget, FileVerification } from "@/components/ui/file-actions/types";
import type { Platform } from "@/react-app/kernel/platform";
import { parseLocalPathReference } from "../local-path";
import type { OpenTargetPreview, OpenTargetVerification } from "../open-target";
import { localArtifactPath, type FileOrigin } from "../resolve-open-target";

export const fileActionTypeParity = {
  preview: true,
  os: true,
  verification: true,
} satisfies {
  preview: [OpenTargetPreview, FileActionPreview] extends [FileActionPreview, OpenTargetPreview] ? true : never;
  os: [Platform["os"], FileActionOs | undefined] extends [FileActionOs | undefined, Platform["os"]] ? true : never;
  verification: [OpenTargetVerification, FileVerification] extends [FileVerification, OpenTargetVerification] ? true : never;
};

export function copyFilePath(target: Extract<FileActionTarget, { kind: "reference" | "scoped-file" }>, context: {
  origin: FileOrigin;
  workspaceRoot?: string | null;
  homeDir?: string | null;
}): { text: string; relativeToChatFolder: boolean } {
  const value = target.kind === "scoped-file" ? target.path : target.reference;
  const literal = target.reference;
  if (target.verification !== "verified-present") {
    return { text: literal ? parseLocalPathReference(literal)?.path ?? literal : value, relativeToChatFolder: false };
  }
  if (context.origin !== "local") {
    return { text: value, relativeToChatFolder: context.origin === "remote" && target.kind === "scoped-file" && target.scope === "conversation" };
  }
  if (target.native) return { text: target.native.path, relativeToChatFolder: false };
  if (target.kind === "scoped-file") return { text: value, relativeToChatFolder: false };
  return { text: localArtifactPath(context.workspaceRoot, value, context.homeDir) ?? value, relativeToChatFolder: false };
}
