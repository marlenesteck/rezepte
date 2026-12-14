param(
  [Parameter(Mandatory = $true)]
  [string]$ImagePath
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $ImagePath)) {
  throw "Image not found: $ImagePath"
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media, ContentType = WindowsRuntime]

function Await-WinRt($operation) {
  $asyncTask = [System.WindowsRuntimeSystemExtensions]::AsTask($operation)
  $asyncTask.Wait()
  return $asyncTask.Result
}

$language = [Windows.Globalization.Language]::new("de-DE")
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if (-not $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if (-not $engine) {
  throw "Windows OCR is not available on this PC."
}

$file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Resolve-Path -LiteralPath $ImagePath).Path))
$stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read))
try {
  $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream))
  $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync())
  $result = Await-WinRt ($engine.RecognizeAsync($bitmap))
  $lines = foreach ($line in $result.Lines) { $line.Text }
  [string]::Join([Environment]::NewLine, @($lines))
} finally {
  $stream.Dispose()
}
