// GitHub API の中継。許可ユーザーのセッションでだけ、このリポジトリの決まった API を呼べる
import { REPO, MAIN } from '../../src/config.js';
import { json, requireUser } from '../lib/session.mjs';

const R = `/repos/${REPO}`;
const SHA = '[0-9a-f]{40}';
const REF = '(?:main|draft/[a-z0-9-]+)';
// [メソッド, パス, 本文の検査]。エディタが使う API だけを通す
const ALLOW = [
  ['GET', `${R}/git/ref/heads/${REF}`],
  ['GET', `${R}/git/matching-refs/heads/draft/`],
  ['GET', `${R}/git/commits/${SHA}`],
  ['GET', `${R}/git/trees/${SHA}`],
  ['GET', `${R}/git/blobs/${SHA}`],
  ['GET', `${R}/commits/${SHA}/check-runs`],
  ['GET', `${R}/compare/${REF}\\.\\.\\.${REF}`],
  ['POST', `${R}/git/blobs`],
  ['POST', `${R}/git/trees`],
  ['POST', `${R}/git/commits`],
  ['POST', `${R}/git/refs`, (b) => /^refs\/heads\/draft\/[a-z0-9-]+$/.test(b?.ref)],
  // main は早送り（force: false）でしか動かせない
  ['PATCH', `${R}/git/refs/heads/${MAIN}`, (b) => b?.force === false],
  ['PATCH', `${R}/git/refs/heads/draft/[a-z0-9-]+`],
  ['DELETE', `${R}/git/refs/heads/draft/[a-z0-9-]+`],
].map(([method, path, check]) => ({ method, re: new RegExp(`^${path}$`), check }));

export default async (req) => {
  const session = requireUser(req);
  if (session instanceof Response) return session;
  if (req.method !== 'GET' && req.headers.get('x-editor') !== '1') return json(403, { error: 'x-editor ヘッダーがありません' });
  if (session.exp && session.exp < Date.now() + 60_000) return json(401, { error: 'token_expired' });

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/github/, '');
  const body = req.method === 'GET' || req.method === 'DELETE' ? undefined : await req.text();
  let parsed;
  try { parsed = body ? JSON.parse(body) : undefined; } catch { return json(400, { error: '本文が JSON ではありません' }); }
  const rule = ALLOW.find((r) => r.method === req.method && r.re.test(path));
  if (!rule || (rule.check && !rule.check(parsed))) return json(403, { error: `許可されていない API です: ${req.method} ${path}` });

  const res = await fetch(`https://api.github.com${path}${url.search}`, {
    method: req.method,
    headers: {
      Authorization: `Bearer ${session.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'morixx-dev-editor',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body,
  });
  return new Response(res.status === 204 ? null : await res.arrayBuffer(), { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' } });
};

export const config = { path: '/api/github/*' };
