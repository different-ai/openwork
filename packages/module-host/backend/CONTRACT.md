# Backend protocol v1

The v1 descriptor defines the functions, inputs and outputs. The binding determines how a call reaches the service. Use [meetings.json](examples/meetings.json) as an example for the remote and workerd adapters. [Review an installation and generate a client](README.md#review-before-running) before connecting a service.

For an [outbound computer service](../../docs/extensions/computer-services.mdx), the computer polls Den over HTTPS at `POST /v1/computer-services/exchange`. Den uses the installed descriptor, not a live `/v1/describe` request. The poll returns a job containing a v1 call and a permission-only workspace view. Reply using the job ID, not `requestId`. The two endpoints, bearer direction, size limits and optional mutation described below apply to the remote and workerd adapters, **not** to that exchange. You can replace the connector implementation without changing Den if it still speaks the exchange protocol. Separate application streams are outside this contract.

## Two backend operations

Both calls require an operator-provisioned `Authorization: Bearer <backend token>`. The backend must authenticate this token before using the host's actor context. Never release it to clients. Use HTTPS for a remote service. Tests can use HTTP on a literal loopback address.

Use UTF-8 JSON without a byte order mark or repeated object keys. The limit is 1,048,576 bytes per request or response, including the envelope. Use `Content-Type: application/json`. Send the bearer only to the pinned service. Redirects are refused. The transport applies the same deadline while reading headers and body, with a default of 30 seconds. Do not return the credential, trusted environment or private diagnostics.

1. `GET /v1/describe` returns the descriptor itself as JSON. Give it `protocol`, `id`, `revision` and `functions`. Each function has `name`, `description`, `input`, `output`, `permissions` and `tool`. Use a new revision for an implementation change.
2. `POST /v1/invoke` accepts a JSON object of the following form. Only the host supplies the actor and the approved permissions. A function receives a named input object. Use the exact revision. Return a non-2xx status on failure and never include secrets.

```json
{
  "protocol": "openwork.backend.v1",
  "id": "meetings",
  "revision": "1",
  "name": "getMeeting",
  "input": { "id": "m1" },
  "requestId": "lookup-01",
  "actor": {
    "organizationId": "demo",
    "installationId": "office",
    "memberId": "alex",
    "actorId": "assistant",
    "kind": "agent"
  },
  "permissions": ["storage.read"]
}
```

Return exactly the matching request ID and the function result with HTTP 200 and `Content-Type: application/json`.

```json
{"requestId":"lookup-01","result":{"id":"m1","title":"Planning","notes":"Review the launch checklist."}}
```

The Python fixture returns `null` for an unknown ID in an authorized scope. An empty search returns `[]`. The Office operator can deny an ID before dispatch. Treat absent permission as a denial, never as a request to look up a different member.

## Names and schemas

Use the exact fields in [meetings.json](examples/meetings.json). Additional fields fail review. A descriptor must supply 1 to 128 functions.

- Use `openwork.backend.v1` as the protocol. The service ID matches `^[a-z][a-z0-9-]{0,63}$`. Use a new revision whenever the implementation changes. Revision, request ID and all authenticated actor IDs match `^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$`.
- Use lower camel case function names (ASCII, up to 64 characters). Avoid JavaScript reserved words, thenables and prototype names. Distinct names must produce distinct broker actions of at most 112 characters. Use plain descriptions of 1 to 1,024 characters without control or format characters.
- The host normalizes permission and required-key sets in sorted order. It preserves function and union order. Generate the digest with the review command. Reordering a service's functions can change its digest.
- Never use secrets in names, schema literals or descriptions. A reviewed declaration can generate public types. The wire accepts bounded JSON values only. Keys are nonempty, at most 128 characters, with no control characters, prototype keys or `toJSON`. A value is limited to 100,000 nodes, 64 levels and 10,000 items per array.
- Each schema object has at most 128 properties. Each union has 2 to 64 alternatives. The reader allows 24 schema levels and 4,096 schema nodes per descriptor. Runtime validation also caps traversal work across failed alternatives.

Use closed JSON Schema objects with `properties`, `additionalProperties: false` and an optional `required` list. Inputs are objects. Output and fields can also use strings, booleans, finite numbers, safe integers, null, homogeneous arrays with `items`, primitive `const` or `anyOf`. Unsupported keywords fail review. The payload limit is 1 MiB. Function names use lower camel case. Duplicate names and conflicting action names fail review.

## Review and policy

Supported permissions are `identity.read`, `storage.read`, `storage.write`, `blobs.read`, `blobs.write` and `models.generate`. They describe required resources. Operator policy must grant each capability and supply its binding. No keys, handles or ambient authority travel in the JSON. Restrict each backend's real storage and egress separately. The contract cannot enforce behavior inside another operator's process. The host refuses an unapproved descriptor, out-of-scope principal, missing or revoked binding or disabled feature.

A `tool: true` declaration makes a function eligible for separate review. Only selected reads can reach an agent. Retain the responsible member and the distinct actor. Data belongs to the organization, installation and member. Never take identity from function input. A person has `kind: "person"` and matching member and actor IDs. Tools retain `kind: "agent"`.

## Authorization and retries

The host reviews the declared contract and an operator policy separately. An operator must bind a pinned service and one guard for each declared resource. The policy binds **names**, so the operator must also verify the deployment behind each name. The service authenticates the host credential and enforces the actor and current record permissions independently.

- The host advertises the local intersection of active feature, bindings, scopes and selected tools. Discovery does not perform a remote request or decide record access. The first denied record must fail even if the function appeared in discovery.
- Before dispatch, the host rechecks the descriptor and current caller. A changed or invalid descriptor retires the installation. A network failure denies the request. A removed binding, disabled feature or revoked authorization denies results at the next check. Credential revocation and uninstall also cancel active host work.
- Selected tools and additional reads certified in the operator's `reads` run on every authorized retry. This includes a repeated request with the same ID. The adapter never serves a cached remote response after a record has changed or access has been removed.
- Other calls are treated as potentially effectful. The host records the dispatch and rejects a second attempt with `reconciliation_required` until the operator verifies the first outcome. V1 does not implement a reconciliation endpoint. Reusing an ID with different inputs is a conflict.
- Backends must deduplicate effects using service, revision, organization, installation, member, actor, function and request ID. Check that the input is unchanged. A timeout or cancellation can occur after an effect committed. Do not send a new request ID to retry an uncertain write.

## Host boundary

The internal JavaScript adapter implements `describe({signal})` and `invoke(call, {signal})`. The latter returns the unwrapped result. Clients use the existing authenticated `GET /v1/actions` and `POST /v1/call` paths. A reviewed reader such as `getMeeting` maps to `rpc-meetings.get-meeting@1`. The generated client hides action IDs. A workerd service receives Fetch requests at the same two backend paths. Neither transport needs the caller's OpenWork bearer token.

## Optional workspace view for an installed function

Only for a server binding with a matching `workspaces` entry (see the extension installation guide), the host adds a top-level `workspace` object to `/v1/invoke`. This object is **not** function input. Verify the operator bearer before using it. Reject a missing view if the function needs one. No workspace credentials travel over the wire.

```json
{
  "id": "12345678-1234-4123-8123-123456789abc",
  "installationRevision": 2,
  "collection": "notes",
  "permissions": ["create"],
  "write": false,
  "rows": []
}
```

`permissions` lists collection actions checked for this caller, not global entitlements. Without `read`, `rows` is always empty. With `read`, each visible top-level record has `id`, `revision` and `data`. `write` separately permits returning one `mutation` alongside `requestId` and `result`. Use `{ "id": "<new UUID v4>", "expected": 0, "data": { "text": "example" } }` to create, or a visible record's ID and positive revision to replace it. The host fixes the workspace, collection and author, checks the response and reauthorizes the caller before committing. A conflict or revocation rejects the call. The provider must not assume commit on sending its response. No direct calls, detached access, deletion or changes to sharing are authorized by this envelope.
