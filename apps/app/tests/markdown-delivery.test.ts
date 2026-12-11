import { expect, test } from "bun:test";
import type { UIMessage } from "ai";

import { createMarkdownDeliveryTracker, markdownDeliveryTarget, resolveMarkdownDelivery } from "../src/react-app/domains/session/artifacts/markdown-delivery";

const delivery = "The brief is ready: [Meeting brief](reports/meeting-brief.md).";

function assistant(text: string, created = 10, completed: number | null = 11): UIMessage {
  return {
    id: `assistant-${created}`,
    role: "assistant",
    metadata: { opencode: { created, completed } },
    parts: [{ type: "text", text, state: "done" }],
  };
}

function observer() {
  const { observe } = createMarkdownDeliveryTracker();
  return (messages: UIMessage[], options: Partial<Parameters<typeof observe>[0]> = {}) => observe({
    messages,
    observing: true,
    ready: true,
    running: false,
    blocked: false,
    ...options,
  });
}

test("an explicit relative Markdown link becomes a workspace target", () => {
  expect(markdownDeliveryTarget(assistant(delivery))).toMatchObject({
    kind: "file", value: "reports/meeting-brief.md", name: "Meeting brief", preview: "markdown", fileScope: "workspace",
  });
  expect(markdownDeliveryTarget(assistant("[Meeting brief](./reports/Meeting%20brief.md)"))?.value).toBe("reports/Meeting brief.md");
  expect(markdownDeliveryTarget(assistant("[Meeting brief][1]\n\n[1]: reports/meeting-brief.md"))?.value).toBe("reports/meeting-brief.md");
});

test("unsafe, ambiguous, non-delivery, and code documentation links do not qualify", () => {
  for (const text of [
    "[Report](https://example.com/report.md)", "[Report](//example.com/report.md)", "[Report](/reports/brief.md)",
    "[Report](~/brief.md)", "[Report](C:/brief.md)", "[Report](../brief.md)", "[Report](reports/%2e%2e/brief.md)",
    "[Report](reports/%252e%252e/brief.md)", "[Report](reports%5Cbrief.md)", "[Report](reports/.brief.md)",
    "[Report](.openwork/brief.md)", "[Docs](docs/deployment.md)", "[Docs](packages/example/usage.md)", "[Docs](README.md)",
    "[Report](brief.md#part)", "[Report](brief.md?view=1)", "[Report](brief.docx)", "Please open reports/brief.md",
    "`[Report](brief.md)`", "```md\n[Report](brief.md)\n```", "![Screenshot](brief.md)",
    "[Report](brief.md) and [Reference](https://example.com)", "[One](one.md) and [Two](two.md)",
    "[Same](brief.md) and [again](brief.md)",
  ]) expect(markdownDeliveryTarget(assistant(text))).toBeNull();
});

test("only an observed live run's completed latest message offers a target, once", () => {
  const observe = observer();
  const history = assistant(delivery, 5, 6);
  const streaming = assistant(delivery, 10, null);
  const completed = assistant(delivery);
  expect(observe([history])).toBeNull();
  expect(observe([history, streaming], { running: true })).toBeNull();
  expect(observe([history, streaming])).toBeNull();
  expect(observe([history, completed])?.value).toBe("reports/meeting-brief.md");
  expect(observe([history, completed])).toBeNull();
  expect(observe([history, completed], { running: true })).toBeNull();
  expect(observe([history, completed])).toBeNull();
});

test("flag off, initially running, history, and blocked completion do not replay later", () => {
  const observe = observer();
  const completed = assistant(delivery);
  expect(observe([], { observing: false })).toBeNull();
  expect(observe([], { observing: false, running: true })).toBeNull();
  expect(observe([completed], { running: true })).toBeNull();
  expect(observe([completed])).toBeNull();
  expect(observe([completed], { running: true })).toBeNull();
  expect(observe([completed, assistant(delivery, 8, 9)])).toBeNull();
  const next = assistant(delivery, 20, 22);
  expect(observe([completed, next], { blocked: true })).toBeNull();
  expect(observe([completed, next])).toBeNull();
  expect(observe([completed, next], { observing: false })).toBeNull();
  expect(observe([completed, next])).toBeNull();
});

test("sending the first prompt arms auto-open before history is ready", () => {
  const tracker = createMarkdownDeliveryTracker();
  const context = { observing: true, blocked: false, running: false };
  expect(tracker.observe({ ...context, ready: false, messages: [] })).toBeNull();
  tracker.start([]);
  expect(tracker.observe({ ...context, ready: false, running: true, messages: [] })).toBeNull();
  const messages = [assistant(delivery)];
  expect(tracker.observe({ ...context, ready: false, messages })).toBeNull();
  expect(tracker.observe({ ...context, ready: true, messages })?.name).toBe("Meeting brief");
  expect(tracker.observe({ ...context, ready: true, messages })).toBeNull();
});

test("verification resolves only an exact, existing workspace Markdown file and preserves the friendly link title", async () => {
  const target = markdownDeliveryTarget(assistant(delivery));
  if (!target) throw new Error("Expected an eligible delivery");
  const existing = { ...target, name: "meeting-brief.md", exists: true };
  const calls: unknown[] = [];
  const result = await resolveMarkdownDelivery({ resolveArtifacts: async (...args) => {
    calls.push(args);
    return { items: [existing] };
  } }, "workspace", target);
  expect(calls).toEqual([["workspace", [target], { search: false }]]);
  expect(result).toMatchObject({ name: "Meeting brief", verification: "verified-present" });
  expect(await resolveMarkdownDelivery({ resolveArtifacts: async () => ({ items: [
    { ...existing, fileScope: "conversation" },
    { ...existing, value: "other/reports/meeting-brief.md" },
    { ...existing, exists: false },
  ] }) }, "workspace", target)).toBeNull();
  expect(await resolveMarkdownDelivery({ resolveArtifacts: async () => { throw new Error("Unavailable"); } }, "workspace", target)).toBeNull();
});
