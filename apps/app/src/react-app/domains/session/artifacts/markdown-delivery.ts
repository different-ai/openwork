import type { UIMessage } from "ai";
import { Marked, Parser, TextRenderer, type Token, type Tokens } from "marked";

import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { OpenTarget } from "./open-target";

import { workspaceDocumentLinkPath as deliveryPath } from "@/components/markdown/markdown-primitive";

const markdown = new Marked();

function explicitLink(token: Token): token is Tokens.Link {
  return token.type === "link" && token.raw.startsWith("[") && typeof token.href === "string" && Array.isArray(token.tokens);
}

export function markdownDeliveryTarget(message: UIMessage): OpenTarget | null {
  const links: Tokens.Link[] = [];
  for (const part of message.parts) {
    if (part.type !== "text") continue;
    markdown.walkTokens(markdown.lexer(part.text), (token) => {
      if (explicitLink(token)) links.push(token);
    });
  }
  const [link] = links;
  if (!link || links.length !== 1) return null;
  const value = deliveryPath(link.href);
  if (!value) return null;
  const title = new Parser().parseInline(link.tokens, new TextRenderer()).trim();
  return {
    id: `file:${value}`,
    kind: "file",
    value,
    name: title || value.slice(value.lastIndexOf("/") + 1),
    preview: "markdown",
    confidence: 100,
    reason: "explicit link",
    fileScope: "workspace",
  };
}

function timeOf(message: UIMessage | undefined, field: "created" | "completed"): number {
  const metadata = message?.metadata;
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return 0;
  const opencode = metadata.opencode;
  if (!opencode || typeof opencode !== "object") return 0;
  const value: unknown = Reflect.get(opencode, field);
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function createMarkdownDeliveryTracker() {
  let phase: "unobserved" | "idle" | "running" | "settling" = "unobserved";
  let baselineId: string | undefined;
  let baselineCreated = 0;
  const recordBaseline = (messages: readonly UIMessage[]) => {
    const latestAssistant = messages.findLast((message) => message.role === "assistant");
    baselineId = latestAssistant?.id;
    baselineCreated = Math.max(baselineCreated, timeOf(latestAssistant, "created"));
  };
  return {
    start(messages: readonly UIMessage[]) {
      recordBaseline(messages);
      phase = "running";
    },
    observe(input: { observing: boolean; ready: boolean; running: boolean; blocked: boolean; messages: readonly UIMessage[] }): OpenTarget | null {
      if (!input.observing) {
        phase = "unobserved";
        baselineId = undefined;
        baselineCreated = 0;
        return null;
      }
      if (input.running) {
        if (phase !== "unobserved") phase = "running";
        return null;
      }
      if (!input.ready) return null;
      if (phase === "running" || phase === "settling") {
        phase = "settling";
        const last = input.messages.at(-1);
        const created = timeOf(last, "created");
        if (last?.role !== "assistant" || last.id === baselineId || created <= baselineCreated
          || timeOf(last, "completed") < created || !last.parts.some((part) => part.type === "text" && part.text.trim())
          || last.parts.some((part) => part.type === "text" && part.state === "streaming")) return null;
        phase = "idle";
        baselineId = last.id;
        baselineCreated = created;
        return input.blocked ? null : markdownDeliveryTarget(last);
      }
      recordBaseline(input.messages);
      phase = "idle";
      return null;
    },
  };
}

export async function resolveMarkdownDelivery(
  client: Pick<OpenworkServerClient, "resolveArtifacts">,
  workspaceId: string,
  target: OpenTarget,
): Promise<OpenTarget | null> {
  try {
    const { items } = await client.resolveArtifacts(workspaceId, [target], { search: false });
    const file = items.find((item) => item.kind === "file" && item.exists === true
      && item.fileScope === "workspace" && item.value === target.value && item.preview === "markdown");
    return file ? { ...file, name: target.name, verification: "verified-present" } : null;
  } catch {
    return null;
  }
}
