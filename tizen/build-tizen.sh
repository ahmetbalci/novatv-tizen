#!/usr/bin/env bash
# =============================================================================
# NovaTV Samsung Tizen TV Kurulum Betigi (macOS / Linux)
# Node.js ve Xcode CLT kurulu OLMAYAN bir MacBook'ta bile calisir:
# - Node.js + node_modules varsa yerelden derler,
# - Yoksa en guncel OTA paketini dogrudan ahmetbalci.github.io/novatv-download'dan indirir,
# - Tizen Studio ile imzalayip (.wgt) TV'ye tek komutla yukler!
#
# Kullanim:
#   chmod +x tizen/build-tizen.sh
#   ./tizen/build-tizen.sh "SamsungTV" "192.168.1.85"
# =============================================================================
set -euo pipefail

PROFILE="${1:-SamsungTV}"
TV_IP="${2:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$PROJECT_ROOT/dist"
TIZEN_OUT="$PROJECT_ROOT/dist-tizen"
OTA_BASE="https://ahmetbalci.github.io/novatv-download"

resolve_tool() {
  local name="$1"
  shift
  if command -v "$name" >/dev/null 2>&1; then
    command -v "$name"
    return 0
  fi
  for candidate in "$@"; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

TIZEN_BIN="$(resolve_tool tizen \
  "$HOME/tizen-studio/tools/ide/bin/tizen" \
  "/Applications/tizen-studio/tools/ide/bin/tizen" \
  "/opt/tizen-studio/tools/ide/bin/tizen" || true)"

SDB_BIN="$(resolve_tool sdb \
  "$HOME/tizen-studio/tools/sdb" \
  "/Applications/tizen-studio/tools/sdb" \
  "/opt/tizen-studio/tools/sdb" || true)"

rm -rf "$TIZEN_OUT"
mkdir -p "$TIZEN_OUT/assets"

if command -v npm >/dev/null 2>&1 && [ -d "$PROJECT_ROOT/node_modules" ]; then
  echo "[1/4] Yerel Node.js ile derleniyor..."
  (cd "$PROJECT_ROOT" && npm run build:tizen)
  cp -R "$DIST_DIR"/* "$TIZEN_OUT/"
  MANIFEST_FILE="$DIST_DIR/ota-manifest.json"
else
  echo "[1/4] Node.js gerekmeden GitHub OTA'dan en guncel paket indiriliyor..."
  MANIFEST_FILE="$TIZEN_OUT/ota-manifest.json"
  curl -fsSL "$OTA_BASE/ota-manifest.json?t=$(date +%s)" -o "$MANIFEST_FILE"
  JS_REL="$(perl -ne 'print $1 if /"js"\s*:\s*"([^"]+)"/' "$MANIFEST_FILE")"
  CSS_REL="$(perl -ne 'print $1 if /"css"\s*:\s*"([^"]+)"/' "$MANIFEST_FILE")"
  if [ -z "$JS_REL" ]; then
    echo "[HATA] ota-manifest.json icinden JS dosyasi okunamadi." >&2
    exit 1
  fi
  echo "  + Indiriliyor: $JS_REL"
  curl -fsSL "$OTA_BASE/$JS_REL" -o "$TIZEN_OUT/$JS_REL"
  if [ -n "$CSS_REL" ]; then
    echo "  + Indiriliyor: $CSS_REL"
    curl -fsSL "$OTA_BASE/$CSS_REL" -o "$TIZEN_OUT/$CSS_REL"
  fi
fi

echo "[2/4] Tizen OTA paket klasoru hazirlaniyor ($TIZEN_OUT)..."
cp "$SCRIPT_DIR/config.xml" "$TIZEN_OUT/config.xml"
cp "$SCRIPT_DIR/icon.png" "$TIZEN_OUT/icon.png"

LOCAL_ACCOUNT_FILE="$SCRIPT_DIR/local-account.txt"
perl -e '
  use strict; use warnings;
  my ($loader_p, $manifest_p, $acc_p, $out_p) = @ARGV;
  local $/;
  open my $fl, "<:raw", $loader_p or die $!; my $html = <$fl>; close $fl;
  open my $fm, "<:raw", $manifest_p or die $!; my $man = <$fm>; close $fm;
  $man =~ s/^\s+|\s+$//g;
  my $m3u = "";
  if (-f $acc_p) {
    open my $fa, "<:raw", $acc_p or die $!; $m3u = <$fa>; close $fa;
    $m3u =~ s/^\s+|\s+$//g;
    print "  + Yerel IPTV hesabi tizen/local-account.txt dosyasindan gomuldu.\n" if length($m3u);
  }
  $m3u =~ s/\\/\\\\/g;
  $m3u =~ s/"/\\"/g;
  $m3u =~ s/\r|\n//g;
  my $m3u_json = "\"" . $m3u . "\"";
  $html =~ s/__LOCAL_MANIFEST_JSON__/$man/g;
  $html =~ s/__LOCAL_M3U_JSON__/$m3u_json/g;
  open my $fo, ">:raw", $out_p or die $!; print $fo $html; close $fo;
' "$SCRIPT_DIR/ota-loader.html" "$MANIFEST_FILE" "$LOCAL_ACCOUNT_FILE" "$TIZEN_OUT/index.html"

if [ -z "$TIZEN_BIN" ]; then
  echo ""
  echo "[UYARI] Tizen Studio CLI bulunamadi (~/tizen-studio kontrol edildi)."
  echo "Hazir paket klasoru olusturuldu: $TIZEN_OUT"
  echo "Tizen Studio'yu kurup '\''$PROFILE'\'' sertifikasini olusturduktan sonra bu komutu tekrar calistir."
  exit 0
fi

echo "[3/4] .wgt paketi imzalaniyor (Sertifika Profili: $PROFILE)..."
(cd "$TIZEN_OUT" && "$TIZEN_BIN" package -t wgt -s "$PROFILE" -- .)

WGT_PATH="$(find "$TIZEN_OUT" -maxdepth 1 -name '*.wgt' | head -n 1)"
if [ -z "$WGT_PATH" ]; then
  echo "[HATA] .wgt paketi olusturulamadi." >&2
  exit 1
fi
WGT_NAME="$(basename "$WGT_PATH")"
echo "  + Olusturulan paket: $WGT_PATH"

if [ -n "$TV_IP" ]; then
  if [ -z "$SDB_BIN" ]; then
    echo "[HATA] sdb bulunamadi. Tizen Studio kurulumunu kontrol et." >&2
    exit 1
  fi
  echo "[4/4] Samsung TV'\''ye baglaniliyor ($TV_IP:26101) ve yukleniyor..."
  "$SDB_BIN" connect "$TV_IP:26101" || true
  DEVICES_OUT="$("$SDB_BIN" devices)"
  echo "$DEVICES_OUT"

  TARGET="$(echo "$DEVICES_OUT" | awk -v ip="$TV_IP" '$0 ~ ip && $2 == "device" { print $3; exit }')"
  if [ -n "$TARGET" ]; then
    "$TIZEN_BIN" install -n "$WGT_NAME" -t "$TARGET" -- "$TIZEN_OUT"
  else
    "$TIZEN_BIN" install -n "$WGT_NAME" -- "$TIZEN_OUT"
  fi
  echo ""
  echo "KURULUM TAMAMLANDI! TV'\''de Apps menusunde NovaTV'\''yi gorebilirsin."
else
  echo ""
  echo "[4/4] Paket hazir! TV'\''ye yuklemek icin IP adresini ekleyerek calistir:"
  echo "  ./tizen/build-tizen.sh \"$PROFILE\" \"192.168.1.XXX\""
fi
