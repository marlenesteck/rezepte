$ErrorActionPreference = "Stop"

$runner = (Resolve-Path (Join-Path $PSScriptRoot "Process-RecipeIntake.ps1")).Path
$powerShell = Join-Path $PSHOME "powershell.exe"
$protocolPath = "HKCU:\Software\Classes\rezepte-intake"
$commandPath = Join-Path $protocolPath "shell\open\command"
$command = "`"$powerShell`" -NoProfile -ExecutionPolicy Bypass -File `"$runner`" `"%1`""

New-Item -Path $protocolPath -Force | Out-Null
Set-Item -Path $protocolPath -Value "URL:Recipe photo intake"
New-ItemProperty -Path $protocolPath -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
New-Item -Path $commandPath -Force | Out-Null
Set-Item -Path $commandPath -Value $command

Write-Host "Installed the rezepte-intake:// URL handler for this Windows user."
Write-Host "Next run Configure-RecipeIntake.ps1 once, then use the button on the live recipe site."
