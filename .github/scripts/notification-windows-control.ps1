# Independent OS control after a failed mail observation, in the interactive user's limited token.
param([Parameter(Mandatory)][string] $Directory)
$ErrorActionPreference = 'Stop'
$log = Join-Path $Directory 'windows-control.txt'
function Note($value) { $value | Out-File -Encoding utf8 -Append $log }
try {
    Note ((whoami /groups | Select-String 'S-1-16-') -join ' ')
    Add-Type 'using System.Runtime.InteropServices; public static class WaftDesktopState { [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state); }'
    $state = 0
    $hr = [WaftDesktopState]::SHQueryUserNotificationState([ref]$state)
    Note "SHQueryUserNotificationState HR=$hr value=$state (5 means accepts notifications)"
    $manager = [Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
    $toastType = [Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
    $xmlType = [Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom,ContentType=WindowsRuntime]
    $control = (Get-StartApps | Where-Object { $_.Name -eq 'Windows PowerShell' } | Select-Object -First 1).AppID
    foreach ($id in @('app.waftmail.desktop', $control)) {
        if (!$id) { continue }
        try {
            $notifier = $manager::CreateToastNotifier($id)
            try { Note "$id WinRT setting: $($notifier.get_Setting())" } catch { Note "$id setting error: $($_.Exception.GetBaseException())" }
            if ($id -eq $control) {
                $doc = $xmlType::new()
                $doc.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Desktop control</text><text>Independent OS notification</text></binding></visual></toast>')
                $notifier.Show($toastType::new($doc))
                Start-Sleep -Milliseconds 850
                Add-Type -AssemblyName System.Drawing,System.Windows.Forms
                $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
                $image = [Drawing.Bitmap]::new($bounds.Width,$bounds.Height)
                $graphics = [Drawing.Graphics]::FromImage($image)
                $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size)
                $image.Save((Join-Path $Directory 'windows-control.png'))
                $graphics.Dispose()
                $image.Dispose()
            }
            try { Note "$id Notification Center history count: $($manager::History.GetHistory($id).Count)" } catch { Note $_.Exception.GetBaseException() }
        } catch { Note $_.Exception.GetBaseException() }
    }
    $since = (Get-Date).AddMinutes(-5)
    foreach ($channel in (Get-WinEvent -ListLog '*Notification*' -ErrorAction SilentlyContinue | Where-Object IsEnabled)) {
        Get-WinEvent -FilterHashtable @{LogName=$channel.LogName;StartTime=$since} -ErrorAction SilentlyContinue |
            Where-Object { $_.Message -match 'waftmail|suppressed|platform is unavailable' } |
            Select-Object -First 24 TimeCreated,Id,Message | Format-List | Out-String | ForEach-Object { Note $_ }
    }
} catch { Note $_.Exception.GetBaseException() } finally { Set-Content (Join-Path $Directory 'windows-control.done') 'done' }
