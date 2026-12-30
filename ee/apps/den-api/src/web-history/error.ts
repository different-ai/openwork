export class WebHistoryError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = "WebHistoryError"
  }
}

export function fail(code: string): never {
  throw new WebHistoryError(`web_history_${code}`)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) fail("invalid_record")
  return value
}

export function decode(value: unknown) {
  if (typeof value !== "string") fail("invalid_record")
  return object(JSON.parse(value))
}
