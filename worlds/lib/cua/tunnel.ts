import { createServer } from "node:net";
import { once } from "node:events";
import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { destination, start } from "./host.ts";

async function availablePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  server.close();
  if (!addr || typeof addr === "string") throw new Error("Could not reserve a local preview port");
  return addr.port;
}

/** Both ends of every forward stay on loopback. Nothing is published to the public Internet. */
export async function forward(
  stack: AsyncDisposableStack,
  vm: string,
  port: number,
  checkPath: string,
  onDisconnect: () => void,
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid guest port");
  // Keep guest origins for Den redirects, Workbot auth and web-to-server requests.
  const local = port === 6080 ? await availablePort() : port;
  const remote = destination() ? randomInt(30000, 60000) : local;
  const child = start(["sb", "port-forward", `local:${vm}`, `${port}:${remote}`], { local, remote });
  const origin = `http://127.0.0.1:${local}`;
  let started = false;
  let exited = false;
  let ready = false;
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => {
      exited = true;
      if (ready) onDisconnect();
      resolve();
    }),
  );
  child.once("error", () => {
    exited = true;
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      if (String(chunk).includes("Forwarding")) started = true;
    });
  stack.defer(async () => {
    ready = false;
    child.kill();
    await Promise.race([closed, delay(2000, undefined, { ref: false })]);
  });
  for (let i = 0; i < 60 && !exited; i++) {
    if (started) {
      const response = await fetch(origin + checkPath, { redirect: "manual", signal: AbortSignal.timeout(5000) }).catch(
        () => null,
      );
      await response?.body?.cancel();
      if (response && !exited && (checkPath === "/" ? response.status < 500 : response.ok)) {
        ready = true;
        return origin;
      }
    }
    await delay(200);
  }
  throw new Error(`Cua could not forward guest port ${port} on loopback.`);
}
