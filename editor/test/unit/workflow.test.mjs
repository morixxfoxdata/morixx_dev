import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRepo } from '../../src/repo.js';
import { openArticle, saveDraft, listArticles, draftBranch } from '../../src/drafts.js';
import { publish, waitForDeploy, PublishError } from '../../src/publish.js';
import { FakeGitHub } from './fake-github.mjs';

const MDX = '---\ntitle: "既存"\ndescription: "d"\npubDate: 2026-01-01\n---\n\n本文\n';
const setup = () => {
  const gh = new FakeGitHub({ 'src/blog/old.mdx': MDX, 'astro.config.mjs': 'config' });
  return { gh, repo: createRepo(gh.request) };
};
const NEW = '---\ntitle: "新記事"\ndescription: "d"\npubDate: 2026-12-09\n---\n\n![画像](../assets/x/a.png)\n';
const IMG = { path: 'src/assets/x/a.png', bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) };
const instantCheck = { interval: 0, wait: async () => {} };
// draft/** への push で build チェックが成功する GitHub Actions の代わり
const ciPasses = (gh) => { gh.onPush = (ref, sha) => { if (ref.startsWith('draft/')) gh.checks.set(sha, [{ status: 'completed', conclusion: 'success', html_url: 'u' }]); }; };

async function savedNewArticle() {
  const { gh, repo } = setup();
  const r = await saveDraft(repo, await openArticle(repo, 'x'), NEW, [IMG], '新記事');
  return { gh, repo, r };
}

test('新規の下書きは画像と本文を1コミットで draft/<slug> に作る', async () => {
  const { gh, r } = await savedNewArticle();
  assert.equal(r.kind, 'saved');
  const commit = gh.commitOf('draft/x');
  assert.deepEqual(commit.parents, [gh.refs.get('main')]);
  const files = gh.filesOf('draft/x');
  assert.equal(files['src/blog/x.mdx'], NEW);
  assert.ok(files['src/assets/x/a.png']);
  assert.equal(gh.history('draft/x').length, 2);
});

test('開き直して何も変えずに保存してもコミットは増えない', async () => {
  const { gh, repo } = await savedNewArticle();
  const before = gh.refs.get('draft/x');
  const base = await openArticle(repo, 'x');
  assert.equal(base.baseText, NEW);
  assert.deepEqual(Object.keys(base.files), ['src/assets/x/a.png']);
  assert.deepEqual(await saveDraft(repo, base, base.baseText, [], '新記事'), { kind: 'nochange' });
  assert.equal(gh.refs.get('draft/x'), before);
});

test('開いた後に他で保存されていたら衝突を返し、何も上書きしない', async () => {
  const { gh, repo } = await savedNewArticle();
  const base = await openArticle(repo, 'x');
  const theirs = gh.commitDirect('draft/x', { 'src/blog/x.mdx': `${NEW}別タブ\n` });
  const r = await saveDraft(repo, base, `${NEW}自分\n`, [], '新記事');
  assert.equal(r.kind, 'conflict');
  assert.equal(gh.refs.get('draft/x'), theirs);
  assert.equal(gh.filesOf('draft/x')['src/blog/x.mdx'], `${NEW}別タブ\n`);
});

test('同じ slug の下書きを別の場所で先に作られていたら衝突', async () => {
  const { gh, repo } = setup();
  const base = await openArticle(repo, 'x');
  gh.refs.set('draft/x', gh.refs.get('main'));
  assert.equal((await saveDraft(repo, base, NEW, [], 't')).kind, 'conflict');
});

test('一覧は main の記事と下書きを合わせ、main 上の draft: true は公開済みにしない', async () => {
  const gh = new FakeGitHub({ 'src/blog/old.mdx': MDX, 'src/blog/hidden.mdx': MDX.replace('---\n\n', 'draft: true\n---\n\n'), 'astro.config.mjs': 'config' });
  const repo = createRepo(gh.request);
  await saveDraft(repo, await openArticle(repo, 'x'), NEW, [IMG], '新記事');
  assert.deepEqual(await listArticles(repo), [
    { slug: 'hidden', title: '既存', onMain: true, published: false, draft: null },
    { slug: 'old', title: '既存', onMain: true, published: true, draft: null },
    { slug: 'x', title: null, onMain: false, published: false, draft: { sha: (await repo.draftBranches())[0].sha, title: '新記事' } },
  ]);
});

test('公開: main の先端を親にした1コミットを build 成功後に早送りし、下書きブランチを消す', async () => {
  const { gh, repo } = await savedNewArticle();
  ciPasses(gh);
  const mainBefore = gh.refs.get('main');
  const phases = [];
  const r = await publish(repo, { slug: 'x', title: '新記事', onPhase: (p) => phases.push(p.kind), check: instantCheck });
  assert.equal(r.kind, 'merged');
  assert.equal(gh.refs.get('main'), r.sha);
  assert.deepEqual(gh.commitOf('main').parents, [mainBefore]);
  assert.deepEqual(Object.keys(gh.filesOf('main')).sort(), ['astro.config.mjs', 'src/assets/x/a.png', 'src/blog/old.mdx', 'src/blog/x.mdx']);
  assert.equal(gh.refs.has(draftBranch('x')), false);
  assert.deepEqual(phases, ['committing', 'ci', 'merging']);
});

test('公開: CI 待ちの間に main が進んだら、新しい先端の上で作り直す', async () => {
  const { gh, repo } = await savedNewArticle();
  ciPasses(gh);
  let moved;
  gh.onCheckPoll = () => { if (!moved) moved = gh.commitDirect('main', { 'other.txt': 'x' }); };
  const r = await publish(repo, { slug: 'x', title: '新記事', check: instantCheck });
  assert.equal(r.kind, 'merged');
  assert.deepEqual(gh.commitOf('main').parents, [moved]);
  assert.ok(gh.filesOf('main')['other.txt'] && gh.filesOf('main')['src/blog/x.mdx']);
});

test('公開: build チェックが現れなければ失敗にして main は動かさない', async () => {
  const { gh, repo } = await savedNewArticle();
  const mainBefore = gh.refs.get('main');
  let t = 0;
  await assert.rejects(publish(repo, { slug: 'x', title: 't', check: { ...instantCheck, appearTimeout: 10, now: () => (t += 5) } }), (e) => e instanceof PublishError && e.kind === 'ci' && /始まりません/.test(e.message));
  assert.equal(gh.refs.get('main'), mainBefore);
});

test('公開: build チェックが失敗したら main は動かさず、下書きの内容は残る', async () => {
  const { gh, repo } = await savedNewArticle();
  gh.onPush = (ref, sha) => gh.checks.set(sha, [{ status: 'completed', conclusion: 'failure', html_url: 'https://ci' }]);
  const mainBefore = gh.refs.get('main');
  await assert.rejects(publish(repo, { slug: 'x', title: 't', check: instantCheck }), (e) => e.kind === 'ci' && e.url === 'https://ci');
  assert.equal(gh.refs.get('main'), mainBefore);
  assert.equal(gh.filesOf('draft/x')['src/blog/x.mdx'], NEW);
});

test('公開: 下書きの作成後に公開版の記事が変わっていたら衝突にして何も変えない', async () => {
  const { gh, repo } = setup();
  const base = await openArticle(repo, 'old');
  await saveDraft(repo, base, `${MDX}下書きの追記\n`, [], '既存');
  gh.commitDirect('main', { 'src/blog/old.mdx': `${MDX}公開版の修正\n` });
  const before = [gh.refs.get('main'), gh.refs.get('draft/old')];
  await assert.rejects(publish(repo, { slug: 'old', title: '既存', check: instantCheck }), (e) => e.kind === 'conflict');
  assert.deepEqual([gh.refs.get('main'), gh.refs.get('draft/old')], before);
});

test('デプロイ待ち: ready かつ記事ページが 200 で新しいタイトルなら公開済み', async () => {
  const answers = [{ deploy: null }, { deploy: { state: 'building' } }, { deploy: { state: 'ready' }, page: { status: 200, titleFound: false } }, { deploy: { state: 'ready' }, page: { status: 200, titleFound: true } }];
  const phases = [];
  await waitForDeploy(async () => answers.shift(), { sha: 's', slug: 'x', title: 't', onPhase: (p) => phases.push(p.kind), interval: 0, wait: async () => {} });
  assert.deepEqual(phases, ['deploying', 'deploying', 'verifying', 'published']);
});

test('デプロイ待ち: Netlify が error なら失敗', async () => {
  await assert.rejects(waitForDeploy(async () => ({ deploy: { state: 'error', error_message: 'build failed' } }), { sha: 's', slug: 'x', title: 't', interval: 0, wait: async () => {} }), /build failed/);
});
