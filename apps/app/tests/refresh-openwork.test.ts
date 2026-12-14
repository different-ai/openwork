import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";

import { denSettingsChangedEvent } from "../src/app/lib/den-session-events";
import { APP_ACTIONS } from "../src/react-app/kernel/app-actions";
import { refreshOpenwork } from "../src/react-app/shell/refresh-openwork";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => { if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" }); });
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("Refresh OpenWork is an action the command palette offers", () => {
  const action = APP_ACTIONS.find((entry) => entry.id === "app.refresh");
  expect(action?.label).toBe("Refresh OpenWork");
  expect(action?.keywords).toContain("refetch");
});

test("refreshing refetches every loaded query, every workspace's sessions and the organization's connections", async () => {
  const queryClient = new QueryClient();
  await queryClient.fetchQuery({ queryKey: ["agents", "list"], queryFn: () => [] as string[] });
  const reloaded: string[] = [];
  let settingsChanged = 0;
  const listener = () => { settingsChanged++; };
  window.addEventListener(denSettingsChangedEvent, listener);
  refreshOpenwork({ queryClient, workspaceIds: ["ws_1", "ws_2"], reloadWorkspaceSessions: (id) => { reloaded.push(id); } });
  window.removeEventListener(denSettingsChangedEvent, listener);
  expect(queryClient.getQueryState(["agents", "list"])?.isInvalidated).toBe(true);
  expect(reloaded).toEqual(["ws_1", "ws_2"]);
  expect(settingsChanged).toBe(1);
});
