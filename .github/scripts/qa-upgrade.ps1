Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$bin = $env:WAFT_STAGE_OLD_INSTALLER
if (-not (Test-Path -LiteralPath $bin -PathType Leaf)) { throw 'The previous public installer is missing' }
$dir = Join-Path $env:LOCALAPPDATA 'Waft'
$db = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'app.waftmail.desktop\waftmail.sqlite'
if ((Test-Path $dir) -or (Test-Path $db)) { throw 'An unused runner profile is required' }
$install = Start-Process -FilePath $bin -ArgumentList "/S /D=$dir" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw 'Could not install the previous version' }
$probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$probe.Start()
try { $port = $probe.LocalEndpoint.Port } finally { $probe.Stop() }
$key = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey('Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments')
if ($key.GetValueNames() -contains 'Waft.exe') { throw 'Unexpected existing Waft test profile' }
try {
    $key.SetValue('Waft.exe', "--remote-debugging-port=$port --remote-debugging-address=127.0.0.1", [Microsoft.Win32.RegistryValueKind]::String)
    $old = Start-Process -FilePath (Join-Path $dir 'Waft.exe') -PassThru
    node "$PSScriptRoot/qa-upgrade.mjs" $port before $db
    if ($LASTEXITCODE) { throw 'The in-app offer or update action failed' }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WaftInstallerChoice {
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dialog, int id);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@
    $languageAccepted = 0
    $deadline = [DateTime]::UtcNow.AddSeconds(70)
    $live = @()
    do {
        Start-Sleep -Seconds 1
        $choices = @(Get-Process -Name 'Waft-0.4.8-installer' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Installer language*' -and $_.MainWindowHandle -ne 0 })
        foreach ($choice in $choices) {
            if ($languageAccepted -ge 3) { throw 'The same native language dialog is still open' }
            $language = $choice.MainWindowHandle
            $ok = [WaftInstallerChoice]::GetDlgItem($language, 1)
            if ($ok -eq [IntPtr]::Zero) { throw 'Native language selection has no default confirmation button' }
            if (![WaftInstallerChoice]::PostMessage($language, 0x0111, [IntPtr]1, $ok)) { throw 'Could not confirm the native choice' }
            $languageAccepted += 1
            Write-Host 'Confirmed the native Waft installer language dialog through its default OK button.'
        }
        $live = @(Get-Process -Name Waft -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $old.Id -and !$_.HasExited })
    } until ($live.Count -gt 0 -or [DateTime]::UtcNow -gt $deadline)
    Get-Process | Where-Object { $_.MainWindowTitle -match '(?i)waft|setup|install|安装' -or $_.ProcessName -match '(?i)waft|setup|nsis' } | Format-Table ProcessName,Id,SessionId,MainWindowTitle,Path -Wrap
    $old.Refresh()
    $exe = Join-Path $dir 'Waft.exe'
    Get-Process -Name Waft,explorer -ErrorAction SilentlyContinue | Format-Table ProcessName,Id,SessionId,MainWindowHandle,MainWindowTitle,Path
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    Write-Host "Original process exited: $($old.HasExited). Installed version fields: product=$($info.ProductVersion), file=$($info.FileVersion)."
    if ($live.Count -lt 1) {
        if (!$old.HasExited) {
            node "$PSScriptRoot/qa-upgrade.mjs" $port status
            throw 'The previous client remained open after the upgrade action'
        }
        if (!($info.ProductVersion.StartsWith('0.4.8') -or $info.FileVersion.StartsWith('0.4.8'))) {
            throw 'The previous process exited but the installer did not replace the executable'
        }
        Write-Host 'NO_AUTOMATIC_RELAUNCH on this Windows runner. Starting the updated executable to check data retention.'
        $manual = Start-Process -FilePath $exe -PassThru
    }
    if ($live.Count -gt 0) { Write-Host "AUTOMATIC_RELAUNCH with a new process ID before manual intervention." }
    node "$PSScriptRoot/qa-upgrade.mjs" $port after
    if ($LASTEXITCODE) { throw 'The relaunched program or its retained settings failed verification' }
    python "$PSScriptRoot/qa-storage.py" windows $db
    if ($LASTEXITCODE) { throw 'Draft or cached content did not survive the update' }
    if ($live.Count -lt 1) { throw 'The app did not relaunch automatically after the public update.' }
    $env:WAFT_QA_COMPOSE = '1'
    node "$PSScriptRoot/check-windows-ai.mjs" $port "$env:RUNNER_TEMP"
    if ($LASTEXITCODE) { throw 'The upgraded compose checks failed' }
} finally {
    $key.DeleteValue('Waft.exe', $false)
    $key.Dispose()
}
