const transportFailures = {
  econnrefused: "refused", enotfound: "dns", eai_again: "dns",
  econnreset: "reset", und_err_socket: "reset",
  etimedout: "timeout", und_err_connect_timeout: "connect_timeout",
  und_err_headers_timeout: "headers_timeout", und_err_body_timeout: "body_timeout",
  cert_has_expired: "tls", err_tls_cert_altname_invalid: "tls",
  unable_to_verify_leaf_signature: "tls", self_signed_cert_in_chain: "tls",
  depth_zero_self_signed_cert: "tls",
} as const;

type TransportCode = keyof typeof transportFailures;
type ProviderFailureEvidence = {
  status: number | null;
  statusSource: "error" | "response" | "cause" | "none";
  transportCode: TransportCode | null;
  transportFailure: typeof transportFailures[TransportCode] | null;
};

function field(record: unknown, key: string): unknown {
  return record && typeof record === "object" ? Reflect.get(record, key) : undefined;
}

function transportCode(raw: unknown): TransportCode | null {
  if (typeof raw !== "string" || raw.length > 64) return null;
  const code = raw.toLowerCase();
  return Object.hasOwn(transportFailures, code) ? code as TransportCode : null;
}

function statusNumber(raw: unknown): number | null {
  const value = typeof raw === "string" && /^[1-5]\d\d$/.test(raw) ? Number(raw) : raw;
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

// Only inspect structured error envelopes. Causes may contain arbitrary text or circular references.
export function providerFailureEvidence(error: unknown, options?: { native: boolean }): ProviderFailureEvidence {
  const data = field(error, "data");
  const roots = options?.native ? [data, error] : [error, data];
  let status: number | null = null;
  let statusSource: "error" | "response" | "cause" | "none" = "none";
  let code: TransportCode | null = null;
  function inspect(record: unknown, source: "error" | "response" | "cause") {
    if (!record || typeof record !== "object") return;
    if (source !== "response") code ??= transportCode(field(record, "code")) ?? transportCode(field(record, "errorCode"));
    for (const key of ["statusCode", "status"]) {
      const candidate = statusNumber(field(record, key));
      // A conflicting native status must not authenticate a Gateway budget denial.
      if (candidate === null || (status !== null && !(options?.native && status === 429 && source !== "cause"))) continue;
      status = candidate;
      statusSource = source;
    }
  }
  for (const root of roots) inspect(root, "error");
  for (const root of roots) inspect(field(root, "response"), "response");
  for (const root of roots) {
    let cause = field(root, "cause");
    for (let depth = 0; cause && depth < 4; depth++, cause = field(cause, "cause")) {
      for (const entry of [cause, field(cause, "data")]) {
        inspect(entry, "cause");
        inspect(field(entry, "response"), "cause");
      }
    }
  }
  const metadata = field(data, "metadata");
  const originalSource = field(metadata, "httpStatusSource");
  code ??= transportCode(field(metadata, "transportCode"));
  return {
    status,
    statusSource: status !== null && (originalSource === "cause" || originalSource === "response") ? originalSource : statusSource,
    transportCode: code,
    transportFailure: code ? transportFailures[code] : null,
  };
}
