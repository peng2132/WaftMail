param(
    [Parameter(Mandatory)]
    [string] $BundleDirectory,
    [string] $VisualDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$installers = @(Get-ChildItem -LiteralPath $BundleDirectory -Filter '*-setup.exe' -File)
if ($installers.Count -ne 1) {
    throw "Expected one NSIS installer in $BundleDirectory."
}

$profileDir = [Environment]::GetFolderPath('ApplicationData')
if ([string]::IsNullOrWhiteSpace($profileDir)) {
    throw 'Windows application data is unavailable.'
}
$database = Join-Path $profileDir 'app.waftmail.desktop\waftmail.sqlite'
if (Test-Path -LiteralPath $database) {
    throw 'Use a clean Windows user profile for the installer smoke test.'
}

$installDir = Join-Path ([IO.Path]::GetTempPath()) "WaftMail-smoke-$([guid]::NewGuid())"
$binary = Join-Path $installDir 'Waft.exe'
$uninstaller = Join-Path $installDir 'uninstall.exe'
$senderClass = 'HKCU:\Software\Classes\AppUserModelId\app.waftmail.desktop'
$installerLanguageKey = 'HKCU:\Software\app.waftmail.desktop'
$testInstallerLanguage = $env:GITHUB_ACTIONS -eq 'true' -and $VisualDirectory
$app = $null
$browserPolicy = $null
$addedBrowserPolicy = $false

try {
    $launch = @{ FilePath = $binary; PassThru = $true }
    if ($VisualDirectory) {
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
        $arguments = "--remote-debugging-port=$port --remote-debugging-address=127.0.0.1"
        if ($env:GITHUB_ACTIONS -eq 'true') {
            # Elevated runners ignore WebView2 environment overrides. Scope the temporary policy to Waft.
            $browserPolicy = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey('Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments')
            if ($browserPolicy.GetValueNames() -contains 'Waft.exe') {
                throw 'Use a clean Windows runner with no existing Waft WebView2 policy.'
            }
            $browserPolicy.SetValue('Waft.exe', $arguments, [Microsoft.Win32.RegistryValueKind]::String)
            $addedBrowserPolicy = $true
        } else {
            $launch.Environment = @{ WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $arguments }
        }
    }
    if ($testInstallerLanguage) {
        if ((Get-UICulture).TwoLetterISOLanguageName -ne 'en') {
            throw 'The installer language regression requires an English Windows desktop.'
        }
        & (Join-Path $PSScriptRoot 'install-windows-in-chinese.ps1') $installers[0].FullName $installDir
        $app = Get-Process -Name Waft -ErrorAction SilentlyContinue | Where-Object Path -eq $binary
    } else {
        # NSIS requires /D= to appear last without quoting its value.
        $installer = Start-Process -FilePath $installers[0].FullName -ArgumentList "/S /D=$installDir" -Wait -PassThru
        if ($installer.ExitCode -ne 0) {
            throw "Installation failed (exit code $($installer.ExitCode))."
        }
    }
    if ((Get-ItemPropertyValue -LiteralPath $senderClass -Name DisplayName) -ne 'Waft') {
        throw 'The installed app is missing its Windows notification identity.'
    }
    if (!(Test-Path -LiteralPath $binary -PathType Leaf) -or !(Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
        throw 'Installation did not create Waft.exe and uninstall.exe.'
    }
    if ($null -eq $app) { $app = Start-Process @launch }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 250
        $app.Refresh()
        if ($app.HasExited) {
            throw "Waft exited during startup (exit code $($app.ExitCode))."
        }
        $ready = $app.MainWindowTitle -eq 'Waft' -and (Test-Path -LiteralPath $database -PathType Leaf)
    } until ($ready -or $timer.Elapsed.TotalSeconds -ge 45)

    if (!$ready) {
        throw 'Waft did not open its main window and initialize its database within 45 seconds.'
    }
    Write-Host 'Waft installed, opened its main window and created its database.'

    if ($VisualDirectory) {
        [void](New-Item -ItemType Directory -Path $VisualDirectory -Force)
        Add-Type -AssemblyName System.Drawing
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WaftWindowFrame {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    public static extern int GetWindowLongW(IntPtr hwnd, int index);
}
'@
        function Test-WaftCaption($hwnd, $expected, $outputPath) {
            $bounds = [WaftWindowFrame+Rect]::new()
            $origin = [WaftWindowFrame+Point]::new()
            if (![WaftWindowFrame]::GetWindowRect($hwnd, [ref]$bounds) -or ![WaftWindowFrame]::ClientToScreen($hwnd, [ref]$origin)) {
                throw 'Could not locate the installed window and its native title bar.'
            }
            $width = $bounds.Right - $bounds.Left
            $height = $origin.Y - $bounds.Top
            if ($height -lt 8) { throw "Expected a native caption above the client area, found ${height}px." }
            $bitmap = [Drawing.Bitmap]::new($width, $height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                # The DWM caption color is a set-only attribute. Sample the actual non-client pixels.
                foreach ($method in @('PrintWindow', 'Screen')) {
                    if ($method -eq 'PrintWindow') {
                        $dc = $graphics.GetHdc()
                        try { $captured = [WaftWindowFrame]::PrintWindow($hwnd, $dc, 2) }
                        finally { $graphics.ReleaseHdc($dc) }
                        if (!$captured) { continue }
                    } else {
                        [void][WaftWindowFrame]::SetForegroundWindow($hwnd)
                        if ([WaftWindowFrame]::GetForegroundWindow() -ne $hwnd) { break }
                        $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
                    }
                    $bitmap.Save($outputPath, [Drawing.Imaging.ImageFormat]::Png)
                    $samples = @(foreach ($fraction in @(0.3, 0.5, 0.7)) {
                        $bitmap.GetPixel([int]($width * $fraction), [int]($height / 2)).ToArgb()
                    })
                    if (@($samples | Where-Object { $_ -ne $expected.ToArgb() }).Count -eq 0) {
                        Write-Host "Native caption matches $($expected.Name) at all three sample points ($method)."
                        return
                    }
                    Write-Host "Native caption samples from $method were $($samples -join ', '), expected $($expected.ToArgb())."
                }
                throw 'The rendered native caption does not match the WebView toolbar.'
            } finally {
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
        $palette = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../../src/lib/windowsPalette.json') | ConvertFrom-Json
        $cases = @(
            @{ Theme = 'light'; Width = 1280; Language = 'zh-CN' },
            @{ Theme = 'light'; Width = 1280; Language = 'en' },
            @{ Theme = 'dark'; Width = 1280; Language = 'en' },
            @{ Theme = 'light'; Width = 964; Language = 'es' },
            @{ Theme = 'light'; Width = 740; Language = 'zh-CN' },
            @{ Theme = 'dark'; Width = 740; Language = 'fr' }
        )
        $firstRun = if ($testInstallerLanguage) { 'check-first-run' } else { '' }
        foreach ($case in $cases) {
            $image = Join-Path $VisualDirectory "$($case.Theme)-$($case.Width)-$($case.Language).png"
            if ($case.Theme -eq 'dark' -and $case.Width -eq 740) {
                python (Join-Path $PSScriptRoot 'seed-wide-reader.py') $database
                if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the wide demo message.' }
            }
            node (Join-Path $PSScriptRoot 'check-windows-window.mjs') $port $case.Theme $case.Width $case.Language $image $database $firstRun
            $firstRun = ''
            if ($LASTEXITCODE -ne 0) {
                throw "Windows WebView appearance failed for $($case.Theme) at $($case.Width)px."
            }
            $app.Refresh()
            $hwnd = $app.MainWindowHandle
            # The extended style must describe a regular, opaque window.
            if (([WaftWindowFrame]::GetWindowLongW($hwnd, -20) -band 0x80000) -ne 0) {
                throw 'The installed window is still layered.'
            }
            $rgb = $palette.($case.Theme).surface
            $expected = [Drawing.Color]::FromArgb($rgb[0], $rgb[1], $rgb[2])
            Test-WaftCaption $hwnd $expected ($image -replace '\.png$', '-caption.png')
        }
        # The AI features, sorting and to-dos against a pretend AI service on this machine.
        # Last, so what they change in the sample mailbox stays out of the layout checks above.
        node (Join-Path $PSScriptRoot 'check-windows-ai.mjs') $port $VisualDirectory
        if ($LASTEXITCODE -ne 0) { throw 'The AI features failed in the installed app.' }
    }

    & (Join-Path $PSScriptRoot 'check-windows-icons.ps1') -Installer $installers[0].FullName `
        -Executable $binary -VisualDirectory $VisualDirectory

    # Closing the window keeps Waft running in the notification area, and launching it again
    # brings the same window back instead of starting a second copy.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WaftTray {
    public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr hwnd, int index);
    public static IntPtr FindVisibleMainWindow(uint pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hwnd, lParam) => {
            uint owner = 0;
            GetWindowThreadProcessId(hwnd, out owner);
            if (owner != pid || !IsWindowVisible(hwnd)) return true;
            // tauri-plugin-single-instance creates a 0x0 WS_VISIBLE | WS_EX_TOOLWINDOW IPC helper.
            if ((GetWindowLongW(hwnd, -20) & 0x00000080) != 0) return true;
            var title = new StringBuilder(64);
            GetWindowTextW(hwnd, title, title.Capacity);
            if (title.ToString() == "Waft") {
                found = hwnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
'@
    $app.Refresh()
    $mainWindow = $app.MainWindowHandle
    if ($mainWindow -eq [IntPtr]::Zero) { throw 'Could not find the Waft main window.' }
    [void][WaftTray]::PostMessageW($mainWindow, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
    Start-Sleep -Seconds 3
    $app.Refresh()
    if ($app.HasExited) { throw 'Closing the window quit Waft instead of keeping it in the tray.' }
    if ([WaftTray]::IsWindowVisible($mainWindow)) { throw 'The main window is still visible after it was closed.' }
    Write-Host 'Closing the window hid it and kept Waft running in the tray.'
    $secondMin = Start-Process -FilePath $binary -ArgumentList '--minimized' -PassThru
    if (!$secondMin.WaitForExit(30000)) {
        $secondMin.Kill()
        throw 'A duplicate --minimized launch kept running instead of handing over.'
    }
    if ([WaftTray]::IsWindowVisible($mainWindow)) {
        throw 'A duplicate --minimized launch unhid the background window.'
    }
    $second = Start-Process -FilePath $binary -PassThru
    if (!$second.WaitForExit(30000)) {
        $second.Kill()
        throw 'A second launch kept running instead of handing over to the running Waft.'
    }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (![WaftTray]::IsWindowVisible($mainWindow) -and $timer.Elapsed.TotalSeconds -lt 15) {
        Start-Sleep -Milliseconds 250
    }
    if (![WaftTray]::IsWindowVisible($mainWindow)) { throw 'A second launch did not bring the hidden window back.' }
    $app.Refresh()
    if ($app.HasExited) { throw 'The running Waft exited when it was launched again.' }
    Write-Host 'Launching Waft again showed the running window; no second copy stayed open.'

    if ($VisualDirectory) {
        $regHelper = @'
const port = process.argv[2];
const launchAtLogin = process.argv[3] === "true";
const startMinimized = process.argv[4] === "true";
const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
const page = targets.find((t) => t.type === "page" && /^(?:https?:\/\/tauri\.localhost(?:\/|$)|tauri:)/.test(t.url));
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { socket.addEventListener("open", res, { once: true }); socket.addEventListener("error", rej, { once: true }); });
socket.send(JSON.stringify({
  id: 1,
  method: "Runtime.evaluate",
  params: {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const ipc = window.__TAURI_INTERNALS__;
      const cur = await ipc.invoke("get_settings");
      await ipc.invoke("save_settings", { settings: { ...cur, launchAtLogin: ${launchAtLogin}, startMinimized: ${startMinimized} } });
      return true;
    })()`,
  },
}));
const msg = await new Promise((res) => socket.addEventListener("message", (e) => res(JSON.parse(e.data)), { once: true }));
socket.close();
if (msg.result?.exceptionDetails) { throw new Error(JSON.stringify(msg.result.exceptionDetails)); }
'@
        $regScript = Join-Path ([IO.Path]::GetTempPath()) 'waft-reg-autostart.mjs'
        Set-Content -LiteralPath $regScript -Value $regHelper -Encoding UTF8
        try {
            node $regScript $port true true
            if ($LASTEXITCODE -ne 0) { throw 'Failed to enable launchAtLogin via installed WebView.' }
            $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
            $expectedCmd = "`"$binary`" --minimized"
            $actualCmd = Get-ItemPropertyValue -LiteralPath $runKey -Name 'Waft' -ErrorAction Stop
            if ($actualCmd -ne $expectedCmd) {
                throw "Expected Run registry entry '$expectedCmd', found '$actualCmd'."
            }
            Write-Host "Verified Windows autostart registry entry: $actualCmd"
            node $regScript $port false false
            if ($LASTEXITCODE -ne 0) { throw 'Failed to disable launchAtLogin via installed WebView.' }
            $afterDisable = (Get-Item -LiteralPath $runKey).GetValue('Waft', $null)
            if ($null -ne $afterDisable) {
                throw "Expected Waft Run registry entry to be removed, still found '$afterDisable'."
            }
        } finally {
            Remove-Item -LiteralPath $regScript -Force -ErrorAction SilentlyContinue
        }
    }

    # Verify cold `--minimized` launch stays alive in tray with no visible window until opened.
    $app.Kill()
    $app.WaitForExit()
    $minLaunch = @{ FilePath = $binary; ArgumentList = '--minimized'; PassThru = $true }
    $app = Start-Process @minLaunch
    Start-Sleep -Seconds 4
    $app.Refresh()
    if ($app.HasExited) {
        throw "Waft exited during --minimized launch (exit code $($app.ExitCode))."
    }
    if ([WaftTray]::FindVisibleMainWindow([uint32]$app.Id) -ne [IntPtr]::Zero) {
        throw 'Cold --minimized launch opened a visible main window.'
    }
    Write-Host 'Verified cold --minimized launch stayed hidden in tray.'
    $wake = Start-Process -FilePath $binary -PassThru
    if (!$wake.WaitForExit(30000)) {
        $wake.Kill()
        throw 'Normal launch did not hand over to the --minimized instance.'
    }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ([WaftTray]::FindVisibleMainWindow([uint32]$app.Id) -eq [IntPtr]::Zero -and $timer.Elapsed.TotalSeconds -lt 15) {
        Start-Sleep -Milliseconds 250
    }
    if ([WaftTray]::FindVisibleMainWindow([uint32]$app.Id) -eq [IntPtr]::Zero) {
        throw 'Normal launch did not reveal the --minimized background instance.'
    }
    Write-Host 'Verified normal launch wakes the --minimized background Waft window.'

    # Left in the tray for a while, Waft lets go of its window and of the WebView2 processes
    # behind it, keeps running, and builds the window where it was when it is opened again.
    if ($VisualDirectory) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WaftReleased {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
}
'@
        $webViewsOf = {
            param([int] $hostId)
            @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe' AND ParentProcessId = $hostId").Count
        }
        $windowOf = {
            param([int] $hostId, [string] $failure)
            $waited = [Diagnostics.Stopwatch]::StartNew()
            do {
                $found = [WaftTray]::FindVisibleMainWindow([uint32]$hostId)
                if ($found -ne [IntPtr]::Zero) { return $found }
                Start-Sleep -Milliseconds 250
            } while ($waited.Elapsed.TotalSeconds -lt 45)
            throw $failure
        }
        $frameOf = {
            param([IntPtr] $hwnd)
            $bounds = New-Object 'WaftReleased+Rect'
            if (![WaftReleased]::GetWindowRect($hwnd, [ref]$bounds)) { throw 'Could not read the Waft window frame.' }
            "$($bounds.Left),$($bounds.Top) $($bounds.Right - $bounds.Left)x$($bounds.Bottom - $bounds.Top)"
        }
        $previous = $app.Id
        $app.Kill()
        $app.WaitForExit()
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while ((& $webViewsOf $previous) -gt 0 -and $timer.Elapsed.TotalSeconds -lt 20) {
            Start-Sleep -Milliseconds 250
        }
        $env:WAFT_RELEASE_HIDDEN_WINDOW_AFTER_SECS = '3'
        try {
            $app = Start-Process @launch
            $window = & $windowOf $app.Id 'Waft did not open its window before the background release check.'
            $pageCheck = Join-Path $PSScriptRoot 'check-released-window.mjs'
            $picked = node $pageCheck pick $port
            if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($picked)) {
                throw 'Could not open a conversation before closing the window.'
            }
            $picked = "$picked".Trim()
            $frame = & $frameOf $window
            if ((& $webViewsOf $app.Id) -eq 0) { throw 'Expected WebView2 processes under the running Waft.' }
            [void][WaftTray]::PostMessageW($window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
            $timer = [Diagnostics.Stopwatch]::StartNew()
            while (([WaftReleased]::IsWindow($window) -or (& $webViewsOf $app.Id) -gt 0) -and $timer.Elapsed.TotalSeconds -lt 90) {
                Start-Sleep -Milliseconds 500
                $app.Refresh()
                if ($app.HasExited) { throw 'Waft quit instead of releasing its window in the background.' }
            }
            if ([WaftReleased]::IsWindow($window)) { throw 'The window left in the tray was not released within 90 seconds.' }
            $left = & $webViewsOf $app.Id
            if ($left -gt 0) { throw "$left WebView2 process(es) stayed after the window was released." }
            Start-Sleep -Seconds 2
            $app.Refresh()
            if ($app.HasExited) { throw 'Waft quit after releasing its window in the background.' }
            Write-Host "Left in the tray, Waft released its window and WebView2 processes after $([int]$timer.Elapsed.TotalSeconds) s and kept running."
            $again = Start-Process -FilePath $binary -PassThru
            if (!$again.WaitForExit(30000)) {
                $again.Kill()
                throw 'A launch after the release kept running instead of handing over.'
            }
            $rebuilt = & $windowOf $app.Id 'Launching Waft again did not rebuild the released window.'
            $rebuiltFrame = & $frameOf $rebuilt
            if ($rebuiltFrame -ne $frame) {
                throw "The rebuilt window is at $rebuiltFrame; it was released at $frame."
            }
            node $pageCheck selected $port $picked | Out-Host
            if ($LASTEXITCODE -ne 0) {
                throw "The rebuilt window did not return to conversation $picked."
            }
            Write-Host "The rebuilt window came back at $rebuiltFrame showing conversation $picked."
        } finally {
            Remove-Item Env:\WAFT_RELEASE_HIDDEN_WINDOW_AFTER_SECS -ErrorAction SilentlyContinue
        }
    }
}
finally {
    if ($null -ne $browserPolicy) {
        try {
            if ($addedBrowserPolicy) { $browserPolicy.DeleteValue('Waft.exe', $false) }
        } finally {
            $browserPolicy.Dispose()
        }
    }
    if ($null -ne $app -and !$app.HasExited) {
        if (!$app.CloseMainWindow() -or !$app.WaitForExit(5000)) {
            $app.Kill()
            $app.WaitForExit()
        }
    }
    if (Test-Path -LiteralPath $uninstaller -PathType Leaf) {
        # _?= keeps the uninstaller in the test directory so its exit can be awaited.
        $uninstall = Start-Process -FilePath $uninstaller -ArgumentList "/S _?=$installDir" -Wait -PassThru
        if ($uninstall.ExitCode -ne 0 -or (Test-Path -LiteralPath $binary)) {
            throw "Uninstallation failed (exit code $($uninstall.ExitCode))."
        }
        if (Get-ItemPropertyValue -LiteralPath $senderClass -Name DisplayName -ErrorAction SilentlyContinue) {
            throw 'The uninstaller left its notification identity registered.'
        }
        if (Get-ItemPropertyValue -LiteralPath $installerLanguageKey -Name InstallerLanguage -ErrorAction SilentlyContinue) {
            throw 'The uninstaller left its initial language registered.'
        }
        Write-Host 'Waft uninstalled successfully.'
    }
}
