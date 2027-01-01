import { resolve } from "node:path";
import { normalizeOfficeMessagesInPlace } from "./openwork-office-attachments.js";

type Registration = { dispose(): Promise<void> };

export type OfficeAttachmentsV2Context = {
  readonly location?: { directory?: string };
  readonly session?: {
    hook?(name: "context", callback: (event: { messages?: unknown }) => Promise<void>): Promise<Registration>;
  };
};

export default {
  id: "openwork.office-attachments",
  async setup(context: OfficeAttachmentsV2Context) {
    const root = context.location?.directory ? resolve(context.location.directory) : null;
    const hook = await context.session?.hook?.("context", async (event) => {
      if (Array.isArray(event.messages)) {
        await normalizeOfficeMessagesInPlace(event.messages, root);
      }
    });
    return async () => {
      await hook?.dispose();
    };
  },
};
