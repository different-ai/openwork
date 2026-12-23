# Windows local sandbox

`windowsLocalSandbox` is off by default on cloud and self-hosted deployments. Owner: `benjaminshafii`.

Enable it for a test member on Windows x64 with hardware virtualization, Windows Hypervisor Platform (restart after enabling it) and the Microsoft Visual C++ x64 Redistributable. Sign in and choose the local sandbox, or use the existing Use or Force sandbox policy. Incoming computer sharing remains unavailable on Windows.

Run `uname -s; pwd` in the sandbox. Expect Linux and `/workspace`. Write a file there and check it in the Windows project. Grant `D:\Reference` and read it at `/mnt/d/Reference`. Revoke access and check that the reference disappears while project edits persist. Use concrete local folders. Drive roots, UNC paths and redirected mount roots are rejected.

Turn the flag off to block local guest calls on the next policy refresh. This does not lift Force or grant host execution. Watch `[openwork:sandbox]` preparation failures for virtualization, runtime loading and folder errors.

For the opt-in test on a disposable Windows host, run `node --conditions=development --import tsx --test test/windows-local-sandbox.test.ts` in `apps/server` with `MICROSANDBOX_LIVE=1`. The test uses a loopback policy service, a temporary runtime home and the pinned Linux image.
