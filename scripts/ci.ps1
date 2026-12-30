#!/usr/bin/env pwsh
param(
    [Parameter(Position = 0, HelpMessage = '"all" to log full output to ci.log. Default: direct console output.')]
    [string]$Mode
)

# NOTE: Must be 'Continue', NOT 'Stop'. The script checks $LASTEXITCODE explicitly
# after every npm/node call (see Step/TestStage). With 'Stop', Windows PowerShell
# 5.1 turns *any* stderr line from a native command (npm writes "npm error ..." to
# stderr on failure) into a terminating NativeCommandError. That exception jumps
# out of Step BEFORE $script:failures.Add($Label) runs - so a failing step is never
# recorded and the final summary wrongly prints "All CI checks passed". Keep
# 'Continue' and rely on the explicit $LASTEXITCODE checks below.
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
$script:allMode = $allMode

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
        if ($script:allMode) {
            $script:failures.Add($Label)
        } else {
            exit $LASTEXITCODE
        }
    }
    $elapsed = (Get-Date) - $start
    $total = (Get-Date) - $script:globalStart
    Write-Host "    ($($elapsed.TotalSeconds.ToString('0.0'))s / total $($total.TotalSeconds.ToString('0.0'))s)" -ForegroundColor DarkGray
}

# Run one test stage (unit / integration / performance) under the external hard
# watchdog, capture its output to a temp file, and enforce the zero-stderr rule:
# ANY "stderr |" line from vitest fails the stage (tests that intentionally hit
# an error path must spy on console.warn/error and assert the captured message).
function TestStage {
    param(
        [string]$Label,
        [string]$NpmScript,
        [int]$BudgetMs
    )
    $start = Get-Date
    Write-Host "==> $Label (external hard watchdog; budget $BudgetMs ms)"
    $tmpVitest = [System.IO.Path]::GetTempFileName()
    node scripts/run-tests-with-watchdog.mjs --budget-ms $BudgetMs -- npm run $NpmScript 2>&1 | Tee-Object -FilePath $tmpVitest -Append
    $code = $LASTEXITCODE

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
    Remove-Item $tmpVitest -ErrorAction SilentlyContinue

    if ($code -ne 0) {
        if ($script:allMode) {
            $script:failures.Add($Label)
            return
        }
        exit $code
    }
    if ($stderrLines.Count -gt 0) {
        Write-Host "`nERROR: Tests produced stderr output - all test stderr must be resolved." -ForegroundColor Red
        $stderrLines | ForEach-Object { Write-Host $_ }
        if ($script:allMode) {
            $script:failures.Add("$Label (stderr)")
            return
        }
        exit 1
    }

    $elapsed = (Get-Date) - $start
    $total = (Get-Date) - $script:globalStart
    Write-Host "    ($($elapsed.TotalSeconds.ToString('0.0'))s / total $($total.TotalSeconds.ToString('0.0'))s)" -ForegroundColor DarkGray
}

$ciMain = {
# Standalone single-package repo CI, aligned with .github/workflows/ci.yml:
#   integrity -> lint -> typecheck -> build
#   -> unit tests -> integration tests -> performance tests
#   -> fcstd->faijs->fcstd parity gate -> release boundary/no-FreeCAD smoke
#   -> pack.
# Test suites are partitioned by vitest.groups.ts (unit / integration / perf)
# so each category runs as its own stage with its own watchdog budget and the
# same zero-stderr gate. Scope difference vs GitHub: GitHub runs the whole
# scripts/roundtrip-pass.txt; this local run only the first
# FAIJS_ROUNDTRIP_LIMIT entries (default 2) to save local compute.

Step -Label '1/10 file encoding integrity' -Block {
    node scripts/check-file-encoding.mjs
}

Step -Label '2/10 npm run lint' -Block { npm run lint }

Step -Label '3/10 npm run typecheck' -Block { npm run typecheck }

Step -Label '4/10 npm run build' -Block {
    # build produces dist/ (gitignored); a fresh checkout has nothing until
    # this runs, and later smoke/pack steps depend on it.
    npm run build
}

$defaultTestBudget = if ($env:FAIJS_TEST_BUDGET_MS) { [int]$env:FAIJS_TEST_BUDGET_MS } else { 1800000 } # 30 minutes
$unitBudget = if ($env:FAIJS_UNIT_BUDGET_MS) { [int]$env:FAIJS_UNIT_BUDGET_MS } else { $defaultTestBudget }
$integrationBudget = if ($env:FAIJS_INTEGRATION_BUDGET_MS) { [int]$env:FAIJS_INTEGRATION_BUDGET_MS } else { $defaultTestBudget }
$perfBudget = if ($env:FAIJS_PERF_BUDGET_MS) { [int]$env:FAIJS_PERF_BUDGET_MS } else { 600000 } # 10 minutes

TestStage -Label '5/10 unit tests' -NpmScript 'test:unit' -BudgetMs $unitBudget
TestStage -Label '6/10 integration tests' -NpmScript 'test:integration' -BudgetMs $integrationBudget
TestStage -Label '7/10 performance tests' -NpmScript 'test:perf' -BudgetMs $perfBudget

Step -Label '8/10 fcstd->faijs->fcstd parity gate (local subset)' -Block {
    # Local runs only the first FAIJS_ROUNDTRIP_LIMIT entries of the pass list
    # (default 2) to save local compute; the GitHub workflow runs the whole
    # scripts/roundtrip-pass.txt. Same script, corpus root and tolerances.
    $rtLimit = if ($env:FAIJS_ROUNDTRIP_LIMIT) { [int]$env:FAIJS_ROUNDTRIP_LIMIT } else { 2 }
    node scripts/roundtrip-gate.mjs --only scripts/roundtrip-pass.txt --limit $rtLimit
}

Step -Label '9/10 release boundary + no-FreeCAD bidirectional smoke' -Block {
    node scripts/check-release-boundary.mjs
    if ($LASTEXITCODE -eq 0) {
        node scripts/smoke-no-freecad.mjs
    }
}

Step -Label '10/10 npm pack (local packability)' -Block {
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