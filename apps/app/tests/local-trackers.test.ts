import { expect, test } from "bun:test";
import { artifactRows, groupArtifacts, selectedArtifact, trackerArtifactId } from "../src/react-app/domains/dashboard/artifacts-workspace";
import {
  defaultTrackerColumn, deleteLocalTracker, filterTrackerRows, parseLocalTrackers,
  trackerColumnValues, trackerStorageKey,
} from "../src/react-app/domains/dashboard/local-trackers";

const table = { title: "Review queue", columns: ["Task", "Status", "Owner"], rows: [
  ["Launch checklist", "Open", "Aki"], ["Review draft", "Done", "Noor"], ["Archive | files", "Open", ""],
] };

test("status and arbitrary column filters compose with case-insensitive text search", () => {
  expect(defaultTrackerColumn(table.columns)).toBe(1);
  expect(defaultTrackerColumn(["Task", "Owner"])).toBe(-1);
  expect(trackerColumnValues(table.rows, 1)).toEqual(["Done", "Open"]);
  expect(filterTrackerRows(table.rows, " CHECKLIST ", 1, "Open")).toEqual([table.rows[0]!]);
  expect(filterTrackerRows(table.rows, "checklist", 1, "Done")).toEqual([]);
  expect(filterTrackerRows(table.rows, "files", 2, "")).toEqual([table.rows[2]!]);
});

test("existing snapshots still open and delete from Artifacts", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  values.set("workspace", JSON.stringify([{ ...table, id: "one", origin: "answer" }]));
  const rows = artifactRows([], [], [], parseLocalTrackers(storage.getItem("workspace")));
  expect(groupArtifacts(rows, "review")[1]?.rows).toHaveLength(1);
  expect(selectedArtifact(rows, trackerArtifactId("one"))).toMatchObject({ kind: "tracker", tracker: table });
  deleteLocalTracker(storage, "workspace", "one");
  expect(parseLocalTrackers(storage.getItem("workspace"))).toEqual([]);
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

test("invalid snapshots are not overwritten on delete", () => {
  const storage = { getItem: () => "invalid", setItem: () => { throw new Error("Must not write"); } };
  expect(() => deleteLocalTracker(storage, "workspace", "one")).toThrow();
});
