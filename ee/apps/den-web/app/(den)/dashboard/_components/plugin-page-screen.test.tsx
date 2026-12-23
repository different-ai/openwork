import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WhatsInside } from "./plugin-page-screen";

const empty = { name: "Team", skills: [], authoredApps: [], agents: [], mcps: [], workflows: [], commands: [] };

test("an agent-only plugin lists its agents instead of the empty state", () => {
  const agents = [{ id: "lead", name: "Coordinator", description: "Routes requests" }];
  const html = renderToStaticMarkup(<WhatsInside plugin={{ ...empty, agents }} />);
  assert.match(html, /Coordinator/);
  assert.match(html, /Routes requests/);
  assert.match(html, />Agent</);
  assert.doesNotMatch(html, /Nothing inside yet/);
  assert.match(renderToStaticMarkup(<WhatsInside plugin={empty} />), /Nothing inside yet/);
});
