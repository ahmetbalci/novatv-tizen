import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, rejectUnauthorized: false });

/**
 * Local Dev Proxy Plugin for PC Browser Testing:
 * On Samsung Tizen TV, config.xml grants unrestricted network access (no CORS).
 * On PC browsers during development, IPTV providers rarely send CORS headers and
 * often use self-signed SSL certs or hotlink checks on port :8080.
 */
function iptvDevProxyPlugin(): Plugin {
  return {
    name: 'iptv-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/__iptv_proxy', (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost');
        const targetRaw = parsed.searchParams.get('url');

        if (!targetRaw) {
          res.statusCode = 400;
          res.end('Missing url query parameter');
          return;
        }

        const proxyRequest = (targetUrlStr: string, redirectsLeft: number) => {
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
              'Mozilla/5.0 (SMART-TV; LINUX; Tizen 8.0) AppleWebKit/537.36 (KHTML, like Gecko) 108.0.5359.125/8.0 TV Safari/537.36',
            Accept: '*/*',
          };

          if (req.headers.range) {
            headers.Range = String(req.headers.range);
          }

          const upstream = client.request(
            targetUrl,
            {
              method: req.method || 'GET',
              headers,
              agent: isHttps ? httpsAgent : httpAgent,
              rejectUnauthorized: false,
              timeout: 15000,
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
                proxyRequest(nextUrl, redirectsLeft - 1);
                return;
              }

              const contentType = upRes.headers['content-type'] || 'application/octet-stream';
              const isM3u8 =
                targetUrl.pathname.toLowerCase().endsWith('.m3u8') ||
                contentType.includes('mpegurl') ||
                contentType.includes('vnd.apple.mpegurl');
              const isImage =
                contentType.startsWith('image/') ||
                /\.(jpe?g|png|webp|gif|svg|avif)(\?|$)/i.test(targetUrl.pathname);

              res.setHeader('Access-Control-Allow-Origin', '*');
              res.setHeader('Access-Control-Allow-Headers', '*');
              res.setHeader('Access-Control-Expose-Headers', '*');

              if (isM3u8 && status >= 200 && status < 300) {
                const chunks: Buffer[] = [];
                upRes.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                upRes.on('end', () => {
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
                res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
              } else if (upRes.headers['cache-control']) {
                res.setHeader('Cache-Control', upRes.headers['cache-control']);
              }

              upRes.pipe(res);
              req.on('close', () => {
                upstream.destroy();
              });
            }
          );

          upstream.on('timeout', () => {
            upstream.destroy(new Error('Upstream request timeout'));
          });

          upstream.on('error', (err) => {
            if (!res.headersSent) {
              res.statusCode = 502;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Upstream proxy error', detail: err.message }));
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
