param(
  [string]$CertificateProfile = "SamsungTV",
  [string]$TvIp = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $ProjectRoot "dist"
$TizenOut = Join-Path $ProjectRoot "dist-tizen"

Write-Host "[1/4] Web/Tizen derlemesi yapiliyor..." -ForegroundColor Cyan
Push-Location $ProjectRoot
npm run build:tizen
Pop-Location

Write-Host "[2/4] Tizen paket klasoru hazirlaniyor ($TizenOut)..." -ForegroundColor Cyan
if (Test-Path $TizenOut) {
  Remove-Item -Recurse -Force $TizenOut
}
New-Item -ItemType Directory -Path $TizenOut | Out-Null
Copy-Item -Recurse -Force "$DistDir\*" $TizenOut
Copy-Item -Force (Join-Path $PSScriptRoot "config.xml") (Join-Path $TizenOut "config.xml")

# Generate a clean 512x512 PNG icon using .NET System.Drawing if icon.png does not exist yet
$IconPng = Join-Path $TizenOut "icon.png"
if (-not (Test-Path $IconPng)) {
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap 512, 512
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::FromArgb(14, 14, 22))
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(229, 9, 20))
  $font = New-Object System.Drawing.Font("Segoe UI", 260, [System.Drawing.FontStyle]::Bold)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = [System.Drawing.StringAlignment]::Center
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $g.DrawString("N", $font, $brush, (New-Object System.Drawing.RectangleF(0, 10, 512, 512)), $sf)
  $bmp.Save($IconPng, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
}

$tizenCmd = Get-Command tizen -ErrorAction SilentlyContinue
if (-not $tizenCmd) {
  Write-Host "`n[BILGI] 'tizen' CLI PATH icinde bulunamadi." -ForegroundColor Yellow
  Write-Host "Hazir paket klasoru olusturuldu: $TizenOut" -ForegroundColor Green
  Write-Host "Tizen Studio'yu kurduktan sonra bu klasoru imzalayip TV'ye yukleyebilirsin (detaylar: TIZEN_KURULUM.md)." -ForegroundColor Gray
  exit 0
}

Write-Host "[3/4] .wgt paketi imzalaniyor (Sertifika Profili: $CertificateProfile)..." -ForegroundColor Cyan
Push-Location $TizenOut
tizen package -t wgt -s $CertificateProfile -- .
Pop-Location

$wgtFile = Get-ChildItem -Path $TizenOut -Filter "*.wgt" | Select-Object -First 1
if (-not $wgtFile) {
  throw ".wgt paketi olusturulamadi."
}
Write-Host "Olusturulan paket: $($wgtFile.FullName)" -ForegroundColor Green

if ($TvIp -ne "") {
  Write-Host "[4/4] Samsung TV'ye baglaniliyor ($TvIp) ve yukleniyor..." -ForegroundColor Cyan
  sdb connect "$TvIp`:26101"
  $devices = sdb devices
  Write-Host $devices
  tizen install -n $wgtFile.Name -- $TizenOut
  Write-Host "Kurulum tamamlandi! TV'de Apps > En Sonda NovaTV uygulamasini gorebilirsin." -ForegroundColor Green
} else {
  Write-Host "[4/4] TV IP belirtilmedi. Direkt yuklemek icin:" -ForegroundColor Yellow
  Write-Host "  .\tizen\build-tizen.ps1 -CertificateProfile `"$CertificateProfile`" -TvIp `"192.168.1.XXX`"" -ForegroundColor White
}
