import { useParams, useNavigate, useSearchParams, Navigate } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { DashboardLaunchEndpoint } from "../dashboard/mcp-app-tile";
import { AppArtifact } from "./app-artifact";
import { useAppsClient } from "./use-apps";

export function AppsPage({ onNewApp, fallbackEndpoints }: { onNewApp: (prompt: string) => Promise<void>; fallbackEndpoints?: DashboardLaunchEndpoint[] }) {
  const { appId } = useParams();
  const { scope } = useAppsClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  if (!appId) return <Navigate to="/dashboard" replace />;
  return <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-4 p-6">
    <div>
      <PublicPart path="catalog.back" value={{ Icon: ArrowLeft, label: "Dashboard", invoke: () => navigate("/dashboard") }}>
        {({ Icon, label, invoke }) => <Button variant="ghost" onClick={invoke}><Icon className="size-4" />{label}</Button>}
      </PublicPart>
    </div>
    <div className="min-h-0 flex-1 overflow-hidden rounded-xl border">
      <AppArtifact key={JSON.stringify([scope, appId, params.get("revisionId"), params.get("receiptId")])}
        appId={appId} fallbackEndpoints={fallbackEndpoints} revisionId={params.get("revisionId") ?? undefined} receiptId={params.get("receiptId") ?? undefined} onAsk={onNewApp} />
    </div>
  </div>;
}
