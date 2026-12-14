import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

test("den-web does not export metrics when the metrics exporter is disabled", async () => {
  const paths: string[] = [];
  const collector = createServer((request, response) => {
    paths.push(request.url ?? "");
    request.resume();
    response.writeHead(200).end();
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const address = collector.address();
  assert.ok(address && typeof address !== "string");
  process.env.NEXT_RUNTIME = "nodejs";
  process.env.DEN_OBSERVABILITY_BACKEND = "otel";
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${address.port}`;
  process.env.OTEL_EXPORTER_OTLP_PROTOCOL = "http/protobuf";
  process.env.OTEL_METRICS_EXPORTER = "none";
  process.env.OTEL_TRACES_EXPORTER = "none";
  process.env.OTEL_LOGS_EXPORTER = "none";

  try {
    const { register } = await import("../instrumentation");
    const { shutdownRetainedTelemetry } = await import("./runtime-logger");
    await register();
    await shutdownRetainedTelemetry(5000);
    assert.deepEqual(paths, []);
  } finally {
    await new Promise<void>((resolve, reject) => collector.close((error) => error ? reject(error) : resolve()));
  }
});
