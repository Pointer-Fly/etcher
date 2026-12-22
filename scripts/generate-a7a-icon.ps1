$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assetDir = Join-Path $PSScriptRoot '..\assets\a7a'
New-Item -ItemType Directory -Path $assetDir -Force | Out-Null
function RoundRect($graphics, $brush, [float]$x, [float]$y, [float]$w, [float]$h, [float]$radius) {
    $shape = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $d = $radius * 2
    $shape.AddArc($x, $y, $d, $d, 180, 90)
    $shape.AddArc(($x+$w-$d), $y, $d, $d, 270, 90)
    $shape.AddArc(($x+$w-$d), ($y+$h-$d), $d, $d, 0, 90)
    $shape.AddArc($x, ($y+$h-$d), $d, $d, 90, 90)
    $shape.CloseFigure()
    $graphics.FillPath($brush, $shape)
    $shape.Dispose()
}
$master = [System.Drawing.Bitmap]::new(1024, 1024)
$graphics = [System.Drawing.Graphics]::FromImage($master)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.ScaleTransform(4,4)
$blue = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#0066cc'))
$white = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::White)
RoundRect $graphics $blue 4 4 248 248 54
foreach ($pos in @(88, 115, 142, 169)) {
    RoundRect $graphics $white ($pos-4) 39 8 22 4
    RoundRect $graphics $white ($pos-4) 195 8 22 4
    RoundRect $graphics $white 39 ($pos-4) 22 8 4
    RoundRect $graphics $white 195 ($pos-4) 22 8 4
}
RoundRect $graphics $white 62 62 132 132 24
$pen = [System.Drawing.Pen]::new($blue, 14)
$pen.StartCap = 'Round'
$pen.EndCap = 'Round'
$pen.LineJoin = 'Round'
$graphics.DrawLines($pen, [System.Drawing.PointF[]]@([System.Drawing.PointF]::new(92,158),[System.Drawing.PointF]::new(128,94),[System.Drawing.PointF]::new(164,158)))
$graphics.DrawLine($pen, [single]105, [single]140, [single]151, [single]140)
$graphics.Dispose()
$pen.Dispose()
$blue.Dispose()
$white.Dispose()
$streams = @()
foreach ($size in @(16,24,32,48,64,128,256)) {
    $bitmap = [System.Drawing.Bitmap]::new($size,$size)
    $canvas = [System.Drawing.Graphics]::FromImage($bitmap)
    $canvas.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $canvas.DrawImage($master,0,0,$size,$size)
    $memory = [System.IO.MemoryStream]::new()
    $bitmap.Save($memory,[System.Drawing.Imaging.ImageFormat]::Png)
    $streams += ,@($size,$memory.ToArray())
    if ($size -eq 256) { [System.IO.File]::WriteAllBytes((Join-Path $assetDir 'icon.png'),$memory.ToArray()) }
    $memory.Dispose(); $canvas.Dispose(); $bitmap.Dispose()
}
$icon = [System.IO.MemoryStream]::new()
$writer = [System.IO.BinaryWriter]::new($icon)
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$streams.Count)
$offset = 6 + 16 * $streams.Count
foreach ($entry in $streams) {
    $sizeByte = if ($entry[0] -eq 256) { 0 } else { $entry[0] }
    $writer.Write([byte]$sizeByte); $writer.Write([byte]$sizeByte); $writer.Write([uint16]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$entry[1].Length); $writer.Write([uint32]$offset)
    $offset += $entry[1].Length
}
foreach ($entry in $streams) { $writer.Write([byte[]]$entry[1]) }
$writer.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $assetDir 'icon.ico'),$icon.ToArray())
$writer.Dispose(); $icon.Dispose(); $master.Dispose()
Write-Output "Generated A7A icons: $assetDir"
