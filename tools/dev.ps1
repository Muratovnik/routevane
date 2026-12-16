#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'setup-browser', 'setup-desktop', 'desktop', 'package-desktop', 'installer', 'test-update', 'check-desktop', 'test-desktop', 'dev', 'up', 'release', 'doctor', 'format', 'check-go', 'check-web', 'security', 'build', 'check', 'test-browser', 'install-hooks')]
    [string]$Command = 'check',
    # dev/up: the port the local interface listens on, and an escape hatch for
    # an environment where opening a browser is unwanted.
    [int]$Port = 8765,
    [switch]$NoBrowser,
    # release/installer: version stamped into the binary. Installer requires an
    # explicit stable version; release defaults to the annotated Git identity.
    [string]$Version = '',
    [ValidatePattern('^\./(?:cmd|internal|sdk|examples)(?:/[^\r\n]+)?$')]
    [string]$GoPackage,
    [switch]$InsideHeavyGate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$RepositoryRoot = Split-Path -Parent $PSScriptRoot

function Get-RoutevaneNormalizedPath {
    param([Parameter(Mandatory)] [AllowEmptyString()] [string]$Value)
    # First occurrence wins, as in command lookup. A relative entry depends on
    # the child's working directory, so only its exact duplicates are removed.
    $Comparer = if ($IsWindows) { [StringComparer]::OrdinalIgnoreCase } else { [StringComparer]::Ordinal }
    $Seen = [Collections.Generic.HashSet[string]]::new($Comparer)
    $Kept = [Collections.Generic.List[string]]::new()
    foreach ($Entry in $Value.Split([IO.Path]::PathSeparator)) {
        $Directory = $Entry.Trim().Trim('"')
        $Key = $Directory
        if ([IO.Path]::IsPathFullyQualified($Directory)) {
            if (-not [IO.Directory]::Exists($Directory)) { continue }
            $Key = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Directory))
        }
        if ($Seen.Add($Key)) { $Kept.Add($Entry) }
    }
    $Kept -join [IO.Path]::PathSeparator
}

# npm runs package scripts through cmd.exe on Windows, and every nested `npm run`
# prepends a node_modules\.bin entry for each ancestor directory (about 470
# characters per level in a typical checkout; `check` nests three). Past cmd.exe's
# 8191-character limit, script commands are no longer found. Duplicate and removed
# directories in a workstation PATH are the usual excess; drop them for this
# process and its children only.
if ($IsWindows) {
    $PathLimit = 6000
    $NormalizedPath = Get-RoutevaneNormalizedPath -Value ([string]$env:PATH)
    # A warning rather than a refusal: commands that start no npm scripts, and
    # shallower nesting, still work with a longer PATH.
    if ($NormalizedPath.Length -gt $PathLimit) {
        Write-Warning ("PATH is $($NormalizedPath.Length) characters even without duplicate and missing directories; " +
            "nested npm scripts may exceed cmd.exe's 8191-character limit and fail to find their commands. " +
            'Remove unused entries from the user or system PATH, then open a new terminal.')
    }
    $env:PATH = $NormalizedPath
}
function Get-RoutevaneBrowserCache {
    $Checkout = $RepositoryRoot
    if (Test-Path -LiteralPath (Join-Path $RepositoryRoot '.git') -PathType Leaf) {
        $Worktrees = @(& git -C $RepositoryRoot -c core.quotePath=false worktree list --porcelain)
        if ($LASTEXITCODE -eq 0 -and $Worktrees.Count -gt 1 -and $Worktrees[1] -ne 'bare' -and $Worktrees[0].StartsWith('worktree ')) {
            $Checkout = $Worktrees[0].Substring('worktree '.Length)
        }
    }
    return Join-Path $Checkout '.cache/browsers'
}

if (-not $env:PLAYWRIGHT_BROWSERS_PATH) {
    $env:PLAYWRIGHT_BROWSERS_PATH = Get-RoutevaneBrowserCache
}
# An editor or Electron parent process exports this. Inherited, it would start
# the packaged application as plain Node, which rejects the launcher's Chromium
# switches, so the desktop commands below would fail without an explanation.
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$GoCommand = Get-Command go -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $GoCommand) {
    $GoFallback = 'C:\Program Files\Go\bin\go.exe'
    if (-not (Test-Path -LiteralPath $GoFallback -PathType Leaf)) {
        throw 'Go is unavailable. Install the toolchain declared in go.mod.'
    }
    $GoExecutable = $GoFallback
} else {
    $GoExecutable = $GoCommand.Source
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory)] [string]$Executable,
        [Parameter(Mandatory)] [string[]]$CommandArguments
    )
    # Diagnostic output must survive callers that capture a returned build path.
    & $Executable @CommandArguments | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $Executable $($CommandArguments -join ' ')"
    }
}

function Get-RoutevaneGoFormatter {
    # Go may select a module toolchain or be launched through a shim. Its own
    # GOROOT identifies the matching formatter; an unrelated PATH entry does not.
    $StartInfo = [Diagnostics.ProcessStartInfo]::new()
    $StartInfo.FileName = $GoExecutable
    $StartInfo.WorkingDirectory = $RepositoryRoot
    $StartInfo.UseShellExecute = $false
    $StartInfo.RedirectStandardOutput = $true
    $StartInfo.RedirectStandardError = $true
    $StartInfo.ArgumentList.Add('env')
    $StartInfo.ArgumentList.Add('GOROOT')
    $Process = [Diagnostics.Process]::new()
    $Process.StartInfo = $StartInfo
    try {
        if (-not $Process.Start()) { throw "unable to start selected Go: $GoExecutable" }
        $Output = $Process.StandardOutput.ReadToEndAsync()
        $Errors = $Process.StandardError.ReadToEndAsync()
        if (-not $Process.WaitForExit(10000)) {
            $Process.Kill($true)
            $Process.WaitForExit(1000) | Out-Null
            throw "selected Go did not report GOROOT within 10 seconds: $GoExecutable"
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($Output, $Errors), 1000)) {
            throw "selected Go did not close its GOROOT output: $GoExecutable"
        }
        $GoRoot = $Output.GetAwaiter().GetResult().Trim()
        $Diagnostic = $Errors.GetAwaiter().GetResult().Trim()
        if ($Process.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($GoRoot)) {
            throw "selected Go could not report GOROOT: $GoExecutable. $Diagnostic"
        }
        $Name = if ($IsWindows) { 'gofmt.exe' } else { 'gofmt' }
        $Formatter = Join-Path (Join-Path $GoRoot 'bin') $Name
        if (-not (Test-Path -LiteralPath $Formatter -PathType Leaf)) {
            throw "selected Go formatter is missing: $Formatter"
        }
        return $Formatter
    } finally {
        $Process.Dispose()
    }
}

function Remove-RoutevaneGeneratedDirectory {
    param([Parameter(Mandatory)][string]$Path)
    $CacheRoot = [IO.Path]::GetFullPath((Join-Path $RepositoryRoot '.cache'))
    $Resolved = [IO.Path]::GetFullPath($Path)
    $Prefix = $CacheRoot + [IO.Path]::DirectorySeparatorChar
    if (-not $Resolved.StartsWith($Prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "refusing generated-directory removal outside the cache: $Resolved"
    }
    $Ancestor = $Resolved
    while ($Ancestor.Length -ge $CacheRoot.Length) {
        if (Test-Path -LiteralPath $Ancestor) {
            if ((Get-Item -LiteralPath $Ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "refusing linked cache directory: $Ancestor"
            }
        }
        $Ancestor = Split-Path -Parent $Ancestor
    }
    if (Test-Path -LiteralPath $Resolved) { Remove-Item -LiteralPath $Resolved -Recurse -Force }
}

function Test-RoutevaneOrigin {
    param([Parameter(Mandatory)] [string]$Origin)

    try {
        $Health = Invoke-RestMethod -Method Get -Uri "${Origin}/health" -TimeoutSec 2
        if ($Health.status -ne 'ok') { return $false }
        $Page = Invoke-WebRequest -UseBasicParsing -Uri $Origin -TimeoutSec 2
        $Digest = $Page.Headers['X-Routevane-UI-Digest']
        return $Page.StatusCode -eq 200 -and $Digest -match '^sha256-[a-f0-9]{64}$'
    } catch {
        return $false
    }
}

function Open-RoutevaneOrigin {
    param([Parameter(Mandatory)] [string]$Origin)

    if ($NoBrowser) { return }
    try { Start-Process $Origin } catch { }
}

function Invoke-GoSecurity {
    # Ask Go which packages belong to this module. Gosec's own ./... walk also
    # enters ignored caches and nested checkouts, unlike Go's package resolver.
    $PackageDirectories = @(& $GoExecutable list '-f' '{{.Dir}}' './...')
    if ($LASTEXITCODE -ne 0 -or $PackageDirectories.Count -eq 0) {
        throw 'unable to resolve the module packages for security scanning'
    }
    Invoke-Checked $GoExecutable (@('tool', 'gosec', '-quiet', '-nosec-require-justification') + $PackageDirectories)
    Invoke-Checked $GoExecutable @('tool', 'govulncheck', './...')
}

function Invoke-GoCheck {
    $GoFmtExecutable = Get-RoutevaneGoFormatter
    $GoRoots = @('cmd', 'sdk', 'examples', 'tools' | ForEach-Object { Join-Path $RepositoryRoot $_ })
    $InternalRoot = Join-Path $RepositoryRoot 'internal'
    if (Test-Path -LiteralPath $InternalRoot -PathType Container) {
        $GoRoots += $InternalRoot
    }
    $Unformatted = @(& $GoFmtExecutable -l @GoRoots)
    if ($LASTEXITCODE -ne 0) { throw 'gofmt failed' }
    if ($Unformatted.Count -gt 0) { throw "gofmt is required: $($Unformatted -join ', ')" }

    Invoke-Checked $GoExecutable @('mod', 'tidy', '-diff')
    Invoke-Checked $GoExecutable @('mod', 'download')
    Invoke-Checked $GoExecutable @('mod', 'verify')
    Invoke-Checked $GoExecutable @('vet', './...')
    Invoke-Checked $GoExecutable @('tool', 'staticcheck', './...')
    # Staticcheck 2026.2 retired SA5011; keep nil-path analysis blocking.
    Invoke-Checked $GoExecutable @('tool', 'nilness', './...')
    # The test build's files compile only under its tag. Vet and analyse them
    # there, and run the tests that prove what the tag changes; the rest of the
    # suite asserts the release behaviour and runs untagged below.
    $TestBuildPackages = @('./cmd/routevane', './internal/netpolicy', './internal/infrastructure/secretstore')
    Invoke-Checked $GoExecutable (@('vet', '-tags', (Get-RoutevaneTestBuildTag)) + $TestBuildPackages)
    Invoke-Checked $GoExecutable (@('tool', 'staticcheck', '-tags', (Get-RoutevaneTestBuildTag)) + $TestBuildPackages)
    Invoke-Checked $GoExecutable (@('test', '-count=1', '-tags', (Get-RoutevaneTestBuildTag), '-run', '^TestTestMode') + $TestBuildPackages)

    $CoverageRoot = Join-Path $RepositoryRoot '.cache/reports'
    New-Item -ItemType Directory -Force -Path $CoverageRoot | Out-Null
    Invoke-Checked $GoExecutable @('test', '-shuffle=on', '-covermode=atomic', '-coverprofile', (Join-Path $CoverageRoot 'go.cover'), './...')
    Invoke-Checked $GoExecutable @('tool', 'cover', '-func', (Join-Path $CoverageRoot 'go.cover'))
    Invoke-GoSecurity

    $BuildRoot = Join-Path $RepositoryRoot '.cache\build'
    New-Item -ItemType Directory -Force -Path $BuildRoot | Out-Null
    $BinaryName = if ($IsWindows) { 'routevane.exe' } else { 'routevane' }
    Invoke-Checked $GoExecutable @('build', '-trimpath', '-buildvcs=true', '-mod=readonly', '-o', (Join-Path $BuildRoot $BinaryName), './cmd/routevane')
}

function Get-RoutevanePublicManifest {
    param([Parameter(Mandatory)] [string]$PublicRoot)

    $root = (Resolve-Path -LiteralPath $PublicRoot -ErrorAction Stop).Path
    $prefix = $root.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    return @(
        Get-ChildItem -LiteralPath $root -File -Recurse -Force |
            Sort-Object FullName |
            ForEach-Object {
                if (($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    throw "Generated UI contains a reparse-point file: $($_.FullName)"
                }
                $relative = $_.FullName.Substring($prefix.Length).Replace('\', '/')
                "$(($hash = Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $relative"
            }
    )
}

function Write-RoutevaneGeneratedAsset {
    param(
        [Parameter(Mandatory)] [string]$PublicRoot,
        [Parameter(Mandatory)] [string]$Prefix,
        [Parameter(Mandatory)] [string]$Extension,
        [Parameter(Mandatory)] [string]$Content
    )

    $GeneratedRoot = Join-Path $PublicRoot '_routevane'
    New-Item -ItemType Directory -Force -Path $GeneratedRoot | Out-Null
    $Encoding = [Text.UTF8Encoding]::new($false)
    $Bytes = $Encoding.GetBytes($Content)
    $Hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
    $Name = "${Prefix}.${Hash}.${Extension}"
    [IO.File]::WriteAllBytes((Join-Path $GeneratedRoot $Name), $Bytes)
    return "/_routevane/$Name"
}

function Prepare-RoutevaneGeneratedUI {
    $PublicRoot = Join-Path $RepositoryRoot 'web\.output\public'
    $IndexPath = Join-Path $PublicRoot 'index.html'
    if (-not (Test-Path -LiteralPath $IndexPath -PathType Leaf)) {
        throw 'Nuxt did not produce an index.html for CSP preparation.'
    }
    $Html = Get-Content -LiteralPath $IndexPath -Raw
    # The build must not emit an entry import map (experimental.entryImportMap
    # is off): rewriting "#entry" inside content-hashed chunks would change
    # their bytes under unchanged names and break the immutable asset cache.
    if ($Html -match '<script type="importmap">') {
        throw 'Generated HTML contains an import map; disable experimental.entryImportMap.'
    }
    foreach ($Script in Get-ChildItem -LiteralPath (Join-Path $PublicRoot '_nuxt') -File -Recurse -Filter '*.js') {
        if ((Get-Content -LiteralPath $Script.FullName -Raw) -match '#entry') {
            throw "Generated Nuxt script references the import map: $($Script.FullName)"
        }
    }
    $BootScripts = [regex]::Matches($Html, '<script>(?<content>window\.__NUXT__=[\s\S]*?)</script>')
    if ($BootScripts.Count -ne 1) {
        throw 'Generated HTML must contain exactly one Nuxt bootstrap script.'
    }
    $BootURI = Write-RoutevaneGeneratedAsset -PublicRoot $PublicRoot -Prefix 'nuxt-bootstrap' -Extension 'js' -Content $BootScripts[0].Groups['content'].Value
    $Html = $Html.Replace($BootScripts[0].Value, ('<script src="' + $BootURI + '"></script>'))
    $PayloadScripts = [regex]::Matches($Html, '<script(?<before>[^>]*)type="application/json"(?<after>[^>]*)>(?<content>[\s\S]*?)</script>')
    foreach ($PayloadScript in $PayloadScripts) {
        $Attributes = ($PayloadScript.Groups['before'].Value + $PayloadScript.Groups['after'].Value).Trim()
        $Replacement = '<div hidden ' + $Attributes + '>' + $PayloadScript.Groups['content'].Value + '</div>'
        $Html = $Html.Replace($PayloadScript.Value, $Replacement)
    }
    if ($Html -match '<script(?![^>]*\ssrc=)' -or $Html -match '<style' -or $Html -match '\sstyle=' -or $Html -match '#entry' -or $Html -match 'https?://') {
        throw 'Generated HTML is incompatible with the strict self-only CSP.'
    }
    [IO.File]::WriteAllText($IndexPath, $Html, [Text.UTF8Encoding]::new($false))
}

function Sync-RoutevaneGeneratedUI {
    $PublicRoot = Join-Path $RepositoryRoot 'web\.output\public'
    $ExpectedTarget = Join-Path $RepositoryRoot 'internal\infrastructure\httpapi\ui'
    $MarkerName = 'routevane-ui.marker'
    $MarkerText = 'This tracked marker keeps the embedded generated UI directory present in a clean checkout.'
    if (-not (Test-Path -LiteralPath $PublicRoot -PathType Container) -or -not (Test-Path -LiteralPath (Join-Path $PublicRoot 'index.html') -PathType Leaf)) {
        throw 'Nuxt did not produce a public index.html for embedding.'
    }
    $TargetRoot = (Resolve-Path -LiteralPath $ExpectedTarget -ErrorAction Stop).Path
    $ExpectedRoot = [IO.Path]::GetFullPath($ExpectedTarget)
    if (-not [string]::Equals($TargetRoot, $ExpectedRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to replace an unexpected generated-UI target: $TargetRoot"
    }
    $Marker = Join-Path $TargetRoot $MarkerName
    if (-not (Test-Path -LiteralPath $Marker -PathType Leaf) -or (Get-Content -LiteralPath $Marker -Raw).Trim() -ne $MarkerText) {
        throw 'Generated UI target marker is missing or invalid.'
    }
    foreach ($entry in Get-ChildItem -LiteralPath $TargetRoot -Force -Recurse) {
        if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Generated UI target contains a reparse point: $($entry.FullName)"
        }
    }
    foreach ($entry in Get-ChildItem -LiteralPath $PublicRoot -Force -Recurse) {
        if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Generated UI source contains a reparse point: $($entry.FullName)"
        }
    }
    $manifest = Get-RoutevanePublicManifest -PublicRoot $PublicRoot
    if ($manifest.Count -eq 0) {
        throw 'Nuxt public output is empty.'
    }
    Get-ChildItem -LiteralPath $TargetRoot -Force |
        Where-Object { $_.Name -ne $MarkerName } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    Get-ChildItem -LiteralPath $PublicRoot -Force |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $TargetRoot -Recurse -Force }
    Write-Host "Synced $($manifest.Count) generated UI files into the embedded HTTP package."
    return $manifest
}

function Invoke-WebGenerateAndSync {
    Push-Location (Join-Path $RepositoryRoot 'web')
    try {
        Invoke-Checked 'npm' @('run', 'generate')
    } finally {
        Pop-Location
    }
    Prepare-RoutevaneGeneratedUI
    return Sync-RoutevaneGeneratedUI
}

function Get-RoutevaneBrowserPath {
    Push-Location (Join-Path $RepositoryRoot 'web')
    try {
        # playwright-core resolves full Chromium for the pinned revision.
        # Playwright's default headless launch may use the matching
        # headless-shell executable.
        $Path = & node '-e' 'console.log(require("playwright-core").chromium.executablePath())'
        if ($LASTEXITCODE -ne 0) { throw 'unable to resolve the Playwright Chromium path' }
    } finally {
        Pop-Location
    }
    $Path = $Path.Trim()
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Playwright Chromium is not installed at $Path; run tools/dev.ps1 setup-browser"
    }
    return $Path
}

function Invoke-WebCheck {
    # Unit component specs render in the pinned Chromium, so the gate needs the
    # browser before npm runs. Asserting it here fails a fresh clone with the
    # one instruction that fixes it instead of a Vitest launch stack.
    Get-RoutevaneBrowserPath | Out-Null
    Push-Location (Join-Path $RepositoryRoot 'web')
    try {
        Invoke-Checked 'npm' @('run', 'check')
    } finally {
        Pop-Location
    }
    Prepare-RoutevaneGeneratedUI
    return Sync-RoutevaneGeneratedUI
}

# The build tag that compiles the test build (ADR 0052): documentation-range
# device addresses, an in-memory password store and no device connections.
# Only the binary under .cache/test-build carries it; every other build here,
# including release, installer and desktop cores, must not.
function Get-RoutevaneTestBuildTag { 'routevane_testmode' }

# Reads the build settings Go embeds in a binary. A tag is recorded there as
# `build -tags=...`, so this is the binary's own account of how it was built,
# readable for any target platform.
function Assert-RoutevaneBuildTags {
    param(
        [Parameter(Mandatory)][string]$Binary,
        [Parameter(Mandatory)][bool]$TestBuild
    )
    $Settings = @(& $GoExecutable version -m $Binary)
    if ($LASTEXITCODE -ne 0 -or $Settings.Count -eq 0) { throw "unable to read the build settings of $Binary" }
    $Tagged = @($Settings | Where-Object { $_ -match "^\s*build\s+-tags=(.*,)?$(Get-RoutevaneTestBuildTag)(,.*)?$" }).Count -gt 0
    if ($Tagged -ne $TestBuild) {
        $Expected = if ($TestBuild) { 'a test build' } else { 'a release-shaped build without the test tag' }
        throw "$Binary is not $Expected"
    }
}

# Compiles the core against whatever interface was last generated and synced;
# callers that need a fresh interface run Invoke-ProductBuild instead.
function Invoke-CoreBuild {
    param(
        [Parameter(Mandatory)][string]$ProductVersion,
        [Parameter(Mandatory)][string]$Output,
        [switch]$TestBuild
    )
    $Arguments = @('build', '-trimpath', '-buildvcs=true', '-mod=readonly')
    if ($TestBuild) { $Arguments += @('-tags', (Get-RoutevaneTestBuildTag)) }
    $Arguments += @('-ldflags', "-X main.version=$ProductVersion", '-o', $Output, './cmd/routevane')
    Invoke-Checked $GoExecutable $Arguments
    Assert-RoutevaneBuildTags -Binary $Output -TestBuild $TestBuild.IsPresent
}

# The binary the browser suites drive. It sits apart from .cache/build, which
# the desktop shell and its packager read, so a test build can never be the
# core a package or a release carries. Run after Invoke-ProductBuild, whose
# generated interface it embeds.
function Invoke-TestCoreBuild {
    $TestBuildRoot = Join-Path $RepositoryRoot '.cache/test-build'
    New-Item -ItemType Directory -Force -Path $TestBuildRoot | Out-Null
    $BinaryName = if ($IsWindows) { 'routevane.exe' } else { 'routevane' }
    $Binary = Join-Path $TestBuildRoot $BinaryName
    Invoke-CoreBuild -ProductVersion 'dev' -Output $Binary -TestBuild
    return $Binary
}

function Invoke-ProductBuild {
    param([string]$ProductVersion = 'dev')
    Invoke-WebGenerateAndSync | Out-Null
    $BuildRoot = Join-Path $RepositoryRoot '.cache\build'
    New-Item -ItemType Directory -Force -Path $BuildRoot | Out-Null
    $BinaryName = if ($IsWindows) { 'routevane.exe' } else { 'routevane' }
    $Binary = Join-Path $BuildRoot $BinaryName
    Invoke-CoreBuild -ProductVersion $ProductVersion -Output $Binary
    return $Binary
}

function Invoke-DesktopCommand {
    param([Parameter(Mandatory)][string[]]$Arguments)
    Push-Location (Join-Path $RepositoryRoot 'desktop')
    try { Invoke-Checked 'npm' $Arguments } finally { Pop-Location }
}

function Invoke-DesktopCheck {
    Invoke-DesktopCommand @('run', 'check')
    Push-Location (Join-Path $RepositoryRoot 'web')
    try { Invoke-Checked 'npx' @('--no-install', 'prettier', '../desktop', '--check') } finally { Pop-Location }
}

function Invoke-DesktopPackage {
    # A caller that has just built the product passes -ProductBuilt rather than
    # building it a second time.
    param([switch]$ProductBuilt)
    if (-not $ProductBuilt) { Invoke-ProductBuild | Out-Null }
    Invoke-Checked 'node' @((Join-Path $RepositoryRoot 'desktop/icons.mjs'))
    Invoke-DesktopCommand @('run', 'package')
}

# Drives the native package with fresh data. The package and its suite are the
# Windows shell's; elsewhere the Windows desktop job of CI runs them.
function Invoke-DesktopAcceptance {
    param([switch]$ProductBuilt)
    if (-not (Test-Path -LiteralPath (Join-Path $RepositoryRoot 'desktop/node_modules/electron/dist'))) {
        throw 'Electron is not installed for the desktop package; run tools/dev.ps1 setup-desktop'
    }
    Invoke-DesktopPackage -ProductBuilt:$ProductBuilt
    Push-Location (Join-Path $RepositoryRoot 'web')
    try { Invoke-Checked 'npx' @('--no-install', 'playwright', 'test', '--config', 'playwright.desktop.config.ts') } finally { Pop-Location }
}

function Assert-ReleaseArchives {
    param(
        [Parameter(Mandatory = $true)][string]$ReleaseRoot,
        [Parameter(Mandatory = $true)][string]$ReleaseVersion,
        [Parameter(Mandatory = $true)][array]$Platforms,
        [Parameter(Mandatory = $true)][array]$Archives
    )
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $ChecksumPath = Join-Path $ReleaseRoot 'SHA256SUMS'
    $ExpectedChecksums = @{}
    foreach ($Line in Get-Content -LiteralPath $ChecksumPath) {
        if ($Line -notmatch '^([0-9a-f]{64})\s{2}(.+)$') { throw "invalid checksum line: $Line" }
        $ExpectedChecksums[$Matches[2]] = $Matches[1]
    }
    if ($Archives.Count -ne $Platforms.Count -or $ExpectedChecksums.Count -ne $Archives.Count) {
        throw "release inventory mismatch: platforms=$($Platforms.Count) archives=$($Archives.Count) checksums=$($ExpectedChecksums.Count)"
    }

    foreach ($Index in 0..($Platforms.Count - 1)) {
        $Platform = $Platforms[$Index]
        $ArchivePath = $Archives[$Index]
        $ArchiveName = Split-Path -Leaf $ArchivePath
        $ActualHash = (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToLower()
        if ($ExpectedChecksums[$ArchiveName] -ne $ActualHash) { throw "checksum mismatch: $ArchiveName" }

        $StemName = "routevane-$ReleaseVersion-$($Platform.OS)-$($Platform.Arch)"
        $Prefix = "$StemName/"
        $Binary = "$Prefix" + "routevane$($Platform.Suffix)"
        $Launcher = "$Prefix" + $(if ($Platform.OS -eq 'windows') { 'start-routevane.cmd' } else { 'start-routevane.sh' })
        $Zip = [System.IO.Compression.ZipFile]::OpenRead($ArchivePath)
        try {
            $Entries = @{}
            foreach ($Entry in $Zip.Entries) {
                $Name = $Entry.FullName.Replace('\', '/')
                if ($Entries.ContainsKey($Name)) { throw "$ArchiveName carries duplicate entries: $Name" }
                $Entries[$Name] = $Entry
            }
            $Expected = @($Binary, $Launcher, "${Prefix}README.txt", "${Prefix}LICENSE", "${Prefix}THIRD_PARTY_NOTICES.txt", "${Prefix}SBOM.spdx.json")
            $CatalogFiles = @(& git -C $RepositoryRoot ls-files -- catalog)
            if ($LASTEXITCODE -ne 0 -or $CatalogFiles.Count -eq 0) { throw 'tracked catalog inventory unavailable' }
            $Expected += @($CatalogFiles | ForEach-Object { "${Prefix}$_" })
            if ($Entries.Count -ne $Expected.Count) { throw "$ArchiveName carries unexpected or missing files" }
            foreach ($Required in $Expected) {
                if (-not $Entries.ContainsKey($Required)) { throw "$ArchiveName is missing $Required" }
                if ($Entries[$Required].Length -eq 0) { throw "$ArchiveName carries empty $Required" }
            }
            if ($Platform.OS -ne 'windows') {
                foreach ($Executable in @($Binary, $Launcher)) {
                    if ((($Entries[$Executable].ExternalAttributes -shr 16) -band 511) -ne 493) {
                        throw "$ArchiveName does not preserve executable permissions: $Executable"
                    }
                }
            }
            $LicenseReader = [System.IO.StreamReader]::new($Entries["${Prefix}LICENSE"].Open())
            try { $ArchivedLicense = $LicenseReader.ReadToEnd() } finally { $LicenseReader.Dispose() }
            $ExpectedLicense = Get-Content -LiteralPath (Join-Path $RepositoryRoot 'LICENSE') -Raw
            $NormalizedArchivedLicense = $ArchivedLicense.Replace("`r`n", "`n").TrimEnd()
            $NormalizedExpectedLicense = $ExpectedLicense.Replace("`r`n", "`n").TrimEnd()
            if ($NormalizedArchivedLicense -ne $NormalizedExpectedLicense) {
                throw "$ArchiveName carries a modified or empty Routevane LICENSE"
            }
            if ($Entries["${Prefix}THIRD_PARTY_NOTICES.txt"].Length -eq 0) {
                throw "$ArchiveName carries empty third-party notices"
            }
            if (@($Entries.Keys | Where-Object { $_ -like "${Prefix}catalog/targets/*.yaml" }).Count -eq 0) {
                throw "$ArchiveName carries no target catalog"
            }
            $Reader = [System.IO.StreamReader]::new($Entries["${Prefix}SBOM.spdx.json"].Open())
            try { $SBOM = ($Reader.ReadToEnd() | ConvertFrom-Json) } finally { $Reader.Dispose() }
            if ($SBOM.spdxVersion -ne 'SPDX-2.3' -or $SBOM.name -ne "routevane-$ReleaseVersion" -or $SBOM.packages.Count -lt 2) {
                throw "$ArchiveName carries invalid release SBOM metadata"
            }
        } finally {
            $Zip.Dispose()
        }
    }

    $NativeOS = if ($IsWindows) { 'windows' } elseif ($IsLinux) { 'linux' } elseif ($IsMacOS) { 'darwin' } else { '' }
    $NativeArch = switch ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
        ([System.Runtime.InteropServices.Architecture]::X64) { 'amd64' }
        ([System.Runtime.InteropServices.Architecture]::Arm64) { 'arm64' }
        default { '' }
    }
    $Native = $Platforms | Where-Object { $_.OS -eq $NativeOS -and $_.Arch -eq $NativeArch } | Select-Object -First 1
    if ($null -ne $Native) {
        $NativeStem = "routevane-$ReleaseVersion-$($Native.OS)-$($Native.Arch)"
        $NativeArchive = Join-Path $ReleaseRoot "$NativeStem.zip"
        Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools/release_smoke.py'),
            '--archive', $NativeArchive, '--version', $ReleaseVersion,
            '--platform', "$($Native.OS)-$($Native.Arch)")
    }
    Write-Host "verified $($Archives.Count) release archives"
}

function Invoke-ReleaseBuild {
    # One generated control surface, then one archive per platform. The SQLite
    # driver is pure Go, so CGO stays off and every platform is cross-compiled
    # exactly rather than depending on the host toolchain.
    Invoke-WebGenerateAndSync | Out-Null
    $ReleaseVersion = $Version
    if ([string]::IsNullOrWhiteSpace($ReleaseVersion)) {
        $Described = & git -C $RepositoryRoot describe --tags --always --dirty 2>$null
        $ReleaseVersion = if ($LASTEXITCODE -eq 0 -and $Described) { $Described.Trim() } else { 'dev' }
    }
    $ReleaseRoot = Join-Path $RepositoryRoot '.cache\release'
    if ($ReleaseVersion -notmatch '^[a-zA-Z0-9][a-zA-Z0-9.+-]{0,99}$') { throw 'invalid local release version' }
    Remove-RoutevaneGeneratedDirectory -Path $ReleaseRoot
    New-Item -ItemType Directory -Force -Path $ReleaseRoot | Out-Null
    $SourceDate = (& git -C $RepositoryRoot show -s --format=%cI HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($SourceDate)) { throw 'release source date is unavailable' }
    $NoticesPath = Join-Path $ReleaseRoot 'THIRD_PARTY_NOTICES.txt'
    $SBOMPath = Join-Path $ReleaseRoot 'SBOM.spdx.json'
    Invoke-Checked 'python' @(
        (Join-Path $RepositoryRoot 'tools\release_metadata.py'),
        '--version', $ReleaseVersion,
        '--created', $SourceDate,
        '--notices', $NoticesPath,
        '--sbom', $SBOMPath)
    $Platforms = @(
        @{ OS = 'windows'; Arch = 'amd64'; Suffix = '.exe' },
        @{ OS = 'windows'; Arch = 'arm64'; Suffix = '.exe' },
        @{ OS = 'linux';   Arch = 'amd64'; Suffix = '' },
        @{ OS = 'linux';   Arch = 'arm64'; Suffix = '' },
        @{ OS = 'darwin';  Arch = 'arm64'; Suffix = '' }
    )
    $Archives = @()
    foreach ($Platform in $Platforms) {
        $StemName = "routevane-$ReleaseVersion-$($Platform.OS)-$($Platform.Arch)"
        $Stage = Join-Path $ReleaseRoot $StemName
        New-Item -ItemType Directory -Force -Path $Stage | Out-Null
        $Output = Join-Path $Stage "routevane$($Platform.Suffix)"
        $env:CGO_ENABLED = '0'
        $env:GOOS = $Platform.OS
        $env:GOARCH = $Platform.Arch
        try {
            Invoke-Checked $GoExecutable @(
                'build', '-trimpath', '-buildvcs=true', '-mod=readonly',
                '-ldflags', "-X main.version=$ReleaseVersion",
                '-o', $Output, './cmd/routevane')
        } finally {
            Remove-Item Env:\CGO_ENABLED, Env:\GOOS, Env:\GOARCH -ErrorAction SilentlyContinue
        }
        # A release never carries the test build (ADR 0052).
        Assert-RoutevaneBuildTags -Binary $Output -TestBuild $false
        # The catalog travels with the binary. It is operator-editable data, so
        # embedding it would hide which copy is in effect.
        $CatalogPaths = @(& git -C $RepositoryRoot ls-files -- catalog)
        if ($LASTEXITCODE -ne 0 -or $CatalogPaths.Count -eq 0) { throw 'tracked catalog inventory unavailable' }
        foreach ($CatalogPath in $CatalogPaths) {
            $Destination = Join-Path $Stage $CatalogPath
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
            Copy-Item -LiteralPath (Join-Path $RepositoryRoot $CatalogPath) -Destination $Destination
        }
        Copy-Item -Force -Path (Join-Path $RepositoryRoot 'LICENSE') -Destination $Stage
        Copy-Item -Force -Path $NoticesPath -Destination $Stage
        Copy-Item -Force -Path $SBOMPath -Destination $Stage
        # Each archive carries the launcher for its own platform, so the product
        # starts from a double-click rather than from a remembered command.
        $LauncherRoot = Join-Path $RepositoryRoot 'tools\launchers'
        Copy-Item -LiteralPath (Join-Path $LauncherRoot 'README.txt') -Destination $Stage
        if ($Platform.OS -eq 'windows') {
            Copy-Item -Force -Path (Join-Path $LauncherRoot 'start-routevane.cmd') -Destination $Stage
        } else {
            $Launcher = Join-Path $Stage 'start-routevane.sh'
            Copy-Item -Force -Path (Join-Path $LauncherRoot 'start-routevane.sh') -Destination $Launcher
            if (-not $IsWindows) { & chmod '+x' $Launcher }
        }
        $Archive = Join-Path $ReleaseRoot "$StemName.zip"
        Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools/release_archive.py'),
            '--stage', $Stage, '--output', $Archive,
            '--platform', "$($Platform.OS)-$($Platform.Arch)", '--created', $SourceDate)
        Remove-RoutevaneGeneratedDirectory -Path $Stage
        $Archives += $Archive
        Write-Host "packaged $StemName.zip"
    }
    # A checksum file is what lets someone verify the download they were given
    # rather than trusting the page it came from.
    $ChecksumPath = Join-Path $ReleaseRoot 'SHA256SUMS'
    $Checksums = foreach ($File in $Archives) {
        $Hash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLower()
        "$Hash  $(Split-Path -Leaf $File)"
    }
    Set-Content -LiteralPath $ChecksumPath -Value $Checksums -Encoding ascii
    Assert-ReleaseArchives -ReleaseRoot $ReleaseRoot -ReleaseVersion $ReleaseVersion -Platforms $Platforms -Archives $Archives
    Write-Host "checksums: $ChecksumPath"
    return $ReleaseRoot
}

function Test-RoutevaneHooksUserManaged {
    # A core.hooksPath from the user's or the system's configuration belongs to
    # a hook manager this repository does not own; such a manager runs the
    # repository's hooks from the common Git directory. A path set for this
    # repository, or none, names the directory Git runs directly.
    $Setting = & git -C $RepositoryRoot config --show-scope --get core.hooksPath
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($Setting)) {
        return $false
    }
    return $Setting -match '^(global|system)\s'
}

function Get-RoutevaneHookDirectory {
    if (Test-RoutevaneHooksUserManaged) {
        $CommonDirectory = & git -C $RepositoryRoot rev-parse --path-format=absolute --git-common-dir
        if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($CommonDirectory)) {
            throw 'unable to resolve the common Git directory'
        }
        return [IO.Path]::GetFullPath((Join-Path $CommonDirectory.Trim() 'hooks'))
    }
    # --git-path follows core.hooksPath and Git's shared worktree directory.
    $HookDirectory = & git -C $RepositoryRoot rev-parse --path-format=absolute --git-path hooks
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($HookDirectory)) {
        throw 'unable to resolve the active Git hook directory'
    }
    return [IO.Path]::GetFullPath($HookDirectory.Trim())
}

function Get-RoutevaneHookNames([string]$HookRoot) {
    'pre-commit'
    $Message = Join-Path $HookRoot 'commit-msg'
    if ((Test-Path -LiteralPath $Message -PathType Leaf) -and
        (Select-String -LiteralPath $Message -SimpleMatch '# managed by release-kit: owner commit guard' -Quiet)) {
        # The owner guard already audits the commit. Keep the subject check
        # separate so installing project hooks never overwrites that guard.
        $Command = & git -C $RepositoryRoot config --local --get hook.routevane-subject.command
        $Hooks = & git -C $RepositoryRoot hook list commit-msg
        if ($LASTEXITCODE -ne 0 -or $Hooks -cnotcontains 'routevane-subject' -or
            $Command -cne 'python tools/check_commit_message.py') {
            throw 'The owner guard requires the local subject check. See CONTRIBUTING.md.'
        }
        return
    }
    'commit-msg'
}

function Assert-RoutevaneHooksCurrent {
    $HookRoot = Get-RoutevaneHookDirectory
    foreach ($HookName in (Get-RoutevaneHookNames $HookRoot)) {
        $Tracked = Join-Path $RepositoryRoot ".githooks\$HookName"
        $Installed = Join-Path $HookRoot $HookName
        if (-not (Test-Path -LiteralPath $Installed -PathType Leaf)) {
            throw "Routevane hook copy is missing: $Installed. Run tools/dev.ps1 install-hooks."
        }
        if (-not $IsWindows) {
            # Git discovers hooks with access(X_OK), using the real user/group.
            # A mode bit for another user is not proof that this user can run it.
            & python '-c' 'import os, sys; sys.exit(0 if os.access(sys.argv[1], os.X_OK) else 3)' $Installed
            $AccessExitCode = $LASTEXITCODE
            if ($AccessExitCode -eq 3) {
                throw "Routevane hook is not executable: $Installed. Run tools/dev.ps1 install-hooks."
            }
            if ($AccessExitCode -ne 0) {
                throw "Unable to check Routevane hook execution access: $Installed. Python exited with code $AccessExitCode."
            }
        }
        $TrackedHash = (Get-FileHash -LiteralPath $Tracked -Algorithm SHA256).Hash
        $InstalledHash = (Get-FileHash -LiteralPath $Installed -Algorithm SHA256).Hash
        if ($TrackedHash -ne $InstalledHash) {
            throw "Routevane hook copy is stale: $Installed. Run tools/dev.ps1 install-hooks."
        }
    }
    Write-Host 'Routevane hook copies match the tracked entry points.'
    if (Test-RoutevaneHooksUserManaged) {
        Write-Host "core.hooksPath belongs to a user hook manager; it must run the copies in $HookRoot."
    }
}

function Install-Hooks {
    $HookRoot = Get-RoutevaneHookDirectory
    New-Item -ItemType Directory -Force -Path $HookRoot | Out-Null
    foreach ($HookName in (Get-RoutevaneHookNames $HookRoot)) {
        $Tracked = Join-Path $RepositoryRoot ".githooks\$HookName"
        $Installed = Join-Path $HookRoot $HookName
        # core.hooksPath can point at .githooks itself, or at a linked copy.
        # Matching contents need no copy; executable mode is still checked below.
        $Current = (Test-Path -LiteralPath $Installed -PathType Leaf) -and
            ((Get-FileHash -LiteralPath $Installed -Algorithm SHA256).Hash -eq
             (Get-FileHash -LiteralPath $Tracked -Algorithm SHA256).Hash)
        if (-not $Current) {
            Copy-Item -LiteralPath $Tracked -Destination $Installed -Force
        }
        if (-not $IsWindows) {
            $Mode = [IO.File]::GetUnixFileMode($Installed)
            [IO.File]::SetUnixFileMode($Installed, $Mode -bor [IO.UnixFileMode]::UserExecute)
        }
    }
    Assert-RoutevaneHooksCurrent
    Write-Host "Installed Routevane hook entry points in $HookRoot"
}

# The installed host gate owns the lease. A clean checkout also runs on
# machines without it. Mark the child explicitly because the gate can run a
# command without a lease after an internal failure.
if ($Command -in @('check', 'check-web', 'test-browser') -and -not $InsideHeavyGate) {
    $Gate = Get-Command heavy-gate.ps1 -CommandType ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    $Shim = if ($Gate) { $Gate.Source } elseif ($IsWindows) {
        Join-Path ([Environment]::GetFolderPath('UserProfile')) '.agent-host-runtime/bin/heavy-gate.ps1'
    }
    if ($Shim -and (Test-Path -LiteralPath $Shim -PathType Leaf)) {
        Push-Location $RepositoryRoot
        try {
            & $Shim run --kind $Command.ToLowerInvariant() '--' pwsh -NoLogo -NoProfile -File $PSCommandPath $Command -InsideHeavyGate
            exit $LASTEXITCODE
        } finally { Pop-Location }
    }
}
if ($Command -in @('check', 'test-browser') -and $env:HEAVY_GATE_K -match '^[1-9][0-9]*$') {
    $env:GOFLAGS = ("$env:GOFLAGS -p=$env:HEAVY_GATE_K").Trim()
}

Push-Location $RepositoryRoot
try {
    switch ($Command) {
        'setup' {
            # Preflight before downloads so an unsupported host fails without
            # leaving partial setup state.
            Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools\doctor.py'), '--go', $GoExecutable)
            Invoke-Checked $GoExecutable @('mod', 'download')
            Push-Location (Join-Path $RepositoryRoot 'web')
            try { Invoke-Checked 'npm' @('ci') } finally { Pop-Location }
            Invoke-DesktopCommand @('ci')
            Invoke-Checked 'node' @((Join-Path $RepositoryRoot 'desktop/node_modules/electron/install.js'))
            Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools\doctor.py'), '--go', $GoExecutable)
        }
        'setup-browser' {
            Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools/doctor.py'), '--go', $GoExecutable)
            Push-Location (Join-Path $RepositoryRoot 'web')
            try {
                if ($IsLinux) { Invoke-Checked 'npx' @('--no-install', 'playwright', 'install', '--with-deps', 'chromium') }
                else { Invoke-Checked 'npx' @('--no-install', 'playwright', 'install', 'chromium') }
            } finally { Pop-Location }
            Get-RoutevaneBrowserPath | Out-Null
        }
        'setup-desktop' {
            Invoke-DesktopCommand @('ci')
            # Explicitly install the pinned runtime even on workstations whose
            # npm policy disables lifecycle scripts globally.
            Invoke-Checked 'node' @((Join-Path $RepositoryRoot 'desktop/node_modules/electron/install.js'))
        }
        'check-desktop' { Invoke-DesktopCheck }
        'package-desktop' { Invoke-DesktopPackage }
        'installer' {
            if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') { throw 'installer requires Windows x64' }
            if ($Version -notmatch '^v?\d+\.\d+\.\d+$') { throw 'installer requires a stable -Version vX.Y.Z' }
            # The packager refuses a core that does not report the installer's
            # own version, so the stamp always carries the tag's v prefix.
            Invoke-ProductBuild -ProductVersion ('v' + ($Version -replace '^v', '')) | Out-Null
            Invoke-Checked 'node' @((Join-Path $RepositoryRoot 'desktop/icons.mjs'))
            Invoke-DesktopCommand @('run', 'package', '--', '--installer', '--version', $Version)
            $DesktopRelease = Join-Path $RepositoryRoot '.cache/desktop-release'
            New-Item -ItemType Directory -Force -Path $DesktopRelease | Out-Null
            # This directory is generated exclusively by this command. Keep its
            # inventory exact when a contributor builds consecutive versions.
            foreach ($OldAsset in Get-ChildItem -LiteralPath $DesktopRelease -File) {
                if ($OldAsset.Name -match '^(Routevane-[0-9.]+-x64-setup\.exe(\.blockmap)?|latest\.yml|DESKTOP-SHA256SUMS)$') {
                    Remove-Item -LiteralPath $OldAsset.FullName
                }
            }
            $InstallerName = 'Routevane-' + ($Version -replace '^v', '') + '-x64-setup.exe'
            $Checksums = foreach ($Name in @($InstallerName, "$InstallerName.blockmap", 'latest.yml')) {
                $Source = Join-Path $RepositoryRoot ".cache/desktop/$Name"
                Copy-Item -LiteralPath $Source -Destination (Join-Path $DesktopRelease $Name) -Force
                (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $Name
            }
            [IO.File]::WriteAllLines((Join-Path $DesktopRelease 'DESKTOP-SHA256SUMS'), $Checksums, [Text.UTF8Encoding]::new($false))
        }
        'test-update' {
            if (-not $IsWindows) { throw 'Update acceptance requires Windows' }
            Invoke-ProductBuild | Out-Null
            # Each fixture installer carries a core stamped with its own
            # version, so the acceptance can check what the app reports after
            # every upgrade. The interface generated above is reused as is.
            $FixtureRoot = Join-Path $RepositoryRoot '.cache\update-fixture'
            Remove-RoutevaneGeneratedDirectory -Path $FixtureRoot
            foreach ($FixtureVersion in @('v0.0.1', 'v0.0.2', 'v0.0.3')) {
                $FixtureDirectory = Join-Path $FixtureRoot $FixtureVersion
                New-Item -ItemType Directory -Force -Path $FixtureDirectory | Out-Null
                Invoke-CoreBuild -ProductVersion $FixtureVersion -Output (Join-Path $FixtureDirectory 'routevane.exe')
            }
            Invoke-Checked 'node' @((Join-Path $RepositoryRoot 'desktop/icons.mjs'))
            Push-Location (Join-Path $RepositoryRoot 'web')
            try { Invoke-Checked 'npx' @('--no-install', 'playwright', 'test', '--config', 'playwright.update.config.ts') } finally { Pop-Location }
        }
        'desktop' {
            if (-not (Test-Path -LiteralPath (Join-Path $RepositoryRoot 'web/node_modules') -PathType Container)) {
                Invoke-Checked 'pwsh' @('-NoLogo', '-NoProfile', '-File', $PSCommandPath, 'setup')
            }
            if (-not (Test-Path -LiteralPath (Join-Path $RepositoryRoot 'desktop/node_modules/electron/dist'))) {
                Invoke-Checked 'pwsh' @('-NoLogo', '-NoProfile', '-File', $PSCommandPath, 'setup-desktop')
            }
            Invoke-ProductBuild | Out-Null
            Invoke-Checked 'node' @((Join-Path $RepositoryRoot 'desktop/icons.mjs'))
            Invoke-DesktopCommand @('start')
        }
        'test-desktop' { Invoke-DesktopAcceptance }
        'doctor' {
            Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools\doctor.py'), '--go', $GoExecutable)
        }
        'format' {
            $GoFmtExecutable = Get-RoutevaneGoFormatter
            $GoRoots = @('cmd', 'sdk', 'examples', 'tools' | ForEach-Object { Join-Path $RepositoryRoot $_ })
            if (Test-Path -LiteralPath (Join-Path $RepositoryRoot 'internal')) { $GoRoots += (Join-Path $RepositoryRoot 'internal') }
            Invoke-Checked $GoFmtExecutable (@('-w') + $GoRoots)
            Push-Location (Join-Path $RepositoryRoot 'web')
            try { Invoke-Checked 'npm' @('run', 'format') } finally { Pop-Location }
        }
        'check-go' {
            if ($GoPackage -and (Test-Path -LiteralPath $GoPackage -PathType Container)) {
                Invoke-Checked $GoExecutable @('vet', $GoPackage)
                Invoke-Checked $GoExecutable @('tool', 'staticcheck', $GoPackage)
                Invoke-Checked $GoExecutable @('test', $GoPackage)
            } else {
                Invoke-GoCheck
            }
        }
        'check-web' { Invoke-WebCheck | Out-Null }
        'security' {
            Invoke-GoSecurity
            Invoke-Checked 'npm' @('--prefix', (Join-Path $RepositoryRoot 'web'), 'run', 'security')
            Invoke-DesktopCommand @('run', 'security')
        }
        'build' {
            Invoke-ProductBuild | Out-Null
            Invoke-TestCoreBuild | Out-Null
        }
        'dev' {
            if (-not (Test-Path -LiteralPath (Join-Path $RepositoryRoot 'web/node_modules') -PathType Container)) {
                Invoke-Checked 'pwsh' @('-NoLogo', '-NoProfile', '-File', $PSCommandPath, 'setup')
            }
            $DevArguments = @((Join-Path $RepositoryRoot 'tools/dev_server.py'), '--port', "$Port", '--go', $GoExecutable)
            if ($NoBrowser) { $DevArguments += '--no-browser' }
            # Keep native console signal delivery: piping the supervisor into
            # Out-Host lets PowerShell terminate it before it can stop children.
            & python @DevArguments
            if ($LASTEXITCODE -ne 0) { throw "Development session failed with exit code ${LASTEXITCODE}" }
        }
        'release' { Invoke-ReleaseBuild | Out-Null }
        'up' {
            $Origin = "http://127.0.0.1:${Port}"
            if (Test-RoutevaneOrigin -Origin $Origin) {
                Write-Host ''
                Write-Host "Routevane is already running: ${Origin}"
                Write-Host 'Stop the existing window with Ctrl+C before rebuilding it.'
                Write-Host ''
                Open-RoutevaneOrigin -Origin $Origin
                break
            }
            # One step from a checkout to a working page. The control surface is
            # generated into the binary, so building it is what separates a
            # browser page from an API-only process.
            $Binary = Invoke-ProductBuild
            $CatalogDirectory = Join-Path $RepositoryRoot 'catalog'
            $DataDirectory = Join-Path $RepositoryRoot 'data'
            New-Item -ItemType Directory -Force -Path $DataDirectory | Out-Null
            Write-Host ''
            Write-Host "Routevane: ${Origin}"
            Write-Host 'Stop with Ctrl+C.'
            Write-Host ''
            $OpenBrowser = (-not $NoBrowser).ToString().ToLowerInvariant()
            Invoke-Checked $Binary @('serve', '--port', "$Port", '--catalog-dir', $CatalogDirectory, '--data-dir', $DataDirectory, "--open-browser=$OpenBrowser")
        }
        'check' {
            Assert-RoutevaneHooksCurrent
            Invoke-Checked 'python' @((Join-Path $RepositoryRoot 'tools\doctor.py'), '--go', $GoExecutable)
            Invoke-WebCheck | Out-Null
            Invoke-DesktopCheck
            Invoke-GoCheck
        }
        'test-browser' {
            Get-RoutevaneBrowserPath | Out-Null
            Invoke-ProductBuild | Out-Null
            # The browser suites drive the test build, never the release-shaped
            # core above (ADR 0052).
            Invoke-TestCoreBuild | Out-Null
            Push-Location (Join-Path $RepositoryRoot 'web')
            try {
                Invoke-Checked 'npm' @('run', 'test:browser')
                Invoke-Checked 'npm' @('run', 'test:dev')
            } finally { Pop-Location }
            # The discovery browser is the same owned dependency the web gate
            # uses. Its Go tests belong to this command for their runtime and
            # because they drive a launched browser of their own, not because
            # the default gate avoids the binary — the unit specs need it too.
            $env:ROUTEVANE_BROWSER = Get-RoutevaneBrowserPath
            try {
                Invoke-Checked $GoExecutable @('test', '-count=1', './internal/discovery/...', './cmd/routevane/...')
            } finally {
                Remove-Item Env:\ROUTEVANE_BROWSER -ErrorAction SilentlyContinue
            }
            # The desktop shell loads the same interface, so a change to it can
            # break the packaged acceptance; it runs here, on the product built
            # above, rather than first in the release's desktop job.
            if ($IsWindows) {
                Invoke-DesktopAcceptance -ProductBuilt
            } else {
                Write-Host 'Desktop acceptance skipped: the package is the Windows shell; run tools/dev.ps1 test-desktop on Windows.'
            }
        }
        'install-hooks' { Install-Hooks }
    }
} finally {
    Pop-Location
}
