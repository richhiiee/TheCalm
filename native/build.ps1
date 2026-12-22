[CmdletBinding()]
param(
  [string]$Doubletake,
  [switch]$Tests
)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
if ((go env GOOS) -ne 'windows' -or (go env GOARCH) -ne 'amd64') {
    throw 'Build the Windows x64 package with Go for windows/amd64.'
}
$pinned = '3c768321b21e56b6a2581a498f1be56a98670e4d'
$cache = Join-Path $root '.cache\native'
$out = Join-Path $root 'dist\Windows helper'
New-Item -ItemType Directory -Path $cache,$out -Force | Out-Null
if (!$Doubletake) {
    $Doubletake = Join-Path $cache 'doubletake'
    if (!(Test-Path -LiteralPath $Doubletake)) {
        git clone --quiet --single-branch --depth 1 --branch v0.7.0 https://github.com/omarroth/doubletake.git $Doubletake
        if ($LASTEXITCODE) { throw 'Could not fetch the sender' }
    }
}
$head = git -C $Doubletake rev-parse HEAD
if ($LASTEXITCODE -or $head -ne $pinned) { throw 'Unexpected doubletake source revision' }
$temp = Join-Path $cache ('build-' + [guid]::NewGuid().ToString('N'))
$tree = Join-Path $temp 'sender'
New-Item -Path $tree -ItemType Directory -Force | Out-Null
$archive = Join-Path $temp 'upstream.zip'
$format = '{{if .Module}}{{if not .Module.Main}}{{if .Module.Replace}}{{.Module.Replace.Path}}|{{.Module.Replace.Version}}|{{.Module.Replace.Dir}}{{else}}{{.Module.Path}}|{{.Module.Version}}|{{.Module.Dir}}{{end}}{{end}}{{end}}'
try {
git -C $Doubletake archive --format=zip --output=$archive $pinned
if ($LASTEXITCODE) { throw 'Could not export the pinned sender' }
tar.exe -xf $archive -C $tree
if ($LASTEXITCODE) { throw 'Could not extract doubletake' }
Copy-Item -Path "$PSScriptRoot\airplay\source\*.go" -Destination "$tree\internal\airplay" -Force
Copy-Item -Path "$PSScriptRoot\airplay\cli\*.go" -Destination "$tree\cmd\doubletake" -Force
# Adapt the CLI prompt and the media handoff only. Pairing, transport and all
# receiver verification run unchanged. Do not start capture during setup.
$file = Join-Path $tree 'cmd\doubletake\main.go'
$code = [IO.File]::ReadAllText($file)
foreach ($marker in @('fmt.Print(prompt)','defer videoSink.Close()', 'log.Println("audio capture started")', 'if !*noAudio && session.HasAudio() {')) {
    if (!$code.Contains($marker)) { throw "Missing upstream integration point $marker" }
}
$code = $code.Replace('fmt.Print(prompt)','calmPrompt(prompt)').Replace('if !*noAudio && session.HasAudio() {',"calmAudio := false" + [Environment]::NewLine + 'if !*noAudio && session.HasAudio() {')
$code = $code.Replace('log.Println("audio capture started")','calmAudio = true')
$code = $code.Replace('defer videoSink.Close()', "defer videoSink.Close()" + [Environment]::NewLine + "airplay.StartCalmTab(calmAudio)")
[IO.File]::WriteAllText($file,"// CalmSkip 2026-12-22. JSON pairing prompt and browser input handoff." + [Environment]::NewLine + $code,(New-Object Text.UTF8Encoding($false)))
$previousCGO = $env:CGO_ENABLED
$env:CGO_ENABLED = '0'
try {
    Push-Location $tree
    try {
        gofmt -w $file
        if ($LASTEXITCODE) { throw 'Could not format the modified sender' }
        $modules = @(go list -mod=readonly -buildvcs=false -tags no_gstreamer -deps -f $format ./cmd/doubletake)
        if ($LASTEXITCODE) { throw 'Could not inventory the sender dependencies' }
        go build -mod=readonly -trimpath -buildvcs=false -tags no_gstreamer -o "$out\CalmSkipAirPlay.exe" ./cmd/doubletake
        if ($LASTEXITCODE) {throw 'AirPlay build failed'}
        if ($Tests) {
            go build -mod=readonly -trimpath -buildvcs=false -tags no_gstreamer -o "$cache\receiver.exe" ./cmd/doubletake-test-receiver
            if ($LASTEXITCODE) {throw 'Test receiver build failed'}
            go test -mod=readonly -buildvcs=false -tags no_gstreamer -run '^TestCalmTab' ./internal/airplay
            if ($LASTEXITCODE) {throw 'Tab input tests failed'}
        }
    } finally { Pop-Location }
    Push-Location "$PSScriptRoot\bridge"
    try {
        $modules += go list -mod=readonly -buildvcs=false -deps -f $format .
        if ($LASTEXITCODE) { throw 'Could not inventory the helper dependencies' }
        go build -mod=readonly -trimpath -buildvcs=false -o "$out\CalmSkipBridge.exe" .
        if ($LASTEXITCODE) {throw 'Helper build failed'}
        if ($Tests) {
            go test -mod=readonly -buildvcs=false ./...
            if ($LASTEXITCODE) {throw 'Helper tests failed'}
        }
    } finally { Pop-Location }
} finally { $env:CGO_ENABLED = $previousCGO }
Copy-Item -LiteralPath "$tree\LICENSE","$tree\COPYING.GPL" -Destination $out -Force
foreach ($name in 'Install.cmd','Install-Store.cmd','Uninstall.cmd') {
    $script = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $name)) -replace '\r?\n', [Environment]::NewLine
    [IO.File]::WriteAllText((Join-Path $out $name), $script, [Text.Encoding]::ASCII)
}
# Include the exact modified sender source and the licenses for the modules
# linked into the two binaries. No local module cache paths go in the package.
$senderSource = Join-Path $temp 'AirPlay source.zip'
tar.exe -acf $senderSource -C $tree .
if ($LASTEXITCODE) { throw 'Could not archive the modified sender' }
Copy-Item -LiteralPath $senderSource -Destination $out -Force
$notices = [Text.StringBuilder]::new()
[void]$notices.AppendLine(@"
CalmSkip for Windows

CalmSkipAirPlay.exe is a modified doubletake v0.7.0, revision $pinned.
https://github.com/omarroth/doubletake
The original and modified sender are distributed under the GNU Lesser General
Public License. See LICENSE and COPYING.GPL. This distribution includes the
complete modified sender in AirPlay source.zip. Changes dated 2026-12-22
add tab media input, JSON device discovery, and an interactive code prompt.
This software comes without warranty.

To rebuild the separate sender on Windows x64, extract its source, open
PowerShell in the folder containing go.mod with Go installed, and run

    `$env:CGO_ENABLED = '0'
    go build -mod=readonly -trimpath -buildvcs=false -tags no_gstreamer -o CalmSkipAirPlay.exe ./cmd/doubletake

Stop casting before replacing the executable. Other components communicate
with the sender as a separate process via standard input and output.

Go runtime and standard library
$(go version)
"@)
[void]$notices.AppendLine([IO.File]::ReadAllText((Join-Path (go env GOROOT) 'LICENSE')))
foreach ($record in ($modules | Where-Object { $_ } | Sort-Object -Unique)) {
    $module, $version, $dir = $record.Split('|')
    $files = Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -match '^(licen[cs]e|copying|patents|notice)' }
    if (!$files) { throw "Missing license for $module $version" }
    [void]$notices.AppendLine().AppendLine("$module $version")
    foreach ($notice in $files) {
        [void]$notices.AppendLine($notice.Name).AppendLine([IO.File]::ReadAllText($notice.FullName))
    }
}
[IO.File]::WriteAllText((Join-Path $out 'Third-party notices.txt'), $notices.ToString(), (New-Object Text.UTF8Encoding($false)))
Write-Host "Built CalmSkip Windows helper in $out"
} finally {
    $full = (Resolve-Path -LiteralPath $temp).ProviderPath
    if ((Split-Path $full -Parent) -eq (Resolve-Path -LiteralPath $cache).ProviderPath -and
        (Split-Path $full -Leaf) -cmatch '^build-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $full -Recurse -Force
    }
}
