$ErrorActionPreference = "Stop"

$runner = (Resolve-Path (Join-Path $PSScriptRoot "Process-RecipeIntake.ps1")).Path
$systemPowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
if (Test-Path $systemPowerShell) {
  $powerShell = $systemPowerShell
} elseif (Test-Path (Join-Path $PSHOME "powershell.exe")) {
  $powerShell = Join-Path $PSHOME "powershell.exe"
} else {
  throw "powershell.exe wurde nicht gefunden. Windows PowerShell 5.1 wird für den URL-Handler benötigt."
}

# Open the recipe window in the classic Windows Console Host, not Windows Terminal:
# a Windows 11 Terminal input bug can freeze mouse clicks on the whole desktop
# while a Terminal tab is active. Process-RecipeIntake.ps1 also relaunches itself
# into conhost if it was started in Windows Terminal by an older registration.
$conhost = Join-Path $env:SystemRoot "System32\conhost.exe"
if (-not (Test-Path -LiteralPath $conhost)) {
  throw "conhost.exe wurde nicht gefunden. Der klassische Windows Console Host wird benötigt."
}

$protocolPath = "HKCU:\Software\Classes\rezepte-intake"
$commandPath = Join-Path $protocolPath "shell\open\command"
$command = "`"$conhost`" `"$powerShell`" -NoProfile -ExecutionPolicy Bypass -File `"$runner`" `"%1`""

New-Item -Path $protocolPath -Force | Out-Null
Set-Item -Path $protocolPath -Value "URL:Recipe photo intake"
New-ItemProperty -Path $protocolPath -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
New-Item -Path $commandPath -Force | Out-Null
Set-Item -Path $commandPath -Value $command

Write-Host "URL-Handler rezepte-intake:// für dieses Windows-Konto installiert."
Write-Host "Als Nächstes Configure-RecipeIntake.ps1 ausführen (falls noch nicht geschehen)."
