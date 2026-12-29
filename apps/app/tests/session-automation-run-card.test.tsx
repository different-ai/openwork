/** @jsxImportSource react */
import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AutomationRunReceipt } from "@openwork/types/automations";
import type { UIMessage } from "ai";
import { act } from "react";
import { MemoryRouter, useLocation } from "react-router";

import { readDenSettings } from "../src/app/lib/den";
import { isAutomationPrompt } from "../src/react-app/domains/automations/automation-prompt";
import { SessionAutomationRunCard } from "../src/react-app/domains/automations/session-automation-run-card";
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform";

const instructions = "Summarize the inbox.\nOnly list messages that need a reply.";
const at = 1_800_000_000_000;
const model = { providerId: "test-provider", modelId: "test-model", variant: null };
const receipt: AutomationRunReceipt = {
  automation: {
    id: "automation-inbox",
    organizationId: "org-example",
    ownerMemberId: "member-example",
    name: "Morning inbox",
    state: "active",
    currentRevisionId: "revision-inbox",
    nextDueAt: null,
    latestRunAt: at,
    needsAttentionReason: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
  },
  revision: {
    id: "revision-inbox",
    automationId: "automation-inbox",
    version: 1,
    instructions,
    schedule: { kind: "daily", hour: 9, minute: 0, timezone: "UTC" },
    model,
    maximumRuntimeMs: 60_000,
    digest: "test-revision-digest",
    createdAt: at,
  },
  run: {
    id: "run-inbox",
    automationId: "automation-inbox",
    revisionId: "revision-inbox",
    trigger: "scheduled",
    scheduledFor: at,
    idempotencyKey: "occurrence-inbox",
    status: "succeeded",
    leaseOwner: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 1,
    executionTarget: "desktop",
    executionThread: null,
    providerId: model.providerId,
    modelId: model.modelId,
    modelVariant: null,
    startedAt: at,
    finishedAt: at + 4_000,
    error: null,
    resultSummary: "Found three messages that need a reply.",
    usage: { inputTokens: null, outputTokens: null, costMicros: null },
    createdAt: at,
    updatedAt: at,
  },
  events: [],
};

function textMessage(id: string, role: UIMessage["role"], text: string): UIMessage {
  return { id, role, parts: [{ type: "text", text }] };
}

const prompt = textMessage("automation-prompt", "user", instructions);

test("recognizes the prompt the runner sent, ignoring only the edges it trims", () => {
  expect(isAutomationPrompt(prompt, receipt)).toBe(true);
  expect(isAutomationPrompt(prompt, { revision: { ...receipt.revision, instructions: ` \n${instructions}\t ` } })).toBe(true);
});

test("never claims something a person wrote", () => {
  for (const text of [` ${instructions}`, instructions.replace("\n", " "), `Scheduled run:\n${instructions}`, "How did it go?"]) {
    expect(isAutomationPrompt(textMessage("typed", "user", text), receipt)).toBe(false);
  }
  const attachment: UIMessage = { ...prompt, parts: [...prompt.parts, { type: "file", url: "file:///example.txt", mediaType: "text/plain" }] };
  expect(isAutomationPrompt(attachment, receipt)).toBe(false);
  expect(isAutomationPrompt(textMessage("reply", "assistant", instructions), receipt)).toBe(false);
  expect(isAutomationPrompt(textMessage("blank", "user", ""), { revision: { ...receipt.revision, instructions: "\n " } })).toBe(false);
});

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output aria-label="Current location">{pathname}{search}</output>;
}

function buttonNamed(container: HTMLElement, name: string) {
  return [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === name);
}

async function clickButton(container: HTMLElement, name: string) {
  const button = buttonNamed(container, name);
  if (!button) throw new Error(`Missing button: ${name}`);
  await act(async () => button.click());
}

async function withRunCard(
  value: AutomationRunReceipt,
  check: (container: HTMLElement, openedLinks: string[]) => Promise<void>,
) {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  const previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const openedLinks: string[] = [];
  const platform = { ...createDefaultPlatform(), openLink: mock((url: string) => { openedLinks.push(url); }) };
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);

  try {
    await act(async () => root.render(
      <PlatformProvider value={platform}>
        <MemoryRouter initialEntries={["/session/test"]}>
          <SessionAutomationRunCard receipt={value} />
          <LocationProbe />
        </MemoryRouter>
      </PlatformProvider>,
    ));
    await check(container, openedLinks);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
    if (ownsDom) await GlobalRegistrator.unregister();
  }
}

test("shows a done run's outcome, keeps instructions collapsed, and opens the run in Automations", async () => {
  await withRunCard(receipt, async (container, openedLinks) => {
    expect(container.textContent).toContain("Morning inbox");
    expect(container.textContent).toContain("Done");
    expect(container.textContent).toContain("Found three messages that need a reply.");
    expect(container.textContent).not.toContain(instructions);
    expect(buttonNamed(container, "Show activity")).toBeUndefined();

    await clickButton(container, "Show instructions");
    expect(container.textContent).toContain(instructions);

    await clickButton(container, "Open run");
    expect(container.querySelector("output")?.textContent).toBe("/automations?automation=automation-inbox&run=run-inbox");
    expect(openedLinks).toEqual([]);
  });
});

test("shows a failed run and its reason without offering a reconnect", async () => {
  const failed: AutomationRunReceipt = {
    ...receipt,
    run: {
      ...receipt.run,
      status: "failed",
      resultSummary: null,
      error: { code: "execution_failed", message: "The inbox lookup did not finish.", retryable: false },
    },
  };
  await withRunCard(failed, async (container) => {
    expect(container.textContent).toContain("Failed");
    expect(container.textContent).toContain("The inbox lookup did not finish.");
    expect(container.textContent).not.toContain("Reconnect");
    expect(buttonNamed(container, "Open run")).toBeDefined();
  });
});

test("shows a reconnect action and opens the affected connection with the platform link opener", async () => {
  const blocked: AutomationRunReceipt = {
    ...receipt,
    run: {
      ...receipt.run,
      status: "failed",
      resultSummary: null,
      error: { code: "connection_action_required", message: "Mail needs a fresh sign-in.", retryable: false },
    },
    events: [{
      id: "mail-warning",
      runId: receipt.run.id,
      attempt: 1,
      sequence: 1,
      type: "warning",
      payload: { code: "connection_action_required", state: "reauth_required", connectionId: "mail-example", connectionName: "Mail" },
      createdAt: at,
    }],
  };
  await withRunCard(blocked, async (container, openedLinks) => {
    expect(container.textContent).toContain("Needs you");
    expect(container.textContent).toContain("Mail needs a fresh sign-in");
    expect(container.textContent).not.toContain("mail-example");
    await clickButton(container, "Reconnect Mail");
    expect(openedLinks).toEqual([new URL("/dashboard/your-connections?connectionId=mail-example", readDenSettings().baseUrl).href]);
  });
});
