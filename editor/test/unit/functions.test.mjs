import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import github from '../../netlify/functions/github.mjs';
import deployStatus from '../../netlify/functions/deploy-status.mjs';
import auth from '../../netlify/functions/auth.mjs';
import oauthApp from '../../netlify/functions/oauth-app.mjs';
import { seal, SESSION_COOKIE, unseal } from '../../netlify/lib/session.mjs';
import { createRepo } from '../../src/repo.js';
import { listArticles, openArticle, saveDraft } from '../../src/drafts.js';
import { publish, deleteArticle } from '../../src/publish.js';
import { FakeGitHub } from './fake-github.mjs';

const ALLOWED = 1001;
const OTHER = 2002;
const R = '/repos/morixxfoxdata/morixx_dev';
let calls;
let realFetch;

beforeEach(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  process.env.ALLOWED_GITHUB_USER_ID = String(ALLOWED);
  process.env.NETLIFY_SITE_ID = 'site';
  process.env.NETLIFY_TOKEN = 'netlify-token';
  calls = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('login/oauth/access_token')) return Response.json({ access_token: 'new-token', expires_in: 28800, refresh_token: 'new-refresh', refresh_token_expires_in: 15897600 });
    if (String(url).endsWith('/user')) return Response.json({ id: OTHER, login: 'someone-else' });
    return Response.json({ ok: true });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const session = (uid, extra = {}) => `${SESSION_COOKIE}=${seal({ kind: 'app', uid, login: 'u', token: `token-${uid}`, exp: Date.now() + 3600e3, refresh: 'r', refreshExp: Date.now() + 86400e3, ...extra })}`;
const req = (path, { cookie, method = 'GET', body, headers = {} } = {}) => new Request(`http://localhost:8888${path}`, { method, body: body && JSON.stringify(body), headers: { ...(cookie ? { cookie } : {}), ...headers } });
// 中継は POST /api/github に { method, path, body } を送る
const api = (path, { cookie, method = 'GET', body, headers = { 'x-editor': '1' } } = {}) => req('/api/github', { cookie, method: 'POST', body: { method, path, body }, headers });

test('許可ユーザー以外のセッションは中継で 403 になり、GitHub には何も送らない', async () => {
  const res = await github(api(`${R}/git/ref/heads/main`, { cookie: session(OTHER) }));
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test('許可ユーザー以外は書き込み系でも 403', async () => {
  const res = await github(api(`${R}/git/refs/heads/draft/x`, { cookie: session(OTHER), method: 'PATCH', body: { sha: 'a'.repeat(40), force: false } }));
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test('許可ユーザー以外はデプロイ状況も 403', async () => {
  const res = await deployStatus(req('/api/deploy-status', { cookie: session(OTHER) }));
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test('セッションなし、改ざんされたセッションは 401', async () => {
  assert.equal((await github(api(`${R}/git/ref/heads/main`))).status, 401);
  const forged = `${SESSION_COOKIE}=${seal({ uid: ALLOWED, token: 't' }).slice(0, -4)}AAAA`;
  assert.equal((await github(api(`${R}/git/ref/heads/main`, { cookie: forged }))).status, 401);
  assert.equal(calls.length, 0);
});

test('許可ユーザーはトークン付きで GitHub に中継され、結果は { status, data } で返る', async () => {
  const res = await github(api(`${R}/git/ref/heads/main`, { cookie: session(ALLOWED) }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 200, data: { ok: true } });
  assert.equal(calls[0].url, 'https://api.github.com/repos/morixxfoxdata/morixx_dev/git/ref/heads/main');
  assert.equal(calls[0].init.headers.Authorization, `Bearer token-${ALLOWED}`);
});

test('許可ユーザーでも許可リスト外の API は 403', async () => {
  const cookie = session(ALLOWED);
  const denied = [
    api('/repos/someone/else/git/ref/heads/main', { cookie }),
    api('/user/repos', { cookie }),
    api('//evil.example/repos/morixxfoxdata/morixx_dev/git/ref/heads/main', { cookie }),
    api(`${R}/git/refs/heads/main`, { cookie, method: 'DELETE' }),
    api(`${R}/git/refs/heads/main`, { cookie, method: 'PATCH', body: { sha: 'a'.repeat(40), force: true } }),
    // main はプルリクエストのマージでしか動かさない。早送りでも直接の更新は通さない
    api(`${R}/git/refs/heads/main`, { cookie, method: 'PATCH', body: { sha: 'a'.repeat(40), force: false } }),
    api(`${R}/git/refs`, { cookie, method: 'POST', body: { ref: 'refs/heads/main', sha: 'a'.repeat(40) } }),
  ];
  for (const r of denied) assert.equal((await github(r)).status, 403);
  // x-editor ヘッダーのない要求（別サイトからのフォーム送信など）は通さない
  assert.equal((await github(api(`${R}/git/ref/heads/main`, { cookie, headers: {} }))).status, 400);
  assert.equal(calls.length, 0);
});

test('公開用のプルリクエストは draft/<slug> から main へのものだけ探し、作り、sha 指定の squash でだけマージできる', async () => {
  const cookie = session(ALLOWED);
  const sha = 'a'.repeat(40);
  const allowed = [
    api(`${R}/pulls?head=morixxfoxdata%3Adraft%2Fmy-post&base=main`, { cookie }),
    api(`${R}/pulls?base=main&head=morixxfoxdata:draft/my-post`, { cookie }),
    api(`${R}/pulls`, { cookie, method: 'POST', body: { head: 'draft/my-post', base: 'main', title: 't' } }),
    api(`${R}/pulls/12/merge`, { cookie, method: 'PUT', body: { sha, merge_method: 'squash', commit_title: 't', commit_message: '' } }),
  ];
  for (const r of allowed) assert.equal((await github(r)).status, 200);
  assert.deepEqual(calls.map((c) => `${c.init.method} ${c.url}`), [
    `GET https://api.github.com${R}/pulls?head=morixxfoxdata%3Adraft%2Fmy-post&base=main`,
    `GET https://api.github.com${R}/pulls?base=main&head=morixxfoxdata:draft/my-post`,
    `POST https://api.github.com${R}/pulls`,
    `PUT https://api.github.com${R}/pulls/12/merge`,
  ]);

  calls = [];
  const denied = [
    api(`${R}/pulls`, { cookie }),
    api(`${R}/pulls?state=all`, { cookie }),
    api(`${R}/pulls?head=morixxfoxdata:draft/my-post`, { cookie }),
    api(`${R}/pulls?head=morixxfoxdata:draft/my-post&base=draft/x`, { cookie }),
    api(`${R}/pulls?head=morixxfoxdata:feature/x&base=main`, { cookie }),
    api(`${R}/pulls?head=someone:draft/my-post&base=main`, { cookie }),
    api(`${R}/pulls?head=morixxfoxdata:draft/my-post&base=main&state=all`, { cookie }),
    api(`${R}/pulls?head=morixxfoxdata:draft/my-post&base=main&base=x`, { cookie }),
    api(`${R}/pulls?head=morixxfoxdata:draft/my-post&base=main?x=1`, { cookie }),
    api(`${R}/pulls/12`, { cookie }),
    api(`${R}/pulls`, { cookie, method: 'POST', body: { head: 'draft/my-post', base: 'draft/other', title: 't' } }),
    api(`${R}/pulls`, { cookie, method: 'POST', body: { head: 'feature/x', base: 'main', title: 't' } }),
    api(`${R}/pulls`, { cookie, method: 'POST', body: { head: 'xdraft/my-post', base: 'main', title: 't' } }),
    api(`${R}/pulls`, { cookie, method: 'POST', body: { head: 'draft/my-post\nx', base: 'main', title: 't' } }),
    api(`${R}/pulls`, { cookie, method: 'POST', body: { head: 'someone:draft/my-post', base: 'main', title: 't' } }),
    api(`${R}/pulls/12/merge`, { cookie, method: 'PUT', body: { merge_method: 'squash' } }),
    api(`${R}/pulls/12/merge`, { cookie, method: 'PUT', body: { sha, merge_method: 'merge' } }),
    api(`${R}/pulls/12/merge`, { cookie, method: 'PUT', body: { sha: 'zz', merge_method: 'squash' } }),
    api(`${R}/pulls/x/merge`, { cookie, method: 'PUT', body: { sha, merge_method: 'squash' } }),
    api(`${R}/pulls/12`, { cookie, method: 'PATCH', body: { state: 'closed' } }),
    api(`${R}/pulls/12/merge`, { cookie: session(OTHER), method: 'PUT', body: { sha, merge_method: 'squash' } }),
  ];
  for (const r of denied) assert.equal((await github(r)).status, 403);
  assert.equal(calls.length, 0);
});

test('エディタの一覧・保存・公開（作り直しを含む）が送る要求は、すべて中継の許可リストを通る', async () => {
  const gh = new FakeGitHub({ 'src/blog/old.mdx': '---\ntitle: "t"\n---\n' });
  gh.onPush = (ref, sha) => { if (ref.startsWith('draft/')) gh.checks.set(sha, [{ status: 'completed', conclusion: 'success', html_url: 'u' }]); };
  let moved = false;
  gh.onCheckPoll = () => { if (!moved) moved = gh.commitDirect('main', { 'other.txt': 'x' }); };
  const sent = [];
  const repo = createRepo((method, path, body) => { sent.push({ method, path, body }); return gh.request(method, path, body); });
  await listArticles(repo);
  await saveDraft(repo, await openArticle(repo, 'my-post'), '---\ntitle: "n"\n---\n', [{ path: 'src/assets/my-post/a.png', bytes: new Uint8Array([1, 2]) }], 'n');
  assert.equal((await publish(repo, { slug: 'my-post', title: 'n', check: { interval: 0, wait: async () => {} } })).kind, 'merged');
  assert.ok(sent.some((s) => s.method === 'PUT') && sent.filter((s) => s.method === 'POST' && s.path === '/git/commits').length === 3);
  const deleting = sent.length;
  assert.equal((await deleteArticle(repo, { slug: 'my-post', title: 'n', check: { interval: 0, wait: async () => {} } })).kind, 'merged');
  assert.deepEqual(sent.slice(deleting).find((s) => s.path === '/git/trees').body.tree.map(({ path, sha }) => [path, sha]), [['src/blog/my-post.mdx', null], ['src/assets/my-post/a.png', null]]);
  assert.ok(!gh.filesOf('main')['src/blog/my-post.mdx']);

  const cookie = session(ALLOWED);
  for (const s of sent) assert.equal((await github(api(`${R}${s.path}`, { cookie, method: s.method, body: s.body }))).status, 200, `${s.method} ${s.path}`);
});

test('ツリーの作成は base_tree へのファイル単位の差分だけ。ファイルの削除は1つの記事の src/blog/<slug>.mdx と src/assets/<slug>/ の中だけ通す', async () => {
  const cookie = session(ALLOWED);
  const base_tree = 'b'.repeat(40);
  const del = (path, type = 'blob') => ({ path, mode: '100644', type, sha: null });
  const add = (path) => ({ path, mode: '100644', type: 'blob', sha: 'c'.repeat(40) });
  const trees = (tree, extra = {}) => api(`${R}/git/trees`, { cookie, method: 'POST', body: { base_tree, tree, ...extra } });
  const allowed = [
    // 公開と下書き保存（追加・更新）はこれまでどおり
    [add('src/blog/my-post.mdx'), add('src/assets/my-post/a.png'), add('public/images/my-post/og.png')],
    // 削除
    [del('src/blog/my-post.mdx'), del('src/assets/my-post/a.png'), del('src/assets/my-post/sub/b.webp')],
    [del('src/assets/my-post/a.png')],
  ];
  for (const tree of allowed) assert.equal((await github(trees(tree))).status, 200, JSON.stringify(tree));
  assert.equal(calls.length, allowed.length);

  calls = [];
  const denied = [
    // 範囲の外
    [del('src/pages/index.astro')],
    [del('src/content.config.ts')],
    [del('astro.config.mjs')],
    [del('.github/workflows/build.yml')],
    [del('public/images/my-post/og.png')],
    [del('editor/netlify/functions/github.mjs')],
    [del('src/blog/my-post.md')],
    [del('src/blog/sub/my-post.mdx')],
    [del('src/blog/My-Post.mdx')],
    [del('src/assets/a.png')],
    // ディレクトリごとの削除、パスの抜け道
    [del('src/blog', 'tree')],
    [del('src/assets/my-post', 'tree')],
    [del('src/assets/my-post/', 'blob')],
    [del('src/assets/my-post/sub', 'tree')],
    [del('src/assets/my-post/../../pages/index.astro')],
    [del('src/assets/my-post/./a.png')],
    [del('src/assets/my-post//a.png')],
    [del('src/assets/../pages/index.astro')],
    [{ path: 'src/assets/my-post/a.png', sha: null }],
    // ディレクトリを別のツリーで置き換えると、中のファイルが消える
    [{ path: 'src/pages', mode: '040000', type: 'tree', sha: 'c'.repeat(40) }],
    [{ path: 'src/blog', mode: '040000', type: 'tree', sha: 'c'.repeat(40) }],
    [add('src/blog/x.mdx'), { path: 'src/assets/my-post', mode: '040000', type: 'tree', sha: 'c'.repeat(40) }],
    [{ path: 'src/blog/x', mode: '160000', type: 'commit', sha: 'c'.repeat(40) }],
    // 2つの記事をまとめて消す
    [del('src/blog/my-post.mdx'), del('src/blog/other.mdx')],
    [del('src/blog/my-post.mdx'), del('src/assets/other/a.png')],
    // 許される削除に範囲外の削除を混ぜる
    [del('src/blog/my-post.mdx'), add('src/blog/x.mdx'), del('src/pages/index.astro')],
  ];
  for (const tree of denied) assert.equal((await github(trees(tree))).status, 403, JSON.stringify(tree));
  // base_tree のないツリーは、ツリー全体の置き換え（記事以外もすべて消える）になるので通さない
  assert.equal((await github(api(`${R}/git/trees`, { cookie, method: 'POST', body: { tree: [add('src/blog/my-post.mdx')] } }))).status, 403);
  assert.equal((await github(trees([add('src/blog/my-post.mdx')], { base_tree: 'main' }))).status, 403);
  assert.equal((await github(api(`${R}/git/trees`, { cookie, method: 'POST', body: { base_tree, tree: 'x' } }))).status, 403);
  assert.equal(calls.length, 0);
});

test('期限切れ間近のトークンは中継せず 401 token_expired を返す', async () => {
  const res = await github(api(`${R}/git/ref/heads/main`, { cookie: session(ALLOWED, { exp: Date.now() + 1000 }) }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'token_expired');
});

test('セッション確認でトークンを更新し、新しいクッキーを返す', async () => {
  const res = await auth(req('/api/auth/session', { cookie: session(ALLOWED, { exp: Date.now() + 60e3 }) }));
  assert.equal(res.status, 200);
  const value = res.headers.get('set-cookie').match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))[1];
  assert.equal(unseal(value).token, 'new-token');
  assert.equal(JSON.parse(calls[0].init.body).grant_type, 'refresh_token');
});

for (const [name, handler, login, callback] of [['GitHub App', auth, '/api/auth/login', '/api/auth/callback'], ['OAuth App', oauthApp, '/api/auth/oauth-app/login', '/api/auth/oauth-app/callback']]) {
  test(`${name}: 許可ユーザー以外がログインしてもセッションを発行しない`, async () => {
    const start = await handler(req(login));
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const stateCookie = start.headers.get('set-cookie').split(';')[0];
    const res = await handler(req(`${callback}?code=c&state=${state}`, { cookie: stateCookie }));
    assert.equal(res.status, 403);
    assert.ok(!(res.headers.get('set-cookie') ?? '').includes(`${SESSION_COOKIE}=`));
  });

  test(`${name}: state が一致しないコールバックは拒否する`, async () => {
    const res = await handler(req(`${callback}?code=c&state=x`, { cookie: 'ed_state_x=y' }));
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0);
  });
}

test('関数の path は Netlify が静的に読めるリテラルで書く', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../../netlify/functions/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) {
    const src = readFileSync(new URL(file, dir), 'utf8');
    const literal = src.match(/export const config = \{ path: (\[(?:\s*'[^']+',?\s*)+\]|'[^']+') \};/);
    assert.ok(literal, `${file}: config.path がリテラルではない`);
    const { config } = await import(new URL(file, dir));
    assert.deepEqual([config.path].flat(), [...literal[1].matchAll(/'([^']+)'/g)].map((m) => m[1]), file);
  }
});
