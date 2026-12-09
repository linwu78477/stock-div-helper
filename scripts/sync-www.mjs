// 把扩展前端同步到 Capacitor 的 www 目录（Android / H5 壳共用同一套页面），避免手工复制产生旧副本
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcJs = path.join(root, 'js');
const outDir = path.join(root, 'app', 'www');
const outJs = path.join(outDir, 'js');

mkdirSync(outJs, { recursive: true });

for (const file of ['popup.html', 'popup.css', 'popup.js']) {
  copyFileSync(path.join(root, file), path.join(outDir, file));
}

const scripts = readdirSync(srcJs).filter(name => name.endsWith('.js'));
for (const name of scripts) {
  copyFileSync(path.join(srcJs, name), path.join(outJs, name));
}
for (const name of readdirSync(outJs)) {
  if (name.endsWith('.js') && !scripts.includes(name)) rmSync(path.join(outJs, name));
}

console.log(`synced ${scripts.length + 3} files -> app/www`);
