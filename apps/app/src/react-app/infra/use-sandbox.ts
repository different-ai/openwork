import { useState } from "react";
import type { OpenworkSandboxSettingsResponse, OpenworkSandboxStatusResponse } from "@/app/lib/openwork-server";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { OpenworkServerError, type OpenworkServerClient } from "@/app/lib/openwork-server";

type SandboxConnection = { client: OpenworkServerClient | null; workspaceId: string | null };

export function sandboxSettingsPollInterval(settings: Pick<OpenworkSandboxSettingsResponse, "verification" | "pending"> | null | undefined, mountedMs: number): number | false {
  if (settings?.verification === "checking" || settings?.verification === "refreshing") return 1_000;
  if (settings?.verification === "unavailable") return mountedMs < 120_000 ? 5_000 : false;
  return settings?.pending ? 1_000 : false;
}

export function sandboxSettingsQuery({ client, workspaceId }: SandboxConnection) {
  return queryOptions({
    queryKey: ["openwork-server", client?.baseUrl, workspaceId, "sandbox-settings"],
    queryFn: async () => {
      if (!client || !workspaceId) return null;
      try {
        return await client.getSandboxSettings(workspaceId);
      } catch (error) {
        if (error instanceof OpenworkServerError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: Boolean(client && workspaceId),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchIntervalInBackground: false,
  });
}

export function useSandboxSettings(connection: SandboxConnection) {
  const [mountedAt] = useState(() => Date.now());
  const options = sandboxSettingsQuery(connection);
  const settings = useQuery({
    ...options,
    refetchInterval: ({ state }) => state.status === "error" ? false : sandboxSettingsPollInterval(state.data, Date.now() - mountedAt),
  });
  return { settings, queryKey: options.queryKey };
}

export function sandboxStatusQueryKey({ client, workspaceId }: SandboxConnection) {
  return ["openwork-server", client?.baseUrl, workspaceId, "sandbox-status"];
}

export function sandboxStatusPollInterval(status: Pick<OpenworkSandboxStatusResponse, "state"> | null | undefined, settledMs: number): number | false {
  if (!status) return false;
  if (status.state === "preparing") return 500;
  if (status.state === "idle" || status.state === "off") return 2_000;
  return settledMs;
}

export function useSandboxStatus(connection: SandboxConnection, observe: boolean, settledMs = 10_000) {
  const { client, workspaceId } = connection;
  const queryKey = sandboxStatusQueryKey(connection);
  const status = useQuery({
    queryKey,
    queryFn: async () => {
      if (!client || !workspaceId) return null;
      try {
        return await client.getSandboxStatus(workspaceId);
      } catch (error) {
        if (error instanceof OpenworkServerError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: observe && Boolean(client && workspaceId),
    retry: false,
    refetchIntervalInBackground: false,
    refetchInterval: ({ state }) => state.status === "error" ? false : sandboxStatusPollInterval(state.data, settledMs),
  });
  return { status, queryKey };
}

export function sandboxSupportQueryKey(client: OpenworkServerClient | null) {
  return ["openwork-server", client?.baseUrl, "sandbox-support"];
}

export function useSandboxSupport(client: OpenworkServerClient | null) {
  const queryClient = useQueryClient();
  const queryKey = sandboxSupportQueryKey(client);
  const support = useQuery({
    queryKey,
    queryFn: async () => {
      if (!client) return null;
      try {
        return await client.getSandboxSupport();
      } catch (error) {
        if (error instanceof OpenworkServerError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: Boolean(client),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) => state.data?.state === "turning_on" ? 2_000 : false,
  });
  const turnOn = useMutation({
    mutationFn: async () => client ? client.turnOnSandboxSupport() : null,
    onSuccess: (next) => queryClient.setQueryData(queryKey, next),
  });
  return { support, turnOn };
}

export function useSandboxConnectors({ client, workspaceId }: SandboxConnection, enabled: boolean) {
  const queryKey = ["openwork-server", client?.baseUrl, workspaceId, "sandbox-connectors"];
  const connectors = useQuery({
    queryKey,
    queryFn: async () => {
      if (!client || !workspaceId) return null;
      try {
        return await client.getSandboxConnectors(workspaceId);
      } catch (error) {
        if (error instanceof OpenworkServerError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: enabled && Boolean(client && workspaceId),
    retry: false,
  });
  return { connectors, queryKey };
}
