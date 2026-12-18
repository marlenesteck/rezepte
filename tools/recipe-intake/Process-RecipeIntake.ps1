param(
  [Parameter(Position = 0)]
  [string]$Uri
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Wait-ToClose {
  Write-Host ""
  Write-Host -NoNewline "Zum Schliessen bitte die Enter-Taste drücken: " -ForegroundColor Cyan
  [void][Console]::ReadLine()
}

function Initialize-ConsoleInput {
  if ("RecipeIntake.ConsoleInput" -as [type]) { return $true }
  try {
    Add-Type -Namespace RecipeIntake -Name ConsoleInput -MemberDefinition @'
      [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
      public static extern System.IntPtr GetStdHandle(int handle);
      [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool GetConsoleMode(System.IntPtr handle, out uint mode);
      [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool SetConsoleMode(System.IntPtr handle, uint mode);
'@
    return $true
  } catch {
    return $false
  }
}

function Set-ConsoleInputMode {
  param([uint32]$Mode)
  if ([Console]::IsInputRedirected -or -not (Initialize-ConsoleInput)) { return $false }
  try {
    $handle = [RecipeIntake.ConsoleInput]::GetStdHandle(-10)
    return [RecipeIntake.ConsoleInput]::SetConsoleMode($handle, $Mode)
  } catch {
    return $false
  }
}

function Get-ConsoleInputMode {
  if ([Console]::IsInputRedirected -or -not (Initialize-ConsoleInput)) { return $null }
  try {
    $handle = [RecipeIntake.ConsoleInput]::GetStdHandle(-10)
    $mode = [uint32]0
    if (-not [RecipeIntake.ConsoleInput]::GetConsoleMode($handle, [ref]$mode)) { return $null }
    return $mode
  } catch {
    return $null
  }
}

function Get-ListeningConsoleMode {
  param([uint32]$Mode)
  # Keep extended flags (0x0080). Clear quick edit (0x0040) and mouse input (0x0010).
  # [uint32]::MaxValue, not [uint32]0xFFFFFFFF: Windows PowerShell 5.1 reads that
  # hex literal as Int32 -1 and cannot convert it to UInt32.
  return [uint32](($Mode -bor [uint32]0x0080) -band ([uint32]::MaxValue -bxor [uint32]0x0050))
}

function Maximize-ConsoleWindow {
  if ([Console]::IsOutputRedirected) { return }

  try {
    Add-Type -Namespace RecipeIntake -Name ConsoleWindow -MemberDefinition @'
      [System.Runtime.InteropServices.DllImport("kernel32.dll")]
      public static extern System.IntPtr GetConsoleWindow();
      [System.Runtime.InteropServices.DllImport("user32.dll")]
      public static extern bool IsWindowVisible(System.IntPtr window);
      [System.Runtime.InteropServices.DllImport("user32.dll")]
      public static extern bool ShowWindow(System.IntPtr window, int command);
      [System.Runtime.InteropServices.DllImport("user32.dll")]
      public static extern bool IsZoomed(System.IntPtr window);
'@
    $window = [RecipeIntake.ConsoleWindow]::GetConsoleWindow()
    if ($window -eq [IntPtr]::Zero -or -not [RecipeIntake.ConsoleWindow]::IsWindowVisible($window)) {
      throw "Das Konsolenfenster ist nicht direkt erreichbar."
    }
    [void][RecipeIntake.ConsoleWindow]::ShowWindow($window, 3)
    if (-not [RecipeIntake.ConsoleWindow]::IsZoomed($window)) {
      throw "Windows hat das Fenster nicht maximiert."
    }
  } catch {
    Write-Warning "Fenster konnte nicht automatisch maximiert werden: $($_.Exception.Message) Bitte Windows-Taste + Pfeil nach oben drücken."
  }
}

try {
  Maximize-ConsoleWindow
  Write-Host ""
  Write-Host "  Rezept" -ForegroundColor Cyan
  Write-Host ""

  if ($Uri -notmatch "^rezepte-intake://process/?$") {
    throw "Ungültige Anfrage für die Rezeptverarbeitung."
  }

  $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
  Set-Location $repoRoot
  $settingsPath = Join-Path $env:APPDATA "Rezepte\recipe-intake-settings.ps1"
  if (-not (Test-Path $settingsPath)) {
    throw "Rezeptverarbeitung ist nicht eingerichtet. Bitte tools\recipe-intake\Configure-RecipeIntake.ps1 ausführen."
  }
  . ([ScriptBlock]::Create([System.IO.File]::ReadAllText($settingsPath, [System.Text.Encoding]::UTF8)))

  $node = Get-Command "node.exe" -ErrorAction SilentlyContinue
  if (-not $node) { $node = Get-Command "node" -ErrorAction SilentlyContinue }
  if (-not $node) { throw "Node.js 20 oder neuer ist nötig. Node installieren, dann den Browser neu öffnen." }
  $nodeVersion = (& $node.Source --version).Trim()
  $parsedVersion = [version]($nodeVersion -replace "^v", "")
  if ($parsedVersion.Major -lt 20) { throw "Node.js 20 oder neuer ist nötig; gefunden: $nodeVersion." }
  if (-not (Test-Path (Join-Path $repoRoot "node_modules\playwright\package.json"))) {
    throw "Projektabhängigkeiten fehlen. Im Repository «npm install» ausführen."
  }
  if (-not (Test-Path (Join-Path $repoRoot "node_modules\ppu-paddle-ocr\package.json"))) {
    throw "PaddleOCR fehlt. Im Repository «npm install» ausführen."
  }

  $tokenPath = $env:REZEPTE_GRAPH_TOKEN_PATH
  if (-not $tokenPath) { $tokenPath = Join-Path $env:APPDATA "Rezepte\graph-token.json" }
  if (-not (Test-Path $tokenPath)) {
    throw "Microsoft-Anmeldung fehlt. Configure-RecipeIntake.ps1 ausführen und anmelden."
  }
  if (-not $env:REZEPTE_GRAPH_CLIENT_ID) {
    throw "REZEPTE_GRAPH_CLIENT_ID fehlt. Configure-RecipeIntake.ps1 erneut ausführen."
  }

  $oneDriveRoot = $env:REZEPTE_ONEDRIVE_ROOT
  if (-not $oneDriveRoot -or -not $env:REZEPTE_PDF_OUTPUT) {
    throw "OneDrive-Einstellungen fehlen. Configure-RecipeIntake.ps1 erneut ausführen."
  }
  $oneDriveRoot = [System.IO.Path]::GetFullPath($oneDriveRoot)
  $outputFolder = [System.IO.Path]::GetFullPath($env:REZEPTE_PDF_OUTPUT)
  $rootPrefix = $oneDriveRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
  if ((-not $outputFolder.Equals($oneDriveRoot, [System.StringComparison]::OrdinalIgnoreCase) -and
       -not $outputFolder.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) -or
      $env:REZEPTE_GITHUB_PUBLISH -ne "1") {
    throw "OneDrive-Ausgabe oder GitHub-Veröffentlichung unvollständig. Configure-RecipeIntake.ps1 erneut ausführen."
  }

  Write-Host "  Fotos werden gelesen. Das kann einige Minuten dauern."
  Write-Host "  Das Fenster bleibt bedienbar. Andere Programme können nach vorn geholt werden."
  Write-Host ""
  # A click in this window must not start a text selection: that pauses the
  # script and keeps the mouse, so the browser cannot come forward. Node gets
  # no console input, so it cannot turn that mouse mode back on.
  $batchScript = Join-Path $repoRoot "tools\recipe-intake\batch.mjs"
  $consoleMode = Get-ConsoleInputMode
  if ($null -ne $consoleMode) {
    $listening = Get-ListeningConsoleMode $consoleMode
    Set-ConsoleInputMode $listening | Out-Null
  }
  try {
    $null | & $node.Source $batchScript
    $batchExitCode = $LASTEXITCODE
  } finally {
    if ($null -ne $consoleMode) { Set-ConsoleInputMode $consoleMode | Out-Null }
  }
  if ($batchExitCode -ne 0) {
    Write-Host ""
    Write-Host "  Nicht abgeschlossen." -ForegroundColor Red
    Write-Host "  Bitte die Meldung oben beachten."
    Wait-ToClose
    exit $batchExitCode
  }
  Wait-ToClose
  exit 0
} catch {
  Write-Host ""
  Write-Host "  Nicht abgeschlossen." -ForegroundColor Red
  Write-Host "  Fehler: $($_.Exception.Message)"
  Write-Host "  Bitte Hilfe holen, bevor Sie erneut starten."
  Wait-ToClose
  exit 1
}
