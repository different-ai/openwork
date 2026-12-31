# Choose who can use an AI provider

`providerAudience` · included on Cloud · opt-in on self-hosted · @benjaminshafii

On self-hosted deployments with the flag off, the picker adds connections only on this device.

![Original device-only picker](before.png)

On Cloud or after enabling the feature on a self-hosted installation, open Settings → AI Providers or choose Add a provider from the model picker in chat. Both open the same searchable list. Signed in, Personal and Organization are tabs, and settings opens the picker on the tab you were viewing. Signed out, only personal providers are listed, with a link to sign in and add one for your organization. Personal connections do not require an OpenWork account. Organization overrides apply only after sign-in; the deployment rollout controls the signed-out flow.

![Add provider from chat](chat.png)

## My entire organization

People who are signed out can sign in or create an account and resume setup. No personal key is transferred. Den checks who can manage providers. Someone without permission sees who to contact. Providers requiring additional configuration use advanced setup in AI Gateway.

![Sign in before adding an organization provider](sign-in.png)

Select a provider and a test model. Pasting a key does not submit it. Test connection sends the unsaved key and model to Den's existing test endpoint. AI Gateway sends one short prompt which may cost a few tokens. A rejection or unavailable test blocks saving. A successful test applies to that key and model only; going back requires another test.

![Test an unsaved connection](team.png)

[Rejected key example](rejected.png)

## Choose access after the test

The desktop reuses Library sharing's **Add team** and **Add person** menus. Nobody is selected initially, including the owner. Team grants follow future membership. **Everyone in the organization** is a separate, explicit choice, off by default.

Only the tested model is selected initially. Search **Models they can use** to change the selection, or opt in to all current and future supported models. Saving requires an audience and at least one model. Den stores the encrypted credential and grants together. The confirmation names the recipients and models without opening a browser. The provider account pays for usage.

![Choose a team directly in OpenWork](access.png)

![Select specific models](models.png)

The settings list separates personal connections from organization providers. A provider's menu includes Manage models and access for managers. Existing personal credentials do not change. Turning off the flag restores the previous interface without changing stored keys or grants. Revoke grants in AI Gateway.

![Personal and organization providers](settings.png)
