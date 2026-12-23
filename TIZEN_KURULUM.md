# NovaTV — Samsung QE55S90DAEXTK (Tizen 8.0) Kurulum ve Otomatik OTA Rehberi

NovaTV artık **GitHub OTA (Over-The-Air) Otomatik Güncelleme** destekler:
- Televizyona `.wgt` paketini **sadece 1 kez** kurarsın.
- Ondan sonra GitHub `main` dalına her push yapıldığında **GitHub Actions** 30 saniyede otomatik yayınlar (`https://ahmetbalci.github.io/novatv-tizen/`).
- TV'deki NovaTV her açılışta (veya **Hesaplar & Ayarlar → Uygulamayı Güncelle** butonuna basınca) en güncel sürümü otomatik yükler; internet/GitHub erişilemezse içindeki yerel yedekle açılır.

---

## 1. GitHub Pages'i Aç (Tek Seferlik — 10 Saniye)
1. https://github.com/ahmetbalci/novatv-tizen/settings/pages adresini aç.
2. **Build and deployment → Source** seçeneğini **GitHub Actions** yap.
3. Bundan sonra her push'ta `https://ahmetbalci.github.io/novatv-tizen/ota-manifest.json` otomatik güncellenir.

---

## 2. Şifreni GitHub'a Sızdırmadan TV'ye Gömme (İsteğe Bağlı)
- Proje içinde `tizen/local-account.txt` adında bir dosya oluştur ve içine sadece gerçek M3U linkini yaz:
  ```text
  https://vip.realxiptv.xyz:8080/get.php?username=KULLANICI&password=SIFRE&type=m3u_plus&output=ts
  ```
- Bu dosya `.gitignore` içindedir, GitHub'a **asla gönderilmez** ve gelecekteki tüm OTA güncellemelerinde TV'de korunur.

---

## 3. Samsung QE55S90DAEXTK Televizyonuna Tek Seferlik Kurulum

1. **Tizen Studio** (Windows 64-bit) kur: https://developer.tizen.org/development/tizen-studio/download
2. **Package Manager** içinde kur:
   - **Main SDK** → `TV Extensions-8.0` (veya en güncel TV Extensions)
   - **Extension SDK** → `Samsung Certificate Extension`
3. **TV & PC Eşleştirme:**
   - PC'de `ipconfig` → IPv4 adresini al (ör. `192.168.1.35`).
   - TV'de **Apps** → `12345` → **Developer Mode: ON**, **Host PC IP** = PC IP → TV'yi güç tuşuna **5 saniye basılı tutarak** yeniden başlat.
   - TV'nin IP adresini not al (**Ayarlar → Bağlantı → Ağ → Ağ Durumu → IP Ayarları**, ör. `192.168.1.85`).
4. **Samsung Sertifikası (Tek Seferlik):**
   - Tizen Studio → **Tools → Device Manager → Remote Device Manager (`+`)** → TV IP (`192.168.1.85`, port `26101`) ekle → **Connection: ON**.
   - **Tools → Certificate Manager → `+` → Samsung → TV** → Profil adı: **`SamsungTV`** → Samsung hesabınla giriş yap → Author + Distributor (**Public**, DUID otomatik gelir) oluştur.
5. **TV'ye Yükle (Son Kez!):**
   ```powershell
   .\tizen\build-tizen.ps1 -CertificateProfile "SamsungTV" -TvIp "192.168.1.85"
   ```

Kurulum tamam! Bir daha TV'ye `.wgt` yüklemene gerek kalmayacak — GitHub'a attığımız her yenilik televizyonuna otomatik gelecek.
