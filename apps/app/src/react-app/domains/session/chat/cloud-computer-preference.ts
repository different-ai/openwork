import type { QueryClient } from "@tanstack/react-query";
import type { CloudChatComputers } from "@openwork/types/den/remote-sessions";
import type { DenClient } from "@/app/lib/den";

type Directory = Pick<DenClient, "listCloudChatComputers">;
type Computers = CloudChatComputers["computers"];

export function cloudComputerDirectory(client: Directory, org: string, scope: string) {
  return {
    queryKey: ["den", "cloud-chat-computers", org, scope],
    queryFn: ({ signal }: { signal: AbortSignal }) => client.listCloudChatComputers(org, signal),
    retry: false,
    networkMode: "always" as const,
    gcTime: 30_000,
  };
}

const preferenceKey = (scope: string) => `openwork.cloud-computer.v1:${scope}`;

function preferredComputer(scope: string) {
  try {
    return window.localStorage.getItem(preferenceKey(scope));
  } catch {
    return null;
  }
}

export function rememberCloudComputer(scope: string, id: string | null) {
  try {
    if (id) window.localStorage.setItem(preferenceKey(scope), id);
    else window.localStorage.removeItem(preferenceKey(scope));
  } catch {
    return;
  }
}

export function newChatComputer(computers: Computers, scope: string) {
  const preferred = preferredComputer(scope);
  return computers.find(row => row.online && row.id === preferred)
    ?? computers.find(row => row.online && row.id === "managed" && row.kind === "cloud_sandbox" && row.folder === "/shared");
}

export async function resolveNewChatComputer(cache: QueryClient, client: Directory, org: string, scope: string) {
  if (!preferredComputer(scope)) return;
  const { computers } = await cache.fetchQuery({
    ...cloudComputerDirectory(client, org, scope),
    staleTime: 0,
  });
  const target = newChatComputer(computers, scope);
  return target?.id === "managed" ? undefined : target;
}
