import { parentPort } from "node:worker_threads"

parentPort.on("message", message => {
  if (message === "preview") parentPort.postMessage(Uint8Array.of(24, 80, 112, 255))
})
parentPort.postMessage("standby")
