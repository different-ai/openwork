import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect, test } from "bun:test";
import { act, StrictMode } from "react";
import { cloudEngineBaseUrl, cloudEngineFetchFor } from "../src/react-app/kernel/cloud-engine";
import { clearDenSession, readDenSettings, writeDenSettings } from "../src/app/lib/den";
import { CloudEngineRegistration, useCloudEngine } from "../src/react-app/kernel/cloud-engine-registration";
import { DenAuthContext, publishVerifiedDenIdentity, type VerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context";

test("registers only verified Den credentials and revokes old clients on token, org and mount changes", async () => {
  const ownsDom = !GlobalRegistrator.isRegistered;
  if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test" });
  const previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const { createRoot } = await import("react-dom/client");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const first = { principalId: "member-a", organizationId: "org-a" };
  const second = { principalId: "member-a", organizationId: "org-b" };
  const settings = { baseUrl: "https://app.example.test", authToken: "token-a", activeOrgId: "org-a" };
  const render = (identity: VerifiedDenIdentity | null, mount = true) => root.render(
    <StrictMode>
      <DenAuthContext.Provider value={{
        status: identity ? "signed_in" : "checking", user: null, verifiedIdentity: identity,
        isSignedIn: Boolean(identity), error: null, refresh: async () => undefined,
      }}>
        {mount && <CloudEngineRegistration />}
        <Probe />
      </DenAuthContext.Provider>
    </StrictMode>,
  );
  function Probe() {
    const engine = useCloudEngine();
    return <output>{engine ? `${engine.scope}/${engine.token}` : "inactive"}</output>;
  }
  try {
    writeDenSettings(settings, { persistBootstrap: false });
    const baseUrl = cloudEngineBaseUrl(readDenSettings());
    await act(async () => render(null));
    expect(container.textContent).toBe("inactive");
    expect(cloudEngineFetchFor(baseUrl)).toBeNull();
    await act(async () => { publishVerifiedDenIdentity(first); render(first); });
    expect(container.textContent).toBe("cloud:org-a/token-a");
    const stale = cloudEngineFetchFor(baseUrl);
    if (!stale) throw new Error("Expected a verified engine registration");

    await act(async () => writeDenSettings({ ...settings, authToken: "token-b" }, { persistBootstrap: false }));
    expect(container.textContent).toBe("inactive");
    expect(cloudEngineFetchFor(baseUrl)).toBeNull();
    await expect(stale(`${baseUrl}/api/event`)).rejects.toThrow("no longer active");
    await act(async () => { publishVerifiedDenIdentity(null); publishVerifiedDenIdentity(first); });
    expect(container.textContent).toBe("cloud:org-a/token-b");
    expect(cloudEngineFetchFor(baseUrl)).not.toBe(stale);

    await act(async () => {
      writeDenSettings({ ...settings, authToken: "token-b", activeOrgId: "org-b" }, { persistBootstrap: false });
      publishVerifiedDenIdentity(null);
      render(null);
    });
    expect(container.textContent).toBe("inactive");
    expect(cloudEngineFetchFor(baseUrl)).toBeNull();
    await act(async () => { publishVerifiedDenIdentity(second); render(second); });
    expect(container.textContent).toBe("cloud:org-b/token-b");

    await act(async () => render(second, false));
    expect(container.textContent).toBe("inactive");
    expect(cloudEngineFetchFor(baseUrl)).toBeNull();
    await act(async () => render(second));
    expect(container.textContent).toBe("cloud:org-b/token-b");
    await act(async () => { clearDenSession(); publishVerifiedDenIdentity(null); render(null); });
    expect(container.textContent).toBe("inactive");
    expect(cloudEngineFetchFor(baseUrl)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    clearDenSession({ includeBaseUrls: true });
    publishVerifiedDenIdentity(null);
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
    if (ownsDom) await GlobalRegistrator.unregister();
  }
});
