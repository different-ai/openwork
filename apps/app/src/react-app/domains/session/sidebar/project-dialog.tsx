import { useState } from "react";
import { FolderPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { createChatProject } from "./session-management-store";

export function ProjectDialog(props: {
  homeId: string;
  onClose: () => void;
  pickFolder?: () => Promise<string | null>;
  restricted: boolean;
  createFolder: (name: string, folder: string) => Promise<void>;
  openGroup: (groupId: string) => void;
}) {
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t create the project. Try again."); }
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
            if (folder) await props.createFolder(name.trim(), folder);
            else props.openGroup(await createChatProject(props.homeId, name.trim()));
            props.onClose();
          });
        }}>
          <label className="grid gap-2 text-sm font-medium">
            {t("projects.name")}
            <Input autoFocus required maxLength={120} disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          {props.pickFolder && (folder ? (
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate" title={folder}>{folder}</span>
              <Button type="button" size="icon-xs" variant="ghost" aria-label={t("projects.remove_folder")} disabled={busy} onClick={() => setFolder(null)}><X /></Button>
            </div>
          ) : (
            <div>
              <Button type="button" size="sm" variant="outline" disabled={busy || props.restricted} onClick={() => void run(async () => {
                const picked = await props.pickFolder?.();
                if (!picked) return;
                setFolder(picked);
                if (!name.trim()) setName(picked.split(/[\\/]/).pop()?.slice(0, 120) ?? "");
              })}><FolderPlus /> {t("projects.folder")}</Button>
              {props.restricted && <p className="mt-1 text-xs text-muted-foreground">{t("projects.restricted")}</p>}
            </div>
          ))}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" disabled={busy} />}>{t("common.cancel")}</DialogClose>
            <Button type="submit" disabled={busy || !name.trim() || Boolean(folder && props.restricted)}>{t("projects.create")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
