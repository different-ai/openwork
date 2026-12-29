import { composerSources, defineModule, select } from "@openwork/types/modules"

const upstream = composerSources()["composer.button.voice"]
export default defineModule({
  id: "one-button", name: "One button", version: "1.0.0",
  reason: "Use Dictate for an empty draft and Send for a written message.",
  permissions: ["composer.style", "composer.replace"], actions: [],
}, select("composer.button.voice").modify({ ...upstream.source, appearance: "label", when: "empty" }))
