import { marked, type Token, type Tokens } from "marked";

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

const MAX_MARKDOWN = 128_000;
const MAX_ROWS = 1_000;
const MAX_COLUMNS = 32;

export function trackerStorageKey({ baseUrl, apiBaseUrl, activeOrgId, identity, workspaceId }: TrackerScope) {
  if (!identity?.principalId || !activeOrgId || identity.organizationId !== activeOrgId || !baseUrl || !workspaceId) return null;
  return `openwork:local-trackers:v1:${JSON.stringify([baseUrl, apiBaseUrl ?? "", activeOrgId, identity.principalId, workspaceId])}`;
}

function tokenText(token: Token): string {
  if (token.type === "br" || (token.type === "html" && /^<br\s*\/?\s*>$/i.test(token.raw))) return " ";
  if (token.type === "html") return "";
  if ("tokens" in token && Array.isArray(token.tokens) && token.tokens.length) return token.tokens.map(tokenText).join("");
  return "text" in token && typeof token.text === "string" ? token.text : "";
}

function cellText(cell: Pick<Tokens.TableCell, "tokens">) {
  return cell.tokens.map(tokenText).join("").replace(/\s+/g, " ").trim();
}

function isMarkdownTable(token: Token): token is Tokens.Table {
  return token.type === "table" && Array.isArray(token.header) && Array.isArray(token.rows);
}

export function trackerFromMarkdown(markdown: string): TrackerTable | null {
  if (markdown.length > MAX_MARKDOWN || !markdown.includes("|")) return null;
  let heading = "";
  for (const token of marked.lexer(markdown, { gfm: true })) {
    if (token.type === "heading" && "tokens" in token && token.tokens) heading = cellText({ tokens: token.tokens });
    if (!isMarkdownTable(token)) continue;
    const table = token;
    const columns = table.header.map(cellText);
    if (columns.length < 2 || columns.length > MAX_COLUMNS || !columns.every(Boolean) || table.rows.length > MAX_ROWS) continue;
    const rows = table.rows.map((row) => row.map(cellText)).filter((row) => row.some(Boolean));
    if (!rows.length) continue;
    return { title: (heading || `${columns[0]} tracker`).slice(0, 100), columns, rows };
  }
  return null;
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

export function matchingTracker(trackers: readonly LocalTracker[], origin: string, table: TrackerTable) {
  return trackers.find((tracker) => tracker.origin === origin && tracker.title === table.title
    && JSON.stringify(tracker.columns) === JSON.stringify(table.columns) && JSON.stringify(tracker.rows) === JSON.stringify(table.rows));
}

export function saveLocalTracker(storage: Pick<Storage, "getItem" | "setItem">, key: string, origin: string, table: TrackerTable, id: string) {
  const trackers = parseLocalTrackers(storage.getItem(key));
  const existing = matchingTracker(trackers, origin, table);
  if (existing) return existing;
  const tracker = { ...table, id, origin };
  storage.setItem(key, JSON.stringify([...trackers, tracker]));
  return tracker;
}

export function deleteLocalTracker(storage: Pick<Storage, "getItem" | "setItem">, key: string, id: string) {
  const trackers = parseLocalTrackers(storage.getItem(key));
  storage.setItem(key, JSON.stringify(trackers.filter((tracker) => tracker.id !== id)));
}
