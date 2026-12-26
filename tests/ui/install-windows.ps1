$ErrorActionPreference = 'Stop'
$installer = @(Get-ChildItem dist/installers/msi/*.msi)
if ($installer.Count -ne 1) { throw "Expected exactly one MSI" }
$destination = Join-Path $env:RUNNER_TEMP 'Thesia'
$arguments = "/i `"$($installer[0].FullName)`" /qn /norestart INSTALLDIR=`"$destination`""
$install = Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "MSI install failed with $($install.ExitCode)" }
$binary = Join-Path $destination 'thesia.exe'
if (!(Test-Path $binary)) { throw "Missing installed app at $binary" }
"THESIA_DESKTOP=$binary" >> $env:GITHUB_ENV

# Match the WebView2 runtime, which can update independently of Edge on hosted runners.
$client = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$version = Get-ItemPropertyValue $client pv
$archive = Join-Path $env:RUNNER_TEMP 'driver.zip'
$folder = Join-Path $env:RUNNER_TEMP 'driver'
Invoke-WebRequest "https://msedgedriver.microsoft.com/$version/edgedriver_win64.zip" -OutFile $archive
Expand-Archive $archive $folder
$folder >> $env:GITHUB_PATH

# Windows Server images can lack a playback endpoint. Distinguish that
# environment from a failure of Play on a machine with an output device.
if ((Get-Service AudioSrv).StartType -eq 'Disabled') {
  Set-Service AudioSrv -StartupType Manual
}
Start-Service AudioSrv
Add-Type -Namespace Thesia -Name Audio -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("winmm.dll")]
public static extern uint waveOutGetNumDevs();
'@
if ([Thesia.Audio]::waveOutGetNumDevs() -eq 0) {
  Write-Output "::warning::No audio output device. Desktop will check seeking while paused instead of playback."
  "THESIA_NO_AUDIO_DEVICE=1" >> $env:GITHUB_ENV
}
