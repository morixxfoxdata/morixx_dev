// 公開の手順を実際の GitHub と GitHub Actions で確かめる。main の代わりに使い捨てのブランチ draft/test-base-* を公開先にし、
// draft/test-pr-* から公開先へのプルリクエストを作って sha 指定の squash でマージする（main には触れない）。
// 1件目は公開先を動かさず、プルリクエストを作ってすぐマージする。2件目は最初の CI 待ちの間に公開先を進めて、
// 新しい先端の上で作り直し、同じプルリクエストでマージすることを確かめる。最後に使ったブランチを消し、開いたプルリクエストを閉じる。
// 使い方: editor/ で node test/e2e/publish-target.mjs（gh でログイン済みであること）
import { PNG } from 'pngjs';
import { MAIN, REPO } from '../../src/config.js';
import { createRepo } from '../../src/repo.js';
import { saveDraft, draftBranch } from '../../src/drafts.js';
import { publish } from '../../src/publish.js';
import { gh } from './lib.mjs';

const id = Date.now().toString(36);
const TARGET = `draft/test-base-${id}`;
const TOKEN = gh('auth', 'token');
const request = async (method, path, body) => {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'morixx-dev-editor-e2e' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: res.status === 204 ? null : await res.json() };
};
const repo = createRepo(request);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const owner = REPO.split('/')[0];
const pullsOf = async (slug) => (await request('GET', `/pulls?head=${owner}:${draftBranch(slug)}&base=${TARGET}&state=all`)).data;

const png = new PNG({ width: 640, height: 360 });
for (let i = 0; i < png.data.length; i += 4) png.data.set([37, 99, 235, 255], i);
const slugs = [];

async function publishCase(slug, { moveTarget }) {
  slugs.push(slug);
  const title = `公開手順のテスト ${slug}`;
  const text = `---\ntitle: "${title}"\ndescription: "使い捨てのブランチに公開する"\npubDate: 2026-12-09\n---\n\n## 画像\n\n![青](../assets/${slug}/blue.png)\n`;
  const start = await repo.getRef(TARGET);
  const saved = await saveDraft(repo, { slug, baseCommit: start, branchExists: false, baseText: null, files: {} }, text, [{ path: `src/assets/${slug}/blue.png`, bytes: PNG.sync.write(png) }], title);
  check(`[${slug}] 下書きを保存`, saved.kind === 'saved', saved.base?.baseCommit.slice(0, 7));

  const tested = [];
  let moved = null;
  const result = await publish(repo, {
    slug,
    title,
    target: TARGET,
    check: { interval: 10_000, appearTimeout: 300_000 },
    onPhase: async (p) => {
      log(`[${slug}] phase ${p.kind}${p.sha ? ` ${p.sha.slice(0, 7)}` : ''}`);
      if (p.kind === 'ci') tested.push(p.sha);
      if (p.kind === 'ci' && moveTarget && !moved) {
        moved = 'moving';
        // 別の公開が先にマージされた状況を作る
        const tip = await repo.getRef(TARGET);
        const tree = await repo.createTree((await repo.getCommit(tip)).tree, [{ path: `src/blog/${slug}-other.txt`, sha: await repo.createBlob('other') }]);
        moved = await repo.createCommit('test: 公開先を先に進める', tree, [tip]);
        await repo.updateRef(TARGET, moved, false);
        log(`[${slug}] moved ${TARGET} to ${moved.slice(0, 7)}`);
      }
    },
  });
  const tip = await repo.getRef(TARGET);
  const last = tested.at(-1);
  const commit = (await request('GET', `/commits/${tip}`)).data;
  check(`[${slug}] 公開先の先端はマージの結果のコミット`, result.kind === 'merged' && tip === result.sha, tip.slice(0, 7));
  check(`[${slug}] 公開先の先端のツリーは build を通したコミットのツリーと同じ`, (await repo.getCommit(tip)).tree === (await repo.getCommit(last)).tree, `tested ${last.slice(0, 7)}`);
  check(`[${slug}] 公開先の先端の親は1つで、${moveTarget ? '先に進められた先端（作り直しが起きた）' : '公開前の先端'}`, commit.parents.length === 1 && commit.parents[0].sha === (moveTarget ? moved : start));
  check(`[${slug}] 作り直しの回数`, tested.length === (moveTarget ? 2 : 1), `${tested.length} 回`);
  check(`[${slug}] コミットメッセージは公開のタイトル`, commit.commit.message === `docs: 記事「${title}」を公開`, JSON.stringify(commit.commit.message));
  check(`[${slug}] 変更はこの記事のファイルだけ`, JSON.stringify(commit.files.map((f) => f.filename).sort()) === JSON.stringify([`src/assets/${slug}/blue.png`, `src/blog/${slug}.mdx`]), commit.files.map((f) => f.filename).join(', '));
  // プルリクエストを作ると pull_request の build も同じコミットで走るので、マージの時点で終わっていないものがあってよい
  const runs = await repo.checkRuns(last, 'build');
  check(`[${slug}] 検査したコミットの build は成功し、失敗したものはない`, runs.some((r) => r.conclusion === 'success') && !runs.some((r) => r.status === 'completed' && r.conclusion !== 'success'), runs.map((r) => r.conclusion ?? r.status).join(', '));
  const pulls = await pullsOf(slug);
  check(`[${slug}] プルリクエストは1件で、マージ済み、マージコミットは公開先の先端`, pulls.length === 1 && pulls[0].merged_at && pulls[0].merge_commit_sha === tip, pulls.map((p) => `#${p.number} ${p.state}`).join(', '));
  check(`[${slug}] 下書きブランチは削除された`, (await repo.getRef(draftBranch(slug))) === null);
}

try {
  const start = await repo.getRef(MAIN);
  check('公開先のブランチを main の先端から作成', await repo.createRef(TARGET, start), `${TARGET} @ ${start.slice(0, 7)}`);
  await publishCase(`test-pr-${id}-a`, { moveTarget: false });
  await publishCase(`test-pr-${id}-b`, { moveTarget: true });
} catch (e) {
  failures++;
  log(`ERROR ${e.stack}`);
} finally {
  for (const slug of slugs) {
    for (const p of await pullsOf(slug)) if (p.state === 'open') await request('PATCH', `/pulls/${p.number}`, { state: 'closed' });
  }
  for (const b of [TARGET, ...slugs.map(draftBranch)]) if (await repo.getRef(b)) await repo.deleteRef(b);
  log(`後片付け後の draft/* ブランチ: ${JSON.stringify((await repo.draftBranches()).map((b) => b.slug))}`);
  log(`後片付け後の開いたプルリクエスト: ${JSON.stringify((await request('GET', '/pulls?state=open')).data.map((p) => `#${p.number} ${p.head.ref}`))}`);
  process.exit(failures ? 1 : 0);
}
