import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useCloudRuntimeEnded } from "@/react-app/kernel/hosted-web-runtime";

export function CloudRuntimeEndedNotice() {
  const ended = useCloudRuntimeEnded();
  if (!ended) return null;
  return (
    <AlertDialog open>
      <AlertDialogContent data-testid="cloud-runtime-ended">
        <AlertDialogHeader>
          <AlertDialogTitle>Cloud sessions were turned off</AlertDialogTitle>
          <AlertDialogDescription>
            Your organization turned off Cloud sessions. Your chats are kept, but nothing new can be sent from this page. Reload to continue in your workspace.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction onClick={() => window.location.assign("/")}>Reload</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
