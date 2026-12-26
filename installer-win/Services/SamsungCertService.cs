using System.Diagnostics;
using System.Formats.Asn1;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace NovaTVKurulum.Services;

public sealed class CertStoreMeta
{
    public string SamsungEmail { get; set; } = "";
    public string UserId { get; set; } = "";
    public List<string> AuthorizedDuids { get; set; } = new();
    public DateTime UpdatedAtUtc { get; set; }
    public string Password { get; set; } = "novatv-samsung-2026";
}

public sealed class LoadedSamsungCerts : IDisposable
{
    public required X509Certificate2 AuthorCert { get; init; }
    public required X509Certificate2 AuthorCaCert { get; init; }
    public required X509Certificate2 DistributorCert { get; init; }
    public required X509Certificate2 DistributorCaCert { get; init; }
    public required List<string> AuthorizedDuids { get; init; }
    public string SamsungEmail { get; init; } = "";
    public string? DeviceProfileXmlPath { get; init; }

    public bool HasDeviceProfile =>
        !string.IsNullOrWhiteSpace(DeviceProfileXmlPath) && File.Exists(DeviceProfileXmlPath);

    public bool AuthorizesDuid(string duid)
    {
        if (string.IsNullOrWhiteSpace(duid)) return false;
        return AuthorizedDuids.Any(d => d.Equals(duid.Trim(), StringComparison.OrdinalIgnoreCase));
    }

    public void Dispose()
    {
        AuthorCert.Dispose();
        AuthorCaCert.Dispose();
        DistributorCert.Dispose();
        DistributorCaCert.Dispose();
    }
}

/// <summary>
/// Pure C# Samsung Tizen TV Certificate Manager:
/// - Official Samsung Account OAuth2 login (localhost:4794)
/// - RSA-2048 + SHA512withRSA CSR generation (with exact URN:tizen:deviceid= SAN URIs)
/// - Official Samsung SVDCA v3 Author & Distributor certificate issuance
/// - Zero Tizen Studio, zero Java, zero Admin rights!
/// </summary>
public sealed class SamsungCertService
{
    private const string OAuthLoginUrl =
        "https://account.samsung.com/mobile/account/check.do?serviceID=v285zxnl3h&actionID=StartOAuth2&accessToken=Y&redirect_uri=http://localhost:4794/signin/callback";
    private const string AuthorApiUrl = "https://svdca.samsungqbe.com/apis/v3/authors";
    private const string DistributorV1ApiUrl = "https://svdca.samsungqbe.com/apis/v1/distributors";
    private const string DistributorApiUrl = "https://svdca.samsungqbe.com/apis/v3/distributors";
    private const string DefaultP12Password = "novatv-samsung-2026";

    public string CertDirectory { get; }
    private string AuthorP12Path => Path.Combine(CertDirectory, "author.p12");
    private string DistributorP12Path => Path.Combine(CertDirectory, "distributor.p12");
    private string DeviceProfilePath => Path.Combine(CertDirectory, "device-profile.xml");
    private string MetaPath => Path.Combine(CertDirectory, "cert-meta.json");

    private static readonly HttpClient Http = new()
    {
        Timeout = TimeSpan.FromSeconds(30)
    };

    public SamsungCertService()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        CertDirectory = Path.Combine(localAppData, "NovaTVKurulum", "certs");
        Directory.CreateDirectory(CertDirectory);
    }

    public CertStoreMeta LoadMeta()
    {
        try
        {
            if (File.Exists(MetaPath))
            {
                var json = File.ReadAllText(MetaPath, Encoding.UTF8);
                return JsonSerializer.Deserialize<CertStoreMeta>(json) ?? new CertStoreMeta();
            }
        }
        catch { }
        return new CertStoreMeta();
    }

    private void SaveMeta(CertStoreMeta meta)
    {
        var json = JsonSerializer.Serialize(meta, new JsonSerializerOptions { WriteIndented = true });
        File.WriteAllText(MetaPath, json, Encoding.UTF8);
    }

    public LoadedSamsungCerts? TryLoadExistingCerts()
    {
        if (!File.Exists(AuthorP12Path) || !File.Exists(DistributorP12Path))
            return null;

        try
        {
            var meta = LoadMeta();
            var pwd = string.IsNullOrEmpty(meta.Password) ? DefaultP12Password : meta.Password;

            var authorCol = new X509Certificate2Collection();
            authorCol.Import(AuthorP12Path, pwd, X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet);
            var authorLeaf = authorCol.FirstOrDefault(c => c.HasPrivateKey);

            var distCol = new X509Certificate2Collection();
            distCol.Import(DistributorP12Path, pwd, X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet);
            var distLeaf = distCol.FirstOrDefault(c => c.HasPrivateKey);

            if (authorLeaf == null || distLeaf == null)
                return null;

            if (authorLeaf.NotAfter < DateTime.UtcNow.AddDays(1) || distLeaf.NotAfter < DateTime.UtcNow.AddDays(1))
                return null;

            var authorCa = LoadEmbeddedCert("vd_tizen_dev_author_ca.cer");
            var distCa = LoadEmbeddedCert("vd_tizen_dev_public2.crt");

            // Trust ONLY the actual X.509 SAN DUIDs embedded in distributor.p12 (never blindly trust cert-meta.json)
            var duids = ExtractDuidsFromCert(distLeaf);

            return new LoadedSamsungCerts
            {
                AuthorCert = authorLeaf,
                AuthorCaCert = authorCa,
                DistributorCert = distLeaf,
                DistributorCaCert = distCa,
                AuthorizedDuids = duids,
                SamsungEmail = meta.SamsungEmail,
                DeviceProfileXmlPath = File.Exists(DeviceProfilePath) ? DeviceProfilePath : null
            };
        }
        catch
        {
            return null;
        }
    }

    public LoadedSamsungCerts ImportExistingP12(string sourceAuthorP12, string sourceDistributorP12, string password)
    {
        var authorCol = new X509Certificate2Collection();
        authorCol.Import(sourceAuthorP12, password, X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet);
        var authorLeaf = authorCol.FirstOrDefault(c => c.HasPrivateKey)
            ?? throw new InvalidOperationException("Seçilen author.p12 dosyasında özel anahtar (private key) bulunamadı.");

        var distCol = new X509Certificate2Collection();
        distCol.Import(sourceDistributorP12, password, X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet);
        var distLeaf = distCol.FirstOrDefault(c => c.HasPrivateKey)
            ?? throw new InvalidOperationException("Seçilen distributor.p12 dosyasında özel anahtar bulunamadı.");

        File.Copy(sourceAuthorP12, AuthorP12Path, overwrite: true);
        File.Copy(sourceDistributorP12, DistributorP12Path, overwrite: true);

        var duids = ExtractDuidsFromCert(distLeaf);
        var meta = new CertStoreMeta
        {
            Password = password,
            AuthorizedDuids = duids,
            UpdatedAtUtc = DateTime.UtcNow,
            SamsungEmail = "(İçe aktarılan sertifika)"
        };
        SaveMeta(meta);

        return new LoadedSamsungCerts
        {
            AuthorCert = authorLeaf,
            AuthorCaCert = LoadEmbeddedCert("vd_tizen_dev_author_ca.cer"),
            DistributorCert = distLeaf,
            DistributorCaCert = LoadEmbeddedCert("vd_tizen_dev_public2.crt"),
            AuthorizedDuids = duids,
            SamsungEmail = meta.SamsungEmail
        };
    }

    /// <summary>
    /// Ensures a valid Samsung Author + Distributor certificate (plus device-profile.xml for Tizen <= 4.0)
    /// exists that authorizes targetDuid. Automatically merges all previously authorized TV DUIDs (up to 50).
    /// </summary>
    public async Task<LoadedSamsungCerts> EnsureCertForDuidAsync(
        string targetDuid,
        bool forceRecreate,
        Action<string> log,
        CancellationToken ct = default,
        bool requireDeviceProfile = false)
    {
        targetDuid = targetDuid.Trim();
        if (string.IsNullOrWhiteSpace(targetDuid))
            throw new ArgumentException("Geçerli bir TV DUID kodu alınamadı.");

        var existing = TryLoadExistingCerts();
        bool hasNeededProfile = !requireDeviceProfile || (existing?.HasDeviceProfile == true);
        if (!forceRecreate && existing != null && existing.AuthorizesDuid(targetDuid) && hasNeededProfile)
        {
            log($"Kayıtlı Samsung sertifikası bu TV'yi ({targetDuid}) zaten yetkilendiriyor — Samsung girişi atlandı!");
            LogCertDiagnostics(existing, log);
            return existing;
        }

        if (!forceRecreate && existing != null && existing.AuthorizesDuid(targetDuid) && requireDeviceProfile && !existing.HasDeviceProfile)
        {
            log("Bu TV (Tizen ≤ 4.0) için 'device-profile.xml' izin dosyası gerekiyor — Samsung sunucusundan otomatik alınıyor...");
        }

        // Gather all DUIDs (existing + new) so we don't lose older TVs
        var allDuids = new List<string>();
        if (existing != null)
            allDuids.AddRange(existing.AuthorizedDuids);
        if (!allDuids.Contains(targetDuid, StringComparer.OrdinalIgnoreCase))
            allDuids.Add(targetDuid);
        if (allDuids.Count > 50)
            allDuids = allDuids.TakeLast(50).ToList();

        bool reuseExistingAuthor = !forceRecreate && existing != null;

        log("Samsung Hesabı girişi başlatılıyor (tarayıcı açılacak)...");
        var oauth = await SignInWithSamsungOAuthAsync(log, ct);
        log($"Samsung girişi başarılı: {oauth.Email}");

        var meta = LoadMeta();
        string pwd = string.IsNullOrEmpty(meta.Password) ? DefaultP12Password : meta.Password;

        X509Certificate2 authorLeaf;
        X509Certificate2 authorCa = LoadEmbeddedCert("vd_tizen_dev_author_ca.cer");

        if (reuseExistingAuthor && existing != null)
        {
            log("Mevcut Samsung Author sertifikası korunuyor...");
            authorLeaf = new X509Certificate2(existing.AuthorCert);
        }
        else
        {
            log("Author CSR oluşturuluyor ve Samsung CA'ya (svdca.samsungqbe.com) imzalatılıyor...");
            using var authorRsa = RSA.Create(2048);
            string cn = string.IsNullOrWhiteSpace(oauth.Email) ? "NovaTV" : oauth.Email.Split('@')[0];
            var authorCsrPem = CreateAuthorCsrPem(authorRsa, cn);
            var authorCrtPem = await SubmitCsrToSamsungAsync(
                AuthorApiUrl,
                oauth.AccessToken,
                oauth.UserId,
                "author.csr",
                authorCsrPem,
                isDistributor: false,
                expectPemCertificate: true,
                ct);

            using var signedAuthorPub = X509Certificate2.CreateFromPem(authorCrtPem);
            using var authorWithKey = signedAuthorPub.CopyWithPrivateKey(authorRsa);
            SavePkcs12(AuthorP12Path, authorWithKey, authorCa, pwd);

            // Re-import cleanly so private key is usable across Windows CNG
            var col = new X509Certificate2Collection();
            col.Import(AuthorP12Path, pwd, X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet);
            authorLeaf = col.First(c => c.HasPrivateKey);
            log("Samsung Author sertifikası oluşturuldu.");
        }

        existing?.Dispose();

        log($"Distributor CSR oluşturuluyor (Yetkili TV sayısı: {allDuids.Count}, DUID: {targetDuid})...");
        X509Certificate2 distCa = LoadEmbeddedCert("vd_tizen_dev_public2.crt");
        using var distRsa = RSA.Create(2048);
        var distCsrPem = CreateDistributorCsrPem(distRsa, oauth.Email, allDuids);

        // Fetch device-profile.xml from SVDCA v1 (REQUIRED by Samsung Tizen <= 4.0 TVs such as 2017 MU8000!)
        string? savedProfilePath = null;
        try
        {
            log("TV izin profili (device-profile.xml) Samsung v1 sunucusundan alınıyor...");
            var profileXml = await SubmitCsrToSamsungAsync(
                DistributorV1ApiUrl,
                oauth.AccessToken,
                oauth.UserId,
                "distributor.csr",
                distCsrPem,
                isDistributor: true,
                expectPemCertificate: false,
                ct);

            if (!string.IsNullOrWhiteSpace(profileXml) && profileXml.Contains('<'))
            {
                await File.WriteAllTextAsync(DeviceProfilePath, profileXml, new UTF8Encoding(false), ct);
                savedProfilePath = DeviceProfilePath;
                log($"device-profile.xml hazır ({Encoding.UTF8.GetByteCount(profileXml)} bayt).");
            }
            else
            {
                log("Uyarı: Samsung v1 yanıtı XML içermedi, devam ediliyor.");
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            if (requireDeviceProfile)
                throw new InvalidOperationException($"Tizen ≤ 4.0 için gerekli device-profile.xml alınamadı: {ex.Message}", ex);
            log($"Uyarı: device-profile.xml alınamadı (yeni TV'lerde gerekli değil): {ex.Message}");
        }

        var distCrtPem = await SubmitCsrToSamsungAsync(
            DistributorApiUrl,
            oauth.AccessToken,
            oauth.UserId,
            "distributor.csr",
            distCsrPem,
            isDistributor: true,
            expectPemCertificate: true,
            ct);

        using var signedDistPub = X509Certificate2.CreateFromPem(distCrtPem);
        using var distWithKey = signedDistPub.CopyWithPrivateKey(distRsa);
        SavePkcs12(DistributorP12Path, distWithKey, distCa, pwd);

        var distCol = new X509Certificate2Collection();
        distCol.Import(DistributorP12Path, pwd, X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet);
        var distLeaf = distCol.First(c => c.HasPrivateKey);
        var verifiedDuids = ExtractDuidsFromCert(distLeaf);
        log("Samsung Distributor sertifikası oluşturuldu ve kaydedildi.");

        SaveMeta(new CertStoreMeta
        {
            SamsungEmail = oauth.Email,
            UserId = oauth.UserId,
            AuthorizedDuids = verifiedDuids.Count > 0 ? verifiedDuids : allDuids,
            UpdatedAtUtc = DateTime.UtcNow,
            Password = pwd
        });

        var loaded = new LoadedSamsungCerts
        {
            AuthorCert = authorLeaf,
            AuthorCaCert = authorCa,
            DistributorCert = distLeaf,
            DistributorCaCert = distCa,
            AuthorizedDuids = verifiedDuids.Count > 0 ? verifiedDuids : allDuids,
            SamsungEmail = oauth.Email,
            DeviceProfileXmlPath = savedProfilePath ?? (File.Exists(DeviceProfilePath) ? DeviceProfilePath : null)
        };
        LogCertDiagnostics(loaded, log);
        return loaded;
    }

    private static void LogCertDiagnostics(LoadedSamsungCerts certs, Action<string> log)
    {
        var sanDuids = ExtractDuidsFromCert(certs.DistributorCert);
        log($"  • Author: {certs.AuthorCert.Subject} | Geçerlilik: {certs.AuthorCert.NotBefore:yyyy-MM-dd}..{certs.AuthorCert.NotAfter:yyyy-MM-dd}");
        log($"  • Distributor: {certs.DistributorCert.Subject} | SAN DUIDs: [{string.Join(", ", sanDuids)}] | device-profile.xml: {(certs.HasDeviceProfile ? "VAR" : "YOK")}");
    }

    private sealed record SamsungOAuthResult(string AccessToken, string UserId, string Email);

    private static async Task<SamsungOAuthResult> SignInWithSamsungOAuthAsync(Action<string> log, CancellationToken ct)
    {
        using var listener = new HttpListener();
        listener.Prefixes.Add("http://localhost:4794/");
        try
        {
            listener.Start();
        }
        catch (HttpListenerException ex)
        {
            throw new InvalidOperationException(
                "4794 portu başka bir uygulama (ör. Tizen Studio Certificate Manager) tarafından kullanılıyor. " +
                "Lütfen açık Tizen araçlarını kapatıp tekrar deneyin.\nDetay: " + ex.Message, ex);
        }

        // Open Samsung official OAuth2 login page in default browser
        Process.Start(new ProcessStartInfo(OAuthLoginUrl) { UseShellExecute = true });
        log("Tarayıcıda Samsung hesabınızla giriş yapmanız bekleniyor (en fazla 3 dk)...");

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromMinutes(3));

        while (!timeoutCts.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try
            {
                ctx = await listener.GetContextAsync().WaitAsync(timeoutCts.Token);
            }
            catch (OperationCanceledException)
            {
                throw new TimeoutException("Samsung hesap girişi zaman aşımına uğradı veya iptal edildi.");
            }

            if (!ctx.Request.Url!.AbsolutePath.StartsWith("/signin/callback", StringComparison.OrdinalIgnoreCase))
            {
                ctx.Response.StatusCode = 404;
                ctx.Response.Close();
                continue;
            }

            string rawPayload = "";
            if (ctx.Request.HasEntityBody)
            {
                using var reader = new StreamReader(ctx.Request.InputStream, Encoding.UTF8);
                rawPayload = await reader.ReadToEndAsync(timeoutCts.Token);
            }
            else if (!string.IsNullOrEmpty(ctx.Request.Url.Query))
            {
                rawPayload = ctx.Request.Url.Query.TrimStart('?');
            }

            var parsed = ParseSamsungOAuthCallback(rawPayload);

            string html = parsed != null
                ? "<!doctype html><html><head><meta charset='utf-8'><title>NovaTV Kurulum</title></head>" +
                  "<body style='background:#08090D;color:#F5F7FA;font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'>" +
                  "<div style='text-align:center;background:#12141D;padding:36px 48px;border-radius:14px;border:1px solid #262A3D'>" +
                  "<h2 style='color:#22C55E;margin-top:0'>✓ Samsung Girişi Başarılı</h2>" +
                  "<p style='color:#9AA3B8'>Bu sekmeyi kapatıp <b>NovaTV Kurulum</b> penceresine dönebilirsiniz.</p></div></body></html>"
                : "<!doctype html><html><head><meta charset='utf-8'><title>NovaTV Kurulum</title></head>" +
                  "<body style='background:#08090D;color:#F5F7FA;font-family:Segoe UI,sans-serif;text-align:center;padding-top:80px'>" +
                  "<h2 style='color:#EF4444'>Giriş verisi alınamadı</h2><p>Lütfen kurulum uygulamasından tekrar deneyin.</p></body></html>";

            var respBytes = Encoding.UTF8.GetBytes(html);
            ctx.Response.ContentType = "text/html; charset=utf-8";
            ctx.Response.ContentLength64 = respBytes.Length;
            await ctx.Response.OutputStream.WriteAsync(respBytes, timeoutCts.Token);
            ctx.Response.Close();

            if (parsed != null)
                return parsed;

            throw new InvalidOperationException("Samsung OAuth yanıtından access_token alınamadı.");
        }

        throw new OperationCanceledException();
    }

    private static SamsungOAuthResult? ParseSamsungOAuthCallback(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;

        // Samsung posts URL-encoded form data: code={"access_token":"...","userId":"...","inputEmailID":"..."}
        string? jsonCandidate = null;
        foreach (var pair in raw.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var eq = pair.IndexOf('=');
            if (eq > 0)
            {
                var k = WebUtility.UrlDecode(pair[..eq]);
                var v = WebUtility.UrlDecode(pair[(eq + 1)..]);
                if (k.Equals("code", StringComparison.OrdinalIgnoreCase))
                {
                    jsonCandidate = v;
                    break;
                }
            }
        }

        jsonCandidate ??= WebUtility.UrlDecode(raw).Trim();

        if (jsonCandidate.StartsWith('{'))
        {
            using var doc = JsonDocument.Parse(jsonCandidate);
            var root = doc.RootElement;
            string token = root.TryGetProperty("access_token", out var t) ? (t.GetString() ?? "") : "";
            string uid = root.TryGetProperty("userId", out var u) ? (u.GetString() ?? "") : "";
            string email = root.TryGetProperty("inputEmailID", out var e) ? (e.GetString() ?? "") : "";
            if (!string.IsNullOrWhiteSpace(token) && !string.IsNullOrWhiteSpace(uid))
                return new SamsungOAuthResult(token, uid, email);
        }

        // Direct query key-value fallback
        var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var pair in raw.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var eq = pair.IndexOf('=');
            if (eq > 0)
                dict[WebUtility.UrlDecode(pair[..eq])] = WebUtility.UrlDecode(pair[(eq + 1)..]);
        }

        if (dict.TryGetValue("access_token", out var at) && dict.TryGetValue("userId", out var id))
        {
            dict.TryGetValue("inputEmailID", out var em);
            return new SamsungOAuthResult(at, id, em ?? "");
        }

        return null;
    }

    private static string CreateAuthorCsrPem(RSA rsa, string commonName)
    {
        var dn = new X500DistinguishedName($"CN={EscapeDn(commonName)}");
        var req = new CertificateRequest(dn, rsa, HashAlgorithmName.SHA512, RSASignaturePadding.Pkcs1);
        var der = req.CreateSigningRequest();
        return PemEncoding.WriteString("CERTIFICATE REQUEST", der);
    }

    private static string CreateDistributorCsrPem(RSA rsa, string email, IEnumerable<string> duids)
    {
        // Exact Samsung VD Distributor DN: CN=TizenSDK, E=<email>
        string dnStr = string.IsNullOrWhiteSpace(email)
            ? "CN=TizenSDK"
            : $"CN=TizenSDK, E={EscapeDn(email)}";

        var dn = new X500DistinguishedName(dnStr);
        var req = new CertificateRequest(dn, rsa, HashAlgorithmName.SHA512, RSASignaturePadding.Pkcs1);

        // Build exact ASN.1 SubjectAlternativeName (OID 2.5.29.17) preserving exact uppercase "URN:tizen:..."
        var writer = new AsnWriter(AsnEncodingRules.DER);
        using (writer.PushSequence())
        {
            var uriTag = new Asn1Tag(TagClass.ContextSpecific, 6, isConstructed: false); // uniformResourceIdentifier [6] IA5String
            writer.WriteCharacterString(UniversalTagNumber.IA5String, "URN:tizen:packageid=", uriTag);
            foreach (var duid in duids)
            {
                if (!string.IsNullOrWhiteSpace(duid))
                    writer.WriteCharacterString(UniversalTagNumber.IA5String, $"URN:tizen:deviceid={duid.Trim()}", uriTag);
            }
        }

        req.CertificateExtensions.Add(new X509Extension("2.5.29.17", writer.Encode(), critical: false));
        var der = req.CreateSigningRequest();
        return PemEncoding.WriteString("CERTIFICATE REQUEST", der);
    }

    private static async Task<string> SubmitCsrToSamsungAsync(
        string url,
        string accessToken,
        string userId,
        string csrFileName,
        string csrPem,
        bool isDistributor,
        bool expectPemCertificate,
        CancellationToken ct)
    {
        // Exact multipart/form-data format expected by Samsung SVDCA (boundary="*****")
        const string boundary = "*****";
        var sb = new StringBuilder();

        void AddField(string name, string value)
        {
            sb.Append($"--{boundary}\r\n");
            sb.Append("Content-Type: text/plain; charset=utf-8\r\n");
            sb.Append($"Content-Disposition: form-data; name={name}\r\n\r\n");
            sb.Append(value).Append("\r\n");
        }

        AddField("access_token", accessToken);
        AddField("user_id", userId);
        AddField("platform", "VD");

        if (isDistributor)
        {
            // Samsung SVDCA expects lowercase "public" / "partner"
            AddField("privilege_level", "public");
            AddField("developer_type", "Individual");
        }

        sb.Append($"--{boundary}\r\n");
        sb.Append($"Content-Disposition: form-data; name=csr; filename={csrFileName}; filename*=utf-8''{csrFileName}\r\n\r\n");
        sb.Append(csrPem.TrimEnd()).Append("\r\n");
        sb.Append($"--{boundary}--\r\n");

        using var req = new HttpRequestMessage(HttpMethod.Post, url);
        req.Content = new ByteArrayContent(Encoding.UTF8.GetBytes(sb.ToString()));
        req.Content.Headers.TryAddWithoutValidation("Content-Type", $"multipart/form-data; boundary=\"{boundary}\"");

        using var resp = await Http.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (!resp.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(
                $"Samsung Sertifika Sunucusu (SVDCA) hata döndürdü (HTTP {(int)resp.StatusCode}):\n{body}");
        }

        if (expectPemCertificate && !body.Contains("BEGIN CERTIFICATE", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Samsung sunucusu geçerli PEM sertifika döndürmedi:\n" + body);
        }

        return body;
    }

    private static void SavePkcs12(string path, X509Certificate2 leafWithKey, X509Certificate2 caCert, string password)
    {
        var collection = new X509Certificate2Collection
        {
            leafWithKey,
            caCert
        };
        var pfxBytes = collection.Export(X509ContentType.Pkcs12, password)
            ?? throw new InvalidOperationException("PKCS#12 (.p12) dışa aktarılamadı.");
        File.WriteAllBytes(path, pfxBytes);
    }

    public static X509Certificate2 LoadEmbeddedCert(string fileName)
    {
        var asm = Assembly.GetExecutingAssembly();
        var resName = asm.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith(fileName, StringComparison.OrdinalIgnoreCase))
            ?? throw new InvalidOperationException($"Gömülü Samsung CA sertifikası bulunamadı: {fileName}");

        using var stream = asm.GetManifestResourceStream(resName)!;
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var pem = reader.ReadToEnd();
        return X509Certificate2.CreateFromPem(pem);
    }

    private static List<string> ExtractDuidsFromCert(X509Certificate2 cert)
    {
        var list = new List<string>();
        foreach (var ext in cert.Extensions)
        {
            if (ext.Oid?.Value != "2.5.29.17") continue;
            // Parse DER IA5Strings inside SAN sequence
            try
            {
                var reader = new AsnReader(ext.RawData, AsnEncodingRules.DER);
                var seq = reader.ReadSequence();
                while (seq.HasData)
                {
                    var tag = seq.PeekTag();
                    if (tag.TagClass == TagClass.ContextSpecific && tag.TagValue == 6)
                    {
                        var uri = seq.ReadCharacterString(UniversalTagNumber.IA5String, tag);
                        const string prefix = "URN:tizen:deviceid=";
                        if (uri.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                        {
                            var duid = uri[prefix.Length..].Trim();
                            if (!string.IsNullOrWhiteSpace(duid) && !list.Contains(duid, StringComparer.OrdinalIgnoreCase))
                                list.Add(duid);
                        }
                    }
                    else
                    {
                        seq.ReadEncodedValue();
                    }
                }
            }
            catch
            {
                // Best-effort text fallback
                var formatted = ext.Format(false);
                foreach (var part in formatted.Split(new[] { ',', ' ', ';', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    const string prefix = "URN:tizen:deviceid=";
                    var idx = part.IndexOf(prefix, StringComparison.OrdinalIgnoreCase);
                    if (idx >= 0)
                    {
                        var duid = part[(idx + prefix.Length)..].Trim();
                        if (!string.IsNullOrWhiteSpace(duid) && !list.Contains(duid, StringComparer.OrdinalIgnoreCase))
                            list.Add(duid);
                    }
                }
            }
        }
        return list;
    }

    private static string EscapeDn(string s) => s.Replace(",", "\\,").Replace("=", "\\=").Replace("+", "\\+");
}
