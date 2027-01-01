import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect, test } from "bun:test";
import { initializeDenBootstrapConfig, openworkWebOrigin, setDenBootstrapConfig, writeDenSettings } from "../src/app/lib/den";

test("member links use the current web origin or a desktop deployment's configured OpenWork address", async () => {
  const baseUrl = "https://den.example.test";
  const apiBaseUrl = "https://api.example.test";
  const web = "https://app.example.test";
  const requests: string[] = [];
  let config: object = { openworkWebUrl: web + "/start?session=ignore#private", denApiUrl: apiBaseUrl };
  GlobalRegistrator.register({ url: web + "/session" });
  try {
    await initializeDenBootstrapConfig();
    await setDenBootstrapConfig({ baseUrl, apiBaseUrl, requireSignin: true });
    writeDenSettings({ baseUrl, apiBaseUrl, authToken: null }, { persistBootstrap: false });
    expect(await openworkWebOrigin()).toBe(web);
    Reflect.set(window, "__OPENWORK_ELECTRON__", {
      async invokeDesktop(command: string, input: unknown) {
        if (command !== "__fetch") throw new Error("Unexpected desktop command.");
        requests.push(String(input));
        return { status: 200, statusText: "", headers: [["content-type", "application/json"]], body: JSON.stringify(config) };
      },
    });
    expect(await openworkWebOrigin()).toBe(web);
    expect(requests).toEqual([baseUrl + "/api/runtime-config"]);
    for (const value of [undefined, "file:///local/app", "openwork://session", "invalid"]) {
      config = { denApiUrl: apiBaseUrl, openworkWebUrl: value };
      await expect(openworkWebOrigin()).rejects.toThrow("Open this extension on the web");
    }
  } finally {
    Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
    await GlobalRegistrator.unregister();
  }
});
