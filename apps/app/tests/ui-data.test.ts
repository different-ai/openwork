import { expect, test } from "bun:test";
import { compose, parseUiData, propose, withUiData, type ClientApp } from "@openwork/ui/modules";
import { appPreferences } from "../src/react-app/kernel/modules/composition-preferences";
import quiet from "../../../examples/modules/composition/quiet/tools";

const target = "tools.group.results";
const release = { id: "quiet", version: "1.0.0", settings: { [target]: "hideSuccessfulReads" } };
const first = { format: 1, revision: 1, release };

test("only a complete compatible data release or explicit withdrawal can advance the revision", () => {
  const active = parseUiData(first);
  expect(active).toEqual(first);
  for (const candidate of [
    null, [], {}, { ...first, format: 2 }, { ...first, client: "tools.ts" },
    ...[0, -1, 0.25, "1", Number.MAX_SAFE_INTEGER + 1].map(revision => ({ ...first, revision })),
    ...[{ id: "openwork" }, { version: "" }, { permissions: [] }, { server: {} }, { client: "tools.ts" },
      ...[{}, { ...release.settings, "tools.view.retry": true }, { "tools.group.visible": false },
        ...["hideFailures", null, false, {}, [], () => "all"].map(value => ({ [target]: value }))].map(settings => ({ settings })),
    ].map(patch => ({ ...first, release: { ...release, ...patch } })),
  ]) expect(() => parseUiData(candidate)).toThrow();
});

test("data and executable Quiet resolve independently through the existing owner decisions", () => {
  const app: ClientApp = {
    id: "local", name: "Local", version: "1", sources: [{
      id: "quiet", name: "Quiet", version: "1", digest: "test", entry: "tools.ts", files: [], permissions: [], features: quiet,
    }],
  };
  const state = { app, workspaceId: "test", recording: false };
  const live = withUiData(app, parseUiData(first));
  const prefs = appPreferences(live);
  const both = compose(live, state, prefs.edits);
  expect(both.report.choices.find(item => item.target === target)).toMatchObject({ conflict: true, selected: "openwork" });
  expect(both.parts.get("tools.view.retry")?.action).toBe(quiet.view.ui.tools.view.retry.action);
  const next = withUiData(app, parseUiData({
    ...first, revision: 2, release: { ...release, version: "1.0.1", settings: { [target]: "all" } },
  }));
  for (const owner of ["openwork", "quiet/reads", "data:quiet/reads"]) {
    const pinned = propose(both.report, prefs.edits, { target, owner });
    const saved = appPreferences(next, prefs.save(pinned)).edits;
    const resolved = compose(next, state, saved);
    expect(resolved.report.choices.find(item => item.target === target)?.selected).toBe(owner);
    const automatic = propose(resolved.report, saved, { target, owner: null });
    expect(compose(next, state, automatic).parts.get("tools.group")?.props).toEqual({});
    if (owner === "data:quiet/reads") expect(compose(app, state, saved).parts.get("tools.group")?.props).toEqual({});
  }
});
