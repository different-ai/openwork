import { createServer } from "node:http";
import { once } from "node:events";
import { z } from "zod";

const envelope = z.object({
  instructions: z.string().optional(), input: z.string().optional(),
  messages: z.array(z.object({ content: z.string() })).optional(),
});
const prompt = z.object({ records: z.array(z.object({ data: z.object({ text: z.string() }) })), history: z.array(z.unknown()) });

export async function workspaceModel(resources: AsyncDisposableStack) {
  let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  const calls: { selectedOnly: boolean; extract: boolean }[] = [];
  const service = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || !req.url?.startsWith("/api/v1/providers/") || !req.headers.authorization) {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += String(chunk);
        if (body.length > 150_000) throw new Error("Oversize test request.");
      }
      const input = envelope.parse(JSON.parse(body));
      const instructions = input.instructions ?? input.messages?.[0]?.content ?? "";
      const selection = prompt.parse(JSON.parse(input.input ?? input.messages?.at(-1)?.content ?? ""));
      const extract = instructions.includes("assignedTo");
      calls.push({
        selectedOnly: selection.records.length === 1 && selection.records[0]?.data.text.includes("blue cover") === true && !selection.history.length,
        extract,
      });
      if (pending) await pending.promise;
      const text = extract ? JSON.stringify({ reply: "One follow-up saved.", items: [{ text: "Send the cover to print.", assignedTo: null }] })
        : "The team chose the blue cover.";
      const output = { type: "message", content: [{ type: "output_text", text }] };
      const choice = { finish_reason: "stop", message: { role: "assistant", content: text } };
      const reply = input.input ? { status: "completed", output: [output] } : { choices: [choice] };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
    } catch {
      res.writeHead(422).end();
    }
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  resources.defer(async () => {
    pending?.resolve();
    service.closeAllConnections();
    await new Promise<void>(resolve => service.close(() => resolve()));
  });
  const address = service.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture port.");
  const url = "http://127.0.0.1:" + address.port;
  return {
    env: {
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--import=" + new URL("./workspace-catalog.mjs", import.meta.url).href].filter(Boolean).join(" "),
      GATEWAY_ENABLED: "true", GATEWAY_PUBLIC_BASE_URL: url, GATEWAY_PROXY_BASE_URL: url,
    },
    hold() { pending = Promise.withResolvers<void>(); },
    finish() { pending?.resolve(); pending = undefined; },
    observations() { return calls.slice(); },
  };
}
