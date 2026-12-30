import { processMix } from "./effects.mjs"
self.onmessage = event => {
  const result = processMix(event.data)
  self.postMessage(result, [result.buffer])
}
