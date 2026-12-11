import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConfigApplyReportItem } from "@openwork/types/den/config-blobs";
import { summarizeApplyRun } from "./config-blobs-model";

test("Apply counts keep paused Automation imports separate from completed and skipped items", () => {
  const item = (area: ConfigApplyReportItem["area"], status: ConfigApplyReportItem["status"], ref: string): ConfigApplyReportItem => ({
    area, status, ref, name: ref, op: "create", localId: null,
    steps: [], warnings: [], irreversible: [], startedAt: null, durationMs: null,
  });
  const { summary } = summarizeApplyRun({
    counts: { applied: 3, skipped: 2, noop: 1, failed: 0, not_reached: 0 },
    items: [
      item("members.automations", "applied", "a"), item("members.automations", "applied", "b"),
      item("settings.general", "applied", "c"), item("settings.general", "noop", "d"),
      item("members.automations", "skipped", "e"), item("settings.general", "skipped", "f"),
    ],
    automationReviewSkips: [
      { count: 3, alreadyImported: false, reason: "Left out in Review." },
      { count: 1, alreadyImported: true, reason: "Already imported." },
    ],
  });
  assert.equal(summary, "1 done, 2 imported paused, 4 left out, 2 unchanged, 1 not run");
});
