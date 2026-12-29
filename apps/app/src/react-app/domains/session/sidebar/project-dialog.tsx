import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { createChatProject } from "./session-management-store";

export function ProjectDialog(props: {
  homeId: string;
  onClose: () => void;
  openGroup: (groupId: string) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("session.couldnt_create_the_project_try_again")); }
    finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) props.onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{t("projects.new_project")}</DialogTitle></DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          if (busy || !name.trim()) return;
          void run(async () => {
            props.openGroup(await createChatProject(props.homeId, name.trim()));
            props.onClose();
          });
        }}>
          <label className="grid gap-2 text-sm font-medium">
            {t("projects.name")}
            <Input autoFocus required maxLength={120} disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" disabled={busy} />}>{t("common.cancel")}</DialogClose>
            <Button type="submit" disabled={busy || !name.trim()}>{t("projects.create")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
