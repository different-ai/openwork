# Artifact windows on Mac

- Feature key: `artifactWindows`
- Deployments: Included on Cloud, opt-in on self-hosted deployments
- Owner: [benjaminshafii](https://github.com/benjaminshafii)

Signed-in members using the Mac desktop app can choose **Open in new window** in the Artifacts library, a built artifact's side panel, or the saved artifact view. The artifact moves to a resizable floating window while its place stays marked in OpenWork. Choose **Focus window** to bring it forward or **Return to OpenWork** to dock it. Closing the Mac window also returns the preview to OpenWork. Browser, Windows and Linux behavior is unchanged.

![The Weekly launch plan artifact in a native Mac window after marking the release notes ready. The title bar includes Return to OpenWork.](./artifact-windows.png)

Captured from the OpenWork saved artifact view on macOS with Electron 45.5.0, using an isolated local fixture for the member, feature setting, and sample artifact.

## Try it

1. On self-hosted deployments, enable `artifactWindows` for a test member or organization from the deployment's admin Features page. On a Mac, sign in as that member and select a workspace.
2. Open a test artifact with a safe interactive control. Choose **Open in new window** and check that the control still works, including a refresh or read action. Resize the window, return to OpenWork, and try the native close button after popping it out again.
3. While the window is open, turn the feature off for the member. On the next feature refresh the window closes and the existing preview returns to OpenWork. Check the disabled control for the explanation. Verify the same artifact still opens normally in the browser.

## Access, state and rollback

Opening a window does not grant artifact access, change its sharing, or bypass tool approvals. It uses the same sandbox, read-only and live bindings, and server-side checks as the attached view. The native window only hosts local OpenWork chrome and the isolated artifact preview.

The window belongs to the signed-in workspace. After extracting it, type a test value, select a second artifact or switch chat tabs, and check the original window remains interactive with the same value. Returning to the original tab shows Focus window, not a second running copy. Changing organization, account, workspace or server closes the window, as does loss of verified access. The last artifact window size and position are reused within the current renderer lifetime; OpenWork does not reopen these windows after reload or restart. Moving between attached and floating views reloads the sandbox, so unsaved state inside the artifact (such as an unsubmitted form) is not carried over. Saved artifact data is unaffected.

The self-hosted kill switch returns members to the attached view on feature refresh without changing saved artifact data or permissions. Watch `artifactWindows` usage and existing MCP App diagnostics, especially sandbox proxy and app initialization errors.
