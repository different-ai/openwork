# Provider credentials and chat recovery

OpenWork learns about a rejected key, an empty provider balance or an
expired sign-in when a real request fails. Opening the model picker or
saving a replacement makes no test request.

![A rejected shared key and an alternative from a different provider](continue.png)

**Change model** switches the selection without sending anything.
**Continue with…** submits one recovery request using the named alternative
for the failed turn. If delivery is uncertain, **Check status** reads the
chat without resending it.

## Who can fix the problem?

| Message | Next step |
| --- | --- |
| Key rejected | Replace your own key in AI Providers. An organization admin replaces shared or organization-issued keys. |
| Out of credit | The account owner adds credit with the provider. |
| Sign in again | Reconnect your own provider account. |
| Model not available | Choose a different model or request access. This leaves the key's status unchanged. |

In **AI Gateway → AI Providers**, an admin can open a provider, replace a
shared API key and choose **Save key only**. The model list, access grants
and provider status stay in place.

![An admin replaces the shared key without changing model access](replace-key.png)

## What changes on the server

The Gateway records a reason and observation time for the specific active
credential, owner and secret revision. A response from a previous revision
cannot mark a replacement. A verified successful request or a new credential
clears the warning. A generic HTTP status, a provider budget, rate limiting,
a timeout or a network failure is insufficient evidence of a rejected key.

Warnings keep the affected models visible and selectable. Automatic routing
and model cycling avoid them. Den checks the active subscribers' visible
credentials in batches every five seconds per replica. A revision change
refreshes the current member's inventory. Web subscriptions pause while
hidden; desktop uses the native provider plugin.

## Rollout and rollback

`modelCredentialHealth` starts off on Cloud and self-hosted deployments.
Apply the additive `chat_model_defaults_and_health` migration first. Deploy
all credential writers, including OAuth refresh, before enabling observations.
Then check the Gateway, Den API, Cloud runner and clients together in a pilot
organization. Automation owner alerts also require `notify`.

Use disposable credentials and two members. Verify rejection on the first
real turn, a single continuation, shared warning removal after replacement,
and isolation of a member's own credentials. Check inventory refresh latency
and database load. The browser journey is in
`evals/proofs/chat-model-defaults.proof.test.ts`; the database cases are in
`ee/apps/den-api/test/api/model-credential-health.api.test.ts`.

Disable the flag to stop recording and surfacing these warnings for the
organization. Preserve stored credentials and the additive schema. Check
any outstanding warnings before re-enabling.
