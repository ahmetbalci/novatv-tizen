# Kumanda APK'sini yalnizca JDK ve Android SDK araclariyla derler (Gradle ve dis kutuphane gerekmez).
# Imza anahtari ilk derlemede olusur. Ayni anahtar kalirsa yeni surum eskisinin uzerine kurulur.
param(
  [string]$Tools = "$env:USERPROFILE\android-tools",
  [string]$Keystore = "$env:USERPROFILE\android-tools\novatv-remote.keystore"
)
$ErrorActionPreference = 'Stop'
$jdk = (Get-ChildItem "$Tools\jdk" -Directory | Select-Object -First 1).FullName
$bt = "$Tools\sdk\build-tools\36.0.0"
$android = "$Tools\sdk\platforms\android-36\android.jar"
$src = "$PSScriptRoot\src"
$out = "$PSScriptRoot\build"
$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$env:PATH"

function Invoke-Tool([string]$Exe, [string[]]$Arguments) {
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $Exe -Leaf) basarisiz oldu ($LASTEXITCODE)" }
}

if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory "$out\classes", "$out\dex" | Out-Null

Invoke-Tool "$bt\aapt2.exe" @('compile', '--dir', "$src\res", '-o', "$out\res.zip")
Invoke-Tool "$bt\aapt2.exe" @('link', '-I', $android, '--manifest', "$src\AndroidManifest.xml",
  '-A', "$src\assets", '-o', "$out\base.apk", "$out\res.zip")

$java = (Get-ChildItem "$src\local" -Recurse -Filter *.java).FullName
Invoke-Tool "$jdk\bin\javac.exe" (@('-encoding', 'UTF-8', '-source', '8', '-target', '8', '-Xlint:-options',
  '-bootclasspath', $android, '-classpath', "$bt\core-lambda-stubs.jar", '-d', "$out\classes") + $java)
$classes = (Get-ChildItem "$out\classes" -Recurse -Filter *.class).FullName
Invoke-Tool "$bt\d8.bat" (@('--release', '--min-api', '26', '--lib', $android, '--output', "$out\dex") + $classes)

Push-Location "$out\dex"
try { Invoke-Tool "$bt\aapt.exe" @('add', "$out\base.apk", 'classes.dex') } finally { Pop-Location }
Invoke-Tool "$bt\zipalign.exe" @('-f', '4', "$out\base.apk", "$out\aligned.apk")

if (-not (Test-Path $Keystore)) {
  Invoke-Tool "$jdk\bin\keytool.exe" @('-genkeypair', '-keystore', $Keystore, '-storepass', 'android',
    '-keypass', 'android', '-alias', 'novatv', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-dname', 'CN=NovaTV Kumanda')
}
Invoke-Tool "$bt\apksigner.bat" @('sign', '--ks', $Keystore, '--ks-pass', 'pass:android',
  '--out', "$out\NovaTV-Kumanda.apk", "$out\aligned.apk")
Invoke-Tool "$bt\apksigner.bat" @('verify', "$out\NovaTV-Kumanda.apk")
Write-Host "APK hazir: $out\NovaTV-Kumanda.apk"
