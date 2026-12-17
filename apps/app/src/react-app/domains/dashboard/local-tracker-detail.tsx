import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { defaultTrackerColumn, filterTrackerRows, trackerColumnValues, type LocalTracker } from "./local-trackers";

export function LocalTrackerDetail({ tracker }: { tracker: LocalTracker }) {
  const [search, setSearch] = useState("");
  const [column, setColumn] = useState(() => defaultTrackerColumn(tracker.columns));
  const [filter, setFilter] = useState("all");
  const values = trackerColumnValues(tracker.rows, column);
  const rows = filterTrackerRows(tracker.rows, search, column, filter === "all" ? null : values[Number(filter)] ?? null);
  return <div data-local-tracker className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <Input className="min-w-32 max-w-64" aria-label="Search tracker rows" placeholder="Search rows" value={search} onChange={(event) => setSearch(event.target.value)} />
      <Select value={String(column)} onValueChange={(next) => {
        if (next !== null) setColumn(Number(next));
        setFilter("all");
      }}>
        <SelectTrigger size="sm" className="max-w-48" aria-label="Filter column"><SelectValue>{column < 0 ? "Filter by column" : tracker.columns[column]}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectItem value="-1">No column filter</SelectItem>
          {tracker.columns.map((label, index) => <SelectItem key={index} value={String(index)}>{label}</SelectItem>)}
        </SelectContent>
      </Select>
      {column >= 0 ? <Select value={filter} onValueChange={(next) => { if (next !== null) setFilter(next); }}>
        <SelectTrigger size="sm" className="max-w-48" aria-label={`Filter ${tracker.columns[column]}`}><SelectValue>{filter === "all" ? "All values" : values[Number(filter)] || "Empty"}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All values</SelectItem>
          {values.map((value, index) => <SelectItem key={index} value={String(index)}>{value || "Empty"}</SelectItem>)}
        </SelectContent>
      </Select> : null}
      <span role="status" className="text-xs text-muted-foreground">{rows.length} of {tracker.rows.length} rows</span>
    </div>
    <Table aria-label={tracker.title}>
      <TableHeader><TableRow>{tracker.columns.map((column, index) => <TableHead scope="col" key={index}>{column}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{rows.map((row, index) => <TableRow key={index}>{row.map((value, cell) => <TableCell key={cell} className="min-w-20 max-w-80 whitespace-normal break-words">{value}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
    {rows.length === 0 ? <p className="py-5 text-center text-sm text-muted-foreground">No rows match. Change the search or filter.</p> : null}
  </div>;
}
