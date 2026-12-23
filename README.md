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

`android/` klasöründeki uygulama aynı Wi-Fi ağındaki TV'yi yönetir: telefon klavyesiyle arama, film/dizi/kanal başlatma, sarma, dublaj, altyazı ve yön tuşları.

1. APK'yı telefona kur ve aç.
2. TV'de **Hesaplar & Ayarlar > Telefon Kumandası**'nı **Açık** yap.
3. TV'de görünen 6 haneli kodu telefona gir. Kod yalnızca ilk seferde sorulur.

TV uygulamaları dışarıdan bağlantı kabul edemediği için telefon 8975 numaralı portta bekler, TV ona bağlanır. Bağlantı şifresizdir, yalnızca güvendiğin ev ağında kullan. IPTV hesap bilgileri telefona gönderilmez.

APK'yı derlemek için JDK 17 ile Android SDK `platforms/android-36` ve `build-tools/36.0.0` yeterlidir (varsayılan yer: `%USERPROFILE%\android-tools`):

```powershell
powershell -ExecutionPolicy Bypass -File android\build-apk.ps1
```

`android-tools\novatv-remote.keystore` dosyasını sakla: kaybolursa yeni sürümü kurmak için eskisini kaldırmak gerekir.

Mesaj biçimi `src/remote/protocol.ts` dosyasındadır. `android/dev/DevServer.java` telefon ekranını PC tarayıcısında çalıştırır.

## Samsung TV'ye (.wgt) Yükleme

Detaylı kurulum adımları için [TIZEN_KURULUM.md](./TIZEN_KURULUM.md) dosyasına bakabilirsin.
