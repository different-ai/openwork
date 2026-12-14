# Choose who can use an AI provider

`providerAudience` · cloud and self-hosted · @benjaminshafii · off by default

With the flag off, the picker adds connections only on this device.

![Original device-only picker](before.png)

With the flag on, open Settings → AI Providers or choose Connect more providers from chat. Both start on Just for me. Personal connections do not require an OpenWork account. Organization overrides apply only after sign-in; the deployment rollout controls the signed-out flow.

[Open the Settings picker](personal.png)

![Add provider from chat](chat.png)

## My entire organization

People who are signed out can sign in or create an account and resume setup. No personal key is transferred. Den checks who can manage providers. Someone without permission sees who to contact. Providers requiring additional configuration use advanced setup in AI Gateway.

![Sign in before adding an organization provider](sign-in.png)

Select a provider and a test model. Pasting a key does not submit it. Test connection sends the unsaved key and model to Den's existing test endpoint. AI Gateway sends one short prompt which may cost a few tokens. A rejection or unavailable test blocks saving. A successful test applies to that key and model only; going back requires another test.

![Test an unsaved connection](team.png)

[Rejected key example](rejected.png)

## Choose access after the test

- **Add and open Den** saves an encrypted organization credential with no grants and opens that provider's editor. Pick models and grant access to people or teams there. Until then it won't appear in members' usable providers.
- **Add for everyone** explicitly grants all current and future organization members access to the provider's supported models. The provider account pays for usage. The success notification links to the same editor to change models and access.

![Choose models and people or add for everyone](access.png)

The settings list separates personal connections from organization providers. A provider's menu includes Manage models and access for managers. Existing personal credentials do not change. Turning off the flag restores the previous interface without changing stored keys or grants. Revoke grants in AI Gateway.

![Personal and organization providers](settings.png)
