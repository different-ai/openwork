import { useQuery } from "@tanstack/react-query";

import { unwrap } from "@/app/lib/opencode";
import type { Client } from "@/app/types";

export function useCloudPermissionChildTitle(client: Client | null, scope: string, childId: string | null) {
  return useQuery({
    queryKey: ["cloud-permission-child-title", scope, childId],
    enabled: Boolean(client && scope && childId),
    retry: false,
    queryFn: async ({ signal }) => {
      if (!client || !childId) return null;
      const child = unwrap(await client.session.get({ sessionID: childId }, { signal }));
      return child.id === childId && child.parentID ? child.title : null;
    },
  }).data;
}

export function cloudPermissionChildId(metadata: Readonly<Record<string, unknown>> | undefined): string | null {
  const id = metadata?.openworkChildSessionID;
  return typeof id === "string" && /^ses_[a-zA-Z0-9]{1,236}$/.test(id) ? id : null;
}
