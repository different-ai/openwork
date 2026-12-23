import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useCloudRuntimeEnded } from "@/react-app/kernel/hosted-web-runtime";
import { t } from "@/i18n";

export function CloudRuntimeEndedNotice() {
  const ended = useCloudRuntimeEnded();
  if (!ended) return null;
  return (
    <AlertDialog open>
      <AlertDialogContent data-testid="cloud-runtime-ended">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("shell.cloud_sessions_were_turned_off")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("shell.your_organization_turned_off_cloud_sessions")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction onClick={() => window.location.assign("/")}>{t("agents.desktop_reload")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
