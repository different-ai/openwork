import { compose, type ClientExports } from "@openwork/ui/modules";

export function sessionLayoutPlan(exports: ClientExports) {
  const app = { id: "office", version: "1", name: "Office" };
  const result = compose({
    ...app, sources: [{ ...app, entry: "client.tsx", digest: "fixture", permissions: [], files: [], features: {}, exports }],
  }, { app, workspaceId: "workspace_fixture", recording: false });
  if (result.report.features.some(feature => feature.error)) throw new Error("The test layout did not resolve.");
  return result.parts;
}
