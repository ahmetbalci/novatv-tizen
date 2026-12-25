import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import * as babel from '@babel/core';
import postcssCssVariables from 'postcss-css-variables';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { execSync } from 'node:child_process';
import { URL } from 'node:url';

function readLocalGitCommit(): string {
  const envSha = (process.env.GITHUB_SHA || '').slice(0, 7);
  if (envSha) return envSha;
  try {
    return execSync('git rev-parse --short HEAD').toString().trim() || 'local';
  } catch {
    return 'local';
  }
}

const VERSION_BASE_COMMITS = 18;
function readAppVersion(): string {
  let pkgVersion = '1.0.1';
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    if (pkg.version) pkgVersion = pkg.version;
  } catch {
    // Ignore
  }
  const baseParts = pkgVersion.split('.');
  const majorMinor = `${baseParts[0] || '1'}.${baseParts[1] || '0'}`;
  try {
    const count = Number(execSync('git rev-list --count HEAD').toString().trim());
    if (Number.isFinite(count) && count > VERSION_BASE_COMMITS) {
      return `${majorMinor}.${count - VERSION_BASE_COMMITS}`;
    }
  } catch {
    // Ignore
  }
  return pkgVersion;
}

const APP_COMMIT = readLocalGitCommit();
const APP_VERSION = readAppVersion();

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, rejectUnauthorized: false });

interface CachedImage {
  contentType: string;
  body: Buffer;
  expiresAt: number;
}

const IMAGE_CACHE_MAX = 600;
const IMAGE_CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * Local Dev Proxy Plugin for PC Browser Testing:
 * - Proxies /__iptv_proxy?url=<encoded> cleanly (Xtream API, M3U, HLS, TS, VOD, Images)
 * - Automatically retries 403 image responses with Referer: <origin>/ to bypass hotlink filters
 * - In-memory LRU cache for fast repeated poster/logo renders without blocking slow hosts
 */
function iptvDevProxyPlugin(): Plugin {
  const imageCache = new Map<string, CachedImage>();

  function cacheImage(url: string, contentType: string, body: Buffer) {
    if (body.length === 0 || body.length > 600 * 1024) return;
    if (imageCache.size >= IMAGE_CACHE_MAX) {
      const oldestKey = imageCache.keys().next().value;
      if (oldestKey) imageCache.delete(oldestKey);
    }
    imageCache.set(url, {
      contentType,
      body,
      expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
    });
  }

  return {
    name: 'iptv-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/__iptv_proxy', (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost');
        const targetRaw = parsed.searchParams.get('url');
        const isImgHint = parsed.searchParams.get('kind') === 'img';

        if (!targetRaw) {
          res.statusCode = 400;
          res.end('Missing url query parameter');
          return;
        }

        if (isImgHint) {
          const cached = imageCache.get(targetRaw);
          if (cached && cached.expiresAt > Date.now()) {
            res.statusCode = 200;
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Content-Type', cached.contentType);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.end(cached.body);
            return;
          }
        }

        let clientAborted = false;
        let activeUpstream: http.ClientRequest | null = null;
        req.on('close', () => {
          clientAborted = true;
          if (activeUpstream && !activeUpstream.destroyed) {
            activeUpstream.destroy();
          }
        });

        const proxyRequest = (
          targetUrlStr: string,
          redirectsLeft: number,
          withReferer: boolean
        ) => {
          if (clientAborted) return;

          let targetUrl: URL;
          try {
            targetUrl = new URL(targetUrlStr);
          } catch {
            res.statusCode = 400;
            res.end('Invalid target URL');
            return;
          }

          if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
            res.statusCode = 400;
            res.end('Unsupported protocol');
            return;
          }

          const isHttps = targetUrl.protocol === 'https:';
          const client = isHttps ? https : http;
          const headers: Record<string, string> = {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: isImgHint ? 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' : '*/*',
          };

          if (withReferer) {
            headers.Referer = `${targetUrl.origin}/`;
            headers.Origin = targetUrl.origin;
          }

          if (req.headers.range) {
            headers.Range = String(req.headers.range);
          }

          const timeoutMs = isImgHint ? 12000 : 22000;

          const upstream = client.request(
            targetUrl,
            {
              method: req.method || 'GET',
              headers,
              agent: isHttps ? httpsAgent : httpAgent,
              rejectUnauthorized: false,
              timeout: timeoutMs,
            },
            (upRes) => {
              if (clientAborted) {
                upRes.resume();
                return;
              }

              const status = upRes.statusCode || 502;
              if (
                [301, 302, 303, 307, 308].includes(status) &&
                upRes.headers.location &&
                redirectsLeft > 0
              ) {
                const nextUrl = new URL(upRes.headers.location, targetUrl).toString();
                upRes.resume();
                proxyRequest(nextUrl, redirectsLeft - 1, withReferer);
                return;
              }

              // If hotlink protection returns 403/401 on an image, retry once with Referer header
              if (isImgHint && (status === 403 || status === 401) && !withReferer) {
                upRes.resume();
                proxyRequest(targetUrlStr, redirectsLeft, true);
                return;
              }

              const contentType = upRes.headers['content-type'] || 'application/octet-stream';
              const isM3u8 =
                !isImgHint &&
                (targetUrl.pathname.toLowerCase().endsWith('.m3u8') ||
                  contentType.includes('mpegurl') ||
                  contentType.includes('vnd.apple.mpegurl'));

              res.setHeader('Access-Control-Allow-Origin', '*');
              res.setHeader('Access-Control-Allow-Headers', '*');
              res.setHeader('Access-Control-Expose-Headers', '*');

              if (isImgHint) {
                if (status >= 400 || contentType.includes('text/html')) {
                  upRes.resume();
                  res.statusCode = status >= 400 ? status : 404;
                  res.end();
                  return;
                }

                const chunks: Buffer[] = [];
                upRes.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                upRes.on('end', () => {
                  if (clientAborted) return;
                  const body = Buffer.concat(chunks);
                  if (body.length === 0) {
                    res.statusCode = 404;
                    res.end();
                    return;
                  }
                  const finalContentType =
                    contentType === 'application/octet-stream' ? 'image/jpeg' : contentType;
                  cacheImage(targetRaw, finalContentType, body);
                  res.statusCode = status;
                  res.setHeader('Content-Type', finalContentType);
                  res.setHeader('Content-Length', String(body.length));
                  res.setHeader('Cache-Control', 'public, max-age=86400');
                  res.end(body);
                });
                return;
              }

              if (isM3u8 && status >= 200 && status < 300) {
                const chunks: Buffer[] = [];
                upRes.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                upRes.on('end', () => {
                  if (clientAborted) return;
                  const body = Buffer.concat(chunks).toString('utf8');
                  const rewritten = body
                    .split('\n')
                    .map((line) => {
                      const trimmed = line.trim();
                      if (!trimmed) return line;
                      if (trimmed.startsWith('#')) {
                        return line.replace(/URI="([^"]+)"/g, (_, uri: string) => {
                          const abs = new URL(uri, targetUrl).toString();
                          return `URI="/__iptv_proxy?url=${encodeURIComponent(abs)}"`;
                        });
                      }
                      const abs = new URL(trimmed, targetUrl).toString();
                      return `/__iptv_proxy?url=${encodeURIComponent(abs)}`;
                    })
                    .join('\n');

                  res.statusCode = status;
                  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
                  res.end(rewritten);
                });
                return;
              }

              res.statusCode = status;
              const passHeaders = [
                'content-type',
                'content-length',
                'content-range',
                'accept-ranges',
                'etag',
                'last-modified',
                'cache-control',
              ];
              for (const key of passHeaders) {
                const val = upRes.headers[key];
                if (val !== undefined) {
                  res.setHeader(key, val);
                }
              }

              upRes.pipe(res);
            }
          );

          activeUpstream = upstream;

          upstream.on('timeout', () => {
            upstream.destroy(new Error('Upstream timeout'));
          });

          upstream.on('error', () => {
            if (clientAborted) return;
            if (!res.headersSent) {
              res.statusCode = 502;
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.end();
            } else {
              res.end();
            }
          });

          upstream.end();
        };

        proxyRequest(targetRaw, 6, false);
      });
    },
  };
}

/**
 * Transpiles the final single-file IIFE production bundle down to Chromium 47 (Samsung Tizen 3.0,
 * e.g. 2017 49MU8000) while keeping PC dev server instant and Tizen 8.0 (S90D) unaffected.
 */
function tizenLegacyTranspilePlugin(): Plugin {
  return {
    name: 'tizen-legacy-transpile',
    apply: 'build',
    enforce: 'post',
    async generateBundle(_, bundle) {
      for (const fileName of Object.keys(bundle)) {
        const chunk = bundle[fileName];
        if (chunk.type !== 'chunk' || !fileName.endsWith('.js')) continue;
        const result = await babel.transformAsync(chunk.code, {
          filename: fileName,
          babelrc: false,
          configFile: false,
          compact: true,
          comments: false,
          sourceType: 'script',
          presets: [
            [
              '@babel/preset-env',
              {
                targets: { chrome: '47' },
                modules: false,
              },
            ],
          ],
        });
        if (result?.code) {
          chunk.code = result.code;
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_COMMIT__: JSON.stringify(APP_COMMIT),
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [react(), iptvDevProxyPlugin(), tizenLegacyTranspilePlugin()],
  css: {
    postcss: {
      plugins: [postcssCssVariables({ preserve: true })],
    },
  },
  build: {
    target: 'es2015',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
