// ブログを本番と同じ設定でビルドし、プレビュー用の外枠（ヘッダー、フッター、コンパイル済み CSS）を取り出す
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const editor = fileURLToPath(new URL('..', import.meta.url));
const out = path.join(editor, '.blog-dist');
execFileSync('npx', ['astro', 'build', '--outDir', out], { cwd: path.join(editor, '..'), stdio: 'inherit', env: { ...process.env, TZ: 'UTC' } });

const page = fs.readdirSync(path.join(out, 'blog')).map((d) => path.join(out, 'blog', d, 'index.html')).find((f) => fs.existsSync(f));
const html = fs.readFileSync(page, 'utf8');
for (const href of html.match(/\/_astro\/[^"]+\.css/g)) {
  fs.mkdirSync(path.join(editor, 'public/_astro'), { recursive: true });
  fs.copyFileSync(path.join(out, href), path.join(editor, 'public', href));
}
// Chrome は読み込み後に初めて組まれた <strong> に別の書体を選ぶことがあるので、強調の各書体を先に一度組ませておく
const WARM = '<div aria-hidden="true" style="position:absolute;top:0;left:0;opacity:0;pointer-events:none;font-family:ui-sans-serif,system-ui,sans-serif"><strong>Aa</strong><em>Aa</em><strong><em>Aa</em></strong></div>';
const i = html.indexOf('<article'), j = html.indexOf('</article>') + '</article>'.length;
const shell = html.slice(0, i).replace(/<body[^>]*>/, (m) => m + WARM)
  + '<article class="prose prose-lg prose-gray max-w-none"></article>'
  + html.slice(j).replace('</body>', '<script type="module" src="/src/preview/frame.js"></script></body>');
fs.writeFileSync(path.join(editor, 'preview.html'), shell);
console.log(`preview shell from ${path.relative(editor, page)}`);
