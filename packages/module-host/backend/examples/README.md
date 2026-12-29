# A Python backend for OpenWork

This local experiment runs [meetings.py](meetings.py) with the Python 3 standard library. It reads [meetings.json](meetings.json) directly. There is no Python SDK or cloud account to configure.

From the repository root with Node 24.24, workspace dependencies and Python 3 installed, run

```sh
cd packages/module-host/backend
node cli.mjs review examples/meetings.json
node --test test/python-service.test.mjs
```

The test starts Python on a temporary loopback port, compares live discovery with the offline review, calls both functions, checks denials and attribution, then stops the service. To inspect the service yourself, start it from the same directory.

```sh
export OPENWORK_BACKEND_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
python3 examples/meetings.py &
backend_pid=$!
```

Copy the first stdout line into `node cli.mjs review <origin>` in that shell. Stop the service with `kill "$backend_pid"` and clear the test credential with `unset OPENWORK_BACKEND_TOKEN`.

## Check a second implementation

Use this test only against a disposable service you operate with the same **synthetic** records and permissions. The credential authorizes requests as the fixture identities. Check the service origin before sending a credential to it. You can also use the Python process above. Run in the same directory and shell with its token set.

```sh
printf 'Backend origin > '
read -r origin
node cli.mjs plan "$origin" examples/office.json
```

Verify the live plan against `node cli.mjs plan examples/meetings.json examples/office.json`. Inspect the endpoint and code independently. The descriptor digest approves generation. For this test enter the **installation digest** from the plan's top-level `digest`.

```sh
printf 'Approved installation digest > '
read -r approval
node examples/check.mjs "$origin" "$approval"
```

Expected output follows.

```json
{"functions":["searchMeetings","getMeeting"],"tools":["meetings_getMeeting"],"revoked":true}
```

The test runs the generated TypeScript client against your service through the OpenWork broker. It looks up `planning` and reads `m1` as Alex. It calls the same reader through the existing MCP server with a delegated agent, then checks that a revoked grant cannot call it. The test uses no model. Only the synthetic identifiers above appear in the summary. Inspect the service's own audit log for two person calls and one agent call.

For a private workerd service, pass `workerdBackend({service, token})` to `checkMeetings(backend, approvedDigest)` from a Node host with access to the Fetcher. The [native worker test](../workerd/README.md) demonstrates the Fetcher protocol inside workerd using a separate echo fixture.

## Porting the example

1. Authenticate the operator bearer token before accepting either request. Serve the reviewed JSON at `GET /v1/describe`. Change the revision when the implementation changes.
2. At `POST /v1/invoke`, check the [envelope](../CONTRACT.md), revision, named input, authorized actor and granted resources. Use the host's organization, installation and member to select the records. Keep the delegated actor distinct for audit.
3. Return exactly `{requestId, result}` as JSON with status 200. Echo the opaque ID unchanged. Use a non-success status for failures and keep private diagnostics out of responses.

This fixture grants only `storage.read` to member `alex` and agent `assistant` acting for Alex in `demo/office`. A search for `planning` returns the summary of synthetic note `m1`. Only `getMeeting` returns its notes. Successful calls write actor, function and request ID to stderr. The read-only in-memory data and fixed grants are for testing. A deployment needs real scoped storage, live authorization and a protected service endpoint.
