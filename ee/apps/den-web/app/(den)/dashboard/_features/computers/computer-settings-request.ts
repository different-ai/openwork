export async function loadComputerSettings<T>(signal: AbortSignal, load: (request: AbortSignal) => Promise<T>, timeoutMs = 15_000) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  const deadline = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await load(controller.signal);
  } catch (error) {
    if (controller.signal.aborted && !signal.aborted) throw new Error("Computer settings took too long to load. Try again.");
    throw error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", cancel);
  }
}
