// 実際の GitHub（origin）に対して、netlify dev 上のエディタ画面を操作して確かめる。
// 新規の下書き（画像1枚）を1コミットで作る → 変更なしの保存でコミットが増えない → 自動保存が再読み込み後に復元できる
// → 別の書き手のコミットがあると衝突を表示して上書きしない → 下書きの削除は slug を打ち込むまで押せず、ブランチと自動保存を消す
// → 最後に draft/test-* ブランチが残っていれば消す。
// 画面のスクリーンショットは editor/test-results/e2e/ に保存する。
// 使い方: editor/ で npm run e2e（gh でログイン済みであること。トークンはメモリ上でだけ使う）
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { REPO } from '../../src/config.js';
import { seal, SESSION_COOKIE } from '../../netlify/lib/session.mjs';
import { startDev, openBrowser, gh, ORIGIN, OUT } from './lib.mjs';

const SLUG = `test-e2e-${Date.now().toString(36)}`;
const BRANCH = `draft/${SLUG}`;
const TOKEN = gh('auth', 'token');
const lines = [];
const log = (...a) => { const s = a.join(' '); lines.push(s); console.log(s); };
const api = async (method, path, body) => {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'morixx-dev-editor-e2e' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: res.status === 204 ? null : await res.json() };
};
const refSha = async () => { const r = await api('GET', `/git/ref/heads/${BRANCH}`); return r.status === 200 ? r.data.object.sha : null; };
const fileAt = async (ref, path) => { const r = await api('GET', `/contents/${path}?ref=${ref}`); return Buffer.from(r.data.content, 'base64').toString('utf8'); };
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

const png = new PNG({ width: 1600, height: 900 });
for (let y = 0; y < 900; y++) for (let x = 0; x < 1600; x++) png.data.set(x < 800 ? [37, 99, 235, 255] : [16, 185, 129, 255], (y * 1600 + x) * 4);
const IMAGE = PNG.sync.write(png);
const endKey = process.platform === 'darwin' ? 'Meta+End' : 'Control+End';

const dev = await startDev();
const { browser, context } = await openBrowser();
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const status = () => page.locator('.status').innerText();
const waitStatus = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.status')?.textContent ?? ''), re.source, { timeout: 60000 });
const typeInBody = async (text) => { await page.locator('.cm-content').click(); await page.keyboard.press(endKey); await page.keyboard.type(text); };

try {
  log(`slug: ${SLUG}`);
  log(`origin draft branches before: ${JSON.stringify((await api('GET', '/git/matching-refs/heads/draft/')).data.map((r) => r.ref))}`);
  const mainSha = (await api('GET', '/git/ref/heads/main')).data.object.sha;

  // 1. 新規の下書きを画像1枚つきで保存する
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: '新しい記事' }).click();
  await page.locator('input[name="slug"]').fill(SLUG);
  await page.getByRole('button', { name: '作成' }).click();
  await page.waitForSelector('.cm-editor');
  await page.locator('#fm-title').fill('E2E テスト記事');
  await page.locator('#fm-description').fill('エディタの e2e テストで作る下書き');
  await page.locator('#fm-tags').fill('test, e2e');
  await typeInBody('## はじめに\n\nE2E のテスト本文です。\n\n');
  await page.locator('input[type="file"][multiple]').setInputFiles({ name: 'e2e-shot.png', mimeType: 'image/png', buffer: IMAGE });
  const frame = page.frameLocator('iframe');
  await frame.locator('article img[decoding="async"]').waitFor({ timeout: 30000 });
  check('プレビューの画像は Astro と同じ属性で出る', (await frame.locator('article img[decoding="async"]').evaluate((i) => `${i.getAttribute('width')}x${i.getAttribute('height')} ${i.getAttribute('loading')}`)) === '1600x900 lazy');
  await page.screenshot({ path: `${OUT}/split-view.png` });
  await page.locator('.frontmatter').screenshot({ path: `${OUT}/frontmatter-form.png` });
  await page.getByRole('button', { name: '下書き保存' }).click();
  await waitStatus(/下書きを保存しました/);
  const first = await refSha();
  const cmp = (await api('GET', `/compare/main...${BRANCH}`)).data;
  const commit = (await api('GET', `/commits/${first}`)).data;
  check('下書きブランチに1コミットだけ積まれた', cmp.ahead_by === 1 && commit.parents.length === 1 && commit.parents[0].sha === mainSha, `ahead_by=${cmp.ahead_by}`);
  check('そのコミットに記事と画像の両方が入っている', JSON.stringify(commit.files.map((f) => f.filename).sort()) === JSON.stringify([`src/assets/${SLUG}/e2e-shot.png`, `src/blog/${SLUG}.mdx`]), commit.files.map((f) => `${f.status} ${f.filename}`).join(', '));
  const saved = await fileAt(BRANCH, `src/blog/${SLUG}.mdx`);
  check('本文に相対パスの画像参照が入っている', saved.includes(`](../assets/${SLUG}/e2e-shot.png)`));

  // 2. 開き直して何も変えずに保存してもコミットは増えない
  await page.reload();
  await page.waitForSelector('.cm-editor');
  check('開き直した直後は復元の案内が出ない', (await page.locator('.banner').count()) === 0);
  await page.getByRole('button', { name: '下書き保存' }).click();
  await waitStatus(/変更はありません/);
  check('変更なしの保存ではコミットが増えない', (await refSha()) === first);

  // frontmatter が zod の検査に通らないときは保存しない
  const pubDate = await page.locator('#fm-pubDate').inputValue();
  await page.locator('#fm-pubDate').fill('');
  await page.getByRole('button', { name: '下書き保存' }).click();
  await waitStatus(/保存できません/);
  log(`status: ${(await status()).split('\n').slice(0, 2).join(' / ')}`);
  check('検査に通らない記事は保存されない', (await refSha()) === first);
  await page.locator('#fm-pubDate').fill(pubDate);

  // 3. 自動保存は IndexedDB にだけ入り、再読み込み後に復元できる
  await typeInBody('自動保存の確認用テキスト');
  await page.waitForTimeout(1500);
  check('自動保存でコミットは作られない', (await refSha()) === first);
  await page.reload();
  await page.waitForSelector('.banner');
  log(`banner: ${await page.locator('.banner').innerText()}`);
  await page.getByRole('button', { name: '復元する' }).click();
  const restored = await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('自動保存の確認用テキスト'), null, { timeout: 10000 }).then(() => true, () => false);
  check('再読み込み後に自動保存から復元できる', restored);
  check('復元しただけではコミットされない', (await refSha()) === first);

  // 4. 別の書き手のコミットがあれば衝突を表示し、上書きしない
  const theirs = `${saved}\n別のタブで保存した段落\n`;
  const blob = (await api('POST', '/git/blobs', { content: theirs, encoding: 'utf-8' })).data.sha;
  const tree = (await api('POST', '/git/trees', { base_tree: (await api('GET', `/git/commits/${first}`)).data.tree.sha, tree: [{ path: `src/blog/${SLUG}.mdx`, mode: '100644', type: 'blob', sha: blob }] })).data.sha;
  const other = (await api('POST', '/git/commits', { message: 'test: 別のタブでの保存を再現', tree, parents: [first] })).data.sha;
  await api('PATCH', `/git/refs/heads/${BRANCH}`, { sha: other, force: false });
  await page.getByRole('button', { name: '下書き保存' }).click();
  await waitStatus(/別の場所で更新されています/);
  log(`status: ${await status()}`);
  check('衝突を表示し、ブランチは相手のコミットのまま', (await refSha()) === other);
  check('相手の内容は上書きされていない', (await fileAt(BRANCH, `src/blog/${SLUG}.mdx`)) === theirs);
  await page.screenshot({ path: `${OUT}/conflict.png` });

  // 画面のスクリーンショット（リンクカードの挿入、公開状況、スマートフォン幅）
  await page.getByRole('button', { name: 'リンクカード' }).click();
  await page.locator('input[name="url"]').fill('https://astro.build/');
  await page.locator('input[name="title"]').fill('Astro');
  await page.screenshot({ path: `${OUT}/linkcard-dialog.png` });
  await page.getByRole('button', { name: '挿入' }).click();
  await frame.locator('article .link-card').waitFor({ timeout: 15000 });
  check('リンクカードを挿入するとプレビューに出る', (await frame.locator('article .link-card .link-card-title').innerText()) === 'Astro');
  await page.getByRole('button', { name: '公開状況' }).click();
  await page.locator('.deploys li').first().waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/deploy-panel.png` });
  await page.locator('.status button').click();
  await page.waitForSelector('.banner');
  await page.getByRole('button', { name: '破棄する' }).click();
  const mobile = await (await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', locale: 'ja-JP', storageState: await context.storageState() })).newPage();
  await mobile.goto(page.url());
  await mobile.waitForSelector('.cm-editor');
  await mobile.screenshot({ path: `${OUT}/mobile-edit.png` });
  await mobile.locator('.tabs').getByRole('button', { name: 'プレビュー' }).click();
  await mobile.frameLocator('iframe').locator('article h1').waitFor();
  await mobile.waitForTimeout(500);
  await mobile.screenshot({ path: `${OUT}/mobile-preview.png` });

  const history = (await api('GET', `/commits?sha=${BRANCH}&per_page=5`)).data.map((c) => `${c.sha.slice(0, 7)} ${c.commit.message.split('\n')[0]}`);
  log(`draft branch log (newest first):\n  ${history.join('\n  ')}`);
  check('ブランチの履歴は明示的な保存と再現用のコミットだけ（自動保存のコミットはない）', history[0].endsWith('別のタブでの保存を再現') && history[1].includes('の下書きを保存') && !history[2]?.includes('下書き'));
  check('画面にスクリプトエラーがない', errors.length === 0, errors.join(' | '));

  // 5. 下書きの削除は slug を打ち込むまで押せず、ブランチと自動保存を消す
  await page.goto(`${ORIGIN}/#/edit/${SLUG}`);
  await page.reload();
  await page.waitForSelector('.cm-editor');
  if (await page.locator('.banner').count()) await page.getByRole('button', { name: '破棄する' }).click();
  await typeInBody('削除前の自動保存');
  await page.waitForTimeout(1500);
  check('公開していない記事には「記事を削除」がなく「下書きを削除」だけ', (await page.getByRole('button', { name: '記事を削除' }).count()) === 0 && (await page.getByRole('button', { name: '下書きを削除' }).count()) === 1);
  await page.getByRole('button', { name: '下書きを削除' }).click();
  const submit = page.getByRole('dialog').getByRole('button', { name: '削除する' });
  check('slug を打ち込む前は削除できない', await submit.isDisabled());
  await page.locator('input[name="confirm-slug"]').fill(`${SLUG}x`);
  check('違う slug では削除できない', await submit.isDisabled());
  await page.locator('input[name="confirm-slug"]').fill(SLUG);
  await page.screenshot({ path: `${OUT}/delete-draft-dialog.png` });
  check('slug を打ち込むと削除できる', await submit.isEnabled());
  await submit.click();
  await page.waitForURL((u) => u.hash === '#/', { timeout: 30000 });
  check('下書きブランチが消えた', (await refSha()) === null);
  const leftover = await page.evaluate((path) => new Promise((resolve) => {
    const req = indexedDB.open('morixx-editor', 1);
    req.onsuccess = () => { const all = req.result.transaction('autosave').objectStore('autosave').getAll(); all.onsuccess = () => resolve(all.result.filter((r) => r.path === path).length); };
  }), `src/blog/${SLUG}.mdx`);
  check('この記事の自動保存がすべて消えた', leftover === 0, `${leftover} 件`);
  await page.locator('table').waitFor();
  check('一覧からも消えた', !(await page.locator('table').innerText()).includes(SLUG));
  check('削除の操作でもスクリプトエラーがない', errors.length === 0, errors.join(' | '));

  // 6. 公開済みの記事には「記事を削除」があり、slug を打ち込むまで押せない。キャンセルすれば何も変わらない（本番の記事は消さない）
  const PUBLISHED = 'hello-world';
  const mainBeforeDialog = (await api('GET', '/git/ref/heads/main')).data.object.sha;
  // 同じ slug を前に削除し終えた記録が残っていても、開き直せば消え、保存と公開を止めない
  await page.evaluate((slug) => localStorage.setItem(`publish:${slug}`, JSON.stringify({ kind: 'deleted', action: 'delete', slug, sha: 'a'.repeat(40) })), PUBLISHED);
  await page.goto(`${ORIGIN}/#/edit/${PUBLISHED}`);
  await page.waitForSelector('.cm-editor');
  check('削除し終えた記録は開き直すと消え、保存と公開は押せる', (await page.evaluate((slug) => localStorage.getItem(`publish:${slug}`), PUBLISHED)) === null && (await page.getByRole('button', { name: '下書き保存' }).isEnabled()) && (await page.getByRole('button', { name: '公開', exact: true }).isEnabled()));
  check('公開済みの記事には「記事を削除」がある', (await page.getByRole('button', { name: '記事を削除' }).count()) === 1);
  await page.getByRole('button', { name: '記事を削除' }).click();
  const del = page.getByRole('dialog').getByRole('button', { name: '削除する' });
  check('記事の削除も slug を打ち込む前は押せない', await del.isDisabled());
  await page.locator('input[name="confirm-slug"]').fill(PUBLISHED.toUpperCase());
  check('大文字にした slug では押せない', await del.isDisabled());
  await page.locator('input[name="confirm-slug"]').fill(PUBLISHED);
  check('slug を打ち込むと押せる', await del.isEnabled());
  log(`dialog: ${(await page.getByRole('dialog').innerText()).replace(/\n+/g, ' / ')}`);
  await page.screenshot({ path: `${OUT}/delete-article-dialog.png` });
  await page.getByRole('dialog').getByRole('button', { name: 'キャンセル' }).click();
  check('キャンセルすると main も下書きブランチも変わらない', (await page.getByRole('dialog').count()) === 0 && (await api('GET', '/git/ref/heads/main')).data.object.sha === mainBeforeDialog && (await api('GET', `/git/ref/heads/draft/${PUBLISHED}`)).status === 404);
  check('記事の削除ダイアログでもスクリプトエラーがない', errors.length === 0, errors.join(' | '));

  // 許可リストにないユーザーのセッションは、本物の GitHub トークンを持っていても netlify dev 上の関数で 403 になる
  const stranger = `${SESSION_COOKIE}=${seal({ kind: 'app', uid: 1, login: 'someone-else', token: TOKEN, exp: Date.now() + 3600e3 })}`;
  const denied = [
    await fetch(`${ORIGIN}/api/github`, { method: 'POST', headers: { cookie: stranger, 'x-editor': '1', 'content-type': 'application/json' }, body: JSON.stringify({ method: 'GET', path: `/repos/${REPO}/git/ref/heads/main` }) }),
    await fetch(`${ORIGIN}/api/deploy-status`, { headers: { cookie: stranger } }),
  ];
  check('許可されていないユーザーは中継とデプロイ状況で 403', denied.every((r) => r.status === 403), denied.map((r) => r.status).join(', '));
} catch (e) {
  failures++;
  log(`ERROR ${e.stack}`);
  await page.screenshot({ path: `${OUT}/error.png` }).catch(() => {});
} finally {
  await browser.close();
  dev.stop();
  if (await refSha()) await api('DELETE', `/git/refs/heads/${BRANCH}`);
  check('後片付け: draft ブランチを削除した', (await refSha()) === null);
  log(`origin draft branches after: ${JSON.stringify((await api('GET', '/git/matching-refs/heads/draft/')).data.map((r) => r.ref))}`);
  fs.writeFileSync(`${OUT}/log.txt`, `${lines.join('\n')}\n`);
  process.exit(failures ? 1 : 0);
}
