import { useSyncExternalStore } from "react";

import { isOpenworkGatewayRuntime } from "@/app/lib/gateway-runtime";

export type HostedWebRuntime = "workspace" | "pending" | "cloud";
export type SettledHostedWebRuntime = Exclude<HostedWebRuntime, "pending">;

export type HostedWebRuntimeSource = {
  read: () => HostedWebRuntime;
  ended?: () => boolean;
  failed?: () => boolean;
  retry?: () => void;
  subscribe: (listener: () => void) => () => void;
};

let source: HostedWebRuntimeSource | null = null;

export function setHostedWebRuntimeSource(next: HostedWebRuntimeSource | null) {
  source = next;
}

export function readHostedWebRuntime(): HostedWebRuntime {
  return source && isOpenworkGatewayRuntime() ? source.read() : "workspace";
}

export function subscribeHostedWebRuntime(listener: () => void): () => void {
  return source && isOpenworkGatewayRuntime() ? source.subscribe(listener) : () => undefined;
}

const serverSnapshot = (): HostedWebRuntime => "workspace";

function readCloudRuntimeEnded(): boolean {
  return Boolean(source && isOpenworkGatewayRuntime() && source.ended?.());
}

export function useCloudRuntimeEnded(): boolean {
  return useSyncExternalStore(subscribeHostedWebRuntime, readCloudRuntimeEnded, () => false);
}

function readRuntimeFailure() {
  return Boolean(source && isOpenworkGatewayRuntime() && source.failed?.());
}

export function useHostedWebRuntimeFailure() {
  return useSyncExternalStore(subscribeHostedWebRuntime, readRuntimeFailure, () => false);
}

export function retryHostedWebRuntime() {
  if (isOpenworkGatewayRuntime()) source?.retry?.();
}

export function useHostedWebRuntime(): HostedWebRuntime {
  return useSyncExternalStore(subscribeHostedWebRuntime, readHostedWebRuntime, serverSnapshot);
}

export function settledHostedWebRuntime(): Promise<SettledHostedWebRuntime> {
  const current = readHostedWebRuntime();
  if (current !== "pending") return Promise.resolve(current);
  return new Promise((resolve) => {
    const stop: { current: (() => void) | null } = { current: null };
    const settle = () => {
      const next = readHostedWebRuntime();
      if (next === "pending") return;
      stop.current?.();
      stop.current = null;
      resolve(next);
    };
    stop.current = subscribeHostedWebRuntime(settle);
    settle();
  });
}
