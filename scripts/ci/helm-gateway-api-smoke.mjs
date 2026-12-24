import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { json } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PINNED_VERSIONS = {
  envoyGateway: {
    version: "v1.10.1",
    url: "https://github.com/envoyproxy/gateway/releases/download/v1.10.1/install.yaml",
    sha256: "fee298f4b50aecf1e61a356ca89df7efa12b07e897ed1e1a86f57e9fbe0ffb70",
  },
  nodeImage: "node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4",
  kind: {
    version: "v0.31.0",
    url: "https://github.com/kubernetes-sigs/kind/releases/download/v0.31.0/kind-linux-amd64",
    sha256: "eb244cbafcc157dff60cf68693c14c9a75c4e6e6fedaf9cd71c58117cb93e3fa",
  },
  kubectl: {
    version: "v1.35.0",
    url: "https://dl.k8s.io/release/v1.35.0/bin/linux/amd64/kubectl",
    sha256: "a2e984a18a0c063279d692533031c1eff93a262afcc0afdc517375432d060989",
  },
};

const GROUP = "gateway.networking.k8s.io";
const CONTROLLER = "gateway.envoyproxy.io/gatewayclass-controller";
const ENVOY_NAMESPACE = "envoy-gateway-system";
const ROUTE_LABEL = { "openwork-smoke-routes": "allowed" };
const STUB_GROUP = "openwork-gateway-smoke";
const STUB_FILE = "helm-gateway-api-stub.mjs";
const STUB_PORT = 8080;
const BACKENDS = [
  { component: "den-web", port: 3005, host: "web.smoke.local", value: "httpRoute.web" },
  { component: "den-api", port: 8788, host: "api.smoke.local", value: "httpRoute.api" },
  { component: "inference", port: 8791, host: "models.smoke.local", value: "inference.httpRoute", streaming: true },
  { component: "workbot", port: 3020, host: "bot.smoke.local", value: "workbot.httpRoute", streaming: true },
];
const TIMEOUTS = { request: "0s", backendRequest: "0s" };

export function buildHelmTemplateArgs({ chartDir, releaseName, namespace, gatewayNamespace, gatewayName, listenerName }) {
  const args = ["template", releaseName, chartDir, "--namespace", namespace, "--show-only", "templates/httproute.yaml",
    "--set", "httpRoute.enabled=true,gateway.enabled=true,headlessRunner.enabled=true,headlessRunner.persistence.enabled=true,workbot.enabled=true,secret.create=false",
    // Helm evaluates all templates even with --show-only. These values satisfy companion
    // validation; no companion manifests, secrets, or application images are installed.
    "--set-string", `fullnameOverride=${releaseName},config.internal.gatewayProxyBaseUrl=http://${releaseName}-inference.${namespace}.svc.cluster.local:8791`,
    "--set-string", "config.public.webOrigin=https://web.example.test,config.public.apiOrigin=https://api.example.test,config.public.gatewayPublicBaseUrl=https://models.example.test,workbot.publicUrl=https://bot.example.test",
    "--set-string", "secret.existingSecret=render-den,headlessRunner.secret.existingSecret=render-runner,workbot.secret.existingSecret=render-workbot",
    "--set-string", `headlessRunner.model.protocol=openai,headlessRunner.model.alias=gwm_${"0".repeat(26)}_${"0".repeat(26)}_${"0".repeat(26)}`,
    "--set-json", `httpRoute.parentRefs=${JSON.stringify([{ name: gatewayName, namespace: gatewayNamespace, sectionName: listenerName }])}`];
  for (const { host, value, streaming } of BACKENDS) {
    args.push("--set", `${value}.enabled=true`, "--set-json", `${value}.hostnames=${JSON.stringify([host])}`);
    if (streaming) args.push("--set-json", `${value}.timeouts=${JSON.stringify(TIMEOUTS)}`);
  }
  return args;
}

// Deliberately limited to the block YAML emitted for these chart values. Read
// fields from their own indentation level; never mistake a backend for a parent.
export function parseRenderedRoutes(yamlText) {
  const scalar = (value) => value.startsWith('"') ? JSON.parse(value) : value;
  const fields = (block, indent) => Object.fromEntries(
    [...block.matchAll(new RegExp(`^ {${indent}}(?:- |  )?([\\w]+): ([^\\n]+)$`, "gm"))]
      .map(([, key, value]) => [key, scalar(value)]),
  );
  const section = (doc, name, indent) => doc.match(
    new RegExp(`^ {${indent}}(?:- )?${name}:\\n((?:^ {${indent + 2}}[^\\n]*\\n?)*)`, "m"),
  )?.[1] ?? "";
  return yamlText.replaceAll("\r\n", "\n").split(/^---[ \t]*$/m).filter((doc) => /^kind:/m.test(doc)).map((doc) => {
    assert.match(doc, /^kind: HTTPRoute$/m);
    assert.match(doc, /^apiVersion: gateway\.networking\.k8s\.io\/v1$/m);
    const { name } = fields(section(doc, "metadata", 0), 2);
    const parentRef = fields(section(doc, "parentRefs", 2), 4);
    const hostnames = section(doc, "hostnames", 2).trimEnd().split("\n").map((line) => scalar(line.trim().replace(/^- /, "")));
    const rules = section(doc, "rules", 2);
    // Helm's toYaml emits backendRefs as an indentless sequence under the rule.
    const backendBlock = rules.match(/^    - backendRefs:\n((?:^(?: {6}- | {8}(?=\S))[^\n]*\n?)*)/m)?.[1] ?? "";
    const backendRef = fields(backendBlock, 6);
    backendRef.port = Number(backendRef.port);
    const timeouts = fields(section(rules, "timeouts", 6), 8);
    assert.ok(name && parentRef.name && hostnames.every(Boolean) && backendRef.name && Number.isInteger(backendRef.port),
      `Incomplete HTTPRoute: ${name ?? "missing name"}`);
    assert.equal((rules.match(/^    - /gm) ?? []).length, 1, `${name}: expected a single rule`);
    assert.equal((backendBlock.match(/^      - /gm) ?? []).length, 1, `${name}: expected a single backendRef`);
    assert.equal((section(doc, "parentRefs", 2).match(/^    - /gm) ?? []).length, 1, `${name}: expected a single parentRef`);
    return { name, parentRef, hostnames, backendRef, timeouts };
  });
}

function validateRenderedRoutes(routes, { releaseName, gatewayName, gatewayNamespace, listenerName }) {
  assert.equal(routes.length, BACKENDS.length);
  for (const { component, host, port, streaming } of BACKENDS) {
    const name = `${releaseName}-${component}`;
    const route = routes.find((item) => item.name === name);
    assert.ok(route, `Missing route ${name}`);
    assert.deepEqual(route.hostnames, [host], name);
    assert.deepEqual(route.parentRef, { group: GROUP, kind: "Gateway", name: gatewayName, namespace: gatewayNamespace, sectionName: listenerName }, name);
    assert.deepEqual(route.backendRef, { group: "", kind: "Service", name, port, weight: "1" }, name);
    assert.deepEqual(route.timeouts, streaming ? TIMEOUTS : {}, name);
  }
}

export function buildClusterFixtures({ releaseName, namespace, gatewayNamespace, gatewayName, listenerName = "http", stubScriptSource, nodeImage = PINNED_VERSIONS.nodeImage }) {
  const configName = "http-stub";
  const className = "envoy-smoke";
  const proxyName = "smoke-proxy";
  const items = [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: gatewayNamespace } },
    { apiVersion: "v1", kind: "Namespace", metadata: { name: namespace, labels: ROUTE_LABEL } },
    {
      apiVersion: "gateway.envoyproxy.io/v1alpha1", kind: "EnvoyProxy", metadata: { name: proxyName, namespace: gatewayNamespace },
      // A LoadBalancer Service would need an address from a provider kind does not have.
      spec: { provider: { type: "Kubernetes", kubernetes: { envoyService: { type: "ClusterIP" } } } },
    },
    {
      apiVersion: `${GROUP}/v1`, kind: "GatewayClass", metadata: { name: className },
      spec: { controllerName: CONTROLLER },
    },
    {
      apiVersion: `${GROUP}/v1`, kind: "Gateway", metadata: { name: gatewayName, namespace: gatewayNamespace },
      spec: {
        gatewayClassName: className,
        infrastructure: { parametersRef: { group: "gateway.envoyproxy.io", kind: "EnvoyProxy", name: proxyName } },
        listeners: [{ name: listenerName, protocol: "HTTP", port: 80,
          allowedRoutes: { namespaces: { from: "Selector", selector: { matchLabels: ROUTE_LABEL } } } }],
      },
    },
    { apiVersion: "v1", kind: "ConfigMap", metadata: { name: configName, namespace }, data: { [STUB_FILE]: stubScriptSource } },
  ];
  for (const { component, port } of BACKENDS) {
    const name = `${releaseName}-${component}`;
    const labels = { "app.kubernetes.io/name": name, "app.kubernetes.io/part-of": STUB_GROUP };
    items.push({
      apiVersion: "apps/v1", kind: "Deployment", metadata: { name, namespace },
      spec: {
        replicas: 1, selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            automountServiceAccountToken: false,
            volumes: [{ name: "stub", configMap: { name: configName } }],
            containers: [{
              name: "stub", image: nodeImage, command: ["node", `/stub/${STUB_FILE}`],
              env: [{ name: "BACKEND_NAME", value: component }, { name: "PORT", value: String(STUB_PORT) }],
              ports: [{ name: "http", containerPort: STUB_PORT }],
              volumeMounts: [{ name: "stub", mountPath: "/stub", readOnly: true }],
              readinessProbe: { httpGet: { path: "/ready", port: "http" }, periodSeconds: 2 },
            }],
          },
        },
      },
    }, {
      apiVersion: "v1", kind: "Service", metadata: { name, namespace },
      spec: { selector: labels, ports: [{ name: "http", port, targetPort: "http" }] },
    });
  }
  // JSON is valid YAML, and kubectl accepts the List as a manifest. In particular,
  // JSON escaping preserves the ConfigMap script verbatim without a YAML library.
  return JSON.stringify({ apiVersion: "v1", kind: "List", items }, null, 2) + "\n";
}

function currentCondition(conditions, type, generation) {
  return Number.isInteger(generation) && conditions?.some((condition) =>
    condition.type === type && condition.status === "True" && condition.observedGeneration === generation);
}

export function verifyRouteStatus(routeJson, { expectedGatewayName, expectedGatewayNamespace, expectedControllerName, expectedListenerName }) {
  const { name, namespace, generation } = routeJson.metadata;
  const parent = routeJson.status?.parents?.find(({ controllerName, parentRef }) =>
    controllerName === expectedControllerName && parentRef?.name === expectedGatewayName &&
    (parentRef.namespace ?? namespace) === expectedGatewayNamespace &&
    (parentRef.kind ?? "Gateway") === "Gateway" && (parentRef.group ?? GROUP) === GROUP &&
    (!expectedListenerName || parentRef.sectionName === expectedListenerName));
  assert.ok(parent, `${name}: missing status for ${expectedGatewayNamespace}/${expectedGatewayName} from ${expectedControllerName}`);
  for (const condition of ["Accepted", "ResolvedRefs"]) {
    assert.ok(currentCondition(parent.conditions, condition, generation), `${name}: ${condition} is not True for generation ${generation}`);
  }
  return true;
}

export function request(port, host, path, { method = "GET", headers, body, timeout = 10_000 } = {}) {
  // Unlike fetch, node:http preserves the explicit Host on a loopback connection.
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path, method, headers: { host, ...headers },
      signal: AbortSignal.timeout(timeout) }, resolve);
    req.once("error", reject);
    if (body) pipeline(Readable.from(body), req).catch(reject);
    else req.end();
  });
}

function requireOk(response) {
  if (response.statusCode !== 200) {
    response.destroy();
    assert.equal(response.statusCode, 200, `${response.req.getHeader("host")}${response.req.path}: unexpected HTTP status`);
  }
  return response;
}

export async function verifyUpload({ port, host, backend }) {
  const bytes = 32 * 1024 * 1024;
  const hash = createHash("sha256");
  async function* chunks() {
    for (let offset = 0; offset < bytes; offset += 64 * 1024) {
      const chunk = Buffer.alloc(64 * 1024);
      chunk.writeUInt32BE(offset);
      hash.update(chunk);
      yield chunk;
    }
  }
  const response = requireOk(await request(port, host, "/upload", {
    method: "POST", body: chunks(), timeout: 60_000,
    headers: { "content-length": String(bytes), "content-type": "application/octet-stream" },
  }));
  assert.deepEqual(await json(response), { backend, bytes, sha256: hash.digest("hex") });
}

export async function verifySse({ port, host, backend, events, intervalMs, minElapsedMs = 0 }) {
  const started = performance.now();
  const response = requireOk(await request(port, host, `/sse?events=${events}&intervalMs=${intervalMs}`, {
    timeout: events * intervalMs + 10_000,
  }));
  assert.match(response.headers["content-type"] ?? "", /^text\/event-stream\b/);
  const decoder = new TextDecoder();
  const ticks = [];
  let pending = "";
  for await (const chunk of response) {
    const received = performance.now();
    pending += decoder.decode(chunk, { stream: true });
    let boundary;
    while ((boundary = pending.indexOf("\n\n")) !== -1) {
      const frame = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      const match = frame.match(/^id: (\d+)\nevent: tick\ndata: (.+)$/);
      assert.ok(match, `${host}: malformed SSE frame ${frame}`);
      const [, id, payload] = match;
      const data = JSON.parse(payload);
      assert.equal(Number(id), ticks.length + 1);
      assert.equal(data.seq, ticks.length + 1);
      assert.equal(data.backend, backend);
      assert.ok(Number.isFinite(data.ts));
      if (ticks.length) {
        const previous = ticks.at(-1);
        assert.ok(received - previous.received >= intervalMs / 2, `${host}: SSE ticks arrived in a burst`);
        assert.ok(data.ts > previous.ts, `${host}: SSE producer timestamps did not advance`);
      }
      ticks.push({ received, ts: data.ts });
    }
  }
  assert.equal(pending + decoder.decode(), "", `${host}: incomplete SSE frame`);
  assert.equal(ticks.length, events, `${host}: incomplete SSE stream`);
  const elapsed = ticks.at(-1).received - started;
  assert.ok(elapsed >= minElapsedMs, `${host}: SSE finished after only ${Math.round(elapsed)}ms`);
  return elapsed;
}

async function poll(label, check, timeout = 120_000) {
  const deadline = performance.now() + timeout;
  let lastError;
  do {
    try {
      return await check();
    } catch (error) {
      lastError = error;
      await sleep(1000);
    }
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${label}: ${lastError.message}`, { cause: lastError });
}

function startPortForward(service, env) {
  const child = spawn("kubectl", ["-n", ENVOY_NAMESPACE, "port-forward", "--address", "127.0.0.1", `svc/${service}`, ":80"], {
    env, stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const capture = (chunk) => { log = (log + chunk).slice(-8192); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.on("error", (error) => capture(String(error)));
  return {
    getLog: () => log,
    stop: () => child.kill(),
    ready: () => poll("Envoy Service port-forward", () => {
      assert.equal(child.exitCode, null, log);
      assert.equal(child.signalCode, null, log);
      const match = log.match(/Forwarding from 127\.0\.0\.1:(\d+) -> /);
      assert.ok(match, log || "kubectl has not started forwarding");
      return Number(match[1]);
    }, 20_000),
  };
}

function collectDiagnostics(error, env, options, forward) {
  const { gatewayNamespace, namespace } = options;
  const commands = [
    ["get", "nodes", "-o", "wide"],
    ["get", "pods,svc,endpointslices", "-A", "-o", "wide"],
    ["-n", gatewayNamespace, "get", "gateway", "-o", "yaml"],
    ["-n", namespace, "get", "httproute", "-o", "yaml"],
    ["-n", namespace, "describe", "pods"],
    ["-n", namespace, "logs", "--all-containers=true", "--tail=50", "--prefix=true", "-l", `app.kubernetes.io/part-of=${STUB_GROUP}`],
    ["get", "events", "-A", "--sort-by=.lastTimestamp"],
    ["-n", ENVOY_NAMESPACE, "logs", "deploy/envoy-gateway", "--tail=100"],
  ];
  const output = [String(error.stack ?? error).slice(0, 8192), `Port-forward:\n${forward?.getLog() ?? "Not started"}`];
  for (const args of commands) {
    const result = spawnSync("kubectl", ["--request-timeout=5s", ...args], {
      env, encoding: "utf8", timeout: 7000, maxBuffer: 128 * 1024,
    });
    output.push(`$ kubectl ${args.join(" ")}\n${result.error ?? ""}\n${(result.stdout ?? "").slice(-16_384)}${(result.stderr ?? "").slice(-4096)}`);
  }
  const dir = process.env.SMOKE_LOG_DIR ?? "helm-gateway-api-smoke-logs";
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "diagnostics.log");
  writeFileSync(file, output.join("\n\n") + "\n");
  console.error(`Saved bounded diagnostics to ${file}`);
}

async function runLive(routesYaml, fixtures, options) {
  const cluster = `openwork-gw-smoke-${process.pid}`;
  const temp = mkdtempSync(join(tmpdir(), "helm-gateway-api-smoke-"));
  const env = { ...process.env, KUBECONFIG: join(temp, "kubeconfig") };
  const run = (cmd, args, { input, timeout = 30_000, stdio, encoding = "utf8" } = {}) => execFileSync(cmd, args, {
    env, input, timeout, stdio, encoding, maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL",
  });
  const kubectl = (args, opts) => run("kubectl", args, opts);
  const get = (...args) => JSON.parse(kubectl(["--request-timeout=10s", "get", ...args, "-o", "json"]));
  const { releaseName, namespace, gatewayNamespace, gatewayName, listenerName } = options;
  let forward;
  let failed = false;
  try {
    console.log(`Creating kind cluster ${cluster}`);
    run("kind", ["create", "cluster", "--name", cluster, "--kubeconfig", env.KUBECONFIG, "--wait", "120s"], {
      timeout: 240_000, stdio: "inherit",
    });
    const { url, sha256 } = PINNED_VERSIONS.envoyGateway;
    const manifest = run("curl", ["--fail", "--silent", "--show-error", "--location", "--max-time", "60", url], { timeout: 65_000, encoding: "buffer" });
    assert.equal(createHash("sha256").update(manifest).digest("hex"), sha256, "Envoy Gateway manifest checksum mismatch");
    kubectl(["apply", "--server-side", "-f", "-"], { input: manifest, timeout: 90_000 });
    kubectl(["wait", "--for=condition=Established", "--timeout=60s", ...["gatewayclasses", "gateways", "httproutes"]
      .map((kind) => `crd/${kind}.${GROUP}`), "crd/envoyproxies.gateway.envoyproxy.io"], { timeout: 70_000 });
    kubectl(["-n", ENVOY_NAMESPACE, "rollout", "status", "deployment/envoy-gateway", "--timeout=150s"], { timeout: 160_000 });
    console.log(`Installed Envoy Gateway ${PINNED_VERSIONS.envoyGateway.version} and its bundled CRDs`);
    kubectl(["apply", "-f", "-"], { input: fixtures });
    kubectl(["-n", namespace, "apply", "-f", "-"], { input: routesYaml });
    kubectl(["-n", namespace, "wait", "--for=condition=Available", "--timeout=120s", ...BACKENDS
      .map(({ component }) => `deployment/${releaseName}-${component}`)], { timeout: 130_000 });
    const selector = `gateway.envoyproxy.io/owning-gateway-name=${gatewayName},gateway.envoyproxy.io/owning-gateway-namespace=${gatewayNamespace}`;
    const { service, deployment } = await poll("current Gateway and HTTPRoute status and Envoy resources", () => {
      const gateway = get("gateway", gatewayName, "-n", gatewayNamespace);
      assert.ok(currentCondition(gateway.status?.conditions, "Programmed", gateway.metadata.generation), "Gateway is not Programmed for its current generation");
      for (const { component } of BACKENDS) {
        verifyRouteStatus(get("httproute", `${releaseName}-${component}`, "-n", namespace), {
          expectedGatewayName: gatewayName, expectedGatewayNamespace: gatewayNamespace,
          expectedControllerName: CONTROLLER, expectedListenerName: listenerName,
        });
      }
      const services = get("services", "-n", ENVOY_NAMESPACE, "-l", selector).items
        .filter(({ spec }) => spec.ports.some(({ port }) => port === 80));
      assert.equal(services.length, 1, "Expected exactly one Envoy HTTP Service for the Gateway");
      const deployments = get("deployments", "-n", ENVOY_NAMESPACE, "-l", selector).items;
      assert.equal(deployments.length, 1, "Expected exactly one Envoy Deployment for the Gateway");
      return { service: services[0].metadata.name, deployment: deployments[0].metadata.name };
    });
    kubectl(["-n", ENVOY_NAMESPACE, "rollout", "status", `deployment/${deployment}`, "--timeout=120s"], { timeout: 130_000 });
    forward = startPortForward(service, env);
    const port = await forward.ready();
    for (const { host, component } of BACKENDS) {
      const response = await poll(`${host} via Envoy`, async () => requireOk(await request(port, host, "/whoami", { timeout: 3000 })), 30_000);
      const who = await json(response);
      assert.equal(who.backend, component, host);
      assert.equal(who.host, host);
      assert.equal(who.path, "/whoami");
      assert.ok(who.xForwardedFor, `${host}: missing X-Forwarded-For`);
      assert.equal(who.xForwardedProto, "http", `${host}: invalid X-Forwarded-Proto`);
      console.log(`${host} routed to ${component} with forwarding headers`);
    }
    const [inference, workbot] = BACKENDS.filter(({ streaming }) => streaming);
    await verifyUpload({ port, host: inference.host, backend: inference.component });
    console.log("32 MiB upload delivered intact (byte count and SHA-256)");
    for (const { host, component } of [inference, workbot]) {
      const elapsed = await verifySse({ port, host, backend: component, events: 6, intervalMs: 3500, minElapsedMs: 20_000 });
      console.log(`${host} sent six incremental SSE ticks over ${(elapsed / 1000).toFixed(1)}s`);
    }
  } catch (error) {
    failed = true;
    try { collectDiagnostics(error, env, options, forward); } catch (diagnosticError) { console.error(diagnosticError); }
    throw error;
  } finally {
    forward?.stop();
    try {
      run("kind", ["delete", "cluster", "--name", cluster, "--kubeconfig", env.KUBECONFIG], { timeout: 60_000, stdio: "inherit" });
    } catch (error) {
      if (!failed) throw error;
      console.error("Unable to delete kind cluster:", error.message);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

async function main(args) {
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--render-only"), "Usage: helm-gateway-api-smoke.mjs [--render-only]");
  const options = {
    chartDir: fileURLToPath(new URL("../../packaging/helm/openwork-ee", import.meta.url)),
    releaseName: "smoke", namespace: "openwork-smoke", gatewayNamespace: "gateway-system", gatewayName: "public", listenerName: "http",
  };
  const yaml = execFileSync("helm", buildHelmTemplateArgs(options), { encoding: "utf8", timeout: 30_000 });
  const routes = parseRenderedRoutes(yaml);
  validateRenderedRoutes(routes, options);
  const fixtures = buildClusterFixtures({ ...options, stubScriptSource: readFileSync(new URL(STUB_FILE, import.meta.url), "utf8") });
  console.log(`Rendered and checked ${routes.length} HTTPRoutes and generated ${JSON.parse(fixtures).items.length} cluster fixtures`);
  if (!args.includes("--render-only")) await runLive(yaml, fixtures, options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
