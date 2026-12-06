# Windows PowerShell (WinRT projection). This runs only in the disposable acceptance VM.
param([switch]$CheckDenied)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Use a hosted Windows VM' }
$dir = $env:WAFT_NOTIFICATION_SMOKE_DIR
$id = 'app.waftmail.desktop'
$log = Join-Path $dir 'windows-environment.txt'
if (!$CheckDenied) {
    (New-Object -ComObject Shell.Application).MinimizeAll()
    Start-Sleep -Milliseconds 500
    python "$PSScriptRoot/observe-notification.py" --prepare-windows-desktop
}
function Note($message) { $message | Out-File -Encoding utf8 -Append $log; Write-Host $message }
Note ("Worker token " + ((whoami /groups | Select-String 'S-1-16-') -join ' '))
Note ("Worker session " + (Get-Process -Id $PID).SessionId)
Get-Service Wpn*,Audio* | Format-Table Name,Status,StartType | Out-String | ForEach-Object { Note $_ }
Get-StartApps | Where-Object { $_.Name -match 'Waft' } | Out-String | ForEach-Object { Note $_ }
foreach ($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications',
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\$id",
    'HKCU:\Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications')) {
    if (Test-Path $key) { Note ((Get-ItemProperty $key | Select-Object ToastEnabled,Enabled,ShowInActionCenter,NoToastApplicationNotification) | Out-String) }
}
function Check-Notifier {
    try {
        $notifier = [Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]::CreateToastNotifier($id)
        Note "Shell WinRT notifier setting: $($notifier.Setting)"
    } catch { Note "Shell WinRT error: $($_.Exception.GetBaseException().Message) HR: $($_.Exception.GetBaseException().HResult)" }
}
$class = "HKCU:\Software\Classes\AppUserModelId\$id"
Note ("Installed notification sender class: " + (Test-Path $class))
Check-Notifier
# Use the real Settings controls, including the user's Do not disturb toggle. Never edit policy.
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Start-Process 'ms-settings:notifications'
$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$all = [System.Windows.Automation.Condition]::TrueCondition
$scope = [System.Windows.Automation.TreeScope]::Descendants
$window = $null
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 350
    $window = $desktop.FindFirst([System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, 'Settings'))
    if ($window) {
        $controls = @($window.FindAll($scope, $all))
        if ($controls | Where-Object { $_.Current.Name -match 'Do not disturb' }) { break }
    }
}
if ($window) {
    foreach ($element in @($window.FindAll($scope, $all))) {
        if ($element.Current.Name -ne 'Notifications') { continue }
        $expander = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expander) -and
            $expander.Current.ExpandCollapseState -eq 'Collapsed') { $expander.Expand(); Start-Sleep -Milliseconds 500; break }
    }
    foreach ($element in @($window.FindAll($scope, $all))) {
        $name = $element.Current.Name
        $autoId = $element.Current.AutomationId
        if (!$name -or $name -notmatch 'not disturb|notifications|sounds') { continue }
        $toggle = $null
        if (!$element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) { continue }
        $state = $toggle.Current.ToggleState.ToString()
        Note "Settings switch: $name [$autoId] = $state"
        if (($name -eq 'Do not disturb' -and $state -eq 'On') -or ($name -in @('Notifications', 'Allow notifications to play sounds') -and $state -eq 'Off')) {
            $toggle.Toggle()
            Note "Switched $name to $($toggle.Current.ToggleState)"
        }
    }
    if ($CheckDenied) {
        # Verify what Waft itself reads when the user turns off system notifications before first launch.
        $idCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'SystemSettings_Notifications_ShowAppNotifications_ToggleSwitch')
        $master = $window.FindFirst($scope, $idCondition).GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
        if ($master.Current.ToggleState -eq 'On') { $master.Toggle() }
        $marker = Join-Path $dir 'check-system-off'
        New-Item -ItemType File $marker -Force | Out-Null
        try {
            Start-Sleep -Milliseconds 700
            $probe = Start-Process (Join-Path $env:LOCALAPPDATA 'WaftAcceptance\Waft.exe') -PassThru
            if (!$probe.WaitForExit(25000)) { throw 'Waft did not finish its disabled-permission check' }
        } finally {
            Remove-Item $marker -ErrorAction SilentlyContinue
            $master = $window.FindFirst($scope, $idCondition).GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
            if ($master.Current.ToggleState -eq 'Off') { $master.Toggle() }
        }
    }
    $window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close()
}
foreach ($name in @('Notification.Default','SystemNotification')) {
    $k = "HKCU:\AppEvents\Schemes\Apps\.Default\$name\.Current"
    if (Test-Path $k) {
        $sound = [Environment]::ExpandEnvironmentVariables((Get-Item $k).GetValue(''))
        Note "$name sound: $sound existing file: $(if ($sound) { Test-Path $sound } else { $false })"
    }
}
Check-Notifier
# Leave the normal desktop visible when the app minimizes. A fullscreen runner console can suppress toasts.
(New-Object -ComObject Shell.Application).MinimizeAll()
