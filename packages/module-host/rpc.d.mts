/** Supply a stable logical request ID for retries, or cancel on view changes. */
export function withRequest<Args extends unknown[], Result>(
  fn: (...args: Args) => Promise<Result>,
  options: { signal?: AbortSignal; requestId?: string },
): (...args: Args) => Promise<Result>
