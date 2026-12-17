import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PINNED_VERSIONS, buildClusterFixtures, buildHelmTemplateArgs, parseRenderedRoutes,
  request, verifyRouteStatus, verifySse, verifyUpload,
} from "./helm-gateway-api-smoke.mjs";
import { createStubServer } from "./helm-gateway-api-stub.mjs";

async function loopback(t) {
  const server = createStubServer({ backendName: "test-stub" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return server.address().port;
}

test("loopback health and identity endpoints return the real request headers", async (t) => {
  const port = await loopback(t);
  const base = `http://127.0.0.1:${port}`;
  for (const path of ["/health", "/api/health", "/ready", "/api/ready"]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, backend: "test-stub" });
  }
  const path = "/whoami?check=1";
  const response = await request(port, "web.smoke.local", path, { headers: {
    "x-forwarded-for": "192.0.2.1", "x-forwarded-proto": "http", "x-forwarded-host": "original.smoke.local",
  } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(await json(response), {
    backend: "test-stub", host: "web.smoke.local", path, xForwardedFor: "192.0.2.1", xForwardedProto: "http", xForwardedHost: "original.smoke.local",
  });
  const direct = await (await fetch(base + "/whoami")).json();
  assert.deepEqual([direct.xForwardedFor, direct.xForwardedProto, direct.xForwardedHost], [null, null, null]);
});

test("the stub starts when Node opens it through Kubernetes ConfigMap symlinks", async () => {
  const dir = mkdtempSync(fileURLToPath(new URL("../../.gateway-smoke-configmap-", import.meta.url)));
  let child;
  let closed;
  try {
    const file = "helm-gateway-api-stub.mjs";
    const timestamp = "..2026_test";
    mkdirSync(join(dir, timestamp));
    copyFileSync(new URL(file, import.meta.url), join(dir, timestamp, file));
    symlinkSync(timestamp, join(dir, "..data"), "dir");
    const entry = join(dir, file);
    symlinkSync(`..data/${file}`, entry);

    child = spawn(process.execPath, [entry], {
      env: { ...process.env, PORT: "0", BACKEND_NAME: "configmap-stub" },
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    closed = new Promise((resolve) => child.once("close", resolve));
    await once(child, "spawn");
    let port;
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const match = /^Listening on port (\d+)$/.exec(line);
      if (match) {
        port = Number(match[1]);
        break;
      }
    }
    assert.ok(port > 0, "stub exited without listening through the ConfigMap symlinks");
    const response = await fetch(`http://127.0.0.1:${port}/ready`, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, backend: "configmap-stub" });
  } finally {
    try {
      child?.kill("SIGKILL");
      await closed;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("loopback streams a real 32 MiB upload and returns its exact byte count and SHA-256", async (t) => {
  await verifyUpload({ port: await loopback(t), host: "models.smoke.local", backend: "test-stub" });
});

test("loopback receives incremental SSE ticks rather than one buffered response", async (t) => {
  await verifySse({ port: await loopback(t), host: "models.smoke.local", backend: "test-stub", events: 4, intervalMs: 60, minElapsedMs: 200 });
});

const settings = {
  chartDir: fileURLToPath(new URL("../../packaging/helm/openwork-ee", import.meta.url)),
  releaseName: "chart-smoke", namespace: "openwork-smoke", gatewayNamespace: "gateway-system", gatewayName: "public", listenerName: "http",
};
const expected = [
  ["den-web", "web.smoke.local", 3005], ["den-api", "api.smoke.local", 8788],
  ["inference", "models.smoke.local", 8791], ["workbot", "bot.smoke.local", 3020],
];
let routes;
function renderRoutes() {
  return routes ??= parseRenderedRoutes(execFileSync("helm", buildHelmTemplateArgs(settings), { encoding: "utf8", timeout: 30_000 }));
}

test("real helm template renders all four HTTPRoutes with cross-namespace parents and streaming timeouts", () => {
  const rendered = renderRoutes();
  assert.equal(rendered.length, 4);
  for (const [component, host, port] of expected) {
    const name = `chart-smoke-${component}`;
    const route = rendered.find((r) => r.name === name);
    assert.ok(route, name);
    assert.deepEqual(route.hostnames, [host]);
    assert.deepEqual(route.parentRef, {
      group: "gateway.networking.k8s.io", kind: "Gateway", name: "public", namespace: "gateway-system", sectionName: "http",
    });
    assert.deepEqual(route.backendRef, { group: "", kind: "Service", name, port, weight: "1" });
    assert.deepEqual(route.timeouts, ["inference", "workbot"].includes(component) ? { request: "0s", backendRequest: "0s" } : {});
  }
});

test("fixture namespace passes the Gateway selector and the stubs match rendered backendRefs 1:1", () => {
  const stubScriptSource = readFileSync(new URL("helm-gateway-api-stub.mjs", import.meta.url), "utf8");
  const { items } = JSON.parse(buildClusterFixtures({ ...settings, stubScriptSource, nodeImage: PINNED_VERSIONS.nodeImage }));
  const kind = (name) => items.filter((item) => item.kind === name);
  assert.equal(kind("GatewayClass")[0].spec.controllerName, "gateway.envoyproxy.io/gatewayclass-controller");
  const [gateway] = kind("Gateway");
  assert.equal(gateway.metadata.namespace, "gateway-system");
  assert.equal(gateway.spec.gatewayClassName, kind("GatewayClass")[0].metadata.name);
  assert.equal(gateway.spec.infrastructure.parametersRef.name, kind("EnvoyProxy")[0].metadata.name);
  assert.equal(kind("EnvoyProxy")[0].spec.provider.kubernetes.envoyService.type, "ClusterIP");
  const [listener] = gateway.spec.listeners;
  assert.equal(listener.port, 80);
  assert.equal(listener.protocol, "HTTP");
  const allowed = listener.allowedRoutes.namespaces;
  assert.equal(allowed.from, "Selector");
  assert.deepEqual(allowed.selector.matchLabels, { "openwork-smoke-routes": "allowed" });
  const appNamespace = kind("Namespace").find(({ metadata }) => metadata.name === settings.namespace);
  assert.deepEqual(appNamespace.metadata.labels, allowed.selector.matchLabels);
  assert.equal(kind("ConfigMap")[0].data["helm-gateway-api-stub.mjs"], stubScriptSource);
  const services = kind("Service");
  const deployments = kind("Deployment");
  assert.equal(deployments.length, 4);
  assert.deepEqual(services.map((svc) => `${svc.metadata.name}:${svc.spec.ports[0].port}`).sort(),
    renderRoutes().map(({ backendRef }) => `${backendRef.name}:${backendRef.port}`).sort());
  for (const svc of services) {
    assert.equal(svc.metadata.namespace, settings.namespace);
    const deployment = deployments.find(({ metadata }) => metadata.name === svc.metadata.name);
    const { metadata, spec } = deployment.spec.template;
    assert.equal(metadata.labels["app.kubernetes.io/part-of"], "openwork-gateway-smoke");
    assert.deepEqual(svc.spec.selector, metadata.labels);
    assert.deepEqual(deployment.spec.selector.matchLabels, metadata.labels);
    const [stub] = spec.containers;
    assert.equal(svc.spec.ports[0].targetPort, stub.ports[0].name);
    assert.equal(stub.image, PINNED_VERSIONS.nodeImage);
    assert.equal(stub.env.find(({ name }) => name === "BACKEND_NAME").value, svc.metadata.name.slice("chart-smoke-".length));
  }
});

const expectedStatus = {
  expectedGatewayName: "public", expectedGatewayNamespace: "gateway-system", expectedListenerName: "http",
  expectedControllerName: "gateway.envoyproxy.io/gatewayclass-controller",
};
function routeStatus() {
  return {
    metadata: { name: "chart-smoke-inference", namespace: "openwork-smoke", generation: 2 },
    status: { parents: [{
      parentRef: { name: "public", namespace: "gateway-system", sectionName: "http" },
      controllerName: expectedStatus.expectedControllerName,
      conditions: ["Accepted", "ResolvedRefs"].map((type) => ({ type, status: "True", observedGeneration: 2 })),
    }] },
  };
}

test("route status accepts the expected parent and controller with both conditions at current generation", () => {
  assert.equal(verifyRouteStatus(routeStatus(), expectedStatus), true);
});

for (const [name, mutate, message] of [
  ["stale Accepted", (p) => { p.conditions[0].observedGeneration = 1; }, /Accepted/],
  ["stale ResolvedRefs", (p) => { p.conditions[1].observedGeneration = 1; }, /ResolvedRefs/],
  ["Accepted=False", (p) => { p.conditions[0].status = "False"; }, /Accepted/],
  ["ResolvedRefs=False", (p) => { p.conditions[1].status = "False"; }, /ResolvedRefs/],
  ["missing condition", (p) => { p.conditions.pop(); }, /ResolvedRefs/],
  ["wrong controller", (p) => { p.controllerName = "other.example/controller"; }, /missing status/],
  ["wrong parent namespace", (p) => { p.parentRef.namespace = "other"; }, /missing status/],
  ["wrong parent name", (p) => { p.parentRef.name = "other"; }, /missing status/],
  ["wrong listener", (p) => { p.parentRef.sectionName = "other"; }, /missing status/],
]) {
  test(`route status rejects ${name}`, () => {
    const route = routeStatus();
    mutate(route.status.parents[0]);
    assert.throws(() => verifyRouteStatus(route, expectedStatus), message);
  });
}
