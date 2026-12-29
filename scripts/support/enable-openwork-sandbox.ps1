<#
Prepares a Windows x64 computer for OpenWork Sandbox. Run it as an administrator, or
as SYSTEM in 64-bit PowerShell from Intune or another management tool.

  -CheckOnly                Report what is missing and change nothing.
  -RuntimeInstaller <path>  Local copy of Microsoft's vc_redist.x64.exe. It is used
                            only when the Visual C++ runtime is missing.

Exit codes: 0 = ready, 3010 = restart Windows to finish, 1 = needs attention.
#>
param(
    [switch]$CheckOnly,
    [string]$RuntimeInstaller = ""
)

$ErrorActionPreference = "Stop"
$FeatureName = "HypervisorPlatform"

function Stop-Setup {
    param([string]$Message)
    Write-Output "NEEDS ATTENTION: $Message"
    exit 1
}

function Test-FeatureEnabled {
    $feature = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='$FeatureName'"
    return ($null -ne $feature) -and ($feature.InstallState -eq 1)
}

function Test-RuntimeInstalled {
    foreach ($file in "vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll") {
        if (-not (Test-Path -LiteralPath (Join-Path $env:SystemRoot "System32\$file"))) { return $false }
    }
    return $true
}

if ($env:PROCESSOR_ARCHITECTURE -ne "AMD64") {
    Stop-Setup "OpenWork Sandbox needs Windows on an Intel or AMD processor, and this script needs 64-bit PowerShell."
}

$computer = Get-CimInstance -ClassName Win32_ComputerSystem
$processor = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
if ((-not $computer.HypervisorPresent) -and ($processor.VirtualizationFirmwareEnabled -eq $false)) {
    Stop-Setup "Turn on virtualization (Intel VT-x or AMD-V) in the computer's BIOS or UEFI settings, then run this again."
}

$restartNeeded = $false

if (Test-FeatureEnabled) {
    Write-Output "OK: Windows Hypervisor Platform is on."
} elseif ($CheckOnly) {
    Stop-Setup "Windows Hypervisor Platform is off."
} else {
    $identity = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Stop-Setup "Run this script as an administrator to turn on Windows Hypervisor Platform."
    }
    $change = Enable-WindowsOptionalFeature -Online -FeatureName $FeatureName -All -NoRestart
    $restartNeeded = [bool]$change.RestartNeeded
    Write-Output "DONE: Windows Hypervisor Platform was turned on."
}

if (Test-RuntimeInstalled) {
    Write-Output "OK: The Visual C++ x64 runtime is installed."
} elseif ($CheckOnly -or [string]::IsNullOrWhiteSpace($RuntimeInstaller)) {
    Stop-Setup "Install the Microsoft Visual C++ x64 Redistributable, or pass its installer with -RuntimeInstaller."
} else {
    $signature = Get-AuthenticodeSignature -LiteralPath $RuntimeInstaller
    if (($signature.Status -ne "Valid") -or ($signature.SignerCertificate.Subject -notmatch "O=Microsoft Corporation")) {
        Stop-Setup "The runtime installer is not signed by Microsoft."
    }
    $setup = Start-Process -FilePath $RuntimeInstaller -ArgumentList "/install", "/quiet", "/norestart" -Wait -PassThru
    if ($setup.ExitCode -eq 3010) {
        $restartNeeded = $true
    } elseif ($setup.ExitCode -ne 0) {
        Stop-Setup "The Visual C++ runtime installer failed with code $($setup.ExitCode)."
    }
    Write-Output "DONE: The Visual C++ x64 runtime was installed."
}

if ($restartNeeded -or (-not $computer.HypervisorPresent)) {
    Write-Output "RESTART: Restart Windows to finish."
    exit 3010
}

Write-Output "READY: This computer can run OpenWork Sandbox."
exit 0
