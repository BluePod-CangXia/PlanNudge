# 生成应用图标与托盘图标（无需第三方依赖，使用 System.Drawing）
# 唯一图源：assets/logo.png（铃铛 logo），窗口 / 任务栏 / 托盘 / 安装包 / 面板页头都用它合成
# 运行时图标一律透明底、只留铃铛本身，并让它铺满画布：任务栏 / 托盘里那格只有 16px，留白和方底都会把铃铛压小
# 托盘另有一张整图透明的 tray-blink.png：到点提醒时整颗图标一明一灭地闪（不是挂个小红点在那里闪）
# 用法：npm run icons
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$buildDir = $PSScriptRoot
$rootDir = Split-Path -Parent $buildDir
$assetsDir = Join-Path $rootDir 'assets'
$rendererDir = Join-Path $rootDir 'src\renderer'
$logoPath = Join-Path $assetsDir 'logo.png'
if (-not (Test-Path -LiteralPath $logoPath)) { throw "找不到图源文件：$logoPath" }
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null

# 扫出 bitmap 里不透明像素的范围：logo.png 四周有大量透明留白，直接缩放会让铃铛小得看不见
function Get-AlphaBox([System.Drawing.Bitmap]$bmp, [int]$threshold) {
  $rect = New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)
  $data = $bmp.LockBits(
    $rect,
    [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  )
  $bytes = [byte[]]::new($data.Stride * $data.Height)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
  $bmp.UnlockBits($data)

  $minX = $bmp.Width
  $minY = $bmp.Height
  $maxX = -1
  $maxY = -1
  for ($y = 0; $y -lt $bmp.Height; $y++) {
    $row = $y * $data.Stride
    for ($x = 0; $x -lt $bmp.Width; $x++) {
      if ($bytes[$row + $x * 4 + 3] -gt $threshold) {
        if ($x -lt $minX) { $minX = $x }
        if ($x -gt $maxX) { $maxX = $x }
        if ($y -lt $minY) { $minY = $y }
        if ($y -gt $maxY) { $maxY = $y }
      }
    }
  }
  if ($maxX -lt 0) { return (New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)) }
  return (New-Object System.Drawing.Rectangle($minX, $minY, ($maxX - $minX + 1), ($maxY - $minY + 1)))
}

# logo.png 是 24bpp（没有 alpha），四周“透明棋盘格”其实是烘焙在图里的浅灰格子，先按色度抠成透明
function Remove-PaperBackground([System.Drawing.Bitmap]$bmp) {
  $rect = New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)
  $data = $bmp.LockBits(
    $rect,
    [System.Drawing.Imaging.ImageLockMode]::ReadWrite,
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  )
  $stride = $data.Stride
  $bytes = [byte[]]::new($stride * $data.Height)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)

  for ($y = 0; $y -lt $bmp.Height; $y++) {
    $row = $y * $stride
    for ($x = 0; $x -lt $bmp.Width; $x++) {
      $index = $row + $x * 4
      $blue = $bytes[$index]
      $green = $bytes[$index + 1]
      $red = $bytes[$index + 2]
      $high = [Math]::Max($red, [Math]::Max($green, $blue))
      $low = [Math]::Min($red, [Math]::Min($green, $blue))
      # 背景近似无色（色度≈0 且很亮），铃铛是高饱和的金色：只保留有颜色的部分
      if (($high - $low) -le 14 -and $low -ge 210) {
        $bytes[$index + 3] = 0
      } else {
        $bytes[$index + 3] = 255
      }
    }
  }

  [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $data.Scan0, $bytes.Length)
  $bmp.UnlockBits($data)
}

# 读入 logo.png → 抠底 → 裁掉四周留白，得到干净的铃铛位图
$source = [System.Drawing.Bitmap]::FromFile($logoPath)
$workSize = $source.Width
$keyed = New-Object System.Drawing.Bitmap(
  $workSize, $workSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
)
$keyedGraphics = [System.Drawing.Graphics]::FromImage($keyed)
$keyedGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$keyedGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$keyedGraphics.Clear([System.Drawing.Color]::Transparent)
$keyedGraphics.DrawImage($source, (New-Object System.Drawing.Rectangle(0, 0, $workSize, $workSize)))
$keyedGraphics.Dispose()
Remove-PaperBackground $keyed

$box = Get-AlphaBox $keyed 8
$margin = [single]2
$srcX = [single][Math]::Max(0, $box.X - $margin)
$srcY = [single][Math]::Max(0, $box.Y - $margin)
$srcW = [single][Math]::Min($keyed.Width - $srcX, $box.Width + $margin * 2)
$srcH = [single][Math]::Min($keyed.Height - $srcY, $box.Height + $margin * 2)
$srcRect = New-Object System.Drawing.RectangleF($srcX, $srcY, $srcW, $srcH)

$bellLong = 640
$bellRatio = $srcW / $srcH
if ($bellRatio -ge 1) {
  $bellW = $bellLong
  $bellH = [int][Math]::Round($bellLong / $bellRatio)
} else {
  $bellH = $bellLong
  $bellW = [int][Math]::Round($bellLong * $bellRatio)
}
$bell = New-Object System.Drawing.Bitmap(
  $bellW, $bellH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
)
$bellGraphics = [System.Drawing.Graphics]::FromImage($bell)
$bellGraphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
$bellGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$bellGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$bellGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$bellGraphics.Clear([System.Drawing.Color]::Transparent)
$bellGraphics.DrawImage(
  $keyed,
  (New-Object System.Drawing.RectangleF(0, 0, $bellW, $bellH)),
  $srcRect,
  [System.Drawing.GraphicsUnit]::Pixel
)
$bellGraphics.Dispose()
$source.Dispose()
$keyed.Dispose()

# 把铃铛等比缩放着画进指定中心点的框里
function Draw-Bell($g, [single]$centerX, [single]$centerY, [single]$maxW, [single]$maxH) {
  $scale = [Math]::Min($maxW / $bell.Width, $maxH / $bell.Height)
  $w = [single]($bell.Width * $scale)
  $h = [single]($bell.Height * $scale)
  $rect = New-Object System.Drawing.RectangleF(($centerX - $w / 2), ($centerY - $h / 2), $w, $h)
  $g.DrawImage($bell, $rect)
}

# 应用 / 任务栏 / 托盘图标：透明底，铃铛等比铺满整块画布（只留 2% 的边防止缩放时被切）
# 不再垫苍青圆角方块：正方形底色在 16px 的格子会吃掉一半像素，铃铛反而缩成一个小点
function New-BellIcon([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap(
    $size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  )
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $fill = [single]($size * 0.96)
  Draw-Bell $g ($size * 0.5) ($size * 0.5) $fill $fill

  $g.Dispose()
  return $bmp
}

function Save-Png([System.Drawing.Bitmap]$bitmap, [string]$file) {
  $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
}

# 应用图标（窗口 / 任务栏 / 安装包）
$icon = New-BellIcon 256
Save-Png $icon (Join-Path $assetsDir 'icon.png')
$icon.Dispose()

# 托盘图标（常态）：就是铃铛本身
$tray = New-BellIcon 32
Save-Png $tray (Join-Path $assetsDir 'tray.png')
$tray.Dispose()

# 闪烁暗帧：尺寸与常态完全一致、整图透明。到点提醒时主进程在 tray.png ↔ tray-blink.png 之间来回切，
# 切到这一帧那一格就空掉、再切回来 —— 整颗图标一明一灭地闪，而不是挂个小红点在那里闪
$trayBlinkOff = New-Object System.Drawing.Bitmap(32, 32, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$trayBlinkOffGraphics = [System.Drawing.Graphics]::FromImage($trayBlinkOff)
$trayBlinkOffGraphics.Clear([System.Drawing.Color]::Transparent)
$trayBlinkOffGraphics.Dispose()
Save-Png $trayBlinkOff (Join-Path $assetsDir 'tray-blink.png')
$trayBlinkOff.Dispose()

# 面板页头的小 logo：只有铃铛本身（透明底），放进 src/ 随 asar 打包，渲染层用 <img> 直接引用
$markSize = 96
$mark = New-Object System.Drawing.Bitmap(
  $markSize, $markSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
)
$markGraphics = [System.Drawing.Graphics]::FromImage($mark)
$markGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$markGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$markGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$markGraphics.Clear([System.Drawing.Color]::Transparent)
Draw-Bell $markGraphics ($markSize / 2) ($markSize / 2) ($markSize * 0.9) ($markSize * 0.9)
$markGraphics.Dispose()
Save-Png $mark (Join-Path $rendererDir 'logo.png')
$mark.Dispose()

# 多尺寸 ICO（PNG 压缩，Windows Vista+ 支持）
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$payloads = New-Object System.Collections.ArrayList

foreach ($size in $sizes) {
  $bitmap = New-BellIcon $size
  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  [void]$payloads.Add($stream.ToArray())
  $stream.Dispose()
  $bitmap.Dispose()
}

$icoPath = Join-Path $buildDir 'icon.ico'
$fileStream = [System.IO.File]::Create($icoPath)
$writer = New-Object System.IO.BinaryWriter($fileStream)

$writer.Write([UInt16]0)                    # reserved
$writer.Write([UInt16]1)                    # type = icon
$writer.Write([UInt16]$sizes.Count)         # image count

$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $size = $sizes[$i]
  $data = $payloads[$i]
  $dimension = if ($size -ge 256) { 0 } else { $size }
  $writer.Write([Byte]$dimension)           # width
  $writer.Write([Byte]$dimension)           # height
  $writer.Write([Byte]0)                    # palette
  $writer.Write([Byte]0)                    # reserved
  $writer.Write([UInt16]1)                  # color planes
  $writer.Write([UInt16]32)                 # bits per pixel
  $writer.Write([UInt32]$data.Length)       # payload size
  $writer.Write([UInt32]$offset)            # payload offset
  $offset += $data.Length
}

foreach ($data in $payloads) {
  $writer.Write($data)
}

$writer.Flush()
$writer.Close()
$fileStream.Close()

$bell.Dispose()

Write-Host '已生成：assets/icon.png, assets/tray.png, assets/tray-blink.png, src/renderer/logo.png, build/icon.ico（透明底铃铛，图源 assets/logo.png）'
