# Default model for new chats

In **Settings → Preferences → Default model**, choose a model or select
**Use my team's default** to clear the choice. You can also use **Make my
default** in the chat model picker. Changes apply to new chats. Switching
models in a chat leaves the saved settings alone.

![A member chooses a model in Preferences](preferences.png)

An organization model follows the member across desktop and web in that
organization. Signed-out desktop choices and models available only on one
device stay in that device's profile. Members keep access to OpenWork Free
when paid options become available, subject to the existing Free policy.

## How OpenWork chooses a model

1. An explicit selection in the current chat.
2. Everyone's model, if locked.
3. Project, then workspace, then personal settings.
4. A team default if the member's teams with defaults agree, then Everyone's
   default. An ordered desktop preference replaces the single choice at its
   own scope. Existing spend limits apply.
5. The deployment's configured model, then an available fallback.

OpenWork skips automatic choices that are unavailable or have a
[credential warning](../model-credential-health/README.md). It explains the
change in the composer and preserves the saved choice. An inaccessible
locked model requires a manual choice. A locked model with a warning stays
selected and the member can switch.

If the Cloud model list is temporarily offline, an existing chat can keep
using its saved model. Starting a chat, changing models or using a
Persistent mode requires a current model list. Losing access also blocks
follow-ups on that model.

## Set a starting model for Everyone

In **Members → Teams → Everyone → Models**, choose the default and turn on
**Lock the starting model**. This pauses team, personal, workspace and
project defaults. Unlock to restore them, or use **Undo** after a change.
The lock grants no additional model access. It does not change existing
chats, Slack, Workbot, routines or Automations. A registered computer uses
its own model settings.

![Everyone's default model and lock in the Models tab](everyone.png)

## Rollout and rollback

`chatModelDefaults` starts off on Cloud and self-hosted deployments. Apply
the additive `chat_model_defaults_and_health` migration before starting
the updated Den API and Gateway. Existing rows start unlocked. Deploy the
Cloud runner first so it can verify requests to keep a saved model during
an outage. Update the Den API, Gateway, dashboard and clients before
enabling a pilot organization. Older clients can still apply their local
defaults, so check client versions before relying on the lock.

For the pilot, check the current team defaults, ordered preferences, model
access and Free eligibility. Use two members: save a personal choice, reload,
verify the other member's setting, lock and unlock Everyone's model, then
check the first turn and an explicit switch. Confirm that saving makes no
inference request. `evals/proofs/chat-model-defaults.proof.test.ts` exercises
these settings against a disposable organization.

Disable the flag for the pilot to return to the prior selection policy.
Leave the schema and saved choices in place. Review any saved lock before
re-enabling the feature.
