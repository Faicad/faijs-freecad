# Run one rebased-sweep batch for the R-8 v2 blast-radius set, but only after
# proving no orphaned worker from the previous batch is still alive.
#
# Why the guard is here and not in the shell one-liner: the one-background-task
# rule requires a PROCESS-LEVEL confirmation between batches — a completed
# parent does not prove its spawned worker died. An orphan would keep writing
# into the same fcstd-port step directory as the next batch and corrupt it.
param([int]$Skip = 0, [int]$Limit = 20)

$repo = 'D:\Faicad\faijs-freecad'
$log = Join-Path $repo ("out\r8v2-b{0:d2}.log" -f (($Skip / $Limit) + 1))
Set-Location $repo

$orphans = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*rebased-convert-one*' }
if ($orphans) {
  "ABORT: {0} orphaned sweep worker(s) still running; not starting batch." -f $orphans.Count |
    Set-Content -Path $log -Encoding utf8
  exit 1
}

$node = Join-Path $repo 'node_modules\tsx\dist\cli.mjs'
$report = Join-Path $repo ("out\r8v2-b{0:d2}.json" -f (($Skip / $Limit) + 1))
& node $node 'scripts/rebased-sweep.ts' '--only' 'out/r8-v2-blast.txt' `
  '--skip' $Skip '--limit' $Limit '--report' $report 2>&1 | Set-Content -Path $log -Encoding utf8
"batch skip=$Skip limit=$Limit finished" | Add-Content -Path $log -Encoding utf8
