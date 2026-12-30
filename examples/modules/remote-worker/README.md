# Remote module worker

This standalone Node.js MCP server implements a summary action on an author's host. It does not call a model provider. It asks OpenWork to run `models.request` using an alias reviewed in the manifest. OpenWork applies the member's model access and budget, then returns the model result to the worker to format for display. The worker never receives a provider key or a member's credentials. No OpenWork runtime or dependencies are installed on the worker.

## Run on loopback

From this directory with Node 24:

```sh
WORKER_MODEL_ALIAS=gwm_REPLACE_ME node server.mjs
```

`WORKER_MODEL_ALIAS` is a public identifier, not a key. Set it to a chat-completions-capable alias permitted in your test organization. The endpoint is `http://127.0.0.1:8787/mcp`. Use any MCP client that supports stateless Streamable HTTP with JSON responses. To check discovery directly:

```sh
curl -fsS http://127.0.0.1:8787/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Host separately and connect

- Put one worker per module behind an operator-managed TLS reverse proxy or private ingress reachable by your OpenWork deployment. Den cannot reach the loopback of a separate host. The sample endpoint has no authentication; do not expose it directly to the internet. Enforce caller authentication or network access controls at ingress, strip authorization headers before proxying to the worker, and disable request/response body logging. Use synthetic text until data handling has been reviewed.
- In OpenWork, register the ingress endpoint as a Connect MCP connection. Have an administrator review the dedicated `read_module_step` tool as read-only and allow it for the intended members. The MCP annotation is a hint, not proof of behavior or a grant of access. Bind only to a worker you trust to receive the declared action input and any approved primitive results.
- Replace `REPLACE_CONNECTION_ID` in both places in `openwork.json`, and set the listed alias to the same one configured on the worker. With modules enabled in the test org, use `openwork publish . --dry-run`, then publish explicitly. After member review, run the Library action or use `openwork modules run remote-summary summarize 'Example text'`. The result is displayed; it is not sent automatically.

Run each worker in its own operator-managed container or VM. This example image runs as an unprivileged user; the following local command also restricts filesystem writes, capabilities, privileges, CPU, memory, and PIDs and publishes the test port only on the host's loopback:

```sh
docker build -t openwork-remote-worker .
docker run --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=64 --memory=128m --cpus=0.5 \
  -p 127.0.0.1:8787:8787 -e WORKER_MODEL_ALIAS=gwm_REPLACE_ME openwork-remote-worker
```

For deployment, pin the base image by digest, use a private network with egress denied (the worker needs none), and allow only the authenticated ingress to reach the worker port. The loopback publish command alone does not deny container egress. Do not mount host directories, container sockets, service credentials, or secrets into the worker. Keep ingress credentials at ingress. Apply body, time, and rate limits there and keep the image patched.

## Step protocol

Connect transports each step as `tools/call` to the same manifest binding. Tool arguments always have `protocol: "openwork.module.remote.v1"`, `invocationId`, and `stepId`. OpenWork generates one random invocation ID per run and a fresh random step ID per call. Replies must echo all three fields exactly in MCP `structuredContent`. The MCP text content is only for generic clients, not a fallback for OpenWork.

| Direction | `kind` | Other fields |
| --- | --- | --- |
| OpenWork → worker (first) | `start` | `input: { action, text }` |
| Worker → OpenWork | `invoke` | `primitive` and its `args` object |
| OpenWork → worker (next) | `result` | `result`: JSON returned by the approved primitive |
| Worker → OpenWork (final) | `done` | `text`: string result |

A run permits at most four sequential primitive requests and five worker steps. The protocol caps serialized messages at 128 KiB; connector and primitive limits and the module run deadline also apply. A denied or failed step ends the run; it is not replayed. The worker cannot supply a destination for subsequent steps, impersonate another member, or expand the manifest's reviewed grants. The correlation IDs are not credentials. This sample is stateless: it does not log, save, or fetch invocation data, and has no callback to OpenWork.
