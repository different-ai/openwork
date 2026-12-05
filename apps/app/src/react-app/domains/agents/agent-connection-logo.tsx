import type { PersonalAgentToolCatalog } from "@openwork/types/den/personal-agents";
import { BookOpen, Monitor, Plug } from "lucide-react";
import { useState } from "react";

import { OpenWorkMark } from "@/components/chat/capability-call-line";
import { composerConnectorLogoUrls } from "@/react-app/design-system/connector-logos";
import type { ConnectorToolIdentity } from "@/react-app/kernel/connector-tool-identity";

import { useAgentsRuntime } from "./agents-runtime";

const SIZES = {
  xs: { tile: "size-[18px] rounded-[5px]", mark: "size-3" },
  sm: { tile: "size-7 rounded-lg", mark: "size-4" },
  md: { tile: "size-10 rounded-xl", mark: "size-5" },
};

const BUILT_IN = new Set(["openwork", "computer", "skills"]);

const comparable = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

function knownIdentity(identities: readonly ConnectorToolIdentity[] | undefined, connectionId: string | null, name: string) {
  if (!identities?.length) return undefined;
  const byConnection = connectionId ? identities.find((identity) => identity.connectionId === connectionId) : undefined;
  if (byConnection) return byConnection;
  const wanted = comparable(name);
  return wanted ? identities.find((identity) => comparable(identity.name) === wanted) : undefined;
}

export function connectorLogoUrls(identities: readonly ConnectorToolIdentity[] | undefined, connectionId: string | null, name: string): string[] {
  if (connectionId && BUILT_IN.has(connectionId)) return [];
  const identity = knownIdentity(identities, connectionId, name);
  const urls = [
    ...(identity?.iconUrl ? [identity.iconUrl] : []),
    ...composerConnectorLogoUrls({ name, serviceUrl: identity?.serviceUrl }),
  ];
  return [...new Set(urls)];
}

export function AgentConnectionLogo({ connectionId, name, size = "sm", muted = false }: {
  connectionId: string | null;
  name: string;
  size?: keyof typeof SIZES;
  muted?: boolean;
}) {
  const identities = useAgentsRuntime()?.connectorIdentities;
  const [failed, setFailed] = useState(0);
  const { tile, mark } = SIZES[size];
  const url = connectorLogoUrls(identities, connectionId, name)[failed];
  return (
    <span aria-hidden="true" data-agent-connection-logo={connectionId ?? name}
      className={`flex shrink-0 items-center justify-center border border-border/70 bg-background text-foreground ${tile} ${muted ? "bg-muted/40 opacity-55 grayscale" : ""}`}>
      {connectionId === "openwork" ? <OpenWorkMark className={mark} />
        : connectionId === "computer" ? <Monitor className={mark} strokeWidth={1.6} />
          : connectionId === "skills" ? <BookOpen className={mark} strokeWidth={1.6} />
            : url ? <img src={url} alt="" decoding="async" className={`${mark} object-contain`} onError={() => setFailed((current) => current + 1)} />
              : <Plug className={`${mark} text-muted-foreground`} strokeWidth={1.6} />}
    </span>
  );
}

export function agentConnectorIdentities(catalog: PersonalAgentToolCatalog | undefined, known?: readonly ConnectorToolIdentity[]) {
  return (catalog?.connections ?? []).map((connection) => {
    const identity = knownIdentity(known, connection.connectionId, connection.name);
    return {
      id: `mcp:${connection.connectionId}`, name: connection.name, connectionId: connection.connectionId,
      iconUrl: connectorLogoUrls(known, connection.connectionId, connection.name)[0] ?? null,
      serviceUrl: identity?.serviceUrl ?? null, toolNamespace: null,
    };
  });
}
