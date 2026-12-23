import { useRef, useState } from "react";
import { PERSONAL_AGENT_IMAGE_MAX_BYTES, PERSONAL_AGENT_IMAGES_MAX, personalAgentImageSchema, type PersonalAgentImage } from "@openwork/types/den/personal-agents";
import type { AgentsRuntime } from "./agents-runtime";

export type AgentDraftImage = PersonalAgentImage & { url: string };
export function useAgentImages(runtime: AgentsRuntime, agentId: string) {
  const [items, setItems] = useState<AgentDraftImage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const current = useRef(items);
  current.current = items;
  return {
    items, busy, error,
    clear: () => setItems([]),
    restore: (images: AgentDraftImage[]) => setItems(current => current.length ? current : images),
    onRemove: (id: string) => setItems(current => current.filter(image => image.id !== id)),
    onAdd: async (files: File[]) => {
      if (pending.current) return;
      if (files.length + current.current.length > PERSONAL_AGENT_IMAGES_MAX) { setError("Attach up to 4 images. Remove one and try again."); return; }
      if (files.some(file => !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type) || !file.size || file.size > PERSONAL_AGENT_IMAGE_MAX_BYTES)) {
        setError("Choose PNG, JPEG, GIF or WebP images under 5 MB each."); return;
      }
      pending.current = true; setBusy(true); setError(undefined);
      try {
        for (const file of files) {
          const url = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file);
          });
          const image = personalAgentImageSchema.parse(await runtime.client.uploadPersonalAgentThreadImage(runtime.organizationId, agentId,
            { name: file.name || "image.png", mediaType: file.type, data: url.slice(url.indexOf(",") + 1) }));
          setItems(current => [...current, { ...image, url }]);
        }
      } catch { setError("Couldn’t attach the image. Try again."); }
      finally { pending.current = false; setBusy(false); }
    },
  };
}
