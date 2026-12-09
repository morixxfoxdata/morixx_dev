// 公開の手順を実際の GitHub と GitHub Actions で確かめる。main の代わりに使い捨てのブランチ draft/test-target-* を公開先にする。
// 公開先を feat/editor の先端から作る → 記事の下書きを保存 → 公開（build チェックを待つ）。最初の CI 待ちの間に公開先を進めて、
// 早送りが 422 で拒否され、新しい先端の上で作り直されることも確かめる。最後に使ったブランチを消す。
// 使い方: editor/ で node test/e2e/publish-target.mjs（gh でログイン済みであること）
import { PNG } from 'pngjs';
import { REPO } from '../../src/config.js';
import { createRepo } from '../../src/repo.js';
import { saveDraft, draftBranch } from '../../src/drafts.js';
import { publish } from '../../src/publish.js';
import { gh } from './lib.mjs';

const id = Date.now().toString(36);
const TARGET = `draft/test-target-${id}`;
const SLUG = `test-pub-${id}`;
const TOKEN = gh('auth', 'token');
const request = async (method, path, body) => {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'morixx-dev-editor-e2e' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: res.status === 204 ? null : await res.json() };
};
const repo = createRepo(request);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

const png = new PNG({ width: 640, height: 360 });
for (let i = 0; i < png.data.length; i += 4) png.data.set([37, 99, 235, 255], i);
const TEXT = `---\ntitle: "公開手順のテスト"\ndescription: "使い捨てのブランチに公開する"\npubDate: 2026-12-09\n---\n\n## 画像\n\n![青](../assets/${SLUG}/blue.png)\n`;

try {
  const start = await repo.getRef('feat/editor');
  check('公開先のブランチを作成', await repo.createRef(TARGET, start), `${TARGET} @ ${start.slice(0, 7)}`);
  const saved = await saveDraft(repo, { slug: SLUG, baseCommit: start, branchExists: false, baseText: null, files: {} }, TEXT, [{ path: `src/assets/${SLUG}/blue.png`, bytes: PNG.sync.write(png) }], '公開手順のテスト');
  check('下書きを保存', saved.kind === 'saved', saved.base?.baseCommit.slice(0, 7));

  let moved = null;
  let moving = false;
  const result = await publish(repo, {
    slug: SLUG,
    title: '公開手順のテスト',
    target: TARGET,
    check: { interval: 10_000, appearTimeout: 300_000 },
    onPhase: async (p) => {
      log(`phase ${p.kind}${p.sha ? ` ${p.sha.slice(0, 7)}` : ''}`);
      if (p.kind === 'ci' && !moving) {
        moving = true;
        // 別の公開が先に入った状況を作る
        const tip = await repo.getRef(TARGET);
        const tree = await repo.createTree((await repo.getCommit(tip)).tree, [{ path: `src/blog/${SLUG}-other.txt`, sha: await repo.createBlob('other') }]);
        moved = await repo.createCommit('test: 公開先を先に進める', tree, [tip]);
        await repo.updateRef(TARGET, moved, false);
        log(`moved ${TARGET} to ${moved.slice(0, 7)}`);
      }
    },
  });
  const tip = await repo.getRef(TARGET);
  const commit = (await request('GET', `/commits/${tip}`)).data;
  check('公開先は公開コミットに早送りされた', result.kind === 'merged' && tip === result.sha, tip.slice(0, 7));
  check('公開コミットの親は、先に進められた公開先の先端（作り直しが起きた）', commit.parents.length === 1 && commit.parents[0].sha === moved);
  check('公開コミットの変更はこの記事のファイルだけ', JSON.stringify(commit.files.map((f) => f.filename).sort()) === JSON.stringify([`src/assets/${SLUG}/blue.png`, `src/blog/${SLUG}.mdx`]), commit.files.map((f) => f.filename).join(', '));
  const runs = await repo.checkRuns(tip, 'build');
  check('公開コミットの build チェックは成功', runs.length > 0 && runs.every((r) => r.conclusion === 'success'), runs.map((r) => r.url).join(' '));
  check('下書きブランチは削除された', (await repo.getRef(draftBranch(SLUG))) === null);
} catch (e) {
  failures++;
  log(`ERROR ${e.stack}`);
} finally {
  for (const b of [TARGET, draftBranch(SLUG)]) if (await repo.getRef(b)) await repo.deleteRef(b);
  log(`後片付け後の draft/* ブランチ: ${JSON.stringify((await repo.draftBranches()).map((b) => b.slug))}`);
  process.exit(failures ? 1 : 0);
}
