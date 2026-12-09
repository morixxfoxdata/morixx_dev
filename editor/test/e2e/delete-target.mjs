// 削除の手順を実際の GitHub と GitHub Actions で確かめる。main の代わりに使い捨てのブランチ draft/test-base-* を公開先にし（main には触れない）、
// 画像2枚の記事を公開してから、そのうち1枚を参照する別の記事を公開先に置き、記事を削除する。
// 削除のコミットに build が通り、draft/<slug> から公開先へのプルリクエストが sha 指定の squash でマージされ、
// 本文と参照されていない画像だけが消えることを確かめる。最後に使ったブランチを消し、開いたプルリクエストを閉じる。
// 使い方: editor/ で node test/e2e/delete-target.mjs（gh でログイン済みであること）
import { PNG } from 'pngjs';
import { MAIN, REPO } from '../../src/config.js';
import { createRepo } from '../../src/repo.js';
import { saveDraft, draftBranch } from '../../src/drafts.js';
import { publish, deleteArticle } from '../../src/publish.js';
import { gh } from './lib.mjs';

const id = Date.now().toString(36);
const TARGET = `draft/test-base-${id}`;
const SLUG = `test-del-${id}`;
const OTHER = `test-del-${id}-other`;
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
const filesAt = async (sha) => (await repo.listFiles((await repo.getCommit(sha)).tree)).map((f) => f.path);
const pngOf = (rgb) => {
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...rgb, 255], i);
  return PNG.sync.write(png);
};
const article = (title, body) => `---\ntitle: "${title}"\ndescription: "使い捨てのブランチで削除を試す"\npubDate: 2026-12-09\n---\n\n${body}\n`;
const check_ = { interval: 10_000, appearTimeout: 300_000 };
const phaseLog = (slug) => (p) => log(`[${slug}] phase ${p.kind}${p.sha ? ` ${p.sha.slice(0, 7)}` : ''}`);

try {
  const start = await repo.getRef(MAIN);
  check('公開先のブランチを main の先端から作成', await repo.createRef(TARGET, start), `${TARGET} @ ${start.slice(0, 7)}`);

  // 準備: 画像2枚の記事を公開先に公開し、そのうち shared.png を参照する別の記事を公開先に直接置く
  const title = `削除手順のテスト ${SLUG}`;
  const own = `src/assets/${SLUG}/own.png`;
  const shared = `src/assets/${SLUG}/shared.png`;
  const saved = await saveDraft(repo, { slug: SLUG, baseCommit: start, branchExists: false, baseText: null, files: {} }, article(title, `![赤](../assets/${SLUG}/own.png)\n\n![青](../assets/${SLUG}/shared.png)`), [{ path: own, bytes: pngOf([220, 38, 38]) }, { path: shared, bytes: pngOf([37, 99, 235]) }], title);
  check('記事の下書きを保存', saved.kind === 'saved');
  const pub = await publish(repo, { slug: SLUG, title, target: TARGET, check: check_, onPhase: phaseLog(SLUG) });
  check('記事を公開先に公開', pub.kind === 'merged', pub.sha?.slice(0, 7));
  const tip = await repo.getRef(TARGET);
  const otherTree = await repo.createTree((await repo.getCommit(tip)).tree, [{ path: `src/blog/${OTHER}.mdx`, sha: await repo.createBlob(article(`参照する記事 ${OTHER}`, `![青](../assets/${SLUG}/shared.png)`)) }]);
  const beforeDelete = await repo.createCommit('test: 画像を参照する別の記事を置く', otherTree, [tip]);
  await repo.updateRef(TARGET, beforeDelete, false);
  log(`公開先 ${TARGET} @ ${beforeDelete.slice(0, 7)}: ${(await filesAt(beforeDelete)).filter((p) => p.includes(SLUG)).join(', ')}`);

  // 削除
  const tested = [];
  const result = await deleteArticle(repo, { slug: SLUG, title, target: TARGET, check: check_, onPhase: (p) => { phaseLog(SLUG)(p); if (p.kind === 'ci') tested.push(p.sha); } });
  const after = await repo.getRef(TARGET);
  const commit = (await request('GET', `/commits/${after}`)).data;
  check('公開先の先端は削除のマージの結果', result.kind === 'merged' && after === result.sha, after.slice(0, 7));
  check('公開先の先端のツリーは build を通したコミットのツリーと同じ', (await repo.getCommit(after)).tree === (await repo.getCommit(tested.at(-1))).tree, `tested ${tested.at(-1).slice(0, 7)}`);
  check('親は1つで、削除前の公開先の先端', commit.parents.length === 1 && commit.parents[0].sha === beforeDelete);
  check('コミットメッセージは削除のタイトル', commit.commit.message === `docs: 記事「${title}」を削除`, JSON.stringify(commit.commit.message));
  check('消えたのは本文と参照されていない画像だけ', JSON.stringify(commit.files.map((f) => `${f.status} ${f.filename}`).sort()) === JSON.stringify([`removed ${own}`, `removed src/blog/${SLUG}.mdx`]), commit.files.map((f) => `${f.status} ${f.filename}`).join(', '));
  check('他の記事が参照する画像と、その記事は残る', JSON.stringify(result.kept) === JSON.stringify([shared]) && (await filesAt(after)).includes(shared) && (await filesAt(after)).includes(`src/blog/${OTHER}.mdx`));
  const runs = await repo.checkRuns(tested.at(-1), 'build');
  check('検査したコミットの build は成功し、失敗したものはない', runs.some((r) => r.conclusion === 'success') && !runs.some((r) => r.status === 'completed' && r.conclusion !== 'success'), runs.map((r) => r.conclusion ?? r.status).join(', '));
  const pulls = (await pullsOf(SLUG)).filter((p) => p.title.endsWith('を削除'));
  check('削除のプルリクエストは1件で、マージ済み、マージコミットは公開先の先端', pulls.length === 1 && pulls[0].merged_at && pulls[0].merge_commit_sha === after, pulls.map((p) => `#${p.number} ${p.state}`).join(', '));
  check('下書きブランチは削除された', (await repo.getRef(draftBranch(SLUG))) === null);
} catch (e) {
  failures++;
  log(`ERROR ${e.stack}`);
} finally {
  for (const p of await pullsOf(SLUG)) if (p.state === 'open') await request('PATCH', `/pulls/${p.number}`, { state: 'closed' });
  for (const b of [TARGET, draftBranch(SLUG)]) if (await repo.getRef(b)) await repo.deleteRef(b);
  log(`後片付け後の draft/* ブランチ: ${JSON.stringify((await repo.draftBranches()).map((b) => b.slug))}`);
  log(`後片付け後の開いたプルリクエスト: ${JSON.stringify((await request('GET', '/pulls?state=open')).data.map((p) => `#${p.number} ${p.head.ref}`))}`);
  process.exit(failures ? 1 : 0);
}
