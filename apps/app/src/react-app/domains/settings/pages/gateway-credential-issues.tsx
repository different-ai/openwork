import { gatewayModelCredentialSetId } from "@/app/lib/gateway-usable-model";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { gatewayConnectProviderKey, gatewaySignInLabel, type GatewayConnectProvider } from "@/react-app/kernel/gateway-connection";

export type GatewayRepairActions = {
  connectingGatewayProviderId?: string | null;
  onConnectGatewayProvider?: (provider: GatewayConnectProvider) => void | Promise<void>;
  onCancelGatewayConnect?: () => void;
};

type AffectedModel = {
  modelID: string;
  title: string;
  problem?: string;
  credentialOwner?: "org" | "member";
  credentialSetName?: string;
};

export function credentialIssues(models: readonly AffectedModel[]) {
  const issues = new Map<string, { problem: string; member: boolean; name?: string; models: string[] }>();
  for (const model of models) {
    const id = gatewayModelCredentialSetId(model.modelID);
    if (!id || !model.problem) continue;
    const issue = issues.get(id) ?? {
      problem: model.problem, member: model.credentialOwner === "member", name: model.credentialSetName, models: [],
    };
    if (!issue.models.includes(model.title)) issue.models.push(model.title);
    issues.set(id, issue);
  }
  return Array.from(issues, ([credentialSetId, issue]) => ({ credentialSetId, ...issue }));
}

export function GatewayCredentialIssues({ providerId, providerType, name, issues, actions }: {
  providerId: string;
  providerType?: string;
  name: string;
  issues: ReturnType<typeof credentialIssues>;
  actions: GatewayRepairActions;
}) {
  return issues.map(issue => {
    const target = { cloudProviderId: providerId, providerId, sourceProviderId: providerType, name,
      credentialSetId: issue.credentialSetId, authUrl: null, repair: true };
    const key = gatewayConnectProviderKey(target);
    const busy = actions.connectingGatewayProviderId === key;
    const credit = issue.problem === "Out of credit";
    const repair = issue.member && !credit && actions.onConnectGatewayProvider;
    const label = issue.problem === "Key rejected" ? "Replace key" : gatewaySignInLabel(target);
    const help = issue.member ? credit ? "Add credit to your provider account." : null
      : credit ? "Ask an organization admin to add credit." : "Ask an organization admin to replace this key.";
    return <PublicPart key={key} path="settings.providers.gateway.issue" value={{ problem: issue.problem, member: issue.member }}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3 ps-12 text-xs">
        <div className="min-w-0 flex-1 basis-48 break-words">
          <span className="font-medium text-amber-11">{issue.problem}</span>
          <span className="text-muted-foreground"> · {[issue.name, issue.models.join(", ")].filter(Boolean).join(" · ")}</span>
          {help && <p className="mt-1 text-muted-foreground">{help}</p>}
        </div>
        {repair && <PublicPart path="settings.providers.gateway.repair" value={{ label, busy }}>
          {({ label }) => <Button size="sm" variant="outline" disabled={busy} onClick={() => void repair(target)}>
            {busy ? "Waiting for connection…" : label}
          </Button>}
        </PublicPart>}
        {busy && actions.onCancelGatewayConnect && <PublicPart path="settings.providers.gateway.cancel" value={{ label: "Stop waiting" }}>
          {({ label }) => <Button size="sm" variant="ghost" onClick={actions.onCancelGatewayConnect}>{label}</Button>}
        </PublicPart>}
      </div>
    </PublicPart>;
  });
}
