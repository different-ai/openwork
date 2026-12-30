import { useMutation, useQuery } from "@tanstack/react-query";
import { isOpencodeV2BaseUrl } from "@/app/lib/opencode-v2-adapter";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { unwrap } from "@/app/lib/opencode";
import type { Client, ModelRef } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/sonner";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useProviderListQuery } from "@/react-app/infra/provider-list-query";
import { useSessionActivityStore } from "../../status/session-activity-store";
import { autoCompacts, contextUse } from "../../sync/context-use";

const ALMOST_FULL = 80;
const RING = 2 * Math.PI * 6;

export function ContextMeter(props: {
  tokens: number | undefined;
  client: Client;
  baseUrl: string;
  directory: string;
  server: OpenworkServerClient | null;
  workspaceId: string;
  sessionId: string;
  model: ModelRef;
  busy: boolean;
}) {
  const { server, tokens, workspaceId } = props;
  const providers = useProviderListQuery({ client: props.client, baseUrl: props.baseUrl, directory: props.directory });
  const settings = useQuery({
    queryKey: ["context-auto-compact", server?.baseUrl, workspaceId],
    enabled: Boolean(server),
    queryFn: async () => {
      const config = await server?.getConfig(workspaceId);
      return config?.autoCompactManaged ? config.autoCompactDefault !== false : autoCompacts(config?.opencode);
    },
  });
  const compact = useMutation({
    mutationFn: async () => unwrap(await props.client.session.summarize({ sessionID: props.sessionId, ...props.model })),
    onMutate: () => {
      const activity = useSessionActivityStore.getState();
      activity.setCompacting(workspaceId, props.sessionId, false);
      const stopWatching = useSessionActivityStore.subscribe((state) => {
        const outcome = state.recordsByWorkspaceId[workspaceId]?.[props.sessionId]?.compactionOutcome;
        if (!outcome) return;
        stopWatching();
        if (outcome === "failed") toast.error(t("session.compact_failed"));
      });
      return stopWatching;
    },
    onError: (_error, _input, stopWatching) => {
      stopWatching?.();
      toast.error(t("session.compact_failed"));
    },
  });
  const compacting = useSessionActivityStore((state) => state.statusesByWorkspaceId[workspaceId]?.[props.sessionId] === "compacting") || compact.isPending;
  const model = providers.data?.all.find((provider) => provider.id === props.model.providerID)?.models[props.model.modelID];
  const auto = settings.data ?? true;
  const engine = isOpencodeV2BaseUrl(props.baseUrl) ? "v2" : "v1";
  const use = tokens === undefined || !model ? null : contextUse({ tokens, limit: model.limit, engine, auto });
  if (tokens === undefined || !model || !use) return null;
  const amount = new Intl.NumberFormat(currentLocale(), { notation: "compact", maximumFractionDigits: 1 });
  const almostFull = use.percent >= ALMOST_FULL;
  const title = tokens === 0 ? t("session.context_compacted") : t("session.context_used", { percent: use.percent });
  const state = tokens === 0 ? t("session.context_after_reply")
    : use.tooLong && engine === "v1" ? t("session.context_too_long", { model: model.name })
      : !auto ? t("session.context_manual")
        : use.percent === 100 ? t("session.context_full") : t("session.context_auto");
  return (
    <PublicPart path="composer.context" value={{ percent: use.percent, compacting }}>
      <Popover>
        <PopoverTrigger openOnHover delay={200} data-testid="context-meter" aria-label={title}
          render={<Button type="button" variant="ghost" className={cn("h-9 max-h-9 min-w-9 gap-1.5 rounded-full px-2 text-xs font-medium tabular-nums text-muted-foreground", almostFull && "text-amber-11 hover:text-amber-11 aria-expanded:text-amber-11")} />}>
          <svg viewBox="0 0 16 16" className="size-4 -rotate-90" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="8" cy="8" r="6" className="opacity-25" />
            <circle cx="8" cy="8" r="6" strokeDasharray={`${RING * use.percent / 100} ${RING}`} />
          </svg>
          {compacting ? t("session.assistant_compacting") : almostFull ? t("session.context_left", { percent: 100 - use.percent }) : null}
        </PopoverTrigger>
        <PopoverContent side="top" align="end" sideOffset={8} aria-label={title} data-testid="context-meter-details" className="w-64 gap-2 rounded-2xl p-3 text-xs">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm font-medium">{title}</span>
            {tokens > 0 ? <span className="tabular-nums text-muted-foreground">{t("session.context_amount", { used: amount.format(tokens), room: amount.format(use.room) })}</span> : null}
          </div>
          <p className="text-muted-foreground">{state}</p>
          {tokens > 0 ? (
            <PublicPart path="composer.context.summarize" value={{ label: compacting ? t("session.assistant_compacting") : t("session.compact_now"), disabled: props.busy || compacting }}>
              {({ label }) => <Button type="button" variant="outline" size="sm" className="self-start" disabled={props.busy || compacting} onClick={() => compact.mutate()}>{label}</Button>}
            </PublicPart>
          ) : null}
        </PopoverContent>
      </Popover>
    </PublicPart>
  );
}
