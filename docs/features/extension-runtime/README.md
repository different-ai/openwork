# Organization extensions v0.1

`extensionRuntime` is off by default on Cloud and self-hosted Den. A release
including migration `0262` and an updated client is the prerequisite. After
that, an administrator can install, replace and remove extensions while
people keep working. A backend can run on a different machine from either
the app or Den.

| Home, empty draft | Upload refused, Send still available |
| --- | --- |
| ![A confirmed desk lamp and the microphone in the composer](home.png) | ![An attachment refusal leaves the draft editable](blocked.png) |
| **Vocal studio, two recorded tracks** | **Removed, draft preserved** |
| ![Two gain controls, mix preview and WAV export](studio.png) | ![Original composer with the same draft](restored.png) |

## Try it with a disposable organization

Enable the flag for that organization. Use the existing signed-in Den client
with the test organization's scope for every call below. An owner or admin
with `agent_permissions.manage` reviews the full set. Never put access
tokens, upstream URLs, provider keys or executable code in a manifest.

1. Read `GET /v1/org/extensions/installation`. A new organization has
   `{"revision":0,"extensions":[]}`. Keep a copy for rollback.
2. Run `node examples/extensions/manifest.mjs mixer` to print two editable
   contributions. Add `{"id":"text-only","release":"one","attachments":"deny"}`
   to that array to prevent uploads. Review the entire array, including
   any existing extensions you want to keep.
3. Send `PUT /v1/org/extensions/installation` with
   `{"expectedRevision":0,"extensions":[...]}` using the revision just read.
   A successful write returns the next revision. On `409`, check pairing
   and read the current set before making another decision. Two simultaneous
   writes at the same revision cannot both win.
4. Open a new session as a member. Record Lead and Harmony, change the levels,
   preview, undo a take or save the mix as WAV. Takes are local, up to 30 s
   each. Save before changing the extension or leaving the session. Clicking
   a command inserts an editable draft. The model picker and Send remain
   OpenWork controls. A compatible dictation button occupies the send slot
   while the draft is empty. The other contribution changes Library and
   Artifacts layout without changing which items the member can open.
5. Restore the saved array with the **current** revision. To uninstall
   everything from a new trial, send `{"expectedRevision":1,"extensions":[]}`.
   An empty set keeps its revision. Removal does not contact the backend.
   The flag also switches off all contributions, including restrictions;
   enabling it again restores the saved set.

The client refreshes views about every three seconds and attachment hints
about every 1.5 seconds while enabled. Feature changes may take a minute to
appear. The server independently decides at the point of use. View failures
restore the stock UI. A missing, slow, invalid or untrusted policy response
blocks the upload. A local rule can only restrict existing authority.

## Run the backend elsewhere

On a second machine running Node 22+, start
`node examples/extensions/backend.mjs "$TEST_ORG_ID" 4982`. Keep stdin
open. It prints a public key and listens on loopback at `/mcp`. It uses a
fresh in-memory key and a simulated lamp. Restarting it requires reviewing
the new key and pairing again. It has no access to real devices or accounts.

For a local test, forward the port privately to the test Den host, e.g.
`ssh -NT -L 127.0.0.1:4982:127.0.0.1:4982 lab-host`. Use a deployment
that permits loopback test connections. For a hosted deployment, provision
an authenticated HTTPS MCP endpoint reachable by Connect under the normal
egress rules. The loopback sample relies on isolation; do not expose it
directly. Authenticate the caller at the endpoint and authorize device
operations there too: a signed **reply** proves the responder's identity,
not the caller's. A person granted access to an MCP connection may also be
able to call its tools outside the extension.

Register the endpoint in Connect and grant only the intended test members
access. The administrator must be able to pair. Take an allowed Gateway
model alias (`gwm_…`) from `GET /v1/inference-providers?scope=usable` as
the invoking member. A custom OpenAI-compatible model can be used without
a models.dev entry. Print either set:

```sh
node examples/extensions/manifest.mjs home "$CONNECTION_ID" "$PUBLIC_KEY" "$TEXT_ALIAS"
node examples/extensions/manifest.mjs mixer "$CONNECTION_ID" "$PUBLIC_KEY" "$TEXT_ALIAS" "$AUDIO_ALIAS" "$IMAGE_ALIAS"
```

Install the first as above. Release `one` denies attachments and shows a
desk lamp. Read the state, set it on, then set it off. The app checks
the actual state after a write. If uncertain, use **Check state** before
acting again. Replace the set with the second example: release `two`
allows uploads unless another rule denies them. Disconnecting the endpoint
now blocks uploads again. Remove it while disconnected to recover.

## Call OpenWork from a backend

Type "Where is Export?" and choose **Model tools → Studio guide**. This
shares the draft and answer with the paired endpoint. In
[`backend.mjs`](../../../examples/extensions/backend.mjs) the editable
function awaits `models.generate(prompt)` and formats the result. No
OpenWork credential is installed on that machine.

```js
async function explain(question, models) {
  const text = await models.generate(`Use the manual: Export is in File > Export. ${question}`)
  return `Studio guide: ${text.trim()}`
}
```

The client reads `GET /v1/org/extensions` and posts
`{"revision":1,"tool":"guide","prompt":"Where is Export?"}` to
`/v1/org/extensions/run`. The principal comes from the session. Den finds
the reviewed tool, resolves that member's model and sends `models.prepare`
to the endpoint. It receives a signed prompt, checks the revision again
and makes **one** Gateway request. `models.complete` returns the model text
to the same invocation. The final signed text and Gateway request reference
go back to the caller. A failed continuation is not retried: the generation
may already have incurred a charge. The sample keeps up to 32 continuations
in memory for 95 seconds; Den bounds the whole request to 90 seconds.

| Operation | Authority and data |
| --- | --- |
| `text` | OpenAI-compatible chat or Responses; one configured alias. Only `backend:true` sends the draft and model answer to the endpoint. |
| `audio` | `wavBase64` plus a prompt, mono PCM16 at 16 kHz, at most 30 seconds. Requires attachment admission and a model that accepts inline `input_audio` in chat completions. |
| `image` | One PNG via `images/generations`. Also available to MCP through discovery of the installed tools and `POST /v1/org/extensions/images` with `revision`, `tool`, `prompt`. No URLs, audio or remote continuations. |
| Switch | `POST /v1/org/extensions/switch` with `revision` and `toggle`; include explicit Boolean `value` to set. A failed write may have taken effect. No automatic retry. |
| Attachment | `GET /v1/org/extensions/attachments/decision` is a UI hint. Admission covers managed inbox, structured engine requests and Cloud chat sends. No file name, bytes or prompt goes to the policy. |

Audio and image content stays between the member, Den, Gateway and model
provider. Gateway records reported usage and applies its existing pricing
and limits. Unaccountable image passthrough is refused where limits require
accountable requests. A model's support for a particular media format still
depends on its provider. There is no multipart or realtime stream here.
The API returns `output.contentBase64` and `output.mimeType` for PNGs.
MCP sends image content separately from the text. Its normal preview
conversion can resize and recompress images over 1 MiB.

## Implement the wire contract in another language

Use the existing Connect MCP transport. Implement read-only `extension_step`
and, for switches, non-destructive, idempotent `extension_switch`. Both
receive `{challenge: string}`. Parse the JSON for validation but sign the
original UTF-8 string, a newline and the result string with Ed25519. Return
`structuredContent: {value, signature}` with unpadded base64url signature.
The public key is SPKI DER in unpadded base64url. Reject unexpected tenants,
extensions, versions, releases, operations, tool names and switch IDs.

Every challenge carries `version:1`, `organization`, `extension`, `release`,
`endpoint` (connection ID), `revision`, a fresh `nonce` and `point`.
`pair` returns `ready`; Den pins a SHA-256 digest of the Connect URL.
`attachments.add` must return `pass` within the shared 900 ms policy
deadline to proceed. `switch.read` and `switch.set` return `on` or `off`.
Both model steps carry `tool` and the same `invocation`; prepare includes
`prompt`, complete includes `text`. No callback URL or bearer token is
accepted. Connection grants, tool permissions and provider annotations apply.
Where a Cloud tool rule requires approval, the extension refuses the step.
Background checks cannot request or consume a person's one-time approval.

See the [strict schemas](../../../packages/types/src/extension-manifest.ts)
and [trusted host bindings](../../../packages/types/extension-points.md).
Runtime views are data rendered by OpenWork components. Manifests cannot
install JavaScript, arbitrary HTML, CSS or permission handlers into the
page. A new native slot still needs a host adapter. Use the existing
sandboxed artifact renderer for custom application code.

## Deferred: independent agent loops

The current continuation ends after one model call. To let another harness
own the loop, introduce a revocable run identity bound to organization,
member, installation revision, permitted operations, spend ceiling and
expiry. The backend should own its prompt templates and versioned memory;
OpenWork should broker model calls, tool approvals and durable receipts.
Checkpoint each step by run and sequence number. Resume from a stored
receipt rather than replaying writes. A Stop, revoked grant or removed
installation must prevent the next dispatch. Scope memory by tenant,
member and extension, with explicit export and deletion. Continuous
microphone or screen access needs separate foreground consent, capture
limits and a visible stop control. These are design requirements, not
callable v0.1 APIs.
