import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { compose, createPartHost, PublicParts, type ClientExports } from "@openwork/ui/modules";
import type { ToolApproval } from "@openwork/types/den/tool-permissions";
import { createDenClient } from "../src/app/lib/den";
import type { PendingPermission } from "../src/app/types";
import { PermissionApprovalPanel } from "../src/react-app/domains/session/chat/permission-approval-modal";
import { QuestionPanel } from "../src/react-app/domains/session/modals/question-modal";
import { RunApprovalSlot } from "../src/react-app/domains/tool-approvals/run-approval-slot";
import type { ToolApprovalsScope } from "../src/react-app/domains/tool-approvals/tool-approvals-stack";
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

function plan(ui: ClientExports) {
  const app = { id: "office", name: "Office", version: "1" };
  return compose({
    ...app,
    sources: [{ ...app, entry: "ui.tsx", digest: "fixture", files: [], permissions: [], features: { prompt: { ui } } }],
  }, { app, workspaceId: "demo", recording: false });
}

async function mount(view: ReactNode) {
  const element = document.body.appendChild(document.createElement("div"));
  const root = (await import("react-dom/client")).createRoot(element);
  const host = createPartHost();
  const environment = { host };
  const draw = async (children: ReactNode) => {
    await act(async () => root.render(<PublicParts environment={environment}>{children}</PublicParts>));
  };
  const apply = async (ui: ClientExports = {}) => {
    const { parts, report } = plan(ui);
    expect(report.features.some(item => item.error)).toBe(false);
    await act(async () => host.commit(parts));
    const inspection = [...parts.values()].map(part => inspectPresentation(part.node, host));
    expect(JSON.stringify([inspection, report])).not.toContain("private-");
  };
  const button = (name: string) => {
    const match = [...element.querySelectorAll("button")].find(item => item.textContent?.trim() === name);
    if (!match) throw new Error("Missing " + name);
    return match;
  };
  const close = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  await draw(view);
  return { element, host, draw, apply, button, close };
}

const questions = ["", "private-heading"].map((header, index) => ({
  header, question: "private-question-" + index, multiple: true,
  options: [{ label: "private-option-" + index, description: "" }],
}));

for (const variant of ["thread", "composer"] as const) {
  test(variant + " question edits preserve private headings, answers, focus, and disabled navigation", async () => {
    const reply = mock((_answers: string[][]) => {});
    const seen: object[] = [];
    const panel = (busy: boolean) => <QuestionPanel variant={variant} questions={questions} busy={busy} onReply={reply} />;
    const { element, host, apply, button, draw, close } = await mount(panel(false));
    try {
      const ui: ClientExports = { session: { question: {
        fallbackHeading: { label: "Choose an option" },
        customAnswerHelp: { label: "Another answer" },
        progress: { render: ({ current, total }) => <span>{current}/{total}</span> },
        back: { label: "Previous", icon: () => <i data-arrow="" />,
          after: [{ id: "info", render: props => { seen.push(props); return null; } }] },
      } } };
      await apply(ui);
      expect(element.textContent).toContain("1/2");
      if (variant === "composer") {
        expect(element.textContent).toContain("Choose an option");
        expect(element.textContent).toContain("Another answer");
      }
      expect(button("Next").disabled).toBe(true);
      await act(async () => button("private-option-0").click());
      await act(async () => button("Next").click());
      expect(element.textContent).toContain("2/2");
      expect(element.textContent).not.toContain("Choose an option");
      if (variant === "composer") expect(element.textContent).toContain("private-heading");
      else expect(element.querySelector("section")?.getAttribute("aria-label")).toBe("private-heading");
      await act(async () => button("private-option-1").click());
      await draw(panel(true));
      const back = button("Previous");
      expect(back.disabled).toBe(true);
      expect(back.querySelector("[data-arrow]")).toBeTruthy();
      expect(host.samples("session.question.back", 1)[0]?.disabled).toBe(true);
      expect(Object.keys(seen.at(-1) ?? {}).sort()).toEqual(["Icon", "disabled", "label"]);
      expect(JSON.stringify(seen)).not.toContain("private-");
      await act(async () => back.click());
      expect(element.textContent).toContain("2/2");
      await draw(panel(false));
      back.focus();
      await apply();
      expect(document.activeElement).toBe(back);
      expect(button("Back")).toBe(back);
      expect(element.textContent).toContain("Question 2 of 2");
      await act(async () => back.click());
      await act(async () => button("Next").click());
      expect(reply).not.toHaveBeenCalled();
      await act(async () => button(variant === "thread" ? "Send" : "Submit").click());
      expect(reply.mock.calls).toEqual([[[["private-option-0"], ["private-option-1"]]]]);
    } finally { await close(); }
  });
}

test("a question disclosure icon edit leaves the trigger, chord hint and state under host control", async () => {
  const { element, apply, close } = await mount(<QuestionPanel questions={questions} busy={false} collapsible onReply={() => {}} />);
  try {
    const toggle = element.querySelector<HTMLButtonElement>("[data-question-collapse-toggle]");
    if (!toggle) throw new Error("Missing disclosure");
    const label = toggle.textContent;
    await apply({ session: { question: { disclosure: { icon: () => <i data-toggle="" /> } } } });
    expect(toggle.querySelector("[data-toggle]")).toBeTruthy();
    expect(toggle.textContent).toBe(label);
    await act(async () => toggle.click());
    await apply();
    expect(element.querySelector("[data-question-collapse-toggle]")).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Show question");
    await act(async () => toggle.click());
    expect(toggle.textContent).toBe(label);
  } finally { await close(); }
});

test("busy or unverifiable requests keep host denial, warning and scope independent of presentation", async () => {
  const reply = mock((_id: string, _reply: string) => {});
  const request: PendingPermission = { id: "private-request", sessionID: "private-session", permission: "read",
    patterns: ["private-file"], always: ["private-file"], metadata: {}, protocol: "v2", receivedAt: 1 };
  const { element, apply, button, draw, close } = await mount(<PermissionApprovalPanel permission={request} busy respondPermission={reply} />);
  try {
    const before = element.innerHTML;
    await apply({ session: { question: { fallbackHeading: { label: "Custom question" } } } });
    expect(element.innerHTML).toBe(before);
    for (const label of ["Allow once", "Allow for session", "Deny"]) {
      expect(button(label).disabled).toBe(true);
      await act(async () => button(label).click());
    }
    expect(reply).not.toHaveBeenCalled();
    await draw(<PermissionApprovalPanel permission={{ ...request, permission: "openwork.cloud.connector" }}
      permissionScope="once" respondPermission={reply} />);
    expect(element.textContent).toContain("Connector action could not be verified");
    expect(element.textContent).toContain("The full action isn’t available.");
    expect(element.textContent).not.toContain("Allow");
    await act(async () => button("Deny").click());
    expect(reply.mock.calls).toEqual([["private-request", "reject"]]);
  } finally { await close(); }
});

test("untyped sources cannot add a permission action or take ownership of preserved navigation", () => {
  const action = mock(() => {});
  for (const extension of [{ action }, { render: action }, { visible: false }, { wrap: action }]) {
    const edit = { label: "Edited", ...extension };
    for (const ui of [
      { session: { question: { back: edit } } },
      { automations: { detail: { approval: { openRun: edit } } } },
      { session: { question: { progress: {} }, permission: { allow: edit } } },
    ]) {
      const resolved = plan(ui);
      expect(resolved.report.features.some(feature => feature.error)).toBe(true);
      expect(resolved.parts.size).toBe(0);
    }
  }
  expect(action).not.toHaveBeenCalled();
});

for (const decision of ["deny", "allow_once"] as const) {
  test("only a started run exposes its presentation after " + decision, async () => {
    const request: ToolApproval = {
      id: "private-request", context: { kind: "automation", id: "private-task", label: "private-name" },
      runId: "private-run", connectionId: "private-id", connectionName: "private-service",
      toolName: "private-tool", toolTitle: "private-action", status: "pending", createdAt: new Date(1).toISOString(),
    };
    const baseUrl = "https://example.invalid";
    const pending = Promise.withResolvers<void>();
    const choices: string[] = [];
    const restarted: string[] = [];
    const scope: ToolApprovalsScope = {
      denBaseUrl: baseUrl, organizationId: "private-org", principal: "private-member",
      client: {
        ...createDenClient({ baseUrl }),
        async decideToolApproval(_org, id, input) {
          choices.push(id + "/" + input.decision);
          await pending.promise;
          return { ...request, status: input.decision === "deny" ? "denied" : "allowed_once" };
        },
        async runAutomationNow(_org, automationId) {
          restarted.push(automationId);
          return {
            id: "private-started", automationId, revisionId: "private-revision", trigger: "manual", scheduledFor: null,
            idempotencyKey: "private-key", status: "running", leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null,
            attemptCount: 1, executionTarget: "desktop", executionThread: null, providerId: "private-provider",
            modelId: "private-model", modelVariant: null, startedAt: 1, finishedAt: null, error: null, resultSummary: null,
            usage: { inputTokens: null, outputTokens: null, costMicros: null }, createdAt: 1, updatedAt: 1,
          };
        },
      },
    };
    const client = new QueryClient();
    const open = mock((_id: string) => {});
    const seen: object[] = [];
    const path = "automations.detail.approval.openRun";
    const { element, apply, host, button, close } = await mount(
      <QueryClientProvider client={client}>
        <RunApprovalSlot scope={scope} items={[request]} placement={{ runId: "private-run", executionTarget: "desktop" }}
          automationId="private-task" claimRestart={(_scope, _request, choice) => ({ start: choice === "allow_once", waiting: false })}
          onOpenRun={open} />
      </QueryClientProvider>,
    );
    try {
      const before = element.innerHTML;
      await apply({ automations: { detail: { approval: { openRun: {
        label: "View this run", after: [{ id: "note", render: props => { seen.push(props); return null; } }],
      } } } } });
      expect(element.innerHTML).toBe(before);
      const buttons = [...element.querySelectorAll<HTMLButtonElement>("[data-tool-approval-decision]")];
      expect(buttons.map(item => item.dataset.toolApprovalDecision)).toEqual(["deny", "allow_once"]);
      const choice = buttons.find(item => item.dataset.toolApprovalDecision === decision);
      if (!choice) throw new Error("Missing decision");
      await act(async () => { choice.click(); await Bun.sleep(10); });
      expect(buttons.every(item => item.disabled)).toBe(true);
      expect(host.count(path)).toBe(0);
      await act(async () => { for (const item of buttons) item.click(); pending.resolve(); await Bun.sleep(10); });
      expect(choices).toEqual(["private-request/" + decision]);
      expect(open).not.toHaveBeenCalled();
      if (decision === "deny") {
        expect(restarted).toEqual([]);
        expect(element.querySelector("[role=status]")?.textContent).toBe("Denied.");
        expect(host.count(path)).toBe(0);
        expect(seen).toEqual([]);
        return;
      }
      expect(restarted).toEqual(["private-task"]);
      expect(seen.at(-1)).toEqual({ label: "View this run" });
      const part = host.read(path);
      if (!part) throw new Error("Missing run navigation");
      const inspection = inspectPresentation(part.node, host);
      expect(inspection.mounted).toBe(true);
      expect(JSON.stringify(inspection)).not.toContain("private-");
      const link = button("View this run");
      await act(async () => link.click());
      expect(open.mock.calls).toEqual([["private-started"]]);
      await apply();
      expect(button("Open it")).toBe(link);
    } finally {
      pending.resolve();
      await close();
      client.clear();
    }
  });
}
