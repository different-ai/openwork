import { useMemo, type ReactNode } from "react";

import { MarkdownMediaContext, type MarkdownMedia } from "@/components/markdown/markdown";
import { useOpenTargets } from "@/lib/target-provider";

import { collectChatMediaLinks } from "./media-links";
import { workspaceImagePreview } from "./image-preview";
import { loadChatMedia } from "./media-source";
import { MediaTiles, type MediaTile } from "./media-tiles";

function ChatMediaRow({ media }: { media: MarkdownMedia[] }) {
  const { client, workspaceId, workspaceRoot, sessionId, sessionFileEvidence } = useOpenTargets();
  const items = useMemo(() => media.flatMap<MediaTile>(({ key, href, name, target, kind }) => {
    if (!/^https?:/i.test(href) && (!client || !workspaceId || !target)) return [];
    return [{ key, name, kind, missingFileKey: JSON.stringify([workspaceId, sessionId, href]), load: (signal, element) => loadChatMedia(href, target, { client, workspaceId, workspaceRoot, sessionId, sessionFileEvidence }, signal, element) }];
  }), [media, client, workspaceId, workspaceRoot, sessionId, sessionFileEvidence]);
  return <MediaTiles key={JSON.stringify([workspaceId, workspaceRoot, sessionId])} items={items} />;
}

const chatMedia = { preview: workspaceImagePreview, collect: collectChatMediaLinks, render: (media: MarkdownMedia[]) => <ChatMediaRow media={media} /> };

export function ChatMedia({ children }: { children: ReactNode }) {
  return <MarkdownMediaContext.Provider value={chatMedia}>{children}</MarkdownMediaContext.Provider>;
}
