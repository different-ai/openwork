import { useCallback, useEffect, useSyncExternalStore, type RefObject } from "react";
import { z } from "zod";
import { isDenSessionSnapshotCurrent, readDenSettings } from "../../../app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "../../../app/lib/den-session-events";
import { readOrgSelectionPending } from "../../../app/lib/den-sign-in-intent";
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "../../kernel/den-auth-context";
import type { OpenworkAffordanceRequest } from "@openwork/types/openwork-affordance";
import {
  createOpenworkServerClient,
  isLoopbackOpenworkServerUrl,
  type OpenworkUiControlRegistration,
  type OpenworkUiControlRequest,
} from "../../../app/lib/openwork-server";
import { resolveOpenworkConnection, type ResolvedOpenworkConnection } from "../openwork-connection";
import type { OpenworkControlAPI } from "./control-provider";

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function hasAffordanceId(input: unknown): input is OpenworkAffordanceRequest {
  return input !== null
    && typeof input === "object"
    && "id" in input
    && typeof input.id === "string"
    && input.id.trim().length > 0;
}

function moduleAction(id: string) {
  return id.startsWith("modules.") || id.startsWith("module.");
}

async function handleRequest(item: OpenworkUiControlRequest, api: OpenworkControlAPI): Promise<unknown> {
  if (item.kind === "context") return { ok: true, context: api.context() };
  if (!hasAffordanceId(item.input)) {
    return { ok: false, error: "Missing OpenWork affordance id." };
  }
  if (item.kind === "query") return api.query(item.input);
  return api.command(item.input);
}

export function useUiControlMailbox(apiRef: RefObject<OpenworkControlAPI | null>): void {
  useEffect(() => {
    if (import.meta.env.MODE === "test") return;

    let mounted = true;
    const controller = new AbortController();

    async function poll(): Promise<void> {
      while (mounted) {
        try {
          const connection = await resolveOpenworkConnection();
          if (!mounted) return;
          if (!connection.normalizedBaseUrl || !connection.resolvedToken) {
            await wait(3_000);
            continue;
          }
          const client = createOpenworkServerClient({
            baseUrl: connection.normalizedBaseUrl,
            token: connection.resolvedToken,
            hostToken: connection.resolvedHostToken,
          });
          const { items } = await client.listUiControlPending({ wait: true, signal: controller.signal });
          if (!mounted) return;
          for (const item of items) {
            let result: unknown;
            try {
              if (hasAffordanceId(item.input) && moduleAction(item.input.id)) throw new Error("Use a registered OpenWork surface.");
              const api = apiRef.current;
              if (!api) throw new Error("OpenWork control surface is not available yet.");
              result = await handleRequest(item, api);
            } catch (error) {
              result = { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
            await client.replyUiControl(item.id, result);
          }
        } catch {
          if (mounted) await wait(2_000);
        }
      }
    }

    void poll();
    return () => {
      mounted = false;
      controller.abort();
    };
  }, [apiRef]);
}

const managedScope = z.tuple([z.unknown(), z.unknown(), z.string(), z.string(), z.string()]);
const empty = () => null;
type SurfaceClient = Pick<ReturnType<typeof createOpenworkServerClient>,
  "registerUiControlSurface" | "closeUiControlSurface" | "listUiControlPending" | "replyUiControl">;

function moduleAccount(scope: string) {
  const identity = getVerifiedDenIdentity();
  const settings = readDenSettings();
  const current = () => identity === getVerifiedDenIdentity() && isDenSessionSnapshotCurrent(settings) && !readOrgSelectionPending().pending;
  if (scope === "local") return !identity && !settings.authToken ? { scope: "local" as const, current } : null;
  const [, , organizationId, userId] = managedScope.parse(JSON.parse(scope));
  if (!settings.authToken || !settings.apiBaseUrl || !identity || identity.principalId !== userId
    || identity.organizationId !== organizationId || settings.activeOrgId !== organizationId) return null;
  return { scope: { organizationId, userId, denOrigin: new URL(settings.apiBaseUrl).origin }, current };
}

function moduleToken(connection: ResolvedOpenworkConnection) {
  return connection.hostInfo?.clientToken?.trim() || connection.resolvedToken;
}

export function sameUiControlConnection(left: ResolvedOpenworkConnection, right: ResolvedOpenworkConnection) {
  return left.source === right.source && left.normalizedBaseUrl === right.normalizedBaseUrl
    && left.resolvedToken === right.resolvedToken && left.resolvedHostToken === right.resolvedHostToken
    && moduleToken(left) === moduleToken(right);
}

export async function serveModuleUiSurface(client: SurfaceClient, registration: OpenworkUiControlRegistration,
  signal: AbortSignal, current: () => Promise<boolean>, control: () => Pick<OpenworkControlAPI, "query" | "command"> | undefined) {
  const surface = await client.registerUiControlSurface(registration, signal);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void client.closeUiControlSurface(surface).catch(() => undefined);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    while (!signal.aborted && await current()) {
      const { items } = await client.listUiControlPending({ wait: true, signal, surface });
      for (const item of items) {
        if (!await current() || signal.aborted) return;
        const api = control();
        if (!api || (item.kind !== "query" && item.kind !== "command") || !hasAffordanceId(item.input) || !moduleAction(item.input.id)) return;
        const failed = { ok: false, id: item.input.id, code: "failed", error: "OpenWork could not complete this module action." };
        const answer = await api[item.kind](item.input).catch(() => null);
        const result = answer?.ok && answer.id === item.input.id ? answer : failed;
        if (!await current() || signal.aborted) return;
        await client.replyUiControl(item.id, result, { surface, signal });
      }
    }
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

async function pollModuleSurface(scope: string, workspaceId: string, lifetime: AbortSignal, granted: () => boolean) {
  while (!lifetime.aborted) {
    try {
      const connection = await resolveOpenworkConnection();
      const account = moduleAccount(scope);
      const baseUrl = connection.normalizedBaseUrl;
      const token = moduleToken(connection);
      if (lifetime.aborted || !granted()) return;
      if (!baseUrl || !token || !account?.current()
        || (!isLoopbackOpenworkServerUrl(baseUrl) && new URL(baseUrl).origin !== window.location.origin)) {
        await wait(2_000);
        continue;
      }
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime, controller.signal]);
      const current = async () => {
        const next = await resolveOpenworkConnection();
        return sameUiControlConnection(connection, next) && !signal.aborted && account.current() && granted();
      };
      const changed = (event?: Event) => {
        if (!account.current() || !granted()) controller.abort();
        else if (event?.type === "openwork-server-settings-changed"
          || (event instanceof StorageEvent && (!event.key || event.key.startsWith("openwork.server.")))) {
          void current().then(valid => { if (!valid) controller.abort(); }, () => controller.abort());
        }
      };
      const unsubscribe = subscribeVerifiedDenIdentity(changed);
      const events = [denSettingsChangedEvent, denSessionUpdatedEvent, "openwork-server-settings-changed", "storage"];
      for (const event of events) window.addEventListener(event, changed);
      try {
        const client = createOpenworkServerClient({ baseUrl, token });
        await serveModuleUiSurface(client, { workspaceId, scope: account.scope }, signal, current, () => window.__openworkControl);
      } finally {
        unsubscribe();
        for (const event of events) window.removeEventListener(event, changed);
      }
    } catch {
      if (!lifetime.aborted) await wait(2_000);
    }
  }
}

export function useModuleUiControlSurface(scope: string | null, workspace: string | null | undefined, visit: string, granted: () => boolean) {
  const subscribe = useCallback(() => {
    if (!scope || !workspace || import.meta.env.MODE === "test") return () => undefined;
    let lifetime = new AbortController();
    const hide = () => lifetime.abort();
    const show = () => {
      if (!lifetime.signal.aborted) return;
      lifetime = new AbortController();
      void pollModuleSurface(scope, workspace, lifetime.signal, granted);
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    void pollModuleSurface(scope, workspace, lifetime.signal, granted);
    return () => {
      hide();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [scope, workspace, visit, granted]);
  useSyncExternalStore(subscribe, empty, empty);
}
