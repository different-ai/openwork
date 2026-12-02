# LiteLLM member model routes in Workbot

Feature: `workbotLitellmMemberModel`. Deployments: cloud and self-hosted.
Owner: `openwork-bot`. Off by default.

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
   team. With the feature off, sending fails the model access check.
3. Enable this feature for the test organization. Sending should reach the
   backend chosen by that member's own team key.
4. Revoke the member's model grant or credential. Sending must still fail.
5. Give a member two alternate routes but not the selected route. Sending must
   fail rather than guess which backend to use.

Watch model-access failures and inference errors during rollout. Turning the
feature off restores exact-selection checks on the next turn, including resumed
turns. Conversations and configured model IDs are not rewritten. Members who
only have an alternate team route will again receive an access error.
