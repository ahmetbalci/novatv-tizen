export const OTA_BASE_URL = 'https://ahmetbalci.github.io/novatv-download';
export const OTA_MANIFEST_URL = `${OTA_BASE_URL}/ota-manifest.json`;

export interface OtaManifest {
  version: string;
  commit: string;
  builtAt: string;
  js: string;
  css: string;
}

export interface ActiveOtaState {
  source: 'github-ota' | 'local-bundle' | 'web';
  version: string;
  commit: string;
  builtAt: string;
  remoteBaseUrl: string;
}

declare const __APP_COMMIT__: string | undefined;
declare const __APP_VERSION__: string | undefined;

declare global {
  interface Window {
    __NOVATV_OTA__?: ActiveOtaState;
    __NOVATV_MOUNTED__?: boolean;
    __NOVATV_LOCAL_M3U__?: string;
  }
}

export function getActiveOtaState(): ActiveOtaState {
  if (typeof window !== 'undefined' && window.__NOVATV_OTA__) {
    return window.__NOVATV_OTA__;
  }
  const injectedCommit = typeof __APP_COMMIT__ === 'string' && __APP_COMMIT__ ? __APP_COMMIT__ : 'local';
  const injectedVersion = typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '1.0.1';
  return {
    source: 'web',
    version: injectedVersion,
    commit: injectedCommit,
    builtAt: '',
    remoteBaseUrl: OTA_BASE_URL,
  };
}

export interface OtaCheckResult {
  status: 'up-to-date' | 'update-available' | 'unreachable';
  remote?: OtaManifest;
  error?: string;
}

export async function checkForOtaUpdate(): Promise<OtaCheckResult> {
  const current = getActiveOtaState();
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), 8000);
  try {
    const res = await fetch(`${OTA_MANIFEST_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) {
      return {
        status: 'unreachable',
        error: `GitHub Pages yanıtı: HTTP ${res.status} (Settings → Pages → Source: GitHub Actions açık mı?)`,
      };
    }
    const remote = (await res.json()) as OtaManifest;
    if (!remote?.js || !remote?.commit) {
      return { status: 'unreachable', error: 'Manifest formatı geçersiz.' };
    }
    const isNewer =
      current.commit !== remote.commit ||
      (current.source === 'local-bundle' && Boolean(remote.js));
    return {
      status: isNewer ? 'update-available' : 'up-to-date',
      remote,
    };
  } catch (err) {
    return {
      status: 'unreachable',
      error: err instanceof Error ? err.message : 'GitHub sunucusuna ulaşılamadı.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function applyOtaUpdateNow(): void {
  window.location.reload();
}
