import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { adminRunnerFleetSchema, type AdminRunnerFleet } from "@openwork/types/den/admin-runner-fleet";
import { RunnerFleetReading } from "./runner-fleet-page";

const common = { status: "warning", generatedAt: "2026-12-01T00:00:00Z", discoveryError: null, cellNamesError: null } as const;
function render(fleet: AdminRunnerFleet) {
  return renderToStaticMarkup(<RunnerFleetReading state={{ status: "ready", message: "", fleet }} connection="live" receivedAt={null} retry={() => {}} />);
}

test("a workerd reading shows readiness without capacity, cell locations or metric history", () => {
  const html = render({ ...common, host: "workerd", totals: { nodes: 3, reachable: 2 }, nodes: [
    { id: "10.0.0.1", state: "serving", error: null }, { id: "10.0.0.2", state: "not_ready", error: null }, { id: "10.0.0.3", state: "unreachable", error: "timeout" },
  ] });
  for (const label of ["Serving", "Starting or stopping", "Not answering", "Only one node is serving requests.", "does not report memory or cells"]) assert.ok(html.includes(label), label);
  for (const missing of ["runner-fleet-totals", "runner-fleet-cells", "runner-fleet-history", "Memory and movement detail", "Waiting for room"]) assert.ok(!html.includes(missing), missing);
});

test("an older celld reading retains its capacity, cell distribution and history sections", () => {
  const html = render(adminRunnerFleetSchema.parse({ ...common, nodes: [], totals: { nodes: 0, reachable: 0, closed: 0, residentCells: 0, ownedCells: null, waitingForRoom: 0, usedBytes: 0 } }));
  for (const id of ["runner-fleet-totals", "runner-fleet-cells", "runner-fleet-history"]) assert.ok(html.includes(`data-testid="${id}"`), id);
  assert.ok(!html.includes("does not report memory or cells"));
});
