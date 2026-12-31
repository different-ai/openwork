import type { LibraryAddKind } from "./library";

export type DenLibraryTarget = {
  id: string;
  pluginId?: string;
};

export const DEN_ADD_PATHS: Record<LibraryAddKind, string | null> = {
  skill: "/dashboard/plugins/new",
  command: "/dashboard/plugins/new",
  agent: "/dashboard/plugins/new",
  plugin: "/dashboard/plugins/import",
  connection: "/dashboard/mcp-connections",
  mcp: "/dashboard/your-connections",
  "workspace-mcp": null,
};

export function denAddUrl(baseUrl: string, kind: LibraryAddKind): string | null {
  const trimmed = baseUrl.trim();
  const path = DEN_ADD_PATHS[kind];
  if (!trimmed || !path) return null;
  return new URL(path, trimmed).toString();
}

function libraryPluginId({ id, pluginId }: DenLibraryTarget) {
  if (pluginId) return pluginId;
  if (id.startsWith("openwork-connect://")) return id.slice("openwork-connect://".length).split("/")[1];
  if (id.startsWith("openwork-connect:")) return id.split(":")[1];
  if (id.startsWith("marketplace:")) return id.split(":").at(-1);
}

export function denLibraryDestination(target: DenLibraryTarget) {
  const connector = target.id.startsWith("org-mcp:");
  const id = connector ? target.id.slice("org-mcp:".length) : libraryPluginId(target);
  if (!id || id === "." || id === ".." || /[/\\]/.test(id)) return null;
  const segment = encodeURIComponent(id);
  return {
    admin: `${connector ? "mcp-connections" : "plugins"}/${segment}`,
    library: `/dashboard/library/${connector ? "connectors" : "plugins"}/${segment}`,
  };
}
