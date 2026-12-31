import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";

export const LOCAL_EXTENSION_MCP_NAME = "openwork-local-extensions";
export const LOCAL_EXTENSION_MCP_ENV = "OPENWORK_LOCAL_EXTENSION_MCP_DISCOVERY";

const discoverySchema = z.object({
  origin: z.url().refine(text => {
    const url = new URL(text);
    return text === url.origin && url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) >= 1024;
  }),
  url: z.url(),
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
}).refine(value => value.url === `${value.origin}/mcp`);

export function readLocalExtensionMcp(env: NodeJS.ProcessEnv = process.env) {
  const filePath = env[LOCAL_EXTENSION_MCP_ENV]?.trim();
  if (!filePath || !isAbsolute(filePath)) return undefined;
  try {
    const parsed = discoverySchema.safeParse(JSON.parse(readFileSync(filePath, "utf8")));
    if (!parsed.success) return undefined;
    return {
      type: "remote" as const,
      url: parsed.data.url,
      headers: { Authorization: "Bearer " + parsed.data.token },
      oauth: false,
      codemode: false,
    };
  } catch {
    return undefined;
  }
}

export function localExtensionMcpMap(
  runtime: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
) {
  const scoped = { ...runtime };
  delete scoped[LOCAL_EXTENSION_MCP_NAME];
  const local = readLocalExtensionMcp(env);
  if (local) scoped[LOCAL_EXTENSION_MCP_NAME] = local;
  return scoped;
}
