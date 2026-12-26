using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace NovaTVKurulum.Services;

public sealed class PackagedWgtResult
{
    public string WgtPath { get; init; } = "";
    public string AppId { get; init; } = "NovaTvS90D.NovaTV";
    public string Commit { get; init; } = "";
    public long SizeBytes { get; init; }
}

/// <summary>
/// Downloads the latest NovaTV OTA release from GitHub, builds the Tizen package folder,
/// signs author-signature.xml + signature1.xml using W3C Widgets Digital Signatures (SHA-512 / RSA-SHA512),
/// and packs a valid Samsung Tizen .wgt archive with ZERO Tizen Studio dependencies.
/// </summary>
public sealed class WgtPackagerAndSigner
{
    private static readonly HttpClient Http = CreateReliableHttpClient();

    private static HttpClient CreateReliableHttpClient()
    {
        var handler = new SocketsHttpHandler
        {
            ConnectTimeout = TimeSpan.FromSeconds(15),
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            ConnectCallback = async (context, ct) =>
            {
                var addresses = await Dns.GetHostAddressesAsync(context.DnsEndPoint.Host, ct).ConfigureAwait(false);
                // Prefer IPv4 first to avoid 20s+ IPv6 stalls on some Turkish ISPs
                var ordered = addresses
                    .OrderBy(a => a.AddressFamily == AddressFamily.InterNetwork ? 0 : 1)
                    .ToArray();

                Exception? lastErr = null;
                foreach (var addr in ordered)
                {
                    var socket = new Socket(addr.AddressFamily, SocketType.Stream, ProtocolType.Tcp)
                    {
                        NoDelay = true
                    };
                    try
                    {
                        await socket.ConnectAsync(addr, context.DnsEndPoint.Port, ct).ConfigureAwait(false);
                        return new NetworkStream(socket, ownsSocket: true);
                    }
                    catch (Exception ex)
                    {
                        socket.Dispose();
                        lastErr = ex;
                    }
                }
                throw lastErr ?? new SocketException((int)SocketError.HostNotFound);
            }
        };

        var client = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(90)
        };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("NovaTV-Kurulum/1.0");
        return client;
    }

    public async Task<PackagedWgtResult> DownloadAndSignWgtAsync(
        LoadedSamsungCerts certs,
        string? optionalM3uUrl,
        Action<string> log,
        CancellationToken ct = default)
    {
        var workRoot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "NovaTVKurulum",
            "build");

        var pkgDir = Path.Combine(workRoot, "pkg");
        if (Directory.Exists(pkgDir))
            Directory.Delete(pkgDir, recursive: true);
        Directory.CreateDirectory(Path.Combine(pkgDir, "assets"));

        // 1. Download latest OTA manifest from GitHub Pages (with retry)
        log("GitHub Pages'den en güncel NovaTV manifesti indiriliyor...");
        var manifestUrl = $"{NetworkDiagnostics.OtaBaseUrl}/ota-manifest.json?t={DateTimeOffset.UtcNow.ToUnixTimeSeconds()}";
        var manifestBytes = await DownloadBytesWithRetryAsync(new[] { manifestUrl }, "ota-manifest.json", log, ct);
        var manifestJson = Encoding.UTF8.GetString(manifestBytes).Trim();

        string jsRel, cssRel, commit;
        using (var doc = JsonDocument.Parse(manifestJson))
        {
            var root = doc.RootElement;
            jsRel = root.TryGetProperty("js", out var j) ? (j.GetString() ?? "") : "";
            cssRel = root.TryGetProperty("css", out var c) ? (c.GetString() ?? "") : "";
            commit = root.TryGetProperty("commit", out var cm) ? (cm.GetString() ?? "latest") : "latest";
        }

        if (string.IsNullOrWhiteSpace(jsRel))
            throw new InvalidOperationException("GitHub ota-manifest.json içinden JS paketi okunamadı.");

        await File.WriteAllTextAsync(Path.Combine(pkgDir, "ota-manifest.json"), manifestJson, new UTF8Encoding(false), ct);

        log($"Uygulama paketi indiriliyor ({commit}): {jsRel}");
        var jsBytes = await DownloadBytesWithRetryAsync(new[] { $"{NetworkDiagnostics.OtaBaseUrl}/{jsRel}" }, jsRel, log, ct);
        await WriteFileBytesAsync(Path.Combine(pkgDir, jsRel.Replace('/', Path.DirectorySeparatorChar)), jsBytes, ct);

        if (!string.IsNullOrWhiteSpace(cssRel))
        {
            log($"Stil dosyası indiriliyor: {cssRel}");
            var cssBytes = await DownloadBytesWithRetryAsync(new[] { $"{NetworkDiagnostics.OtaBaseUrl}/{cssRel}" }, cssRel, log, ct);
            await WriteFileBytesAsync(Path.Combine(pkgDir, cssRel.Replace('/', Path.DirectorySeparatorChar)), cssBytes, ct);
        }

        // 2. Get Tizen shell files (GitHub Pages -> raw.githubusercontent -> embedded EXE fallback)
        log("Tizen yapılandırma dosyaları (config.xml, icon.png, ota-loader.html) hazırlanıyor...");
        var configBytes = await DownloadOrEmbeddedAsync(
            new[]
            {
                $"{NetworkDiagnostics.OtaBaseUrl}/tizen/config.xml",
                $"{NetworkDiagnostics.RawRepoBaseUrl}/tizen/config.xml"
            },
            "NovaTVKurulum.Tizen.config.xml",
            "config.xml",
            log,
            ct);
        var configXml = Encoding.UTF8.GetString(configBytes);
        await File.WriteAllTextAsync(Path.Combine(pkgDir, "config.xml"), configXml, new UTF8Encoding(false), ct);

        var iconBytes = await DownloadOrEmbeddedAsync(
            new[]
            {
                $"{NetworkDiagnostics.OtaBaseUrl}/tizen/icon.png",
                $"{NetworkDiagnostics.RawRepoBaseUrl}/tizen/icon.png"
            },
            "NovaTVKurulum.Tizen.icon.png",
            "icon.png",
            log,
            ct);
        await WriteFileBytesAsync(Path.Combine(pkgDir, "icon.png"), iconBytes, ct);

        var loaderBytes = await DownloadOrEmbeddedAsync(
            new[]
            {
                $"{NetworkDiagnostics.OtaBaseUrl}/tizen/ota-loader.html",
                $"{NetworkDiagnostics.RawRepoBaseUrl}/tizen/ota-loader.html"
            },
            "NovaTVKurulum.Tizen.ota-loader.html",
            "ota-loader.html",
            log,
            ct);
        var loaderHtml = Encoding.UTF8.GetString(loaderBytes);
        string m3uJson = JsonSerializer.Serialize((optionalM3uUrl ?? "").Trim());
        var indexHtml = loaderHtml
            .Replace("__LOCAL_MANIFEST_JSON__", manifestJson)
            .Replace("__LOCAL_M3U_JSON__", m3uJson);
        await File.WriteAllTextAsync(Path.Combine(pkgDir, "index.html"), indexHtml, new UTF8Encoding(false), ct);

        if (!string.IsNullOrWhiteSpace(optionalM3uUrl))
            log("Yerel IPTV bağlantısı sadece bu TV paketinin içine gömüldü.");

        // 3. Sign author-signature.xml and signature1.xml (exact Tizen XMLDSig SHA-512 format)
        log("Samsung Author ve Distributor imzaları oluşturuluyor...");
        SignPackageDirectory(pkgDir, certs);

        // 4. Pack into NovaTV.wgt (ZIP with forward slashes)
        string wgtPath = Path.Combine(workRoot, "NovaTV.wgt");
        if (File.Exists(wgtPath))
            File.Delete(wgtPath);

        CreateWgtArchive(pkgDir, wgtPath);

        var fi = new FileInfo(wgtPath);
        log($"İmzalı NovaTV.wgt hazır ({fi.Length / 1024.0:F0} KB, sürüm: {commit}).");

        return new PackagedWgtResult
        {
            WgtPath = wgtPath,
            AppId = ExtractAppId(configXml),
            Commit = commit,
            SizeBytes = fi.Length
        };
    }

    public static void SignPackageDirectory(string pkgDir, LoadedSamsungCerts certs)
    {
        var files = Directory.GetFiles(pkgDir, "*", SearchOption.AllDirectories)
            .Select(full => Path.GetRelativePath(pkgDir, full).Replace('\\', '/'))
            .Where(rel => !rel.Equals("author-signature.xml", StringComparison.OrdinalIgnoreCase)
                       && !rel.Equals("signature1.xml", StringComparison.OrdinalIgnoreCase))
            .OrderBy(rel => rel, StringComparer.Ordinal)
            .ToList();

        // 1. Author Signature
        var authorXml = BuildSignatureXml(
            pkgDir,
            files,
            signatureId: "AuthorSignature",
            roleUri: "http://www.w3.org/ns/widgets-digsig#role-author",
            signingCert: certs.AuthorCert,
            caCert: certs.AuthorCaCert);

        File.WriteAllText(Path.Combine(pkgDir, "author-signature.xml"), authorXml, new UTF8Encoding(false));

        // 2. Distributor Signature (includes author-signature.xml!)
        var distFiles = new List<string>(files) { "author-signature.xml" };
        var distXml = BuildSignatureXml(
            pkgDir,
            distFiles,
            signatureId: "DistributorSignature",
            roleUri: "http://www.w3.org/ns/widgets-digsig#role-distributor",
            signingCert: certs.DistributorCert,
            caCert: certs.DistributorCaCert);

        File.WriteAllText(Path.Combine(pkgDir, "signature1.xml"), distXml, new UTF8Encoding(false));
    }

    private static string BuildSignatureXml(
        string pkgDir,
        List<string> relativeFiles,
        string signatureId,
        string roleUri,
        X509Certificate2 signingCert,
        X509Certificate2 caCert)
    {
        // Exact canonical <Object Id="prop"> verified byte-for-byte against Tizen CLI (tz.exe)
        string objectXml =
            $"<Object xmlns=\"http://www.w3.org/2000/09/xmldsig#\" Id=\"prop\">" +
            $"<SignatureProperties xmlns:dsp=\"http://www.w3.org/2009/xmldsig-properties\">" +
            $"<SignatureProperty Id=\"profile\" Target=\"#{signatureId}\"><dsp:Profile URI=\"http://www.w3.org/ns/widgets-digsig#profile\"></dsp:Profile></SignatureProperty>" +
            $"<SignatureProperty Id=\"role\" Target=\"#{signatureId}\"><dsp:Role URI=\"{roleUri}\"></dsp:Role></SignatureProperty>" +
            $"<SignatureProperty Id=\"identifier\" Target=\"#{signatureId}\"><dsp:Identifier></dsp:Identifier></SignatureProperty>" +
            $"</SignatureProperties></Object>";

        string propDigest = WrapBase64(Convert.ToBase64String(SHA512.HashData(Encoding.UTF8.GetBytes(objectXml))));

        // Exact canonical <SignedInfo> (LF line endings matching xml-exc-c14n#)
        var si = new StringBuilder();
        si.Append("<SignedInfo xmlns=\"http://www.w3.org/2000/09/xmldsig#\">\n");
        si.Append("<CanonicalizationMethod Algorithm=\"http://www.w3.org/2001/10/xml-exc-c14n#\"></CanonicalizationMethod>\n");
        si.Append("<SignatureMethod Algorithm=\"http://www.w3.org/2001/04/xmldsig-more#rsa-sha512\"></SignatureMethod>\n");

        foreach (var relPath in relativeFiles)
        {
            var fullPath = Path.Combine(pkgDir, relPath.Replace('/', Path.DirectorySeparatorChar));
            var fileBytes = File.ReadAllBytes(fullPath);
            var digest = WrapBase64(Convert.ToBase64String(SHA512.HashData(fileBytes)));
            var uri = EncodeWidgetUri(relPath);

            si.Append($"<Reference URI=\"{uri}\">\n");
            si.Append("<DigestMethod Algorithm=\"http://www.w3.org/2001/04/xmlenc#sha512\"></DigestMethod>\n");
            si.Append($"<DigestValue>{digest}\n</DigestValue>\n");
            si.Append("</Reference>\n");
        }

        si.Append("<Reference URI=\"#prop\">\n");
        si.Append("<Transforms>\n");
        si.Append("<Transform Algorithm=\"http://www.w3.org/2006/12/xml-c14n11\"></Transform>\n");
        si.Append("</Transforms>\n");
        si.Append("<DigestMethod Algorithm=\"http://www.w3.org/2001/04/xmlenc#sha512\"></DigestMethod>\n");
        si.Append($"<DigestValue>{propDigest}\n</DigestValue>\n");
        si.Append("</Reference>\n");
        si.Append("</SignedInfo>");

        string signedInfoXml = si.ToString();

        using var rsa = signingCert.GetRSAPrivateKey()
            ?? throw new InvalidOperationException("Sertifikada RSA özel anahtarı bulunamadı.");

        byte[] sigBytes = rsa.SignData(
            Encoding.UTF8.GetBytes(signedInfoXml),
            HashAlgorithmName.SHA512,
            RSASignaturePadding.Pkcs1);
        string sigB64 = WrapBase64(Convert.ToBase64String(sigBytes));

        string leafB64 = WrapBase64(Convert.ToBase64String(signingCert.RawData));
        string caB64 = WrapBase64(Convert.ToBase64String(caCert.RawData));

        var doc = new StringBuilder();
        doc.Append($"<Signature xmlns=\"http://www.w3.org/2000/09/xmldsig#\" Id=\"{signatureId}\">\n");
        doc.Append(signedInfoXml).Append('\n');
        doc.Append($"<SignatureValue>\n{sigB64}\n</SignatureValue>\n");
        doc.Append("<KeyInfo>\n<X509Data>\n");
        doc.Append($"<X509Certificate>\n{leafB64}\n</X509Certificate>\n");
        doc.Append($"<X509Certificate>\n{caB64}\n</X509Certificate>\n");
        doc.Append("</X509Data>\n</KeyInfo>\n");
        doc.Append(objectXml).Append('\n');
        doc.Append("</Signature>\n");

        return doc.ToString();
    }

    private static string EncodeWidgetUri(string relPath)
    {
        // Tizen CLI URL-encodes slashes and spaces (e.g., "assets/index.js" -> "assets%2Findex.js")
        return Uri.EscapeDataString(relPath);
    }

    private static string WrapBase64(string b64)
    {
        var sb = new StringBuilder(b64.Length + b64.Length / 76 + 4);
        for (int i = 0; i < b64.Length; i += 76)
        {
            if (i > 0) sb.Append('\n');
            sb.Append(b64.AsSpan(i, Math.Min(76, b64.Length - i)));
        }
        return sb.ToString();
    }

    private static void CreateWgtArchive(string sourceDir, string wgtPath)
    {
        using var zip = ZipFile.Open(wgtPath, ZipArchiveMode.Create);
        var files = Directory.GetFiles(sourceDir, "*", SearchOption.AllDirectories)
            .OrderBy(f => f, StringComparer.Ordinal);

        foreach (var file in files)
        {
            var entryName = Path.GetRelativePath(sourceDir, file).Replace('\\', '/');
            zip.CreateEntryFromFile(file, entryName, CompressionLevel.Optimal);
        }
    }

    private static async Task WriteFileBytesAsync(string destPath, byte[] bytes, CancellationToken ct)
    {
        var dir = Path.GetDirectoryName(destPath);
        if (!string.IsNullOrEmpty(dir))
            Directory.CreateDirectory(dir);

        await File.WriteAllBytesAsync(destPath, bytes, ct);
    }

    private static async Task<byte[]> DownloadBytesWithRetryAsync(
        string[] urls,
        string label,
        Action<string> log,
        CancellationToken ct)
    {
        Exception? lastErr = null;
        foreach (var url in urls)
        {
            for (int attempt = 1; attempt <= 2; attempt++)
            {
                ct.ThrowIfCancellationRequested();
                try
                {
                    using var resp = await Http.GetAsync(url, HttpCompletionOption.ResponseContentRead, ct).ConfigureAwait(false);
                    resp.EnsureSuccessStatusCode();
                    return await resp.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    lastErr = ex;
                    log($"  ! {label} indirilemedi (deneme {attempt}, {url}): {ex.Message}");
                    if (attempt < 2)
                        await Task.Delay(1200, ct).ConfigureAwait(false);
                }
            }
        }
        throw new IOException($"{label} indirilemedi: {lastErr?.Message}", lastErr);
    }

    private static async Task<byte[]> DownloadOrEmbeddedAsync(
        string[] urls,
        string embeddedResourceName,
        string label,
        Action<string> log,
        CancellationToken ct)
    {
        try
        {
            return await DownloadBytesWithRetryAsync(urls, label, log, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            var asm = Assembly.GetExecutingAssembly();
            using var stream = asm.GetManifestResourceStream(embeddedResourceName);
            if (stream != null)
            {
                using var ms = new MemoryStream();
                await stream.CopyToAsync(ms, ct).ConfigureAwait(false);
                log($"  + {label} yerleşik yedekten yüklendi (ağ atlandı).");
                return ms.ToArray();
            }
            throw;
        }
    }

    private static string ExtractAppId(string configXml)
    {
        // <tizen:application id="NovaTvS90D.NovaTV" .../>
        const string marker = "<tizen:application";
        var idx = configXml.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (idx >= 0)
        {
            var idIdx = configXml.IndexOf("id=\"", idx, StringComparison.OrdinalIgnoreCase);
            if (idIdx >= 0)
            {
                var start = idIdx + 4;
                var end = configXml.IndexOf('"', start);
                if (end > start)
                    return configXml[start..end];
            }
        }
        return "NovaTvS90D.NovaTV";
    }
}
