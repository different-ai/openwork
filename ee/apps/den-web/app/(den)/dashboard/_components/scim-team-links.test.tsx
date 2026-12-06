import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ScimTeamLinks } from "./scim-team-links";

test("an admin must select the specific existing team whose access will be granted", () => {
  const candidates = [{ groupId: "group-a", teamId: "team-a", name: "Operators", grantsOrganizationAdmin: true }];
  const render = (selected: Record<string, string>) => renderToStaticMarkup(
    <ScimTeamLinks candidates={candidates} selected={selected} disabled={false} onSelect={() => {}} />,
  );
  assert.match(render({}), /Operators \(grants organization admin access\)/);
  assert.doesNotMatch(render({}), / checked=/);
  assert.doesNotMatch(render({ "group-a": "old-team" }), / checked=/);
  assert.match(render({ "group-a": "team-a" }), / checked=/);
});
