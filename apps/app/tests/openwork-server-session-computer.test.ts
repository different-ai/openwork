import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { SessionComputerSelectResponse, SessionComputerState } from "@openwork/types/computer-picker";
import { ZodError } from "zod";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";

const baseUrl = "http://127.0.0.1:8787";
const state: SessionComputerState = {
  status: "enabled",
  computers: [],
  selectedId: null,
  lockedReason: null,
};

function mockResponse(body: unknown) {
  const requests: Request[] = [];
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    requests.push(new Request(input, init));
    return Response.json(body);
  });
  return requests;
}

afterEach(() => mock.restore());

test("lists computers with encoded workspace and optional session IDs", async () => {
  const requests = mockResponse(state);
  const client = createOpenworkServerClient({ baseUrl });

  expect(await client.getSessionComputers("work/space")).toEqual(state);
  expect(await client.getSessionComputers("work/space", null)).toEqual(state);
  expect(await client.getSessionComputers("work/space", "session/1 ?&")).toEqual(state);

  expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `GET ${baseUrl}/workspace/work%2Fspace/computers`,
    `GET ${baseUrl}/workspace/work%2Fspace/computers`,
    `GET ${baseUrl}/workspace/work%2Fspace/computers?sessionId=session%2F1%20%3F%26`,
  ]);
});

test("selects a session computer with an authenticated JSON PUT", async () => {
  const response: SessionComputerSelectResponse = {
    ...state,
    selectedId: "computer/1",
    selected: true,
    message: "This chat now runs on Studio Mac.",
  };
  const requests = mockResponse(response);
  const client = createOpenworkServerClient({ baseUrl, token: "fixture-client", hostToken: "fixture-host" });

  expect(await client.setSessionComputer("work/space", "session/1 ?&", "computer/1")).toEqual(response);

  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request.url).toBe(`${baseUrl}/workspace/work%2Fspace/session/session%2F1%20%3F%26/computer`);
  expect(request.method).toBe("PUT");
  expect(request.headers.get("content-type")).toBe("application/json");
  expect(request.headers.get("authorization")).toBe("Bearer fixture-client");
  expect(request.headers.get("x-openwork-host-token")).toBe("fixture-host");
  expect(await request.json()).toEqual({ computerId: "computer/1" });
});

const vmNeedingAccess = {
  id: "lab-vm", name: "Lab VM", kind: "cloud_sandbox", provider: "daytona", host: null,
  platform: "linux", online: false, lastActiveAt: null, lastInteractedAt: null, selectable: false,
  unavailableReason: "Lab VM needs approval for whole-computer access.", unavailableCode: "computer_not_allowed", canAllowAccess: true,
} as const;
const lockedState: SessionComputerState = {
  ...state, computers: [vmNeedingAccess], lockedReason: "Your organization requires OpenWork Sandbox.",
  lockedCode: "local_sandbox_required", sandboxMode: "only",
};

test("preserves the sandbox mode, lock code, and access action in computer list and selection responses", async () => {
  const response = { ...lockedState, selected: false, message: "Selection is locked." };
  mockResponse(response);
  const client = createOpenworkServerClient({ baseUrl });

  expect(await client.getSessionComputers("workspace")).toEqual(lockedState);
  expect(await client.setSessionComputer("workspace", "session", vmNeedingAccess.id)).toEqual(response);
});

test("keeps the reasons when a selection response has unknown picker values", async () => {
  const response = { ...lockedState, selected: false, message: "Selection is locked." };
  mockResponse({
    ...response,
    computers: [{ ...vmNeedingAccess, unavailableCode: "future_refusal", canAllowAccess: "true" }],
    lockedCode: "future_lock", sandboxMode: "future_mode",
  });
  const client = createOpenworkServerClient({ baseUrl });

  expect(await client.setSessionComputer("workspace", "session", vmNeedingAccess.id)).toEqual({
    ...response,
    computers: [{ ...vmNeedingAccess, unavailableCode: null, canAllowAccess: false }],
    lockedCode: null, sandboxMode: null,
  });
});

test("rejects a malformed computer list response", async () => {
  mockResponse({ ...state, computers: [{ id: "computer/1" }] });
  const client = createOpenworkServerClient({ baseUrl });

  await expect(client.getSessionComputers("workspace")).rejects.toThrow(ZodError);
});

test("rejects a selection response missing the selection result", async () => {
  mockResponse(state);
  const client = createOpenworkServerClient({ baseUrl });

  await expect(client.setSessionComputer("workspace", "session", "computer/1")).rejects.toThrow(ZodError);
});
