import type { ClientFeatures } from "@openwork/ui/modules"
import { Microphone } from "./Microphone"

export default { voice: { title: "Speak a note button", microphone: { render: Microphone } } } satisfies ClientFeatures
