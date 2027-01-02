/** @jsxImportSource react */
import type { ReactNode } from "react";
import { Eye, EyeOff, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Spinner } from "../settings-section";

export type EnvironmentVariableItem = {
  key: string;
  value?: string;
  hasValue: boolean;
  updatedAt: number;
};

const MASKED_VALUE_DISPLAY = "••••••••";

function formatUpdatedAt(ms: number): string {
  try {
    return new Date(ms).toLocaleString(currentLocale());
  } catch {
    return "";
  }
}

export type EnvironmentVariableTableProps = {
  className?: string;
  children: ReactNode;
};

export function EnvironmentVariableTable({ className, children }: EnvironmentVariableTableProps) {
  return (
    <Card variant="outline" className={cn("w-full p-0 rounded-xl", className)}>
      <CardContent className="p-0">
        <Table>{children}</Table>
      </CardContent>
    </Card>
  );
}

export function EnvironmentVariableTableHeader() {
  return (
    <TableHeader>
      <TableRow>
        <TableHead className="w-1/3">
          <PublicPart path="settings.environment.table.keyHeading" value={{ label: t("settings.environment.key_label") }}>
            {({ label }) => label}
          </PublicPart>
        </TableHead>
        <TableHead>
          <PublicPart path="settings.environment.table.valueHeading" value={{ label: t("settings.environment.value_label") }}>
            {({ label }) => label}
          </PublicPart>
        </TableHead>
        <TableHead className="text-right"><span className="sr-only">{t("settings.environment.table_actions")}</span></TableHead>
      </TableRow>
    </TableHeader>
  );
}

export type EnvironmentVariableTableBodyProps = {
  children: ReactNode;
};

export function EnvironmentVariableTableBody({ children }: EnvironmentVariableTableBodyProps) {
  return <TableBody>{children}</TableBody>;
}

export type EnvironmentVariableTableRevealButtonProps = {
  isRevealed: boolean;
  disabled?: boolean;
  onToggleReveal: () => void;
};

export function EnvironmentVariableTableRevealButton(props: EnvironmentVariableTableRevealButtonProps) {
  const label = props.isRevealed ? t("settings.environment.hide") : t("settings.environment.reveal");

  return (
    <PublicPart path="settings.environment.table.row.reveal" value={{ disabled: Boolean(props.disabled) }}>
      <Tooltip>
        <TooltipTrigger
          render={(
            <Toggle
              variant="ghost"
              size="icon-sm"
              pressed={props.isRevealed}
              disabled={props.disabled}
              onPressedChange={() => props.onToggleReveal()}
              aria-label={label}
            >
              {props.isRevealed ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </Toggle>
          )}
        />
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </PublicPart>
  );
}

export type EnvironmentVariableTableEditButtonProps = {
  onEdit: () => void;
};

export function EnvironmentVariableTableEditButton(props: EnvironmentVariableTableEditButtonProps) {
  return (
    <PublicPart path="settings.environment.table.row.edit" value={{ Icon: Pencil }}>
      {({ Icon }) => (
        <Tooltip>
          <TooltipTrigger
            render={(
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                onClick={props.onEdit}
                aria-label={t("common.edit")}
              >
                <Icon aria-hidden="true" />
              </Button>
            )}
          />
          <TooltipContent>{t("settings.environment.click_to_edit")}</TooltipContent>
        </Tooltip>
      )}
    </PublicPart>
  );
}

export type EnvironmentVariableTableDeleteButtonProps = {
  deleting: boolean;
  onDelete: () => void;
};

export function EnvironmentVariableTableDeleteButton(props: EnvironmentVariableTableDeleteButtonProps) {
  return (
    <PublicPart path="settings.environment.table.row.remove" value={{ disabled: props.deleting }}>
      <Tooltip>
        <TooltipTrigger
          render={(
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={props.onDelete}
              disabled={props.deleting}
              aria-label={t("settings.environment.delete")}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          )}
        />
        <TooltipContent>{t("settings.environment.delete")}</TooltipContent>
      </Tooltip>
    </PublicPart>
  );
}

export type EnvironmentVariableTableItemProps = {
  item: EnvironmentVariableItem;
  isRevealed: boolean;
  canEdit: boolean;
  deleting: boolean;
  revealing: boolean;
  onEdit: (item: EnvironmentVariableItem) => void;
  onToggleReveal: (key: string) => void;
  onDelete: (item: EnvironmentVariableItem) => void;
};

export function EnvironmentVariableTableItem(props: EnvironmentVariableTableItemProps) {
  const updatedLabel = formatUpdatedAt(props.item.updatedAt);

  return (
    <TableRow>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <PublicPart path="settings.environment.table.row.name" value={{ editable: props.canEdit }}>
            {props.canEdit ? (
              <Button
                variant="link"
                className="h-auto w-full justify-start truncate p-0 font-mono text-sm font-medium text-foreground"
                onClick={() => props.onEdit(props.item)}
              >
                {props.item.key}
              </Button>
            ) : (
              <span className="truncate font-mono text-sm font-medium">{props.item.key}</span>
            )}
          </PublicPart>
          {updatedLabel ? (
            <PublicPart path="settings.environment.table.row.updated" value={{}}>
              <span className="text-xs text-muted-foreground">
                {t("settings.environment.updated_at").replace("{date}", updatedLabel)}
              </span>
            </PublicPart>
          ) : null}
        </div>
      </TableCell>
      <TableCell>
        <div className="h-full flex items-center justify-start">
          <div className="flex h-lh shrink-0 items-center justify-center">
            <EnvironmentVariableTableRevealButton
              isRevealed={props.isRevealed}
              disabled={props.revealing}
              onToggleReveal={() => props.onToggleReveal(props.item.key)}
            />
          </div>
          <PublicPart path="settings.environment.table.row.value" value={{}}>
            {props.isRevealed ? (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                {props.item.value || t("settings.environment.empty_value")}
              </code>
            ) : props.item.hasValue ? (
              <span className="font-mono text-xs text-muted-foreground">{MASKED_VALUE_DISPLAY}</span>
            ) : (
              <span className="text-xs text-muted-foreground">{t("settings.environment.empty_value")}</span>
            )}
          </PublicPart>
        </div>
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-1">
          {props.canEdit ? (
            <>
              <EnvironmentVariableTableEditButton onEdit={() => props.onEdit(props.item)} />
              <EnvironmentVariableTableDeleteButton
                deleting={props.deleting}
                onDelete={() => props.onDelete(props.item)}
              />
            </>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

export type EnvironmentVariableTableEmptyProps = {
  canAdd: boolean;
  onAdd: () => void;
};

export function EnvironmentVariableTableEmpty(props: EnvironmentVariableTableEmptyProps) {
  return (
    <Empty className="py-8">
      <EmptyHeader>
        <PublicPart path="settings.environment.empty.heading" value={{ label: t("settings.environment.empty_title") }}>
          {({ label }) => <EmptyTitle>{label}</EmptyTitle>}
        </PublicPart>
        <PublicPart path="settings.environment.empty.description" value={{ label: t("settings.environment.empty_body") }}>
          {({ label }) => <EmptyDescription>{label}</EmptyDescription>}
        </PublicPart>
      </EmptyHeader>
      {props.canAdd ? (
        <EmptyContent>
          <PublicPart path="settings.environment.add" value={{ placement: "empty", label: t("settings.environment.add_button"), Icon: Plus }}>
            {({ label, Icon }) => (
              <Button onClick={props.onAdd}>
                <Icon className="size-4" />
                {label}
              </Button>
            )}
          </PublicPart>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export function EnvironmentVariableTableLoading() {
  return (
    <PublicPart path="settings.environment.loading" value={{ label: t("settings.environment.loading") }}>
      {({ label }) => (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Spinner />
          {label}
        </div>
      )}
    </PublicPart>
  );
}
