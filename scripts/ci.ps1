#!/usr/bin/env pwsh
param(
    [Parameter(Position = 0, HelpMessage = '"all" to log full output to ci.log. Default: direct console output.')]
    [string]$Mode
)

# NOTE: Must be 'Continue', NOT 'Stop'. The script checks $LASTEXITCODE explicitly
# after every npm/node call (see Step). With 'Stop', Windows PowerShell 5.1 turns
# *any* stderr line from a native command (npm writes "npm error ..." to stderr on
# failure) into a terminating NativeCommandError. That exception jumps out of Step
# BEFORE $script:failures.Add($Label) runs - so a failing step is never recorded and
# the final summary wrongly prints "All CI checks passed". Keep 'Continue' and rely
# on the explicit $LASTEXITCODE checks below.
# NOTE: Keep this file pure ASCII. Windows PowerShell 5.1 reads UTF-8 without BOM
# as ANSI/GBK, which corrupts non-ASCII string literals and causes parser errors.
$ErrorActionPreference = 'Continue'
# StrictMode hosts: $LASTEXITCODE only exists after the first native command.
# Initialise it so the first `if ($LASTEXITCODE -ne 0)` check doesn't throw.
$LASTEXITCODE = 0

# Decode external (Node) command stdout as UTF-8 instead of the system
# default GBK/CP936. Without this, vitest/eslint/tsc output is mis-decoded
# as GBK and re-encoded into the log as mojibake.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$ROOT = Split-Path -Parent $PSScriptRoot
Set-Location $ROOT

# Determine mode
$allMode = $false
if ($PSBoundParameters.ContainsKey('Mode')) {
    if ($Mode -ne 'all') {
        Write-Host "ERROR: Mode must be 'all', got '$Mode'" -ForegroundColor Red
        exit 1
    }
    $allMode = $true
}

if ($allMode) {
    $script:ciLogPath = Join-Path $ROOT 'ci.log'
}

$script:globalStart = Get-Date
$script:failures = [System.Collections.Generic.List[string]]::new()

function Step {
    param([string]$Label, [ScriptBlock]$Block)
    $start = Get-Date
    Write-Host "==> $Label"
    & $Block
    if ($LASTEXITCODE -ne 0) {
        if ($allMode) {
            $script:failures.Add($Label)
        } else {
            exit $LASTEXITCODE
        }
    }
    $elapsed = (Get-Date) - $start
    $total = (Get-Date) - $script:globalStart
    Write-Host "    ($($elapsed.TotalSeconds.ToString('0.0'))s / total $($total.TotalSeconds.ToString('0.0'))s)" -ForegroundColor DarkGray
}

$ciMain = {
# Standalone single-package repo: lint -> typecheck -> build -> test
# (with stderr zero tolerance) -> fcstd->faijs->fcstd parity gate -> pack.
# Mirrors ../faijs/scripts/ci.ps1's skeleton, trimmed to one package
# (no workspaces / demo e2e / doc-sync).
# Keep step order aligned with .github/workflows/ci.yml. Scope difference:
# GitHub runs the whole scripts/roundtrip-pass.txt; this local run only the
# first FAIJS_ROUNDTRIP_LIMIT entries (default 2) to save local compute.

Step -Label '1/6  npm run lint' -Block { npm run lint }

Step -Label '2/6  npm run typecheck' -Block { npm run typecheck }

Step -Label '3/6  npm run build' -Block {
    # build produces dist/ (gitignored); a fresh checkout has nothing until
    # this runs, and the pack step depends on it.
    npm run build
}

Write-Host "==> 4/6  npm run test (external hard watchdog; budget 30 minutes)"
$start3 = Get-Date
$tmpVitest = [System.IO.Path]::GetTempFileName()
$testBudgetMs = if ($env:FAIJS_TEST_BUDGET_MS) { [int]$env:FAIJS_TEST_BUDGET_MS } else { 1800000 } # 30 minutes
# Hard watchdog: vitest's per-test testTimeout cannot interrupt a synchronous
# native deadlock (its timers are frozen while the event loop is blocked).
# The outer process-level watchdog kills the process tree on budget overrun so
# CI never hangs forever on one deadlocked test (scripts/run-tests-with-watchdog.mjs).
node scripts/run-tests-with-watchdog.mjs --budget-ms $testBudgetMs -- npm run test 2>&1 | Tee-Object -FilePath $tmpVitest -Append
if ($LASTEXITCODE -ne 0) {
    if ($allMode) {
        $script:failures.Add('4/6  npm run test')
    } else {
        exit $LASTEXITCODE
    }
}

# Check for stderr - ANY stderr output fails CI (zero tolerance).
# Rule: If a test intentionally triggers an error condition, it must spy on
# console.warn/error within that test and assert the message was captured.
$stderrLines = [System.Collections.Generic.List[string]]::new()
$inStderr = $false
Get-Content $tmpVitest | ForEach-Object {
    if ($_ -match '^stderr \|') {
        $inStderr = $true
        $stderrLines.Add($_)
    } elseif ($inStderr) {
        if ($_ -match '^\s') {
            $stderrLines.Add($_)
        } else {
            $inStderr = $false
        }
    }
}
if ($stderrLines.Count -gt 0) {
    Write-Host "`nERROR: Tests produced stderr output - all test stderr must be resolved." -ForegroundColor Red
    $stderrLines | ForEach-Object { Write-Host $_ }
    if ($allMode) {
        $script:failures.Add('4/6  npm run test (stderr)')
    } else {
        exit 1
    }
}
Remove-Item $tmpVitest -ErrorAction SilentlyContinue
$total3 = (Get-Date) - $script:globalStart
Write-Host "    (total $($total3.TotalSeconds.ToString('0.0'))s)" -ForegroundColor DarkGray

Step -Label '5/6  fcstd->faijs->fcstd parity gate (local subset)' -Block {
    # Local runs only the first FAIJS_ROUNDTRIP_LIMIT entries of the pass list
    # (default 2) to save local compute; the GitHub workflow runs the whole
    # scripts/roundtrip-pass.txt. Same script, corpus root and tolerances.
    $rtLimit = if ($env:FAIJS_ROUNDTRIP_LIMIT) { [int]$env:FAIJS_ROUNDTRIP_LIMIT } else { 2 }
    node scripts/roundtrip-gate.mjs --only scripts/roundtrip-pass.txt --limit $rtLimit
}

Step -Label '6/6  npm pack (local packability)' -Block {
    npm pack
}
}

# Execute - pipe all streams (6=&1) to console; in allMode also persist to ci.log.
if ($allMode) {
    $sw = [System.IO.StreamWriter]::new($script:ciLogPath, $false, [System.Text.UTF8Encoding]::new($false))
    try {
        & $ciMain *>&1 | ForEach-Object {
            $_                       # keep native stream rendering on console
            $sw.WriteLine([string]$_)
        }
    } finally {
        $sw.Dispose()
    }
} else {
    & $ciMain
}

$total = (Get-Date) - $script:globalStart
if ($script:failures.Count -gt 0) {
    $summary = New-Object System.Collections.Generic.List[string]
    $summary.Add('')
    $summary.Add('============================================')
    $summary.Add('  FAILED STEPS:')
    foreach ($f in $script:failures) {
        $summary.Add("    - $f")
    }
    $summary.Add('============================================')
    $summary.Add("==> CI checks completed with $($script:failures.Count) failure(s) (total $($total.TotalSeconds.ToString('0.0'))s)")
    foreach ($l in $summary) { Write-Host $l -ForegroundColor Red }
    if ($allMode) {
        Add-Content -Path $script:ciLogPath -Value $summary -Encoding utf8
    }
    exit 1
} else {
    $msg = "==> All CI checks passed (total $($total.TotalSeconds.ToString('0.0'))s)"
    Write-Host $msg
    if ($allMode) {
        Add-Content -Path $script:ciLogPath -Value $msg -Encoding utf8
    }
}
