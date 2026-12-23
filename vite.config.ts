import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, rejectUnauthorized: false });

interface CachedImage {
  contentType: string;
  body: Buffer;
  expiresAt: number;
}

const IMAGE_CACHE_MAX = 500;
const IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;
const FAILED_URL_TTL_MS = 60 * 1000;
const DEAD_HOST_COOLDOWN_MS = 45 * 1000;

/**
 * Local Dev Proxy Plugin for PC Browser Testing:
 * - Proxies /__iptv_proxy?url=<encoded> cleanly (Xtream API, M3U, HLS, TS, VOD, Images)
 * - Fast 4s timeout + in-memory LRU cache + dead-host circuit breaker for images so
 *   broken IPTV logo servers NEVER clog Chrome's 6-connection localhost pool.
 */
function iptvDevProxyPlugin(): Plugin {
  const imageCache = new Map<string, CachedImage>();
  const failedImageUrls = new Map<string, number>();
  const hostTimeouts = new Map<string, { count: number; blockedUntil: number }>();
  let loggedFailures = 0;

  function cacheImage(url: string, contentType: string, body: Buffer) {
    if (body.length === 0 || body.length > 350 * 1024) return;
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

        // Instant hit from in-memory image cache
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
          const failedUntil = failedImageUrls.get(targetRaw);
          if (failedUntil && failedUntil > Date.now()) {
            res.statusCode = 404;
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.end();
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

        const proxyRequest = (targetUrlStr: string, redirectsLeft: number) => {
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

          const hostKey = targetUrl.host.toLowerCase();
          if (isImgHint) {
            const hostState = hostTimeouts.get(hostKey);
            if (hostState && hostState.blockedUntil > Date.now()) {
              res.statusCode = 504;
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.end();
              return;
            }
          }

          const isHttps = targetUrl.protocol === 'https:';
          const client = isHttps ? https : http;
          const headers: Record<string, string> = {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: isImgHint ? 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' : '*/*',
          };

          if (req.headers.range) {
            headers.Range = String(req.headers.range);
          }

          const timeoutMs = isImgHint ? 4000 : 18000;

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
                proxyRequest(nextUrl, redirectsLeft - 1);
                return;
              }

              const contentType = upRes.headers['content-type'] || 'application/octet-stream';
              const isM3u8 =
                !isImgHint &&
                (targetUrl.pathname.toLowerCase().endsWith('.m3u8') ||
                  contentType.includes('mpegurl') ||
                  contentType.includes('vnd.apple.mpegurl'));
              const isImage =
                isImgHint ||
                contentType.startsWith('image/') ||
                /\.(jpe?g|png|webp|gif|svg|avif)(\?|$)/i.test(targetUrl.pathname);

              res.setHeader('Access-Control-Allow-Origin', '*');
              res.setHeader('Access-Control-Allow-Headers', '*');
              res.setHeader('Access-Control-Expose-Headers', '*');

              if (isImgHint) {
                // Reset host timeout counter on any prompt HTTP response
                hostTimeouts.delete(hostKey);
                if (status >= 400 || contentType.includes('text/html')) {
                  failedImageUrls.set(targetRaw, Date.now() + FAILED_URL_TTL_MS);
                  if (loggedFailures < 5) {
                    loggedFailures++;
                    console.warn(`[NovaTV Proxy] Image failed (${status}, ${contentType}): ${targetUrl.origin}${targetUrl.pathname}`);
                  }
                  upRes.resume();
                  res.statusCode = 404;
                  res.end();
                  return;
                }

                const chunks: Buffer[] = [];
                upRes.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                upRes.on('end', () => {
                  if (clientAborted) return;
                  const body = Buffer.concat(chunks);
                  if (body.length < 40) {
                    failedImageUrls.set(targetRaw, Date.now() + FAILED_URL_TTL_MS);
                    res.statusCode = 404;
                    res.end();
                    return;
                  }
                  cacheImage(targetRaw, contentType, body);
                  res.statusCode = status;
                  res.setHeader('Content-Type', contentType);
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
              ];
              for (const key of passHeaders) {
                const val = upRes.headers[key];
                if (val !== undefined) {
                  res.setHeader(key, val);
                }
              }

              if (isImage && status >= 200 && status < 300) {
                res.setHeader('Cache-Control', 'public, max-age=86400');
              } else if (upRes.headers['cache-control']) {
                res.setHeader('Cache-Control', upRes.headers['cache-control']);
              }

              upRes.pipe(res);
            }
          );

          activeUpstream = upstream;

          upstream.on('timeout', () => {
            if (isImgHint) {
              const cur = hostTimeouts.get(hostKey) || { count: 0, blockedUntil: 0 };
              cur.count += 1;
              if (cur.count >= 5) {
                cur.blockedUntil = Date.now() + DEAD_HOST_COOLDOWN_MS;
              }
              hostTimeouts.set(hostKey, cur);
              failedImageUrls.set(targetRaw, Date.now() + FAILED_URL_TTL_MS);
            }
            upstream.destroy(new Error('Upstream timeout'));
          });

          upstream.on('error', (err) => {
            if (clientAborted) return;
            if (isImgHint) {
              failedImageUrls.set(targetRaw, Date.now() + FAILED_URL_TTL_MS);
              if (loggedFailures < 5) {
                loggedFailures++;
                console.warn(`[NovaTV Proxy] Image error (${err.message}): ${targetUrl.origin}${targetUrl.pathname}`);
              }
            }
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

        proxyRequest(targetRaw, 5);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), iptvDevProxyPlugin()],
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
