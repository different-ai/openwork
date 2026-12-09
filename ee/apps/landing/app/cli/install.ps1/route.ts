export const dynamic = "force-static";

const installScript = `& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $PSNativeCommandUseErrorActionPreference = $false

    function Test-OpenWorkNode([string]$nodePath) {
        if (-not $nodePath -or -not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
            return $false
        }
        try {
            $version = & $nodePath --version 2>$null
            return ($LASTEXITCODE -eq 0 -and $version -is [string] -and
                $version -cmatch '^v?24\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$' -and
                ([int]$Matches[1] -gt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -ge 1)))
        } catch {
            return $false
        }
    }

    function Quote-OpenWorkPath([string]$path) {
        return "'" + [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($path) + "'"
    }

    function Get-OpenWorkExecutionPolicy {
        if (Test-Path Env:OPENWORK_INSTALL_EXECUTION_POLICY) {
            return $env:OPENWORK_INSTALL_EXECUTION_POLICY
        }
        try {
            return Get-ExecutionPolicy -ErrorAction Stop
        } catch {
            return $null
        }
    }

    function Get-OpenWorkTar {
        if ($env:SystemRoot) {
            foreach ($relative in @('System32\\tar.exe', 'Sysnative\\tar.exe')) {
                $inbox = Join-Path $env:SystemRoot $relative
                if (Test-Path -LiteralPath $inbox -PathType Leaf) {
                    return @{ Path = $inbox; Args = @() }
                }
            }
        }
        $command = Get-Command tar -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $command) {
            throw 'The OpenWork CLI installer requires tar. Use Windows 10 or later with tar available on PATH.'
        }
        $tarArgs = @()
        try {
            $version = & $command.Path --version 2>$null
            if ($version -match 'GNU tar') {
                $tarArgs = @('--force-local')
            }
        } catch {}
        return @{ Path = $command.Path; Args = $tarArgs }
    }

    $root = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'OpenWork' } else { Join-Path $HOME '.openwork' }
    $binDir = if ($env:OPENWORK_BIN_DIR) { $env:OPENWORK_BIN_DIR } else { Join-Path $root 'bin' }
    $installDir = if ($env:OPENWORK_INSTALL_DIR) { $env:OPENWORK_INSTALL_DIR } else { Join-Path $root 'cli' }
    $binDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($binDir)
    $installDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($installDir)
    $cliUrl = if ($env:OPENWORK_CLI_TARBALL_URL) { $env:OPENWORK_CLI_TARBALL_URL } else { 'https://openworklabs.com/openwork-cli.tar.gz' }
    $nodeDist = if ($env:OPENWORK_NODE_DIST_URL) { $env:OPENWORK_NODE_DIST_URL.TrimEnd('/') } else { 'https://nodejs.org/dist/v24.22.1' }

    $tar = Get-OpenWorkTar
    $tarArgs = $tar.Args

    Write-Host 'Installing the OpenWork CLI.'
    $workDir = Join-Path $installDir ('.install-' + [guid]::NewGuid().ToString('N'))
    $legacyTls = $PSVersionTable.PSVersion.Major -lt 6
    $previousTls = [Net.ServicePointManager]::SecurityProtocol
    try {
        if ($legacyTls) {
            [Net.ServicePointManager]::SecurityProtocol = $previousTls -bor [Net.SecurityProtocolType]::Tls12
        }
        [void][IO.Directory]::CreateDirectory($workDir)
        $privateNodeDir = Join-Path $installDir 'node'
        $privateNode = Join-Path $privateNodeDir 'node.exe'
        $usingPrivateNode = $false
        $systemNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($systemNode -and (Test-OpenWorkNode $systemNode.Path)) {
            $nodePath = $systemNode.Path
        } elseif (Test-OpenWorkNode $privateNode) {
            $nodePath = $privateNode
            $usingPrivateNode = $true
        } else {
            $processor = $env:PROCESSOR_ARCHITECTURE
            if ($processor -eq 'x86' -and $env:PROCESSOR_ARCHITEW6432) {
                $processor = $env:PROCESSOR_ARCHITEW6432
            }
            if (-not $processor) {
                $processor = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
            }
            $arch = switch -Regex ($processor) {
                '^(AMD64|x64|x86_64)$' { 'x64' }
                '^(ARM64|aarch64)$' { 'arm64' }
                default { throw "No private Node.js build is available for $processor. Install Node.js 24.x (24.22.1 or newer) and run the installer again." }
            }
            $build = "node-v24.22.1-win-$arch"
            $zipName = "$build.zip"
            $sums = Join-Path $workDir 'SHASUMS256.txt'
            $zip = Join-Path $workDir $zipName
            Write-Host 'Downloading a private copy of Node.js 24.22.1.'
            Invoke-WebRequest -UseBasicParsing -Uri "$nodeDist/SHASUMS256.txt" -OutFile $sums
            $expected = $null
            $checksumPattern = '^([0-9A-Fa-f]{64})\\s+\\*?' + [regex]::Escape($zipName) + '$'
            foreach ($line in Get-Content -LiteralPath $sums) {
                if ($line -cmatch $checksumPattern) {
                    $expected = $Matches[1]
                    break
                }
            }
            if (-not $expected) {
                throw "No SHA-256 checksum for $zipName was found in SHASUMS256.txt; aborting."
            }
            Invoke-WebRequest -UseBasicParsing -Uri "$nodeDist/$zipName" -OutFile $zip
            if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
                throw 'Node.js download checksum mismatch; aborting.'
            }
            Expand-Archive -LiteralPath $zip -DestinationPath $workDir
            $extractedNodeDir = Join-Path $workDir $build
            if (-not (Test-OpenWorkNode (Join-Path $extractedNodeDir 'node.exe'))) {
                throw 'Downloaded runtime is not a supported Node.js 24.x release (24.22.1 or newer); aborting.'
            }
            if (Test-Path -LiteralPath $privateNodeDir) {
                Remove-Item -LiteralPath $privateNodeDir -Recurse -Force
            }
            [IO.Directory]::Move($extractedNodeDir, $privateNodeDir)
            $nodePath = $privateNode
            $usingPrivateNode = $true
        }

        Write-Host 'Downloading the OpenWork CLI.'
        $archive = Join-Path $workDir 'openwork-cli.tar.gz'
        Invoke-WebRequest -UseBasicParsing -Uri $cliUrl -OutFile $archive
        if (-not (Test-Path -LiteralPath $archive -PathType Leaf) -or (Get-Item -LiteralPath $archive).Length -eq 0) {
            throw 'Download failed or produced an empty OpenWork CLI archive.'
        }
        $stage = Join-Path $workDir 'app'
        [void][IO.Directory]::CreateDirectory($stage)
        & $tar.Path @tarArgs -xzf $archive -C $stage
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not extract the OpenWork CLI archive with tar.'
        }
        $entry = 'bin/openwork.mjs'
        if (-not (Test-Path -LiteralPath (Join-Path $stage $entry) -PathType Leaf)) {
            throw 'Downloaded archive is missing bin/openwork.mjs; aborting.'
        }
        $app = Join-Path $installDir 'app'
        if (Test-Path -LiteralPath $app) {
            Remove-Item -LiteralPath $app -Recurse -Force
        }
        [IO.Directory]::Move($stage, $app)
        $entryPath = Join-Path $app $entry

        [void][IO.Directory]::CreateDirectory($binDir)
        $cmdWrapper = Join-Path $binDir 'openwork.cmd'
        $psWrapper = Join-Path $binDir 'openwork.ps1'
        $cmdNode = $nodePath.Replace('%', '%%')
        $cmdEntry = $entryPath.Replace('%', '%%')
        if ((Split-Path -Parent $binDir) -eq (Split-Path -Parent $installDir)) {
            $cmdInstall = '%~dp0..\\' + (Split-Path -Leaf $installDir).Replace('%', '%%')
            $cmdEntry = $cmdInstall + '\\app\\bin\\openwork.mjs'
            if ($usingPrivateNode) {
                $cmdNode = $cmdInstall + '\\node\\node.exe'
            }
        }
        $cmdLine = '"{0}" "{1}" %*' -f $cmdNode, $cmdEntry
        $cmdText = @('@echo off', 'setlocal DisableDelayedExpansion', $cmdLine, '') -join ([string][char]13 + [char]10)
        [IO.File]::WriteAllText($cmdWrapper, $cmdText)
        $preferredWrapper = $cmdWrapper
        if (@('RemoteSigned', 'Unrestricted', 'Bypass') -contains (Get-OpenWorkExecutionPolicy)) {
            $psLine = '& {0} {1} @args; exit $LASTEXITCODE' -f (Quote-OpenWorkPath $nodePath), (Quote-OpenWorkPath $entryPath)
            [IO.File]::WriteAllText($psWrapper, $psLine + [Environment]::NewLine, [Text.UTF8Encoding]::new($true))
            $preferredWrapper = $psWrapper
        } else {
            if (Test-Path -LiteralPath $psWrapper) {
                Remove-Item -LiteralPath $psWrapper -Force
            }
            Write-Host 'openwork runs through openwork.cmd because this computer''s PowerShell policy does not run local scripts.'
        }
    } finally {
        if ($legacyTls) {
            [Net.ServicePointManager]::SecurityProtocol = $previousTls
        }
        if (Test-Path -LiteralPath $workDir) {
            Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Host "Installed openwork into $binDir"
    $separator = [regex]::Escape([string][IO.Path]::PathSeparator)
    $pathEntries = $env:PATH -split $separator | ForEach-Object { $_.Trim('"').TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) }
    $onPath = $pathEntries -contains $binDir.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $found = Get-Command openwork -ErrorAction SilentlyContinue
    $shadowed = $false
    if ($found) {
        $foundPath = if ($found.PSObject.Properties['Path']) { $found.Path } else { "$($found.Name) ($($found.CommandType))" }
        $shadowed = $foundPath -ne $cmdWrapper -and $foundPath -ne $psWrapper
        if ($shadowed) {
            Write-Host "Note: '$foundPath' appears earlier on your PATH or takes precedence over '$preferredWrapper'."
        }
    }
    $quotedBinDir = Quote-OpenWorkPath $binDir
    if (-not $onPath) {
        Write-Host 'Add the install directory to your Windows user PATH for new terminals:'
        Write-Host ('  & {{ param($dir, $userPath, $save) if (($userPath -split ";" | ForEach-Object {{ $_.Trim([char]34).TrimEnd([char]92) }}) -notcontains $dir.TrimEnd([char]92)) {{ & $save (($dir + ";" + $userPath).TrimEnd(";")) }} }} {0} ([Environment]::GetEnvironmentVariable("Path", "User")) {{ [Environment]::SetEnvironmentVariable("Path", $args[0], "User") }}' -f $quotedBinDir)
    }
    if (-not $onPath -or $shadowed) {
        Write-Host 'Put the install directory first on PATH in this PowerShell session:'
        Write-Host ('  $env:PATH = {0} + [IO.Path]::PathSeparator + $env:PATH' -f $quotedBinDir)
    }
    if ($shadowed) {
        Write-Host ('Or run the new command by full path: & {0} --help' -f (Quote-OpenWorkPath $cmdWrapper))
    }
    Write-Host ''
    Write-Host 'Next steps:'
    Write-Host '  openwork auth login'
    Write-Host '  openwork auth login --profile prod --base-url https://api.openwork.example.com   # self-hosted'
    Write-Host '  openwork --help'
}
`;

export function GET() {
  return new Response(installScript, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=3600",
    },
  });
}
