# NovaTV — Samsung Tizen OLED IPTV Player

Netflix tarzı arayüze sahip, **Samsung Tizen 8.0+ (QE55S90DAEXTK OLED)** için geliştirilmiş modern IPTV oynatıcı.

## Özellikler

- **Samsung AVPlay Donanım Motoru (`webapis.avplay`):** TV'de 4K HDR, düşük gecikmeli `.ts` / `.m3u8` / `.mkv`, donanım hızlandırmalı ses/dublaj (`AUDIO`) ve altyazı (`TEXT`) geçişi.
- **PC Tarayıcı Test Modu:** Geliştirme sırasında yerleşik Vite CORS proxy + `hls.js` + `mpegts.js` + HTML5 hibrit oynatıcı.
- **Xtream Codes API + M3U Plus Desteği:** M3U linkinden (`get.php?username=...&password=...`) bilgileri otomatik ayrıştırır; Canlı TV, Film, Dizi (sezon/bölüm), afiş ve EPG verilerini hızlıca yükler.
- **Netflix Tarzı OLED Arayüz & D-Pad Kontrolü:** Hero banner, **Kaldığın Yerden Devam Et**, **Favorilerim**, **İzleme Geçmişi**, Evrensel Arama ve Samsung TV kumanda kısayolları.
- **Gelişmiş Altyazı Stili:** 4K OLED uyumlu boyut, renk, arka plan opaklığı ve senkron (±250ms) ayarı.

## Hızlı Başlangıç (PC Test)

```powershell
npm install
npm run dev
```

Tarayıcıdan `http://localhost:5173` adresini aç.

Film ve dizi dosyalarındaki sesleri ve altyazıları bilgisayarda seçebilmek için FFmpeg gerekir (TV için gerekmez):

```powershell
winget install --id Gyan.FFmpeg -e
```

## Telefon Kumandası (Android)

Aynı Wi-Fi ağındaki TV'yi telefondan yönetir: arama, film/dizi/kanal başlatma, sarma, dublaj ve altyazı. Kurulum, derleme ve test durumu için [TELEFON_KUMANDASI.md](./TELEFON_KUMANDASI.md) dosyasına bak.

## Samsung TV'ye (.wgt) Yükleme

Detaylı kurulum adımları için [TIZEN_KURULUM.md](./TIZEN_KURULUM.md) dosyasına bakabilirsin.
