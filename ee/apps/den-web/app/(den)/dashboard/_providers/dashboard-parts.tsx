"use client";

import { Suspense, useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { AudioLines, MapPinned, Mic, NotebookPen, Plus } from "lucide-react";
import { compose, createPartHost, PublicParts, type ClientApp, type Icon, type Release } from "@openwork/ui/modules";
import { requestJson } from "../../_lib/den-flow";
import { parseOrgContextPayload } from "../../_lib/den-org";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";

type Pin = { organization: string; app: string; digest: string };
type Catalog = Omit<Release, "digest">;
type Loader = { (id: string): Promise<Catalog>; catalog?: Catalog };
type Member = { id: string; userId: string };
type Session = {
  activeOrg?: string;
  organization?: string;
  user?: string;
  member?: Member;
  enabled: boolean;
  changing: boolean;
};

const configuration: Pin = {
  organization: process.env.OPENWORK_REVIEWED_DASHBOARD_ORG ?? "",
  app: process.env.OPENWORK_REVIEWED_DASHBOARD_APP ?? "",
  digest: process.env.OPENWORK_REVIEWED_DASHBOARD_DIGEST ?? "",
};
const importer = async () => (await import("openwork-dashboard-release")).default;
const glyph = (icon: Icon) => typeof icon === "string"
  ? { mic: Mic, waveform: AudioLines, notebook: NotebookPen, map: MapPinned, add: Plus }[icon] : icon;

export function dashboardScope(pin: Pin, session: Session) {
  const { organization, activeOrg, member, user, enabled, changing } = session;
  if (!pin.digest || !pin.app || !organization || !member?.id || !user || enabled !== true || changing ||
      organization !== pin.organization || activeOrg !== organization || member.userId !== user) return null;
  return [pin.digest, pin.app, organization, member.id, user];
}

async function dashboardGrant(pin: Pin, session: Session, signal: AbortSignal) {
  const { response, payload } = await requestJson("/v1/org?view=settings", {
    method: "GET", headers: { [ORG_SCOPE_HEADER]: pin.organization }, cache: "no-store", signal,
  }, 8000);
  const context = response.ok ? parseOrgContextPayload(payload) : null;
  return context?.features.openworkModules === true
    && context.organization.id === pin.organization
    && context.currentMember.id === session.member?.id
    && context.currentMember.userId === session.user;
}

export async function loadDashboard(pin: Pin, signal: AbortSignal, read: () => Promise<Loader | null>): Promise<ClientApp | null> {
  signal.throwIfAborted();
  const load = await read();
  signal.throwIfAborted();
  if (!load?.catalog || load.catalog.organizationId !== pin.organization) return null;
  const metadata = load.catalog.apps.find(app => app.id === pin.app);
  if (!metadata) return null;
  const activated = await load(metadata.id);
  signal.throwIfAborted();
  if (activated.organizationId !== pin.organization) return null;
  return activated.apps.find(app => app.id === metadata.id && app.version === metadata.version) ?? null;
}

type DashboardProps = {
  children: ReactNode; session: Session; pin?: Pin; read?: () => Promise<Loader | null>;
};

export function DashboardParts(props: DashboardProps) {
  if (!(props.pin ?? configuration).digest) return props.children;
  return <Suspense fallback={props.children}><ReviewedDashboard {...props} /></Suspense>;
}

function ReviewedDashboard({ children, session, pin = configuration, read = importer }: DashboardProps) {
  const params = useSearchParams() ?? new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const scope = params.get("openwork-ui") === "native" ? null : dashboardScope(pin, session);
  const approved = useQuery({
    queryKey: ["dashboard-ui", ...(scope ?? [])],
    enabled: !!scope, gcTime: 0, staleTime: Infinity, retry: false,
    refetchInterval: 30_000, refetchOnWindowFocus: "always", refetchOnReconnect: "always", networkMode: "always",
    queryFn: async ({ client, queryKey, signal }) => {
      if (!scope || typeof window === "undefined" || new URLSearchParams(window.location.search).get("openwork-ui") === "native") return null;
      const allowed = await dashboardGrant(pin, session, signal).catch(() => false);
      signal.throwIfAborted();
      if (!allowed) return null;
      return client.getQueryData<ClientApp | null>(queryKey) ?? loadDashboard(pin, signal, read);
    },
  });
  const app = scope && approved.isSuccess && !approved.isPlaceholderData ? approved.data : null;
  const plan = useMemo(() => {
    if (!app) return;
    const { id, version, name } = app;
    return compose(app, { app: { id, version, name }, workspaceId: pin.organization, recording: false }).parts;
  }, [app, pin.organization]);
  const environment = useMemo(() => plan ? { host: createPartHost(plan), glyph } : null,
    [plan, session.member?.id, session.user]);
  return <PublicParts environment={environment} plan={plan}>{children}</PublicParts>;
}
