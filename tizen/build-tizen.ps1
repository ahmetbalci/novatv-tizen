param(
  [string]$CertificateProfile = "SamsungTV",
  [string]$TvIp = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $ProjectRoot "dist"
$TizenOut = Join-Path $ProjectRoot "dist-tizen"

function Resolve-ToolPath {
  param(
    [string]$CommandName,
    [string[]]$CandidatePaths
  )
  $found = Get-Command $CommandName -ErrorAction SilentlyContinue
  if ($found) { return $found.Source }
  foreach ($p in $CandidatePaths) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}

$TizenBin = Resolve-ToolPath -CommandName "tizen" -CandidatePaths @(
  "C:\tizen-studio\tools\ide\bin\tizen.bat",
  "$env:USERPROFILE\tizen-studio\tools\ide\bin\tizen.bat",
  "D:\tizen-studio\tools\ide\bin\tizen.bat"
)

$SdbBin = Resolve-ToolPath -CommandName "sdb" -CandidatePaths @(
  "C:\tizen-studio\tools\sdb.exe",
  "$env:USERPROFILE\tizen-studio\tools\sdb.exe",
  "D:\tizen-studio\tools\sdb.exe"
)

Write-Host "[1/4] Web/Tizen derlemesi yapiliyor..." -ForegroundColor Cyan
Push-Location $ProjectRoot
npm run build:tizen
if ($LASTEXITCODE -ne 0) {
  Pop-Location
  throw "npm run build:tizen basarisiz oldu."
}
Pop-Location

Write-Host "[2/4] Tizen paket klasoru hazirlaniyor ($TizenOut)..." -ForegroundColor Cyan
if (Test-Path $TizenOut) {
  Remove-Item -Recurse -Force $TizenOut
}
New-Item -ItemType Directory -Path $TizenOut | Out-Null
Copy-Item -Recurse -Force "$DistDir\*" $TizenOut
Copy-Item -Force (Join-Path $PSScriptRoot "config.xml") (Join-Path $TizenOut "config.xml")

# Generate a clean 512x512 PNG icon using .NET System.Drawing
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

if (-not $TizenBin) {
  Write-Host "`n[BILGI] Tizen Studio bulunamadi (C:\tizen-studio kontrol edildi)." -ForegroundColor Yellow
  Write-Host "Hazir paket klasoru olusturuldu: $TizenOut" -ForegroundColor Green
  Write-Host "Tizen Studio'yu kurup SamsungTV sertifikasini olusturduktan sonra bu betigi tekrar calistir." -ForegroundColor Gray
  exit 0
}

Write-Host "[3/4] .wgt paketi imzalaniyor (Sertifika Profili: $CertificateProfile)..." -ForegroundColor Cyan
Write-Host "Kullanilan Tizen CLI: $TizenBin" -ForegroundColor DarkGray
Push-Location $TizenOut
& $TizenBin package -t wgt -s $CertificateProfile -- .
if ($LASTEXITCODE -ne 0) {
  Pop-Location
  throw "Paket imzalama basarisiz oldu. Certificate Manager'daki profil adinin '$CertificateProfile' oldugundan emin ol."
}
Pop-Location

$wgtFile = Get-ChildItem -Path $TizenOut -Filter "*.wgt" | Select-Object -First 1
if (-not $wgtFile) {
  throw ".wgt paketi olusturulamadi."
}
Write-Host "Olusturulan paket: $($wgtFile.FullName)" -ForegroundColor Green

if ($TvIp -ne "") {
  if (-not $SdbBin) {
    throw "sdb.exe bulunamadi. Tizen Studio kurulumunu kontrol et."
  }
  Write-Host "[4/4] Samsung TV'ye baglaniliyor ($TvIp) ve yukleniyor..." -ForegroundColor Cyan
  & $SdbBin connect "$TvIp`:26101"
  $devicesOut = & $SdbBin devices
  Write-Host ($devicesOut -join "`n")

  $targetName = $null
  foreach ($line in $devicesOut) {
    if ($line -match [regex]::Escape($TvIp) -and $line -match "\s+device\s+(\S+)") {
      $targetName = $Matches[1]
      break
    }
  }

  if ($targetName) {
    & $TizenBin install -n $wgtFile.Name -t $targetName -- $TizenOut
  } else {
    & $TizenBin install -n $wgtFile.Name -- $TizenOut
  }

  if ($LASTEXITCODE -ne 0) {
    throw "TV'ye yukleme basarisiz oldu. TV'de Developer Mode Host PC IP ayarini ve yeniden baslatmayi kontrol et."
  }
  Write-Host "`nKURULUM TAMAMLANDI! TV'de Apps > Ayarlar veya en sonda NovaTV uygulamasini gorebilirsin." -ForegroundColor Green
} else {
  Write-Host "`n[4/4] Paket hazir! TV'ye direkt yuklemek icin IP adresini ekleyerek calistir:" -ForegroundColor Yellow
  Write-Host "  .\tizen\build-tizen.ps1 -CertificateProfile `"$CertificateProfile`" -TvIp `"192.168.1.XXX`"" -ForegroundColor White
}
