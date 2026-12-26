using System.Buffers.Binary;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Text;

namespace NovaTVKurulum.Services;

public sealed class TvDeviceInfo
{
    public string Ip { get; set; } = "";
    public int Port { get; set; } = 26101;
    public string ModelName { get; set; } = "";
    public string PlatformVersion { get; set; } = "";
    public string Duid { get; set; } = "";
    public string SdkToolPath { get; set; } = "";
    public string Banner { get; set; } = "";
    public bool UsedExternalSdb { get; set; }
    public bool IsLegacyTizen => SdbClient.IsLegacyTizenVersion(PlatformVersion);
    /// <summary>Tizen <= 4.0 TVs require device-profile.xml pushed before vd_appinstall (Permit to install).</summary>
    public bool RequiresDeviceProfile => SdbClient.RequiresDeviceProfileVersion(PlatformVersion);
    public Dictionary<string, string> Capabilities { get; } = new(StringComparer.OrdinalIgnoreCase);
}

/// <summary>
/// Pure C# Samsung Smart Development Bridge (SDB) TCP client (port 26101).
/// Works with ZERO Tizen Studio or sdb.exe installation; falls back to local sdb.exe only if TV demands RSA AUTH.
/// </summary>
public sealed class SdbClient
{
    private const uint CMD_SYNC = 0x434e5953; // "SYNC"
    private const uint CMD_CNXN = 0x4e584e43; // "CNXN"
    private const uint CMD_AUTH = 0x48545541; // "AUTH"
    private const uint CMD_OPEN = 0x4e45504f; // "OPEN"
    private const uint CMD_OKAY = 0x59414b4f; // "OKAY"
    private const uint CMD_CLSE = 0x45534c43; // "CLSE"
    private const uint CMD_WRTE = 0x45545257; // "WRTE"

    private const uint SDB_VERSION = 0x00100000;
    private const uint SDB_MAX_DATA = 0x00040000; // 256 KB

    private readonly record struct Packet(uint Command, uint Arg0, uint Arg1, byte[] Data);

    public async Task<TvDeviceInfo> InspectTvAsync(string tvIp, int port = 26101, CancellationToken ct = default)
    {
        try
        {
            using var session = await OpenSessionAsync(tvIp, port, ct);
            var info = new TvDeviceInfo
            {
                Ip = tvIp,
                Port = port,
                Banner = session.DeviceBanner
            };

            // 1. Read capabilities (platform_version, model_name, sdk_toolpath, etc.)
            try
            {
                var capText = await session.RunServiceAsync("capability:", ct);
                foreach (var rawLine in capText.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    var idx = rawLine.IndexOf(':');
                    if (idx > 0)
                    {
                        var key = rawLine[..idx].Trim();
                        var val = rawLine[(idx + 1)..].Trim();
                        info.Capabilities[key] = val;
                    }
                }
            }
            catch
            {
                // Older TVs may not expose capability: cleanly; continue with shell
            }

            if (info.Capabilities.TryGetValue("platform_version", out var pv))
                info.PlatformVersion = pv;
            if (info.Capabilities.TryGetValue("model_name", out var mn))
                info.ModelName = mn;
            if (info.Capabilities.TryGetValue("sdk_toolpath", out var stp) && !string.IsNullOrWhiteSpace(stp))
                info.SdkToolPath = stp.TrimEnd('/');

            // Fallback model name from CNXN banner (e.g., "device::QE55S90DAEXTK")
            if (string.IsNullOrWhiteSpace(info.ModelName) && !string.IsNullOrWhiteSpace(session.DeviceBanner))
            {
                var parts = session.DeviceBanner.Split(':');
                foreach (var p in parts.Skip(1))
                {
                    if (!string.IsNullOrWhiteSpace(p) && !p.Contains('='))
                    {
                        info.ModelName = p.Trim();
                        break;
                    }
                }
            }

            // 2. Get TV DUID via Samsung VD shell command
            var duidOut = await session.RunServiceAsync("shell:0 getduid", ct);
            info.Duid = ParseDuid(duidOut);

            // Fallback for older Tizen 2.3/3.0 TVs where sdk_toolpath might not be in capability
            if (string.IsNullOrWhiteSpace(info.SdkToolPath))
            {
                info.SdkToolPath = IsLegacyTizen(info.PlatformVersion)
                    ? "/opt/usr/apps/tmp"
                    : "/home/owner/share/tmp/sdk_tools";
            }

            return info;
        }
        catch (SdbAuthRequiredException)
        {
            var sdbExe = FindLocalSdbExe();
            if (sdbExe == null)
                throw new InvalidOperationException(
                    "Bu TV güvenli SDB anahtar doğrulaması (AUTH) istiyor ancak bu bilgisayarda sdb.exe bulunamadı.");

            return await InspectTvViaExternalSdbAsync(sdbExe, tvIp, port, ct);
        }
    }

    /// <summary>
    /// Pushes Samsung's device-profile.xml ("Permit to install applications") required by Tizen <= 4.0 TVs
    /// (e.g. 2017 MU8000 / Tizen 3.0) before vd_appinstall will accept any signed .wgt package.
    /// </summary>
    public async Task PushDeviceProfileAsync(
        TvDeviceInfo tv,
        string localProfileXmlPath,
        Action<string> log,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(localProfileXmlPath) || !File.Exists(localProfileXmlPath))
            return;

        // Match Apps2Samsung TizenPermitInstall rule: Tizen < 3.0 -> /home/developer; Tizen 3.0..4.0 -> sdk_toolpath
        bool isUnder3 = Version.TryParse(tv.PlatformVersion, out var parsedVer) && parsedVer < new Version(3, 0);
        string sdkDir = string.IsNullOrWhiteSpace(tv.SdkToolPath)
            ? "/home/owner/share/tmp/sdk_tools"
            : tv.SdkToolPath.TrimEnd('/');

        var candidatePaths = new List<string>();
        if (isUnder3)
        {
            candidatePaths.Add("/home/developer/device-profile.xml");
            candidatePaths.Add($"{sdkDir}/device-profile.xml");
        }
        else
        {
            candidatePaths.Add($"{sdkDir}/device-profile.xml");
            candidatePaths.Add("/home/developer/device-profile.xml");
            if (!sdkDir.Equals("/opt/usr/apps/tmp", StringComparison.OrdinalIgnoreCase))
                candidatePaths.Add("/opt/usr/apps/tmp/device-profile.xml");
        }

        if (tv.UsedExternalSdb)
        {
            var sdbExe = FindLocalSdbExe();
            if (sdbExe == null) return;
            string target = $"{tv.Ip}:{tv.Port}";
            foreach (var remotePath in candidatePaths)
            {
                try
                {
                    log($"TV kurulum izni (device-profile.xml) gönderiliyor → {remotePath}");
                    await RunProcessAsync(sdbExe, $"-s {target} push \"{localProfileXmlPath}\" \"{remotePath}\"", ct);
                    log("TV kurulum izni (device-profile.xml) başarıyla aktarıldı.");
                    return;
                }
                catch (Exception ex)
                {
                    log($"  ! {remotePath} kabul etmedi: {ex.Message}");
                }
            }
            return;
        }

        Exception? lastErr = null;
        foreach (var remotePath in candidatePaths)
        {
            try
            {
                using var session = await OpenSessionAsync(tv.Ip, tv.Port, ct);
                log($"TV kurulum izni (device-profile.xml) gönderiliyor → {remotePath}");
                await session.PushFileAsync(localProfileXmlPath, remotePath, null, ct);
                log("TV kurulum izni (device-profile.xml) başarıyla aktarıldı.");
                return;
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                lastErr = ex;
                log($"  ! {remotePath} kabul etmedi: {ex.Message}");
            }
        }

        if (lastErr != null)
            log($"Uyarı: device-profile.xml aktarılamadı ({lastErr.Message}), kurulum yine de deneniyor...");
    }

    public async Task InstallWgtAsync(
        TvDeviceInfo tv,
        string localWgtPath,
        string appId,
        Action<string> log,
        IProgress<int>? progress = null,
        CancellationToken ct = default)
    {
        if (!File.Exists(localWgtPath))
            throw new FileNotFoundException("İmzalı .wgt paketi bulunamadı.", localWgtPath);

        string primaryDir = string.IsNullOrWhiteSpace(tv.SdkToolPath)
            ? (IsLegacyTizen(tv.PlatformVersion) ? "/opt/usr/apps/tmp" : "/home/owner/share/tmp/sdk_tools")
            : tv.SdkToolPath.TrimEnd('/');
        string altDir = primaryDir.StartsWith("/opt/", StringComparison.OrdinalIgnoreCase)
            ? "/home/owner/share/tmp/sdk_tools"
            : "/opt/usr/apps/tmp";
        string remoteWgtPath = $"{primaryDir}/NovaTV.wgt";

        if (tv.UsedExternalSdb)
        {
            var sdbExe = FindLocalSdbExe() ?? throw new InvalidOperationException("sdb.exe bulunamadı.");
            await InstallViaExternalSdbAsync(sdbExe, tv, localWgtPath, remoteWgtPath, appId, log, progress, ct);
            return;
        }

        using var session = await OpenSessionAsync(tv.Ip, tv.Port, ct);

        log($"Paket TV'ye gönderiliyor → {remoteWgtPath}");
        try
        {
            await session.PushFileAsync(localWgtPath, remoteWgtPath, p =>
            {
                progress?.Report((int)(p * 0.65)); // 0..65% upload
            }, ct);
        }
        catch (Exception pushErr) when (!ct.IsCancellationRequested)
        {
            remoteWgtPath = $"{altDir}/NovaTV.wgt";
            log($"Birincil klasör kabul etmedi ({pushErr.Message}), alternatif yol deneniyor → {remoteWgtPath}");
            await session.PushFileAsync(localWgtPath, remoteWgtPath, p =>
            {
                progress?.Report((int)(p * 0.65));
            }, ct);
        }
        log("Paket aktarımı tamamlandı. TV'de kurulum başlatılıyor...");
        progress?.Report(70);

        // Execute vd_appinstall
        var installCmd = $"shell:0 vd_appinstall {appId} {remoteWgtPath}";
        var output = await session.RunServiceStreamingAsync(installCmd, line =>
        {
            if (!string.IsNullOrWhiteSpace(line))
                log("TV: " + line.Trim());

            if (line.Contains("val[") && line.Contains("install_percent"))
            {
                var pct = ExtractInstallPercent(line);
                if (pct.HasValue)
                    progress?.Report(70 + (int)(pct.Value * 0.25));
            }
        }, ct);

        progress?.Report(95);

        ValidateInstallOutput(output);

        // Clean up temp .wgt on TV (best effort)
        try
        {
            await session.RunServiceAsync($"shell:0 rmfile {remoteWgtPath}", ct);
        }
        catch { /* ignore cleanup errors */ }

        progress?.Report(100);
    }

    public async Task UninstallAppAsync(TvDeviceInfo tv, string appId, Action<string> log, CancellationToken ct = default)
    {
        try
        {
            if (tv.UsedExternalSdb)
            {
                var sdbExe = FindLocalSdbExe();
                if (sdbExe != null)
                    await RunProcessAsync(sdbExe, $"-s {tv.Ip}:{tv.Port} shell 0 vd_appuninstall {appId}", ct);
                return;
            }

            using var session = await OpenSessionAsync(tv.Ip, tv.Port, ct);
            var outText = await session.RunServiceAsync($"shell:0 vd_appuninstall {appId}", ct);
            if (!string.IsNullOrWhiteSpace(outText))
                log("TV Eski Paket Temizleme: " + outText.Trim());
        }
        catch (Exception ex)
        {
            log("Eski paket temizleme atlandı: " + ex.Message);
        }
    }

    public async Task<bool> LaunchAppAsync(TvDeviceInfo tv, string appId, Action<string> log, CancellationToken ct = default)
    {
        try
        {
            if (tv.UsedExternalSdb)
            {
                var sdbExe = FindLocalSdbExe();
                if (sdbExe != null)
                {
                    await RunProcessAsync(sdbExe, $"-s {tv.Ip}:{tv.Port} shell 0 vd_applaunch {appId}", ct);
                    return true;
                }
                return false;
            }

            using var session = await OpenSessionAsync(tv.Ip, tv.Port, ct);
            var outText = await session.RunServiceAsync($"shell:0 vd_applaunch {appId}", ct);
            if (!string.IsNullOrWhiteSpace(outText))
                log("TV Başlatma: " + outText.Trim());
            return true;
        }
        catch (Exception ex)
        {
            log("Otomatik başlatma uyarısı (TV'den Apps menüsünden açabilirsiniz): " + ex.Message);
            return false;
        }
    }

    private static void ValidateInstallOutput(string output)
    {
        var lower = output.ToLowerInvariant();
        if (lower.Contains("install completed") || lower.Contains("val[ok]") || lower.Contains("succeeded"))
            return;

        if (lower.Contains("118") || lower.Contains("certificate") || lower.Contains("signature"))
        {
            throw new InvalidOperationException(
                "TV sertifikayı reddetti (Kod 118). Bu TV'nin DUID'si sertifikada kayıtlı değil veya Samsung sertifikası geçersiz.\n" +
                "Çözüm: 'Yeni Samsung Sertifikası Oluştur' seçeneği ile bu TV için taze sertifika üretin.\n\nHam TV Çıktısı:\n" + output);
        }

        if (lower.Contains("failed") || lower.Contains("error") || lower.Contains("val[fail"))
        {
            throw new InvalidOperationException("TV kurulumu hata ile durdu:\n" + output);
        }
    }

    private static int? ExtractInstallPercent(string line)
    {
        var idx = line.IndexOf("val[", StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return null;
        var end = line.IndexOf(']', idx + 4);
        if (end < 0) return null;
        var num = line.Substring(idx + 4, end - idx - 4).Trim().TrimEnd('%');
        return int.TryParse(num, out var v) ? Math.Clamp(v, 0, 100) : null;
    }

    private static string ParseDuid(string raw)
    {
        // 1. Prefer value right after ':' on a line mentioning duid/unique id (e.g. "Device unique id: XTCI7KNS7H6NC")
        foreach (var rawLine in raw.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var colonIdx = rawLine.IndexOf(':');
            if (colonIdx > 0)
            {
                var rhs = rawLine[(colonIdx + 1)..].Trim();
                var firstToken = rhs.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
                if (!string.IsNullOrWhiteSpace(firstToken) && firstToken.Length >= 10 &&
                    firstToken.All(c => char.IsLetterOrDigit(c) || c == '-' || c == '_'))
                    return firstToken;
            }
        }

        // 2. Prefer classic Samsung 13-char uppercase alphanumeric DUID (contains both letters & digits)
        var tokens = raw.Split(new[] { '\r', '\n', ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
        foreach (var tok in tokens)
        {
            var t = tok.Trim();
            if (t.Length == 13 && t.All(c => (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) &&
                t.Any(char.IsDigit) && t.Any(char.IsLetter))
                return t;
        }

        // 3. Fallback: first alphanumeric token >= 10 chars with at least one digit (avoids English words like "successfully")
        foreach (var tok in tokens)
        {
            var t = tok.Trim();
            if (t.Length >= 10 && t.Any(char.IsDigit) && t.All(c => char.IsLetterOrDigit(c) || c == '-' || c == '_'))
                return t;
        }

        foreach (var tok in tokens)
        {
            var t = tok.Trim();
            if (t.Length >= 10 && t.All(c => char.IsLetterOrDigit(c) || c == '-' || c == '_') &&
                !t.Equals("duid", StringComparison.OrdinalIgnoreCase) &&
                !t.Equals("closed", StringComparison.OrdinalIgnoreCase))
                return t;
        }
        return raw.Trim();
    }

    public static bool IsLegacyTizenVersion(string platformVersion) => IsLegacyTizen(platformVersion);

    public static bool RequiresDeviceProfileVersion(string platformVersion)
    {
        if (string.IsNullOrWhiteSpace(platformVersion)) return false;
        if (Version.TryParse(platformVersion.Trim(), out var v))
            return v <= new Version(4, 0);
        if (double.TryParse(platformVersion.Split('.')[0], out var major))
            return major <= 4;
        return false;
    }

    private static bool IsLegacyTizen(string platformVersion)
    {
        if (string.IsNullOrWhiteSpace(platformVersion)) return false;
        if (double.TryParse(platformVersion.Split('.')[0], out var major))
            return major <= 3;
        return false;
    }

    private static async Task<SdbSession> OpenSessionAsync(string host, int port, CancellationToken ct)
    {
        var tcp = new TcpClient { NoDelay = true };
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(8));

        try
        {
            await tcp.ConnectAsync(host, port, cts.Token);
        }
        catch (Exception ex)
        {
            tcp.Dispose();
            throw new IOException(
                $"TV'ye ({host}:{port}) bağlanılamadı.\n" +
                "Kontrol edin:\n" +
                "1) TV ve PC aynı Wi-Fi/ağda mı?\n" +
                "2) TV'de Apps → 12345 → Developer Mode AÇIK ve Host PC IP = bu PC'nin IP'si mi?\n" +
                "3) IP değiştiyse TV kumandasından Güç tuşuna 5 sn basılı tutup TV'yi tam yeniden başlattınız mı?",
                ex);
        }

        var session = new SdbSession(tcp);
        try
        {
            await session.HandshakeAsync(cts.Token);
            return session;
        }
        catch
        {
            session.Dispose();
            throw;
        }
    }

    private sealed class SdbAuthRequiredException : Exception
    {
        public SdbAuthRequiredException() : base("SDB AUTH required") { }
    }

    private sealed class SdbSession : IDisposable
    {
        private readonly TcpClient _tcp;
        private readonly NetworkStream _stream;
        private uint _nextLocalId = 1;
        public uint MaxPayload { get; private set; } = 65536;
        public string DeviceBanner { get; private set; } = "";

        public SdbSession(TcpClient tcp)
        {
            _tcp = tcp;
            _stream = tcp.GetStream();
        }

        public async Task HandshakeAsync(CancellationToken ct)
        {
            var bannerBytes = Encoding.ASCII.GetBytes("host::\0");
            await SendPacketAsync(CMD_CNXN, SDB_VERSION, SDB_MAX_DATA, bannerBytes, ct);

            var resp = await ReadPacketAsync(ct);
            if (resp.Command == CMD_AUTH)
                throw new SdbAuthRequiredException();

            if (resp.Command != CMD_CNXN)
                throw new IOException($"TV beklenmedik SDB yanıtı döndürdü: 0x{resp.Command:X8}");

            MaxPayload = resp.Arg1 > 0 ? Math.Min(resp.Arg1, SDB_MAX_DATA) : 65536;
            DeviceBanner = Encoding.UTF8.GetString(resp.Data).TrimEnd('\0');
        }

        public async Task<string> RunServiceAsync(string destination, CancellationToken ct)
        {
            var sb = new StringBuilder();
            await RunServiceStreamingAsync(destination, line => sb.AppendLine(line), ct);
            return sb.ToString();
        }

        public async Task<string> RunServiceStreamingAsync(string destination, Action<string> onLine, CancellationToken ct)
        {
            uint localId = _nextLocalId++;
            var destBytes = Encoding.UTF8.GetBytes(destination + "\0");
            await SendPacketAsync(CMD_OPEN, localId, 0, destBytes, ct);

            uint remoteId = 0;
            var allOutput = new StringBuilder();
            var lineBuf = new StringBuilder();

            while (true)
            {
                var pkt = await ReadPacketAsync(ct);
                if (pkt.Command == CMD_OKAY && pkt.Arg1 == localId)
                {
                    remoteId = pkt.Arg0;
                }
                else if (pkt.Command == CMD_WRTE && pkt.Arg1 == localId)
                {
                    remoteId = pkt.Arg0;
                    await SendPacketAsync(CMD_OKAY, localId, remoteId, Array.Empty<byte>(), ct);

                    if (pkt.Data.Length > 0)
                    {
                        var chunk = Encoding.UTF8.GetString(pkt.Data);
                        allOutput.Append(chunk);
                        lineBuf.Append(chunk);

                        var text = lineBuf.ToString();
                        int nl;
                        while ((nl = text.IndexOf('\n')) >= 0)
                        {
                            var line = text[..nl].TrimEnd('\r');
                            onLine(line);
                            text = text[(nl + 1)..];
                        }
                        lineBuf.Clear();
                        lineBuf.Append(text);
                    }
                }
                else if (pkt.Command == CMD_CLSE && pkt.Arg1 == localId)
                {
                    if (remoteId != 0)
                    {
                        try { await SendPacketAsync(CMD_CLSE, localId, remoteId, Array.Empty<byte>(), ct); }
                        catch { /* remote already closed */ }
                    }
                    break;
                }
            }

            if (lineBuf.Length > 0)
                onLine(lineBuf.ToString().TrimEnd('\r'));

            return allOutput.ToString();
        }

        public async Task PushFileAsync(string localPath, string remotePath, Action<double>? progress, CancellationToken ct)
        {
            uint localId = _nextLocalId++;
            var destBytes = Encoding.UTF8.GetBytes("sync:\0");
            await SendPacketAsync(CMD_OPEN, localId, 0, destBytes, ct);

            var openResp = await ReadPacketAsync(ct);
            if (openResp.Command != CMD_OKAY || openResp.Arg1 != localId)
                throw new IOException($"SDB sync kanalı açılamadı (0x{openResp.Command:X8}).");

            uint remoteId = openResp.Arg0;

            // Helper to send a SYNC payload chunk respecting MaxPayload and waiting for OKAY
            async Task SendSyncBytesAsync(byte[] bytes)
            {
                int offset = 0;
                int maxChunk = (int)Math.Min(MaxPayload, 65536);
                while (offset < bytes.Length)
                {
                    int take = Math.Min(maxChunk, bytes.Length - offset);
                    var slice = new byte[take];
                    Buffer.BlockCopy(bytes, offset, slice, 0, take);
                    await SendPacketAsync(CMD_WRTE, localId, remoteId, slice, ct);

                    var ack = await ReadPacketAsync(ct);
                    if (ack.Command == CMD_CLSE)
                        throw new IOException("TV dosya aktarımı sırasında bağlantıyı kapattı.");
                    if (ack.Command != CMD_OKAY)
                        throw new IOException($"Dosya aktarımında beklenmedik yanıt: 0x{ack.Command:X8}");

                    offset += take;
                }
            }

            // 1. SEND header: "SEND" + uint32(len) + "<remotePath>,0644"
            var pathSpec = Encoding.UTF8.GetBytes($"{remotePath},0644");
            var sendHdr = new byte[8 + pathSpec.Length];
            Encoding.ASCII.GetBytes("SEND", 0, 4, sendHdr, 0);
            BinaryPrimitives.WriteUInt32LittleEndian(sendHdr.AsSpan(4, 4), (uint)pathSpec.Length);
            Buffer.BlockCopy(pathSpec, 0, sendHdr, 8, pathSpec.Length);
            await SendSyncBytesAsync(sendHdr);

            // 2. DATA chunks
            var fileInfo = new FileInfo(localPath);
            long totalBytes = Math.Max(1, fileInfo.Length);
            long sentBytes = 0;
            const int dataChunkSize = 32768; // 32 KB safe for all SDB versions

            await using (var fs = File.OpenRead(localPath))
            {
                var readBuf = new byte[dataChunkSize];
                int read;
                while ((read = await fs.ReadAsync(readBuf, 0, readBuf.Length, ct)) > 0)
                {
                    var frame = new byte[8 + read];
                    Encoding.ASCII.GetBytes("DATA", 0, 4, frame, 0);
                    BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(4, 4), (uint)read);
                    Buffer.BlockCopy(readBuf, 0, frame, 8, read);
                    await SendSyncBytesAsync(frame);

                    sentBytes += read;
                    progress?.Invoke((double)sentBytes / totalBytes);
                }
            }

            // 3. DONE + mtime
            var doneFrame = new byte[8];
            Encoding.ASCII.GetBytes("DONE", 0, 4, doneFrame, 0);
            uint mtime = (uint)DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            BinaryPrimitives.WriteUInt32LittleEndian(doneFrame.AsSpan(4, 4), mtime);
            await SendSyncBytesAsync(doneFrame);

            // 4. Read SYNC status (OKAY or FAIL)
            var statusPkt = await ReadPacketAsync(ct);
            if (statusPkt.Command == CMD_WRTE)
            {
                await SendPacketAsync(CMD_OKAY, localId, remoteId, Array.Empty<byte>(), ct);
                if (statusPkt.Data.Length >= 4)
                {
                    var statusCode = Encoding.ASCII.GetString(statusPkt.Data, 0, 4);
                    if (statusCode == "FAIL")
                    {
                        var reason = statusPkt.Data.Length > 8
                            ? Encoding.UTF8.GetString(statusPkt.Data, 8, statusPkt.Data.Length - 8)
                            : "Bilinmeyen sync hatası";
                        throw new IOException($"TV dosya yazımını reddetti ({remotePath}): {reason}");
                    }
                }
            }

            // 5. QUIT + CLSE
            try
            {
                var quitFrame = new byte[8];
                Encoding.ASCII.GetBytes("QUIT", 0, 4, quitFrame, 0);
                await SendPacketAsync(CMD_WRTE, localId, remoteId, quitFrame, ct);
                await SendPacketAsync(CMD_CLSE, localId, remoteId, Array.Empty<byte>(), ct);
            }
            catch { /* ignore close race */ }
        }

        private async Task SendPacketAsync(uint cmd, uint arg0, uint arg1, byte[] data, CancellationToken ct)
        {
            uint sum = 0;
            for (int i = 0; i < data.Length; i++)
                sum += data[i];

            var hdr = new byte[24];
            BinaryPrimitives.WriteUInt32LittleEndian(hdr.AsSpan(0, 4), cmd);
            BinaryPrimitives.WriteUInt32LittleEndian(hdr.AsSpan(4, 4), arg0);
            BinaryPrimitives.WriteUInt32LittleEndian(hdr.AsSpan(8, 4), arg1);
            BinaryPrimitives.WriteUInt32LittleEndian(hdr.AsSpan(12, 4), (uint)data.Length);
            BinaryPrimitives.WriteUInt32LittleEndian(hdr.AsSpan(16, 4), sum);
            BinaryPrimitives.WriteUInt32LittleEndian(hdr.AsSpan(20, 4), cmd ^ 0xFFFFFFFFu);

            await _stream.WriteAsync(hdr, ct);
            if (data.Length > 0)
                await _stream.WriteAsync(data, ct);
            await _stream.FlushAsync(ct);
        }

        private async Task<Packet> ReadPacketAsync(CancellationToken ct)
        {
            var hdr = new byte[24];
            await ReadExactAsync(hdr, ct);

            uint cmd = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(0, 4));
            uint arg0 = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(4, 4));
            uint arg1 = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(8, 4));
            uint dlen = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(12, 4));
            uint magic = BinaryPrimitives.ReadUInt32LittleEndian(hdr.AsSpan(20, 4));

            if (magic != (cmd ^ 0xFFFFFFFFu))
                throw new IOException($"Geçersiz SDB paket başlığı (cmd=0x{cmd:X8}, magic=0x{magic:X8}).");

            byte[] data = dlen > 0 ? new byte[dlen] : Array.Empty<byte>();
            if (dlen > 0)
                await ReadExactAsync(data, ct);

            return new Packet(cmd, arg0, arg1, data);
        }

        private async Task ReadExactAsync(byte[] buffer, CancellationToken ct)
        {
            int offset = 0;
            while (offset < buffer.Length)
            {
                int n = await _stream.ReadAsync(buffer.AsMemory(offset, buffer.Length - offset), ct);
                if (n == 0)
                    throw new IOException("TV ile SDB bağlantısı kapandı.");
                offset += n;
            }
        }

        public void Dispose()
        {
            try { _stream.Dispose(); } catch { }
            try { _tcp.Dispose(); } catch { }
        }
    }

    // ---- Optional external sdb.exe fallback (only if TV demands RSA AUTH) ----

    private static string? FindLocalSdbExe()
    {
        var userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var candidates = new[]
        {
            @"C:\tizen-studio\tools\sdb.exe",
            Path.Combine(userProfile, "tizen-studio", "tools", "sdb.exe"),
            Path.Combine(userProfile, ".tizen-extension-platform", "server", "sdktools", "data", "tools", "sdb.exe"),
        };

        foreach (var c in candidates)
            if (File.Exists(c)) return c;

        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(dir.Trim(), "sdb.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static async Task<TvDeviceInfo> InspectTvViaExternalSdbAsync(string sdbExe, string tvIp, int port, CancellationToken ct)
    {
        string target = $"{tvIp}:{port}";
        await RunProcessAsync(sdbExe, $"connect {target}", ct);
        var cap = await RunProcessAsync(sdbExe, $"-s {target} capability", ct);
        var duidOut = await RunProcessAsync(sdbExe, $"-s {target} shell 0 getduid", ct);

        var info = new TvDeviceInfo
        {
            Ip = tvIp,
            Port = port,
            UsedExternalSdb = true,
            Duid = ParseDuid(duidOut)
        };

        foreach (var line in cap.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var idx = line.IndexOf(':');
            if (idx > 0) info.Capabilities[line[..idx].Trim()] = line[(idx + 1)..].Trim();
        }
        if (info.Capabilities.TryGetValue("model_name", out var m)) info.ModelName = m;
        if (info.Capabilities.TryGetValue("platform_version", out var v)) info.PlatformVersion = v;
        if (info.Capabilities.TryGetValue("sdk_toolpath", out var s)) info.SdkToolPath = s.TrimEnd('/');
        return info;
    }

    private static async Task InstallViaExternalSdbAsync(
        string sdbExe,
        TvDeviceInfo tv,
        string localWgtPath,
        string remoteWgtPath,
        string appId,
        Action<string> log,
        IProgress<int>? progress,
        CancellationToken ct)
    {
        string target = $"{tv.Ip}:{tv.Port}";
        log("Yerel sdb.exe ile paket gönderiliyor...");
        await RunProcessAsync(sdbExe, $"-s {target} push \"{localWgtPath}\" \"{remoteWgtPath}\"", ct);
        progress?.Report(70);
        log("TV kurulum komutu çalıştırılıyor...");
        var output = await RunProcessAsync(sdbExe, $"-s {target} shell 0 vd_appinstall {appId} {remoteWgtPath}", ct);
        log(output);
        ValidateInstallOutput(output);
        progress?.Report(100);
    }

    private static async Task<string> RunProcessAsync(string exe, string args, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(exe, args)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        using var proc = Process.Start(psi) ?? throw new IOException($"Çalıştırılamadı: {exe}");
        var stdOutTask = proc.StandardOutput.ReadToEndAsync(ct);
        var stdErrTask = proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        var outStr = await stdOutTask;
        var errStr = await stdErrTask;
        return string.IsNullOrWhiteSpace(errStr) ? outStr : outStr + "\n" + errStr;
    }
}
