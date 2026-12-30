/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/i18n";
import type { FileEditorSaveState } from "@/components/ui/file-actions/types";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Loader2, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { parseSpreadsheet, serializeSpreadsheet, type SpreadsheetRows } from "./artifact-spreadsheet-model";
import { cn } from "@/lib/utils";
import type { Data } from "./open-target";

type ArtifactSpreadsheetEditorProps = {
  className?: string;
  renderPreview?: (editor: React.ReactNode) => React.ReactNode;
  name: string;
  content: Data;
  saving?: boolean;
  onSave?: (payload: Data) => void | Promise<void>;
  onSaveStateChange?: (state: FileEditorSaveState | undefined) => void;
};

function cloneRows(rows: SpreadsheetRows): SpreadsheetRows {
  return rows.map((row) => [...row]);
}

function normalizeShape(rows: SpreadsheetRows): SpreadsheetRows {
  const width = Math.max(1, ...rows.map((row) => row.length));

  return rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ""));
}

const workbookKeys = new WeakMap<ArrayBuffer, number>();
let nextWorkbookKey = 0;

function workbookKey(bytes: ArrayBuffer) {
  let key = workbookKeys.get(bytes);
  if (key === undefined) {
    key = nextWorkbookKey++;
    workbookKeys.set(bytes, key);
  }
  return key;
}

function sameRows(left: SpreadsheetRows, right: SpreadsheetRows) {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function useSpreadsheet({ name, content, onSave, onSaveStateChange }: ArtifactSpreadsheetEditorProps, enabled: boolean) {
  const { data, error, isLoading } = useQuery({
    enabled,
    queryKey: ["artifact-spreadsheet", name, content.kind, content.kind === "binary" ? workbookKey(content.data) : content.data] as const,
    queryFn: async () => normalizeShape(await parseSpreadsheet({ name, content })),
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });

  const [rows, setRows] = useState<SpreadsheetRows>([[""]]);
  const [baseRows, setBaseRows] = useState<SpreadsheetRows>([[""]]);
  const isDirty = useMemo(() => !sameRows(rows, baseRows), [baseRows, rows]);
  const rowsRef = useRef(rows);
  const baseRowsRef = useRef(baseRows);
  const savingRef = useRef(false);
  const stateListener = useRef(onSaveStateChange);
  stateListener.current = onSaveStateChange;
  const mounted = useRef(false);
  const attachEditor = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    mounted.current = true;
    return () => {
      mounted.current = false;
      stateListener.current?.(undefined);
    };
  }, []);
  const publish = (status: FileEditorSaveState["status"]) => {
    if (mounted.current) stateListener.current?.({ editor: "spreadsheet", status });
  };

  useEffect(() => {
    if (!data) {
      return;
    }

    if (!savingRef.current && sameRows(rowsRef.current, baseRowsRef.current)) {
      rowsRef.current = data;
      setRows(data);
    }
    baseRowsRef.current = data;
    setBaseRows(data);
    if (!savingRef.current && sameRows(rowsRef.current, data)) publish("clean");
  }, [data]);

  const { mutate, reset, error: saveError, isPending: isSaving } = useMutation({
    mutationFn: async (submittedRows: SpreadsheetRows) => {
      if (!onSave) throw new Error("This sheet can only be viewed here.");
      const serialized = await serializeSpreadsheet(name, submittedRows);

      await onSave(serialized);
    },
    onSuccess: (_result, submittedRows) => {
      savingRef.current = false;
      baseRowsRef.current = submittedRows;
      setBaseRows(submittedRows);
      publish(sameRows(rowsRef.current, submittedRows) ? "clean" : "dirty");
    },
    onError: () => {
      savingRef.current = false;
      publish("save-failed");
    },
  });

  useLayoutProtection(isDirty || isSaving || !!saveError);

  const changeRows = (update: (current: SpreadsheetRows) => SpreadsheetRows) => {
    const next = update(rowsRef.current);
    rowsRef.current = next;
    setRows(next);
    if (!savingRef.current) publish(sameRows(next, baseRowsRef.current) ? "clean" : "dirty");
  };

  const updateCell = (rowIndex: number, columnIndex: number, value: string) => {
    changeRows((current) => {
      const next = cloneRows(current);

      next[rowIndex] = [...(next[rowIndex] ?? [])];
      next[rowIndex][columnIndex] = value;

      return normalizeShape(next);
    });
  };

  const save = () => {
    savingRef.current = true;
    publish("saving");
    mutate(rowsRef.current);
  };
  const addRow = () => changeRows((current) => [...current, Array.from({ length: Math.max(1, current[0]?.length ?? 1) }, () => "")]);
  const addColumn = () => changeRows((current) => current.map((row) => [...row, ""]));
  const discard = () => {
    changeRows(() => baseRowsRef.current);
    reset();
  };

  return { attachEditor, rows, error, saveError, isLoading, updateCell, addRow, addColumn, discard, isDirty, save, isSaving };
}

export function ArtifactSpreadsheetEditor(props: ArtifactSpreadsheetEditorProps) {
  const [opened, setOpened] = useState(!props.renderPreview);
  const enabled = opened || !props.renderPreview;
  const sheet = useSpreadsheet(props, enabled);
  const grid = enabled ? <SpreadsheetGrid {...props} sheet={sheet} /> : <div ref={(node) => { if (node) setOpened(true); }} />;
  return (
    <PublicPart path="artifacts.editor.spreadsheet" value={{ readOnly: !props.onSave, dirty: sheet.isDirty, saving: props.saving || sheet.isSaving }}>
      <div ref={sheet.attachEditor} className="h-full min-h-0">
        {props.renderPreview ? props.renderPreview(grid) : grid}
      </div>
    </PublicPart>
  );
}

function SpreadsheetGrid(props: ArtifactSpreadsheetEditorProps & { sheet: ReturnType<typeof useSpreadsheet> }) {
  const { rows, error, saveError, isLoading, updateCell, addRow, addColumn, discard, isDirty, save, isSaving } = props.sheet;
  const saving = props.saving || isSaving;
  const editsLocked = Boolean(props.onSaveStateChange && saving);
  const saveDisabled = !isDirty || saving;

  if (isLoading) {
    return (
      <PublicPart path="artifacts.editor.spreadsheet.loading" value={{ Icon: Loader2 }}>
        {({ Icon }) => <div className="flex h-full items-center justify-center text-muted-foreground">
          <Icon className="size-4 animate-spin" />
        </div>}
      </PublicPart>
    );
  }

  if (error) {
    return (
      <PublicPart path="artifacts.editor.spreadsheet.error" value={{}}>
        <div className="p-4 text-sm text-muted-foreground">
          {error instanceof Error ? error.message : "Failed to parse spreadsheet"}
        </div>
      </PublicPart>
    );
  }

  return (
    <div className={cn("flex h-full min-h-0 flex-col", props.className)}>
      {props.onSave ? (
        <PublicPart path="artifacts.editor.spreadsheet.toolbar" value={{ dirty: isDirty, saving, editsLocked }}>
          <div className="flex shrink-0 items-center gap-2 px-3 py-2 border-b border-border">
            <PublicPart path="artifacts.editor.spreadsheet.toolbar.addRow" value={{ Icon: Plus, label: "Row", invoke: addRow, disabled: editsLocked }}>
              {({ Icon, label, invoke }) => <Button variant="ghost" size="xs" onClick={invoke} disabled={editsLocked}><Icon className="size-3" /> {label}</Button>}
            </PublicPart>
            <PublicPart path="artifacts.editor.spreadsheet.toolbar.addColumn" value={{ Icon: Plus, label: "Column", invoke: addColumn, disabled: editsLocked }}>
              {({ Icon, label, invoke }) => <Button variant="ghost" size="xs" onClick={invoke} disabled={editsLocked}><Icon className="size-3" /> {label}</Button>}
            </PublicPart>
            <div className="min-w-0 flex-1" />
            <PublicPart path="artifacts.editor.spreadsheet.toolbar.discard" value={{ label: "Discard", disabled: saveDisabled }}>
              {({ label }) => <Button variant="ghost" size="xs" onClick={discard} disabled={saveDisabled}>{label}</Button>}
            </PublicPart>
            <PublicPart path="artifacts.editor.spreadsheet.toolbar.save" value={{ label: "Save", disabled: saveDisabled, saving }}>
              {({ label }) => <Button variant="default" size="xs" onClick={save} disabled={saveDisabled}>{saving ? "Saving" : label}</Button>}
            </PublicPart>
          </div>
        </PublicPart>
      ) : null}
      {props.onSaveStateChange && saveError ? (
        <PublicPart path="artifacts.editor.spreadsheet.saveFailed" value={{}}>
          <p role="alert" className="px-3 py-2 text-sm text-muted-foreground">{t("file_actions.save_failed")}</p>
        </PublicPart>
      ) : null}
      <PublicPart path="artifacts.editor.spreadsheet.grid" value={{ readOnly: !props.onSave, editsLocked, rows: rows.length, columns: rows[0]?.length ?? 0 }}>
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse text-xs">
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, columnIndex) => (
                    <td key={columnIndex} className="border-b not-first:border-l border-border p-0 align-top">
                      <input
                        className="h-8 w-full min-w-[120px] bg-transparent px-2 text-foreground outline-none focus:bg-muted/50"
                        value={cell}
                        disabled={editsLocked}
                        readOnly={!props.onSave}
                        onChange={(event) => updateCell(rowIndex, columnIndex, event.target.value)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </PublicPart>
    </div>
  );
}
