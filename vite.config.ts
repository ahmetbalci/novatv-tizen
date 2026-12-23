import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { ffmpegMediaPlugin } from './dev/ffmpegMediaPlugin';

/**
 * Local Dev Proxy Plugin for PC Browser Testing:
 * On Samsung Tizen TV, config.xml grants unrestricted network access (no CORS).
 * On PC browsers during development, IPTV providers rarely send CORS headers.
 * This middleware proxies /__iptv_proxy?url=<encoded> cleanly (including redirects,
 * Range requests for MP4/MKV seeking, and streaming chunks for live .ts/.m3u8).
 */
function iptvDevProxyPlugin(): Plugin {
  return {
    name: 'iptv-dev-proxy',
    configureServer(server) {
      // Open FFmpeg connection per browser tab; many IPTV accounts allow only one at a time
      const activeByClient = new Map<string, http.ClientRequest>();

      server.middlewares.use('/__iptv_proxy', (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost');
        const targetRaw = parsed.searchParams.get('url');
        const clientId = parsed.searchParams.get('client') || '';

        if (!targetRaw) {
          res.statusCode = 400;
          res.end('Missing url query parameter');
          return;
        }

        const proxyRequest = (targetUrlStr: string, redirectsLeft: number, retriesLeft: number) => {
          if (res.destroyed) return;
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

          const client = targetUrl.protocol === 'https:' ? https : http;
          const headers: Record<string, string> = {
            'User-Agent': 'NovaTV-Tizen/1.0 (Samsung Tizen 8.0)',
            Accept: '*/*',
          };

          if (req.headers.range) {
            headers.Range = String(req.headers.range);
          }

          const upstream: http.ClientRequest = client.request(
            targetUrl,
            {
              method: req.method || 'GET',
              headers,
              rejectUnauthorized: false,
            },
            (upRes) => {
              const status = upRes.statusCode || 502;
              if (
                [301, 302, 303, 307, 308].includes(status) &&
                upRes.headers.location &&
                redirectsLeft > 0
              ) {
                const nextUrl = new URL(upRes.headers.location, targetUrl).toString();
                upRes.resume();
                proxyRequest(nextUrl, redirectsLeft - 1, retriesLeft);
                return;
              }

              // The provider may need a moment to notice that the previous connection is gone
              if (clientId && retriesLeft > 0 && [401, 403, 429, 458, 503, 509].includes(status)) {
                upRes.resume();
                setTimeout(() => proxyRequest(targetRaw, 5, retriesLeft - 1), 600);
                return;
              }

              const contentType = upRes.headers['content-type'] || 'application/octet-stream';
              const isM3u8 =
                targetUrl.pathname.toLowerCase().endsWith('.m3u8') ||
                contentType.includes('mpegurl') ||
                contentType.includes('vnd.apple.mpegurl');

              res.setHeader('Access-Control-Allow-Origin', '*');
              res.setHeader('Access-Control-Allow-Headers', '*');
              res.setHeader('Access-Control-Expose-Headers', '*');

              if (isM3u8 && status >= 200 && status < 300) {
                const chunks: Buffer[] = [];
                upRes.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                upRes.on('end', () => {
                  const body = Buffer.concat(chunks).toString('utf8');
                  // Rewrite relative & absolute segment URLs inside HLS playlists so hls.js fetches them through the proxy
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
                'cache-control',
              ];
              for (const key of passHeaders) {
                const val = upRes.headers[key];
                if (val !== undefined) {
                  res.setHeader(key, val);
                }
              }

              upRes.pipe(res);
              // 'close' on req fires once the request is read; res tells when the player disconnects
              res.on('close', () => {
                upstream.destroy();
              });
            }
          );

          upstream.on('error', (err) => {
            if (!res.headersSent) {
              res.statusCode = 502;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Upstream proxy error', detail: err.message }));
            } else {
              res.end();
            }
          });

          if (clientId) {
            activeByClient.set(clientId, upstream);
            upstream.on('close', () => {
              if (activeByClient.get(clientId) === upstream) activeByClient.delete(clientId);
            });
          }
          upstream.end();
        };

        const previous = clientId ? activeByClient.get(clientId) : undefined;
        if (previous && !previous.closed) {
          previous.once('close', () => proxyRequest(targetRaw, 5, 4));
          previous.destroy();
        } else {
          proxyRequest(targetRaw, 5, 4);
        }
      });
    },
  };
}

/**
 * Tizen opens the packaged app from local files, where browsers may refuse module scripts.
 * The TV build is therefore a single classic script.
 */
function classicScriptPlugin(): Plugin {
  return {
    name: 'tizen-classic-script',
    enforce: 'post',
    transformIndexHtml: (html) =>
      html
        .replace(/<script type="module" crossorigin/g, '<script defer')
        .replace(/<link rel="stylesheet" crossorigin/g, '<link rel="stylesheet"'),
  };
}

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    react(),
    iptvDevProxyPlugin(),
    ffmpegMediaPlugin(),
    ...(mode === 'tizen' ? [classicScriptPlugin()] : []),
  ],
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    ...(mode === 'tizen' ? { rollupOptions: { output: { format: 'iife' as const } } } : {}),
  },
  server: {
    port: 5173,
    strictPort: true,
    // Building the TV package would otherwise crash a running dev server on Windows (EBUSY)
    watch: { ignored: ['**/dist-tizen/**'] },
  },
}));
