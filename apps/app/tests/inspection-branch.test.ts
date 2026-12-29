import { expect, test } from "bun:test";
import { attachParts, compose, diff, propose, type ClientApp, type PublicNode } from "@openwork/ui/modules";
import { inspectionBranch } from "../src/react-app/kernel/modules/inspection";

const app = { id: "office", name: "Office", version: "1.0.0" };
const state = { workspaceId: "one", app, recording: false };
const config: ClientApp = {
  ...app, sources: [{
    ...app, entry: "entry.tsx", digest: "test", permissions: [], files: [], features: {
      tools: {
        ui: {
          sidebar: { top: [{ id: "today", label: "Today", href: "/today" }] },
          composer: { microphone: { icon: "map" }, submit: { label: "Send" } },
          settings: { providers: { row: { label: "Provider", usage: {
            after: ["badge", "badge-two"].map(id => ({ id, render: () => null })),
          } } } },
        },
      },
    },
  }],
};
const role = "settings.providers.row.usage";
const badge = role + "/office/tools/after/badge";
const current = compose(config, state);
const next = compose(config, state, propose(current.report, { disabled: [], choose: {} }, { item: badge, enabled: false }));
const preview = diff(current.report.tree, next.report.tree);
const data = { ...current.report, tree: attachParts(structuredClone(current.report.tree), current.parts, true), preview };
const ids = (node: PublicNode): string[] => [node.id, ...node.children.flatMap(ids)];

test("targeted inspection keeps the public ancestry and complete node identity, with no prefix match", () => {
  const selected = inspectionBranch(data, badge);
  expect(ids(selected.tree)).toEqual(["app", "settings", "settings.providers", "settings.providers.row", role, badge]);
  expect(selected.items.map(item => item.id)).toEqual([badge]);
  expect(selected.choices).toEqual([]);
  expect(selected.preview?.map(change => change.target)).toEqual([badge]);
  const group = inspectionBranch(data, "settings.providers.row");
  expect(group.items.map(item => item.id)).toEqual([badge, badge + "-two"]);
  expect(group.choices.map(choice => choice.target)).toEqual(["settings.providers.row.label"]);
  expect(ids(group.tree)).toContain("settings.providers.row.tile");
  expect(ids(group.tree)).not.toContain("composer");
  expect(ids(data.tree)).toContain("composer");
  expect(ids(data.tree).length).toBeGreaterThan(100);
});

test("microphone alias, default branches and missing paths have explicit semantics", () => {
  expect(inspectionBranch(data, "app")).toBe(data);
  expect(inspectionBranch(data)).toBe(data);
  const microphone = inspectionBranch(data, "composer.microphone");
  expect(microphone).toEqual(inspectionBranch(data, "composer.button.voice"));
  expect(microphone.choices.map(choice => choice.target)).toEqual(["composer.button.voice.icon"]);
  expect(microphone.preview).toEqual([]);
  expect(inspectionBranch({ ...data, preview: null }, "sidebar.top/office/tools/today").preview).toBeNull();
  expect(() => inspectionBranch(data, "settings.prov")).toThrow("No such public UI path");
  expect(() => inspectionBranch(data, "constructor")).toThrow("No such public UI path");
});
