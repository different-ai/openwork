import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { initializeDenBootstrapConfig, readDenBootstrapConfig, readDenSettings, setDenBootstrapConfig, writeDenSettings } from "../src/app/lib/den";
import { beginDenEnrollment, commitDenEnrollment } from "../src/app/lib/den-handoff";

const previousBaseUrl = "https://previous.example.test";
const baseUrl = "https://destination.example.test";
const destination = { baseUrl, apiBaseUrl: baseUrl };
const previousActivation = { activatedAt: "2026-01-01T00:00:00.000Z", denBaseUrl: previousBaseUrl };
const requestedActivation = { activatedAt: "2026-02-01T00:00:00.000Z", denBaseUrl: baseUrl };
const previousBootstrap = {
  baseUrl: previousBaseUrl,
  apiBaseUrl: previousBaseUrl,
  requireSignin: true,
  enterpriseActivation: previousActivation,
};

beforeEach(async () => {
  GlobalRegistrator.register({ url: "http://localhost:5173/" });
  await initializeDenBootstrapConfig();
  await setDenBootstrapConfig(previousBootstrap);
  writeDenSettings({ baseUrl: previousBaseUrl, apiBaseUrl: previousBaseUrl, authToken: "previous-session" }, { persistBootstrap: false });
});

afterEach(async () => {
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
  await GlobalRegistrator.unregister();
});

function installDesktopSetter(setter: (next: typeof previousBootstrap) => typeof previousBootstrap) {
  const save = mock(async (next: typeof previousBootstrap) => setter(next));
  Reflect.set(window, "__OPENWORK_ELECTRON__", {
    async invokeDesktop(command: string, next: typeof previousBootstrap) {
      if (command === "__fetch") return { status: 404, body: "" };
      expect(command).toBe("setDesktopBootstrapConfig");
      return save(next);
    },
  });
  return save;
}

function enroll() {
  return commitDenEnrollment({
    attempt: beginDenEnrollment(),
    destination,
    storedSettings: readDenSettings(),
    exchange: { token: "new-session", user: null, organization: null, connectEnabled: null },
    options: { ...destination, desktopInitiated: false, bootstrap: { enterpriseActivation: requestedActivation } },
  });
}

test("restores the previous bootstrap when the persisted activation belongs to another origin", async () => {
  const save = installDesktopSetter((next) => next.baseUrl === baseUrl
    ? { ...next, enterpriseActivation: previousActivation }
    : next);

  expect(await enroll()).toEqual({
    ok: false,
    error: "Unable to activate OpenWork Enterprise for this organization.",
    grantConsumed: true,
    stale: false,
  });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining(previousBootstrap));
  expect(readDenBootstrapConfig()).toMatchObject(previousBootstrap);
  expect(readDenSettings().authToken).toBe("previous-session");
});

test("commits a session when the persisted activation matches the destination origin", async () => {
  const enterpriseActivation = { ...requestedActivation, denBaseUrl: `${baseUrl}/organization` };
  const save = installDesktopSetter((next) => ({ ...next, enterpriseActivation }));

  expect(await enroll()).toMatchObject({ ok: true, baseUrl });
  expect(save).toHaveBeenCalledTimes(1);
  expect(readDenBootstrapConfig()).toMatchObject({ baseUrl, enterpriseActivation });
  expect(readDenSettings().authToken).toBe("new-session");
});

test("reports a declined desktop activation as cancelled without writing settings again", async () => {
  const save = installDesktopSetter(() => {
    throw new Error("Error invoking remote method 'openwork:desktop:invoke': Error: activation_declined: Activation was cancelled.");
  });

  expect(await enroll()).toEqual({ ok: false, error: "Linking was cancelled.", grantConsumed: true, stale: false, activationErrorCode: "activation_declined" });
  expect(save).toHaveBeenCalledTimes(1);
  expect(readDenBootstrapConfig()).toMatchObject(previousBootstrap);
  expect(readDenSettings().authToken).toBe("previous-session");
});
