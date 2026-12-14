param(
  [switch]$UseDefaults,
  [string]$GraphClientId = $env:REZEPTE_GRAPH_CLIENT_ID
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

Write-Host "=== Rezept-Import Einrichtung (Windows) ==="
Write-Host "Repository: $repoRoot"
Write-Host ""

$node = Get-Command "node.exe" -ErrorAction SilentlyContinue
if (-not $node) { $node = Get-Command "node" -ErrorAction SilentlyContinue }
if (-not $node) { throw "Node.js 20+ installieren und PowerShell neu öffnen." }
$nodeVersion = (& $node.Source --version).Trim()
Write-Host "Node: $nodeVersion"

Write-Host "npm install …"
& npm.cmd install
if ($LASTEXITCODE -ne 0) { throw "npm install fehlgeschlagen." }

Write-Host "Playwright Chromium …"
& $node.Source (Join-Path $repoRoot "node_modules\playwright\cli.js") install chromium
if ($LASTEXITCODE -ne 0) { throw "Playwright Chromium-Installation fehlgeschlagen." }

Write-Host ""
Write-Host "URL-Handler installieren …"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "Install-RecipeIntakeProtocol.ps1")
if ($LASTEXITCODE -ne 0) { throw "Protokoll-Installation fehlgeschlagen." }

if (-not [string]::IsNullOrWhiteSpace($GraphClientId)) {
  $env:REZEPTE_GRAPH_CLIENT_ID = $GraphClientId
}

Write-Host ""
Write-Host "Konfiguration und Microsoft-Anmeldung …"
$configureArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot "Configure-RecipeIntake.ps1"))
if ($UseDefaults) { $configureArgs += "-UseDefaults" }
& powershell.exe @configureArgs
if ($LASTEXITCODE -ne 0) { throw "Konfiguration fehlgeschlagen." }

Write-Host ""
Write-Host "Kurztest der Unit-Tests (ohne Live-OneDrive) …"
& npm.cmd test
Write-Host ""
Write-Host "Einrichtung abgeschlossen."
Write-Host "Smoke-Test auf diesem Laptop:"
Write-Host "  1. 1–2 Fotos in den Incoming-Ordner legen"
Write-Host "  2. Live-Seite öffnen und «Neues Rezept aus Fotos erstellen» klicken"
Write-Host "  3. Terminal auf Deutsch folgen; PDF und Live-Link prüfen"
Write-Host "  4. Optional: leeren Ordner testen (Explorer öffnet sich, Enter nach dem Ablegen)"
