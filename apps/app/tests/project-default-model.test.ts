import { afterAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { projectModelScope, readWorkspaceDefaultModel, setWorkspaceDefaultModel, workspaceDefaultModelKey } = await import("../src/react-app/kernel/model-config");

const chats = { profileId: "member-a", runtime: "http://localhost/", workspaceId: "home" };
const small = { providerID: "example", modelID: "small" };
const large = { providerID: "example", modelID: "large" };

beforeEach(() => window.localStorage.clear());
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("each project remembers its own model without changing OpenWork Chat's or another project's", () => {
  const launch = projectModelScope(chats, "launch");
  const research = projectModelScope(chats, "research");
  expect(setWorkspaceDefaultModel(chats, small, null)).toBe(true);
  expect(setWorkspaceDefaultModel(launch, large, "high")).toBe(true);
  expect(readWorkspaceDefaultModel(launch)).toEqual({ model: large, variant: "high" });
  expect(readWorkspaceDefaultModel(chats)).toEqual({ model: small, variant: null });
  expect(readWorkspaceDefaultModel(research)).toBeNull();
  expect(readWorkspaceDefaultModel(projectModelScope({ ...chats, profileId: "member-b" }, "launch"))).toBeNull();
});

test("a chat outside a project has no project model, and saved workspace defaults keep their place", () => {
  expect(projectModelScope(chats, undefined)).toBeNull();
  expect(projectModelScope(null, "launch")).toBeNull();
  expect(workspaceDefaultModelKey(chats)).toEndWith(JSON.stringify(["member-a", "http://localhost/", "home"]));
});
