import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { defaultTrackerColumn, filterTrackerRows, trackerColumnValues, type LocalTracker } from "./local-trackers";
import { t } from "@/i18n";

export function LocalTrackerDetail({ tracker }: { tracker: LocalTracker }) {
  const [search, setSearch] = useState("");
  const [column, setColumn] = useState(() => defaultTrackerColumn(tracker.columns));
  const [filter, setFilter] = useState("all");
  const values = trackerColumnValues(tracker.rows, column);
  const rows = filterTrackerRows(tracker.rows, search, column, filter === "all" ? null : values[Number(filter)] ?? null);
  return <div data-local-tracker className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <Input className="min-w-32 max-w-64" aria-label={t("dashboard.search_tracker_rows")} placeholder={t("dashboard.search_rows")} value={search} onChange={(event) => setSearch(event.target.value)} />
      <Select value={String(column)} onValueChange={(next) => {
        if (next !== null) setColumn(Number(next));
        setFilter("all");
      }}>
        <SelectTrigger size="sm" className="max-w-48" aria-label={t("dashboard.filter_column")}><SelectValue>{column < 0 ? t("dashboard.filter_by_column") : tracker.columns[column]}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectItem value="-1">{t("dashboard.no_column_filter")}</SelectItem>
          {tracker.columns.map((label, index) => <SelectItem key={index} value={String(index)}>{label}</SelectItem>)}
        </SelectContent>
      </Select>
      {column >= 0 ? <Select value={filter} onValueChange={(next) => { if (next !== null) setFilter(next); }}>
        <SelectTrigger size="sm" className="max-w-48" aria-label={t("dashboard.filter", { columns: tracker.columns[column] })}><SelectValue>{filter === "all" ? t("dashboard.all_values") : values[Number(filter)] || t("dashboard.empty")}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("dashboard.all_values")}</SelectItem>
          {values.map((value, index) => <SelectItem key={index} value={String(index)}>{value || t("dashboard.empty")}</SelectItem>)}
        </SelectContent>
      </Select> : null}
      <span role="status" className="text-xs text-muted-foreground">{t("dashboard.of_rows", { total: rows.length, total_b: tracker.rows.length })}</span>
    </div>
    <Table aria-label={tracker.title}>
      <TableHeader><TableRow>{tracker.columns.map((column, index) => <TableHead scope="col" key={index}>{column}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{rows.map((row, index) => <TableRow key={index}>{row.map((value, cell) => <TableCell key={cell} className="min-w-20 max-w-80 whitespace-normal break-words">{value}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
    {rows.length === 0 ? <p className="py-5 text-center text-sm text-muted-foreground">{t("dashboard.no_rows_match_change_the_search_or")}</p> : null}
  </div>;
}
