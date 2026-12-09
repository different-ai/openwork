import { desktopBootstrapPath } from "@openwork/paths";

import { readJsoncFile } from "./jsonc.js";

const MAX_BOOTSTRAP_BYTES = 256 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function exactEnterpriseOrigin(rawValue: unknown): string | null {
  if (typeof rawValue !== "string") return null;
  const raw = rawValue.trim();
  if (!raw || raw.length > 2 * 1024) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function configuredBaseOrigin(rawValue: unknown): string | null {
  if (typeof rawValue !== "string") return null;
  const url = URL.parse(rawValue.trim());
  return url?.protocol === "https:" && !url.username && !url.password ? url.origin : null;
}

function isDeterministicApiOrigin(candidate: string, webOrigin: string): boolean {
  const api = new URL(candidate);
  const web = new URL(webOrigin);
  return api.hostname === `api.${web.hostname}` && api.protocol === web.protocol && api.port === web.port;
}

export type ActivatedEnterpriseDenOrigins = {
  webOrigin: string;
  apiOrigin: string | null;
};

export async function readActivatedEnterpriseDenOrigins(options?: {
  signal?: AbortSignal;
  path?: string;
}): Promise<ActivatedEnterpriseDenOrigins | null> {
  const path = options?.path ?? desktopBootstrapPath({ env: process.env });
  if (typeof path !== "string" || !path.trim()) return null;
  try {
    const { data, invalid } = await readJsoncFile<Record<string, unknown>>(
      path,
      {},
      {
        allowInvalid: true,
        maxBytes: MAX_BOOTSTRAP_BYTES,
        regularFileOnly: true,
        signal: options?.signal,
      },
    );
    if (invalid) return null;
    const activation = isRecord(data.enterpriseActivation) ? data.enterpriseActivation : null;
    if (!activation) return null;
    if (typeof activation.activatedAt !== "string" || !activation.activatedAt.trim()) return null;
    const webOrigin = exactEnterpriseOrigin(activation.denBaseUrl);
    if (!webOrigin) return null;
    const apiOrigin = exactEnterpriseOrigin(activation.denApiBaseUrl);
    const baseOrigin = configuredBaseOrigin(data.baseUrl);
    const boundToActivation = baseOrigin !== null
      && (baseOrigin === webOrigin || baseOrigin === apiOrigin || isDeterministicApiOrigin(baseOrigin, webOrigin));
    if (!boundToActivation) return null;
    return { webOrigin, apiOrigin: apiOrigin && apiOrigin !== webOrigin ? apiOrigin : null };
  } catch {
    options?.signal?.throwIfAborted();
    return null;
  }
}

export async function readActivatedEnterpriseDenOrigin(options?: {
  signal?: AbortSignal;
  path?: string;
}): Promise<string | null> {
  return (await readActivatedEnterpriseDenOrigins(options))?.webOrigin ?? null;
}

export async function isActivatedEnterpriseDenOrigin(origin: string): Promise<boolean> {
  const activated = await readActivatedEnterpriseDenOrigins();
  return activated !== null && (origin === activated.webOrigin || origin === activated.apiOrigin);
}
