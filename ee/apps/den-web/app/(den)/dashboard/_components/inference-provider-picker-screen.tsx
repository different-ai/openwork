"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, Plus, Search } from "lucide-react";
import { PublicPart } from "@openwork/ui/modules";
import { DenBrandMark } from "../../_components/ui/brand-mark";
import { DenButton } from "../../_components/ui/button";
import { DenChip } from "../../_components/ui/chip";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { getAiGatewayProvidersRoute, getNewAiGatewayCustomProviderRoute, getNewAiGatewayProviderRoute } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { isSupportedGatewayNpm } from "./inference-provider-request";
import { getProviderIconSlug, requestLlmProviderCatalog, type DenModelsDevProviderSummary } from "./llm-provider-data";
import { LITELLM_DOC_URL, LITELLM_PROVIDER_ID } from "./litellm-provider-data";
import { TRUEFOUNDRY_DOC_URL, TRUEFOUNDRY_PROVIDER_ID } from "./truefoundry-provider-data";

const TAGLINES: Record<string, string> = {
  openrouter: "One key, hundreds of models from every vendor",
  concentrate: "One key for every major vendor, with spend limits per key",
  anthropic: "Claude models",
  openai: "GPT models",
  google: "Gemini models",
  "google-vertex": "Gemini and Claude on Google Cloud, your team can sign in with Google",
  "google-vertex-anthropic": "Claude on Google Cloud",
  azure: "GPT models on your Azure resource",
  "amazon-bedrock": "Claude, Llama and more on AWS",
  "microsoft-foundry": "Claude on your Microsoft Foundry resource",
  litellm: "Your own LiteLLM proxy, with one shared key or each person's key",
  truefoundry: "Your TrueFoundry AI Gateway, with a key OpenWork creates for each person",
  "databricks-ai-gateway": "Chat models from your Databricks workspace",
  mistral: "Mistral and Codestral models",
  groq: "Fast open models: Llama, Qwen, Kimi",
  deepseek: "DeepSeek V3 and R1",
  xai: "Grok models",
};
const FEATURED = Object.keys(TAGLINES);
const INITIAL_ROWS = 10;
const ANOTHER_PROVIDER = { title: "Another provider", tagline: "Anything with an OpenAI-compatible API, self-hosted included" };

export function anotherProviderMatches(query: string): boolean {
  const normalized = query.trim().toLowerCase();
  return !normalized || `${ANOTHER_PROVIDER.title} ${ANOTHER_PROVIDER.tagline} custom`.toLowerCase().includes(normalized);
}

export function providerTagline(provider: Pick<DenModelsDevProviderSummary, "id" | "modelCount">) {
  return TAGLINES[provider.id] ?? `${provider.modelCount} ${provider.modelCount === 1 ? "model" : "models"}`;
}

const ALWAYS_VISIBLE = new Set([LITELLM_PROVIDER_ID, TRUEFOUNDRY_PROVIDER_ID]);

export function initialProviders<T extends { id: string }>(providers: readonly T[], rows = INITIAL_ROWS): T[] {
  return providers.filter((item, index) => index < rows || ALWAYS_VISIBLE.has(item.id));
}

export function orderCatalog<T extends { id: string; name: string }>(providers: readonly T[]): T[] {
  const rank = (id: string) => { const index = FEATURED.indexOf(id); return index === -1 ? FEATURED.length : index; };
  return [...providers].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}

export function InferenceProviderPickerScreen({ embedded = false }: { embedded?: boolean }) {
  const Heading = embedded ? "h2" : "h1";
  const { orgId, orgSlug } = useOrgDashboard();
  const [catalog, setCatalog] = useState<DenModelsDevProviderSummary[]>([]);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(true);
  const [catalogAttempt, setCatalogAttempt] = useState(0);

  useEffect(() => {
    setCatalog([]);
    setError(null);
    if (!orgId) { setCatalogBusy(false); return; }
    let cancelled = false;
    setCatalogBusy(true);
    void requestLlmProviderCatalog(orgId)
      .then((result) => { if (!cancelled) setCatalog(result); })
      .catch(() => { if (!cancelled) setError("Could not load the provider catalog."); })
      .finally(() => { if (!cancelled) setCatalogBusy(false); });
    return () => { cancelled = true; };
  }, [orgId, catalogAttempt]);

  const providers = useMemo(() => {
    const supported = catalog.filter((item) => item.id !== "databricks-ai-gateway" && item.id !== LITELLM_PROVIDER_ID && item.id !== TRUEFOUNDRY_PROVIDER_ID && isSupportedGatewayNpm(item.npm));
    supported.push({ id: LITELLM_PROVIDER_ID, name: "LiteLLM", npm: null, env: [], doc: LITELLM_DOC_URL, api: null, modelCount: 0 });
    supported.push({ id: TRUEFOUNDRY_PROVIDER_ID, name: "TrueFoundry", npm: null, env: [], doc: TRUEFOUNDRY_DOC_URL, api: null, modelCount: 0 });
    supported.push({ id: "databricks-ai-gateway", name: "Databricks AI Gateway", npm: null, env: [], doc: "https://docs.databricks.com", api: null, modelCount: 0 });
    const ordered = orderCatalog(supported);
    const normalized = query.trim().toLowerCase();
    return normalized ? ordered.filter((item) => item.name.toLowerCase().includes(normalized) || item.id.toLowerCase().includes(normalized) || providerTagline(item).toLowerCase().includes(normalized)) : ordered;
  }, [catalog, query]);
  const visible = showAll || query.trim() ? providers : initialProviders(providers);
  const hidden = providers.length - visible.length;
  const retry = (
    <PublicPart path="dashboard.gateway.catalog.retry" value={{ label: "Retry" }}>
      {({ label }) => (
        <DenButton size="sm" variant="secondary" className={error ? undefined : "mt-3"} data-testid={error ? "gateway-provider-catalog-retry" : undefined} onClick={() => setCatalogAttempt((current) => current + 1)}>
          {label}
        </DenButton>
      )}
    </PublicPart>
  );

  return (
    <div className={embedded ? undefined : "mx-auto max-w-[860px] px-6 py-6"}>
      <PublicPart path="dashboard.gateway.catalog.back" value={{ label: "Back to AI Providers", Icon: ArrowLeft }}>
        {({ label, Icon }) => (
          <Link href={getAiGatewayProvidersRoute(orgSlug)} className="inline-flex items-center gap-1.5 text-[12px] text-gray-500 hover:text-gray-900">
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {label}
          </Link>
        )}
      </PublicPart>
      <PublicPart path="dashboard.gateway.catalog.heading" value={{ label: "Add a provider" }}>
        {({ label }) => <Heading className="mt-2 text-[20px] font-medium tracking-[-0.02em] text-gray-900">{label}</Heading>}
      </PublicPart>
      <div className="mt-5 rounded-[12px] border border-gray-100 bg-white">
        <div className="p-3">
          <PublicPart path="dashboard.gateway.catalog.search" value={{ placeholder: "Filter by name", Icon: Search }}>
            {({ placeholder, Icon }) => (
              <div className="w-[200px]">
                <DenInput type="search" icon={Icon} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={placeholder} aria-label={placeholder} data-testid="gateway-provider-catalog-filter" className="h-8 text-[12px]" />
              </div>
            )}
          </PublicPart>
        </div>
        <ul className="divide-y divide-gray-100 border-t border-gray-100" aria-busy={catalogBusy} aria-label="Provider catalog" data-testid="gateway-provider-catalog">
          {catalogBusy ? (
            <PublicPart path="dashboard.gateway.catalog.loading" value={{}}>
              {Array.from({ length: INITIAL_ROWS }, (_, index) => (
                <li key={index} className="flex items-center gap-3 px-4 py-2.5" data-testid="gateway-provider-catalog-loading">
                  <DenSkeleton className="size-7 shrink-0 rounded-lg" />
                  <span className="flex flex-1 flex-col gap-2"><DenSkeleton className="h-4 w-32" /><DenSkeleton className="h-3 w-60 max-w-full" /></span>
                  <DenSkeleton className="size-4 shrink-0" />
                </li>
              ))}
            </PublicPart>
          ) : null}
          {error ? <li><DenNotice tone="error" presentation="inline" message={error} action={retry} /></li> : null}
          {!catalogBusy ? visible.map((item) => (
            <li key={item.id}>
              <PublicPart path="dashboard.gateway.catalog.item" value={{ Icon: ChevronRight }}>
                {({ Icon }) => (
                  <Link href={getNewAiGatewayProviderRoute(orgSlug, item.id)} data-testid={`gateway-provider-pick-${item.id}`} aria-label={`Add ${item.name}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50">
                    <DenBrandMark name={item.name} simpleIconSlug={getProviderIconSlug(item.id)} serviceUrl={item.doc} className="h-7 w-7 shrink-0 rounded-[7px]" imageClassName="h-3.5 w-3.5" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="text-[13px] font-medium text-gray-900">{item.name}</span>
                        {item.id === "openrouter" ? <DenChip size="xs">Start here</DenChip> : null}
                      </span>
                      <span className="block truncate text-[12px] text-gray-500">{providerTagline(item)}</span>
                    </span>
                    <Icon className="h-4 w-4 shrink-0 text-gray-300" aria-hidden="true" />
                  </Link>
                )}
              </PublicPart>
            </li>
          )) : null}
          {!catalogBusy && !error && providers.length === 0 ? (
            <li className="px-4 py-4 text-[13px] text-gray-500" data-testid="gateway-provider-catalog-empty">
              {query.trim() ? (
                <PublicPart path="dashboard.gateway.catalog.noMatches" value={{ label: "No providers match that filter. Try another name." }}>
                  {({ label }) => label}
                </PublicPart>
              ) : (
                <PublicPart path="dashboard.gateway.catalog.empty" value={{ label: "No providers are available. Retry the catalog." }}>
                  {({ label }) => label}
                </PublicPart>
              )}
              {!query.trim() ? retry : null}
            </li>
          ) : null}
          {!catalogBusy && hidden > 0 ? (
            <li>
              <PublicPart path="dashboard.gateway.catalog.more" value={{ label: `Show ${hidden} more ${hidden === 1 ? "provider" : "providers"}` }}>
                {({ label }) => (
                  <button type="button" onClick={() => setShowAll(true)} data-testid="gateway-provider-catalog-more" className="w-full py-2.5 text-center text-[12px] font-medium text-gray-600 hover:bg-gray-50">
                    {label}
                  </button>
                )}
              </PublicPart>
            </li>
          ) : null}
          {!catalogBusy && anotherProviderMatches(query) ? (
            <li className="border-t border-gray-100">
              <PublicPart path="dashboard.gateway.catalog.custom" value={{ label: ANOTHER_PROVIDER.title, Icon: Plus }}>
                {({ label, Icon }) => (
                  <Link href={getNewAiGatewayCustomProviderRoute(orgSlug)} data-testid="gateway-provider-pick-custom" className="flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-dashed border-gray-300 text-gray-400"><Icon className="h-3.5 w-3.5" aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-gray-900">{label}</span>
                      <span className="block text-[12px] text-gray-500">{ANOTHER_PROVIDER.tagline}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" aria-hidden="true" />
                  </Link>
                )}
              </PublicPart>
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}
