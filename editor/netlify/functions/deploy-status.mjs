// 公開状況。Netlify のデプロイ状態と、記事ページが実際に配信されているかを返す（NETLIFY_TOKEN はサーバー側だけで使う）
import { SITE_URL, SLUG_PATTERN } from '../../src/config.js';
import { json, requireUser } from '../lib/session.mjs';

const pick = (d) => d && { id: d.id, state: d.state, commit_ref: d.commit_ref, branch: d.branch, context: d.context, title: d.title, created_at: d.created_at, published_at: d.published_at, error_message: d.error_message };
const esc = (s) => String(s).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]);

async function deploys() {
  const res = await fetch(`https://api.netlify.com/api/v1/sites/${process.env.NETLIFY_SITE_ID}/deploys?per_page=20`, { headers: { Authorization: `Bearer ${process.env.NETLIFY_TOKEN}`, 'User-Agent': 'morixx-dev-editor' } });
  if (!res.ok) throw new Error(`Netlify API が ${res.status} を返しました`);
  return res.json();
}

export default async (req) => {
  const session = requireUser(req);
  if (session instanceof Response) return session;
  const params = new URL(req.url).searchParams;
  const sha = params.get('sha');
  try {
    const list = await deploys();
    if (!sha) return json(200, { deploys: list.slice(0, 8).map(pick) });
    if (!/^[0-9a-f]{40}$/.test(sha)) return json(400, { error: 'sha が不正です' });
    const deploy = pick(list.find((d) => d.commit_ref === sha)) ?? null;
    let pageStatus = null;
    const slug = params.get('slug');
    if (deploy?.state === 'ready' && slug && SLUG_PATTERN.test(slug)) {
      const res = await fetch(`${SITE_URL}/blog/${slug}/`, { redirect: 'manual', headers: { 'cache-control': 'no-cache' } });
      const title = params.get('title');
      pageStatus = { status: res.status, titleFound: title ? (await res.text()).includes(`<title>${esc(title)} | morixx.dev</title>`) : null };
    }
    return json(200, { deploy, page: pageStatus });
  } catch (e) {
    return json(502, { error: String(e.message) });
  }
};

export const config = { path: '/api/deploy-status' };
