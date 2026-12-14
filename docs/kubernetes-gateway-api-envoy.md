# How to expose OpenWork EE with Envoy Gateway

This guide shows you how to expose OpenWork EE through Envoy Gateway using the
Helm chart's opt-in `HTTPRoute` resources, verify traffic in staging, and cut
over from an existing Ingress.

> Live-cluster Envoy Gateway qualification is pending a follow-up smoke
> workflow. Complete the staging verification steps in this guide before
> switching production DNS.

## Prerequisites

- A Kubernetes cluster within the [Envoy Gateway compatibility matrix](https://gateway.envoyproxy.io/news/releases/matrix/)
  (`v1.34` through `v1.37` for Envoy Gateway `v1.10`).
- Envoy Gateway `v1.10.1` with Gateway API `v1.6.1` Standard CRDs installed.
  The main Envoy Gateway Helm chart installs Experimental channel CRDs by
  default; for the Standard channel, install CRDs with `gateway-crds-helm` and
  `--set crds.gatewayAPI.channel=standard`, then install Envoy Gateway with
  `--set crds.enabled=false` per the
  [Envoy Gateway Helm install guide](https://gateway.envoyproxy.io/docs/install/install-helm/).
  If the cluster already has Gateway API CRDs, confirm their owner, version,
  and channel before changing them.
- A `GatewayClass` named `envoy` with
  `spec.controllerName: gateway.envoyproxy.io/gatewayclass-controller` showing
  `Accepted=True`.
- External MySQL and the OpenWork
  [runtime Secret](../packaging/helm/openwork-ee/README.md#secrets) provisioned
  in the `openwork-ee` namespace. For a fresh install, include a private
  `DEN_INITIAL_ADMIN_BOOTSTRAP_CODE`.
- A TLS certificate covering your public Den Web, Den API, and AI Gateway
  hostnames, stored as Secret `openwork-public-tls` in `gateway-system`.

For the full list of chart routing options and validation rules, refer to the
[Gateway API (`HTTPRoute`) chart reference](../packaging/helm/openwork-ee/README.md#gateway-api-httproute).

## 1. Create the platform Gateway

Create the `gateway-system` and `openwork-ee` namespaces if they do not exist,
then label only the application namespace authorized to attach routes to this
listener:

```bash
kubectl label namespace openwork-ee openwork.example.com/public-gateway=enabled
```

Apply the Gateway manifest in `gateway-system`:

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

Confirm the Gateway reports `Programmed=True` and an assigned address:

```bash
kubectl -n gateway-system get gateway public -o yaml
```

No `ReferenceGrant` is needed here because the TLS Secret lives in
`gateway-system` and each route targets a Service in `openwork-ee`.

## 2. Render, install, and check route attachment

Copy the [standalone Envoy Gateway values example](../packaging/helm/openwork-ee/examples/values.gateway-api-envoy.yaml)
and replace the image version, hostnames, owner email, and Secret name. Keep
`config.public.*` URLs, explicit route `hostnames`, and TLS certificate SANs
aligned. If you also run Workbot, enable the commented `workbot.httpRoute`
block only after [configuring Workbot and its runner](../packaging/helm/openwork-ee/companions.md).

```bash
cp packaging/helm/openwork-ee/examples/values.gateway-api-envoy.yaml values.envoy.yaml
# Edit values.envoy.yaml before running the commands below.
chart=oci://ghcr.io/different-ai/charts/openwork-ee
version=REPLACE_OPENWORK_VERSION
helm template openwork-ee "$chart" --version "$version" -n openwork-ee -f values.envoy.yaml
helm upgrade --install openwork-ee "$chart" --version "$version" -n openwork-ee -f values.envoy.yaml
kubectl -n openwork-ee get httproute openwork-ee-den-web openwork-ee-den-api openwork-ee-inference -o yaml
```

Check that the release creates three routes targeting Den Web (`3005`), Den API
(`8788`), and AI Gateway (`8791`). In each route's `status.parents` entry for
the `public` Gateway's `https` listener in `gateway-system`, confirm both
conditions are `True` at the current `metadata.generation`:

- `Accepted=True`
- `ResolvedRefs=True`

If either status is missing or stale, check the controller logs, namespace
selector label, listener `sectionName`, and Service names and ports.

## 3. Configure optional Envoy edge policies

Apply only the policies your deployment needs:

- **To keep long streaming or SSE connections alive past five minutes:** Keep
  `timeouts: { request: 0s, backendRequest: 0s }` on the AI Gateway route (and
  on the Workbot route if enabled), then raise Envoy's separate
  `spec.timeout.http.streamIdleTimeout` (default `5m`) via a
  `ClientTrafficPolicy` on the listener or a `BackendTrafficPolicy` on the
  route. Verify idle timeouts and response buffering on any upstream load
  balancer in front of Envoy.
- **To enforce a whole-body request size ceiling with HTTP 413 rejection:**
  Envoy streams request bodies by default without an ingress-nginx 1 MiB cap.
  If you want a hard whole-body edge cap on a non-streaming route, attach a
  `BackendTrafficPolicy` with `spec.requestBuffer` mode `BufferAndLimit`. See
  the [Envoy Gateway request buffering documentation](https://gateway.envoyproxy.io/docs/tasks/traffic/request-buffering/)
  for `BufferAndLimit` versus `LimitOnly` behavior.
- **To protect Better Auth and SAML SSO redirects:** Keep
  `config.public.webOrigin` set to the canonical HTTPS origin (`DEN_BASE_URL`),
  preserve the public `Host` header, and configure your edge trust boundary to
  strip or overwrite untrusted client `X-Forwarded-Proto` and
  `X-Forwarded-Host` headers.

## 4. Verify traffic in staging

Run all four checks against the Gateway IP before changing DNS:

1. **TLS and health:** Use `curl --resolve <host>:443:<gateway-ip>` so TLS SNI
   and certificate validation use the real hostname. Confirm HTTP 200 on Den
   Web `/api/health`, Den API `/health`, and AI Gateway `/ready`.
2. **Large uploads:** Send a 32 MiB or larger encoded image-heavy request
   through the AI Gateway and confirm it reaches the backend without HTTP 413
   or a proxy timeout. If you configured a size cap, confirm an oversized
   request returns HTTP 413.
3. **Streaming and SSE:** Run a streaming model request (and a Workbot request
   if installed) with `curl -N` or a client trace. Confirm events arrive
   incrementally without buffering and survive expected quiet intervals.
4. **SAML SSO and forwarded headers:** Sign in with a staging account through
   the Gateway, complete the callback, and confirm cookies and redirects stay
   on the canonical HTTPS origin. Repeat with spoofed `X-Forwarded-Proto` and
   `X-Forwarded-Host` headers and confirm the effective origin does not change.

## 5. Cut over from an existing Ingress

If you are migrating an existing release from `Ingress` to `HTTPRoute`:

1. Merge the `httpRoute` and `inference.httpRoute` settings into your existing
   values file without changing `installationProfile`, `config.public.*`, or
   existing `ingress.*` settings.
2. Run `helm upgrade` so both Ingress and Gateway serve the same hosts on
   separate external addresses.
3. Lower DNS TTL ahead of the window and complete step 4 against the Gateway
   address while Ingress continues serving production traffic.
4. Point DNS records to the Gateway address and keep the previous Ingress and
   TLS configuration intact during the observation window so you can revert DNS
   if checks fail.
5. Once traffic is stable, disable only the Ingress routes you no longer need.

Using a different Gateway API controller? Consult the
[Gateway API (`HTTPRoute`) chart reference](../packaging/helm/openwork-ee/README.md#gateway-api-httproute)
for controller-neutral route settings and run step 4 against your controller's
equivalent policies.
