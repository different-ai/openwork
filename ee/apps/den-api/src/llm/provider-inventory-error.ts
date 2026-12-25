type InventoryFailure = "cancelled" | "session_expired" | "session_revoked" | "membership_removed"
  | "marker" | "revision" | "timeout" | "stream"

export class ProviderInventoryError extends Error {
  readonly reason: InventoryFailure

  constructor(reason: InventoryFailure, options?: ErrorOptions) {
    super(reason, options)
    this.reason = reason
  }
}
