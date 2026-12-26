using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;
using NovaTVKurulum.Services;

namespace NovaTVKurulum;

public partial class MainWindow : Window
{
    private const string ApkDownloadUrl = "https://ahmetbalci.github.io/novatv-download/NovaTV-Kumanda.apk";

    private readonly SdbClient _sdb = new();
    private readonly SamsungCertService _certService = new();
    private readonly WgtPackagerAndSigner _packager = new();

    private int _currentStep = 1;
    private PreflightReport? _preflight;
    private TvDeviceInfo? _connectedTv;
    private CancellationTokenSource? _workCts;
    private bool _isBusy;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += async (_, _) =>
        {
            ShowStep(1);
            await RunPreflightChecksAsync();
        };
    }

    private void Log(string msg)
    {
        Dispatcher.Invoke(() =>
        {
            var ts = DateTime.Now.ToString("HH:mm:ss");
            TxtLog.AppendText($"[{ts}] {msg}{Environment.NewLine}");
            TxtLog.ScrollToEnd();
        });
    }

    private static SolidColorBrush BrushFrom(string hex) =>
        (SolidColorBrush)new BrushConverter().ConvertFromString(hex)!;

    // =========================================================================
    // WIZARD NAVIGATION
    // =========================================================================

    private void ShowStep(int step)
    {
        _currentStep = step;
        TxtStepCounter.Text = $"Adım {step} / 5";

        PanelStep1.Visibility = step == 1 ? Visibility.Visible : Visibility.Collapsed;
        PanelStep2.Visibility = step == 2 ? Visibility.Visible : Visibility.Collapsed;
        PanelStep3.Visibility = step == 3 ? Visibility.Visible : Visibility.Collapsed;
        PanelStep4.Visibility = step == 4 ? Visibility.Visible : Visibility.Collapsed;
        PanelStep5.Visibility = step == 5 ? Visibility.Visible : Visibility.Collapsed;

        // Update stepper pills
        UpdateNavPill(NavStep1, NavTxt1, 1, "1. Hazırlık");
        UpdateNavPill(NavStep2, NavTxt2, 2, "2. TV Ayarı");
        UpdateNavPill(NavStep3, NavTxt3, 3, "3. TV Bul");
        UpdateNavPill(NavStep4, NavTxt4, 4, "4. Onay");
        UpdateNavPill(NavStep5, NavTxt5, 5, "5. Kurulum");

        BtnAnotherTv.Visibility = Visibility.Collapsed;
        BtnCancelWork.Visibility = Visibility.Collapsed;

        switch (step)
        {
            case 1:
                BtnBack.Visibility = Visibility.Collapsed;
                BtnNext.Visibility = Visibility.Visible;
                BtnNext.Content = "Başlayalım →";
                BtnNext.IsEnabled = !_isBusy;
                break;

            case 2:
                BtnBack.Visibility = Visibility.Visible;
                BtnNext.Visibility = Visibility.Visible;
                BtnNext.Content = "Yaptım, TV'mi Bul →";
                BtnNext.IsEnabled = true;
                TxtGuidePcIp.Text = _preflight?.Network.PrimaryIp ?? NetworkDiagnostics.GetLocalNetworkInfo().PrimaryIp;
                break;

            case 3:
                BtnBack.Visibility = Visibility.Visible;
                BtnNext.Visibility = Visibility.Visible;
                BtnNext.Content = "Devam Et →";
                BtnNext.IsEnabled = _connectedTv != null;
                break;

            case 4:
                BtnBack.Visibility = Visibility.Visible;
                BtnNext.Visibility = Visibility.Visible;
                BtnNext.Content = "🚀 Televizyona Kur";
                BtnNext.IsEnabled = _connectedTv != null;
                RefreshStep4AuthCard();
                break;

            case 5:
                BtnBack.Visibility = Visibility.Collapsed;
                BtnNext.Visibility = Visibility.Collapsed;
                break;
        }
    }

    private void UpdateNavPill(Border border, TextBlock text, int stepNum, string label)
    {
        if (stepNum < _currentStep)
        {
            border.Background = BrushFrom("#0F2418");
            border.BorderBrush = BrushFrom("#22C55E");
            text.Foreground = BrushFrom("#86EFAC");
            text.FontWeight = FontWeights.SemiBold;
            text.Text = "✓ " + label;
        }
        else if (stepNum == _currentStep)
        {
            border.Background = BrushFrom("#2A1218");
            border.BorderBrush = BrushFrom("#E50914");
            text.Foreground = Brushes.White;
            text.FontWeight = FontWeights.Bold;
            text.Text = label;
        }
        else
        {
            border.Background = BrushFrom("#12141D");
            border.BorderBrush = BrushFrom("#262A3D");
            text.Foreground = BrushFrom("#9AA3B8");
            text.FontWeight = FontWeights.Normal;
            text.Text = label;
        }
    }

    private void BtnBack_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        if (_currentStep > 1)
            ShowStep(_currentStep - 1);
    }

    private async void BtnNext_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;

        switch (_currentStep)
        {
            case 1:
                if (_preflight != null && !_preflight.GitHubOtaOk)
                {
                    var res = MessageBox.Show(
                        "İnternet / GitHub bağlantısında sorun görünüyor. Yine de devam etmek ister misiniz?",
                        "Bağlantı Uyarısı",
                        MessageBoxButton.YesNo,
                        MessageBoxImage.Warning);
                    if (res != MessageBoxResult.Yes) return;
                }
                ShowStep(2);
                break;

            case 2:
                ShowStep(3);
                if (_connectedTv == null)
                    await RunAutoScanAsync();
                break;

            case 3:
                if (_connectedTv == null)
                {
                    MessageBox.Show("Lütfen önce televizyonunuzla bağlantı kurun.", "TV Bağlı Değil", MessageBoxButton.OK, MessageBoxImage.Information);
                    return;
                }
                ShowStep(4);
                break;

            case 4:
                ShowStep(5);
                await RunFullInstallAsync();
                break;

            case 5:
                Close();
                break;
        }
    }

    // =========================================================================
    // STEP 1: PREFLIGHT CHECKS
    // =========================================================================

    private async Task RunPreflightChecksAsync()
    {
        IconCheckNet.Text = "⏳";
        IconCheckOta.Text = "⏳";
        IconCheckSamsung.Text = "⏳";
        Log("Hazırlık denetimleri başlatılıyor...");

        try
        {
            _preflight = await NetworkDiagnostics.RunPreflightAsync();

            // 1. Network check
            bool netOk = !string.IsNullOrWhiteSpace(_preflight.Network.PrimaryIp) &&
                         _preflight.Network.PrimaryIp != "Bulunamadı";
            IconCheckNet.Text = netOk ? "✅" : "⚠️";
            TxtCheckNetIp.Text = _preflight.Network.PrimaryIp;
            TxtCheckNet.Text = netOk
                ? $"Bağlı ({_preflight.Network.AdapterName}) — Televizyonunuzun da aynı Wi-Fi'de olduğundan emin olun."
                : "Yerel ağ IP adresi bulunamadı! Wi-Fi bağlantınızı kontrol edin.";

            // 2. GitHub OTA check
            if (_preflight.GitHubOtaOk)
            {
                IconCheckOta.Text = "✅";
                TxtCheckOta.Text = $"Hazır! En güncel NovaTV sürümü ({_preflight.LatestOtaCommit}) otomatik indirilecek.";
                Log($"GitHub OTA hazır → {_preflight.LatestOtaCommit}");
            }
            else
            {
                IconCheckOta.Text = "❌";
                TxtCheckOta.Text = $"İnternet veya GitHub erişimi yok ({_preflight.GitHubError}). İnternetinizi/VPN'inizi kontrol edin.";
                Log($"[HATA] GitHub OTA: {_preflight.GitHubError}");
            }

            // 3. Samsung CA + Existing cert check
            using var existing = _certService.TryLoadExistingCerts();
            if (existing != null)
            {
                IconCheckSamsung.Text = "✅";
                TxtCheckSamsung.Text = $"Hazır! Bu bilgisayarda kayıtlı Samsung onayı var ({existing.AuthorizedDuids.Count} TV kayıtlı). Yeni TV'ler de otomatik eklenir.";
            }
            else if (_preflight.SamsungCaReachable)
            {
                IconCheckSamsung.Text = "✅";
                TxtCheckSamsung.Text = "Erişilebilir! Kurulum sırasında Samsung hesabınızla 1 kerelik onay alınacak.";
            }
            else
            {
                IconCheckSamsung.Text = "⚠️";
                TxtCheckSamsung.Text = "Samsung onay sunucusuna şu an ulaşılamıyor (kurumsal ağ/VPN engeli olabilir). Ev interneti veya telefon paylaşımı önerilir.";
                Log($"[UYARI] Samsung CA: {_preflight.SamsungCaNote}");
            }
        }
        catch (Exception ex)
        {
            Log("[HATA] Ön denetim hatası: " + ex.Message);
        }
    }

    private async void RefreshPreflight_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        await RunPreflightChecksAsync();
    }

    private void CopyPcIp_Click(object sender, RoutedEventArgs e)
    {
        var ip = _preflight?.Network.PrimaryIp ?? "";
        if (!string.IsNullOrWhiteSpace(ip) && ip != "Bulunamadı")
        {
            Clipboard.SetText(ip);
            Log($"Bilgisayar IP'si kopyalandı: {ip}");
        }
    }

    // =========================================================================
    // STEP 3: AUTO DISCOVER & INSPECT TV
    // =========================================================================

    private async void ScanTvs_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        await RunAutoScanAsync();
    }

    private async Task RunAutoScanAsync()
    {
        _isBusy = true;
        _workCts = new CancellationTokenSource();
        BtnRescan.IsEnabled = false;
        BtnManualConnect.IsEnabled = false;
        BtnNext.IsEnabled = false;
        TxtConnectError.Visibility = Visibility.Collapsed;
        CardTvConnected.Visibility = Visibility.Collapsed;
        PanelDiscoveredList.Visibility = Visibility.Collapsed;
        WrapDiscoveredTvs.Children.Clear();

        TxtScanTitle.Text = "🔍 Wi-Fi ağındaki Samsung televizyonunuz aranıyor...";
        TxtScanSub.Text = "Lütfen birkaç saniye bekleyin...";

        try
        {
            var netInfo = _preflight?.Network ?? NetworkDiagnostics.GetLocalNetworkInfo();
            var progress = new Progress<string>(s => Log(s));
            var ips = await NetworkDiagnostics.ScanForSamsungTvsAsync(netInfo, progress, _workCts.Token);

            if (ips.Count == 0)
            {
                TxtScanTitle.Text = "⚠️ Ağda açık Samsung TV bulunamadı";
                TxtScanSub.Text = "TV'nin 5 saniye güç tuşuyla yeniden başlatıldığından emin olun veya aşağıya TV'nin IP adresini yazıp bağlanın.";
                Log("Otomatik taramada Port 26101 açık cihaz bulunamadı.");
            }
            else
            {
                TxtScanTitle.Text = $"✅ {ips.Count} adet Samsung TV bulundu!";
                TxtScanSub.Text = "TV bilgileri okunuyor...";
                Log($"Bulunan TV IP'leri: {string.Join(", ", ips)}");

                PanelDiscoveredList.Visibility = Visibility.Visible;
                foreach (var ip in ips)
                {
                    var chip = new Button
                    {
                        Content = $"📺 {ip}",
                        Style = (Style)FindResource("SecondaryButton"),
                        Margin = new Thickness(0, 0, 8, 6),
                        Tag = ip
                    };
                    chip.Click += async (s, _) =>
                    {
                        if (_isBusy) return;
                        var chosenIp = (string)((Button)s).Tag;
                        TxtManualTvIp.Text = chosenIp;
                        await ConnectAndVerifyTvAsync(chosenIp);
                    };
                    WrapDiscoveredTvs.Children.Add(chip);
                }

                TxtManualTvIp.Text = ips[0];
                _isBusy = false; // allow ConnectAndVerifyTvAsync to run cleanly
                await ConnectAndVerifyTvAsync(ips[0]);
                return;
            }
        }
        catch (OperationCanceledException)
        {
            TxtScanTitle.Text = "Tarama iptal edildi.";
        }
        catch (Exception ex)
        {
            TxtScanTitle.Text = "Tarama sırasında hata oluştu.";
            TxtScanSub.Text = ex.Message;
            Log("[HATA] Ağ tarama: " + ex.Message);
        }
        finally
        {
            _isBusy = false;
            BtnRescan.IsEnabled = true;
            BtnManualConnect.IsEnabled = true;
            BtnNext.IsEnabled = _connectedTv != null;
        }
    }

    private async void ManualConnect_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        var ip = TxtManualTvIp.Text.Trim();
        if (string.IsNullOrWhiteSpace(ip))
        {
            TxtConnectError.Text = "Lütfen TV'nin IP adresini yazın (örnek: 192.168.1.32).";
            TxtConnectError.Visibility = Visibility.Visible;
            return;
        }
        await ConnectAndVerifyTvAsync(ip);
    }

    private async Task ConnectAndVerifyTvAsync(string ip)
    {
        _isBusy = true;
        _workCts = new CancellationTokenSource();
        BtnRescan.IsEnabled = false;
        BtnManualConnect.IsEnabled = false;
        BtnNext.IsEnabled = false;
        TxtConnectError.Visibility = Visibility.Collapsed;
        CardTvConnected.Visibility = Visibility.Collapsed;
        _connectedTv = null;

        TxtScanTitle.Text = $"🔌 Televizyona bağlanılıyor ({ip})...";
        TxtScanSub.Text = "Model ve cihaz bilgileri okunuyor...";

        try
        {
            Log($"TV bağlantısı deneniyor: {ip}:26101");
            var tv = await _sdb.InspectTvAsync(ip, 26101, _workCts.Token);
            if (string.IsNullOrWhiteSpace(tv.Duid))
                throw new InvalidOperationException("TV'ye ulaşıldı ama cihaz kimliği (DUID) alınamadı. TV'de Developer Mode'un açık olduğundan emin olun.");

            _connectedTv = tv;
            string model = string.IsNullOrWhiteSpace(tv.ModelName) ? "Samsung Smart TV" : tv.ModelName;
            string tizen = string.IsNullOrWhiteSpace(tv.PlatformVersion) ? "Tizen TV" : $"Tizen {tv.PlatformVersion} (Tam Uyumlu)";

            TxtConnectedModel.Text = model;
            TxtConnectedIp.Text = $"{tv.Ip}:{tv.Port}";
            TxtConnectedTizen.Text = tizen;
            TxtConnectedDuid.Text = tv.Duid;
            CardTvConnected.Visibility = Visibility.Visible;

            TxtScanTitle.Text = $"✅ Bağlı: {model}";
            TxtScanSub.Text = "Harika! Şimdi alttaki 'Devam Et →' butonuna basabilirsiniz.";
            Log($"TV doğrulandı: {model} | {tizen} | DUID={tv.Duid}");
        }
        catch (Exception ex)
        {
            TxtScanTitle.Text = "❌ Televizyona bağlanılamadı";
            TxtScanSub.Text = "Aşağıdaki kontrol maddelerine göz atıp tekrar deneyin.";
            TxtConnectError.Text =
                "Bağlantı kurulamadı. Lütfen şu 3 noktayı kontrol edin:\n" +
                $"• TV'de Host PC IP alanına tam olarak {_preflight?.Network.PrimaryIp ?? "bu PC'nin IP'si"} yazdınız mı?\n" +
                "• TV kumandasının Güç tuşuna 5 saniye basılı tutup TV'yi sıfırdan yeniden başlattınız mı?\n" +
                "• Bilgisayarınız ve TV'niz kesinlikle aynı Wi-Fi ağına mı bağlı?\n\n" +
                $"Teknik Detay: {ex.Message}";
            TxtConnectError.Visibility = Visibility.Visible;
            Log("[HATA] TV bağlantı: " + ex.Message);
        }
        finally
        {
            _isBusy = false;
            BtnRescan.IsEnabled = true;
            BtnManualConnect.IsEnabled = true;
            BtnNext.IsEnabled = _connectedTv != null;
        }
    }

    // =========================================================================
    // STEP 4: SAMSUNG APPROVAL INFO & OPTIONAL IMPORT
    // =========================================================================

    private void RefreshStep4AuthCard()
    {
        if (_connectedTv == null) return;
        using var existing = _certService.TryLoadExistingCerts();
        if (existing != null && existing.AuthorizesDuid(_connectedTv.Duid))
        {
            CardAuthExplain.Background = BrushFrom("#0D2216");
            CardAuthExplain.BorderBrush = BrushFrom("#22C55E");
            TxtAuthTitle.Foreground = BrushFrom("#4ADE80");
            TxtAuthTitle.Text = "✅ Harika! Bu Televizyon Zaten Onaylı";
            TxtAuthBody.Text =
                $"Bu bilgisayardaki Samsung güvenlik onayınız {_connectedTv.ModelName} ({_connectedTv.Duid}) televizyonu için zaten geçerli.\n" +
                "Samsung girişi yapmanıza bile gerek kalmadan doğrudan kuruluma geçebilirsiniz!";
        }
        else
        {
            CardAuthExplain.Background = BrushFrom("#13192B");
            CardAuthExplain.BorderBrush = BrushFrom("#3B82F6");
            TxtAuthTitle.Foreground = BrushFrom("#93C5FD");
            TxtAuthTitle.Text = "🔐 Samsung Hesabınızla 1 Kerelik Güvenlik Onayı";
            TxtAuthBody.Text =
                "Samsung televizyonlar güvenlik gereği yalnızca kendi Samsung hesabınızla onayladığınız uygulamaların kurulmasına izin verir.\n\n" +
                "• Aşağıdaki 'Televizyona Kur' butonuna bastığınızda tarayıcınızda Samsung'un kendi resmi giriş sayfası açılacak.\n" +
                "• Samsung hesabınızla giriş yaptığınız anda bu pencere otomatik olarak devam edip NovaTV'yi kuracak.\n" +
                "• Şifreniz doğrudan Samsung'a girilir; bu program şifrenizi kesinlikle görmez veya kaydetmez.";
        }
    }

    private void ImportCerts_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;

        var authorDlg = new OpenFileDialog
        {
            Title = "1/2 — Samsung author.p12 dosyasını seçin",
            Filter = "PKCS#12 Sertifika (*.p12)|*.p12|Tüm Dosyalar (*.*)|*.*"
        };
        if (authorDlg.ShowDialog() != true) return;

        var distDlg = new OpenFileDialog
        {
            Title = "2/2 — Samsung distributor.p12 dosyasını seçin",
            Filter = "PKCS#12 Sertifika (*.p12)|*.p12|Tüm Dosyalar (*.*)|*.*",
            InitialDirectory = System.IO.Path.GetDirectoryName(authorDlg.FileName)
        };
        if (distDlg.ShowDialog() != true) return;

        var pwd = PromptPassword("Sertifika Parolası", "author.p12 ve distributor.p12 dosyalarının parolasını girin:");
        if (pwd == null) return;

        try
        {
            using var imported = _certService.ImportExistingP12(authorDlg.FileName, distDlg.FileName, pwd);
            Log($"Sertifika içe aktarıldı! Yetkili TV sayısı: {imported.AuthorizedDuids.Count}");
            RefreshStep4AuthCard();
            MessageBox.Show($"Sertifika başarıyla yüklendi ({imported.AuthorizedDuids.Count} TV kayıtlı).", "Başarılı", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex)
        {
            Log("[HATA] Sertifika içe aktarma: " + ex.Message);
            MessageBox.Show("Sertifika yüklenemedi:\n" + ex.Message, "Hata", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static string? PromptPassword(string title, string message)
    {
        var win = new Window
        {
            Title = title,
            Width = 380,
            Height = 175,
            WindowStartupLocation = WindowStartupLocation.CenterOwner,
            ResizeMode = ResizeMode.NoResize,
            Background = BrushFrom("#12141D"),
            Foreground = Brushes.White
        };

        var sp = new StackPanel { Margin = new Thickness(16) };
        sp.Children.Add(new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10) });
        var pb = new PasswordBox { Padding = new Thickness(6), Background = BrushFrom("#1A1D2B"), Foreground = Brushes.White };
        sp.Children.Add(pb);

        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 14, 0, 0) };
        var ok = new Button { Content = "Tamam", Width = 84, Padding = new Thickness(6), Margin = new Thickness(0, 0, 8, 0), IsDefault = true };
        var cancel = new Button { Content = "İptal", Width = 84, Padding = new Thickness(6), IsCancel = true };
        ok.Click += (_, _) => { win.DialogResult = true; win.Close(); };
        btns.Children.Add(ok);
        btns.Children.Add(cancel);
        sp.Children.Add(btns);

        win.Content = sp;
        return win.ShowDialog() == true ? pb.Password : null;
    }

    // =========================================================================
    // STEP 5: FULL AUTOMATIC INSTALLATION
    // =========================================================================

    private void SetLiveStep(int step, string state, string text)
    {
        Dispatcher.Invoke(() =>
        {
            var tb = step switch
            {
                1 => LiveStep1,
                2 => LiveStep2,
                3 => LiveStep3,
                4 => LiveStep4,
                _ => LiveStep5
            };

            tb.Text = state switch
            {
                "active" => $"⏳  {step}. {text}",
                "done" => $"✅  {step}. {text}",
                "error" => $"❌  {step}. {text}",
                _ => $"○  {step}. {text}"
            };

            tb.Foreground = state switch
            {
                "active" => Brushes.White,
                "done" => BrushFrom("#4ADE80"),
                "error" => BrushFrom("#FCA5A5"),
                _ => BrushFrom("#9AA3B8")
            };
            tb.FontWeight = state == "active" ? FontWeights.Bold : FontWeights.Normal;
        });
    }

    private async Task RunFullInstallAsync()
    {
        if (_connectedTv == null) return;

        _isBusy = true;
        _workCts = new CancellationTokenSource();
        var ct = _workCts.Token;

        string? optionalM3u = string.IsNullOrWhiteSpace(TxtOptionalM3u.Text) ? null : TxtOptionalM3u.Text.Trim();
        bool autoLaunch = ChkAutoLaunch.IsChecked == true;
        bool forceNewCert = ChkForceNewCert.IsChecked == true;

        CardSuccess.Visibility = Visibility.Collapsed;
        CardError.Visibility = Visibility.Collapsed;
        BannerWaitSamsung.Visibility = Visibility.Collapsed;
        BtnCancelWork.Visibility = Visibility.Visible;
        BtnAnotherTv.Visibility = Visibility.Collapsed;
        BtnNext.Visibility = Visibility.Collapsed;

        TxtInstallHeading.Text = "NovaTV Televizyonunuza Kuruluyor...";
        TxtInstallSub.Text = "Lütfen televizyonunuzu kapatmayın, tüm adımlar otomatik ilerliyor:";
        ProgressInstall.Value = 5;

        SetLiveStep(1, "pending", "Televizyon bağlantısı doğrulanıyor");
        SetLiveStep(2, "pending", "Samsung güvenlik onayı alınıyor");
        SetLiveStep(3, "pending", "En güncel NovaTV indiriliyor");
        SetLiveStep(4, "pending", "Televizyonunuza özel kurulum paketi hazırlanıyor");
        SetLiveStep(5, "pending", "NovaTV televizyona yükleniyor ve açılıyor");

        int activeIdx = 1;
        try
        {
            // 1. Re-verify TV right before install
            activeIdx = 1;
            SetLiveStep(1, "active", "Televizyon bağlantısı doğrulanıyor...");
            var tv = await _sdb.InspectTvAsync(_connectedTv.Ip, _connectedTv.Port, ct);
            _connectedTv = tv;
            Log($"TV Doğrulandı → Model: {tv.ModelName}, Tizen: {tv.PlatformVersion}, DUID: {tv.Duid}, Yol: {tv.SdkToolPath}");
            SetLiveStep(1, "done", $"Televizyon doğrulandı ({tv.ModelName})");
            ProgressInstall.Value = 20;

            // 2. Samsung Cert (shows clear browser banner if login is triggered)
            activeIdx = 2;
            SetLiveStep(2, "active", "Samsung güvenlik onayı kontrol ediliyor...");
            using var certs = await _certService.EnsureCertForDuidAsync(tv.Duid, forceNewCert, msg =>
            {
                Log(msg);
                if (msg.Contains("tarayıcı", StringComparison.OrdinalIgnoreCase))
                {
                    Dispatcher.Invoke(() => BannerWaitSamsung.Visibility = Visibility.Visible);
                }
                else if (msg.Contains("girişi başarılı", StringComparison.OrdinalIgnoreCase))
                {
                    Dispatcher.Invoke(() => BannerWaitSamsung.Visibility = Visibility.Collapsed);
                }
            }, ct, requireDeviceProfile: tv.RequiresDeviceProfile);
            BannerWaitSamsung.Visibility = Visibility.Collapsed;
            SetLiveStep(2, "done", "Samsung güvenlik onayı hazır");
            ProgressInstall.Value = 45;

            // 3 & 4. Download latest NovaTV from GitHub & sign .wgt (SHA-512 default like TizenWgtSigner, auto-fallback to SHA-256 on 118)
            activeIdx = 3;
            SetLiveStep(3, "active", "En güncel NovaTV indiriliyor...");
            var pkgResult = await _packager.DownloadAndSignWgtAsync(certs, optionalM3u, msg =>
            {
                Log(msg);
                if (msg.Contains("imzaları oluşturuluyor", StringComparison.OrdinalIgnoreCase))
                {
                    activeIdx = 4;
                    SetLiveStep(3, "done", "En güncel NovaTV indirildi");
                    SetLiveStep(4, "active", "Televizyonunuza özel kurulum paketi imzalanıyor...");
                    Dispatcher.Invoke(() => ProgressInstall.Value = 62);
                }
            }, ct, useSha256: false);
            SetLiveStep(3, "done", $"En güncel NovaTV indirildi (Sürüm {pkgResult.Commit})");
            SetLiveStep(4, "done", "Televizyonunuza özel kurulum paketi hazırlandı");
            ProgressInstall.Value = 72;

            // 5. Permit install (device-profile.xml for Tizen <= 4.0) + Push & Install on TV
            activeIdx = 5;
            if (tv.RequiresDeviceProfile && certs.HasDeviceProfile)
            {
                SetLiveStep(5, "active", "TV kurulum izni (device-profile.xml) aktarılıyor...");
                await _sdb.PushDeviceProfileAsync(tv, certs.DeviceProfileXmlPath!, Log, ct);
            }

            SetLiveStep(5, "active", "NovaTV televizyona yükleniyor...");
            var installProgress = new Progress<int>(pct =>
            {
                ProgressInstall.Value = 72 + (pct * 0.28);
            });

            try
            {
                await _sdb.InstallWgtAsync(tv, pkgResult.WgtPath, pkgResult.AppId, Log, installProgress, ct);
            }
            catch (Exception installEx) when (installEx.Message.Contains("118") && !ct.IsCancellationRequested)
            {
                string nextAlg = pkgResult.UsedSha256 ? "SHA-512" : "SHA-256";
                Log($"! İlk kurulum Kod 118 döndürdü. Eski paket temizlenip {nextAlg} imza ile otomatik tekrar deneniyor...");
                SetLiveStep(5, "active", $"Uyumluluk modu ({nextAlg}) ile tekrar yükleniyor...");
                await _sdb.UninstallAppAsync(tv, pkgResult.AppId, Log, ct);
                pkgResult = _packager.ResignExistingWgt(pkgResult, certs, !pkgResult.UsedSha256, Log);
                await _sdb.InstallWgtAsync(tv, pkgResult.WgtPath, pkgResult.AppId, Log, installProgress, ct);
            }

            if (autoLaunch)
            {
                SetLiveStep(5, "active", "NovaTV televizyonunuzda açılıyor...");
                await _sdb.LaunchAppAsync(tv, pkgResult.AppId, Log, ct);
            }

            SetLiveStep(5, "done", "NovaTV televizyonunuza kuruldu ve açıldı!");
            ProgressInstall.Value = 100;

            TxtInstallHeading.Text = "Kurulum Tamamlandı!";
            TxtInstallSub.Text = "Keyifli seyirler dileriz.";
            TxtSuccessSummary.Text =
                $"Hedef TV: {tv.ModelName} ({tv.Ip})  •  Kurulan Sürüm: {pkgResult.Commit}";
            CardSuccess.Visibility = Visibility.Visible;

            BtnCancelWork.Visibility = Visibility.Collapsed;
            BtnAnotherTv.Visibility = Visibility.Visible;
            BtnNext.Visibility = Visibility.Visible;
            BtnNext.Content = "Kapat";
            BtnNext.IsEnabled = true;

            Log($"=== KURULUM BAŞARILI: {tv.ModelName} ({pkgResult.Commit}) ===");
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            BannerWaitSamsung.Visibility = Visibility.Collapsed;
            SetLiveStep(activeIdx, "error", "İşlem kullanıcı tarafından iptal edildi");
            ShowFriendlyError("Kurulum iptal edildi. İstediğiniz zaman tekrar deneyebilirsiniz.");
        }
        catch (Exception ex)
        {
            BannerWaitSamsung.Visibility = Visibility.Collapsed;
            SetLiveStep(activeIdx, "error", "Bu adımda bir sorun oluştu");
            Log($"[HATA - Adım {activeIdx}] {ex}");
            ShowFriendlyError(FormatFriendlyError(activeIdx, ex));
        }
        finally
        {
            _isBusy = false;
            BtnCancelWork.Visibility = Visibility.Collapsed;
        }
    }

    private void ShowFriendlyError(string friendlyText)
    {
        TxtInstallHeading.Text = "Kurulum Tamamlanamadı";
        TxtInstallSub.Text = "Endişelenmeyin, aşağıdaki öneriyi kontrol edip tek tıkla tekrar deneyebilirsiniz:";
        TxtErrorFriendly.Text = friendlyText;
        CardError.Visibility = Visibility.Visible;
        ExpTechLog.IsExpanded = true;
    }

    private string FormatFriendlyError(int step, Exception ex)
    {
        var msg = ex.Message;
        if (step == 1 || msg.Contains("bağlanılamadı", StringComparison.OrdinalIgnoreCase))
            return "Televizyonla bağlantı koptu veya yanıt vermedi.\n\n" +
                   "• TV'nin açık olduğundan ve 5 saniye güç tuşuyla yeniden başlatıldığından emin olun.\n" +
                   "• 'TV Ayarlarına Dön' diyerek IP bilgisini tekrar kontrol edebilirsiniz.";

        if (step == 2)
            return "Samsung hesap onayı tamamlanamadı.\n\n" +
                   "• Tarayıcıda Samsung hesabınızla giriş işlemini tamamladığınızdan emin olun.\n" +
                   "• Şirket interneti veya VPN kullanıyorsanız ev Wi-Fi'sine geçip 'Tekrar Dene'ye basın.\n\n" +
                   $"Detay: {msg}";

        if (step == 3 || ex is TaskCanceledException || ex is TimeoutException)
            return "NovaTV uygulama dosyaları indirilirken bağlantı zaman aşımına uğradı.\n\n" +
                   "• İnternet bağlantınızı (veya VPN/güvenlik duvarını) kontrol edip 'Tekrar Dene'ye basın.\n" +
                   "• Sorun sürerse alttaki 'Teknik Günlük' bölümünü açıp hata detayını paylaşabilirsiniz.\n\n" +
                   $"Detay: {msg}";

        if (msg.Contains("118"))
        {
            var tvInfo = _connectedTv != null
                ? $"TV: {_connectedTv.ModelName} (Tizen {_connectedTv.PlatformVersion}, DUID: {_connectedTv.Duid})"
                : "";
            var rawLine = msg.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)
                .FirstOrDefault(l => l.Contains("118") && (l.Contains("val[") || l.Contains("error") || l.Contains("failed"))) ?? "";
            return "Televizyon güvenlik sertifikasını kabul etmedi (Kod 118).\n" +
                   "• TV'de Ayarlar → Genel → Sistem Yöneticisi → Saat bölümünden tarih/saatin BUGÜN ve 'Otomatik' olduğunu doğrulayın.\n" +
                   "• Ardından 'TV Ayarlarına Dön' → Adım 4 → Gelişmiş Seçenekler → 'Sertifikayı sıfırdan oluştur' kutusunu işaretleyip tekrar deneyin.\n" +
                   (string.IsNullOrEmpty(tvInfo) ? "" : $"\n{tvInfo}") +
                   (string.IsNullOrEmpty(rawLine) ? "" : $"\nTV Yanıtı: {rawLine.Trim()}");
        }

        return $"Beklenmeyen bir hata oluştu:\n{msg}";
    }

    private void CancelInstall_Click(object sender, RoutedEventArgs e)
    {
        _workCts?.Cancel();
    }

    private async void RetryInstall_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        await RunFullInstallAsync();
    }

    private void GoToStep2_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        ShowStep(2);
    }

    private void InstallAnotherTv_Click(object sender, RoutedEventArgs e)
    {
        if (_isBusy) return;
        _connectedTv = null;
        TxtOptionalM3u.Text = "";
        ShowStep(2);
    }

    private void CopyApkLink_Click(object sender, RoutedEventArgs e)
    {
        Clipboard.SetText(ApkDownloadUrl);
        MessageBox.Show("Android Kumanda indirme linki panoya kopyalandı!\nWhatsApp veya Telegram ile telefonunuza gönderebilirsiniz:\n\n" + ApkDownloadUrl,
            "Link Kopyalandı", MessageBoxButton.OK, MessageBoxImage.Information);
    }

    private void OpenApkLink_Click(object sender, RoutedEventArgs e)
    {
        Process.Start(new ProcessStartInfo(ApkDownloadUrl) { UseShellExecute = true });
    }

    private void CopyLog_Click(object sender, RoutedEventArgs e)
    {
        if (!string.IsNullOrWhiteSpace(TxtLog.Text))
            Clipboard.SetText(TxtLog.Text);
    }
}
