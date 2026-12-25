import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');
const pkgPath = path.join(rootDir, 'package.json');

if (!fs.existsSync(indexHtmlPath)) {
  console.error('[OTA] dist/index.html bulunamadi. Once vite build calistirilmali.');
  process.exit(1);
}

const html = fs.readFileSync(indexHtmlPath, 'utf8');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const jsMatch = html.match(/<script[^>]+src="\.\/(assets\/[^"]+\.js)"/i);
const cssMatch = html.match(/<link[^>]+href="\.\/(assets\/[^"]+\.css)"/i);

if (!jsMatch) {
  console.error('[OTA] dist/index.html icinde JS bundle bulunamadi.');
  process.exit(1);
}

let commit = (process.env.GITHUB_SHA || '').slice(0, 7);
if (!commit) {
  try {
    commit = execSync('git rev-parse --short HEAD', { cwd: rootDir }).toString().trim();
  } catch {
    commit = 'local';
  }
}

// Auto-increment patch version on every commit (base commit 18 -> next commit is v1.0.1, then v1.0.2, ...)
const VERSION_BASE_COMMITS = 18;
function computeAppVersion() {
  const baseParts = (pkg.version || '1.0.0').split('.');
  const majorMinor = `${baseParts[0] || '1'}.${baseParts[1] || '0'}`;
  try {
    const count = Number(execSync('git rev-list --count HEAD', { cwd: rootDir }).toString().trim());
    if (Number.isFinite(count) && count > VERSION_BASE_COMMITS) {
      return `${majorMinor}.${count - VERSION_BASE_COMMITS}`;
    }
  } catch {
    // Fallback to package.json version
  }
  return pkg.version || '1.0.1';
}

const manifest = {
  version: computeAppVersion(),
  commit,
  builtAt: new Date().toISOString(),
  js: jsMatch[1],
  css: cssMatch ? cssMatch[1] : '',
};

fs.writeFileSync(
  path.join(distDir, 'ota-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8'
);

console.log('[OTA] dist/ota-manifest.json olusturuldu:', manifest);
