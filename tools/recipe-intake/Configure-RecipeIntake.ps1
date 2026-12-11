$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot
$clientId = (Read-Host "Microsoft Graph app client ID").Trim()
if ($clientId -notmatch "^[0-9a-fA-F-]{36}$") {
  throw "Enter the 36-character Microsoft Graph application client ID."
}

$defaultFolder = "Rezepte"
$folderInput = Read-Host "Existing private OneDrive destination folder [$defaultFolder]"
$driveFolder = if ([string]::IsNullOrWhiteSpace($folderInput)) { $defaultFolder } else { $folderInput.Trim() }
if ($driveFolder -split "[\\/]" | Where-Object { $_ -eq "." -or $_ -eq ".." }) {
  throw "The OneDrive folder cannot contain '.' or '..' path segments."
}

$oneDriveRoot = $env:OneDrive
if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) { $oneDriveRoot = $env:OneDriveConsumer }
$defaultInbox = if ([string]::IsNullOrWhiteSpace($oneDriveRoot)) {
  Join-Path $repoRoot "data\intake\incoming"
} else {
  Join-Path $oneDriveRoot "Rezepte\Incoming"
}
$inboxInput = Read-Host "Local/OneDrive-synced photo input folder [$defaultInbox]"
$inbox = if ([string]::IsNullOrWhiteSpace($inboxInput)) { $defaultInbox } else { $inboxInput.Trim() }
$outputInput = Read-Host "Local PDF output folder [data\intake\output]"
$output = if ([string]::IsNullOrWhiteSpace($outputInput)) {
  Join-Path $repoRoot "data\intake\output"
} else {
  $outputInput.Trim()
}
$tesseractInput = Read-Host "Tesseract command or full path [tesseract]"
$tesseract = if ([string]::IsNullOrWhiteSpace($tesseractInput)) { "tesseract" } else { $tesseractInput.Trim() }

New-Item -ItemType Directory -Force -Path $inbox | Out-Null
New-Item -ItemType Directory -Force -Path $output | Out-Null
$settingsDirectory = Join-Path $env:APPDATA "Rezepte"
New-Item -ItemType Directory -Force -Path $settingsDirectory | Out-Null
$settingsPath = Join-Path $settingsDirectory "recipe-intake-settings.ps1"
$values = [ordered]@{
  REZEPTE_GRAPH_CLIENT_ID = $clientId
  REZEPTE_ONEDRIVE_FOLDER = $driveFolder
  REZEPTE_ONEDRIVE_LINK_SCOPE = "private"
  REZEPTE_INBOX = $inbox
  REZEPTE_PDF_OUTPUT = $output
  TESSERACT_CMD = $tesseract
  REZEPTE_GITHUB_PUBLISH = "1"
}
$settings = foreach ($entry in $values.GetEnumerator()) {
  $escaped = [string]$entry.Value -replace "'", "''"
  "`$env:$($entry.Key) = '$escaped'"
}
[System.IO.File]::WriteAllLines($settingsPath, $settings, [System.Text.UTF8Encoding]::new($false))
Write-Host "Saved private recipe intake settings to $settingsPath"
Write-Host "Output PDFs will be written to $output and uploaded to the private OneDrive folder '$driveFolder'."
