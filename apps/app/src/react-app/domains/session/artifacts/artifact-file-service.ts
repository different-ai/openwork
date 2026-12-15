import type { OpenworkServerClient } from "@/app/lib/openwork-server";

export type ArtifactFileLister = Pick<OpenworkServerClient, "listWorkspaceFiles">;

export type ArtifactFileService =
  & Pick<OpenworkServerClient, "readWorkspaceFile" | "downloadWorkspaceFile" | "writeWorkspaceFile" | "writeWorkspaceBinaryFile">
  & Partial<ArtifactFileLister>
  & { revision?: string | null; retry?: boolean; plainErrors?: boolean };

export function listsFiles(service: ArtifactFileService): service is ArtifactFileService & ArtifactFileLister {
  return typeof service.listWorkspaceFiles === "function";
}
