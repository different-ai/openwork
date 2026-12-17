export type TrackerTable = { title: string; columns: string[]; rows: string[][] };
export type LocalTracker = TrackerTable & { id: string; origin: string };

type TrackerIdentity = { principalId: string; organizationId: string };
type TrackerScope = {
  baseUrl: string;
  apiBaseUrl?: string | null;
  activeOrgId?: string | null;
  identity: TrackerIdentity | null;
  workspaceId?: string;
};

const MAX_ROWS = 1_000;
const MAX_COLUMNS = 32;

export function trackerStorageKey({ baseUrl, apiBaseUrl, activeOrgId, identity, workspaceId }: TrackerScope) {
  if (!identity?.principalId || !activeOrgId || identity.organizationId !== activeOrgId || !baseUrl || !workspaceId) return null;
  return `openwork:local-trackers:v1:${JSON.stringify([baseUrl, apiBaseUrl ?? "", activeOrgId, identity.principalId, workspaceId])}`;
}

export function defaultTrackerColumn(columns: readonly string[]) {
  return columns.findIndex((column) => /\b(status|state|stage)\b/i.test(column));
}

export function trackerColumnValues(rows: readonly string[][], column: number) {
  return column < 0 ? [] : [...new Set(rows.map((row) => row[column] ?? ""))].sort((a, b) => a.localeCompare(b));
}

export function filterTrackerRows(rows: readonly string[][], search: string, column = -1, value: string | null = null) {
  const query = search.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (column >= 0 && value !== null && (row[column] ?? "") !== value) return false;
    return !query || row.some((cell) => cell.toLocaleLowerCase().includes(query));
  });
}

export function parseLocalTrackers(raw: string | null): LocalTracker[] {
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(isTracker)) throw new Error("Invalid trackers");
  return parsed;
}

function isTracker(value: unknown): value is LocalTracker {
  if (!value || typeof value !== "object" || !("id" in value) || !("origin" in value) || !("title" in value) || !("columns" in value) || !("rows" in value)) return false;
  const { id, origin, title, columns, rows } = value;
  return typeof id === "string" && typeof origin === "string" && typeof title === "string"
    && Array.isArray(columns) && columns.length >= 2 && columns.length <= MAX_COLUMNS && columns.every((cell) => typeof cell === "string")
    && Array.isArray(rows) && rows.length <= MAX_ROWS && rows.every((row) => Array.isArray(row)
      && row.length === columns.length && row.every((cell) => typeof cell === "string"));
}

export function deleteLocalTracker(storage: Pick<Storage, "getItem" | "setItem">, key: string, id: string) {
  const trackers = parseLocalTrackers(storage.getItem(key));
  storage.setItem(key, JSON.stringify(trackers.filter((tracker) => tracker.id !== id)));
}
