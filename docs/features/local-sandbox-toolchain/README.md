# Local sandbox developer tools

`localSandboxToolchain` · cloud and self-hosted · off by default · owner: `benjaminshafii`

Use this rollout for members who need to run a Python script or inspect and commit changes to an existing Git checkout without installing software on their computer. It applies to the local workspace sandbox, not connected computers or cloud workers.

[Watch the 42-second walkthrough](./walkthrough.mp4). It illustrates the local workflow and labels the proposed push approval separately.

The developer image is a pinned Debian `buildpack-deps:bookworm-scm` image with Python 3 and Git, not the full headless-computer desktop snapshot or its document-processing libraries. Both CPU architectures ship an additional archive (about 130 MiB) so packaged desktops can prepare it offline.

## Try it

1. Enable **Local sandbox developer tools** for a test member in `/admin` and sign in as that member on a supported desktop.
2. Open a disposable Git project and enable **Force OpenWork Sandbox**. The feature flag alone does not turn sandboxing on.
3. Ask the agent to run `python3 --version`, `git --version`, and `git status --short` in the project. No package installation should be necessary.
4. Turn the feature off and repeat after the next policy refresh. The next sandbox operation uses the original image. Files in the project remain; files kept only inside the replaced guest do not.

The flag grants no network access or credentials. A local commit and a push are separate actions: pushing to a remote is not part of the offline toolchain.

If preparation fails, check the sandbox preparation status and failure code. Do not fall back to running the command on the host.
