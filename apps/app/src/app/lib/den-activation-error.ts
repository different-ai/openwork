export type DenActivationErrorCode = "activation_declined" | "activation_invalid" | "activation_unavailable" | "desktop_confirmation_required";

export class DenActivationError extends Error {
  constructor(readonly code: DenActivationErrorCode, message: string) {
    super(code === "activation_declined" ? "Linking was cancelled." : message);
  }
}

function isActivationErrorCode(code: unknown): code is DenActivationErrorCode {
  return code === "activation_declined" || code === "activation_invalid" || code === "activation_unavailable";
}

// Only use this at the bootstrap IPC boundary. Electron serializes invoke
// failures as strings, so main prefixes the recovery copy with its error code.
export function readBootstrapActivationError(error: unknown): DenActivationError | undefined {
  if (!(error instanceof Error)) return undefined;
  if ("code" in error && isActivationErrorCode(error.code)) return new DenActivationError(error.code, error.message);
  const message = error.message.replace(/^Error invoking remote method 'openwork:desktop:invoke': Error: /, "");
  const marker = /^(activation_declined|activation_invalid|activation_unavailable): (.+)$/.exec(message);
  if (marker && isActivationErrorCode(marker[1])) return new DenActivationError(marker[1], marker[2]);
}
