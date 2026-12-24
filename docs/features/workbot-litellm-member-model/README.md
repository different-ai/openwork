# LiteLLM member model routes in Workbot

Feature: `workbotLitellmMemberModel`. Always on in OpenWork Cloud; on by
default and configurable on self-hosted deployments. Owner: `openwork-bot`.

## What changes

LiteLLM teams can expose the same upstream model alias with different member
keys. Sync groups identical model sets together, but each team's issued keys
use separate credential sets. An organization Workbot selection contains the
credential set of the person who selected it.

When that exact selection is absent from the caller's usable models, Workbot
may use the caller's single authorized LiteLLM route for the **same model and
same model group**. Only the credential set changes. The runner receives that
route as its request model override and keeps the original conversation model.
The gateway still authorizes the caller's group, set, model and credential on
every inference request. No grant or upstream key is copied between teams.

No substitution occurs across groups, models, providers, or when several
routes are available. Exact selections take precedence. Other providers and
catalog listings are unchanged.

## Try it

1. Configure three LiteLLM teams with the same model alias and distinct backend
   mappings. Issue a key per team and sync models.
2. Select the first team's model for Workbot and sign in as a member of another
   team. On Cloud and on self-hosted with the default settings, sending should
   reach the backend chosen by that member's own team key.
3. On self-hosted, explicitly turn the feature off for the test organization
   and retry. The alternate route should fail the model access check, but the
   exact selected route should still work for members who have access to it.
   Restore the default before continuing.
4. With member routing active, revoke the member's model grant or credential.
   Sending must fail.
5. Give a member two alternate routes but not the selected route. Sending must
   fail rather than guess which backend to use.

On self-hosted, turning the feature off restores exact-selection checks on the
next turn, including resumed turns. Conversations and configured model IDs are
not rewritten. Members who only have an alternate team route will again receive
an access error.
