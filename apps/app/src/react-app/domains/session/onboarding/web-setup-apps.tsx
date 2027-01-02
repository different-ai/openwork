import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronRight, Plug } from "lucide-react";
import { z } from "zod";
import { DenApiError, readDenSettings, type DenExternalMcpConnection, type DenExternalMcpPreset } from "@/app/lib/den";
import { denConnectorSetupUrl } from "@/app/lib/den-dashboard-links";
import { readWebHandoff, writeWebHandoff } from "@/react-app/kernel/web-chat-handoff";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { onboardingConnectorLogo } from "@/react-app/design-system/connector-logos";
import { isOrgMcpConnectionReady } from "@/react-app/kernel/connector-ready";
import { connectorNeedsOrganizationApp, connectorUrlKey } from "@/react-app/kernel/connector-setup";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { currentWebAccount, type WebAccount } from "@/react-app/kernel/web-setup-context";

type Choice = { label: string; id: string; connection?: DenExternalMcpConnection; preset?: DenExternalMcpPreset; admin: boolean; done: boolean };
const priority = ["google workspace", "gmail", "notion", "slack", "linear", "figma", "github", "canva"];
const rank = (row: Choice) => {
  const index = priority.indexOf(row.label.toLowerCase());
  return (row.admin ? 100 : row.done ? 50 : row.connection ? 0 : 20) + (index === -1 ? priority.length : index);
};

export function webAppChoices(connections: DenExternalMcpConnection[], presets: DenExternalMcpPreset[]) {
  const known = new Set(connections.map(row => connectorUrlKey(row.url)).filter(Boolean));
  const choices: Choice[] = [];
  for (const connection of connections) {
    if (connection.authType !== "oauth" || connection.credentialMode !== "per_member") continue;
    if (connection.nativeProviderKey ? connection.nativeProviderKey !== "google-workspace" : !connectorUrlKey(connection.url)) continue;
    const admin = !!(connection.setupRequired || connection.issuerReviewRequired || connection.reconnectActionOwner === "organization_admin");
    choices.push({ id: connection.id, label: connection.name, connection, admin, done: !admin && isOrgMcpConnectionReady(connection) });
  }
  for (const preset of presets) {
    const key = connectorUrlKey(preset.url);
    if (!key || known.has(key) || preset.authType !== "oauth" || preset.registrationStatus === "no_auth") continue;
    known.add(key);
    choices.push({ id: preset.presetId, label: preset.displayName, preset, admin: connectorNeedsOrganizationApp(preset, true), done: false });
  }
  return choices.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

export function WebApps({ account, canManage, expanded, expand, refresh, close, library, onlyConnectionId }: {
  account: WebAccount; canManage: boolean; expanded: boolean; expand: () => void;
  refresh: () => void; close: () => void; library: () => void; onlyConnectionId?: string;
}) {
  const { org, client, scope } = account;
  const key = onlyConnectionId ? `connect:${scope}:${onlyConnectionId}` : `connect:${scope}`;
  const [waiting, setWaiting] = useState(() => readWebHandoff(key, z.string()));
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [authorization, setAuthorization] = useState<string | null>(null);
  const [selected, setSelected] = useState<Choice | null>(null);
  const attempt = useRef(0);
  const container = useRef<HTMLDivElement>(null);
  const connections = useQuery({
    queryKey: ["den", "web-setup-apps", key, waiting],
    queryFn: async ({ signal }) => {
      const inventory = await client.listMcpConnections(org);
      signal.throwIfAborted();
      if (waiting && currentWebAccount(account) && readWebHandoff(key, z.string()) === waiting
        && webAppChoices(inventory, []).some(row => row.id === waiting && row.done)) {
        writeWebHandoff(key, null);
        setAuthorization(null);
        refresh();
      }
      return inventory;
    },
    refetchOnWindowFocus: "always", retry: false, gcTime: 0,
    refetchInterval: query => waiting && query.state.data?.some(row => row.id === waiting && !isOrgMcpConnectionReady(row))
      && query.state.dataUpdateCount < 12 ? 4_000 : false,
  });
  const presets = useQuery({
    queryKey: ["den", "web-setup-presets", scope],
    queryFn: () => client.listMcpConnectionPresets(org), retry: false, staleTime: 60_000, enabled: !onlyConnectionId,
  });
  const choices = webAppChoices(connections.data ?? [], presets.data ?? []).filter(row => !onlyConnectionId || row.connection?.id === onlyConnectionId);
  const current = choices.find(row => row.id === waiting);
  const done = !connections.isError && current?.done === true;
  const skip = () => {
    attempt.current++;
    writeWebHandoff(key, null);
    setWaiting(null);
    setSelected(null);
    setBusy(false);
    setMessage("");
    setAuthorization(null);
  };
  const connect = async (row: Choice) => {
    if (busy || row.admin || row.done || !currentWebAccount(account)) return;
    const generation = ++attempt.current;
    const active = () => container.current?.isConnected && attempt.current === generation && currentWebAccount(account);
    setBusy(true);
    setSelected(row);
    setAuthorization(null);
    setMessage("");
    try {
      const inventory = await client.listMcpConnections(org);
      if (!active()) return;
      const existing = row.connection ? inventory.find(item => item.id === row.connection?.id)
        : inventory.find(item => connectorUrlKey(item.url) === connectorUrlKey(row.preset?.url));
      if (existing && !webAppChoices([existing], []).some(item => !item.admin)) throw new Error("setup_changed");
      let id = existing?.id;
      if (!id) {
        if (!row.preset) throw new Error("connection_unavailable");
        id = await client.createPersonalMcpConnection(org, { name: row.label, url: row.preset.url, authType: "oauth" });
      }
      if (!active()) return;
      setWaiting(id);
      writeWebHandoff(key, id);
      if (existing && isOrgMcpConnectionReady(existing)) return;
      const result = await client.startMcpConnectionConnect(org, id);
      if (!active()) return;
      if (result.status === "needs_auth") {
        const target = result.authorizeUrl && URL.parse(result.authorizeUrl);
        if (!target || target.protocol !== "https:" || target.username || target.password) throw new Error("invalid_authorization");
        setAuthorization(target.href);
      }
    } catch (error) {
      if (active()) setMessage(error instanceof DenApiError && [403, 409].includes(error.status)
        ? "Ask a workspace admin to finish app setup, then sign in with your account."
        : "We couldn’t connect this app. Try again or choose another app.");
    } finally {
      if (active()) {
        setBusy(false);
        void connections.refetch();
      }
    }
  };
  const list = expanded ? choices.filter(row => row.label.toLowerCase().includes(filter.trim().toLowerCase())) : choices.slice(0, 4);
  const active = current ?? selected;
  const adminUrl = selected?.admin && canManage && selected.preset ? denConnectorSetupUrl(readDenSettings().baseUrl, selected.preset.presetId) : null;
  if (selected || waiting) return <PublicPart path="session.webSetup.authorization" value={{}}>
    <div ref={container} className="space-y-2 text-sm">
      <p className="font-medium [overflow-wrap:anywhere]">{active?.label ?? "App sign-in"}</p>
      <p role="status" className="text-[13px] leading-5 text-muted-foreground">{done ? "Connected. Review your draft before sending it."
        : active?.admin ? canManage ? "Set up the workspace app first. Then each person signs in separately." : "Ask an admin to set up the app for this workspace. Then sign in with your own account."
        : message || (busy ? "Checking the connection…" : "Finish sign-in in the other tab, then come back here to check the connection.")}</p>
      <div className="flex flex-wrap gap-1">
        {done ? <PublicPart path="session.webSetup.connectReturn" value={{}}>
          <Button type="button" className="h-11" onClick={close}>Back to chat</Button>
        </PublicPart>
          : active?.admin ? adminUrl ? <PublicPart path="session.webSetup.connectAdmin" value={{}}>
            <Button nativeButton={false} render={<a href={adminUrl} target="_blank" rel="noreferrer" />}>Set up app</Button>
          </PublicPart> : canManage && <PublicPart path="session.webSetup.connectLibrary" value={{}}>
            <Button type="button" onClick={library}>Open Library</Button>
          </PublicPart>
          : <>
            {authorization && <PublicPart path="session.webSetup.connectContinue" value={{}}>
              <Button className="h-11" nativeButton={false} render={<a href={authorization} target="_blank" rel="noreferrer" />}>Continue to sign in</Button>
            </PublicPart>}
            <PublicPart path="session.webSetup.connectCheck" value={{}}>
              <Button type="button" variant="outline" className="h-11" disabled={busy || connections.isFetching} onClick={() => void connections.refetch()}>Check again</Button>
            </PublicPart>
            {active && <PublicPart path="session.webSetup.connectRetry" value={{}}>
              <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={() => void connect(active)}>Retry sign-in</Button>
            </PublicPart>}
          </>}
        <PublicPart path="session.webSetup.connectSkip" value={{}}>
          <Button type="button" className="h-11" variant="ghost" onClick={skip}>{done ? "Add another" : "Skip"}</Button>
        </PublicPart>
      </div>
    </div>
  </PublicPart>;
  return <div ref={container} className="space-y-1">
    {expanded && <PublicPart path="session.webSetup.search" value={{ placeholder: "Search apps" }}>
      {({ placeholder }) => <Input className="mb-3 h-11 text-base" value={filter} type="search" aria-label={placeholder} placeholder={placeholder} onChange={event => setFilter(event.currentTarget.value)} />}
    </PublicPart>}
    {connections.isPending ? <p role="status" className="text-muted-foreground">Looking for apps…</p>
      : connections.isError ? <PublicPart path="session.webSetup.connect" value={{ label: "Retry loading apps", invoke: () => void connections.refetch() }}>
        {({ label, invoke }) => <Button type="button" variant="outline" onClick={invoke}>{label}</Button>}
      </PublicPart> : list.map(row => {
        const icon = onboardingConnectorLogo(row.label);
        return <PublicPart key={row.id} path="session.webSetup.app" value={{ label: row.label, disabled: row.done }}>
          {({ label, disabled }) => <button type="button" className="flex min-h-12 w-full items-center gap-2.5 rounded-lg px-1 text-start hover:bg-muted/50 disabled:opacity-75"
            disabled={disabled || row.done} onClick={() => row.admin ? setSelected(row) : void connect(row)}>
            {icon ? <img src={icon} alt="" className="size-5 object-contain" /> : <Plug aria-hidden="true" className="size-4" />}
            <span className="min-w-0 grow truncate">{label}</span>
            <span className="shrink-0 text-[13px] text-muted-foreground">{row.done ? "Connected" : row.admin ? canManage ? "Set up" : "Ask admin" : "Sign in"}</span>
            {row.done ? <Check aria-hidden="true" className="size-4" /> : <ChevronRight aria-hidden="true" className="size-4" />}
          </button>}
        </PublicPart>;
      })}
    {!connections.isPending && !connections.isError && (!presets.isPending || onlyConnectionId) && !list.length && <p className="py-2 text-muted-foreground">
      {onlyConnectionId ? "Ask an admin for access to this Slack connection." : filter ? "No matching apps." : "See your Library for available connections."}</p>}
    {!onlyConnectionId && <PublicPart path="session.webSetup.catalog" value={{ label: expanded ? "Open Library" : "All apps", invoke: expanded ? library : expand }}>
      {({ label, invoke }) => <Button type="button" className="h-11" variant="ghost" onClick={invoke}>{label}</Button>}
    </PublicPart>}
  </div>;
}
