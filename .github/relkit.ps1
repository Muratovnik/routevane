# relkit wrapper: runs the relkit release that the pin beside this file names.
# Written by `relkit update`; review a change like code.
#
# The pin is this file's name with `.pin` in place of `.ps1`: .github/relkit.ps1 reads
# .github/relkit.pin, as .github/relkit does, and both share relkit's cache. A build
# already in the cache runs at once. Otherwise the pinned archive for this system is
# downloaded into the cache's .partial/<unique>/, its size and then its SHA-256 digest
# are checked against the pin, relkit is unpacked from where the release puts it and
# published under the archive's digest without writing over an existing entry, the
# archive beside it. A failed attempt is tried again after 1 s and then 2 s.
# RELKIT_DOWNLOAD_URL replaces the pinned url; the size and digest are checked all the
# same.
#
# RELKIT_PINNED_CACHE names another relkit cache, such as the one of the profile an
# isolated run was started from. An archive it keeps is taken instead of a download and
# checked like one, and that cache is never written. With --no-download among the
# arguments nothing is downloaded: a build in neither cache is refused.
#
# Any failure of the wrapper exits 3 with a message starting `relkit wrapper:` and
# nothing on standard output: relkit itself has not run.
#
# Windows PowerShell 5.1 and PowerShell 7 run it. The file is ASCII, so 5.1 reads it
# the same without a byte order mark.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$ProgressPreference = 'SilentlyContinue'

$arguments = @($args)
$part = $null

# Redirected, standard error gets UTF-8 bytes, which Git Bash and a log read as text;
# the console's own code page is left as it is, since changing it outlasts the script.
function Write-WrapperError([string]$text) {
    $line = "relkit wrapper: $text`n"
    if ([Console]::IsErrorRedirected) {
        $bytes = (New-Object System.Text.UTF8Encoding $false).GetBytes($line)
        $stream = [Console]::OpenStandardError()
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
    } else {
        [Console]::Error.Write($line)
    }
}

function Remove-Staging {
    if ($script:part -and [IO.Directory]::Exists($script:part)) {
        try { [IO.Directory]::Delete($script:part, $true) } catch { }
    }
}

function Stop-Wrapper([string]$text) {
    Write-WrapperError $text
    Remove-Staging
    exit 3
}

trap {
    Stop-Wrapper "unexpected failure: $($_.Exception.Message)"
}

# One argument as the Microsoft C runtime splits a command line, for Windows
# PowerShell, whose .NET takes the arguments as one string.
function ConvertTo-WindowsArgument([string]$argument) {
    if ($argument.Length -gt 0 -and $argument -notmatch '[\s"]') {
        return $argument
    }
    $quoted = New-Object System.Text.StringBuilder
    [void]$quoted.Append('"')
    $backslashes = 0
    foreach ($character in $argument.ToCharArray()) {
        if ($character -eq [char]92) {
            $backslashes++
            continue
        }
        if ($character -eq [char]34) {
            [void]$quoted.Append([char]92, 2 * $backslashes + 1)
        } else {
            [void]$quoted.Append([char]92, $backslashes)
        }
        [void]$quoted.Append($character)
        $backslashes = 0
    }
    [void]$quoted.Append([char]92, 2 * $backslashes)
    [void]$quoted.Append('"')
    return $quoted.ToString()
}

# Run relkit with this script's arguments and streams, and exit with its exit code.
# The process API passes the arguments as they are, where `&` would quote them by the
# rules of each PowerShell version.
function Invoke-Relkit([string]$path) {
    $location = Get-Location
    if ($location.Provider.Name -ne 'FileSystem') {
        Stop-Wrapper "relkit requires a FileSystem location, got $($location.Provider.Name) at $location"
    }
    $start = [System.Diagnostics.ProcessStartInfo]::new($path)
    $start.WorkingDirectory = $location.ProviderPath
    $start.UseShellExecute = $false
    if ($PSVersionTable.PSVersion.Major -ge 6) {
        foreach ($argument in $script:arguments) {
            $start.ArgumentList.Add($argument)
        }
    } else {
        $quoted = foreach ($argument in $script:arguments) {
            ConvertTo-WindowsArgument $argument
        }
        $start.Arguments = @($quoted) -join ' '
    }
    # A -File launch inherits the native handles. A PowerShell caller can redirect
    # either stream inside the host, so return UTF-8 lines to its pipeline.
    if ($script:MyInvocation.Line) {
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $start.StandardOutputEncoding = [Text.Encoding]::UTF8
        $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    }
    $process = [System.Diagnostics.Process]::Start($start)
    try {
        if ($start.RedirectStandardOutput) {
            # update can wait for an answer after flushing a prompt without a newline.
            $out = $process.StandardOutput
            $err = $process.StandardError
            $promptBuffer = $null
            if ($script:arguments -contains 'update' -and
                $script:arguments -notcontains '--json' -and
                $script:arguments -notcontains '--dry-run' -and
                $script:arguments -notcontains '--yes' -and ![Console]::IsInputRedirected) {
                $promptBuffer = [char[]]::new(8192)
            }

            function Start-Read($reader) {
                if ($reader -eq $out -and $promptBuffer) {
                    return $reader.ReadAsync($promptBuffer, 0, $promptBuffer.Length)
                }
                return $reader.ReadLineAsync()
            }

            # A line of standard error goes to the error stream, where a caller redirects
            # it, as the record PowerShell itself makes of one: its formats print a record
            # with exactly this id as its text alone. Write-Error, or a function, adds a
            # command's name to the id, and an ordinary stage line then reads as a failure
            # of this script; a script block has no name to add.
            $writeDiagnostic = {
                [CmdletBinding()]
                param([string]$text)
                $ErrorActionPreference = 'Continue'
                $PSCmdlet.WriteError([Management.Automation.ErrorRecord]::new(
                        [Management.Automation.RemoteException]::new($text),
                        'NativeCommandErrorMessage', 'NotSpecified', $null))
            }

            # Keep a read pending on each pipe so neither can block the other.
            $readers = @($out, $err)
            $pending = @{}
            foreach ($reader in $readers) {
                $pending[$reader] = Start-Read $reader
            }
            while ($pending.Count) {
                [void][Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]$pending.Values)
                foreach ($reader in $readers) {
                    $task = $pending[$reader]
                    if (!$task -or !$task.IsCompleted) { continue }
                    $line = $task.GetAwaiter().GetResult()
                    $chunk = $reader -eq $out -and $promptBuffer
                    if ($null -eq $line -or ($chunk -and !$line)) {
                        $pending.Remove($reader)
                        continue
                    }
                    if ($chunk) { $line = [string]::new($promptBuffer, 0, $line) }
                    $pending[$reader] = Start-Read $reader
                    if ($reader -eq $out) {
                        $line
                    } else {
                        & $writeDiagnostic $line
                    }
                }
            }
        }
        $process.WaitForExit()
        exit $process.ExitCode
    } finally {
        $process.Dispose()
    }
}

$pin = [IO.Path]::ChangeExtension($PSCommandPath, '.pin')
if (-not [IO.File]::Exists($pin)) {
    Stop-Wrapper "no pin beside the wrapper: $pin"
}

# The build for this system, and on Windows on ARM the x64 build it falls back to when
# the pin names no ARM build: Windows runs it under emulation.
$fallback = $null
$windows = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
if ($windows) {
    $target = 'x86_64-pc-windows-msvc'
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') {
        $target = 'aarch64-pc-windows-msvc'
        $fallback = 'x86_64-pc-windows-msvc'
    }
} else {
    $machine = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
    switch ($machine) {
        'X64' { $architecture = 'x86_64' }
        'Arm64' { $architecture = 'aarch64' }
        default { Stop-Wrapper "relkit has no build for $machine" }
    }
    if ($IsMacOS) {
        $target = "$architecture-apple-darwin"
    } else {
        $libc = 'gnu'
        $loader = '/lib/ld-musl-*'
        $directory = [IO.Path]::GetDirectoryName($loader)
        if ([IO.Directory]::Exists($directory) -and
            [IO.Directory]::GetFiles($directory, [IO.Path]::GetFileName($loader)).Length -gt 0) {
            $libc = 'musl'
        }
        $target = "$architecture-unknown-linux-$libc"
    }
}

# Format 1, read as relkit reads it: ASCII with LF line ends, `format 1` first, then
# one `version`, one `url` and an `asset` line per target. Latin-1 keeps one character
# per byte, so a byte that is not ASCII is found where it is.
$text = [IO.File]::ReadAllText($pin, [Text.Encoding]::GetEncoding(28591))
$refused = [regex]::Match($text, '[^\t\n\x20-\x7e]')
if ($refused.Success) {
    $number = $text.Substring(0, $refused.Index).Split("`n").Length
    Stop-Wrapper "$pin line $number has a carriage return, another control character or a byte that is not ASCII; a pin is ASCII with LF line ends"
}
if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) {
    Stop-Wrapper "${pin}: the last line does not end with LF"
}
$format = $null
$version = $null
$url = $null
$asset = $null
$fallbackAsset = $null
$targets = @{}
$number = 0
foreach ($line in $text.Split("`n")) {
    $number++
    $fields = $line.Split([char[]]@([char]32, [char]9), [StringSplitOptions]::RemoveEmptyEntries)
    if ($fields.Length -eq 0 -or $fields[0].StartsWith('#')) {
        continue
    }
    $key = $fields[0]
    if (-not $format) {
        if ($key -cne 'format' -or $fields.Length -ne 2 -or $fields[1] -cne '1') {
            Stop-Wrapper "$pin is not a pin of format 1"
        }
        $format = '1'
        continue
    }
    switch -CaseSensitive ($key) {
        'version' {
            if ($fields.Length -ne 2) { Stop-Wrapper "$pin line $number`: version takes one value" }
            if ($version) { Stop-Wrapper "$pin line $number repeats version" }
            $version = $fields[1]
        }
        'url' {
            if ($fields.Length -ne 2) { Stop-Wrapper "$pin line $number`: url takes one value" }
            if ($url) { Stop-Wrapper "$pin line $number repeats url" }
            $url = $fields[1]
        }
        'asset' {
            if ($fields.Length -ne 5) {
                Stop-Wrapper "$pin line $number`: asset takes a target, an archive, its size and its SHA-256 digest"
            }
            if ($targets.ContainsKey($fields[1])) { Stop-Wrapper "$pin pins $($fields[1]) twice" }
            $targets[$fields[1]] = $true
            if ($fields[1] -ceq $target) {
                $asset = $fields
            } elseif ($fields[1] -ceq $fallback) {
                $fallbackAsset = $fields
            }
        }
        'format' { Stop-Wrapper "$pin line $number repeats format" }
        default { Stop-Wrapper "$pin has an unknown key: $key" }
    }
}
if (-not $format) { Stop-Wrapper "$pin is not a pin of format 1" }
if (-not $version) { Stop-Wrapper "$pin names no version" }
if (-not $url) { Stop-Wrapper "$pin names no url" }
if (-not $asset -and $fallbackAsset) {
    $target = $fallback
    $asset = $fallbackAsset
}
if (-not $asset) { Stop-Wrapper "no build for $target is pinned in $pin" }
$file = $asset[2]
if ($file -match '^\.|[/\\]') {
    Stop-Wrapper "$pin names an archive that is not a plain file name: $file"
}
if ($asset[3] -notmatch '^[0-9]+$') { Stop-Wrapper "$pin gives no size in bytes for $file" }
$size = [long]$asset[3]
$sha256 = $asset[4]
if ($sha256 -cnotmatch '^[0-9a-f]{64}$') { Stop-Wrapper "$pin gives no SHA-256 digest for $file" }

if ($windows) {
    if (-not $env:LOCALAPPDATA) { Stop-Wrapper 'LOCALAPPDATA is not set, so there is no cache for relkit' }
    $cache = [IO.Path]::Combine($env:LOCALAPPDATA, 'relkit', 'bin')
    $executable = 'relkit.exe'
} else {
    $executable = 'relkit'
    if ($IsMacOS) {
        if (-not $env:HOME) { Stop-Wrapper 'HOME is not set, so there is no cache for relkit' }
        $cache = [IO.Path]::Combine($env:HOME, 'Library', 'Caches', 'relkit', 'bin')
    } elseif ($env:XDG_CACHE_HOME -and $env:XDG_CACHE_HOME.StartsWith('/')) {
        $cache = [IO.Path]::Combine($env:XDG_CACHE_HOME, 'relkit', 'bin')
    } else {
        if (-not $env:HOME) { Stop-Wrapper 'HOME is not set, so there is no cache for relkit' }
        $cache = [IO.Path]::Combine($env:HOME, '.cache', 'relkit', 'bin')
    }
}

$entry = [IO.Path]::Combine($cache, $sha256, $executable)
if ([IO.File]::Exists($entry)) {
    Invoke-Relkit $entry
}

$shared = $null
if ($env:RELKIT_PINNED_CACHE) {
    $shared = [IO.Path]::Combine($env:RELKIT_PINNED_CACHE, $sha256, $file)
    if (-not [IO.File]::Exists($shared)) { $shared = $null }
}
if (-not $shared) {
    foreach ($argument in $arguments) {
        if ($argument -ceq '--') { break }
        if ($argument -ceq '--no-download') {
            $elsewhere = ''
            if ($env:RELKIT_PINNED_CACHE) { $elsewhere = ", nor its $file in RELKIT_PINNED_CACHE" }
            Stop-Wrapper "relkit $version is not in the cache $cache$elsewhere, and --no-download forbids downloading it; run it once without --no-download, or name a cache that keeps $file in RELKIT_PINNED_CACHE"
        }
    }
}

if ($env:RELKIT_DOWNLOAD_URL) {
    $base = $env:RELKIT_DOWNLOAD_URL
    $source = 'RELKIT_DOWNLOAD_URL'
} else {
    $base = $url
    $source = "the url of $pin"
}

# What runs killed more than a day ago left behind; a live run's directory is younger,
# and one Windows still holds is skipped.
$partial = [IO.Path]::Combine($cache, '.partial')
if ([IO.Directory]::Exists($partial)) {
    $limit = [DateTime]::UtcNow.AddDays(-1)
    foreach ($left in [IO.Directory]::GetFileSystemEntries($partial)) {
        try {
            if ([IO.File]::GetLastWriteTimeUtc($left) -lt $limit) {
                if ([IO.Directory]::Exists($left)) {
                    [IO.Directory]::Delete($left, $true)
                } else {
                    [IO.File]::Delete($left)
                }
            }
        } catch { }
    }
}
$part = [IO.Path]::Combine($partial, 'run.' + [Guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($part)
} catch {
    $part = $null
    Stop-Wrapper "cannot create a staging directory in $partial"
}
$archive = [IO.Path]::Combine($part, $file)
$address = $base.TrimEnd('/') + '/' + $file
if ($PSVersionTable.PSVersion.Major -lt 6) {
    [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}

function Get-Sha256([string]$path) {
    $stream = [IO.File]::OpenRead($path)
    try {
        $digest = [Security.Cryptography.SHA256]::Create().ComputeHash($stream)
    } finally {
        $stream.Dispose()
    }
    return [BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant()
}

# The size of the archive, then its digest: what is wrong with it, or nothing.
function Test-Archive([string]$origin) {
    $actual = (New-Object IO.FileInfo $archive).Length
    if ($actual -ne $size) {
        return "the $origin $file is $actual bytes, and $pin names $size"
    }
    $digest = Get-Sha256 $archive
    if ($digest -cne $sha256) {
        return "the $origin $file has SHA-256 $digest, and $pin names $sha256"
    }
    return $null
}

# One attempt: download, then the check; what went wrong, or nothing. Neither the
# address nor the exception's message is shown: either may carry credentials.
function Receive-Archive {
    if ([IO.File]::Exists($archive)) {
        [IO.File]::Delete($archive)
    }
    try {
        Invoke-WebRequest -Uri $address -OutFile $archive -UseBasicParsing
    } catch {
        $status = $null
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        if ($status) {
            return "HTTP status $status"
        }
        return "the request failed ($($_.Exception.GetType().Name))"
    }
    if (-not [IO.File]::Exists($archive)) {
        return "nothing was downloaded"
    }
    return Test-Archive 'downloaded'
}

if ($shared) {
    # A file there that is not the pinned one is a reason to stop, not to download.
    try {
        [IO.File]::Copy($shared, $archive)
    } catch {
        Stop-Wrapper "cannot read $shared of RELKIT_PINNED_CACHE"
    }
    $problem = Test-Archive 'shared'
    if ($problem) {
        Stop-Wrapper "RELKIT_PINNED_CACHE does not hold the pinned relkit ${version}: $problem"
    }
} else {
    $problem = $null
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        if ($attempt -gt 1) {
            Start-Sleep -Seconds ($attempt - 1)
        }
        $problem = Receive-Archive
        if (-not $problem) {
            break
        }
    }
    if ($problem) {
        Stop-Wrapper "could not download $file of relkit $version from $source after 3 attempts: $problem"
    }
}

if ($file.EndsWith('.zip')) {
    $member = $executable
} elseif ($file.EndsWith('.tar.gz')) {
    $member = $file.Substring(0, $file.Length - '.tar.gz'.Length) + '/' + $executable
} else {
    Stop-Wrapper "$pin names $file, which is neither a .tar.gz nor a .zip archive"
}
$staged = [IO.Path]::Combine($part, $executable)
if ($windows -and $file.EndsWith('.zip')) {
    Add-Type -AssemblyName System.IO.Compression
    $found = $false
    $stream = [IO.File]::OpenRead($archive)
    try {
        $zip = New-Object System.IO.Compression.ZipArchive($stream)
        foreach ($item in $zip.Entries) {
            if ($item.FullName -ceq $member) {
                $in = $item.Open()
                $out = [IO.File]::Open($staged, [IO.FileMode]::CreateNew)
                try { $in.CopyTo($out) } finally { $out.Dispose(); $in.Dispose() }
                $found = $true
                break
            }
        }
        $zip.Dispose()
    } finally {
        $stream.Dispose()
    }
    if (-not $found) { Stop-Wrapper "$file holds no $member where the release puts it" }
} else {
    if ($file.EndsWith('.zip')) {
        & unzip -q $archive $member -d $part 2>$null
    } else {
        & tar -xzf $archive -C $part $member 2>$null
    }
    $unpacked = [IO.Path]::Combine($part, $member)
    if (-not [IO.File]::Exists($unpacked)) { Stop-Wrapper "$file holds no $member where the release puts it" }
    [IO.File]::Move($unpacked, $staged)
    & chmod 755 $staged
    if ($LASTEXITCODE -ne 0) { Stop-Wrapper "cannot make $staged executable" }
}

# The entry's directory appears only now, and the entry only by a step that creates its
# name and fails on an existing one: an existing entry is never written over, and a run
# that loses the race runs the winner's file. On Windows that step is a move. Elsewhere
# .NET's move looks for the name first and then renames over whatever another run
# published meanwhile, so it is a hard link, as the sh wrapper makes.
#
# The archive is kept for a run that names this cache in RELKIT_PINNED_CACHE; this one
# does without.
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($entry))
$kept = [IO.Path]::Combine([IO.Path]::GetDirectoryName($entry), $file)
if ($windows) {
    try { [IO.File]::Move($archive, $kept) } catch { }
    try { [IO.File]::Move($staged, $entry) } catch { }
} else {
    & ln $archive $kept 2>$null
    & ln $staged $entry 2>$null
}
if (-not [IO.File]::Exists($entry)) {
    Stop-Wrapper "cannot publish relkit $version as $entry"
}
Remove-Staging
$part = $null
Invoke-Relkit $entry
