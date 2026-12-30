import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export async function speechSample(cleanup: AsyncDisposableStack) {
  const python = process.env.OPENWORK_TEST_WHISPER_PYTHON;
  const wav = process.env.OPENWORK_TEST_SPEECH_WAV;
  if (!!python !== !!wav) throw new Error("Set both the Python and test WAV paths.");
  if (!python || !wav) return { wav: true as const, speech: undefined };
  const token = crypto.randomUUID();
  const child = spawn(python, [fileURLToPath(new URL("../../examples/modules/local-speech/provider.py", import.meta.url))], {
    env: { HOME: process.env.HOME, PATH: process.env.PATH, SPEECH_CHECKPOINT: process.env.SPEECH_CHECKPOINT, SPEECH_TOKEN: token, SPEECH_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  cleanup.defer(() => { child.kill("SIGINT"); });
  const [ready] = await Promise.race([
    once(child.stdout, "data", { signal: AbortSignal.timeout(30_000) }),
    once(child, "exit").then(() => { throw new Error("Could not start the local speech service."); }),
  ]);
  const port = Number(JSON.parse(String(ready)).port);
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new Error("Expected a local speech port.");
  return { wav, speech: { token, port } };
}
