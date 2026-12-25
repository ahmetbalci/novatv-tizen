using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;

namespace NovaTVKurulum.Services;

public sealed class LocalNetworkInfo
{
    public string PrimaryIp { get; init; } = "Bulunamadı";
    public string AdapterName { get; init; } = "";
    public List<string> AllLanIps { get; init; } = new();
}

public sealed class PreflightReport
{
    public LocalNetworkInfo Network { get; init; } = new();
    public bool GitHubOtaOk { get; set; }
    public string LatestOtaCommit { get; set; } = "";
    public string LatestOtaBuiltAt { get; set; } = "";
    public string GitHubError { get; set; } = "";
    public bool SamsungCaReachable { get; set; }
    public string SamsungCaNote { get; set; } = "";
}

public static class NetworkDiagnostics
{
    public const string OtaBaseUrl = "https://ahmetbalci.github.io/novatv-tizen";
    public const string RawRepoBaseUrl = "https://raw.githubusercontent.com/ahmetbalci/novatv-tizen/main";
    public const string SamsungCaBaseUrl = "https://svdca.samsungqbe.com";

    private static readonly HttpClient Http = new()
    {
        Timeout = TimeSpan.FromSeconds(10)
    };

    static NetworkDiagnostics()
    {
        Http.DefaultRequestHeaders.UserAgent.ParseAdd("NovaTV-Kurulum/1.0");
    }

    public static LocalNetworkInfo GetLocalNetworkInfo()
    {
        var candidates = new List<(string ip, string name, int score)>();

        foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (ni.OperationalStatus != OperationalStatus.Up)
                continue;
            if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel)
                continue;

            var desc = (ni.Description + " " + ni.Name).ToLowerInvariant();
            bool looksVirtual = desc.Contains("virtual") || desc.Contains("vmware") ||
                                desc.Contains("hyper-v") || desc.Contains("wsl") ||
                                desc.Contains("vethernet") || desc.Contains("docker") ||
                                desc.Contains("tailscale") || desc.Contains("zerotier") ||
                                desc.Contains("loopback");

            var props = ni.GetIPProperties();
            bool hasGateway = props.GatewayAddresses.Any(g =>
                g.Address.AddressFamily == AddressFamily.InterNetwork &&
                !g.Address.Equals(IPAddress.Any));

            foreach (var ua in props.UnicastAddresses)
            {
                if (ua.Address.AddressFamily != AddressFamily.InterNetwork)
                    continue;

                var ipStr = ua.Address.ToString();
                if (ipStr.StartsWith("127.") || ipStr.StartsWith("169.254."))
                    continue;

                int score = 0;
                if (hasGateway) score += 100;
                if (!looksVirtual) score += 50;
                if (ni.NetworkInterfaceType == NetworkInterfaceType.Wireless80211) score += 20;
                else if (ni.NetworkInterfaceType == NetworkInterfaceType.Ethernet) score += 15;
                if (ipStr.StartsWith("192.168.")) score += 10;
                else if (ipStr.StartsWith("10.")) score += 5;

                candidates.Add((ipStr, ni.Name, score));
            }
        }

        var ordered = candidates.OrderByDescending(c => c.score).ToList();
        return new LocalNetworkInfo
        {
            PrimaryIp = ordered.FirstOrDefault().ip ?? "Bulunamadı",
            AdapterName = ordered.FirstOrDefault().name ?? "",
            AllLanIps = ordered.Select(c => c.ip).Distinct().ToList()
        };
    }

    public static async Task<PreflightReport> RunPreflightAsync(CancellationToken ct = default)
    {
        var report = new PreflightReport
        {
            Network = GetLocalNetworkInfo()
        };

        var otaTask = CheckGitHubOtaAsync(report, ct);
        var caTask = CheckSamsungCaAsync(report, ct);
        await Task.WhenAll(otaTask, caTask).ConfigureAwait(false);

        return report;
    }

    private static async Task CheckGitHubOtaAsync(PreflightReport report, CancellationToken ct)
    {
        try
        {
            var url = $"{OtaBaseUrl}/ota-manifest.json?t={DateTimeOffset.UtcNow.ToUnixTimeSeconds()}";
            using var resp = await Http.GetAsync(url, ct).ConfigureAwait(false);
            resp.EnsureSuccessStatusCode();
            var json = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            report.LatestOtaCommit = root.TryGetProperty("commit", out var c) ? (c.GetString() ?? "") : "";
            report.LatestOtaBuiltAt = root.TryGetProperty("builtAt", out var b) ? (b.GetString() ?? "") : "";
            report.GitHubOtaOk = root.TryGetProperty("js", out var j) && !string.IsNullOrWhiteSpace(j.GetString());
        }
        catch (Exception ex)
        {
            report.GitHubOtaOk = false;
            report.GitHubError = ex.Message;
        }
    }

    private static async Task CheckSamsungCaAsync(PreflightReport report, CancellationToken ct)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, SamsungCaBaseUrl);
            using var resp = await Http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            // Any HTTP response (including 404/403 from API root) proves TLS + network path to Samsung CA is open
            report.SamsungCaReachable = true;
            report.SamsungCaNote = $"Erişilebilir (HTTP {(int)resp.StatusCode})";
        }
        catch (Exception ex)
        {
            report.SamsungCaReachable = false;
            report.SamsungCaNote = ex.InnerException?.Message ?? ex.Message;
        }
    }

    public static async Task<bool> CheckTcpPortAsync(string host, int port, int timeoutMs = 2000, CancellationToken ct = default)
    {
        try
        {
            using var client = new TcpClient();
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(timeoutMs);
            await client.ConnectAsync(host, port, cts.Token);
            return client.Connected;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Scans the local /24 subnet(s) in parallel for Samsung Tizen TVs listening on SDB port 26101.
    /// </summary>
    public static async Task<List<string>> ScanForSamsungTvsAsync(
        LocalNetworkInfo netInfo,
        IProgress<string>? statusProgress = null,
        CancellationToken ct = default)
    {
        var found = new List<string>();
        var prefixes = netInfo.AllLanIps
            .Select(ip =>
            {
                var parts = ip.Split('.');
                return parts.Length == 4 ? $"{parts[0]}.{parts[1]}.{parts[2]}" : null;
            })
            .Where(p => p != null)
            .Distinct()
            .Take(2)
            .ToList();

        if (prefixes.Count == 0)
            return found;

        using var sem = new SemaphoreSlim(64);
        var lockObj = new object();

        foreach (var prefix in prefixes)
        {
            statusProgress?.Report($"{prefix}.1 – {prefix}.254 aralığı taranıyor (Port 26101)...");
            var tasks = new List<Task>(254);

            for (int i = 1; i <= 254; i++)
            {
                string ip = $"{prefix}.{i}";
                if (netInfo.AllLanIps.Contains(ip))
                    continue;

                tasks.Add(Task.Run(async () =>
                {
                    await sem.WaitAsync(ct);
                    try
                    {
                        if (await CheckTcpPortAsync(ip, 26101, 450, ct))
                        {
                            lock (lockObj)
                            {
                                found.Add(ip);
                            }
                        }
                    }
                    finally
                    {
                        sem.Release();
                    }
                }, ct));
            }

            try
            {
                await Task.WhenAll(tasks);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }

        return found.OrderBy(ip =>
        {
            var p = ip.Split('.');
            return p.Length == 4 && int.TryParse(p[3], out var last) ? last : 999;
        }).ToList();
    }
}
