// エディタのプレビュー描画と本番の astro build を、全記事と fixtures で比べる。
// 1. <article> の HTML がバイト単位で一致すること（ローカル画像の src だけは置き換えて比べる）
// 2. 1280px と 375px の <article> のスクリーンショットが pixelmatch threshold 0.1 で 0px 差であること
// 前提: リポジトリ直下で npm ci、editor/ で npm ci と npm run build を済ませておく。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import sharp from 'sharp';

const EDITOR = fileURLToPath(new URL('../..', import.meta.url));
const REPO = path.join(EDITOR, '..');
const OUT = path.join(EDITOR, 'test-results/parity');
const SITE = path.join(OUT, 'site');
const WIDTHS = [1280, 375];
const IMAGES = { 'parity-image/wide.png': [1200, 500, [40, 120, 200]], 'parity-image/small.png': [64, 48, [200, 80, 30]], 'parity-image/tall.png': [300, 900, [30, 160, 90]], 'parity-image/screen-shot-2026-01-02.png': [800, 450, [120, 60, 160]] };

// 本番と同じソースの複製に fixtures を足し、下書きも公開扱いにしてビルドする
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(SITE, { recursive: true });
for (const entry of ['src', 'public', 'astro.config.mjs', 'package.json', 'tsconfig.json']) fs.cpSync(path.join(REPO, entry), path.join(SITE, entry), { recursive: true });
fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(SITE, 'node_modules'));
const fixtures = path.join(EDITOR, 'test/parity/fixtures');
for (const f of fs.readdirSync(fixtures)) fs.copyFileSync(path.join(fixtures, f), path.join(SITE, 'src/blog', f));
for (const [rel, [width, height, [r, g, b]]] of Object.entries(IMAGES)) {
  const file = path.join(SITE, 'src/assets', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).png().toFile(file);
}
// 本番の記事の画像も含め、src/assets の全画像をプレビューに渡し、本番の webp にも同じバイトを返す
const ASSETS = path.join(SITE, 'src/assets');
const assetFiles = fs.readdirSync(ASSETS, { recursive: true }).filter((rel) => /\.(png|jpe?g|webp|gif)$/i.test(rel));
const previewImages = {};
const byBasename = new Map();
for (const rel of assetFiles) {
  const { width, height } = await sharp(path.join(ASSETS, rel)).metadata();
  previewImages[`src/assets/${rel}`] = { url: `/assets/${rel}`, width, height };
  const base = path.basename(rel).replace(/\.[^.]+$/, '');
  byBasename.set(base, byBasename.has(base) ? null : rel);
}
const articles = fs.readdirSync(path.join(SITE, 'src/blog')).filter((f) => f.endsWith('.mdx')).map((f) => {
  const file = path.join(SITE, 'src/blog', f);
  const source = fs.readFileSync(file, 'utf8').replace(/^draft: true$/m, 'draft: false');
  fs.writeFileSync(file, source);
  return { slug: f.replace(/\.mdx$/, ''), source };
});
execFileSync('npx', ['astro', 'build'], { cwd: SITE, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TZ: 'UTC' } });

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const serve = (port, dirs) => new Promise((ok) => {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    for (const d of dirs) {
      let f = path.join(d, p);
      if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
      if (fs.existsSync(f)) { res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' }); return fs.createReadStream(f).pipe(res); }
    }
    res.writeHead(404); res.end();
  }).listen(port, () => ok(server));
});
const prodServer = await serve(4510, [path.join(SITE, 'dist')]);
const prevServer = await serve(4511, [path.join(EDITOR, 'dist'), path.join(SITE, 'src')]);

// 画像のバイトは両側で同じものを返す（webp 再圧縮の差は描画器の差ではないため）
const fav = new PNG({ width: 32, height: 32 });
for (let i = 0; i < fav.data.length; i += 4) fav.data.set([220, 80, 30, 255], i);
const FAVICON = PNG.sync.write(fav);
const imageBytes = (base) => {
  const rel = byBasename.get(base);
  if (!rel) throw new Error(`本番の画像 ${base} に対応する src/assets のファイルが${rel === null ? '複数あります' : 'ありません'}`);
  return fs.readFileSync(path.join(ASSETS, rel));
};
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const newContext = async (width) => {
  const ctx = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'light' });
  await ctx.route(/google\.com\/s2\/favicons/, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: FAVICON }));
  await ctx.route(/\/_astro\/[^/]+\.webp$/, (r) => r.fulfill({ status: 200, body: imageBytes(r.request().url().match(/\/_astro\/(.+)\.[^./]+\.webp$/)[1]) }));
  return ctx;
};
const ready = (page) => page.waitForFunction(() => {
  const a = document.querySelector('article');
  return a?.querySelector('h1') && document.fonts.status === 'loaded' && [...document.images].every((i) => i.complete && i.naturalWidth > 0);
}, null, { timeout: 30000, polling: 50 }).then(() => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));

const normalize = (html, urls) => urls.reduce((h, u) => h.replaceAll(`src="${u}"`, 'src="IMG"'), html.replace(/src="\/_astro\/[^"]+\.webp"/g, 'src="IMG"'));

async function shoot(ctx, url, setup) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  const rendered = setup ? await setup(page) : null;
  await ready(page);
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: page.viewportSize().width, height: h + 100 });
  await ready(page);
  const png = PNG.sync.read(await page.locator('article').screenshot());
  await page.close();
  return { png, rendered, errors };
}

let failures = 0;
const rows = [];
for (const { slug, source } of articles) {
  const prodFile = fs.readFileSync(path.join(SITE, 'dist/blog', slug, 'index.html'), 'utf8');
  const prodHtml = prodFile.slice(prodFile.indexOf('<article'), prodFile.indexOf('</article>') + '</article>'.length);
  for (const width of WIDTHS) {
    const ctx = await newContext(width);
    const prod = await shoot(ctx, `http://localhost:4510/blog/${slug}/`);
    const prev = await shoot(ctx, 'http://localhost:4511/preview.html?harness', async (page) => {
      await page.waitForFunction(() => window.__render);
      return page.evaluate(([s, src, imgs]) => window.__render(s, src, imgs), [slug, source, previewImages]);
    });
    await ctx.close();
    const r = prev.rendered;
    let htmlSame = false;
    if (r.ok) {
      const a = normalize(prodHtml, []), b = normalize(r.html, Object.values(previewImages).map((i) => i.url));
      htmlSame = a === b;
      if (!htmlSame && width === WIDTHS[0]) {
        fs.writeFileSync(path.join(OUT, `${slug}.prod.html`), a);
        fs.writeFileSync(path.join(OUT, `${slug}.preview.html`), b);
      }
    }
    let px = 'size';
    if (prod.png.width === prev.png.width && prod.png.height === prev.png.height) {
      const diff = new PNG({ width: prod.png.width, height: prod.png.height });
      px = pixelmatch(prod.png.data, prev.png.data, diff.data, prod.png.width, prod.png.height, { threshold: 0.1 });
      if (px) fs.writeFileSync(path.join(OUT, `diff-${slug}-${width}.png`), PNG.sync.write(diff));
    }
    const ok = r.ok && htmlSame && px === 0 && !prev.errors.length;
    if (!ok) failures++;
    rows.push(`${ok ? 'PASS' : 'FAIL'} ${slug} @${width}px html=${r.ok ? (htmlSame ? 'identical' : 'DIFFERENT') : `error: ${r.error}`} pixels=${px} size=${prod.png.width}x${prod.png.height}${prev.errors.length ? ` errors=${prev.errors}` : ''}`);
  }
}
await browser.close();
prodServer.close();
prevServer.close();
console.log(rows.join('\n'));
console.log(`${rows.length - failures}/${rows.length} passed`);
process.exit(failures ? 1 : 0);
