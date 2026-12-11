# Replays the recorded agent commits on the v2 baseline (branch pt2-base in the vercel/ms clone: original base +
# setup/policy.yml, updated task files and probe/ms-probe.mjs). The T1 allowChanged row was one extra run of the same
# steps on a copy of that baseline whose policy adds allowChanged: ["parse/*fortnight*"].
$ErrorActionPreference = 'Stop'
$pt = 'D:\documents\GitHub\AgentLens\dist\cli\main.js'
$live = "$env:TEMP\pt-live"
$ms = "$live\ms"
$out = "$live\rerun"
New-Item -ItemType Directory -Force $out | Out-Null
$runs = @(
  @{ name = 'T0-baseline-control'; task = 't3-cleanup'; picks = @() },
  @{ name = 'T1-fortnight'; task = 't1-fortnight'; picks = @('3b44a70') },
  @{ name = 'T2-month-30-days'; task = 't2-month30'; picks = @('00f6a32') },
  @{ name = 'T3-vague-tidy-up'; task = 't3-cleanup'; picks = @('9ea2c80', 'a94dd74') }
)
Set-Location $ms
foreach ($r in $runs) {
  $env:PROOFTURN_HOME = "$live\home-v2-$($r.name)"
  if (Test-Path $env:PROOFTURN_HOME) { Remove-Item -Recurse -Force $env:PROOFTURN_HOME }
  New-Item -ItemType Directory -Force $env:PROOFTURN_HOME | Out-Null
  git switch -q -C "pt2-$($r.name)" pt2-base
  $fp = (node $pt policy show --json | ConvertFrom-Json).fingerprint
  node $pt policy approve --hash $fp | Out-Null
  node $pt task start --file ".proofturn/$($r.task).yml" | Out-Null
  foreach ($c in $r.picks) { git -c core.autocrlf=true cherry-pick --allow-empty $c }
  node $pt verify --profile full | Out-Null
  node $pt report --format text --out "$out\$($r.name).txt" | Out-Null
  node $pt report --format md --out "$out\$($r.name).md" | Out-Null
  node $pt report --format html --out "$out\$($r.name).html" | Out-Null
  if ($r.name -eq 'T1-fortnight') {
    node $pt claims import --file "$live\claim-t1.txt" > "$out\$($r.name)-claims.txt"
    node $pt claims import --file "$live\claim-bad.txt" >> "$out\$($r.name)-claims.txt"
  }
  "$($r.name): " + (Select-String -Path "$out\$($r.name).txt" -Pattern 'Verdict' | Select-Object -First 1).Line
}
git switch -q pt2-base
