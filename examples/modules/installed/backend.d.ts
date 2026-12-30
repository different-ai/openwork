declare module "openwork:backend" {
  export function readBrief(input: Record<string, never>, options?: { request?: string | undefined, signal?: AbortSignal | undefined }): Promise<{ "assignments": Array<{ "location": string; "time": string; "title": string }>; "shift": string }>
}
