# PPTX -> PNG exporter via local PowerPoint COM automation.
# Used as a fallback when LibreOffice (soffice) is unavailable on Windows.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File ppt_export_png.ps1 ^
#     -PptxPath "C:\path\deck.pptx" -OutDir "C:\path\out" [-TargetWidth 1920]
#
# Output: one PNG per slide inside OutDir (names are localized by PowerPoint,
# e.g. Slide1.PNG / 幻灯片1.PNG — caller sorts by the embedded page number).

param(
  [Parameter(Mandatory = $true)][string]$PptxPath,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [int]$TargetWidth = 1920
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $PptxPath)) {
  throw "PPTX not found: $PptxPath"
}

$ppt = New-Object -ComObject PowerPoint.Application
try {
  # Open(FileName, ReadOnly:=msoTrue, Untitled:=msoFalse, WithWindow:=msoFalse)
  $pres = $ppt.Presentations.Open($PptxPath, -1, 0, 0)

  $slideW = $pres.PageSetup.SlideWidth
  $slideH = $pres.PageSetup.SlideHeight

  $w = $TargetWidth
  $h = [int][Math]::Round($w * $slideH / $slideW)
  if ($h % 2 -eq 1) { $h += 1 }   # ffmpeg prefers even dimensions

  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  $pres.Export($OutDir, "PNG", $w, $h)
  $count = $pres.Slides.Count
  $pres.Close()
  Write-Output "EXPORTED $count"
}
finally {
  $ppt.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) | Out-Null
}
