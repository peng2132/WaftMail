Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# Installs the test build labelled 0.4.4, serves a test update to 0.4.6 from this machine, and
# drives the installed app through its WebView. Everything stays on the loopback interface.
$served = $env:WAFT_QA_SERVED
$old = Join-Path $served 'old\Waft_0.4.4_x64-setup.exe'
if (-not (Test-Path -LiteralPath $old -PathType Leaf)) { throw 'The test build labelled 0.4.4 is missing' }
$dir = Join-Path $env:LOCALAPPDATA 'Waft'
$db = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'app.waftmail.desktop\waftmail.sqlite'
if ((Test-Path $dir) -or (Test-Path $db)) { throw 'An unused runner profile is required' }
$state = Join-Path $env:RUNNER_TEMP 'waft-v045-state.json'

$server = Start-Process -FilePath python -ArgumentList @('-m', 'http.server', '38945', '--bind', '127.0.0.1', '--directory', (Join-Path $served 'new')) -PassThru -WindowStyle Hidden
$manifest = $null
for ($attempt = 0; $attempt -lt 30 -and -not $manifest; $attempt++) {
    Start-Sleep -Milliseconds 500
    try { $manifest = Invoke-RestMethod -Uri 'http://127.0.0.1:38945/latest.json' } catch { }
}
if ($manifest.version -ne '0.4.6' -or $manifest.history.Count -ne 2) { throw 'The local test update is not being served' }

$install = Start-Process -FilePath $old -ArgumentList "/S /D=$dir" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw 'Could not install the test build' }
$probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$probe.Start()
try { $port = $probe.LocalEndpoint.Port } finally { $probe.Stop() }
$key = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey('Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments')
try {
    $key.SetValue('Waft.exe', "--remote-debugging-port=$port --remote-debugging-address=127.0.0.1", [Microsoft.Win32.RegistryValueKind]::String)
    $first = Start-Process -FilePath (Join-Path $dir 'Waft.exe') -PassThru
    node "$PSScriptRoot/qa-v045-app.mjs" $port before $state
    if ($LASTEXITCODE) { throw 'Discarding drafts, restoring from the Trash or the update notes failed in the installed app' }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WaftInstallerChoice {
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dialog, int id);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@
    $languageAccepted = 0
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    $live = @()
    do {
        Start-Sleep -Seconds 1
        $choices = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'Waft*installer*' -and $_.MainWindowTitle -like '*Installer language*' -and $_.MainWindowHandle -ne 0 })
        foreach ($choice in $choices) {
            if ($languageAccepted -ge 3) { throw 'The same native language dialog is still open' }
            $language = $choice.MainWindowHandle
            $ok = [WaftInstallerChoice]::GetDlgItem($language, 1)
            if ($ok -eq [IntPtr]::Zero) { throw 'Native language selection has no default confirmation button' }
            if (![WaftInstallerChoice]::PostMessage($language, 0x0111, [IntPtr]1, $ok)) { throw 'Could not confirm the native choice' }
            $languageAccepted += 1
            Write-Host 'Confirmed the native Waft installer language dialog through its default OK button.'
        }
        $live = @(Get-Process -Name Waft -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $first.Id -and !$_.HasExited })
    } until ($live.Count -gt 0 -or [DateTime]::UtcNow -gt $deadline)
    Get-Process | Where-Object { $_.MainWindowTitle -match '(?i)waft|setup|install' -or $_.ProcessName -match '(?i)waft|setup|nsis' } | Format-Table ProcessName,Id,MainWindowTitle,Path -Wrap
    $first.Refresh()
    $exe = Join-Path $dir 'Waft.exe'
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    Write-Host "Original process exited: $($first.HasExited). Installed version fields: product=$($info.ProductVersion), file=$($info.FileVersion)."
    if ($live.Count -lt 1) {
        if (!$first.HasExited) { throw 'The app stayed open after Restart to update was chosen in the notes' }
        if (!($info.ProductVersion.StartsWith('0.4.6') -or $info.FileVersion.StartsWith('0.4.6'))) {
            throw 'The app exited but the update did not replace the executable'
        }
        Write-Host 'NO_AUTOMATIC_RELAUNCH on this Windows runner. Starting the updated executable to check the result.'
        Start-Process -FilePath $exe | Out-Null
    } else {
        Write-Host 'AUTOMATIC_RELAUNCH with a new process ID before manual intervention.'
    }
    node "$PSScriptRoot/qa-v045-app.mjs" $port after $state
    if ($LASTEXITCODE) { throw 'The updated app or its kept mail failed verification' }
} finally {
    $key.DeleteValue('Waft.exe', $false)
    $key.Dispose()
    if ($server -and !$server.HasExited) { Stop-Process -Id $server.Id -Force }
}
