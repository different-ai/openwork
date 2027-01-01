import { expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CLOUD_ENGINE_PATH, registerCloudEngine } from "../src/react-app/kernel/cloud-engine";
import { cloudCatalogStatus } from "../src/react-app/kernel/cloud-catalog-state";
import { buildModelCatalog, runtimeModelOptions } from "../src/react-app/domains/models/catalog";
import { CloudModelList, readCloudModels } from "../src/react-app/shell/cloud-model-settings";

const baseUrl = `https://api.example.test${CLOUD_ENGINE_PATH}`;
const retry = () => undefined;

test("hosted settings show the picker models from the registered organization without a workspace server", async () => {
  const paths: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    expect(request.headers.get("x-openwork-org-id")).toBe("org-a");
    expect(request.method).toBe("GET");
    const path = request.url.slice(baseUrl.length);
    paths.push(path);
    if (path === "/api/model") return Response.json({ data: [
      { id: "chat-a", name: "Available chat", providerID: "ipr_example" },
      { id: "chat-b", name: "Second model", providerID: "ipr_example" },
    ] });
    if (path === "/api/provider") return Response.json({ data: [{ id: "ipr_example", name: "Team account" }] });
    return Response.json({ data: {} });
  });
  const dispose = registerCloudEngine({ baseUrl, orgId: "org-a", token: "fixture" });
  try {
    const data = await readCloudModels(baseUrl, new AbortController().signal);
    const runtime = runtimeModelOptions(data, undefined, true);
    const { options } = buildModelCatalog({ runtime, signedIn: true, restrictToCloud: true, checkRestriction: () => false });
    const html = renderToStaticMarkup(<CloudModelList status={cloudCatalogStatus({ hasModels: true })} options={options} busy={false} retry={retry} />);
    expect(paths.sort()).toEqual(["/api/model", "/api/model/default", "/api/provider"]);
    expect(html).toContain("Available chat");
    expect(html).toContain("Second model");
    expect(html.match(/<summary/g)).toHaveLength(1);
    expect(html).toContain("Team account");
    expect(html).toContain("2 models");
    expect(html).not.toContain("ipr_example");
    expect(html).not.toContain("Add provider");
    expect(html).not.toContain("Connect a provider");
  } finally {
    dispose();
    fetch.mockRestore();
  }
});

test("only a live Cloud catalog supplies the provider, key warning and starting model", async () => {
  const gatewayProviderId = `ipr_${"0".repeat(26)}`;
  const display = { gatewayProviderId, provider: "openai", providerName: "North", problem: "key_rejected", credentialOwner: "org" };
  const start = { source: "organization", locked: true };
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async input => {
    if (new Request(input).url.endsWith("/api/model")) return Response.json({ data: [
      { id: "gwm_one", name: "Shared model", providerID: "openwork", openworkDisplay: display, openworkStart: start },
      { id: "gwm_two", name: "Other model", providerID: "openwork", openworkDisplay: { ...display, gatewayProviderId: "wrong" }, openworkStart: { source: "unknown" } },
    ] });
    return Response.json({ data: {} });
  });
  const dispose = registerCloudEngine({ baseUrl, orgId: "org-a", token: "fixture" });
  try {
    const data = await readCloudModels(baseUrl, new AbortController().signal);
    const [first, second] = runtimeModelOptions(data, undefined, true);
    expect(first).toMatchObject({ providerID: "openwork", providerInstanceId: gatewayProviderId, providerType: "openai",
      description: "North", problem: "Key rejected", credentialOwner: "org", startsNewChats: true, start });
    for (const model of [second, ...runtimeModelOptions(data)]) {
      expect(model.providerInstanceId).toBeUndefined();
      expect(model.problem).toBeUndefined();
      expect(model.start).toBeUndefined();
    }
  } finally {
    dispose();
    fetch.mockRestore();
  }
});

test("loading, missing access and temporary errors give different next steps", () => {
  const render = (status: ReturnType<typeof cloudCatalogStatus>) => renderToStaticMarkup(
    <CloudModelList status={status} options={[]} busy={false} retry={retry} />,
  );
  expect(render(cloudCatalogStatus({}))).toContain("Loading models");
  const empty = render(cloudCatalogStatus({ error: { code: "no_models_available" } }));
  expect(empty).toContain("Ask an admin");
  expect(empty).not.toContain("<button");
  const error = render(cloudCatalogStatus({ error: new Error("private detail") }));
  expect(error).toContain("Try again");
  expect(error).toContain("<button");
  expect(error).not.toContain("private detail");
});
