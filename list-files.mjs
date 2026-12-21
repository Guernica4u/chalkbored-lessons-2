// Writes files.json: every lesson file with its size (second games host, behind chalkbored-lessons).
// Run before each deploy:  node list-files.mjs && npx wrangler deploy
import { closeSync, openSync, readdirSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push([p.split('\\').join('/'), statSync(p).size]);
  }
})('LESSONS');
writeFileSync('files.json', JSON.stringify(files));
console.log(`files.json: ${files.length} files, ${(files.reduce((s, f) => s + f[1], 0) / 1e9).toFixed(2)} GB`);

// data, unityweb, parts) keeps re-checking, so an updated game never mixes old and new files.
const MEDIA = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'mp3', 'ogg', 'wav', 'm4a', 'woff', 'woff2', 'ttf', 'otf', 'swf'];
const lines = [];
for (const ext of MEDIA) lines.push(`/*.${ext}`, '  Cache-Control: public, max-age=86400');
// every lesson file may be read from other pages: the connection check on the main site reads ping.txt and two lesson pages
lines.push('/*', '  Access-Control-Allow-Origin: *');
// Module-012 uses threads, which need an isolated page; this header also works inside Study Hall's cloaked tab
lines.push('/LESSONS/Module-012/*', '  Document-Isolation-Policy: isolate-and-require-corp');
writeFileSync('_headers', lines.join('\n') + '\n');

// packed.json: packed Unity files (gzip, or Unity's brotli). worker.js sends them as they are,
// marked with Content-Encoding, so the browser unpacks them natively instead of Unity's slow
// JavaScript fallback. Only whole files next to a Unity loader: split parts can't be unpacked on
// their own, and other engines unpack their own files.
const packedFiles = {};
const unityDirs = new Map();
const isUnityDir = (dir) => {
  if (!unityDirs.has(dir)) unityDirs.set(dir, readdirSync(dir).some((n) => n === 'UnityLoader.js' || n.endsWith('.loader.js')));
  return unityDirs.get(dir);
};
const head = (p) => { const b = Buffer.alloc(48); const fd = openSync(p, 'r'); readSync(fd, b, 0, 48, 0); closeSync(fd); return b; };
let packed = 0;
for (const [p] of files) {
  if (!/\.(unityweb|gz|br)$/i.test(p) || !isUnityDir(dirname(p))) continue;
  const b = head(p);
  const enc = b[0] === 0x1f && b[1] === 0x8b ? 'gzip'
    : b.toString('latin1').includes('UnityWeb Compressed Content (brotli)') ? 'br' : '';
  if (!enc) continue;
  packedFiles['/' + p] = enc;
  packed++;
}
writeFileSync('packed.json', JSON.stringify(packedFiles, null, 1) + '\n');
console.log(`packed.json: ${packed} packed Unity files; _headers: ${MEDIA.length} cached media types`);
