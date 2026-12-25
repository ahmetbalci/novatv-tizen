using System.IO;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Windows;
using NovaTVKurulum.Services;

namespace NovaTVKurulum;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        if (e.Args.Any(a => a.Equals("--self-test", StringComparison.OrdinalIgnoreCase)))
        {
            int code = RunSelfTest();
            Shutdown(code);
            return;
        }
        base.OnStartup(e);
    }

    private static int RunSelfTest()
    {
        var reportPath = Path.Combine(Path.GetTempPath(), "novatv-kurulum-selftest.txt");
        var sb = new StringBuilder();
        try
        {
            // 1. Embedded Samsung VD CA certs
            using var authorCa = SamsungCertService.LoadEmbeddedCert("vd_tizen_dev_author_ca.cer");
            using var distCa = SamsungCertService.LoadEmbeddedCert("vd_tizen_dev_public2.crt");
            sb.AppendLine($"[OK] Author CA: {authorCa.Subject}");
            sb.AppendLine($"[OK] Distributor CA: {distCa.Subject}");

            // 2. Network & GitHub OTA & Samsung CA preflight (run off WPF UI SynchronizationContext)
            var preflight = Task.Run(() => NetworkDiagnostics.RunPreflightAsync()).GetAwaiter().GetResult();
            sb.AppendLine($"[OK] Local IP: {preflight.Network.PrimaryIp} ({preflight.Network.AdapterName})");
            sb.AppendLine($"[{(preflight.GitHubOtaOk ? "OK" : "WARN")}] GitHub OTA: commit={preflight.LatestOtaCommit} err={preflight.GitHubError}");
            sb.AppendLine($"[{(preflight.SamsungCaReachable ? "OK" : "WARN")}] Samsung CA: {preflight.SamsungCaNote}");

            // 3. Test WGT XMLDSig generation & cryptographic RSA-SHA512 verification
            using var testRsa = RSA.Create(2048);
            var req = new CertificateRequest("CN=NovaTVSelfTest", testRsa, HashAlgorithmName.SHA512, RSASignaturePadding.Pkcs1);
            using var selfCert = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(30));

            using var loaded = new LoadedSamsungCerts
            {
                AuthorCert = new X509Certificate2(selfCert),
                AuthorCaCert = new X509Certificate2(authorCa),
                DistributorCert = new X509Certificate2(selfCert),
                DistributorCaCert = new X509Certificate2(distCa),
                AuthorizedDuids = new List<string> { "TESTDUID12345" }
            };

            var tmpDir = Path.Combine(Path.GetTempPath(), "novatv-wgt-selftest");
            if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
            Directory.CreateDirectory(Path.Combine(tmpDir, "assets"));
            File.WriteAllText(Path.Combine(tmpDir, "config.xml"), "<widget/>");
            File.WriteAllText(Path.Combine(tmpDir, "index.html"), "<html></html>");
            File.WriteAllText(Path.Combine(tmpDir, "assets", "app.js"), "console.log('ok');");

            WgtPackagerAndSigner.SignPackageDirectory(tmpDir, loaded);

            foreach (var sigFile in new[] { "author-signature.xml", "signature1.xml" })
            {
                var xml = File.ReadAllText(Path.Combine(tmpDir, sigFile), Encoding.UTF8);
                int s1 = xml.IndexOf("<SignedInfo", StringComparison.Ordinal);
                int s2 = xml.IndexOf("</SignedInfo>", StringComparison.Ordinal) + "</SignedInfo>".Length;
                var signedInfo = xml[s1..s2];

                int v1 = xml.IndexOf("<SignatureValue>", StringComparison.Ordinal) + "<SignatureValue>".Length;
                int v2 = xml.IndexOf("</SignatureValue>", StringComparison.Ordinal);
                var sigBytes = Convert.FromBase64String(xml[v1..v2].Replace("\n", "").Replace("\r", "").Trim());

                bool verified = testRsa.VerifyData(Encoding.UTF8.GetBytes(signedInfo), sigBytes, HashAlgorithmName.SHA512, RSASignaturePadding.Pkcs1);
                if (!verified)
                    throw new Exception($"{sigFile} RSA-SHA512 signature verification failed!");
                sb.AppendLine($"[OK] {sigFile} RSA-SHA512 verified=True (len={xml.Length})");
            }

            Directory.Delete(tmpDir, true);
            sb.AppendLine("SELF_TEST_PASSED");
            File.WriteAllText(reportPath, sb.ToString(), Encoding.UTF8);
            return 0;
        }
        catch (Exception ex)
        {
            sb.AppendLine("[FAIL] " + ex);
            File.WriteAllText(reportPath, sb.ToString(), Encoding.UTF8);
            return 1;
        }
    }
}
