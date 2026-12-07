import type { Seed } from "@openwork/env";
import { sidebarProofWorkspace } from "./sidebar-proof-workspace.ts";

export async function chatPromptFocus(seed: Seed) {
  const { app } = await sidebarProofWorkspace(seed, "chat-prompt-focus");
  const chat = await seed.session(app, { title: "Plan the next release" });
  return { app, chat };
}
