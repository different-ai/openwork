import type { QueryClient } from "@tanstack/react-query";

import { readDenSettings } from "@/app/lib/den";
import { dispatchDenSettingsChanged } from "@/app/lib/den-session-events";

export function refreshOpenwork(input: {
  queryClient: QueryClient;
  workspaceIds: readonly string[];
  reloadWorkspaceSessions: (workspaceId: string) => Promise<unknown> | void;
}): void {
  void input.queryClient.invalidateQueries();
  for (const workspaceId of input.workspaceIds) void input.reloadWorkspaceSessions(workspaceId);
  dispatchDenSettingsChanged({ settings: readDenSettings() });
}
