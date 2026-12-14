# Expose OpenWork EE with Envoy Gateway

## 1. Check the baseline

Start in staging with Envoy Gateway `v1.10.1` and Gateway API `v1.6.1` Standard
CRDs. The main Envoy Gateway Helm chart installs Experimental channel Gateway
API CRDs by default. For the Standard channel, install CRDs with
`gateway-crds-helm` and `--set crds.gatewayAPI.channel=standard`, then install
Envoy Gateway with `--set crds.enabled=false`. Follow the
[Envoy Gateway Helm install guide](https://gateway.envoyproxy.io/docs/install/install-helm/)
for the full commands. If the cluster already has Gateway API CRDs, check who
manages them and whether the version and channel are compatible before
installing or replacing anything. Check the
[Envoy Gateway compatibility matrix](https://gateway.envoyproxy.io/news/releases/matrix/)
for your Kubernetes version (`v1.34` through `v1.37` for Envoy Gateway `v1.10`).

The OpenWork chart templates are verified offline. Live-cluster Envoy Gateway
qualification is pending a follow-up smoke workflow. Run the checklist below
in staging before changing DNS. A successful Helm render does not verify the
controller or the data path.

## 2. Prepare the platform Gateway

The platform operator owns the CRDs, Envoy Gateway controller, `GatewayClass`,
`Gateway`, TLS Secrets, and listener `allowedRoutes` policy. Of the Gateway API
resources, the OpenWork chart owns only its `HTTPRoute` manifests. The chart
also deploys the application and its Services.

Create the `gateway-system` and `openwork-ee` namespaces if needed. Provision
`openwork-public-tls` in `gateway-system` as a TLS Secret with a certificate
covering all three public hosts. Create or reuse a `GatewayClass` named `envoy`
with `spec.controllerName: gateway.envoyproxy.io/gatewayclass-controller`, and
check that its `Accepted` condition is `True`.

Label the application namespace, then apply the following Gateway manifest:

```bash
kubectl label namespace openwork-ee openwork.example.com/public-gateway=enabled
```

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public
  namespace: gateway-system
spec:
  gatewayClassName: envoy
  listeners:
    - name: https
      port: 443
      protocol: HTTPS
      tls:
        mode: Terminate
        certificateRefs:
          - kind: Secret
            name: openwork-public-tls
      allowedRoutes:
        namespaces:
          from: Selector
          selector:
            matchLabels:
              openwork.example.com/public-gateway: enabled
```

The listener uses `allowedRoutes` to authorize attachment from the application
namespace. No `ReferenceGrant` is needed for this attachment: the primary
backends are Services in the same namespace as the routes, and the TLS Secret
is in the Gateway namespace. Label only namespaces authorized to publish on
this listener. Check that the Gateway is `Programmed=True` and has an address.

## 3. Review edge policies

- **Streaming and SSE.** Set `timeouts: { request: 0s, backendRequest: 0s }` on
  the AI Gateway route and on the Workbot route if deployed. This disables those
  route deadlines, not Envoy's separate five-minute default `streamIdleTimeout`.
  Set `spec.timeout.http.streamIdleTimeout` in a `ClientTrafficPolicy` for the
  listener or in a `BackendTrafficPolicy` targeting an `HTTPRoute` to override
  it per route. Check load balancer and proxy idle limits and response buffering
  across the full path.
- **Large request bodies.** Envoy streams request bodies by default, without
  ingress-nginx's default 1 MiB body cap. For image-heavy prompts, test a 32 MiB
  or larger encoded request that the chosen model and application accept. To
  enforce a whole-body edge ceiling on a non-streaming request, use
  `BackendTrafficPolicy.spec.requestBuffer` with `BufferAndLimit`. It buffers
  the full body and rejects oversized requests with HTTP 413. `LimitOnly`
  sets the limit for filters that buffer without forcing full buffering. It is
  not a whole-body ceiling for requests that no filter buffers. See the
  [Envoy request buffering guide](https://gateway.envoyproxy.io/docs/tasks/traffic/request-buffering/).
- **Better Auth and SAML SSO.** Set `config.public.webOrigin` to the canonical
  HTTPS Web origin. The chart renders it as `DEN_BASE_URL`. Keep the split API
  origin and identity provider callback URLs aligned with the public hostnames.
  Preserve the original `Host` or `:authority`. Verify at the backend that the
  trusted edge supplies `X-Forwarded-Proto: https` and the expected public host
  in `X-Forwarded-Host` where used. Do not trust client-supplied forwarding
  headers. Strip or overwrite them at the trust boundary and verify that spoofed
  values cannot change the effective origin or redirect destination.

## 4. Render, install, and check route status

Copy the [standalone values example](../packaging/helm/openwork-ee/examples/values.gateway-api-envoy.yaml)
and replace the version, domains, owner email, and runtime Secret name. Keep
`config.public` URLs and explicit route hostnames aligned, and make sure the
certificate covers every hostname. Before installing, provision MySQL and the
[runtime Secret](../packaging/helm/openwork-ee/README.md#secrets)
in `openwork-ee`. For a fresh install, include a private
`DEN_INITIAL_ADMIN_BOOTSTRAP_CODE` for initial setup. Workbot is optional. Use
the commented route only after [configuring Workbot and its runner](../packaging/helm/openwork-ee/companions.md).

```bash
cp packaging/helm/openwork-ee/examples/values.gateway-api-envoy.yaml values.envoy.yaml
# Edit values.envoy.yaml before running the commands below.
chart=oci://ghcr.io/different-ai/charts/openwork-ee
version=REPLACE_OPENWORK_VERSION
helm template openwork-ee "$chart" --version "$version" -n openwork-ee -f values.envoy.yaml
helm upgrade --install openwork-ee "$chart" --version "$version" -n openwork-ee -f values.envoy.yaml
kubectl -n gateway-system get gateway public -o yaml
kubectl -n openwork-ee get httproute openwork-ee-den-web openwork-ee-den-api openwork-ee-inference -o yaml
```

Expect three routes targeting Den Web on `3005`, Den API on `8788`, and AI
Gateway on `8791`. For each route, inspect the `status.parents` entry for Envoy
Gateway and the `public` Gateway's `https` listener in `gateway-system`. Both
`Accepted` and `ResolvedRefs` must be `True` and their `observedGeneration`
must match `metadata.generation`. If status is missing or stale, check the
controller, namespace selector, listener name, and Service names and ports.

## 5. Verify and cut over

- **TLS and health:** Probe all hosts through the Gateway before moving DNS.
  Use `curl --resolve` with the Gateway IP and the real public hostname so the
  request uses the correct TLS SNI and validates the certificate. Check Den Web
  `/api/health`, Den API `/health`, and AI Gateway `/ready`.
- **Upload:** Send a supported 32 MiB or larger image-heavy request via the
  AI Gateway. Confirm it reaches the backend without HTTP 413 or a proxy
  timeout. If a ceiling is configured, test rejection above it separately.
- **SSE:** Run a streaming model request and, if installed, a Workbot request.
  Confirm events arrive incrementally and the stream survives the expected
  quiet intervals. Check for buffering with `curl -N` or a client event trace.
- **SSO:** Sign in with a staging identity through the Gateway, complete the
  SAML callback, and confirm session cookies and redirects use the canonical
  HTTPS origin. Repeat the edge header check with untrusted forwarded values.

For an existing release, merge the route settings into the current values
without changing its installation profile, application origins, or Ingress
settings. Keep Ingress and Gateway serving the same hosts on separate addresses.
Lower DNS TTL ahead of time and verify the Gateway using direct address overrides
while the Ingress still serves production. Switch DNS only after the staging
checks pass. Keep the old endpoint and TLS valid during the observation window
so you can restore the previous DNS records if checks fail. After the cutover
is stable, retire only the Ingress routes you no longer need.

## Other controllers

Consider Cilium Gateway API if the cluster already runs Cilium as its CNI, or
Istio if Istio is already deployed. Traefik Proxy OSS, kgateway, and cloud-managed
Gateway controllers are other options. Check their support for the route fields
and look up their policy equivalents. This guide covers Envoy Gateway only;
qualify other controllers with the same checklist.
