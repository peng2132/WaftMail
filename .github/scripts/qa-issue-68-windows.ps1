using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates

$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$env:RUNNER_TEMP) {
    throw 'This script only runs in a disposable hosted GitHub Windows VM.'
}
$data = Join-Path $env:RUNNER_TEMP 'waft-issue-68'
$evidence = Join-Path $data 'evidence'
$fixtureLog = Join-Path $evidence 'smtp-imap.txt'
$fixtureErrors = Join-Path $evidence 'fixture-errors.txt'
$install = Join-Path $data 'install'
$installerName = 'Waft_0.3.15_x64-setup.exe'
$installer = Join-Path $data $installerName
$binary = Join-Path $install 'Waft.exe'
$database = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'app.waftmail.desktop\waftmail.sqlite'
if (Test-Path -LiteralPath $database) { throw 'Expected a new Waft profile.' }
New-Item -ItemType Directory -Path $evidence | Out-Null

$release = 'https://github.com/peng2132/WaftMail/releases/download/v0.3.15'
$sumsFile = Join-Path $data 'SHA256SUMS.txt'
curl.exe -fsSL --retry 3 "$release/SHA256SUMS.txt" -o $sumsFile
if ($LASTEXITCODE) { throw 'Could not download published checksums.' }
curl.exe -fsSL --retry 3 "$release/$installerName" -o $installer
if ($LASTEXITCODE) { throw 'Could not download the public installer.' }
$checksum = (Get-Content $sumsFile | Where-Object { $_.EndsWith($installerName) }) -split '\s+'
$hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
if ($checksum[0] -ne $hash) { throw 'The public installer failed its published SHA-256 check.' }
Write-Host "Verified public installer SHA-256 $hash"
$setup = Start-Process -FilePath $installer -ArgumentList "/S /D=$install" -Wait -PassThru
if ($setup.ExitCode -ne 0 -or !(Test-Path -LiteralPath $binary)) { throw 'The public installer did not install Waft.' }

$rootKey = [RSA]::Create(2048)
$leafKey = [RSA]::Create(2048)
$store = [X509Store]::new([StoreName]::Root, [StoreLocation]::LocalMachine)
$root = $publicRoot = $leaf = $policy = $fixtureProcess = $app = $null
$trusted = $policyAdded = $false
try {
    $request = [CertificateRequest]::new("CN=Waft issue 68 fixture $([guid]::NewGuid())", $rootKey, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
    $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($true, $true, 0, $true))
    $request.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::KeyCertSign, $true))
    $now = [DateTimeOffset]::UtcNow
    $root = $request.CreateSelfSigned($now.AddDays(-1), $now.AddDays(2))
    $publicRoot = [X509Certificate2]::new($root.RawData)

    $request = [CertificateRequest]::new('CN=localhost', $leafKey, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
    $san = [SubjectAlternativeNameBuilder]::new()
    $san.AddDnsName('localhost')
    $request.CertificateExtensions.Add($san.Build())
    $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false, $false, 0, $true))
    $request.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::DigitalSignature, $true))
    $purposes = [OidCollection]::new()
    $null = $purposes.Add([Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($purposes, $false))
    $leaf = $request.Create($root, $now.AddHours(-1), $now.AddDays(1), [guid]::NewGuid().ToByteArray())
    [IO.File]::WriteAllText((Join-Path $data 'leaf.pem'), $leaf.ExportCertificatePem())
    [IO.File]::WriteAllText((Join-Path $data 'leaf-key.pem'), $leafKey.ExportPkcs8PrivateKeyPem())
    $store.Open([OpenFlags]::ReadWrite)
    $store.Add($publicRoot)
    $trusted = $true

    [IO.File]::WriteAllText((Join-Path $data 'mode'), 'normal')
    $fixtureScript = Join-Path $PSScriptRoot 'qa-issue-68-fixture.py'
    $fixtureProcess = Start-Process -FilePath (Get-Command python).Source -ArgumentList "-u ""$fixtureScript"" serve ""$data""" -RedirectStandardOutput $fixtureLog -RedirectStandardError $fixtureErrors -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while (!(Select-String -LiteralPath $fixtureLog -Pattern 'Fixture listening' -Quiet -ErrorAction SilentlyContinue)) {
        $fixtureProcess.Refresh()
        if ($fixtureProcess.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw 'The local TLS fixture did not start.' }
        Start-Sleep -Milliseconds 150
    }

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
    $policy = [Microsoft.Win32.Registry]::LocalMachine.CreateSubKey('Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments')
    if ($policy.GetValueNames() -contains 'Waft.exe') { throw 'Expected a clean VM with no Waft WebView policy.' }
    $policy.SetValue('Waft.exe', "--remote-debugging-port=$port --remote-debugging-address=127.0.0.1", [Microsoft.Win32.RegistryValueKind]::String)
    $policyAdded = $true
    $app = Start-Process -FilePath $binary -PassThru
    node (Join-Path $PSScriptRoot 'qa-issue-68-ui.mjs') $port $data
    if ($LASTEXITCODE) { throw 'The installed Waft test failed.' }
}
finally {
    if ($app -and !$app.HasExited) { $app.Kill() }
    if ($fixtureProcess -and !$fixtureProcess.HasExited) { $fixtureProcess.Kill() }
    if (Test-Path -LiteralPath $fixtureLog) { Get-Content -LiteralPath $fixtureLog }
    if (Test-Path -LiteralPath $fixtureErrors) { Get-Content -LiteralPath $fixtureErrors }
    if ($policyAdded) { $policy.DeleteValue('Waft.exe', $false) }
    if ($trusted) { $store.Remove($publicRoot) }
    foreach ($item in @($policy, $store, $leaf, $publicRoot, $root, $leafKey, $rootKey)) {
        if ($null -ne $item) { $item.Dispose() }
    }
}
