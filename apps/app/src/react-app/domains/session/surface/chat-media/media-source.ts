import { workspaceImagePreview } from "./image-preview";
import type { useOpenTargets } from "@/lib/target-provider";
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { planFileOpen, resolveCollectibleOpenTarget } from "@/react-app/domains/session/artifacts/resolve-open-target";

const MEDIA_TYPES: Record<string, string> = {
  webm: "video/webm", ogv: "video/ogg", mov: "video/quicktime",
};

export type LoadedMedia = { url: string; loadOriginal?: (signal: AbortSignal) => Promise<Blob>; release: () => void };
export type MediaSourceContext = Pick<ReturnType<typeof useOpenTargets>, "client" | "workspaceId" | "workspaceRoot" | "sessionId" | "sessionFileEvidence">;

export async function loadChatMedia(href: string, target: OpenTarget | null, context: MediaSourceContext, signal: AbortSignal, element?: Element): Promise<LoadedMedia> {
  if (/^https?:/i.test(href)) return { url: href, release: () => {} };

  const { client, workspaceId, workspaceRoot, sessionId, sessionFileEvidence } = context;
  if (!client || !workspaceId || !target) throw new Error("Media unavailable");
  signal.throwIfAborted();

  const plan = await planFileOpen(target, {
    origin: "remote", workspaceRoot, canOpenLocally: false, sessionTargets: sessionFileEvidence,
    findInWorkspace: (lookup, options) => resolveCollectibleOpenTarget(client, workspaceId, lookup, sessionId, options),
  });
  signal.throwIfAborted();
  if (plan.kind !== "workspace") throw new Error("Media unavailable");

  const path = plan.target.value;
  if (/\.(png|jpe?g|gif|webp|avif)$/i.test(path)) return workspaceImagePreview(client, workspaceId, sessionId, plan.target, signal, element);
  const result = await client.downloadWorkspaceFile(workspaceId, path, { sessionId, fileScope: plan.target.fileScope });
  const extension = path.split(".").pop()?.toLowerCase();
  const fallbackType = MEDIA_TYPES[extension ?? ""] ?? "video/mp4";
  const contentType = result.contentType && result.contentType !== "application/octet-stream" ? result.contentType : fallbackType;
  const url = URL.createObjectURL(new Blob([result.data], { type: contentType }));
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    URL.revokeObjectURL(url);
  };
  if (signal.aborted) {
    release();
    signal.throwIfAborted();
  }
  return { url, release };
}
