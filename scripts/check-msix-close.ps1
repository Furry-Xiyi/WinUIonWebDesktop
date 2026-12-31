param(
  [ValidateRange(1,20)][int]$Rounds=6,
  [string]$ExpectedVersion
)
$ErrorActionPreference='Stop'
$package=Get-AppxPackage -Name '28AE62C8.FurryXiyi.WinUIonWebGallery'
if (!$package -or @($package).Count -ne 1) { throw 'Exactly one installed Gallery MSIX is required.' }
if ($ExpectedVersion -and $package.Version.ToString() -ne $ExpectedVersion) { throw 'Unexpected installed version.' }
$exe=Join-Path $package.InstallLocation 'WinUI on Web Gallery.exe'
$aumid=$package.PackageFamilyName+'!Gallery'
function GalleryProcesses {
  @(Get-Process -Name 'WinUI on Web Gallery' -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $exe})
}
if ((GalleryProcesses).Count) { throw 'Close existing Gallery windows before starting this test.' }
for ($i=1; $i -le $Rounds; $i++) {
  Start-Process -FilePath explorer.exe -ArgumentList "shell:AppsFolder\$aumid"
  $deadline=(Get-Date).AddSeconds(15)
  do {
    Start-Sleep -Milliseconds 100
    $window=@(GalleryProcesses | Where-Object {$_.MainWindowHandle -ne 0})
  } while ($window.Count -ne 1 -and (Get-Date) -lt $deadline)
  if ($window.Count -ne 1) { throw "Round $i did not produce one native Gallery window." }
  # Alternate quick startup closure and a settled startup.
  if ($i%2 -eq 0) { Start-Sleep -Seconds 2 }
  $id=$window[0].Id
  if (!$window[0].CloseMainWindow()) { throw "Round $i could not send normal WM_CLOSE." }
  $sw=[Diagnostics.Stopwatch]::StartNew()
  do {
    Start-Sleep -Milliseconds 100
    $remaining=GalleryProcesses
  } while ($remaining.Count -gt 0 -and $sw.ElapsedMilliseconds -lt 5000)
  if ($remaining.Count) { throw "Round $i left $($remaining.Count) processes after 5s: $($remaining.Id -join ',')" }
  [pscustomobject]@{Round=$i;Version=$package.Version.ToString();MainPid=$id;ExitMs=$sw.ElapsedMilliseconds;Remaining=$remaining.Count}
  Start-Sleep -Milliseconds 400
}
