param(
  [switch]$UseDefaults,
  [switch]$SkipGraphLogin
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

$oneDriveRoot = $env:OneDrive
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) { $oneDriveRoot = $env:OneDriveConsumer }
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) { $oneDriveRoot = $env:OneDriveCommercial }
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) {
  throw "OneDrive-Syncordner nicht gefunden. Bitte bei OneDrive anmelden und PowerShell neu öffnen."
}
$oneDriveRoot = [System.IO.Path]::GetFullPath($oneDriveRoot)
$recipeFolder = Join-Path $oneDriveRoot "Dokumente\05 Reisen, Camping & Freizeit\Rezepte, Weine & Restaurants\01 Rezepte"
$defaultInbox = Join-Path $recipeFolder "Incoming"
$inboxInput = if ($UseDefaults) { "" } else { Read-Host "Foto-Eingangsordner [$defaultInbox]" }
$inbox = if ([string]::IsNullOrWhiteSpace($inboxInput)) { $defaultInbox } else { $inboxInput.Trim() }
$outputInput = if ($UseDefaults) { "" } else { Read-Host "PDF-Ausgabeordner in OneDrive [$recipeFolder]" }
$output = if ([string]::IsNullOrWhiteSpace($outputInput)) {
  $recipeFolder
} else {
  $outputInput.Trim()
}
$output = [System.IO.Path]::GetFullPath($output)
$rootPrefix = $oneDriveRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if (-not $output.Equals($oneDriveRoot, [System.StringComparison]::OrdinalIgnoreCase) -and
    -not $output.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Der PDF-Ausgabeordner muss im OneDrive-Syncordner liegen."
}

$defaultTesseract = if (Test-Path "C:\Program Files\Tesseract-OCR\tesseract.exe") {
  "C:\Program Files\Tesseract-OCR\tesseract.exe"
} else {
  "tesseract"
}
$tesseractInput = if ($UseDefaults) { "" } else { Read-Host "Tesseract (nur Notfall-Fallback) [$defaultTesseract]" }
$tesseract = if ([string]::IsNullOrWhiteSpace($tesseractInput)) { $defaultTesseract } else { $tesseractInput.Trim() }

$defaultClientId = if (-not [string]::IsNullOrWhiteSpace($env:REZEPTE_GRAPH_CLIENT_ID)) {
  $env:REZEPTE_GRAPH_CLIENT_ID
} else {
  ""
}
$clientIdInput = if ($UseDefaults -and -not [string]::IsNullOrWhiteSpace($defaultClientId)) {
  $defaultClientId
} else {
  Read-Host "Microsoft Graph App (Client-)ID$(if ($defaultClientId) { " [$defaultClientId]" })"
}
$clientId = if ([string]::IsNullOrWhiteSpace($clientIdInput)) { $defaultClientId } else { $clientIdInput.Trim() }
if ([string]::IsNullOrWhiteSpace($clientId)) {
  throw "Eine Microsoft Graph Client-ID ist nötig, damit der OneDrive-Link automatisch ermittelt wird."
}

New-Item -ItemType Directory -Force -Path $inbox | Out-Null
New-Item -ItemType Directory -Force -Path $output | Out-Null
$settingsDirectory = Join-Path $env:APPDATA "Rezepte"
New-Item -ItemType Directory -Force -Path $settingsDirectory | Out-Null
$settingsPath = Join-Path $settingsDirectory "recipe-intake-settings.ps1"

$defaultGeminiKey = $env:REZEPTE_GEMINI_API_KEY
if ([string]::IsNullOrWhiteSpace($defaultGeminiKey) -and (Test-Path $settingsPath)) {
  $existing = [System.IO.File]::ReadAllText($settingsPath, [System.Text.Encoding]::UTF8)
  if ($existing -match "REZEPTE_GEMINI_API_KEY = '([^']*)'") { $defaultGeminiKey = $Matches[1] }
}
$geminiHint = if ($defaultGeminiKey) { " [bereits gespeichert, Enter = behalten]" } else { "" }
$geminiInput = if ($UseDefaults) { "" } else {
  Read-Host "Gemini-API-Schlüssel (kostenlos von https://aistudio.google.com/apikey, liest Fotos viel genauer; leer = lokale Texterkennung)$geminiHint"
}
$geminiKey = if ([string]::IsNullOrWhiteSpace($geminiInput)) { $defaultGeminiKey } else { $geminiInput.Trim() }

$onedriveFolderRelative = $output.Substring($oneDriveRoot.Length).TrimStart("\", "/")
$values = [ordered]@{
  REZEPTE_ONEDRIVE_ROOT = $oneDriveRoot
  REZEPTE_INBOX = $inbox
  REZEPTE_PDF_OUTPUT = $output
  REZEPTE_ONEDRIVE_FOLDER = ($onedriveFolderRelative -replace "\\", "/")
  REZEPTE_GRAPH_CLIENT_ID = $clientId
  REZEPTE_GRAPH_TOKEN_PATH = (Join-Path $settingsDirectory "graph-token.json")
  TESSERACT_CMD = $tesseract
  REZEPTE_GITHUB_PUBLISH = "1"
}
if (-not [string]::IsNullOrWhiteSpace($geminiKey)) { $values["REZEPTE_GEMINI_API_KEY"] = $geminiKey }
$settings = foreach ($entry in $values.GetEnumerator()) {
  $escaped = [string]$entry.Value -replace "'", "''"
  "`$env:$($entry.Key) = '$escaped'"
}
[System.IO.File]::WriteAllLines($settingsPath, $settings, [System.Text.UTF8Encoding]::new($false))
Write-Host "Einstellungen gespeichert unter $settingsPath"
Write-Host "PDFs werden nach $output geschrieben."

if (-not $SkipGraphLogin) {
  Write-Host ""
  Write-Host "Als Nächstes: einmalige Microsoft-Anmeldung für den privaten OneDrive-Link."
  $node = Get-Command "node.exe" -ErrorAction SilentlyContinue
  if (-not $node) { $node = Get-Command "node" -ErrorAction SilentlyContinue }
  if (-not $node) { throw "Node.js 20+ wird für die Anmeldung benötigt." }
  $env:REZEPTE_GRAPH_CLIENT_ID = $clientId
  $env:REZEPTE_GRAPH_TOKEN_PATH = Join-Path $settingsDirectory "graph-token.json"
  $env:REZEPTE_ONEDRIVE_FOLDER = ($onedriveFolderRelative -replace "\\", "/")
  & $node.Source (Join-Path $PSScriptRoot "login-graph.mjs")
  if ($LASTEXITCODE -ne 0) {
    throw "Microsoft-Anmeldung fehlgeschlagen. Später erneut Configure-RecipeIntake.ps1 ausführen."
  }
}

Write-Host ""
Write-Host "Fertig. Als Nächstes Install-RecipeIntakeProtocol.ps1 ausführen (falls noch nicht geschehen),"
Write-Host "dann auf der Live-Seite «Neues Rezept aus Fotos erstellen» nutzen."
