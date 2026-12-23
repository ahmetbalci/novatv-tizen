import type { IptvAccount } from '../types/iptv';
import { parseIptvInput } from '../services/urlParser';

/**
 * ============================================================================
 * YEREL IPTV HESAP YAPILANDIRMASI
 * ============================================================================
 * - Public GitHub reposuna şifre göndermeden TV'ye gömmek için proje içinde
 *   `tizen/local-account.txt` dosyası oluşturup içine M3U linkini yazabilirsin
 *   (bu dosya .gitignore içindedir, GitHub'a ASLA gitmez ve tüm OTA
 *   güncellemelerinde korunur!).
 * - Alternatif olarak uygulama içindeki "Hesaplar & Ayarlar" menüsünden
 *   M3U linkini bir kez yapıştırıp kaydedebilirsin (localStorage'da kalıcıdır).
 */
const DEFAULT_M3U_URL =
  'https://vip.realxiptv.xyz:8080/get.php?username=username&password=password&type=m3u_plus&output=ts';

export function isPlaceholderAccount(acc: IptvAccount): boolean {
  if (acc.type === 'demo') return false;
  return (
    acc.username === 'username' ||
    acc.password === 'password' ||
    (acc.m3uUrl?.includes('username=username') ?? false)
  );
}

export function getLocalDefaultAccounts(): IptvAccount[] {
  const injectedUrl =
    typeof window !== 'undefined' && typeof window.__NOVATV_LOCAL_M3U__ === 'string'
      ? window.__NOVATV_LOCAL_M3U__.trim()
      : '';
  const effectiveUrl = injectedUrl || DEFAULT_M3U_URL;

  const parsed = parseIptvInput(effectiveUrl, 'RealX IPTV (Ana Hesap)');
  const primaryAccount: IptvAccount = {
    ...parsed,
    id: 'local-realx-default',
    isLocalConfig: true,
    createdAt: 1,
  };

  const demoAccount: IptvAccount = {
    id: 'demo-novatv',
    name: 'Demo Modu (Canlı, Film & Dizi Önizleme)',
    type: 'demo',
    preferredLiveFormat: 'm3u8',
    isLocalConfig: true,
    createdAt: 0,
  };

  return [primaryAccount, demoAccount];
}
