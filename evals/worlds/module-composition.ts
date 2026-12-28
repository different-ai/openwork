import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { setTimeout as captureFor } from "node:timers/promises";
import type { Place, Seed } from "@openwork/env";
import { correctionService } from "../../examples/modules/workbench/test/correction-service.mjs";
import { previewWorkspace } from "./local-module-preview.ts";

// The browser is launched with fake media only. Set both variables to run the
// standalone example against a spoken test WAV instead of the protocol fixture.
export async function moduleComposition(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local") throw new Error("This proof needs local fake media.");
  const cleanup = new AsyncDisposableStack();
  const token = crypto.randomUUID();
  const python = process.env.OPENWORK_TEST_WHISPER_PYTHON;
  const wav = process.env.OPENWORK_TEST_SPEECH_WAV;
  if (!!python !== !!wav) throw new Error("Set the Python and test WAV paths together.");
  try {
    let endpoint: string | undefined;
    if (python) {
      const child = spawn(python, [fileURLToPath(new URL("../../examples/modules/local-speech/provider.py", import.meta.url))], {
        env: { ...process.env, SPEECH_TOKEN: token, SPEECH_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
      });
      cleanup.defer(() => { child.kill(); });
      const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(30_000) });
      const port = JSON.parse(String(ready)).port;
      if (!Number.isInteger(port)) throw new Error("The local transcriber did not start.");
      endpoint = "http://127.0.0.1:" + port + "/v1/transcribe";
    }
    const clips: number[] = [];
    const correction = await correctionService();
    cleanup.defer(correction.close);
    const server = createServer(async (request, response) => {
      if (request.method !== "POST" || request.url !== "/v1/transcribe" ||
        request.headers.authorization !== "Bearer " + token || request.headers["content-type"] !== "audio/webm") {
        response.writeHead(403).end();
        return;
      }
      try {
        const parts = [];
        for await (const chunk of request) parts.push(chunk);
        const body = Buffer.concat(parts);
        if (body.length < 100 || body.readUInt32BE() !== 0x1a45dfa3) throw new Error("No WebM audio");
        clips.push(body.byteLength);
        const reply = endpoint ? await fetch(endpoint, {
          method: "POST", redirect: "error", headers: { Authorization: "Bearer " + token, "Content-Type": "audio/webm" },
          body, signal: AbortSignal.timeout(20_000),
        }) : Response.json({ text: "Please send the project notes tomorrow morning." });
        response.writeHead(reply.status, { "content-type": "application/json" }).end(await reply.text());
      } catch { response.writeHead(502).end(); }
    });
    server.listen(0, "127.0.0.1");
    cleanup.defer(() => { server.close(); server.closeAllConnections(); });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Speech observer did not start");
    const workspace = await previewWorkspace(seed, {
      binding: JSON.stringify([{ name: "desk", port: address.port, token }]), wav: wav || true,
      correctors: JSON.stringify([correction.binding]),
    });
    return {
      ...workspace, clips, corrections: correction.calls, usage: correction.usage,
      file: fileURLToPath(new URL("../../examples/modules/attach-files/openwork.json", import.meta.url)),
      mode: endpoint ? "Local Whisper" : "Protocol fixture",
      recordSample: () => captureFor(wav ? 6_500 : 500),
      async [Symbol.asyncDispose]() { await cleanup.disposeAsync(); },
    };
  } catch (error) { await cleanup.disposeAsync(); throw error; }
}
