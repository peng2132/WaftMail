Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use an isolated GitHub-hosted Windows runner' }

$appDir = Join-Path $env:LOCALAPPDATA 'Waft'
$app = Join-Path $appDir 'Waft.exe'
$db = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'app.waftmail.desktop\waftmail.sqlite'
if ((Test-Path $appDir) -or (Test-Path $db)) { throw 'A clean Windows profile is required' }

$tag = 'v0.3.15'
$file = 'Waft_0.3.15_x64-setup.exe'
$url = "https://github.com/peng2132/WaftMail/releases/download/$tag"
$previous = Join-Path $env:RUNNER_TEMP $file
$checksums = Join-Path $env:RUNNER_TEMP 'waft-v0315-sha256.txt'
Invoke-WebRequest "$url/$file" -OutFile $previous
Invoke-WebRequest "$url/SHA256SUMS.txt" -OutFile $checksums
$pattern = '^([A-Fa-f0-9]{64})\s+\*?' + [Regex]::Escape($file) + '$'
$expected = @(Get-Content $checksums | ForEach-Object {
    if ($_ -match $pattern) { $Matches[1] }
})
if ($expected.Count -ne 1 -or (Get-FileHash -LiteralPath $previous).Hash -ine $expected[0]) {
    throw 'The public installer does not match its checksum'
}
$candidate = @(Get-ChildItem -LiteralPath 'src-tauri/target/x86_64-pc-windows-msvc/debug/bundle/nsis' -Filter '*-setup.exe' -File)
if ($candidate.Count -ne 1) { throw 'The candidate NSIS installer is missing' }

function Install-Waft([string] $installer) {
    $step = Start-Process -FilePath $installer -ArgumentList "/S /D=$appDir" -Wait -PassThru
    if ($step.ExitCode -ne 0) { throw "NSIS installation failed ($($step.ExitCode))" }
    if (!(Test-Path -LiteralPath $app -PathType Leaf)) { throw 'Installed Waft is missing' }
}

function Start-Waft {
    $process = Start-Process -FilePath $app -PassThru
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 250
        $process.Refresh()
        if ($process.HasExited) { throw "The installed app exited ($($process.ExitCode))" }
        $ready = $process.MainWindowTitle -eq 'Waft' -and (Test-Path -LiteralPath $db -PathType Leaf)
    } until ($ready -or $timer.Elapsed.TotalSeconds -ge 45)
    if (!$ready) { throw 'The installed app did not open its main window' }
    return $process
}

$probe = @'
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
const [phase, path] = process.argv.slice(2);
const db = new DatabaseSync(path);
const key = "waftmail_qa_installer_retention";
const value = JSON.stringify({ text: "synthetic saved mail state" });
if (phase === "seed") db.prepare("INSERT INTO kv_settings(key, value_json) VALUES (?, ?)").run(key, value);
assert.equal(db.prepare("SELECT value_json FROM kv_settings WHERE key = ?").get(key).value_json, value);
assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
db.close();
'@
$probeFile = Join-Path $env:RUNNER_TEMP 'waft-installer-retention.mjs'
Set-Content -LiteralPath $probeFile -Value $probe -Encoding utf8NoBOM

Install-Waft $previous
$old = Start-Waft
$oldHash = (Get-FileHash -LiteralPath $app).Hash
Stop-Process -Id $old.Id
$old.WaitForExit()
node $probeFile seed $db
if ($LASTEXITCODE -ne 0) { throw 'Could not seed the synthetic application state' }

Install-Waft $candidate[0].FullName
if ((Get-FileHash -LiteralPath $app).Hash -eq $oldHash) { throw 'The installer did not replace the public Waft binary' }
$new = Start-Waft
try {
    node $probeFile verify $db
    if ($LASTEXITCODE -ne 0) { throw 'The installed candidate did not preserve the existing SQLite data' }
    Write-Host 'Candidate replaced the public v0.3.15 binary, opened the main window and preserved the synthetic SQLite data.'
} finally {
    Stop-Process -Id $new.Id -ErrorAction SilentlyContinue
}
