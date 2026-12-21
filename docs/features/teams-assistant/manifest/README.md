# Install @OpenWork in Microsoft Teams

This is a custom app package for **one Microsoft Entra tenant**. Users can message OpenWork directly in a personal chat. In a standard team channel or a group chat, they must select `@OpenWork` from the mention picker. The package requests no Microsoft Graph message-read permissions or Teams resource-specific consent (RSC), including `ChannelMessage.Read.Group` and `ChatMessage.Read.Chat`. Do not add them: this bot does not need unmentioned messages or conversation history.

## 1. Configure the bot and endpoint

1. In the target tenant, register an app for **Accounts in this organizational directory only**. Create or configure an [Azure Bot](https://learn.microsoft.com/en-us/azure/bot-service/bot-service-quickstart-registration) with app type **Single Tenant**, using that registration's Application (client) ID and Directory (tenant) ID. Set the bot display name to **OpenWork** and enable its **Microsoft Teams** channel.
2. Deploy the OpenWork Teams assistant configured for the same tenant and bot. Keep the bot's client secret in server-side configuration only. In the Azure Bot's **Configuration**, set **Messaging endpoint** to `https://<OpenWork API host>/v1/teams/messages`. Azure Bot Service sends authenticated `POST` requests to that public HTTPS endpoint. The endpoint is not a field in `manifest.json`.

## 2. Build the ZIP

1. Copy `manifest.json`, `color.png`, and `outline.png` to a staging folder. Edit the copy of `manifest.json`:
   - Replace the top-level `id` (`11111111-1111-4111-8111-111111111111`) with a new GUID for the **Teams app package** (for example, from `uuidgen`). Keep it stable across updates, and increment `version` for each updated package.
   - Replace `bots[0].botId` (`22222222-2222-4222-8222-222222222222`) with the **Application (client) ID** from Azure Bot configuration. Do not use the tenant ID or the Entra object ID. Do not leave either placeholder in a package you upload.
2. Use the supplied PNGs, both based on the existing [OpenWork Workbot icon](../../../../ee/apps/workbot/src/client/public/icon-192.png). If replacing them, keep `color.png` **192 × 192**, full-color and square, with no baked-in rounded corners and the mark inside the centered **120 × 120** safe area. Keep `outline.png` **32 × 32**, with a white mark on a transparent background. See [Microsoft's icon requirements](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/design/design-teams-app-icon-store-appbar).
3. From the staging folder, create a fresh ZIP with exactly these three files at its root, not the enclosing folder. No credentials belong in the archive.

   ```sh
   zip openwork-teams.zip manifest.json color.png outline.png
   unzip -l openwork-teams.zip
   ```

## 3. Upload and verify in the target tenant

- **Pilot:** In the Teams client, go to **Apps → Manage your apps → Upload an app → Upload a custom app**, select the ZIP, and add OpenWork to the intended scope. This option requires a Teams policy that permits custom app upload for the tester.
- **Organization catalog:** A Teams admin can upload the ZIP under **Teams admin center → Teams apps → Manage apps** and make it available to the intended users. Uploading makes the app available subject to policy; it does not install it into every team or chat.
- **Smoke test:** Open the bot's personal chat and send a direct message. Add the app to a test team and a test group chat, then select `@OpenWork` and send a test prompt in each. Expect a reply for both mentions and no reply to ordinary messages that do not mention the bot in either shared scope.

See Microsoft's [custom app upload instructions](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/apps-upload) for tenant policy and upload steps.
