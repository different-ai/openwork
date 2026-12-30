import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { createChatProject } from "./session-management-store";
import { newAssignmentLabel, type AssignmentKind } from "./session-menu-actions";

export function ProjectDialog(props: {
  homeId: string;
  onClose: () => void;
  openGroup: (groupId: string) => void;
}) {
  const submit = useHostSubmit();
  const [name, setName] = useState("");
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
        <DialogHeader>
          <PublicPart path="projects.create.heading" value={{ title: t("projects.new_project") }}>
            {({ title }) => <DialogTitle>{title}</DialogTitle>}
          </PublicPart>
        </DialogHeader>
        <PublicPart path="projects.create" value={{ busy, hasError: Boolean(error) }}>
          <form className="grid gap-4" onSubmit={(event) => {
            event.preventDefault();
            if (!submit.accepts(event)) return;
            if (busy || !name.trim()) return;
            void run(async () => {
              props.openGroup(await createChatProject(props.homeId, name.trim()));
              props.onClose();
            });
          }}>
            <PublicPart path="projects.create.name" value={{ label: t("projects.name"), disabled: busy }}>
              {({ label }) => (
                <label className="grid gap-2 text-sm font-medium">
                  {label}
                  <Input onKeyDown={submit.enter} autoFocus required maxLength={120} disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
                </label>
              )}
            </PublicPart>
            {error && (
              <PublicPart path="projects.create.error" value={{}}>
                <p role="alert" className="text-sm text-destructive">{error}</p>
              </PublicPart>
            )}
            <DialogFooter>
              <PublicPart path="projects.create.cancel" value={{ label: t("common.cancel"), disabled: busy }}>
                {({ label }) => <DialogClose render={<Button type="button" variant="ghost" disabled={busy} />}>{label}</DialogClose>}
              </PublicPart>
              <PublicPart path="projects.create.submit" value={{ label: t("projects.create"), disabled: busy || !name.trim() }}>
                {({ label, disabled }) => <Button ref={submit.button} type="submit" disabled={disabled}>{label}</Button>}
              </PublicPart>
            </DialogFooter>
          </form>
        </PublicPart>
      </DialogContent>
    </Dialog>
  );
}

export function GroupCreationContent({ kind, name, onChange, onSave }: {
  kind: AssignmentKind | "group";
  name: string;
  onChange: (name: string) => void;
  onSave: (name: string) => void;
}) {
  const placeholder = kind === "project" ? t("projects.name")
    : kind === "folder" ? t("chat_groups.name") : t("session_management.new_group_prompt");
  const save = () => {
    if (name.trim()) onSave(name.trim());
  };
  return (
    <>
      <DialogHeader>
        <PublicPart path="projects.group.create.heading" value={{ title: newAssignmentLabel(kind === "group" ? undefined : kind), kind }}>
          {({ title }) => <DialogTitle>{title}</DialogTitle>}
        </PublicPart>
      </DialogHeader>
      <PublicPart path="projects.group.create.name" value={{ kind, placeholder }}>
        {({ placeholder }) => (
          <Input
            type="text"
            value={name}
            onChange={(event) => onChange(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Enter") save(); }}
            placeholder={placeholder}
          />
        )}
      </PublicPart>
      <DialogFooter>
        <PublicPart path="projects.group.create.cancel" value={{ kind, label: t("common.cancel") }}>
          {({ label }) => <DialogClose render={<Button variant="outline" type="button" />}>{label}</DialogClose>}
        </PublicPart>
        <PublicPart path="projects.group.create.save" value={{ kind, label: t("common.save"), disabled: !name.trim() }}>
          {({ label, disabled }) => <Button type="button" disabled={disabled} onClick={save}>{label}</Button>}
        </PublicPart>
      </DialogFooter>
    </>
  );
}
