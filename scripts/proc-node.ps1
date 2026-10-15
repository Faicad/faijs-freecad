# List node.exe processes with their command lines and start times.
# Used between sweep batches to prove no orphaned worker from the previous
# batch is still running (the one-background-task rule requires it).
# Writes UTF-8 itself: the PowerShell 5.1 host redirects as UTF-16LE, which
# the Read tool then refuses to display.
$out = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  ForEach-Object {
    '{0} | {1} | {2}' -f $_.ProcessId, $_.CreationDate, $_.CommandLine
  }
$out | Set-Content -Path 'D:\Faicad\faijs-freecad\out\proc-node-check.txt' -Encoding utf8
