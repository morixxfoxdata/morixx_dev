import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRepo } from '../../src/repo.js';
import { openArticle, saveDraft, listArticles, draftBranch } from '../../src/drafts.js';
import { publish, deleteArticle, waitForDeploy, PublishError } from '../../src/publish.js';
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

// 本番で起きた不具合の再現: main には ruleset があり、PATCH での直接の更新はルール違反の 422 になる
test('main を直接更新すると ruleset に拒否され、衝突（false）ではなくルール違反のエラーになる', async () => {
  const { gh, repo } = setup();
  const tip = gh.refs.get('main');
  const next = await repo.createCommit('m', gh.commitOf('main').tree, [tip]);
  await assert.rejects(repo.updateRef('main', next, false), (e) => e.kind === 'rule' && e.message.includes('Changes must be made through a pull request'));
  assert.equal(gh.refs.get('main'), tip);
});

const publishRecorded = async (repo, opts = {}) => {
  const phases = [];
  const tested = [];
  const run = publish(repo, { slug: 'x', title: '新記事', check: instantCheck, ...opts, onPhase: (p) => { phases.push(p.kind); if (p.kind === 'ci') tested.push(p.sha); } });
  return { run, phases, tested };
};

test('公開: main は直接動かさず、build が通ったコミットのプルリクエストを squash でマージし、下書きブランチを消す', async () => {
  const { gh, repo } = await savedNewArticle();
  ciPasses(gh);
  const mainBefore = gh.refs.get('main');
  const { run, phases, tested } = await publishRecorded(repo);
  const r = await run;
  assert.equal(r.kind, 'merged');
  assert.equal(gh.refs.get('main'), r.sha);
  assert.deepEqual(gh.commitOf('main').parents, [mainBefore]);
  assert.equal(gh.commitOf('main').tree, gh.objects.get(tested[0]).tree);
  assert.equal(gh.commitOf('main').message, 'docs: 記事「新記事」を公開');
  assert.deepEqual(Object.keys(gh.filesOf('main')).sort(), ['astro.config.mjs', 'src/assets/x/a.png', 'src/blog/old.mdx', 'src/blog/x.mdx']);
  assert.deepEqual(gh.pulls.map(({ head, base, title, merged }) => ({ head, base, title, merged })), [{ head: 'draft/x', base: 'main', title: 'docs: 記事「新記事」を公開', merged: true }]);
  assert.equal(gh.refs.has(draftBranch('x')), false);
  assert.deepEqual(phases, ['committing', 'ci', 'merging']);
});

test('公開: CI 待ちの間に main が進んだら、新しい先端の上で作り直し、同じプルリクエストでマージする', async () => {
  const { gh, repo } = await savedNewArticle();
  ciPasses(gh);
  let moved;
  gh.onCheckPoll = () => { if (!moved) moved = gh.commitDirect('main', { 'other.txt': 'x' }); };
  const { run, phases, tested } = await publishRecorded(repo);
  const r = await run;
  assert.equal(r.kind, 'merged');
  assert.deepEqual(gh.commitOf('main').parents, [moved]);
  assert.equal(gh.commitOf('main').tree, gh.objects.get(tested[1]).tree);
  assert.ok(gh.filesOf('main')['other.txt'] && gh.filesOf('main')['src/blog/x.mdx']);
  assert.equal(gh.pulls.length, 1);
  assert.deepEqual(phases, ['committing', 'ci', 'merging', 'committing', 'ci', 'merging']);
});

// ルール違反、権限不足、マージの拒否は作り直しても直らないので、1回で止めて原因を示す
for (const [name, intercept, kind, says, merges] of [
  ['ruleset がマージを拒否した', (m, route) => m === 'PUT' && route.endsWith('/merge') && { status: 405, data: { message: 'Repository rule violations found\n\nAt least 1 approving review is required by reviewers with write access.\n\n' } }, 'rule', 'approving review', 1],
  ['App に Pull requests の権限がない', (m, route) => m === 'POST' && route === '/pulls' && { status: 403, data: { message: 'Resource not accessible by integration' } }, 'permission', 'Pull requests', 0],
  ['GitHub がマージを拒否した', (m, route) => m === 'PUT' && route.endsWith('/merge') && { status: 405, data: { message: 'Pull Request is not mergeable' } }, 'refused', 'not mergeable', 1],
]) {
  test(`公開: ${name}ときは、やり直さずに止め、main は動かさない`, async () => {
    const { gh, repo } = await savedNewArticle();
    ciPasses(gh);
    gh.intercept = intercept;
    gh.requests = [];
    const mainBefore = gh.refs.get('main');
    const { run, phases } = await publishRecorded(repo);
    await assert.rejects(run, (e) => e.kind === kind && e.message.includes(says));
    assert.equal(gh.refs.get('main'), mainBefore);
    assert.deepEqual(phases, ['committing', 'ci', 'merging']);
    assert.equal(gh.requests.filter((r) => r === 'POST /git/commits').length, 1);
    assert.equal(gh.requests.filter((r) => r.endsWith('/merge')).length, merges);
    assert.ok(gh.refs.has(draftBranch('x')));
  });
}

test('公開: CI 待ちの間に下書きが別の場所で保存されたら、検査していない内容はマージしない', async () => {
  const { gh, repo } = await savedNewArticle();
  ciPasses(gh);
  let theirs;
  gh.onCheckPoll = () => { theirs ??= gh.commitDirect('draft/x', { 'src/blog/x.mdx': `${NEW}別タブ\n` }); };
  const mainBefore = gh.refs.get('main');
  const { run, phases } = await publishRecorded(repo);
  await assert.rejects(run, (e) => e.kind === 'refused' && e.status === 409);
  assert.equal(gh.refs.get('main'), mainBefore);
  assert.equal(gh.refs.get('draft/x'), theirs);
  assert.deepEqual(phases, ['committing', 'ci', 'merging']);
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

// 削除。記事 x（画像2枚）を公開した状態から始める。y は x の画像 shared.png を参照している
const SHARED = { path: 'src/assets/x/shared.png', bytes: new Uint8Array([9, 9, 9]) };
const Y = '---\ntitle: "別記事"\ndescription: "d"\npubDate: 2026-12-09\n---\n\n![共有](../assets/x/shared.png)\n';
async function publishedArticle() {
  const { gh, repo } = await savedNewArticle();
  ciPasses(gh);
  await saveDraft(repo, await openArticle(repo, 'x'), NEW, [SHARED], '新記事');
  await publish(repo, { slug: 'x', title: '新記事', check: instantCheck });
  gh.commitDirect('main', { 'src/blog/y.mdx': Y });
  return { gh, repo };
}
const deleteRecorded = (repo, opts = {}) => {
  const phases = [];
  const tested = [];
  const run = deleteArticle(repo, { slug: 'x', title: '新記事', check: instantCheck, ...opts, onPhase: (p) => { phases.push(p.kind); if (p.kind === 'ci') tested.push(p.sha); } });
  return { run, phases, tested };
};

test('削除: 本文と、他の記事が使っていない画像だけを消すコミットに build を通し、プルリクエストを sha 指定の squash でマージする', async () => {
  const { gh, repo } = await publishedArticle();
  const mainBefore = gh.refs.get('main');
  assert.deepEqual(Object.keys(gh.filesOf('main')).sort(), ['astro.config.mjs', 'src/assets/x/a.png', 'src/assets/x/shared.png', 'src/blog/old.mdx', 'src/blog/x.mdx', 'src/blog/y.mdx']);
  const { run, phases, tested } = deleteRecorded(repo);
  const r = await run;
  assert.equal(r.kind, 'merged');
  assert.deepEqual(r.kept, ['src/assets/x/shared.png']);
  assert.equal(gh.refs.get('main'), r.sha);
  assert.deepEqual(gh.commitOf('main').parents, [mainBefore]);
  assert.equal(gh.commitOf('main').tree, gh.objects.get(tested[0]).tree);
  assert.equal(gh.commitOf('main').message, 'docs: 記事「新記事」を削除');
  assert.deepEqual(Object.keys(gh.filesOf('main')).sort(), ['astro.config.mjs', 'src/assets/x/shared.png', 'src/blog/old.mdx', 'src/blog/y.mdx']);
  assert.deepEqual(gh.pulls.at(-1), { ...gh.pulls.at(-1), head: 'draft/x', base: 'main', title: 'docs: 記事「新記事」を削除', merged: true });
  assert.equal(gh.refs.has('draft/x'), false);
  assert.deepEqual(phases, ['committing', 'ci', 'merging']);
  assert.deepEqual((await listArticles(repo)).map((a) => a.slug), ['old', 'y']);
});

test('削除: 未公開の変更がある下書きブランチは削除のコミットで置き換え、マージ後に消す', async () => {
  const { gh, repo } = await publishedArticle();
  await saveDraft(repo, await openArticle(repo, 'x'), `${NEW}未公開の追記\n`, [], '新記事');
  assert.ok(gh.refs.has('draft/x'));
  const r = await deleteRecorded(repo).run;
  assert.equal(r.kind, 'merged');
  assert.equal(gh.filesOf('main')['src/blog/x.mdx'], undefined);
  assert.equal(gh.refs.has('draft/x'), false);
});

test('削除: CI 待ちの間に main が進んだら、新しい先端の上で作り直し、他の変更を消さない', async () => {
  const { gh, repo } = await publishedArticle();
  let moved;
  gh.onCheckPoll = () => { if (!moved) moved = gh.commitDirect('main', { 'other.txt': 'x' }); };
  const { run, phases, tested } = deleteRecorded(repo);
  await run;
  assert.deepEqual(gh.commitOf('main').parents, [moved]);
  assert.equal(gh.commitOf('main').tree, gh.objects.get(tested[1]).tree);
  assert.ok(gh.filesOf('main')['other.txt'] && !gh.filesOf('main')['src/blog/x.mdx']);
  assert.deepEqual(phases, ['committing', 'ci', 'merging', 'committing', 'ci', 'merging']);
});

test('削除: build チェックが失敗したら main は動かさず、記事は残る', async () => {
  const { gh, repo } = await publishedArticle();
  gh.onPush = (ref, sha) => gh.checks.set(sha, [{ status: 'completed', conclusion: 'failure', html_url: 'https://ci' }]);
  const mainBefore = gh.refs.get('main');
  await assert.rejects(deleteRecorded(repo).run, (e) => e.kind === 'ci');
  assert.equal(gh.refs.get('main'), mainBefore);
  assert.ok(gh.filesOf('main')['src/blog/x.mdx']);
  // 削除のコミットを置いた下書きブランチは消し、開き直すと公開版が出る
  assert.equal(gh.refs.has('draft/x'), false);
  assert.equal((await openArticle(repo, 'x')).baseText, NEW);
});

test('削除: マージを拒否されたら、未公開の下書きブランチを削除の前の状態に戻す', async () => {
  const { gh, repo } = await publishedArticle();
  await saveDraft(repo, await openArticle(repo, 'x'), `${NEW}未公開の追記\n`, [], '新記事');
  const draftBefore = gh.refs.get('draft/x');
  const mainBefore = gh.refs.get('main');
  gh.intercept = (m, route) => m === 'PUT' && route.endsWith('/merge') && { status: 405, data: { message: 'Pull Request is not mergeable' } };
  await assert.rejects(deleteRecorded(repo).run, (e) => e.kind === 'refused');
  assert.equal(gh.refs.get('main'), mainBefore);
  assert.equal(gh.refs.get('draft/x'), draftBefore);
  assert.equal((await openArticle(repo, 'x')).baseText, `${NEW}未公開の追記\n`);
});

test('削除: 失敗したときに下書きブランチが他で保存されていたら、そのまま残す', async () => {
  const { gh, repo } = await publishedArticle();
  let theirs;
  gh.onCheckPoll = () => { theirs ??= gh.commitDirect('draft/x', { 'src/blog/x.mdx': `${NEW}別タブ\n` }); };
  await assert.rejects(deleteRecorded(repo).run, (e) => e.status === 409);
  assert.equal(gh.refs.get('draft/x'), theirs);
  assert.ok(gh.filesOf('main')['src/blog/x.mdx']);
});

test('削除: main に記事がなければ何もしない', async () => {
  const { gh, repo } = setup();
  const mainBefore = gh.refs.get('main');
  assert.equal((await deleteRecorded(repo).run).kind, 'nochange');
  assert.equal(gh.refs.get('main'), mainBefore);
  assert.equal(gh.refs.has('draft/x'), false);
});

test('削除のデプロイ待ち: ready でも記事ページが 200 の間は待ち、404 になってから削除済み', async () => {
  const answers = [{ deploy: { state: 'building' } }, { deploy: { state: 'ready' }, page: { status: 200, titleFound: null } }, { deploy: { state: 'ready' }, page: { status: 404, titleFound: null } }];
  const phases = [];
  const asked = [];
  await waitForDeploy(async (q) => { asked.push(q); return answers.shift(); }, { sha: 's', slug: 'x', title: 't', gone: true, onPhase: (p) => phases.push(p.kind), interval: 0, wait: async () => {} });
  assert.deepEqual(phases, ['deploying', 'verifying', 'deleted']);
  assert.deepEqual(asked[0], { sha: 's', slug: 'x' });
});
