import { GATEWAY_MODEL_ERRORS, gatewayModelFailure } from "@openwork/types/den/gateway-model-errors";

/** Only a recognized Gateway response can supply a model recovery message. */
export function gatewayThreadFailure(value: unknown) {
  const code = gatewayModelFailure(value);
  return code ? {
    name: "GatewayModelError",
    source: "openwork_gateway",
    code,
    message: GATEWAY_MODEL_ERRORS[code],
    retryable: false,
  } as const : null;
}

export function isHeadlessModelAccessError(error: unknown): boolean {
  if (gatewayModelFailure(error)) return true;
  if (typeof error === "string") return /^(?:Model not found\s*:|ProviderModelNotFoundError\b|ProviderAuthError\b)/i.test(error);
  if (error === null || typeof error !== "object") return false;
  for (const key of ["code", "name"]) {
    const value: unknown = Reflect.get(error, key);
    if (value === "model_access_lost" || value === "ProviderModelNotFoundError" || value === "ProviderAuthError") return true;
  }
  const message: unknown = Reflect.get(error, "message");
  return typeof message === "string" && isHeadlessModelAccessError(message);
}

/**
 * A single error type for every headless thread failure, so a caller running
 * many threads can classify failures without string matching.
 */
export class HeadlessThreadError extends Error {
  readonly code: string;
  readonly method: string;
  readonly path: string;
  readonly status: number | null;
  readonly body: unknown;
  readonly retryable: boolean | null;

  constructor(input: {
    code: string;
    message: string;
    method: string;
    path: string;
    status?: number;
    body?: unknown;
    retryable?: boolean;
  }) {
    const gateway = gatewayThreadFailure(input.body);
    super(gateway?.message ?? input.message);
    this.name = "HeadlessThreadError";
    this.code = gateway?.code ?? input.code;
    this.method = input.method;
    this.path = input.path;
    this.status = input.status ?? null;
    this.body = gateway ?? input.body;
    this.retryable = gateway?.retryable ?? input.retryable ?? null;
  }
}
