$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$IsWindows) { throw 'Use a hosted Windows VM' }
Start-Service AudioEndpointBuilder,Audiosrv
if (@(Get-PnpDevice -Class AudioEndpoint -Status OK -ErrorAction SilentlyContinue).Count -gt 0) { return }
# Install a signed render device in this disposable desktop. The helper is Microsoft's WDK devcon.
function Expand-Pinned($url, $digest, $name) {
    $path = Join-Path $env:RUNNER_TEMP "$name.zip"
    Invoke-WebRequest $url -OutFile $path
    if ((Get-FileHash $path).Hash -ne $digest) { throw "Unexpected checksum for $name" }
    $destination = Join-Path $env:RUNNER_TEMP $name
    Expand-Archive $path $destination
    return $destination
}
$driver = Expand-Pinned 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip' 'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90' 'waft-virtual-audio'
$helper = Expand-Pinned 'https://github.com/duncanthrax/scream/releases/download/3.6/Scream3.6.zip' '25ea5e778b4e6995a98d448b9b5f6d321f681663f1aeeec69d8e63183d008b19' 'waft-device-tools'
$inf = Join-Path $driver vbMmeCable64_win10.inf
$signature = Get-AuthenticodeSignature (Join-Path $driver vbaudio_cable64_win10.cat)
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike '*Microsoft Windows Hardware Compatibility Publisher*') {
    throw 'A Microsoft-signed Windows audio driver catalog is required'
}
$device = Start-Process "$helper/Install/helpers/devcon.exe" -ArgumentList "install `"$inf`" VBAudioVACWDM" -PassThru -NoNewWindow
if (!$device.WaitForExit(90000)) { $device.Kill(); throw "Timed out installing the virtual audio endpoint" }
if ($device.ExitCode -gt 1) { throw "Audio device installation failed: $($device.ExitCode)" }
Start-Sleep -Seconds 3
Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | Format-Table Status,FriendlyName
