// GitHub API の中継。許可ユーザーのセッションでだけ、このリポジトリの決まった API を呼べる
import { REPO, MAIN } from '../../src/config.js';
import { json, requireUser } from '../lib/session.mjs';

const R = `/repos/${REPO}`;
const SHA = '[0-9a-f]{40}';
const REF = '(?:main|draft/[a-z0-9-]+)';
const DRAFT = /^draft\/[a-z0-9-]+$/;
const DRAFT_HEAD = new RegExp(`^${REPO.split('/')[0]}:draft/[a-z0-9-]+$`);
// ツリーの作成は既存のツリーへの、ファイル（blob）単位の差分（base_tree）だけ。ディレクトリの置き換えや削除は通さない。
// sha: null のファイル削除は、1つの記事の本文 src/blog/<slug>.mdx と画像 src/assets/<slug>/ の中のファイルだけ
const DELETABLE = /^src\/(?:blog\/([a-z0-9-]+)\.mdx|assets\/([a-z0-9-]+)\/.+)$/;
const plainPath = (p) => typeof p === 'string' && !p.split('/').some((seg) => ['', '.', '..'].includes(seg));
const treeCheck = (b) => {
  if (!new RegExp(`^${SHA}$`).test(b?.base_tree) || !Array.isArray(b.tree)) return false;
  const slugs = new Set();
  for (const e of b.tree) {
    if (e?.type !== 'blob') return false;
    if (e.sha !== null) continue;
    const m = plainPath(e.path) && e.path.match(DELETABLE);
    if (!m) return false;
    slugs.add(m[1] ?? m[2]);
  }
  return slugs.size <= 1;
};
// [メソッド, パス, 本文とクエリの検査]。エディタが使う API だけを通す。main はプルリクエストのマージでしか動かせない
const ALLOW = [
  ['GET', `${R}/git/ref/heads/${REF}`],
  ['GET', `${R}/git/matching-refs/heads/draft/`],
  ['GET', `${R}/git/commits/${SHA}`],
  ['GET', `${R}/git/trees/${SHA}`],
  ['GET', `${R}/git/blobs/${SHA}`],
  ['GET', `${R}/commits/${SHA}/check-runs`],
  ['GET', `${R}/compare/${REF}\\.\\.\\.${REF}`],
  ['POST', `${R}/git/blobs`],
  ['POST', `${R}/git/trees`, treeCheck],
  ['POST', `${R}/git/commits`],
  ['POST', `${R}/git/refs`, (b) => /^refs\/heads\/draft\/[a-z0-9-]+$/.test(b?.ref)],
  ['PATCH', `${R}/git/refs/heads/draft/[a-z0-9-]+`],
  ['DELETE', `${R}/git/refs/heads/draft/[a-z0-9-]+`],
  // 公開用のプルリクエストは draft/<slug> から main へのものだけ探し、作る
  ['GET', `${R}/pulls`, (b, q) => [...q.keys()].sort().join() === 'base,head' && q.get('base') === MAIN && DRAFT_HEAD.test(q.get('head'))],
  ['POST', `${R}/pulls`, (b) => b?.base === MAIN && DRAFT.test(b?.head)],
  // マージは検査したコミットを sha で指定した squash だけ
  ['PUT', `${R}/pulls/[0-9]+/merge`, (b) => new RegExp(`^${SHA}$`).test(b?.sha) && b?.merge_method === 'squash'],
].map(([method, path, check]) => ({ method, re: new RegExp(`^${path}$`), check }));

// 本文 { method, path, body } で GitHub API を1回呼び、{ status, data } を返す。
// GitHub 側の 404 なども HTTP 200 の中身として返す（netlify dev は関数の 404/403 を別のパスで再試行してしまうため）
export default async (req) => {
  const session = requireUser(req);
  if (session instanceof Response) return session;
  if (req.method !== 'POST' || req.headers.get('x-editor') !== '1') return json(400, { error: 'POST と x-editor ヘッダーが必要です' });
  if (session.exp && session.exp < Date.now() + 60_000) return json(401, { error: 'token_expired' });

  let call;
  try { call = await req.json(); } catch { return json(400, { error: '本文が JSON ではありません' }); }
  const { method, path, body } = call ?? {};
  const [pathname, ...search] = String(path).split('?');
  const rule = ALLOW.find((r) => r.method === method && r.re.test(pathname));
  if (!rule || (rule.check && !rule.check(body, new URLSearchParams(search.join('?'))))) return json(403, { error: `許可されていない API です: ${method} ${pathname}` });

  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${session.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'morixx-dev-editor',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text.slice(0, 500) }; }
  return json(200, { status: res.status, data }, { 'cache-control': 'no-store' });
};

export const config = { path: '/api/github' };
