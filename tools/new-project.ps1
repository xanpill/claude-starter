<#
  ClaudeStarter — create a new project (or add the harness to an existing one).

  New project:       new-project.ps1                       (asks everything)
                     new-project.ps1 -Name MyApp -Parent D:\Work -Remote https://github.com/me/myapp.git
  Existing project:  new-project.ps1 -Existing -Path D:\Work\OldApp
                     (copies only files that are missing, appends .gitignore lines, never overwrites)

  What it does: copy template\ → fill placeholders (name, date, machine, board port)
  → git init -b main → first commit → (optional) add origin + push → run harness self-test.
#>
param(
  [string]$Name,
  [string]$Parent,
  [string]$Path,
  [string]$Remote,
  [string]$MachineName,
  [switch]$Existing,
  [switch]$NoPrompt,
  [switch]$SkipTest
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$Utf8 = New-Object Text.UTF8Encoding $false   # UTF-8 without BOM (git/node friendly)
$Template = Join-Path (Split-Path $PSScriptRoot -Parent) 'template'

function Ask([string]$q, [string]$def) {
  if ($NoPrompt) { return $def }
  $suffix = ''
  if ($def) { $suffix = " [$def]" }
  $a = Read-Host "$q$suffix"
  if ([string]::IsNullOrWhiteSpace($a)) { return $def } else { return $a.Trim() }
}

function Say([string]$msg, [string]$color = 'Gray') { Write-Host $msg -ForegroundColor $color }

# Run git with a fallback identity when the machine has none (first commit must not fail).
# (PowerShell 5.1 turns a native tool's stderr into an error under 'Stop', so relax it here.)
function Invoke-Git([string]$dir, [string[]]$gitArgs) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try {
    $id = @()
    $null = & git -C $dir config user.email 2>&1
    if ($LASTEXITCODE -ne 0) { $id = @('-c', 'user.name=ClaudeStarter', '-c', 'user.email=starter@localhost.invalid') }
    $out = & git -C $dir @id @gitArgs 2>&1
    return @{ ok = ($LASTEXITCODE -eq 0); out = (($out | ForEach-Object { "$_" }) -join "`n").Trim() }
  } finally { $ErrorActionPreference = $old }
}

# ---------- where ----------
if ($Existing) {
  if (-not $Path) { $Path = Ask 'Existing project folder' '' }
  if (-not $Path -or -not (Test-Path $Path -PathType Container)) { throw "Folder not found: $Path" }
  $Target = (Resolve-Path $Path).Path
  if (-not $Name) { $Name = Ask 'Project name' (Split-Path $Target -Leaf) }
} else {
  if (-not $Name) { $Name = Ask 'Project name (also the folder name, English recommended)' '' }
  if (-not $Name) { throw 'A project name is required' }
  if (-not $Parent) { $Parent = Ask 'Create it inside folder' (Join-Path $env:USERPROFILE 'Downloads\ClaudeWork') }
  $Target = Join-Path $Parent $Name
  if ((Test-Path $Target) -and (Get-ChildItem $Target -Force | Select-Object -First 1)) {
    throw "$Target already exists and is not empty - for an existing project use add-to-existing.bat"
  }
}
if ($Name -match '["\\/:*?<>|]') { throw 'Project name must not contain " \ / : * ? < > |' }
# Friendly machine name for commits/logs ("เครื่อง <name>"); asked in English because the console can't show Thai.
if (-not $MachineName) { $MachineName = 'เครื่อง ' + (Ask 'Short name for this PC' $env:USERNAME) }
if (-not $Existing -and -not $PSBoundParameters.ContainsKey('Remote')) {
  $Remote = Ask 'Git remote URL (empty = no GitHub yet)' ''
}

# Board port: stable per project name, 8800-8989 (keeps clear of other local tools), skip ports in use.
$hash = 0; foreach ($ch in $Name.ToCharArray()) { $hash = ($hash * 31 + [int]$ch) % 100000 }
$Port = 8800 + ($hash % 190)
$used = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.LocalPort })
while ($used -contains $Port) { $Port++ }

$Vars = @{
  '{{PROJECT_NAME}}' = $Name
  '{{DATE}}'         = (Get-Date -Format 'yyyy-MM-dd')
  '{{MACHINE_NAME}}' = $MachineName
  '{{COMPUTERNAME}}' = $env:COMPUTERNAME
  '{{BOARD_PORT}}'   = "$Port"
}
# Only these files carry placeholders (page.html's {{BOARD_TITLE}} is filled at runtime — leave it).
$Templated = @('CLAUDE.md', 'harness.json', 'log.md', 'TODO.md', 'docs\ARCHITECTURE.md', '.claude\launch.json')

# ---------- copy ----------
Say "`n-> $Target" 'Cyan'
New-Item -ItemType Directory -Force $Target | Out-Null
$copied = 0; $skipped = @()
Get-ChildItem $Template -Recurse -Force -File | ForEach-Object {
  $rel = $_.FullName.Substring($Template.Length + 1)
  $dest = Join-Path $Target $rel
  if ($rel -eq '.gitignore' -and (Test-Path $dest)) {
    # Existing project: append the harness lines it is missing, keep everything else.
    $have = [IO.File]::ReadAllLines($dest)
    $add = [IO.File]::ReadAllLines($_.FullName) | Where-Object { $_ -and -not $_.StartsWith('#') -and ($have -notcontains $_) }
    if ($add) { [IO.File]::AppendAllText($dest, "`r`n# --- ClaudeStarter harness ---`r`n" + ($add -join "`r`n") + "`r`n", $Utf8) }
    return
  }
  if ($rel -eq 'CLAUDE.md' -and (Test-Path $dest)) {
    # Existing project that already has a CLAUDE.md: keep it, put the harness rules next to it
    # and import them; kickoff merges the two later (session-start flags KICKOFF-PENDING).
    $text = [IO.File]::ReadAllText($_.FullName, $Utf8)
    foreach ($k in $Vars.Keys) { $text = $text.Replace($k, $Vars[$k]) }
    [IO.File]::WriteAllText((Join-Path $Target 'CLAUDE.starter.md'), $text, $Utf8)
    $note = "`r`n`r`n<!-- KICKOFF-PENDING: merge CLAUDE.starter.md into this file, then delete it and this line (skill kickoff) -->`r`n@CLAUDE.starter.md`r`n"
    [IO.File]::AppendAllText($dest, $note, $Utf8)
    $skipped += 'CLAUDE.md (added an import of CLAUDE.starter.md instead)'
    return
  }
  if (Test-Path $dest) { $skipped += $rel; return }
  New-Item -ItemType Directory -Force (Split-Path $dest -Parent) | Out-Null
  if ($Templated -contains $rel) {
    $text = [IO.File]::ReadAllText($_.FullName, $Utf8)
    foreach ($k in $Vars.Keys) { $text = $text.Replace($k, $Vars[$k]) }
    [IO.File]::WriteAllText($dest, $text, $Utf8)
  } else {
    Copy-Item $_.FullName $dest
  }
  $copied++
}
Say "  copied $copied files" 'Green'
if ($skipped.Count) { Say ("  kept existing files (not overwritten): " + ($skipped -join ', ')) 'Yellow' }

# ---------- git ----------
if (-not (Test-Path (Join-Path $Target '.git'))) {
  $r = Invoke-Git $Target @('init', '-q', '-b', 'main'); if (-not $r.ok) { throw "git init failed: $($r.out)" }
}
$branch = (Invoke-Git $Target @('symbolic-ref', '--short', 'HEAD')).out
if ($branch -and $branch -ne 'main') {
  Say "  ! current branch is '$branch' - the hooks only sync the branch in harness.json ('main'); edit harness.json if needed" 'Yellow'
}
$null = Invoke-Git $Target @('add', '-A')
$msg = 'Add ClaudeStarter harness'
if (-not $Existing) { $msg = 'Initial project from ClaudeStarter' }
$r = Invoke-Git $Target @('commit', '-q', '-m', $msg)
if ($r.ok) { Say "  git commit: $msg" 'Green' } else { Say "  git commit: nothing to commit / $($r.out)" 'Yellow' }

if ($Remote) {
  $has = ((Invoke-Git $Target @('remote')).out -split "`n") -contains 'origin'
  if (-not $has) { $null = Invoke-Git $Target @('remote', 'add', 'origin', $Remote) }
  $r = Invoke-Git $Target @('push', '-q', '-u', 'origin', 'HEAD:main')
  if ($r.ok) { Say "  pushed to $Remote" 'Green' }
  else { Say "  ! push failed (create an EMPTY repo on GitHub first / permissions): $($r.out)" 'Yellow' }
}

# ---------- self-test ----------
if (-not $SkipTest) {
  Push-Location $Target
  try {
    $ErrorActionPreference = 'Continue'
    $out = (& node --test "scripts/**/*.test.mjs" 2>&1 | ForEach-Object { "$_" }) -join "`n"
    if ($LASTEXITCODE -eq 0) { Say '  harness self-test passed' 'Green' }
    else { Say "  X harness self-test FAILED:`n$out" 'Red' }
  } finally { Pop-Location; $ErrorActionPreference = 'Stop' }
}

Say "`nDone: $Name" 'Cyan'
Say "  Folder:     $Target"
Say "  TODO board: todo-board.bat -> http://localhost:$Port"
Say "  Next: open Claude Code in this folder and type: kickoff  (or the Thai phrase in README)"
