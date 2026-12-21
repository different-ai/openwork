"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { artifactKind, artifactTitle, type ArtifactItem, type ArtifactPreviewManifest } from "./artifact";

export type OpenedOpenWorkApp = {
  html: string;
  result: unknown;
};

/** Host-provided I/O and chrome hooks that power shared artifact cards and previews. */
export type ArtifactHostAdapter = {
  scopeKey: readonly unknown[];
  fetchFileBytes: (fileId: string, options?: { signal?: AbortSignal }) => Promise<Uint8Array>;
  fetchFileBlob: (fileId: string, options?: { inline?: boolean; signal?: AbortSignal }) => Promise<Blob>;
  fetchPreviewManifest?: (fileId: string, options?: { signal?: AbortSignal }) => Promise<ArtifactPreviewManifest | null>;
  fetchPreviewPage?: (fileId: string, page: number, options?: { signal?: AbortSignal }) => Promise<Blob>;
  openApp: (appId: string, options?: { signal?: AbortSignal }) => Promise<OpenedOpenWorkApp>;
  callAppTool: (appId: string, name: string, args: Record<string, unknown>) => Promise<unknown>;
  hostName?: string;
  theme?: "light" | "dark";
  copyLinkFor?: (file: ArtifactItem) => string | null;
  downloadFile?: (file: ArtifactItem) => Promise<void>;
  renderMarkdown?: (text: string) => ReactNode;
  menuPopupClassName?: string;
  workbotCompat?: boolean;
  officeVisualReview?: boolean;
  onOfficeVisualReview?: () => void;
};

const ArtifactHostContext = createContext<ArtifactHostAdapter | null>(null);
const OpenArtifactContext = createContext<(file: ArtifactItem) => void>(() => {});
const OpenArtifactIdContext = createContext<string | null>(null);

/** Supplies the host adapter and open-artifact handlers to ArtifactCards and ArtifactView. */
export function ArtifactHostProvider({
  adapter,
  openFile,
  openFileId = null,
  children,
}: {
  adapter: ArtifactHostAdapter;
  openFile?: (file: ArtifactItem) => void;
  openFileId?: string | null;
  children: ReactNode;
}) {
  const noop = useMemo(() => () => {}, []);
  return (
    <ArtifactHostContext.Provider value={adapter}>
      <OpenArtifactContext.Provider value={openFile ?? noop}>
        <OpenArtifactIdContext.Provider value={openFileId}>
          {children}
        </OpenArtifactIdContext.Provider>
      </OpenArtifactContext.Provider>
    </ArtifactHostContext.Provider>
  );
}

/** Reads the active artifact host adapter; throws when used outside ArtifactHostProvider. */
export function useArtifactHost(): ArtifactHostAdapter {
  const host = useContext(ArtifactHostContext);
  if (!host) throw new Error("ArtifactHostProvider is required to render artifacts.");
  return host;
}

/** Callback to open an artifact card in the host's preview surface. */
export function useOpenArtifact() {
  return useContext(OpenArtifactContext);
}

/** Currently open artifact id, used to highlight its card in the transcript. */
export function useOpenArtifactId() {
  return useContext(OpenArtifactIdContext);
}

/** Fetches a file as an object URL using the host adapter. */
export async function fetchArtifactFileUrl(host: ArtifactHostAdapter, id: string, inline = false, type?: string): Promise<string> {
  const blob = await host.fetchFileBlob(id, { inline });
  return URL.createObjectURL(type ? new Blob([blob], { type }) : blob);
}

/** Triggers a browser download for a file artifact via the host adapter. */
export async function downloadArtifactFile(host: ArtifactHostAdapter, file: ArtifactItem): Promise<void> {
  if (host.downloadFile) {
    await host.downloadFile(file);
    return;
  }
  const url = await fetchArtifactFileUrl(host, file.id);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Reads raw bytes of a file artifact via TanStack Query. */
export function useArtifactFileBytes(id: string | null, version?: number, { speculative = false } = {}) {
  const host = useArtifactHost();
  return useQuery({
    queryKey: ["openwork-artifacts", ...host.scopeKey, "bytes", id, version ?? 0],
    enabled: Boolean(id),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 5 * 60_000,
    ...(speculative ? { retry: false, retryOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false } : {}),
    queryFn: ({ signal }) => host.fetchFileBytes(id ?? "", { signal }),
  });
}

const MARKDOWN_CARD_MAX_FILE_BYTES = 128 * 1024;
const MARKDOWN_CARD_SCAN_BYTES = 8 * 1024;

/** Reads a small note's lead from the same scoped bytes cache as the document reader. */
export function useArtifactMarkdownCardText(file: ArtifactItem): string | undefined {
  const small = file.size > 0 && file.size <= MARKDOWN_CARD_MAX_FILE_BYTES;
  const bytes = useArtifactFileBytes(small ? file.id : null, file.updatedAt, { speculative: true }).data;
  return useMemo(() => {
    if (!bytes || bytes.byteLength > MARKDOWN_CARD_MAX_FILE_BYTES) return undefined;
    return new TextDecoder().decode(bytes.subarray(0, MARKDOWN_CARD_SCAN_BYTES), { stream: bytes.byteLength > MARKDOWN_CARD_SCAN_BYTES });
  }, [bytes]);
}

/** Creates an object URL for a file artifact via TanStack Query. */
export function useArtifactFileUrl(id: string | null, version?: number, type?: string) {
  const host = useArtifactHost();
  return useQuery({
    queryKey: ["openwork-artifacts", ...host.scopeKey, "url", id, version ?? 0, type ?? ""],
    enabled: Boolean(id),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 5 * 60_000,
    queryFn: () => fetchArtifactFileUrl(host, id ?? "", false, type),
  });
}

/** Creates an inline image object URL for an image artifact. */
export function useArtifactImageUrl(id: string | null, version?: number) {
  const host = useArtifactHost();
  const query = useQuery({
    queryKey: ["openwork-artifacts", ...host.scopeKey, "image", id, version ?? 0],
    enabled: Boolean(id),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 10 * 60_000,
    queryFn: () => fetchArtifactFileUrl(host, id ?? "", true),
  });
  return query.data ?? null;
}

/** Loads rendered page-image manifest for PDFs and Office documents when supported by the host. */
export function useArtifactPreview(id: string | null, version?: number) {
  const host = useArtifactHost();
  const fetchManifest = host.fetchPreviewManifest;
  return useQuery({
    queryKey: ["openwork-artifacts", ...host.scopeKey, "preview", id, version ?? 0],
    enabled: Boolean(id),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }): Promise<ArtifactPreviewManifest | null> => {
      if (!fetchManifest) return null;
      return fetchManifest(id ?? "", { signal });
    },
  });
}

/** Loads one rendered page image as an object URL. */
export function useArtifactPreviewPage(id: string, page: number, version?: number, enabled = true) {
  const host = useArtifactHost();
  const fetchPage = host.fetchPreviewPage;
  return useQuery({
    queryKey: ["openwork-artifacts", ...host.scopeKey, "preview-page", id, page, version ?? 0],
    enabled: enabled && Boolean(fetchPage),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      if (!fetchPage) throw new Error("This page couldn't load.");
      return URL.createObjectURL(await fetchPage(id, page, { signal }));
    },
  });
}

/** Decodes an HTML file artifact's source once for both its thumbnail and full preview. */
export function useArtifactHtml(file: ArtifactItem | null): string | null {
  const html = file !== null && artifactKind(file) === "html";
  const bytes = useArtifactFileBytes(html ? file.id : null, file?.updatedAt);
  return useMemo(() => (bytes.data ? new TextDecoder().decode(bytes.data.subarray(0, 2_000_000)) : null), [bytes.data]);
}

/** Resolves the consistent title shared by an artifact card and its preview header. */
export function useArtifactTitle(file: ArtifactItem): string {
  return artifactTitle(file, useArtifactHtml(file));
}
