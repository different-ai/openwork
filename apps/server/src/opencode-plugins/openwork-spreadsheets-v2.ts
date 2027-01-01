import { z } from "zod";
import { SPREADSHEET_INSTRUCTIONS, createSpreadsheetTools } from "./openwork-spreadsheets.js";
import { addProviderSafeTool } from "./provider-safe-tool-schema.js";

type Registration = { dispose(): Promise<void> };
type ToolCall = { signal: AbortSignal; sessionID: string };
type Tool = {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options: { codemode: boolean };
  execute(input: unknown, call: ToolCall): Promise<{ content: { type: "text"; text: string }[] }>;
};

export type SpreadsheetsV2Context = {
  readonly location?: { directory?: string };
  readonly session?: {
    hook?(name: "context", callback: (event: { system?: unknown }) => Promise<void>): Promise<Registration>;
  };
  readonly tool: {
    transform(callback: (editor: { add(tool: Tool): void }) => void): Promise<Registration>;
  };
};

function hasSpreadsheetInstructions(system: unknown[]): boolean {
  return system.some(
    (part) => typeof part === "object" && part !== null && "text" in part && part.text === SPREADSHEET_INSTRUCTIONS,
  );
}

export default {
  id: "openwork.spreadsheets",
  async setup(context: SpreadsheetsV2Context) {
    const tools = createSpreadsheetTools({ directory: context.location?.directory });
    const registration = await context.tool.transform((editor) => {
      for (const [name, definition] of Object.entries(tools)) {
        addProviderSafeTool<Tool>(editor, {
          name,
          description: definition.description,
          input: z.toJSONSchema(definition.schema) as Record<string, unknown>,
          options: { codemode: false },
          async execute(rawArgs, call) {
            call.signal.throwIfAborted();
            const text = await definition.execute(rawArgs, call);
            return { content: [{ type: "text", text }] };
          },
        });
      }
    });
    const instructions = await context.session?.hook?.("context", async (event) => {
      if (Array.isArray(event.system) && !hasSpreadsheetInstructions(event.system)) {
        event.system.push({ type: "text", text: SPREADSHEET_INSTRUCTIONS });
      }
    });
    return async () => {
      await instructions?.dispose();
      await registration.dispose();
    };
  },
};
