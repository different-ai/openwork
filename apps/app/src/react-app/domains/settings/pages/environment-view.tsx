/** @jsxImportSource react */
import { useEffect, useId, useState, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Plus, RefreshCw } from "lucide-react";
import { toast } from "@/components/ui/sonner";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { t } from "@/i18n";
import {
  EnvironmentVariableProvider,
  environmentUserEnvQueryKey,
  type ApplyEnvironmentChangesResult,
  type EnvironmentEditorDraft,
  useEnvironmentVariableApplyChanges,
  useEnvironmentVariableList,
  useEnvironmentVariableModify,
  useEnvironmentVariableRemove,
  useIsEnvironmentVariableChangesPending,
} from "./environment-variable-provider";
import { SettingsNotice, Spinner } from "@/react-app/domains/settings/settings-section";
import {
  EnvironmentVariableTableItem,
  EnvironmentVariableTable,
  EnvironmentVariableTableBody,
  EnvironmentVariableTableEmpty,
  EnvironmentVariableTableHeader,
  EnvironmentVariableTableLoading,
  type EnvironmentVariableItem,
} from "./environment-variable-table";
import {
  LayoutSection,
  LayoutSectionDescription,
  LayoutSectionHeader,
  LayoutSectionItemFootnote,
  LayoutSectionTitle,
  LayoutStack,
} from "@/react-app/domains/settings/settings-layout";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";

type EnvItem = EnvironmentVariableItem;
type EnvironmentEditorState = EnvironmentEditorDraft | null;

export type EnvironmentViewProps = {
  client: OpenworkServerClient | null;
  onApplyChanges?: () => Promise<ApplyEnvironmentChangesResult>;
  applyBlocked?: boolean;
  applyBlockedReason?: string | null;
  runtimeKey?: string | null;
};

export function EnvironmentView(props: EnvironmentViewProps) {
  return (
    <EnvironmentVariableProvider
      client={props.client}
      runtimeKey={props.runtimeKey}
      onApplyChanges={props.onApplyChanges}
    >
      <EnvironmentViewContent {...props} />
    </EnvironmentVariableProvider>
  );
}

function EnvironmentViewContent(props: EnvironmentViewProps) {
  const { client } = props;
  const canEdit = client !== null;
  const applyBlockedReason = props.applyBlocked
    ? props.applyBlockedReason ?? t("settings.environment.apply_blocked_active_tasks")
    : null;

  const [editor, setEditor] = useState<EnvironmentEditorState>(null);
  useLayoutProtection(editor !== null);

  useEffect(() => {
    if (canEdit) {
      return;
    }
    setEditor(null);
  }, [canEdit]);

  return (
    <LayoutStack>
      <PublicPart path="settings.environment" value={{ editable: canEdit }}>
        <EnvironmentSettingsPanel
          client={client}
          canEdit={canEdit}
          runtimeKey={props.runtimeKey}
          onApplyChanges={props.onApplyChanges}
          applyBlocked={props.applyBlocked}
          applyBlockedReason={applyBlockedReason}
          editor={editor}
          onEditorChange={setEditor}
        />
      </PublicPart>
    </LayoutStack>
  );
}

type EnvironmentSettingsPanelProps = {
  client: OpenworkServerClient | null;
  canEdit: boolean;
  runtimeKey?: string | null;
  onApplyChanges?: () => Promise<ApplyEnvironmentChangesResult>;
  applyBlocked?: boolean;
  applyBlockedReason: string | null;
  editor: EnvironmentEditorState;
  onEditorChange: (value: SetStateAction<EnvironmentEditorState>) => void;
};

function EnvironmentSettingsPanel(props: EnvironmentSettingsPanelProps) {
  const isPendingChanges = useIsEnvironmentVariableChangesPending();
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useEnvironmentVariableList({
    client: props.client,
    runtimeKey: props.runtimeKey,
  });

  const readEnvironmentValue = async (item: EnvItem) => {
    if (typeof item.value === "string") return item.value;
    if (!item.hasValue) {
      queryClient.setQueryData<{ items: EnvItem[] }>(
        environmentUserEnvQueryKey(props.runtimeKey),
        (current) => {
          if (!current) return current;
          return {
            items: current.items.map((entry) =>
              entry.key === item.key ? { ...entry, value: "" } : entry,
            ),
          };
        },
      );
      return "";
    }
    if (!props.client) throw new Error(t("app.unknown_error"));

    const response = await props.client.getUserEnv(item.key);
    queryClient.setQueryData<{ items: EnvItem[] }>(
      environmentUserEnvQueryKey(props.runtimeKey),
      (current) => {
        if (!current) return current;
        return {
          items: current.items.map((entry) =>
            entry.key === item.key
              ? {
                  ...entry,
                  value: response.item.value,
                  hasValue: response.item.hasValue,
                  updatedAt: response.item.updatedAt,
                }
              : entry,
          ),
        };
      },
    );
    return response.item.value;
  };

  const openAdd = () => {
    if (!props.canEdit) {
      return;
    }
    props.onEditorChange({ mode: "add", key: "", value: "" });
  };

  const openEdit = (item: EnvItem) => {
    if (!props.canEdit) {
      return;
    }
    void readEnvironmentValue(item)
      .then((value) => props.onEditorChange({ mode: "edit", key: item.key, value }))
      .catch((readError) => {
        toast.error(readError instanceof Error ? readError.message : t("app.unknown_error"));
      });
  };

  return (
    <LayoutSection>
      <LayoutSectionHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <PublicPart path="settings.environment.heading" value={{ label: t("settings.environment.title") }}>
              {({ label }) => <LayoutSectionTitle>{label}</LayoutSectionTitle>}
            </PublicPart>
            <PublicPart path="settings.environment.description" value={{}}>
              <LayoutSectionDescription className="max-w-[52ch]">
                {t("settings.environment.description")}
              </LayoutSectionDescription>
            </PublicPart>
          </div>
          {props.canEdit ? (
            <PublicPart path="settings.environment.add" value={{ placement: "header", label: t("settings.environment.add_button"), Icon: Plus }}>
              {({ label, Icon }) => (
                <Button className="shrink-0" onClick={openAdd}>
                  <Icon className="size-4" />
                  {label}
                </Button>
              )}
            </PublicPart>
          ) : null}
        </div>
      </LayoutSectionHeader>

      {error ? (
        <PublicPart path="settings.environment.error" value={{}}>
          <SettingsNotice tone="error">{error.message}</SettingsNotice>
        </PublicPart>
      ) : null}

      {isPendingChanges ? (
        <EnvironmentPendingChanges
          onApplyChanges={props.onApplyChanges}
          applyBlocked={props.applyBlocked}
          applyBlockedReason={props.applyBlockedReason}
        />
      ) : null}

      <EnvironmentItemsTable
        loading={isLoading}
        items={data?.items ?? []}
        canEdit={props.canEdit}
        onAdd={openAdd}
        onEdit={openEdit}
        onRevealValue={readEnvironmentValue}
      />

      <PublicPart path="settings.environment.guidance" value={{}}>
        <LayoutSectionItemFootnote>{t("settings.environment.footer_hint")}</LayoutSectionItemFootnote>
        <LayoutSectionItemFootnote>{t("settings.environment.override_hint")}</LayoutSectionItemFootnote>
      </PublicPart>

      {props.editor ? (
        <EnvironmentEditorModal
          editor={props.editor}
          onClose={() => props.onEditorChange(null)}
          onChange={props.onEditorChange}
        />
      ) : null}
    </LayoutSection>
  );
}

type EnvironmentPendingChangesProps = {
  onApplyChanges?: () => Promise<ApplyEnvironmentChangesResult>;
  applyBlocked?: boolean;
  applyBlockedReason: string | null;
};

function EnvironmentPendingChanges(props: EnvironmentPendingChangesProps) {
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const { isApplying, error } = useEnvironmentVariableApplyChanges();
  const disabled = isApplying || Boolean(props.applyBlocked);

  return (
    <>
      <PublicPart
        path="settings.environment.pending"
        value={{ blocked: Boolean(props.applyBlocked), manual: !props.onApplyChanges }}
      >
        <Alert variant="warning">
          <RefreshCw />
          <AlertTitle>{t("settings.environment.apply_pending_title")}</AlertTitle>
          <AlertDescription className="max-w-[54ch]">
            {props.onApplyChanges
              ? t("settings.environment.apply_pending_body")
              : t("settings.environment.apply_pending_body_manual")}
          </AlertDescription>
          {props.applyBlockedReason ? (
            <AlertDescription>{props.applyBlockedReason}</AlertDescription>
          ) : error ? (
            <SettingsNotice tone="error">{error.message}</SettingsNotice>
          ) : null}
          {props.onApplyChanges ? (
            <AlertAction>
              <PublicPart path="settings.environment.pending.apply" value={{ disabled }}>
                <Button
                  size="sm"
                  onClick={() => {
                    if (props.applyBlocked) {
                      toast.warning(props.applyBlockedReason ?? t("settings.environment.apply_blocked_active_tasks"));
                      return;
                    }
                    setApplyConfirmOpen(true);
                  }}
                  disabled={disabled}
                  title={props.applyBlockedReason ?? undefined}
                >
                  <Spinner spinning={isApplying} />
                  {isApplying ? t("settings.environment.applying") : t("settings.environment.apply_button")}
                </Button>
              </PublicPart>
            </AlertAction>
          ) : null}
        </Alert>
      </PublicPart>

      <EnvironmentApplyModal
        open={applyConfirmOpen}
        onCancel={() => setApplyConfirmOpen(false)}
        onSuccess={() => setApplyConfirmOpen(false)}
      />
    </>
  );
}

type EnvironmentItemsTableProps = {
  loading: boolean;
  items: EnvItem[];
  canEdit: boolean;
  onAdd: () => void;
  onEdit: (item: EnvItem) => void;
  onRevealValue: (item: EnvItem) => Promise<string>;
};

function EnvironmentItemsTable(props: EnvironmentItemsTableProps) {
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [revealing, setRevealing] = useState<Record<string, boolean>>({});
  const [deleteCandidate, setDeleteCandidate] = useState<EnvItem | null>(null);
  const { isRemoving } = useEnvironmentVariableRemove();

  const toggleReveal = async (key: string) => {
    const item = props.items.find((entry) => entry.key === key);
    if (revealed[key] && typeof item?.value === "string") {
      setRevealed((current) => ({ ...current, [key]: false }));
      return;
    }
    if (!item) return;
    setRevealing((current) => ({ ...current, [key]: true }));
    try {
      await props.onRevealValue(item);
      setRevealed((current) => ({ ...current, [key]: true }));
    } catch (readError) {
      toast.error(readError instanceof Error ? readError.message : t("app.unknown_error"));
    } finally {
      setRevealing((current) => ({ ...current, [key]: false }));
    }
  };

  if (props.loading && props.items.length === 0) {
    return <EnvironmentVariableTableLoading />;
  }
  if (props.items.length === 0) {
    return <EnvironmentVariableTableEmpty canAdd={props.canEdit} onAdd={props.onAdd} />;
  }
  return (
    <>
      <PublicPart path="settings.environment.table" value={{ editable: props.canEdit }}>
        <EnvironmentVariableTable>
          <EnvironmentVariableTableHeader />
          <EnvironmentVariableTableBody>
            {props.items.map((item) => (
              <EnvironmentVariableTableItem
                key={item.key}
                item={item}
                isRevealed={Boolean(revealed[item.key]) && typeof item.value === "string"}
                canEdit={props.canEdit}
                deleting={isRemoving && deleteCandidate?.key === item.key}
                revealing={Boolean(revealing[item.key])}
                onEdit={props.onEdit}
                onToggleReveal={(key) => void toggleReveal(key)}
                onDelete={setDeleteCandidate}
              />
            ))}
          </EnvironmentVariableTableBody>
        </EnvironmentVariableTable>
      </PublicPart>

      <EnvironmentDeleteModal
        candidate={deleteCandidate}
        onCancel={() => setDeleteCandidate(null)}
        onSuccess={() => setDeleteCandidate(null)}
      />
    </>
  );
}

type EnvironmentEditorModalProps = {
  editor: EnvironmentEditorDraft;
  onClose: () => void;
  onChange: (value: SetStateAction<EnvironmentEditorState>) => void;
};

type EnvironmentEditorFieldsProps = {
  editor: EnvironmentEditorDraft;
  onChange: (value: SetStateAction<EnvironmentEditorDraft>) => void;
  disabled?: boolean;
  error?: Error | null;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
};

export function EnvironmentEditorFields(props: EnvironmentEditorFieldsProps) {
  const keyFieldId = useId();
  const valueFieldId = useId();
  const keyDisabled = props.editor.mode === "edit" || Boolean(props.disabled);

  return (
    <PublicPart path="settings.environment.editor" value={{ mode: props.editor.mode }}>
      <FieldGroup>
        <Field data-invalid={props.error ? true : undefined}>
          <PublicPart path="settings.environment.editor.keyField" value={{ label: t("settings.environment.key_label"), disabled: keyDisabled }}>
            {({ label }) => (
              <>
                <FieldLabel htmlFor={keyFieldId}>{label}</FieldLabel>
                <Input
                  id={keyFieldId}
                  value={props.editor.key}
                  onChange={(event) =>
                    props.onChange((current) => ({ ...current, key: event.target.value }))
                  }
                  disabled={keyDisabled}
                  placeholder={props.keyPlaceholder ?? "ANTHROPIC_API_KEY"}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={props.error ? true : undefined}
                />
              </>
            )}
          </PublicPart>
          <PublicPart path="settings.environment.editor.keyHint" value={{}}>
            <FieldDescription>{t("settings.environment.key_hint")}</FieldDescription>
          </PublicPart>
        </Field>
        <Field data-invalid={props.error ? true : undefined}>
          <PublicPart path="settings.environment.editor.valueField" value={{ label: t("settings.environment.value_label"), disabled: Boolean(props.disabled) }}>
            {({ label }) => (
              <>
                <FieldLabel htmlFor={valueFieldId}>{label}</FieldLabel>
                <Textarea
                  id={valueFieldId}
                  value={props.editor.value}
                  onChange={(event) =>
                    props.onChange((current) => ({ ...current, value: event.target.value }))
                  }
                  disabled={props.disabled}
                  rows={3}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={props.valuePlaceholder}
                  className="font-mono"
                  aria-invalid={props.error ? true : undefined}
                />
              </>
            )}
          </PublicPart>
          {props.error ? (
            <PublicPart path="settings.environment.editor.validation" value={{}}>
              <FieldError>{props.error.message}</FieldError>
            </PublicPart>
          ) : null}
        </Field>
      </FieldGroup>
    </PublicPart>
  );
}

function EnvironmentEditorModal(props: EnvironmentEditorModalProps) {
  const { modifyAsync, isModifying, error } = useEnvironmentVariableModify();
  const titleId = useId();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isModifying) {
        props.onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModifying, props.onClose]);

  const submitEditor = () => {
    if (isModifying) {
      return;
    }

    void modifyAsync(props.editor, { onSuccess: props.onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isModifying) {
          props.onClose();
        }
      }}
    >
      <DialogContent className="w-full max-w-md sm:max-w-md">
        <DialogHeader>
          <DialogTitle id={titleId}>
            {props.editor.mode === "add" ? t("settings.environment.add_title") : t("settings.environment.edit_title")}
          </DialogTitle>
        </DialogHeader>

        <EnvironmentEditorFields
          editor={props.editor}
          onChange={(value) => {
            props.onChange((current) => {
              if (!current) return current;
              return typeof value === "function" ? value(current) : value;
            });
          }}
          disabled={isModifying}
          error={error}
        />

        <DialogFooter>
          <DialogClose
            disabled={isModifying}
            render={<Button variant="outline" size="sm" disabled={isModifying} />}
          >
            {t("settings.environment.cancel")}
          </DialogClose>
          <PublicPart path="settings.environment.editor.save" value={{ disabled: isModifying }}>
            <Button size="sm" onClick={submitEditor} disabled={isModifying}>
              {isModifying ? t("settings.environment.saving") : t("settings.environment.save")}
            </Button>
          </PublicPart>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type EnvironmentDeleteModalProps = {
  candidate: EnvironmentVariableItem | null;
  onCancel: () => void;
  onSuccess: () => void;
};

export function EnvironmentDeleteModal(props: EnvironmentDeleteModalProps) {
  const { removeAsync, isRemoving } = useEnvironmentVariableRemove();

  return (
    <ConfirmModal
      open={props.candidate !== null}
      title={t("settings.environment.delete_title")}
      message={
        props.candidate ? (
          <PublicPart path="settings.environment.table.confirmRemoval" value={{}}>
            {t("settings.environment.confirm_delete").replace("{key}", props.candidate.key)}
          </PublicPart>
        ) : ""
      }
      confirmLabel={
        isRemoving ? t("settings.environment.deleting") : t("settings.environment.delete")
      }
      cancelLabel={t("settings.environment.cancel")}
      variant="danger"
      confirmButtonVariant="destructive"
      onConfirm={() => {
        if (!props.candidate) {
          return;
        }
        
        void removeAsync(props.candidate.key, { onSuccess: props.onSuccess });
      }}
      onCancel={() => {
        if (!isRemoving) {
          props.onCancel();
        }
      }}
    />
  );
}

type EnvironmentApplyModalProps = {
  open: boolean;
  onCancel: () => void;
  onSuccess: () => void;
};

export function EnvironmentApplyModal(props: EnvironmentApplyModalProps) {
  const { applyAsync, isApplying } = useEnvironmentVariableApplyChanges();

  return (
    <ConfirmModal
      open={props.open}
      title={t("settings.environment.apply_title")}
      message={
        <PublicPart path="settings.environment.pending.confirm" value={{}}>
          {t("settings.environment.apply_confirm_body")}
        </PublicPart>
      }
      confirmLabel={
        isApplying ? t("settings.environment.applying") : t("settings.environment.apply_button")
      }
      cancelLabel={t("settings.environment.cancel")}
      variant="warning"
      onConfirm={() => {
        void applyAsync(undefined, { onSuccess: props.onSuccess });
      }}
      onCancel={() => {
        if (!isApplying) {
          props.onCancel();
        }
      }}
    />
  );
}
