param(
  [switch]$UseDefaults
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

if (-not (Get-Command "pwsh.exe" -ErrorAction SilentlyContinue)) {
  throw "PowerShell 7 is required for Microsoft Graph authentication. Install it with: winget install --id Microsoft.PowerShell --exact"
}

$oneDriveRoot = $env:OneDrive
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) { $oneDriveRoot = $env:OneDriveConsumer }
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) { $oneDriveRoot = $env:OneDriveCommercial }
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) {
  throw "The OneDrive sync root was not found. Sign into OneDrive on this PC and reopen PowerShell."
}
$oneDriveRoot = [System.IO.Path]::GetFullPath($oneDriveRoot)
$recipeFolder = Join-Path $oneDriveRoot "Dokumente\05 Reisen, Camping & Freizeit\Rezepte, Weine & Restaurants\01 Rezepte"
$defaultInbox = Join-Path $recipeFolder "Incoming"
$inboxInput = if ($UseDefaults) { "" } else { Read-Host "Local/OneDrive-synced photo input folder [$defaultInbox]" }
$inbox = if ([string]::IsNullOrWhiteSpace($inboxInput)) { $defaultInbox } else { $inboxInput.Trim() }
$outputInput = if ($UseDefaults) { "" } else { Read-Host "OneDrive-synced PDF output folder [$recipeFolder]" }
$output = if ([string]::IsNullOrWhiteSpace($outputInput)) {
  $recipeFolder
} else {
  $outputInput.Trim()
}
$output = [System.IO.Path]::GetFullPath($output)
$rootPrefix = $oneDriveRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if (-not $output.Equals($oneDriveRoot, [System.StringComparison]::OrdinalIgnoreCase) -and
    -not $output.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "The PDF output folder must be inside the OneDrive sync root."
}
$defaultTesseract = if (Test-Path "C:\Program Files\Tesseract-OCR\tesseract.exe") {
  "C:\Program Files\Tesseract-OCR\tesseract.exe"
} else {
  "tesseract"
}
$tesseractInput = if ($UseDefaults) { "" } else { Read-Host "Tesseract command or full path [$defaultTesseract]" }
$tesseract = if ([string]::IsNullOrWhiteSpace($tesseractInput)) { $defaultTesseract } else { $tesseractInput.Trim() }
if (-not (Get-Command $tesseract -ErrorAction SilentlyContinue)) {
  throw "Tesseract was not found. Enter the command or full path to tesseract.exe."
}

if (-not (Get-PackageProvider -Name NuGet -ListAvailable -ErrorAction SilentlyContinue)) {
  Install-PackageProvider -Name NuGet -MinimumVersion 2.8.5.201 -Scope CurrentUser -Force -ErrorAction Stop | Out-Null
}
if (-not (Get-Module -ListAvailable -Name Microsoft.Graph.Authentication)) {
  Write-Host "Installing the official Microsoft Graph PowerShell authentication module..."
  Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Repository PSGallery -Force -ErrorAction Stop
}
$graphModule = Get-Module -ListAvailable -Name Microsoft.Graph.Authentication |
  Sort-Object Version -Descending |
  Select-Object -First 1
if (-not $graphModule) {
  throw "Microsoft.Graph.Authentication could not be found after setup."
}
$graphModuleManifest = Join-Path $graphModule.ModuleBase "Microsoft.Graph.Authentication.psd1"
if (-not (Test-Path -LiteralPath $graphModuleManifest -PathType Leaf)) {
  throw "Microsoft.Graph.Authentication module manifest was not found: $graphModuleManifest"
}
New-Item -ItemType Directory -Force -Path $inbox | Out-Null
New-Item -ItemType Directory -Force -Path $output | Out-Null
$settingsDirectory = Join-Path $env:APPDATA "Rezepte"
New-Item -ItemType Directory -Force -Path $settingsDirectory | Out-Null
$settingsPath = Join-Path $settingsDirectory "recipe-intake-settings.ps1"
$values = [ordered]@{
  REZEPTE_ONEDRIVE_ROOT = $oneDriveRoot
  REZEPTE_INBOX = $inbox
  REZEPTE_PDF_OUTPUT = $output
  TESSERACT_CMD = $tesseract
  TESSDATA_PREFIX = (Join-Path $env:APPDATA "Rezepte\tessdata")
  REZEPTE_GRAPH_MODULE_MANIFEST = $graphModuleManifest
  REZEPTE_GITHUB_PUBLISH = "1"
}
$settings = foreach ($entry in $values.GetEnumerator()) {
  $escaped = [string]$entry.Value -replace "'", "''"
  "`$env:$($entry.Key) = '$escaped'"
}
[System.IO.File]::WriteAllLines($settingsPath, $settings, [System.Text.UTF8Encoding]::new($false))
Write-Host "Saved private recipe intake settings to $settingsPath"
Write-Host "PDFs will be written directly to the OneDrive sync folder $output."
