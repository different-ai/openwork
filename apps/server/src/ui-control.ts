import { openworkAffordanceResultSchema } from "@openwork/types/openwork-affordance";
import { z } from "zod";
import type { CorrectionScope } from "./module-speech.js";
import type { UiControlKind, UiControlRequest } from "./types.js";
import { shortId } from "./utils.js";

const WINDOW_CONNECTED_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 5_000;
const MODULE_REQUEST_TIMEOUT_MS = 55_000;
const PENDING_WAIT_TIMEOUT_MS = 10_000;
const MAX_SURFACES_PER_SESSION = 32;
const inspected = z.object({
  tree: z.object({ id: z.literal("app") }), revision: z.string(), state: z.object({ workspaceId: z.string() }),
});

export type UiSurfaceTarget = { surfaceId: string; epoch: string };
export type UiSurfaceLease = UiSurfaceTarget & { lease: string };
export type UiSurfaceRegistration = { workspaceId: string; scope: CorrectionScope };
export type UiSurfaceSession = {
  owner: string;
  generation: number;
  current: (workspaceId: string) => boolean;
  authorize: (scope: CorrectionScope) => Promise<boolean>;
};

type Surface = UiSurfaceRegistration & UiSurfaceLease & {
  owner: string;
  generation: number;
  expiresAt: number;
};

type SurfaceAccess = { session: UiSurfaceSession; surface: UiSurfaceLease };
interface PendingUiControlRequest {
  request: UiControlRequest;
  surface?: Surface;
  implicit: boolean;
  delivered: boolean;
  finish: (result: unknown) => void;
}

function unavailable() {
  return { ok: false, code: "ui_surface_unavailable", error: "The OpenWork surface is unavailable. Check the active window and inspect again." };
}

function ambiguous() {
  return { ok: false, code: "ui_surface_ambiguous", error: "Multiple OpenWork windows are available. Choose a surface and try again." };
}

export function isModuleUiRequest(input: unknown): input is { id: string } {
  return !!input && typeof input === "object" && "id" in input && typeof input.id === "string" &&
    (input.id.startsWith("modules.") || input.id.startsWith("module."));
}

function commandTimeout({ kind, input }: UiControlRequest) {
  return kind === "command" && isModuleUiRequest(input) && input.id.startsWith("module.")
    ? MODULE_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
}

function publicTarget({ surfaceId, epoch, workspaceId }: Surface) {
  return { surfaceId, epoch, workspaceId };
}

export class UiControlMailbox {
  private requests = new Map<string, PendingUiControlRequest>();
  private waiters = new Map<Surface | undefined, Set<() => void>>();
  private surfaces = new Map<string, Surface>();
  private lastPollAt = 0;

  private retire(surface: Surface) {
    if (!this.surfaces.delete(surface.surfaceId)) return;
    for (const pending of this.requests.values()) {
      if (pending.surface === surface) pending.finish(unavailable());
    }
    this.wake(surface);
  }

  private owned(session: UiSurfaceSession) {
    const surfaces: Surface[] = [];
    for (const surface of this.surfaces.values()) {
      if (surface.expiresAt <= Date.now() || surface.generation < session.generation) this.retire(surface);
      else if (surface.owner === session.owner && surface.generation === session.generation && session.current(surface.workspaceId)) surfaces.push(surface);
    }
    return surfaces;
  }

  private authenticated({ session, surface }: SurfaceAccess) {
    return this.owned(session).find(item => item.surfaceId === surface.surfaceId && item.epoch === surface.epoch && item.lease === surface.lease);
  }

  async register(session: UiSurfaceSession, registration: UiSurfaceRegistration): Promise<UiSurfaceLease | null> {
    if (!session.current(registration.workspaceId) || !await session.authorize(registration.scope)
      || !session.current(registration.workspaceId) || this.owned(session).length >= MAX_SURFACES_PER_SESSION) return null;
    const lease = { surfaceId: shortId(), epoch: shortId(), lease: shortId() };
    this.surfaces.set(lease.surfaceId, {
      ...registration, ...lease, owner: session.owner, generation: session.generation, expiresAt: Date.now() + WINDOW_CONNECTED_TIMEOUT_MS,
    });
    for (const pending of this.requests.values()) {
      if (pending.implicit && pending.surface?.owner === session.owner && pending.surface.generation === session.generation) pending.finish(ambiguous());
    }
    return lease;
  }

  async list(session: UiSurfaceSession) {
    const surfaces = this.owned(session);
    if (!surfaces.length || !await session.authorize(surfaces[0].scope)) return [];
    return this.owned(session).filter(item => surfaces.includes(item)).map(publicTarget);
  }

  close(access: SurfaceAccess): boolean {
    const surface = this.authenticated(access);
    if (!surface) return false;
    this.retire(surface);
    return true;
  }

  async request(kind: UiControlKind, input?: unknown, options?: { session: UiSurfaceSession; target?: UiSurfaceTarget; signal: AbortSignal }): Promise<unknown> {
    let surface: Surface | undefined;
    if (isModuleUiRequest(input)) {
      if (!options) return unavailable();
      const { session, target, signal } = options;
      const matches = this.owned(session).filter(item => !target || (item.surfaceId === target.surfaceId && item.epoch === target.epoch));
      surface = matches[0];
      const origin = "origin" in input && input.origin;
      if (!surface || signal.aborted || (origin && typeof origin === "object" && "workspaceId" in origin && origin.workspaceId !== surface.workspaceId)
        || !await session.authorize(surface.scope)) return unavailable();
      const live = this.owned(session);
      if (signal.aborted || !live.includes(surface)) return unavailable();
      if (!target && (matches.length !== 1 || live.length !== 1)) return ambiguous();
    } else if (!this.connected()) {
      return {
        ok: false,
        error: "No OpenWork window is connected to this server. Open the OpenWork app or its web tab and try again.",
      };
    }

    const id = shortId();
    const request: UiControlRequest = { id, kind, input, createdAt: Date.now() };
    const duration = commandTimeout(request);
    const signal = options?.signal;
    const result = await new Promise<unknown>((resolve) => {
      const finish = (result: unknown) => {
        if (!this.requests.delete(id)) return;
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        resolve(result);
      };
      const cancel = () => finish(unavailable());
      const timeout = setTimeout(() => finish({
        ok: false,
        error: `The OpenWork window did not answer within ${duration / 1000} seconds. If the command opened a confirmation dialog, only the person can answer it in the app; do not retry.`,
      }), duration);

      this.requests.set(id, { request, surface, implicit: !!surface && !options?.target, delivered: false, finish });
      signal?.addEventListener("abort", cancel, { once: true });
      this.wake(surface);
    });
    return surface && options && (!this.owned(options.session).includes(surface) || signal?.aborted) ? unavailable() : result;
  }

  private wake(surface?: Surface) {
    for (const wake of this.waiters.get(surface) ?? []) wake();
  }

  async pending(options: { wait: boolean; signal: AbortSignal; access?: SurfaceAccess }): Promise<UiControlRequest[]> {
    const { access, signal } = options;
    if (signal.aborted) return [];
    const surface = access && this.authenticated(access);
    if (access && !surface) return [];
    if (surface) surface.expiresAt = Date.now() + WINDOW_CONNECTED_TIMEOUT_MS;
    else this.lastPollAt = Date.now();
    const deliver = async (items: UiControlRequest[]) => {
      if (!surface || !access || !items.length) return items;
      if (!await access.session.authorize(surface.scope)) {
        this.retire(surface);
        return [];
      }
      if (signal.aborted || this.authenticated(access) !== surface) return [];
      const live = items.filter(item => this.requests.has(item.id));
      for (const item of live) surface.expiresAt = Math.max(surface.expiresAt, item.createdAt + commandTimeout(item));
      return live;
    };
    const items = this.takeUndelivered(surface);
    if (items.length > 0 || !options.wait) return deliver(items);

    await new Promise<void>((resolve) => {
      const waiters = this.waiters.get(surface) ?? new Set<() => void>();
      this.waiters.set(surface, waiters);
      const wake = () => {
        clearTimeout(timeout);
        waiters.delete(wake);
        if (!waiters.size) this.waiters.delete(surface);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timeout = setTimeout(wake, PENDING_WAIT_TIMEOUT_MS);
      waiters.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });

    if (signal.aborted || (access && this.authenticated(access) !== surface)) return [];
    return deliver(this.takeUndelivered(surface));
  }

  active(access: SurfaceAccess) {
    return !!this.authenticated(access);
  }

  async replySurface(id: string, result: unknown, access: SurfaceAccess): Promise<boolean> {
    const pending = this.requests.get(id);
    const surface = this.authenticated(access);
    if (!surface || pending?.surface !== surface || !pending.delivered) return false;
    if (!await access.session.authorize(surface.scope) || this.authenticated(access) !== surface || this.requests.get(id) !== pending) {
      pending.finish(unavailable());
      return false;
    }
    const input = pending.request.input;
    const action = isModuleUiRequest(input) ? input.id : undefined;
    const response = openworkAffordanceResultSchema.safeParse(result);
    if (!response.success || !response.data.ok || response.data.id !== action) {
      pending.finish({ ok: false, id: action, code: "failed", error: "OpenWork could not complete this module action. Inspect the active app again." });
    } else if (action === "modules.ui.inspect" && inspected.safeParse(response.data.result).data?.state.workspaceId !== surface.workspaceId) {
      pending.finish(unavailable());
    } else pending.finish(response.data);
    return true;
  }

  reply(id: string, result: unknown): boolean {
    const pending = this.requests.get(id);
    if (!pending || pending.surface) return false;
    pending.finish(result);
    return true;
  }

  connected(): boolean {
    return this.lastPollAt > 0 && Date.now() - this.lastPollAt <= WINDOW_CONNECTED_TIMEOUT_MS;
  }

  private takeUndelivered(surface?: Surface): UiControlRequest[] {
    const items: UiControlRequest[] = [];
    for (const pending of this.requests.values()) {
      if (pending.delivered || pending.surface !== surface) continue;
      pending.delivered = true;
      items.push(pending.request);
    }
    return items;
  }
}
