import type { IptvAccount } from '../types/iptv';
import { parseIptvInput } from '../services/urlParser';

/**
 * ============================================================================
 * YEREL IPTV HESAP YAPILANDIRMASI (TV'ye derlemeden önce bilgilerini buraya gir)
 * ============================================================================
 * Aşağıdaki M3U_URL satırındaki `username` ve `password` kısımlarını kendi
 * gerçek bilgilerinle değiştirmen yeterli!
 *
 * Uygulama bu linkten sunucu adresini, kullanıcı adını ve şifreni otomatik
 * ayrıştırır; önce hızlı Xtream Codes API (player_api.php) ile bağlanır,
 * gerekirse otomatik M3U Plus moduna geçer.
 *
 * İstersen buraya hiç dokunmadan uygulama içindeki "Hesaplar" menüsünden de
 * linkini yapıştırıp kaydedebilirsin.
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
  const parsed = parseIptvInput(DEFAULT_M3U_URL, 'RealX IPTV (Ana Hesap)');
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
