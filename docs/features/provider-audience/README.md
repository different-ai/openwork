# Choose who can use an AI provider

Settings → AI Providers shows personal and organization connections together. In Cloud chats on the web, expand an organization provider to see its available models.

In a workspace, Add provider in Settings and Add a provider in the chat model picker open the same searchable list. Signed in, the picker has Personal and Organization tabs. Signed out, only personal providers are listed, with a link to sign in and add one for your organization. Personal connections do not require an OpenWork account. Organization overrides apply only after sign-in.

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

The settings list separates personal connections from organization providers. A provider's menu includes Manage models and access for managers. Existing personal credentials do not change. Revoke grants in AI Gateway.

![Personal and organization providers](settings.png)
