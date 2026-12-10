# Shows what this Windows image offers for DHE key exchange and whether its own TLS stack reaches
# a mail server that only accepts DHE. Reads a greeting only; no account is used.
param([switch]$Enable)
$ErrorActionPreference = 'Continue'
$os = Get-CimInstance Win32_OperatingSystem
Write-Host "System: $($os.Caption) build $($os.BuildNumber)"
function Show-Dhe {
    $suites = @(Get-TlsCipherSuite | Where-Object { $_.Name -like 'TLS_DHE_*' } | ForEach-Object { $_.Name })
    Write-Host "DHE suites offered: $(if ($suites.Count) { $suites -join ', ' } else { 'none' })"
    foreach ($path in @(
        'HKLM:\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\KeyExchangeAlgorithms\Diffie-Hellman',
        'HKLM:\SOFTWARE\Policies\Microsoft\Cryptography\Configuration\SSL\00010002',
        'HKLM:\SYSTEM\CurrentControlSet\Control\Cryptography\Configuration\Local\SSL\00010002')) {
        if (Test-Path $path) {
            $values = Get-ItemProperty $path
            $shown = $values.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
                $text = "$($_.Value)"
                "$($_.Name)=$(if ($text.Length -gt 60) { 'list of ' + @($_.Value).Count + ', DHE entries: ' + (@($_.Value) -like 'TLS_DHE_*' -join ' ') } else { $text })"
            }
            Write-Host "$path : $($shown -join '; ')"
        } else { Write-Host "$path : not set" }
    }
    return $suites.Count
}
function Test-Server([string]$label, [string]$name, [int]$port) {
    try {
        $tcp = [Net.Sockets.TcpClient]::new($name, $port)
        $ssl = [Net.Security.SslStream]::new($tcp.GetStream())
        $ssl.AuthenticateAsClient($name, $null, [Security.Authentication.SslProtocols]::Tls12, $true)
        $line = [IO.StreamReader]::new($ssl).ReadLine()
        Write-Host "$label ${name}:$port SCHANNEL_OK suite=$($ssl.NegotiatedCipherSuite) greeting=$($line.Substring(0, [Math]::Min(24, $line.Length)))"
        $tcp.Dispose()
        return $true
    } catch {
        $reason = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
        Write-Host "$label ${name}:$port SCHANNEL_FAILED $reason"
        return $false
    }
}
$offered = Show-Dhe
$before = Test-Server 'As the image ships:' 'imap.sina.com' 993
[void](Test-Server 'As the image ships:' 'pop.sina.com' 995)
if ($Enable -and -not $before) {
    Write-Host 'Turning on the DHE suites that Windows 10 and 11 list by default.'
    $dh = 'HKLM:\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\KeyExchangeAlgorithms\Diffie-Hellman'
    if (Test-Path $dh) { Remove-Item $dh -Recurse -Force }
    foreach ($suite in 'TLS_DHE_RSA_WITH_AES_256_GCM_SHA384', 'TLS_DHE_RSA_WITH_AES_128_GCM_SHA256') {
        try { Enable-TlsCipherSuite -Name $suite -ErrorAction Stop } catch { Write-Host "Enable $suite : $($_.Exception.Message)" }
    }
    [void](Show-Dhe)
    $after = Test-Server 'With DHE turned on:' 'imap.sina.com' 993
    [void](Test-Server 'With DHE turned on:' 'pop.sina.com' 995)
    "WAFT_DHE_ENABLED=$after" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
}
exit 0
