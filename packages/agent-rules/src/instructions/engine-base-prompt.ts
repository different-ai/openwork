const ENGINE_IDENTITY = "You are an AI agent running in OpenCode, a coding agent harness.";
const OPENWORK_HOST = "You are an AI agent running in OpenWork, an app for everyday work built on the OpenCode engine.";

export function nameOpenWork(system: unknown): void {
  if (!Array.isArray(system)) return;
  const [first] = system;
  if (typeof first !== "object" || first === null || !("text" in first) || typeof first.text !== "string") return;
  if (first.text.startsWith(ENGINE_IDENTITY)) first.text = `${OPENWORK_HOST}${first.text.slice(ENGINE_IDENTITY.length)}`;
}
