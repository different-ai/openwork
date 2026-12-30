import type { GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { gatewayPercentLeft, gatewayPeriodLabels } from "@openwork/types/den/gateway-member-usage";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useGatewayUsage } from "../domains/cloud/use-gateway-usage";
import { useCloudSession } from "../domains/settings/cloud/cloud-session-provider";

function quotaText(status: GatewayUsageStatus, connectionId: string, receivedAt: number) {
  const external = status.externalBudgets?.find(entry => entry.providerId === connectionId);
  if (external && !external.partial) return external.mode === "delegated" ? "Provider-managed quota" : "Quota unknown";
  const matches = status.providers?.filter(entry => entry.providerId === connectionId);
  if (matches?.length !== 1 || !matches[0].buckets.length) return "Quota unknown";

  const now = Date.parse(status.serverTime) + Math.max(0, Date.now() - receivedAt);
  const { buckets } = matches[0];
  if (buckets.some(bucket => (bucket.providerId !== undefined && bucket.providerId !== connectionId)
    || Date.parse(bucket.resetAt) <= now)) return "Quota unknown";
  const [limit] = [...buckets].sort((a, b) => gatewayPercentLeft(a) - gatewayPercentLeft(b)
    || Date.parse(a.resetAt) - Date.parse(b.resetAt));
  const { coverage } = status;
  const partialReport = !status.externalBudgets || !coverage.complete || coverage.unpricedRequests > 0
    || coverage.historicalCoverage === "unknown" || coverage.historicalUnknownReason != null || coverage.captureEnabled === false
    || coverage.settlementReady === false || (coverage.pendingRequests ?? 0) > 0
    || (coverage.incompleteRequests ?? 0) > 0 || (coverage.quarantinedRequests ?? 0) > 0;
  const note = external?.partial ? " (partial coverage)" : partialReport ? " (partial report)" : "";
  return `${gatewayPercentLeft(limit)}% of your quota left ${gatewayPeriodLabels[limit.timeframe].toLowerCase()}${note}`;
}

export function GatewayProviderQuota({ connectionId, providerScope }: { connectionId: string; providerScope: number | null }) {
  const { isSignedIn, activeOrganization } = useCloudSession();
  const auth = useDenAuth();
  const verified = isSignedIn && auth.status === "signed_in" && Boolean(auth.verifiedIdentity?.principalId)
    && auth.user?.id === auth.verifiedIdentity?.principalId && activeOrganization?.id === auth.verifiedIdentity?.organizationId;
  const { active, query, data } = useGatewayUsage(verified, false, undefined, false, providerScope);
  const pending = active && query.isPending;
  const label = active && !query.isError && !query.isPlaceholderData && data?.memberId && data.organizationId === activeOrganization?.id
    ? quotaText(data, connectionId, query.dataUpdatedAt)
    : "Quota unavailable";
  return <PublicPart path="settings.providers.row.usage.quota" value={{}}>
    <span data-testid="gateway-provider-quota" className="block min-w-0 break-words text-xs tabular-nums text-muted-foreground">
      {pending ? <span role="status" aria-label="Checking your quota" className="inline-block h-3 w-24 max-w-full animate-pulse rounded bg-muted" /> : label}
    </span>
  </PublicPart>;
}
