import type { OpenworkServerClient } from "@/app/lib/openwork-server";

export type ArtifactFileLister = Pick<OpenworkServerClient, "listWorkspaceFiles"> & { revision?: string | null; retry?: boolean };

export type ArtifactFileService =
  & Pick<OpenworkServerClient, "readWorkspaceFile" | "downloadWorkspaceFile" | "writeWorkspaceFile" | "writeWorkspaceBinaryFile">
  & Partial<ArtifactFileLister>
  & { revision?: string | null; retry?: boolean; plainErrors?: boolean; editable?: boolean };

export function listsFiles(service: ArtifactFileService): service is ArtifactFileService & ArtifactFileLister {
  return typeof service.listWorkspaceFiles === "function";
}
