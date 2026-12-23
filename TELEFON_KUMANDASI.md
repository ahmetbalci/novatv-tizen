# NovaTV Telefon Kumandası

Android telefonu, aynı Wi-Fi ağındaki NovaTV için kumandaya çevirir. Arama telefon klavyesiyle yazılır, seçilen içerik TV'de açılır.

![Arama, kumanda ve dublaj seçimi ekranları](docs/telefon-kumandasi.png)

*Ekranlar PC'de, örnek içeriklerle çekildi.*

## Neler yapabilir

- **Arama:** Tümü, Film, Dizi veya Canlı TV içinde arar. Sonuçlar telefonda ve TV'de birlikte görünür. TV'de bir şey oynuyorsa arama onu bölmez.
- **Açma:** Film ve kanal dokununca başlar. Dizide önce sezon ve bölüm seçilir. Yarım kalan içerik kaldığı yerden devam eder.
- **Oynatma:** Duraklatma, 10 ve 30 saniye sarma, çubuktan konum seçme, sonraki bölüm, dublaj ve altyazı seçimi.
- **Canlı TV:** Önceki ve sonraki kanal.
- **TV menüleri:** Yön tuşları, Tamam ve Geri.

## Kurulum

Gerekenler: Android 8 veya üzeri bir telefon ve NovaTV'nin bu sürümü kurulu bir TV ([TV kurulumu](TIZEN_KURULUM.md)).

1. APK'yı aşağıdaki gibi derle, telefona gönder ve kur. Android, bilinmeyen kaynaktan kurulum için izin ister.
2. Telefonda **NovaTV Kumanda**'yı aç.
3. TV'de **Hesaplar & Ayarlar > Telefon Kumandası**'nı **Açık** yap.
4. TV'de görünen 6 haneli kodu telefona gir. Kod yalnızca ilk seferde sorulur.

### Telefon bulunamazsa

- Telefon ve TV aynı ağda olmalı. Misafir ağları cihazları birbirinden ayırabilir.
- Telefonda yazan adresi TV'de aynı bölümdeki kutuya gir.
- Uygulama telefonda açık olmalı.

## APK'yı derleme

JDK 17 ile Android SDK'nın `platforms/android-36` ve `build-tools/36.0.0` paketleri yeterlidir, Gradle ve dış kütüphane gerekmez. Betik araçları `%USERPROFILE%\android-tools` altında, `jdk` ve `sdk` klasörlerinde arar. Başka bir yer için `-Tools` kullan.

```powershell
powershell -ExecutionPolicy Bypass -File android\build-apk.ps1
```

Sonuç: `android\build\NovaTV-Kumanda.apk`

İlk derlemede `android-tools\novatv-remote.keystore` imza anahtarı oluşur. Bu dosyayı sakla: başka bir anahtarla imzalanan sürüm, telefondaki eskisi kaldırılmadan kurulamaz.

## Nasıl çalışır

TV uygulaması dışarıdan bağlantı kabul edemediği için telefon 8975 numaralı portta bekler, TV ona bağlanır. TV önce bildiği adresi dener, bulamazsa kendi ev ağını tarar. Kumanda kapalıyken hiç arama yapmaz.

- Kod yalnızca TV'de ayarlar ekranı açıkken geçerlidir, 5 yanlış denemede değişir.
- Eşleşmemiş telefonun komutları yok sayılır.
- Bağlantı **şifresizdir**, yalnızca güvendiğin ev ağında kullan.
- IPTV kullanıcı adı, şifresi ve yayın adresleri telefona gönderilmez. İçerik adları ve resim adresleri gönderilir.

| Yer | İçerik |
|---|---|
| `android/src/assets/` | Telefon ekranı |
| `android/src/local/` | Android uygulaması ve sunucu |
| `android/dev/DevServer.java` | Telefon ekranını PC tarayıcısında çalıştırır |
| `src/remote/` | TV tarafındaki bağlantı ve mesaj biçimi |
| `src/components/RemotePanel.tsx` | TV'deki ayar ve kod ekranı |

## Bu sürümdeki diğer değişiklikler

- Kopan canlı yayın kendiliğinden yeniden bağlanır.
- Yüklenemeyen listeler ekranda belirtilir ve yeniden denenebilir.
- Oynatıcıdaki kanal listesi izlenen kanalın üzerinde açılır, 100 kanal sınırı yoktur.
- Afiş ve logolar açılmazsa yeniden denenir, olmazsa içerik adı gösterilir.
- PC'de `.ts` canlı kanallar açılır, film dosyalarındaki dublaj ve altyazılar FFmpeg ile seçilebilir.
- M3U listelerinde dizi bölümleri, sonraki bölüm kartı ve Türkçe karakter duyarsız arama eklendi.
- TV'de ana ekranda Geri tuşu çıkış onayı sorar.

## Test durumu

Eşleştirme, arama, dizi ve kanal açma, sarma, dublaj, altyazı, yön tuşları ve yeniden bağlanma PC'de denendi. Bunun için telefon ekranı ve sunucusu PC'de çalıştırılıp TV uygulamasının tarayıcı sürümüne bağlandı.

Henüz denenmeyenler:

- Gerçek Android telefon
- Gerçek Samsung TV, özellikle TV'nin telefona bağlanması ve ağ taraması
- Kumandadan film oynatma (örnek filmin sunucusu yanıt vermedi)
- Gerçek bir IPTV hesabı
