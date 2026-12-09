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

const unavailableDesktop = {
  id: "work-laptop", name: "Work laptop", kind: "desktop", provider: "openwork_desktop", host: null,
  platform: "darwin", online: false, lastActiveAt: null, lastInteractedAt: null, selectable: false,
  unavailableReason: "Work laptop is offline.", unavailableCode: "offline",
} as const;
const codedState: SessionComputerState = {
  ...state, computers: [unavailableDesktop], lockedReason: "OpenWork Sandbox is on.", lockedCode: "local_sandbox",
};

test("preserves known picker codes in a computer list response", async () => {
  mockResponse(codedState);
  const client = createOpenworkServerClient({ baseUrl });

  expect(await client.getSessionComputers("workspace")).toEqual(codedState);
});

test("keeps the reasons when a selection response has unknown picker codes", async () => {
  const response = { ...codedState, selected: false, message: "Selection is locked." };
  mockResponse({ ...response, computers: [{ ...unavailableDesktop, unavailableCode: "future_refusal" }], lockedCode: "future_lock" });
  const client = createOpenworkServerClient({ baseUrl });

  expect(await client.setSessionComputer("workspace", "session", unavailableDesktop.id)).toEqual({
    ...response, computers: [{ ...unavailableDesktop, unavailableCode: null }], lockedCode: null,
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
