// Menyatukan berkas di ui/ menjadi satu modul JavaScript (src/ui.js) yang dibundel Worker.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const out = {};
for (const f of readdirSync(join(root, 'ui')).sort()) {
  const buf = readFileSync(join(root, 'ui', f));
  const type = types[extname(f)] || 'application/octet-stream';
  out[f] = extname(f) === '.png' ? { type, b64: buf.toString('base64') } : { type, body: buf.toString('utf8') };
}
writeFileSync(join(root, 'src', 'ui.js'), '// BERKAS HASIL OLAHAN dari scripts/build-ui.mjs — jangan diedit manual.\nexport const UI = ' + JSON.stringify(out) + ';\n');
console.log('ui.js dibuat:', Object.keys(out).join(', '));
