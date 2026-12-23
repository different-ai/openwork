import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

test("den-web periodically exports process metrics at the configured interval", async (t) => {
  const requests: { path: string | undefined; contentType: string | undefined; body: Buffer }[] = [];
  const collector = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ path: request.url, contentType: request.headers["content-type"], body: Buffer.concat(chunks) });
      response.writeHead(200).end();
      if (request.url === "/v1/metrics") collector.emit("metricExport");
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => collector.close((error) => error ? reject(error) : resolve())));
  const address = collector.address();
  assert.ok(address && typeof address !== "string");
  process.env.NEXT_RUNTIME = "nodejs";
  process.env.DEN_OBSERVABILITY_BACKEND = "otel";
  process.env.OTEL_SERVICE_NAME = "test-den-web";
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${address.port}`;
  process.env.OTEL_EXPORTER_OTLP_PROTOCOL = "http/protobuf";
  process.env.OTEL_METRICS_EXPORTER = "otlp";
  process.env.OTEL_METRIC_EXPORT_INTERVAL = "200";
  process.env.OTEL_TRACES_EXPORTER = "none";
  process.env.OTEL_LOGS_EXPORTER = "none";

  const { register } = await import("../instrumentation");
  const { shutdownRetainedTelemetry } = await import("./runtime-logger");
  try {
    await register();
    await once(collector, "metricExport", { signal: AbortSignal.timeout(5000) });
    const metrics = requests.find((request) => request.path === "/v1/metrics");
    assert.ok(metrics, "collector received a metrics request");
    assert.equal(metrics.contentType, "application/x-protobuf");
    assert.ok(metrics.body.includes(Buffer.from("test-den-web")));
    assert.ok(metrics.body.includes(Buffer.from("openwork.den_web.process.memory")));
    assert.ok(metrics.body.includes(Buffer.from("openwork.den_web.process.uptime")));
    assert.ok(metrics.body.includes(Buffer.from("heap_used")));
    assert.ok(metrics.body.includes(Buffer.from("rss")));
  } finally {
    await shutdownRetainedTelemetry(5000);
  }
});
