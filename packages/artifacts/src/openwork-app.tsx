"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useArtifactHost, type OpenedOpenWorkApp } from "./adapter";
import { uiText } from "./ui-text";

const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const toolCallSchema = z.object({ name: z.string().min(1).max(200), arguments: z.record(z.string(), z.unknown()).optional() });
const linkSchema = z.object({ url: z.string() });

export type AppRequest = z.infer<typeof requestSchema>;

/** Answers MCP Apps JSON-RPC requests from an opaque-origin OpenWork App iframe. */
export async function answerAppRequest(
  request: AppRequest,
  host: {
    opened: unknown;
    callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
    openLink(url: string): void;
    hostName?: string;
    theme?: "light" | "dark";
  },
  send: { reply(result: unknown): void; refuse(message: string): void; notify(method: string, params: unknown): void },
) {
  const hostName = host.hostName ?? "OpenWork";
  switch (request.method) {
    case "ui/initialize":
      return send.reply({
        protocolVersion: typeof request.params?.protocolVersion === "string" ? request.params.protocolVersion : "2026-01-26",
        hostInfo: { name: hostName, version: "1.0.0" },
        hostCapabilities: { serverTools: {}, openLinks: {}, logging: {} },
        hostContext: {
          theme: host.theme ?? "light",
          displayMode: "fullscreen",
          availableDisplayModes: ["fullscreen"],
          platform: "web",
          locale: typeof navigator !== "undefined" ? navigator.language : "en-US",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      });
    case "ui/notifications/initialized":
      send.notify("ui/notifications/tool-input", { arguments: { input: {} } });
      return send.notify("ui/notifications/tool-result", host.opened);
    case "tools/call": {
      const call = toolCallSchema.safeParse(request.params);
      if (!call.success) return send.refuse("That request is not valid.");
      try {
        return send.reply(await host.callTool(call.data.name, call.data.arguments ?? {}));
      } catch (error) {
        return send.refuse(error instanceof Error ? error.message : "That didn't work. Try again.");
      }
    }
    case "ui/open-link": {
      const link = linkSchema.safeParse(request.params);
      const url = link.success && URL.canParse(link.data.url) ? new URL(link.data.url) : null;
      if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return send.refuse("Only web links can be opened.");
      host.openLink(url.href);
      return send.reply({});
    }
    case "ping":
      return send.reply({});
    default:
      if (request.id !== undefined) send.refuse(`${hostName} does not support that request.`);
  }
}

/** Runs an interactive OpenWork App inside a sandboxed opaque-origin iframe bridged via MCP Apps JSON-RPC. */
export function OpenWorkApp({ appId, title }: { appId: string; title: string }) {
  const host = useArtifactHost();
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<OpenedOpenWorkApp | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setOpened(null);
    setFailed(false);
    host.openApp(appId, { signal: controller.signal }).then(
      (value) => { if (!cancelled) setOpened(value); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [appId, attempt, host]);

  const onMessage = useCallback((event: MessageEvent) => {
    const target = frame.current?.contentWindow;
    if (!opened || !target || event.source !== target) return;
    const request = requestSchema.safeParse(event.data);
    if (!request.success) return;
    const post = (message: Record<string, unknown>) => target.postMessage({ jsonrpc: "2.0", ...message }, "*");
    void answerAppRequest(
      request.data,
      {
        opened: opened.result,
        callTool: (name, args) => host.callAppTool(appId, name, args),
        openLink: (url) => { window.open(url, "_blank", "noopener,noreferrer"); },
        hostName: host.hostName,
        theme: host.theme,
      },
      {
        reply: (result) => post({ id: request.data.id, result }),
        refuse: (message) => post({ id: request.data.id, error: { code: -32000, message } }),
        notify: (method, params) => post({ method, params }),
      },
    );
  }, [appId, host, opened]);

  useEffect(() => {
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onMessage]);

  if (failed) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center"
        data-artifact-app-failed=""
        {...(host.workbotCompat ? { "data-workbot-app-failed": "" } : {})}
      >
        <p className="text-[13px] leading-5 text-[var(--oa-muted)]">{uiText("This artifact couldn't open. It may have been removed, or not shared with you.")}</p>
        <button
          type="button"
          onClick={() => setAttempt((current) => current + 1)}
          className="rounded-full bg-[var(--oa-ink)] px-4 py-2 text-[13px] font-medium text-[var(--oa-on-ink)] focus-visible:outline-none focus-visible:shadow-[var(--oa-focus)]"
        >
          {uiText("Try again")}
        </button>
      </div>
    );
  }
  if (!opened) {
    return (
      <div
        className="flex flex-col gap-3 p-6"
        aria-busy="true"
        data-artifact-app-loading=""
        {...(host.workbotCompat ? { "data-workbot-app-loading": "" } : {})}
      >
        <span className="aspect-video w-full rounded-xl bg-[var(--oa-chip)]" />
        <span className="h-3 w-2/3 rounded bg-[var(--oa-chip)]" />
      </div>
    );
  }
  return (
    <iframe
      ref={frame}
      srcDoc={opened.html}
      sandbox="allow-scripts allow-forms"
      title={title}
      className="block min-h-0 w-full flex-1 border-0 bg-white"
      data-artifact-app-frame=""
      {...(host.workbotCompat ? { "data-workbot-app-frame": "" } : {})}
    />
  );
}
