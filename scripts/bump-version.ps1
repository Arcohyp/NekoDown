<#
.SYNOPSIS
    Bump NekoDown version across all source files.
.DESCRIPTION
    Updates version in Cargo.toml, tauri.conf.json, neko-down.ps1,
    and inserts a new changelog entry in README.md.
    Then stages, commits, tags, and pushes.
.PARAMETER NewVersion
    Semantic version string, e.g. "3.4.0" or "3.3.5".
.PARAMETER DryRun
    Show what would change without modifying files.
.PARAMETER Dev
    Development mode — update version files and commit, but do NOT tag or push.
    Useful when you want to bump the version for in-repo testing before release.
.PARAMETER NoPush
    Stage, commit, tag, but do NOT push to remote.
.EXAMPLE
    .\scripts\bump-version.ps1 3.4.0
    # Full release: bump → commit → tag → push (triggers workflow)
.EXAMPLE
    .\scripts\bump-version.ps1 3.4.0 -Dev
    # Dev mode: bump → commit only (no tag, no workflow trigger)
.EXAMPLE
    .\scripts\bump-version.ps1 3.4.0 -DryRun
    # Preview what would change
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$NewVersion,

    [switch]$DryRun,
    [switch]$Dev,
    [switch]$NoPush
)

if ($NewVersion -notmatch '^\d+\.\d+\.\d+$') {
    Write-Error "Invalid version '${NewVersion}'. Expected format: x.y.z (e.g. 3.4.0)"
    exit 1
}

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Definition)
$Today = Get-Date -Format "yyyy-MM-dd"

# ── File manifests ──────────────────────────────────────────────────

$files = @(
    @{
        Path    = Join-Path $Root "gui-tauri\src-tauri\Cargo.toml"
        Pattern = 'version = "\d+\.\d+\.\d+"'
        Replace = 'version = "' + $NewVersion + '"'
        Label   = 'Cargo.toml'
    }
    @{
        Path    = Join-Path $Root "gui-tauri\src-tauri\tauri.conf.json"
        Pattern = '"version": "\d+\.\d+\.\d+",?'
        Replace = '"version": "' + $NewVersion + '",'
        Label   = 'tauri.conf.json'
    }
    @{
        Path    = Join-Path $Root "neko-down.ps1"
        Pattern = '\$script:Version = "\d+\.\d+\.\d+"'
        Replace = '$script:Version = "' + $NewVersion + '"'
        Label   = 'neko-down.ps1'
    }
)

# ── Phase 1: Update mechanical version files ────────────────────────

Write-Host "`n==> Bumping version to $NewVersion" -ForegroundColor Cyan

foreach ($f in $files) {
    # Read/write at the byte level to avoid Windows PowerShell 5.1 default-encoding
    # mojibake (files are UTF-8 without BOM; Get-Content/Set-Content -Encoding UTF8
    # adds a BOM and may misread bytes as GBK on zh-CN systems).
    $bytes = [System.IO.File]::ReadAllBytes($f.Path)
    $content = [System.Text.Encoding]::UTF8.GetString($bytes)
    if ($content.Length -gt 0 -and $content[0] -eq [char]0xFEFF) { $content = $content.Substring(1) }
    if ($content -match $f.Pattern) {
        $newContent = $content -replace $f.Pattern, $f.Replace
        if (-not $DryRun) {
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($f.Path, $newContent, $utf8NoBom)
        }
        Write-Host "  ✓ $($f.Label)" -ForegroundColor Green
    } else {
        Write-Warning "  ⚠ Pattern not matched in $($f.Label)"
    }
}

# ── Phase 2: Update README.md changelog ──────────────────────────────

$readmePath = Join-Path $Root "README.md"
# Byte-level read (UTF-8 no BOM safe, same rationale as Phase 1)
$readmeBytes = [System.IO.File]::ReadAllBytes($readmePath)
$readme = [System.Text.Encoding]::UTF8.GetString($readmeBytes)
if ($readme.Length -gt 0 -and $readme[0] -eq [char]0xFEFF) { $readme = $readme.Substring(1) }

$insertMarker = "详见 [GitHub Releases]"
$idx = $readme.IndexOf($insertMarker)
if ($idx -ge 0) {
    # Find the blank line after the "详见 GitHub Releases" paragraph
    $afterLink = $readme.IndexOf("`n`n", $idx)
    if ($afterLink -lt 0) { $afterLink = $idx }

    # Build the new changelog entry
    $newEntry = @"

### v$NewVersion ($Today)

- (TODO: fill release notes)

"@

    $newReadme = $readme.Substring(0, $afterLink + 2) + $newEntry + $readme.Substring($afterLink + 2).TrimStart()

    if (-not $DryRun) {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($readmePath, $newReadme, $utf8NoBom)
    }
    Write-Host "  ✓ README.md changelog" -ForegroundColor Green
} else {
    Write-Warning "  ⚠ Could not find changelog section in README.md"
}

# ── Phase 3: git operations ─────────────────────────────────────────

if (-not $DryRun) {
    Write-Host "`n==> Staging changes..." -ForegroundColor Cyan
    git add -A
    git commit -m "chore: bump version to ${NewVersion}"

    if ($Dev) {
        Write-Host "`n✅ Version ${NewVersion} bumped (dev mode — no tag, no push, no workflow)" -ForegroundColor Green
        Write-Host "   When ready to release, run:  git tag -a v${NewVersion} -m \"v${NewVersion}\"; git push origin v${NewVersion}" -ForegroundColor Cyan
        exit 0
    }

    Write-Host "`n==> Tagging v${NewVersion}..." -ForegroundColor Cyan
    git tag -a "v${NewVersion}" -m "v${NewVersion}"

    if (-not $NoPush) {
        Write-Host "`n==> Pushing commit + tag..." -ForegroundColor Cyan
        git push
        git push origin "v${NewVersion}"
        Write-Host "  ✓ Pushed to remote" -ForegroundColor Green
    } else {
        Write-Host "`n  (--NoPush: skipping push)" -ForegroundColor Yellow
    }

    Write-Host "`n✅ Version ${NewVersion} released!" -ForegroundColor Green
    Write-Host "   Check the workflow at: https://github.com/Arcohyp/NekoDown/actions" -ForegroundColor Cyan
} else {
    Write-Host "`n(Dry-run mode — no files changed)" -ForegroundColor Yellow
}
