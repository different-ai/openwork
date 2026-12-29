# Windows local sandbox

`windowsLocalSandbox` is off by default on cloud and self-hosted deployments. Owner: `benjaminshafii`.

Enable it for a test member on Windows x64 with hardware virtualization and the Microsoft Visual C++ x64 Redistributable. Sign in and choose the local sandbox, or use the existing Use or Force sandbox policy. Incoming computer sharing remains unavailable on Windows.

## Setup

Settings > Permissions says what this computer still needs. The answer comes from Windows itself: the Windows Hypervisor Platform feature, whether the hypervisor is running, virtualization in firmware, and loading the sandbox runtime. The first check after OpenWork starts can take 10 seconds or more, and the answer is then reused. If PowerShell is blocked or takes longer than a minute, OpenWork falls back to checking for `WinHvPlatform.dll`.

| State | What the member sees |
| --- | --- |
| `turn_on` | One **Turn on** button. Windows asks an administrator to approve it, then runs `dism /Enable-Feature /FeatureName:HypervisorPlatform`. |
| `turning_on` | Windows is making the change. |
| `restart` | Restart the computer to finish. |
| `unavailable` | The reason and what to do: virtualization off in BIOS or UEFI, runtime missing, flag off, or an unsupported processor. |

Use and Force stay hidden until the computer is ready, unless they are already on or required by the organization. Members with Cloud chats are pointed to **Run in Cloud**. Only OpenWork on the same computer can start the change; a remote client sees the state without the button.

IT can prepare computers ahead of time with [`scripts/support/enable-openwork-sandbox.ps1`](../../../scripts/support/enable-openwork-sandbox.ps1), as an administrator or as SYSTEM in 64-bit PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\enable-openwork-sandbox.ps1 -RuntimeInstaller .\vc_redist.x64.exe
```

`-CheckOnly` reports without changing anything. Exit codes: 0 ready, 3010 restart to finish, 1 needs attention. The script downloads nothing and installs the runtime only from a file signed by Microsoft.

If OpenWork still asks for a restart after one, check that the hypervisor starts with Windows: `bcdedit /enum {current}` should not show `hypervisorlaunchtype Off`.

## Check it

Run `uname -s; pwd` in the sandbox. Expect Linux and `/workspace`. Write a file there and check it in the Windows project. Grant `D:\Reference` and read it at `/mnt/d/Reference`. Revoke access and check that the reference disappears while project edits persist. Use concrete local folders. Drive roots, UNC paths and redirected mount roots are rejected.

Turn the flag off to block local guest calls on the next policy refresh. This does not lift Force or grant host execution. Watch `[openwork:sandbox]` preparation failures for virtualization, runtime loading and folder errors.

For the opt-in test on a disposable Windows host, run `node --conditions=development --import tsx --test test/windows-local-sandbox.test.ts` in `apps/server` with `MICROSANDBOX_LIVE=1`. The test uses a loopback policy service, a temporary runtime home and the pinned Linux image.

Still to check on a real Windows PC before turning the flag on: the administrator prompt comes to the front, declining it leaves **Turn on** available, the restart state appears and then clears, and a guest starts. CI covers the readiness check and the script's report, not the change itself.
