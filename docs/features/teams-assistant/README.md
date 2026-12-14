# OpenWork in Microsoft Teams

- Feature: `teamsAssistant`
- Deployments: Cloud and self-hosted; off by default on both
- Owner: `benjaminshafii`

## What changes

Allowlisted members of one Microsoft Entra tenant can DM **OpenWork** or mention **@OpenWork** in a Teams channel where the app is installed. Den submits the task on behalf of the mapped OpenWork member to the shared headless runner. The bot posts visible progress and the result back in the originating thread or DM. **Stop** on the progress card requests cancellation of that run. Redis provides durable turn state; use a persistent instance shared by the Den replicas.

Ordinary messages use the shared runner. In a private DM, `/desktop <request>` asks a connected desktop to run the task if remote access is allowed. Teams waits up to 25 seconds for the result. For longer tasks or approvals, open the desktop session. Stop ends the wait, not the desktop task. Teams cards do not approve tool requests.

A channel reply is visible to people who can see that thread, even if they aren't on the bot's allowlist. The shared-chat instruction asks the model not to fetch private data, but does not restrict the member's connector grants. Use DMs for private tests and keep channel test data non-sensitive. The bot retains its own conversation with each requester, not the full Teams channel history. Responses over 4,000 characters are truncated. Worker attempts time out after one hour.

## Set up the pilot

1. Register a **single-tenant** Azure Bot for the pilot's Entra tenant and enable its **Microsoft Teams** channel. Set the messaging endpoint to the public Den API HTTPS URL ending in `/v1/teams/messages` (the bot sends `POST` requests there).
2. Configure the following on Den. Keep credentials in the deployment's secret store, not in the manifest or the repository.

   | Variable | Value |
   | --- | --- |
   | `DEN_TEAMS_BOT_APP_ID` | Bot's Microsoft App (client) ID |
   | `DEN_TEAMS_BOT_APP_SECRET` | Bot's client secret value |
   | `DEN_TEAMS_BOT_TENANT_ID` | Entra directory (tenant) ID for the bot and its users |
   | `DEN_TEAMS_BOT_ORGANIZATION_ID` | OpenWork organization that owns the pilot |
   | `DEN_TEAMS_BOT_BINDINGS` | JSON object mapping **lowercase Entra user object GUIDs** to OpenWork `userId` values in that organization, for example `{"11111111-1111-4111-8111-111111111111":"<openwork-user-id>"}`. This is the allowlist, not an email mapping or automatic account linking. |
   | `DEN_TEAMS_BOT_REDIS_URL` | Connection URL for the persistent Redis instance |

3. Use the Teams app template in `manifest/`. Set the bot ID in the manifest to the Microsoft App ID above, package the manifest with its icons, and upload and install the app for the pilot users and test team. Follow the tenant's custom-app policy.
4. In `/admin` › Features, enable `teamsAssistant` for the pilot organization on the target deployment. Keep it off for everyone else while verifying the pilot. The tenant and bindings are deployment configuration; turning on the flag for more organizations does not add more tenants.

## How to verify

1. From a bound account, DM the bot a harmless task and check that progress and the final answer appear in the DM.
2. In a test channel, send ordinary text without a mention and verify no reply. Then send the same harmless task with an explicit **@OpenWork** mention and check that progress and the answer appear under the originating message, not as a new channel post.
3. Start a test run that stays active long enough to use **Stop**. Click **Stop** as the requester and check that the run is cancelled in the runner. Send a test message from an unbound account and verify that it starts no run.

## Turning it off and what to watch

Turn off the organization override to stop new Teams runs for the pilot, or use **Turn off everywhere** for the affected deployment in `/admin` › Features. Turning it off doesn't remove the Teams app or messages already posted. Don't rely on the flag to cancel a run already in progress; check the runner for any active pilot runs.

Watch webhook authentication failures (`401`), an unconfigured route (`404`), enqueue failures (`503`), Redis availability, runner failures or stuck runs, and Teams reply delivery failures. A webhook acknowledgment alone is not proof of a run or a visible reply: confirm both in the runner and Teams before broadening access.
