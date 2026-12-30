declare module "openwork:service/browser-lab" {
  export function describeTab(input: Record<string, never>, options?: { request?: string | undefined, signal?: AbortSignal | undefined }): Promise<{ "site": string; "title": string; "url": string }>
}
