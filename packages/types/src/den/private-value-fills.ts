import { z } from "zod";

export const PRIVATE_VALUE_FILL_RESULTS = ["filled", "declined", "refused"] as const;
export const PRIVATE_VALUE_FILL_SOURCES = ["command", "paste", "kept"] as const;
/** How long the member's yes held when a value was used: this once, for the chat, or always for exactly this source and use. */
export const PRIVATE_VALUE_APPROVALS = ["once", "chat", "always"] as const;
/** What a member kept, ended or removed about private values on their computer. */
export const PRIVATE_VALUE_EVENT_KINDS = ["always_granted", "always_revoked", "command_remembered", "command_forgotten", "terminal_source_removed"] as const;

/**
 * One field the desktop filled, or would have filled, with a private value, as it reports it to the
 * organization's audit log. Never the value: the site, the field, where the value came from, the program
 * that printed it and what happened.
 */
export const privateValueFillReportSchema = z.object({
  id: z.string().min(8).max(100),
  at: z.string().datetime(),
  site: z.string().min(1).max(500),
  field: z.string().min(1).max(200),
  source: z.enum(PRIVATE_VALUE_FILL_SOURCES),
  program: z.string().min(1).max(200).optional(),
  result: z.enum(PRIVATE_VALUE_FILL_RESULTS),
  approval: z.enum(PRIVATE_VALUE_APPROVALS).optional(),
});

export type PrivateValueFillReport = z.infer<typeof privateValueFillReportSchema>;

export const privateValueFillReportResponseSchema = z.object({ recorded: z.boolean() });

export type PrivateValueFillReportResponse = z.infer<typeof privateValueFillReportResponseSchema>;

export const PRIVATE_VALUE_FILLS_ROUTE = "/v1/me/private-value-fills";

/**
 * A choice about private values the member made on their computer, as the desktop reports it to the
 * organization's audit log: an "Always" given or ended, a source command remembered or forgotten, or a program
 * let back into the agent's terminal. Never a value, an argument, a path or a body: `target` is a website's
 * origin, `run` and a program's file name, or a method and a site; `program` is a file name.
 */
export const privateValueEventReportSchema = z.object({
  id: z.string().min(8).max(100),
  at: z.string().datetime(),
  kind: z.enum(PRIVATE_VALUE_EVENT_KINDS),
  target: z.string().min(1).max(300).optional(),
  field: z.string().min(1).max(200).optional(),
  program: z.string().min(1).max(200).optional(),
}).strict();

export type PrivateValueEventReport = z.infer<typeof privateValueEventReportSchema>;

export const PRIVATE_VALUE_EVENTS_ROUTE = "/v1/me/private-value-events";
