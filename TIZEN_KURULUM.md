# NovaTV — Samsung QE55S90DAEXTK (Tizen 8.0) Kurulum Rehberi

Bu proje iki modda çalışacak şekilde tasarlanmıştır:
1. **PC Tarayıcı Test Modu:** `hls.js` + `mpegts.js` + yerel CORS proxy ile Windows bilgisayarında anında arayüz, kanal, film, dizi ve altyazı testi.
2. **Samsung Tizen TV Modu (QE55S90DAEXTK):** Doğrudan Samsung donanım hızlandırmalı **AVPlay (`webapis.avplay`)** motoru — 4K HDR10+, `.ts` (düşük gecikme), MKV/AC3, çoklu ses (dublaj) ve gelişmiş OLED altyazı desteği.

---

## 1. Bilgisayarda Test Etme (Şimdi)

1. Kendi IPTV bilgilerini kalıcı eklemek istersen `src/config/accounts.local.ts` dosyasındaki `DEFAULT_M3U_URL` satırına gerçek `username` ve `password` değerlerini yaz (veya uygulama içindeki **Hesaplar & Ayarlar** menüsünden M3U linkini doğrudan yapıştır).
2. Projeyi başlat:
   ```powershell
   npm run dev
   ```
3. Tarayıcıdan `http://localhost:5173` adresini aç.

### PC Klavye / TV Kumanda Kısayolları
| Tuş (PC) | Samsung TV Kumandası | İşlev |
|---|---|---|
| Ok Tuşları | Yön Tuşları (D-Pad) | Netflix tarzı gezinme / Videoda ±15sn sarma |
| `Enter` | `OK` | Seç / Oynat / OSD Göster |
| `ESC` / `Backspace` | `Geri (Return)` | Çekmeceyi kapat / Geri dön |
| `Space` | `Play / Pause` | Duraklat / Devam Et |
| `A` | **Kırmızı Tuş** | **Ses / Dublaj** menüsü |
| `S` | **Yeşil Tuş** | **Altyazı & Görünüm** menüsü |
| `R` | **Mavi Tuş** | Görüntü oranı (Orijinal / Kırp / Tam Ekran) |
| `PageUp` / `PageDown` | `CH +` / `CH -` | Canlı TV hızlı kanal değiştirme |
| `I` | `Info` | Çözünürlük, bitrate ve motor bilgisi |

---

## 2. Samsung QE55S90DAEXTK Televizyonuna Yükleme (Sideload)

TV'nde **Developer Mode** zaten açık olduğu için kurulum çok hızlı olacak:

### Adım A — Tizen Studio ve TV Uzantılarını Kur (Tek Seferlik)
1. [Samsung Tizen Studio (with CLI)](https://developer.tizen.org/development/tizen-studio/download) indirip kur.
2. **Package Manager** uygulamasını aç:
   - **Main SDK** sekmesinden `TV Extensions-8.0` (veya en güncel `TV Extensions`) paketini kur.
   - **Extension SDK** sekmesinden `Samsung Certificate Extension` paketini kur.

### Adım B — TV'deki Host PC IP Ayarını Kontrol Et
1. Windows bilgisayarının yerel IP adresini öğren (`ipconfig` -> IPv4 Adresi, örn: `192.168.1.42`).
2. TV'de **Apps** ekranına girip kumandadan `12345` tuşla -> **Developer Mode: ON** ve **Host PC IP** kısmına bilgisayarının IP'sini yaz -> TV'yi kumandanın güç tuşuna uzun basarak yeniden başlat.
3. TV'nin kendi IP adresini öğren (**Ayarlar > Bağlantı > Ağ > Ağ Durumu > IP Ayarları**, örn: `192.168.1.85`).

### Adım C — Samsung Developer Sertifikası Oluştur (Tek Seferlik)
1. Tizen Studio içindeki **Device Manager**'ı aç -> **Remote Device Manager** (`+`) ile TV'nin IP adresini (`192.168.1.85`) bağla. (Bağlandığında TV'nin **DUID** kodu otomatik okunur.)
2. **Certificate Manager**'ı aç -> `+` ile yeni profil oluştur:
   - Tür: **Samsung**
   - Cihaz: **TV**
   - Profil adı: `SamsungTV`
   - Samsung hesabınla giriş yap (Author Certificate)
   - Distributor Certificate oluştururken bağlı olan QE55S90D TV'nin DUID'si otomatik eklenir (Privilege Level: **Public**).

### Adım D — Tek Komutla Paketle ve TV'ye Yükle
PowerShell'de proje klasöründen şu komutu çalıştır:

```powershell
.\tizen\build-tizen.ps1 -CertificateProfile "SamsungTV" -TvIp "192.168.1.85"
```

İşlem bitince TV'nde **Apps** bölümünde **NovaTV** ikonu görünecek! İstediğin zaman Ana Ekrana sabitleyebilirsin.
