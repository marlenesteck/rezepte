param(
  [Parameter(Position = 0)]
  [string]$Uri
)

$ErrorActionPreference = "Stop"

function Wait-ToClose {
  Read-Host "Press Enter to close this window"
}

try {
  if ($Uri -notmatch "^rezepte-intake://process/?$") {
    throw "Unsupported recipe intake request."
  }

  $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
  Set-Location $repoRoot
  $settingsPath = Join-Path $env:APPDATA "Rezepte\recipe-intake-settings.ps1"
  if (-not (Test-Path $settingsPath)) {
    throw "Recipe intake is not configured. Run tools\recipe-intake\Configure-RecipeIntake.ps1 first."
  }
  . $settingsPath

  $node = Get-Command "node.exe" -ErrorAction SilentlyContinue
  if (-not $node) { $node = Get-Command "node" -ErrorAction SilentlyContinue }
  if (-not $node) { throw "Node.js 20 or newer is required. Install Node.js, then reopen the browser." }
  $nodeVersion = (& $node.Source --version).Trim()
  $parsedVersion = [version]($nodeVersion -replace "^v", "")
  if ($parsedVersion.Major -lt 20) { throw "Node.js 20 or newer is required; found $nodeVersion." }
  if (-not (Test-Path (Join-Path $repoRoot "node_modules\playwright\package.json"))) {
    throw "Project dependencies are missing. Run npm install in the repository first."
  }

  $tesseract = Get-Command $env:TESSERACT_CMD -ErrorAction SilentlyContinue
  if (-not $tesseract) { throw "Tesseract OCR was not found. Check TESSERACT_CMD in the setup settings." }
  $oneDriveRoot = $env:REZEPTE_ONEDRIVE_ROOT
  if (-not $oneDriveRoot -or -not $env:REZEPTE_PDF_OUTPUT) {
    throw "OneDrive sync settings are missing. Run Configure-RecipeIntake.ps1 again."
  }
  if ($env:REZEPTE_GRAPH_MODULE_MANIFEST) {
    if (-not (Test-Path -LiteralPath $env:REZEPTE_GRAPH_MODULE_MANIFEST -PathType Leaf)) {
      throw "The configured Microsoft Graph module manifest is missing. Run Configure-RecipeIntake.ps1 again."
    }
  } elseif (-not (Get-Module -ListAvailable -Name Microsoft.Graph.Authentication)) {
    throw "Microsoft Graph PowerShell is missing. Run Configure-RecipeIntake.ps1 again."
  }
  if (-not (Get-Command "pwsh.exe" -ErrorAction SilentlyContinue)) {
    throw "PowerShell 7 is required for Microsoft Graph authentication. Install it with: winget install --id Microsoft.PowerShell --exact"
  }
  $oneDriveRoot = [System.IO.Path]::GetFullPath($oneDriveRoot)
  $outputFolder = [System.IO.Path]::GetFullPath($env:REZEPTE_PDF_OUTPUT)
  $rootPrefix = $oneDriveRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
  if ((-not $outputFolder.Equals($oneDriveRoot, [System.StringComparison]::OrdinalIgnoreCase) -and
       -not $outputFolder.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) -or
      $env:REZEPTE_GITHUB_PUBLISH -ne "1") {
    throw "OneDrive sync output and direct GitHub publication settings are incomplete. Run Configure-RecipeIntake.ps1 again."
  }

  Write-Host "Starting automatic recipe processing from $env:REZEPTE_INBOX"
  & $node.Source (Join-Path $repoRoot "tools\recipe-intake\batch.mjs")
  $batchExitCode = $LASTEXITCODE
  if ($batchExitCode -ne 0) {
    Write-Host "Recipe processing reported an error. Read the details above before retrying." -ForegroundColor Red
    Wait-ToClose
    exit $batchExitCode
  }
  Write-Host "Recipe processing finished."
  Wait-ToClose
  exit 0
} catch {
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "Read the batch status above before retrying or changing the input photos."
  Wait-ToClose
  exit 1
}
