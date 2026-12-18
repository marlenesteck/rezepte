param(
  [Parameter(Mandatory = $true)]
  [string]$ImagePath,
  [ValidateSet("Text", "Json")]
  [string]$Format = "Text"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if (-not (Test-Path -LiteralPath $ImagePath)) {
  throw "Image not found: $ImagePath"
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Media, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq "AsTask" -and $_.IsGenericMethodDefinition -and
    $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Await-WinRt($operation, [Type]$resultType) {
  $asyncTask = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
  return $asyncTask.GetAwaiter().GetResult()
}

$language = [Windows.Globalization.Language]::new("de-DE")
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if (-not $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if (-not $engine) {
  throw "Windows OCR is not available on this PC."
}

Add-Type -AssemblyName System.Drawing

function Read-OcrText([string]$path) {
  $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Resolve-Path -LiteralPath $path).Path)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    return @{
      Result = $result
      Width = [double]$bitmap.PixelWidth
      Height = [double]$bitmap.PixelHeight
    }
  } finally {
    $stream.Dispose()
  }
}

function Test-DoubtfulLine($line) {
  $text = [string]$line.text
  if ($text -match 'dI|d1|1/|verleik|Schä|Lack|/e|dessen|estlich|geniess') { return $true }
  return ($line.h -gt ($line.w * 0.35) -and $line.h -gt 0.02)
}

function Save-Zoom([System.Drawing.Bitmap]$source, $line) {
  $width = $source.Width
  $height = $source.Height
  $x = [int][Math]::Max(0, ($line.x * $width) - 24)
  $y = [int][Math]::Max(0, ($line.y * $height) - 18)
  $cropWidth = [int][Math]::Min($width - $x, ($line.w * $width) + 48)
  $cropHeight = [int][Math]::Min($height - $y, ($line.h * $height) + 36)
  if ($line.h -lt 0.02 -and $line.w -lt 0.25) {
    $minWidth = [int]($width * 0.36)
    $minHeight = [int]($height * 0.06)
    if ($cropWidth -lt $minWidth) {
      $extra = $minWidth - $cropWidth
      $x = [int][Math]::Max(0, $x - ($extra / 2))
      $cropWidth = [int][Math]::Min($width - $x, $cropWidth + $extra)
    }
    if ($cropHeight -lt $minHeight) {
      $extra = $minHeight - $cropHeight
      $y = [int][Math]::Max(0, $y - ($extra / 2))
      $cropHeight = [int][Math]::Min($height - $y, $cropHeight + $extra)
    }
  }
  if ($cropWidth -lt 8 -or $cropHeight -lt 8) { return $null }
  $scale = 4
  $zoomed = New-Object System.Drawing.Bitmap ($cropWidth * $scale), ($cropHeight * $scale)
  $graphics = [System.Drawing.Graphics]::FromImage($zoomed)
  try {
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.DrawImage(
      $source,
      (New-Object System.Drawing.Rectangle 0, 0, $zoomed.Width, $zoomed.Height),
      (New-Object System.Drawing.Rectangle $x, $y, $cropWidth, $cropHeight),
      [System.Drawing.GraphicsUnit]::Pixel
    )
  } finally {
    $graphics.Dispose()
  }
  $temp = Join-Path ([System.IO.Path]::GetTempPath()) ("rezepte-ocr-" + [guid]::NewGuid().ToString("n") + ".png")
  $zoomed.Save($temp, [System.Drawing.Imaging.ImageFormat]::Png)
  $zoomed.Dispose()
  return $temp
}

function Get-ZoomReading([System.Drawing.Bitmap]$source, $line) {
  $temp = Save-Zoom $source $line
  if (-not $temp) { return "" }
  try {
    $reading = Read-OcrText $temp
    $text = [string]::Join(" ", @($reading.Result.Lines | ForEach-Object { $_.Text }))
    $text = ($text -replace '\s+', ' ').Trim()
    $original = ([string]$line.text).Trim()
    if (-not $text -or $text -eq $original) { return "" }
    $ratio = $text.Length / [Math]::Max(1, $original.Length)
    if ($ratio -lt 0.45 -or $ratio -gt 2.2) { return "" }
    return $text
  } finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  }
}

$page = Read-OcrText $ImagePath
$result = $page.Result
if ($Format -eq "Json") {
    $width = $page.Width
    $height = $page.Height
    $payload = @(foreach ($line in $result.Lines) {
      $words = @($line.Words)
      if ($words.Count -eq 0 -or $width -le 0 -or $height -le 0) { continue }
      $x1 = ($words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
      $y1 = ($words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
      $x2 = ($words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
      $y2 = ($words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
      [pscustomobject]@{
        text = [string]$line.Text
        x = $x1 / $width
        y = $y1 / $height
        w = ($x2 - $x1) / $width
        h = ($y2 - $y1) / $height
      }
    })
    $drawing = [System.Drawing.Bitmap]::FromFile((Resolve-Path -LiteralPath $ImagePath).Path)
    $zoomsLeft = 8
    try {
      foreach ($line in $payload) {
        if ($zoomsLeft -le 0 -or -not (Test-DoubtfulLine $line)) { continue }
        $zoomsLeft -= 1
        $zoom = Get-ZoomReading $drawing $line
        $alts = @($line.text)
        if ($zoom) { $alts += $zoom }
        $line | Add-Member -NotePropertyName alts -NotePropertyValue $alts
      }
    } finally {
      $drawing.Dispose()
    }
    $json = ConvertTo-Json -InputObject @($payload) -Compress -Depth 4
    if (-not $json) { $json = "[]" }
    [Console]::Out.Write($json)
  } else {
    $lines = foreach ($line in $result.Lines) { $line.Text }
    [string]::Join([Environment]::NewLine, @($lines))
  }
