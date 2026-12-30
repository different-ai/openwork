# Review browser

Two independently installed extensions share a member's Chromium tab. **Browser Lab** publishes the tab description, a live viewport and one read-only Cloud chat computer. **Review browser** adds a sidebar page with navigation and controls. The same Desktop or Web build loads both releases. Removing just the viewer leaves the separately approved computer available.

**Alpha.** Use a disposable organization and trusted code. The example runs a dedicated Chromium on the provider host. It never attaches to a member's browser or captures their desktop. Its default site is an interactive offline guide served by Playwright. No model or API key is needed for browsing.

## Try the provider alone

From the repository root with the workspace dependencies installed, install the workbench's pinned Playwright library if needed. Set `OPENWORK_TEST_CHROMIUM` to a Chromium executable with sandbox support.

```sh
npm --prefix examples/modules/workbench install --ignore-scripts --no-package-lock --workspaces=false
export OPENWORK_TEST_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node --test examples/modules/workbench/test/review-browser.test.mjs
```

The test starts a private loopback service, clicks a real link, types and saves an itinerary, and reads it through the computer API. It checks a second member's blank tab, read-only access, single control ownership, duplicate input, handback, closure and denial of navigation outside the allowed site.

## Prepare the two releases

Use a source checkout with Node 24. Run these commands from the repository root. Use your own organization ID and the pilot's **membership** ID. Verify both accounts have the `openworkModules` grant. Leave the global default off. The installer must be an owner or admin with Manage Agent Permissions. The installer can stay outside the audience.

```sh
demo=examples/modules/workbench/browser
cli=packages/cli/bin/openwork.mjs
out="$(mktemp -d)"
node "$cli" extensions build "$demo/provider" --out "$out/provider.json"
node "$cli" extensions build "$demo/client" --out "$out/viewer.json"
node "$cli" extensions review "$out/provider.json"
node "$cli" extensions review "$out/viewer.json"
```

Inspect both files and the separately deployed server source. The provider offers `describeTab`, a controllable `viewport` and only `read` on the computer. The viewer requests `describeTab`, `watch` and `control`. Neither release contains a token. For TypeScript declarations, run `extensions client "$demo/provider" --shared --out "$out/provider.d.ts"` and `extensions sdk --out "$out/openwork.d.ts"` with the same CLI. The viewer includes a generated copy of the provider declarations.

## Operator setup

On a disposable provider host, set `BROWSER_ORG` to the target organization ID. Supply a fresh service token in the server environment. For local testing, run the following in a private shell. The helper writes a new file with mode 0600 and prints both release digests. It never installs or enables anything.

```sh
export BROWSER_ORG="$ORG"
export BROWSER_TOKEN="$(openssl rand -hex 32)"
node "$demo/binding.mjs" "$out/provider.json" "$out/viewer.json" "$out/private-bindings.json"
node "$demo/server.mjs"
```

Compare the digests to the review output. The provider listens on `127.0.0.1:4327`. Configure Den's `DEN_EXTENSION_BINDINGS_FILE` with the absolute path to that private file **before** starting the local API. For existing installations, merge the single entry into the operator's private array and mount it on every replica. Keep tokens out of Git, terminal output and release files. For a separate host, put the loopback provider behind authenticated HTTPS and set `BROWSER_ORIGIN` to the exact origin before generating the binding. On managed OpenWork this requires operator participation.

The provider supports an optional `BROWSER_SITE` set to one operator-approved HTTPS origin without a trailing slash. Use a dedicated test environment with restricted network egress. The demo accepts same-origin GETs, blocks redirects, popups, downloads, service workers and WebSockets, and supplies no accounts or cookies. Request routing alone cannot isolate hostile pages. Use the offline site for the proof.

## Install and use

Use the signed-in CLI pointed at the matching Den. Set `PROVIDER_DIGEST` and `VIEWER_DIGEST` to the **release** digests you verified. The binding's descriptor digest is a separate value. Preview each installation with `--dry-run` if needed.

```sh
node "$cli" extensions install "$out/provider.json" --org "$ORG" --approve "$PROVIDER_DIGEST" --members "$PILOT"
node "$cli" extensions install "$out/viewer.json" --org "$ORG" --approve "$VIEWER_DIGEST" --members "$PILOT"
```

1. Refresh Web or restart Desktop as the pilot. Open **Review browser**. The live view starts in **View only**.
2. Choose **Take control**, click **Headland**, name an itinerary and press Enter. Try **Release control** and **Stop**. Reconnect in view-only mode to revisit the tab.
3. In a Cloud chat, explicitly select **Review browser (browser-lab)** and ask the agent to read `/shared/page.txt`. This requires a Web seat, Cloud chats, Computers, permitted computer work and a model. Model charges can apply. The agent sees the tab's visible text. It cannot type, run a shell or write to this computer.
4. An excluded teammate should see neither release. For a quick withdrawal, run `node "$cli" extensions audience browser-lab --org "$ORG" --none`. An active viewer disconnects. Selecting a previous computer ID cannot restore access. Use `--none` on `review-browser` to withdraw the sidebar too.
5. A new digest needs new operator approval. Replacing a provider invalidates old channels and selections. Repeat the review and binding steps, then refresh or restart. To roll back, approve the earlier release and its matching binding again.

The browser process has eight member slots, one controller per member and a short idle grace period. A closed view releases control. A lost connection can hold a provider lease for up to 30 seconds. An idle tab is disposed after 45 more seconds. Do not store important work there. `openwork dev` does not install a second release or a Cloud chat computer.

For the signed-in UI proof, run `pnpm evals:e2e extension-browser --local` with the repository's local proof prerequisites. That test uses a second Chrome and a narrow test provider for address navigation. The Playwright test above exercises the full browser implementation.
