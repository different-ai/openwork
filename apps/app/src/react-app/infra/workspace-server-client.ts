import { useMemo } from "react";

import {
  resolveWorkspaceEndpoint,
  type LocalServerHandle,
  type ResolvedWorkspaceEndpoint,
} from "@/app/lib/workspace-endpoint";

export type WorkspaceServerClientWorkspace = Parameters<typeof resolveWorkspaceEndpoint>[0];
export type WorkspaceServerClientResolver = (
  workspace: WorkspaceServerClientWorkspace,
) => ResolvedWorkspaceEndpoint | null;

type NormalizedLocalServer = {
  baseUrl: string;
  token: string;
  cloudEngine: boolean;
};

function trim(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

function normalizeLocalServer(localServer: LocalServerHandle): NormalizedLocalServer {
  return {
    baseUrl: trim(localServer.baseUrl),
    token: trim(localServer.token),
    cloudEngine: localServer.cloudEngine === true,
  };
}

function cacheKey(parts: string[]): string {
  return parts.join("\u001f");
}

export function createWorkspaceServerClientCacheKey(
  workspace: WorkspaceServerClientWorkspace,
  localServer: LocalServerHandle,
): string {
  if (!workspace) return "workspace:none";

  const normalizedLocalServer = normalizeLocalServer(localServer);
  return cacheKey([
    normalizedLocalServer.cloudEngine ? "workspace:cloud" : "workspace:local",
    trim(workspace.id),
    normalizedLocalServer.baseUrl,
    normalizedLocalServer.token,
  ]);
}

export function createWorkspaceServerClientResolver(
  localServer: LocalServerHandle,
): WorkspaceServerClientResolver {
  const normalizedLocalServer = normalizeLocalServer(localServer);
  const cache = new Map<string, ResolvedWorkspaceEndpoint | null>();

  return (workspace) => {
    const key = createWorkspaceServerClientCacheKey(workspace, normalizedLocalServer);
    if (cache.has(key)) {
      const cached = cache.get(key);
      return cached === undefined ? null : cached;
    }

    const endpoint = resolveWorkspaceEndpoint(workspace, normalizedLocalServer);
    cache.set(key, endpoint);
    return endpoint;
  };
}

export function createWorkspaceServerClientResolverState(localServer: LocalServerHandle) {
  let current = normalizeLocalServer(localServer);
  let resolver = createWorkspaceServerClientResolver(current);
  return {
    resolve(workspace: WorkspaceServerClientWorkspace) {
      return resolver(workspace);
    },
    update(nextServer: LocalServerHandle): WorkspaceServerClientResolver {
      const next = normalizeLocalServer(nextServer);
      if (next.baseUrl !== current.baseUrl || next.token !== current.token || next.cloudEngine !== current.cloudEngine) {
        current = next;
        resolver = createWorkspaceServerClientResolver(next);
      }
      return resolver;
    },
  };
}

export function useWorkspaceServerClient(
  workspace: WorkspaceServerClientWorkspace,
  localServer: LocalServerHandle,
): ResolvedWorkspaceEndpoint | null {
  const localBaseUrl = trim(localServer.baseUrl);
  const localToken = trim(localServer.token);
  const cloudEngine = localServer.cloudEngine === true;
  const workspaceKey = createWorkspaceServerClientCacheKey(workspace, {
    baseUrl: localBaseUrl,
    token: localToken,
    cloudEngine,
  });

  return useMemo(
    () => createWorkspaceServerClientResolver({ baseUrl: localBaseUrl, token: localToken, cloudEngine })(workspace),
    [workspaceKey],
  );
}
