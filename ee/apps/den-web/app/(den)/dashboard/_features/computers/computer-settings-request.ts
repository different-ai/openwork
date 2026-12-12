export async function loadComputerSettings<T>(signal: AbortSignal, load: (request: AbortSignal) => Promise<T>, timeoutMs = 15_000) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const request = AbortSignal.any([signal, deadline]);
  try {
    return await load(request);
  } catch (error) {
    if (deadline.aborted && !signal.aborted) throw new Error("Computer settings took too long to load. Try again.");
    throw error;
  }
}
