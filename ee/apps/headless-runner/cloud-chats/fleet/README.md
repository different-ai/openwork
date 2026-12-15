# Host Cloud chats on Render

The **Cloud chat fleet** workflow is manual, on `dev` only. It uses the `celld-production` environment. It does not grant access. Keep `cloudChats` off by default and enable it for the pilot organization only after the fleet and Den have gone live.

## Setup

Use the existing Render workspace and region of `api-private`. The workflow requires `RENDER_API_KEY`, `WORKERD_R2_ACCESS_KEY_ID`, `WORKERD_R2_SECRET_ACCESS_KEY` and the variables `WORKERD_R2_ENDPOINT` and `WORKERD_ARTIFACT_BUCKET`. Only the parent path of the artifact prefix is used. The chat catalog, leases and SQLite data have a separate `/cloud-chats` prefix. The node credentials need access to that prefix; a prefix is not a separate IAM boundary. Restrict access to the bucket and its publishers.

Set `WORKERD_CHAT_ORG_ID` to the pilot organization and `WORKERD_CHAT_MODEL_ID` to a member-accessible gateway alias. This is the default for new chats, not an override of an explicit selection. The Cloud catalog supports Chat Completions, Responses, Anthropic Messages and Google GenerateContent. Deploy the matching Den routes before rolling the worker. Supply three independent random 32-byte values encoded as hexadecimal through the environment secret store: `WORKERD_CHAT_CLUSTER_KEY`, `WORKERD_CHAT_CELL_TOKEN` and `WORKERD_CHAT_DEN_TOKEN`. Do not pass these as dispatch inputs. The deployment config contains a digest of the incoming credential, not a bearer. The worker can contact only loopback. A local relay sends requests for the approved organization to an exact set of private Den routes for model discovery, inference, context, skills, connector reads and Computers. Den rechecks membership, Web entitlement, flags and any Computer or model permissions.

## Upgrade from the single-model worker

The new send path includes a model ID and the worker uses new private callbacks. Do not mix that path with the old worker during a rollout. Check for active pilot turns, let them finish, and pause pilot access before deploying Den. Wait for the normal Den and Web rollout, then run `roll`. Run `connect` only for initial provisioning or changed settings. Restore one member first, verify an existing transcript, send a file and a follow-up, switch model families, and test a connector read with both decisions. Check the dashboard for failed runs and verify the account's visible catalog before restoring the original pilot scope. Do not broaden the global rollout.

## Operations

1. `gh workflow run cloud-chat-fleet.yml --ref dev -f action=check` builds the worker and tests two peers, model callbacks and fresh-disk recovery in an isolated CI prefix. The model and user are fixtures.
2. `action=provision` repeats the check and publishes the stable namespace. On first use it creates one private service, `chat-workerd`, with two `1c-2g` instances. It checks the Render deployment and two independent R2 leases. Inspect Render before retrying an interrupted creation. Never point this service at the artifact prefix.
3. Wait for the normal production deploy of Den to include the chat address support. `action=connect` configures only the four chat settings on Den and redeploys the currently live Den commit. It refuses a pending or older Den deployment. Avoid overlapping production rolls.
4. Enable the feature for the pilot organization, check a chat on `/cloud-chats`, reopen it and verify its reply and any files. Confirm the ordinary workspace still opens normally. No public chat worker or per-user VM is needed.
5. `action=status` checks Render and R2 without changing them. Use `action=roll` for a new worker revision: publishing a version alone does not update running processes. Keep the same service name, Durable Object class and prefix.

If a check fails, leave the flag off or turn off the pilot override. Do not delete the bucket or rotate credentials as a rollback. Roll back faulty code through `dev` and rerun `roll`. The private Render service continues to incur compute charges while it runs.
