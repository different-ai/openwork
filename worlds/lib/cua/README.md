# Cua Linux placement

`--place cua` is opt-in. It creates one disposable Ubuntu 24.04 ARM64 microVM per world on an Apple silicon Mac. No Daytona or Freestyle credentials, Cua relay account, or public preview service are needed. Use it only with a trusted host and trusted revisions. The runner uses the Cua CLI, not the Studio's shared MCP key. It needs your own access to the host.

## Start a world

Use Node 24.24.0+ (24.x) and the repo's pnpm. On a local Mac, put `cua` on PATH. For a remote Mac, use an existing trusted SSH login with `~/.local/bin/cua` installed there. The host needs `cua runtime doctor` to show `vz` as ready, 6 CPUs, 10 GB of guest RAM, disk headroom for a 16 GB guest plus runtime caches, and Internet access. Only use a dedicated host or an account approved for this. A developer with shell access is not restricted to the sandbox by the MCP gateway.

```sh
export OPENWORK_CUA_SSH=dev@studio  # omit for a local Cua host
pnpm world plan preview-full --place cua
pnpm world up preview-full --place cua --stage demo --seed workspace --detach -- --all-features
pnpm world outputs preview-full --stage demo
pnpm world down preview-full --stage demo
```

Keep the machine that started the world awake. Ports are forwarded to **127.0.0.1 on that machine**, not to a public hostname. Open the `preview` link there. The desktop uses noVNC; `denWeb` is the Den UI. `world outputs ... --reveal` includes the disposable test password and private CDP address; do not share that output. The noVNC and local service ports trust local processes, so use a private workstation. The SSH client will not accept an unknown host key or prompt for a password.

### Paste text into a desktop

Click the destination field inside noVNC and press **Cmd+V** on macOS or **Ctrl+V** on Linux/Windows. The viewer only takes plain text from a browser paste event while the desktop canvas is focused. It never calls the browser clipboard read API or writes to your computer's clipboard. To paste a guest-side selection on a Mac, use Ctrl+V. The noVNC sidebar remains available. For a terminal that accepts Ctrl+Shift+V, use Cmd+Shift+V on a Mac. Images and files are not transferred this way.

To run the clipboard integration test, stream `.devcontainer/novnc/test-clipboard.mjs` to the provisioned guest as the unprivileged `world` user and run it with Node there. It launches separate X displays for the browser client and the target and validates consecutive pastes through noVNC, including a simulated Mac modifier. It does not target the live desktop.

## Compare Desktop and Cloud chats

`--chat-parity` requires `preview-full --seed workspace` and at least 35 GiB free on the Cua host's data volume. From the repo root, set `PARITY_SHA` to a trusted commit that includes the parity mode:

```sh
PARITY_SHA='replace-with-full-commit-sha'
pnpm world up preview-full --place cua --source "sha:$PARITY_SHA" --stage chat-parity --seed workspace --detach -- --chat-parity
pnpm world outputs preview-full --stage chat-parity
```

Open `preview`. Electron and Chromium use a disposable account, isolated Den and an offline model. After the independent local and Cloud smoke tests, both windows open the same Cloud chat. The proof sends a turn from each window, checks that the other receives both the user message and reply without a reload, and compares their native IDs. The `sync` result and peer arrival times are in `state.json`. The last prompt, `Stream the parity sample`, checks that both Desktop and Web show partial prose before rendering the final reply exactly once with the same native message ID. Inspect `checks.streaming` separately from `checks.sync`. Drafts and local workspace sessions stay separate.

The guest's `/run/world/chat-parity/state.json` reports the Desktop and Web checks separately as `passed` or `not verified`, and reports whether `/dev/kvm` was accessible. Neither a signed-in VM nor a passing echo check proves Computer execution. No KVM means the guest hardware check is blocked; KVM present means execution is still unverified. The World does not authorize the host's folders or test native remote-session routing. Use the [separate `--computers` proof](../../../docs/features/cloud-chats/README.md#verify-execution-on-two-computers) for approved shared-folder reads.

When finished, run `pnpm world down preview-full --stage chat-parity` from the same checkout and with the same Cua host settings.

## World options

| World | Source and options |
|---|---|
| `preview-app-web` | Web UI and server, `--source ref:dev` or a commit. |
| `dev-app-web` | HEAD plus a launch-time copy of changed and untracked source under common repo source directories, including deletions. Not live sync. Use `-- --browser` for headless Chromium. |
| `preview-den` | Den API, web, MySQL, Redis. `--seed fresh`, `team`, `workspace`, or `restricted`. |
| `acme-web` | Seeded Acme demo with web UI and gateway. |
| `preview-desktop` | Source Electron build, signed out, noVNC. No release binaries. |
| `preview-full` | Electron plus Den. Use `--seed workspace` for a signed-in project. |
| `preview-workbot` | Seeded Workbot with its deterministic runner. `-- --calendar` is optional. |

Except for `dev-app-web`, default source is the pinned origin/dev commit. `--source sha:<full-sha>` selects a revision; `--source ref:<branch>` resolves it before launch. Only one revision is used per VM. The driver streams a shallow Git pack without the host's credentials or history. Review uncommitted source before using `dev-app-web`. Local configuration such as `.env` and ignored files is not a way to pass credentials. Cua rejects `--env` and live-model options.

`-- --all-features` on a **seeded** `preview-den` or `preview-full` runs Den's cloud deployment profile in the disposable guest with the stub provisioner and local database. It enables organization overrides through the preview admin API after workspace setup, reads back their effective states, and reloads the desktop. The output reports unavailable or locked flags. It never touches a real deployment or an existing Den.

Cold provisioning installs dependencies and builds inside the VM. The detached readiness timeout defaults to 30 minutes. The host-side world process holds the forwards and requests removal of its own VM after 120 minutes by default, or `-- --lifetime 240` for four hours. `world down` stops it early. On a crash or network interruption, reconnect to the same host and run `world down` with the same stage and `OPENWORK_CUA_SSH` to reap the recorded VM. The lifetime is not a server-side guarantee when the controller is unavailable.
