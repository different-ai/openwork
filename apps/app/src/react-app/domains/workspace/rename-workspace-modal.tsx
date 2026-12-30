/** @jsxImportSource react */
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { t } from "../../../i18n";

export type RenameWorkspaceModalProps = {
  open: boolean;
  title: string;
  busy: boolean;
  canSave: boolean;
  onClose: () => void;
  onSave: () => void;
  onTitleChange: (value: string) => void;
};

export function RenameWorkspaceModal(props: RenameWorkspaceModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg" initialFocus={inputRef}>
        <DialogHeader>
          <PublicPart path="projects.workspace.rename.heading" value={{ title: t("workspace.rename_title") }}>
            {({ title }) => <DialogTitle>{title}</DialogTitle>}
          </PublicPart>
          <DialogDescription>
            <PublicPart path="projects.workspace.rename.description" value={{ label: t("workspace.rename_description") }}>
              {({ label }) => label}
            </PublicPart>
          </DialogDescription>
        </DialogHeader>

        <PublicPart path="projects.workspace.rename.name" value={{
          label: t("workspace.rename_label"), placeholder: t("workspace.rename_placeholder"),
        }}>
          {({ label, placeholder }) => (
            <Field>
              <FieldLabel htmlFor="rename-workspace-title">{label}</FieldLabel>
              <Input
                ref={inputRef}
                id="rename-workspace-title"
                type="text"
                value={props.title}
                onChange={(event) => props.onTitleChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.key === "Process") {
                    return;
                  }
                  if (event.key !== "Enter") {
                    return;
                  }
                  event.preventDefault();
                  if (props.canSave) props.onSave();
                }}
                placeholder={placeholder}
              />
            </Field>
          )}
        </PublicPart>

        <DialogFooter>
          <PublicPart path="projects.workspace.rename.cancel" value={{ label: t("common.cancel"), disabled: props.busy }}>
            {({ label, disabled }) => (
              <DialogClose disabled={disabled} render={<Button variant="outline" type="button" disabled={disabled} />}>
                {label}
              </DialogClose>
            )}
          </PublicPart>
          <PublicPart path="projects.workspace.rename.save" value={{ label: t("common.save"), disabled: !props.canSave }}>
            {({ label, disabled }) => <Button type="button" onClick={props.onSave} disabled={disabled}>{label}</Button>}
          </PublicPart>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
