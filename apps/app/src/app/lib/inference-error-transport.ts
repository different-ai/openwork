function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? Reflect.get(value, key) : undefined;
}

const URL_FIELDS = ["url", "requestUrl", "responseUrl"];
const ORIGIN_FIELDS = ["origin", "requestOrigin", "responseOrigin"];

function collectFields(records: readonly unknown[], keys: readonly string[], mappedPrefix: string): string[] {
  return [...new Set(records.flatMap((record) => {
    if (!record || typeof record !== "object") return [];
    const mappedKeys = Object.keys(record).filter((key) => key.startsWith(mappedPrefix));
    return [...keys, ...mappedKeys].map((key) => field(record, key)).filter((value): value is string => typeof value === "string");
  }))];
}

export function inferenceErrorTransport(error: unknown) {
  const cause = field(error, "cause");
  const records = [error, field(error, "data"), cause, field(cause, "data")].flatMap((record) =>
    [record, field(record, "metadata"), field(record, "request"), field(record, "response")]);
  return {
    urls: collectFields(records, URL_FIELDS, "openworkTransportUrl"),
    origins: collectFields(records, ORIGIN_FIELDS, "openworkTransportOrigin"),
  };
}

export function inferenceErrorTransportMetadata(error: unknown): Record<string, string> {
  const { urls, origins } = inferenceErrorTransport(error);
  return {
    ...Object.fromEntries(urls.map((url, index) => [`openworkTransportUrl${index}`, url])),
    ...Object.fromEntries(origins.map((origin, index) => [`openworkTransportOrigin${index}`, origin])),
  };
}
