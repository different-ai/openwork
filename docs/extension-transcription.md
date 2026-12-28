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
{"text":"Morning","requestId":"request_1","revision":"clips-1","priceMicroUsd":20000}
```

Use the request ID for support. The result confirms the response and
quoted fee, not durable settlement. On an uncertain result, check usage
before retrying. A provider HTTP 200 can incur the fee even if delivery fails.
These checks govern this host route. A client with independent Gateway
credentials must obtain its own recording consent.

## Use the desktop microphone

The Electron host provides the confirmation callback. Add this desktop
module next to `apps/app/src/react-app/kernel/mods/kit.ts` and include it
in `installed.ts`. Select only one dictation service. Rebuild the desktop,
the embedded server and the Gateway with their respective modules.

```ts
import { defineExtension } from "./kit.js";
import { gatewayDictation } from "../gateway-dictation";

export default defineExtension({
  id: "short-audio", version: 1,
  contributes: {
    "desktop.dictation": [{
      key: "short-audio", version: 1, selected: true, value: gatewayDictation(),
    }],
  },
});
```

Sign in and click the microphone. Stop before 30 seconds. Stop closes
the microphone and passes the clip to the local embedded server. The
desktop asks whether to send that recording to the displayed provider
through the Gateway. **Discard** is the default. The separate **Send
audio** choice can incur the displayed fee. It does not send a message.
Review the transcript and send the draft yourself.

While recording, use the cross or Escape to discard the clip. At the
limit the recording is discarded. A draft edit, account change or hidden
window cancels an active take. Canceling after provider dispatch cannot
recall the recording or reverse a charge. Remove the desktop selection
and rebuild to restore system dictation.

The following captures use the desktop text composer in Chromium with a
synthetic microphone input and simulated dialog decisions and provider:

![Before recording](evidence/dictation-ready.png)
![Recording with Send disabled](evidence/dictation-recording.png)
![Approved words in an editable draft](evidence/dictation-draft.png)
