import { expect, test } from "bun:test";
import { artifactRows, groupArtifacts, selectedArtifact, trackerArtifactId } from "../src/react-app/domains/dashboard/artifacts-workspace";
import {
  defaultTrackerColumn, deleteLocalTracker, filterTrackerRows, parseLocalTrackers, saveLocalTracker,
  trackerColumnValues, trackerFromMarkdown, trackerStorageKey,
} from "../src/react-app/domains/dashboard/local-trackers";

const answer = [
  "## Review queue", "", "| Task | Status | Owner |", "| --- | --- | --- |",
  "| **Launch checklist** | Open | Aki |", "| [Review draft](https://example.org) | Done | Noor |",
  "| `Archive` \\| files | Open | |",
].join("\n");

const table = { title: "Review queue", columns: ["Task", "Status", "Owner"], rows: [
  ["Launch checklist", "Open", "Aki"], ["Review draft", "Done", "Noor"], ["Archive | files", "Open", ""],
] };

test("a tracker copies actual table headers and cell text, not links, prose, or formatting", () => {
  expect(trackerFromMarkdown(answer)).toEqual(table);
  expect(trackerFromMarkdown(`Intro text\n\n${answer}\n\n## Another\n\n${answer}`)).toEqual(table);
});

test("examples in code blocks, HTML tables, and header-only tables do not offer a tracker", () => {
  expect(trackerFromMarkdown(`\`\`\`md\n${answer}\n\`\`\``)).toBeNull();
  expect(trackerFromMarkdown("<table><tr><td>a | b</td></tr></table>")).toBeNull();
  expect(trackerFromMarkdown("| Task | Status |\n| --- | --- |")).toBeNull();
});

test("status and arbitrary column filters compose with case-insensitive text search", () => {
  expect(defaultTrackerColumn(table.columns)).toBe(1);
  expect(defaultTrackerColumn(["Task", "Owner"])).toBe(-1);
  expect(trackerColumnValues(table.rows, 1)).toEqual(["Done", "Open"]);
  expect(filterTrackerRows(table.rows, " CHECKLIST ", 1, "Open")).toEqual([table.rows[0]!]);
  expect(filterTrackerRows(table.rows, "checklist", 1, "Done")).toEqual([]);
  expect(filterTrackerRows(table.rows, "files", 2, "")).toEqual([table.rows[2]!]);
});

test("local snapshots reopen from Artifacts, deduplicate on repeated save, and delete without touching the answer", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  const first = saveLocalTracker(storage, "workspace", "answer", table, "one");
  expect(saveLocalTracker(storage, "workspace", "answer", table, "duplicate")).toEqual(first);
  const rows = artifactRows([], [], [], parseLocalTrackers(storage.getItem("workspace")));
  expect(groupArtifacts(rows, "review")[1]?.rows).toHaveLength(1);
  expect(selectedArtifact(rows, trackerArtifactId("one"))).toMatchObject({ kind: "tracker", tracker: table });
  deleteLocalTracker(storage, "workspace", "one");
  expect(parseLocalTrackers(storage.getItem("workspace"))).toEqual([]);
  expect(trackerFromMarkdown(answer)).toEqual(table);
});

test("local storage is split by verified user, org, deployment, and workspace", () => {
  const scope = { baseUrl: "https://example.org", activeOrgId: "org", workspaceId: "work", identity: { organizationId: "org", principalId: "user" } };
  const key = trackerStorageKey(scope);
  expect(key).toBeTruthy();
  expect(trackerStorageKey({ ...scope, workspaceId: "other" })).not.toBe(key);
  expect(trackerStorageKey({ ...scope, baseUrl: "https://example.com" })).not.toBe(key);
  expect(trackerStorageKey({ ...scope, identity: { ...scope.identity, principalId: "other" } })).not.toBe(key);
  expect(trackerStorageKey({ ...scope, activeOrgId: "other", identity: { ...scope.identity, organizationId: "other" } })).not.toBe(key);
  expect(trackerStorageKey({ ...scope, activeOrgId: "other" })).toBeNull();
  expect(trackerStorageKey({ ...scope, identity: null })).toBeNull();
  expect(trackerStorageKey({ ...scope, workspaceId: "" })).toBeNull();
});

test("storage failures propagate instead of claiming the tracker was saved or overwritten", () => {
  const storage = { getItem: () => "invalid", setItem: () => { throw new Error("Must not write"); } };
  expect(() => saveLocalTracker(storage, "workspace", "answer", table, "one")).toThrow();
  expect(() => deleteLocalTracker(storage, "workspace", "one")).toThrow();
  const full = { getItem: () => null, setItem: () => { throw new Error("Storage full"); } };
  expect(() => saveLocalTracker(full, "workspace", "answer", table, "one")).toThrow("Storage full");
});
