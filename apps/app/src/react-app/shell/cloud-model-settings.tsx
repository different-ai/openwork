import { ChevronRight } from "lucide-react";
import { t } from "@/i18n";
import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@/app/lib/opencode";
import { createClientV2 } from "@/app/lib/opencode-v2-adapter";
import { Button } from "@/components/ui/button";
import { useCheckDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider";
import { buildModelCatalog, runtimeModelOptions } from "@/react-app/domains/models/catalog";
import { displayProviderId, type ModelCatalogOption } from "@/react-app/domains/models/model-catalog";
import { providerListFromConnected, providerListQueryKey } from "@/react-app/infra/provider-list-query";
import { cloudCatalogStatus } from "@/react-app/kernel/cloud-catalog-state";
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { LayoutStack } from "../domains/settings/settings-layout";
import { SettingsPanel, SettingsPanelDescription, SettingsPanelHeading, SettingsPanelTitle } from "../domains/settings/shell/panel";
import { getSettingsTabLabel } from "../domains/settings/shell/settings-page";
import { cleanProviderSlug, ProviderHeading, ProviderList, ProviderRow } from "../domains/settings/pages/provider-rows";
import { credentialIssues, GatewayCredentialIssues, type GatewayRepairActions } from "../domains/settings/pages/gateway-credential-issues";

export async function readCloudModels(baseUrl: string, signal: AbortSignal) {
  const client = createClientV2(baseUrl, undefined, {});
  return providerListFromConnected(unwrap(await client.config.providers({}, { signal })));
}

export function CloudModelSettings({ pending, repairs }: { pending: boolean; repairs?: GatewayRepairActions }) {
  const engine = useCloudEngine();
  const auth = useDenAuth();
  const checkRestriction = useCheckDesktopRestriction();
  const baseUrl = !pending && engine ? engine.baseUrl : undefined;
  const models = useQuery({
    queryKey: [...providerListQueryKey({ baseUrl }), "cloud-settings", engine?.orgId, auth.verifiedIdentity?.principalId],
    enabled: Boolean(baseUrl),
    queryFn: ({ signal }) => {
      if (!baseUrl) throw new Error("Cloud chat is unavailable.");
      return readCloudModels(baseUrl, signal);
    },
    retry: false,
    gcTime: 0,
  });
  const runtime = baseUrl && models.data && !models.isPlaceholderData ? runtimeModelOptions(models.data, undefined, true) : null;
  const { options } = buildModelCatalog({
    runtime, signedIn: true, checkRestriction, restrictToCloud: checkRestriction({ restriction: "allowCustomProviders" }),
  });
  const disconnected = !baseUrl && !pending && auth.status !== "checking";
  const status = cloudCatalogStatus({
    hasModels: runtime ? options.length > 0 : undefined,
    error: disconnected ? true : models.error,
  });
  return <PublicPart path="settings.providers.section" value={{ scope: "organization", audience: true }}>
    <CloudModelList status={status} options={options} repairs={repairs} busy={models.isFetching} retry={() => void (disconnected ? auth.refresh() : models.refetch())} />
  </PublicPart>;
}

export function CloudModelList({ status, options, busy, retry, repairs }: {
  repairs?: GatewayRepairActions;
  status: ReturnType<typeof cloudCatalogStatus>;
  options: readonly ModelCatalogOption[];
  busy: boolean;
  retry: () => void;
}) {
  const groups = new Map<string, ModelCatalogOption[]>();
  for (const model of options) {
    const group = groups.get(displayProviderId(model));
    if (group) group.push(model);
    else groups.set(displayProviderId(model), [model]);
  }
  return <LayoutStack>
    <SettingsPanel>
      <SettingsPanelHeading className="max-w-xl">
        <PublicPart path="settings.providers.heading" value={{ label: getSettingsTabLabel("ai") }}>
          {({ label }) => <SettingsPanelTitle>{label}</SettingsPanelTitle>}
        </PublicPart>
        <PublicPart path="settings.providers.description" value={{ signedIn: true, sharing: false }}>
          <SettingsPanelDescription>Cloud chats use models provided by your organization.</SettingsPanelDescription>
        </PublicPart>
      </SettingsPanelHeading>
    </SettingsPanel>
    {status.state === "loading" ? <PublicPart path="settings.providers.loading" value={{ scope: "organization" }}>
      <p role="status" className="text-sm text-muted-foreground">Loading models…</p>
    </PublicPart> : status.state === "ready" ? <div className="flex min-w-0 flex-col gap-3">
      <ProviderHeading scope="organization" audience className="text-base font-medium">My organization</ProviderHeading>
      <ProviderList scope="organization">
        {Array.from(groups, ([id, models]) => {
          const label = models[0]?.description?.trim();
          const name = label && cleanProviderSlug(label) ? label : cleanProviderSlug(id) ? id : "Organization provider";
          const count = t(models.length === 1 ? "model_picker.model_count_one" : "model_picker.model_count_other", { count: String(models.length) });
          const issues = credentialIssues(models);
          return <div key={id}><details className="group/provider">
            <PublicPart path="settings.providers.cloud.disclosure" value={{ modelCount: models.length }}>
              <summary className="cursor-pointer list-none hover:bg-dls-hover/60 focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden">
                <ProviderRow audience providerId={models[0]?.providerType ?? id} scope="organization" name={name} modelCount={models.length}
                  status={count} actions={<ChevronRight aria-hidden className="size-4 text-muted-foreground group-open/provider:rotate-90" />} />
              </summary>
            </PublicPart>
            <ul className="pb-2 pe-4 ps-12 text-sm text-muted-foreground">
              {models.map(model => <li key={model.modelID} className="py-1 break-words">{model.title}
                {model.problem && <span className="text-amber-11"> · {model.problem}</span>}
              </li>)}
            </ul>
          </details>
          {issues.length > 0 && <GatewayCredentialIssues providerId={id} providerType={models[0]?.providerType}
            name={name} issues={issues} actions={repairs ?? {}} />}</div>;
        })}
      </ProviderList>
    </div> : <div className="flex items-center justify-between gap-3 text-sm">
      {status.state === "empty" ? <PublicPart path="settings.providers.cloud.empty" value={{ audience: true, state: "empty" }}>
        <p role="status">{status.message}</p>
      </PublicPart> : <PublicPart path="settings.providers.loadError" value={{ stale: false }}>
        <p role="alert">{status.message}</p>
      </PublicPart>}
      {status.retryable && <PublicPart path="settings.providers.loadError.retry" value={{ label: "Try again", disabled: busy, loading: busy }}>
        {({ label }) => <Button variant="outline" disabled={busy} aria-busy={busy} onClick={retry}>{label}</Button>}
      </PublicPart>}
    </div>}
  </LayoutStack>;
}
