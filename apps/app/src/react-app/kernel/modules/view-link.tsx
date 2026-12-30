import { useState } from "react";
import { useModules } from "./runtime";
import { readOpenworkServerSettings, createOpenworkServerClient } from "@/app/lib/openwork-server";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export function ModuleViewLink({ label, binding, publicId }: { label: string; binding: string; publicId?: string }) {
  const { current } = useModules();
  const [destination, setDestination] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function resolve() {
    setBusy(true);
    setFailed(false);
    try {
      const { urlOverride, hostToken } = readOpenworkServerSettings();
      if (!current() || !urlOverride || !hostToken) throw new Error();
      const url = await createOpenworkServerClient({ baseUrl: urlOverride, hostToken }).moduleDestination(binding);
      if (current()) setDestination(url);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <div className="flex flex-col gap-2">
    <Button type="button" data-public-ui={publicId} size="sm" variant="outline" disabled={busy} onClick={() => void resolve()}>
      {busy ? "Checking address…" : label}
    </Button>
    {failed && <p role="alert" className="text-sm text-muted-foreground">This app is unavailable. Check the approved views on this device.</p>}
    {destination && <ViewConfirmation label={label} destination={destination} current={current} close={() => setDestination(null)} />}
  </div>;
}

function ViewConfirmation({ label, destination, current, close }: {
  label: string; destination: string; current: () => boolean; close: () => void;
}) {
  return <AlertDialog open onOpenChange={open => { if (!open) close(); }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Open <bdi>{label}</bdi> in your browser?</AlertDialogTitle>
        <AlertDialogDescription className="wrap-anywhere">
          This app uses a separate sign-in. OpenWork won’t share your draft or sign-in details.
          <bdi className="mt-2 block font-mono text-xs">{destination}</bdi>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel type="button" size="sm">Cancel</AlertDialogCancel>
        <Button size="sm" nativeButton={false} render={<a href={destination} target="_blank" rel="noopener noreferrer" />}
          onClick={event => { if (!current()) event.preventDefault(); close(); }}>Open app</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
