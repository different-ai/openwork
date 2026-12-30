import { Pin, PinOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useBuiltDashboardApps } from "../dashboard/built-dashboard-apps";

export function BuiltAppPinButton({ appId }: { appId: string }) {
  const built = useBuiltDashboardApps();
  const pinned = built.ids.includes(appId);
  const available = built.ready && built.apps.some(app => app.connectionId === appId);
  const reason = !built.identityVerified
    ? "Sign in to pin artifacts."
    : built.query.isError
      ? "Couldn't verify access. Refresh Artifacts and try again."
      : !built.query.isSuccess
        ? "Checking artifact access."
        : !available
          ? "This artifact isn't available in your catalog."
          : undefined;
  return (
    <PublicPart path="catalog.preview.pin" value={{ Icon: pinned ? PinOff : Pin, label: pinned ? "Unpin" : "Pin", pinned, disabled: !available }}>
      {({ Icon, label }) => <Button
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
        {label}
      </Button>}
    </PublicPart>
  );
}
