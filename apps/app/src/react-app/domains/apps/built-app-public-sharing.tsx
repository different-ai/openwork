import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Lock } from "lucide-react";
import { DenApiError, type DenBuiltMcpAppPublicSharing, type DenClient } from "@/app/lib/den";
import { openDesktopUrl } from "@/app/lib/desktop";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/i18n";

export function BuiltAppPublicSharing({ client, orgId, appId }: {
  client: DenClient;
  orgId: string;
  appId: string;
}) {
  const dialogInstanceId = useId();
  const queryClient = useQueryClient();
  const queryKey = ["built-app-public-sharing", orgId, appId, dialogInstanceId];
  const query = useQuery({
    queryKey,
    queryFn: () => client.getBuiltMcpAppPublicSharing(orgId, appId),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const mutation = useMutation({
    mutationFn: (body: { public: boolean; expectedRevisionId: string }) => client.setBuiltMcpAppPublicSharing(orgId, appId, body),
    retry: false,
  });
  const [linkStatus, setLinkStatus] = useState<"copied" | "copy-failed" | "open-failed" | null>(null);

  function changeSharing(makePublic: boolean, expectedRevisionId: string) {
    setLinkStatus(null);
    mutation.mutate({ public: makePublic, expectedRevisionId }, {
      onSuccess: (sharing) => queryClient.setQueryData(queryKey, sharing),
    });
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setLinkStatus("copied");
    } catch {
      setLinkStatus("copy-failed");
    }
  }

  if (query.isPending || query.isFetching) return (
    <div className="space-y-3" role="status" aria-label={t("apps.checking_the_public_link")}>
      <Skeleton className="h-6 w-32" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-8 w-36" />
    </div>
  );
  const error = mutation.error ?? query.error;
  const status = error instanceof DenApiError ? error.status : null;
  if (status === 403 || status === 404) return (
    <div className="flex items-center gap-2 text-muted-foreground" role="status">
      <Lock className="size-4 shrink-0" />
      <p>{t("apps.public_sharing_is_unavailable_if_you_need")}</p>
    </div>
  );
  if (error || !query.data) return (
    <div className="space-y-3">
      <p role="alert" className="text-destructive">{status === 409
        ? t("apps.this_artifact_changed_check_the_public_link")
        : mutation.isError
          ? t("apps.could_not_confirm_the_change_check_the")
          : t("apps.could_not_check_the_public_link_try")}</p>
      <Button variant="outline" size="sm" onClick={() => {
        mutation.reset();
        void query.refetch();
      }}>{t("apps.check_public_link")}</Button>
    </div>
  );

  const { publicUrl, revisionId, canPublish, blockedBy } = query.data;
  const saving = mutation.isPending;
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="font-medium" role="status">{publicUrl ? t("apps.public_link_is_on") : t("apps.public_link_is_off")}</p>
        <p className="text-muted-foreground">{t("apps.anyone_with_the_link_can_see_the")}</p>
      </div>
      {publicUrl ? (
        <>
          <p className="select-all break-all rounded-md border px-3 py-2 text-xs text-muted-foreground">{publicUrl}</p>
          <p className="text-xs text-muted-foreground">{t("apps.the_same_link_opens_in_a_browser")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={saving} onClick={() => void copyLink(publicUrl)}>
              <Copy className="size-4" />{t("file_actions.copy_link")}
            </Button>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => {
              setLinkStatus(null);
              void openDesktopUrl(publicUrl).catch(() => setLinkStatus("open-failed"));
            }}><ExternalLink className="size-4" />{t("file_actions.open_in_browser")}</Button>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => void changeSharing(false, revisionId)}>
              {saving ? t("apps.turning_off") : t("apps.turn_off_public_link")}
            </Button>
          </div>
          {linkStatus === "copied" ? <p role="status" className="text-muted-foreground">{t("apps.link_copied")}</p> : null}
          {linkStatus === "copy-failed" ? <p role="alert" className="text-destructive">{t("apps.could_not_copy_the_link_select_and")}</p> : null}
          {linkStatus === "open-failed" ? <p role="alert" className="text-destructive">{t("apps.could_not_open_your_browser_copy_the")}</p> : null}
        </>
      ) : (
        <>
          {!canPublish ? <p className="flex items-center gap-2 text-muted-foreground"><Lock className="size-4 shrink-0" />{blockedBy === "storage" ? t("apps.this_artifact_saves_data_so_it_cant") : t("apps.this_artifact_uses_connected_tools_ask_its")}</p> : null}
          <Button size="sm" disabled={saving || !canPublish} onClick={() => void changeSharing(true, revisionId)}>
            {saving ? t("apps.publishing") : t("apps.publish_public_link")}
          </Button>
        </>
      )}
    </div>
  );
}
