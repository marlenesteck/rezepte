param(
  [Parameter(Mandatory = $true)]
  [string]$LocalFile,

  [Parameter(Mandatory = $true)]
  [string]$OneDriveRoot,

  [Parameter(Mandatory = $true)]
  [string]$ResultPath,

  [int]$TimeoutSeconds = 900
)

$ErrorActionPreference = "Stop"

if ($env:REZEPTE_GRAPH_MODULE_MANIFEST) {
  if (-not (Test-Path -LiteralPath $env:REZEPTE_GRAPH_MODULE_MANIFEST -PathType Leaf)) {
    throw "The configured Microsoft Graph module manifest is missing: $env:REZEPTE_GRAPH_MODULE_MANIFEST"
  }
  Import-Module -Name $env:REZEPTE_GRAPH_MODULE_MANIFEST -ErrorAction Stop
} else {
  if (-not (Get-Module -ListAvailable -Name Microsoft.Graph.Authentication)) {
    throw "Microsoft.Graph.Authentication is missing. Run: Install-Module Microsoft.Graph.Authentication -Scope CurrentUser"
  }
  Import-Module Microsoft.Graph.Authentication -ErrorAction Stop
}

$root = [System.IO.Path]::GetFullPath($OneDriveRoot).TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
$file = [System.IO.Path]::GetFullPath($LocalFile)
$rootPrefix = $root + [System.IO.Path]::DirectorySeparatorChar
if (-not $file.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "The PDF is not inside the OneDrive sync root."
}
if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
  throw "The generated PDF does not exist: $file"
}

$relativePath = $file.Substring($rootPrefix.Length).Replace("\", "/")
$encodedPath = ($relativePath -split "/" | ForEach-Object { [System.Uri]::EscapeDataString($_) }) -join "/"
$itemUri = "https://graph.microsoft.com/v1.0/me/drive/root:/$encodedPath`?`$select=id,name,webUrl,size"
$localSize = (Get-Item -LiteralPath $file).Length
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)

Write-Host "Checking OneDrive sync status for $([System.IO.Path]::GetFileName($file))..."
Connect-MgGraph -Scopes "Files.Read" -ContextScope CurrentUser -UseDeviceCode -NoWelcome -ErrorAction Stop

while ([DateTime]::UtcNow -lt $deadline) {
  $item = $null
  try {
    $item = Invoke-MgGraphRequest -Method GET -Uri $itemUri -OutputType PSObject -ErrorAction Stop
  } catch {
    $response = $_.Exception.Response
    if ($null -eq $response -or [int]$response.StatusCode -ne 404) {
      throw
    }
  }

  if ($item -and [long]$item.size -eq [long]$localSize) {
    if ([string]$item.webUrl -notmatch "^https://") {
      throw "Microsoft Graph returned no valid HTTPS web URL for the synced PDF."
    }
    [System.IO.File]::WriteAllText(
      $ResultPath,
      [string]$item.webUrl,
      [System.Text.UTF8Encoding]::new($false)
    )
    Write-Host "OneDrive has synchronized the PDF."
    return
  }
  Start-Sleep -Seconds 10
}

throw "OneDrive did not confirm the PDF within $TimeoutSeconds seconds. The photo and local PDF have been retained; retry after OneDrive finishes syncing."
