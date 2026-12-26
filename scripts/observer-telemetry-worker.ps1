$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
function Respond($response) {
  [Console]::Out.WriteLine(($response | ConvertTo-Json -Depth 16 -Compress))
  [Console]::Out.Flush()
}
try {
  Add-Type -Path (Join-Path $PSScriptRoot 'native/observer-reader.cs')
  $reader=New-Object RiftCastObserverReader
  $sourceSession=''
  $confirmedSession=''
  $confirmedReplay=$null
  $replayPath=$null
  $observerSession=$null
  Respond @{type='ready';protocol=1}
  while($null -ne ($line=[Console]::In.ReadLine())) {
    if($line.Length -gt 4096){throw 'Invalid request'}
    $request=$line|ConvertFrom-Json
    if($request.type -eq 'shutdown'){break}
    if($request.type -ne 'read' -or $request.id -isnot [int] -or $request.id -le 0){throw 'Invalid request'}
    # Both local replays and live spectating can run with Replay API disabled. Bind the listener to a
    # unique spectator process and its creation time before the first read.
    $verifyLaunch=($request.args.Count -eq 1 -and $request.args[0] -eq 'live-observer')
    if($verifyLaunch){
      try {
        $games=@(Get-Process -Name 'League of Legends' -ErrorAction Stop)
        if($games.Count -ne 1){throw 'ambiguous'}
        $gamePid=$games[0].Id
        $started=$games[0].StartTime.ToUniversalTime().Ticks
        $session=[string]$gamePid+':'+[string]$started
        if($confirmedSession -ne $session){
          $listener=@(Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName MSFT_NetTCPConnection -Filter 'LocalPort=2999 AND State=2' -OperationTimeoutSec 2 | Where-Object {$_.LocalAddress -eq '127.0.0.1'})
          if($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $gamePid){throw 'listener'}
          $owner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$gamePid) -OperationTimeoutSec 2
          if($owner.Name -ne 'League of Legends.exe'){throw 'not-game'}
          $confirmedReplay=$null
          $local=[regex]::Match($owner.CommandLine,'(?i)^\s*"[^"\r\n]+[\\/]League of Legends\.exe"\s+"([a-z]:[\\/][^"\r\n]+\.rofl)"(?:\s|$)')
          if($local.Success -and $owner.CommandLine -notmatch '"spectator '){
            $confirmedReplay=$local.Groups[1].Value
            if(-not [IO.File]::Exists($confirmedReplay)){throw 'missing-replay'}
          } elseif($owner.CommandLine -notmatch '"spectator [^"\r\n]+"' -or $owner.CommandLine -match '\.rofl"'){throw 'not-spectating'}
          $confirmedSession=$session
        }
        $result=$reader.Sample($gamePid,$started)
        if($result.ok){
          if($confirmedReplay){$result['localReplayVerified']=$true}
          else{$result['liveObserverVerified']=$true}
        }
      } catch {
        $confirmedSession=''
        $confirmedReplay=$null
        $result=@{ok=$false;reason='spectator-unconfirmed'}
      }
    } else {
      $result=$reader.Sample()
    }
    if($result.ok) {
      $currentSession=[string]$result.pid+':'+[string]$result.processSession
      if($currentSession -ne $sourceSession) {
        $sourceSession=$currentSession
        $replayPath=$null
        $observerSession=$null
        try {
          $processInfo=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$result.pid) -OperationTimeoutSec 3
          if($processInfo.Name -eq 'League of Legends.exe') {
            $pathMatch=[regex]::Match($processInfo.CommandLine,'(?i)"([^"\r\n]+\.rofl)"')
            if($pathMatch.Success -and [IO.Path]::IsPathRooted($pathMatch.Groups[1].Value)) {
              $replayPath=$pathMatch.Groups[1].Value
            }
            $liveMatch=[regex]::Match($processInfo.CommandLine,'"spectator ([^"\r\n]+)"')
            $targetMatch=[regex]::Match($processInfo.CommandLine,'"-TargetPuuid=([^"\r\n]+)"')
            $keyMatch=[regex]::Match($processInfo.CommandLine,'"-SpectatorKey=([^"\r\n]+)"')
            if($liveMatch.Success -and $targetMatch.Success -and $keyMatch.Success){
              $parts=$liveMatch.Groups[1].Value.Split(' ')
              if($parts.Length -eq 4){
                # Private IPC only. These credentials never enter BroadcastState, logs or exports.
                $observerSession=@{host=$parts[0];gameId=$parts[2];platform=$parts[3];target=$targetMatch.Groups[1].Value;key=$keyMatch.Groups[1].Value}
              }
            }
          }
        } catch { $replayPath=$null }
      }
      if($verifyLaunch -and $confirmedReplay){$result['replayPath']=$confirmedReplay}
      elseif($null -ne $replayPath){$result['replayPath']=$replayPath}
      if($null -ne $observerSession -and -not $result['replayPath']){$result['observerSession']=$observerSession}
    }
    Respond @{type='result';id=$request.id;reading=$result}
  }
} catch { Respond @{type='fatal';protocol=1} }
finally {if($null -ne $reader){$reader.Dispose()}}
