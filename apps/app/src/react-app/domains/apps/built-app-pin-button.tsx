import { Pin, PinOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBuiltDashboardApps } from "../dashboard/built-dashboard-apps";
import { t } from "@/i18n";

export function BuiltAppPinButton({ appId }: { appId: string }) {
  const built = useBuiltDashboardApps();
  const pinned = built.ids.includes(appId);
  const available = built.ready && built.apps.some(app => app.connectionId === appId);
  const reason = !built.identityVerified
    ? t("apps.sign_in_to_pin_artifacts")
    : built.query.isError
      ? t("apps.couldnt_verify_access_refresh_artifacts_and")
      : !built.query.isSuccess
        ? t("apps.checking_artifact_access")
        : !available
          ? t("apps.this_artifact_isnt_available_in_your_catalog")
          : undefined;
  const Icon = pinned ? PinOff : Pin;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={pinned}
      disabled={!available}
      title={reason}
      onClick={() => {
        if (!available) return;
        built.setAdded(appId, !pinned);
      }}
    >
      <Icon className="size-4" />
      {pinned ? t("common.unpin") : t("common.pin")}
    </Button>
  );
}
