"use client";

import { Suspense, useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { AudioLines, MapPinned, Mic, NotebookPen, Plus } from "lucide-react";
import { compose, createPartHost, PublicParts, type ClientApp, type Icon, type Release } from "@openwork/ui/modules";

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
  if (!pin.digest || !pin.app || !organization || !member?.id || !user || !enabled || changing ||
      organization !== pin.organization || activeOrg !== organization || member.userId !== user) return null;
  return [pin.digest, pin.app, organization, member.id, user];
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
    queryFn: ({ signal }) => {
      if (!scope || typeof window === "undefined" || new URLSearchParams(window.location.search).get("openwork-ui") === "native") return null;
      return loadDashboard(pin, signal, read);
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
