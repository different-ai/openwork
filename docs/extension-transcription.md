# Transcribe one approved recording

Set up the [Gateway transcription model](../ee/apps/gateway/README.md)
first. The embedded server can use the same signed-in member and model
grant as other Gateway calls. It needs a trusted host that can ask the
person before sending each clip.

Add a module to `apps/server/src/mods` and import it in `installed.ts`:

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "short-audio", version: 1,
  contributes: {
    "models.transcribe": [{
      version: 1,
      organizationId: "<organization ID>",
      inferenceProviderId: "<saved provider ID>",
      modelId: "local-transcriber",
      denOrigin: "https://api.example",
      gatewayOrigin: "https://gateway.example",
      upstreamOrigin: "https://speech.example",
      revision: "clips-1", priceMicroUsd: 20_000,
    }],
  },
});
```

Use one target per organization. The three origins have no trailing slash.
The last is the origin of the saved provider endpoint. Rebuild the server.
An embedder can also pass `transcriptionTargets` at startup.

Supply `confirmTranscription(clip, signal)` to `startEmbeddedServer`.
Show the organization, destination, model, duration, language if present,
and fee. Resolve to `true` only for an explicit decision on that recording.
Dismiss the prompt on abort. The callback receives metadata, never audio
or credentials. Without it, even automatic approval mode refuses the call.

After a person chooses to record, the host can POST one mono 16 kHz PCM16
WAV (standard 44-byte header, at most 30 seconds) to
`/experimental/models/transcribe` on the embedded server. Send `Content-Type:
audio/wav`, the host token and optionally `X-OpenWork-Language: en`. No
query parameters, client tokens, model selectors or caller approvals.
Keep the host token inside the trusted desktop. Without a binding there
is no route. A read-only server refuses requests.

The server checks the active session before and after approval, after Den
connect and before returning the result. It sends the approved fee, revision
and provider origin to the Gateway for comparison. It accepts one clip at a
time with a 60-second deadline and never follows redirects or retries.

```json
{"text":"Morning","requestId":"0123456789abcdef0123456789abcdef","revision":"clips-1","priceMicroUsd":20000}
```

Upgrade the Gateway first. The server requires a recorded charge with
the approved price and revision. On `transcription_unconfirmed`, use
`details.requestId` when present to [check the recording charge](../ee/apps/gateway/README.md#check-a-recording-charge)
with the original Gateway identity. A provider HTTP 200 can incur the fee
even if delivery fails. Do not resend the recording to check the charge.
These checks govern this host route. A client with independent Gateway
credentials must obtain its own recording consent.
