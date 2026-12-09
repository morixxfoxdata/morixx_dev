// 公開。main の先端を親に、main のツリーへこの記事のファイルだけを重ねた1コミットを作り、
// 下書きブランチに置いて build チェックの成功を待ってから、そのブランチのプルリクエストを main にマージする
// （main は ruleset でプルリクエスト経由でしか更新できない）
import { BUILD_CHECK, MAIN } from './config.js';
import { draftBranch, isArticleFile } from './drafts.js';

export class PublishError extends Error {
  constructor(kind, message, url) {
    super(message);
    this.kind = kind; // 'conflict' | 'ci' | 'failed'
    this.url = url;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 公開の段階。表示は CI待ち / ビルド中 / 公開済み / 失敗 の4つにまとめる
export const PHASE_LABEL = { committing: 'CI待ち', ci: 'CI待ち', merging: 'CI待ち', deploying: 'ビルド中', verifying: 'ビルド中', published: '公開済み', failed: '失敗' };

async function waitForCheck(repo, sha, { name = BUILD_CHECK, interval = 5000, appearTimeout = 180_000, timeout = 1_200_000, wait = sleep, now = Date.now } = {}) {
  const start = now();
  for (;;) {
    const runs = await repo.checkRuns(sha, name);
    const done = runs.filter((r) => r.status === 'completed');
    if (done.length && done.length === runs.length) {
      const bad = done.find((r) => r.conclusion !== 'success');
      if (bad) throw new PublishError('ci', `ビルド検査（${name}）が失敗しました（${bad.conclusion}）`, bad.url);
      return;
    }
    if (!runs.length && now() - start > appearTimeout) throw new PublishError('ci', `ビルド検査（${name}）が始まりません。.github/workflows/build.yml が公開先のブランチにあるか確認してください`);
    if (now() - start > timeout) throw new PublishError('ci', `ビルド検査（${name}）が時間内に終わりませんでした`, runs[0]?.url);
    await wait(interval);
  }
}

const bySha = (files, slug) => Object.fromEntries(files.filter((f) => isArticleFile(slug, f.path)).map((f) => [f.path, f.sha]));

// target は通常 main。テストでは使い捨てのブランチを渡す
export async function publish(repo, { slug, title, target = MAIN, onPhase = () => {}, check = {}, attempts = 3 }) {
  const branch = draftBranch(slug);
  const message = `docs: 記事「${title}」を公開`;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    onPhase({ kind: 'committing' });
    const [draftTip, targetTip] = await Promise.all([repo.getRef(branch), repo.getRef(target)]);
    if (!draftTip) throw new PublishError('conflict', '下書きブランチがありません。先に下書きを保存してください');
    const [draftCommit, targetCommit] = await Promise.all([repo.getCommit(draftTip), repo.getCommit(targetTip)]);
    const mergeBase = await repo.mergeBase(target, branch);
    const [draftFiles, targetFiles, baseFiles] = await Promise.all([
      repo.listFiles(draftCommit.tree),
      repo.listFiles(targetCommit.tree),
      repo.getCommit(mergeBase).then((c) => repo.listFiles(c.tree)),
    ]).then((lists) => lists.map((l) => bySha(l, slug)));
    // 下書きを作った後に公開版の同じファイルが別の内容に変わっていたら、上書きせずに止める
    const changed = Object.keys(targetFiles).filter((p) => targetFiles[p] !== baseFiles[p] && targetFiles[p] !== draftFiles[p]);
    if (changed.length) throw new PublishError('conflict', `下書きの作成後に公開版が更新されています: ${changed.join(', ')}`);

    const tree = await repo.createTree(targetCommit.tree, Object.entries(draftFiles).map(([path, sha]) => ({ path, sha })));
    if (tree === targetCommit.tree) return { kind: 'nochange' };
    const commit = await repo.createCommit(message, tree, [targetTip]);
    // 自分の下書きブランチなので置き換えてよい。ただし読んだ後に他で保存されていたら止める
    if ((await repo.getRef(branch)) !== draftTip) throw new PublishError('conflict', '公開の準備中に下書きが別の場所で保存されました');
    await repo.updateRef(branch, commit, true);

    onPhase({ kind: 'ci', sha: commit });
    await waitForCheck(repo, commit, check);

    onPhase({ kind: 'merging', sha: commit });
    const pull = (await repo.findPull(branch, target)) ?? (await repo.createPull(branch, target, message));
    // 検査の間に公開先が進んでいたら、新しい先端の上で作り直す
    if ((await repo.getRef(target)) !== targetTip) continue;
    // 親が公開先の先端なので、squash の結果は検査したツリーと同じになる。sha で、検査したコミットが head のときだけマージさせる
    const merged = await repo.mergePull(pull, commit, message);
    await repo.deleteRef(branch);
    return { kind: 'merged', sha: merged };
  }
  throw new PublishError('failed', `公開先（${target}）が ${attempts} 回続けて先に進んだため、公開できませんでした`);
}

// Netlify のデプロイが ready になり、記事ページが 200 で（更新なら新しいタイトルで）返るまで待つ
export async function waitForDeploy(status, { sha, slug, title, onPhase = () => {}, interval = 5000, timeout = 1_200_000, wait = sleep, now = Date.now }) {
  const start = now();
  for (;;) {
    const { deploy, page } = await status({ sha, slug, title });
    if (deploy && ['error', 'rejected'].includes(deploy.state)) throw new PublishError('failed', `Netlify のデプロイが失敗しました: ${deploy.error_message ?? deploy.state}`);
    if (deploy?.state === 'ready' && page?.status === 200 && page.titleFound !== false) {
      onPhase({ kind: 'published', sha });
      return;
    }
    onPhase({ kind: deploy?.state === 'ready' ? 'verifying' : 'deploying', sha, deployState: deploy?.state ?? '待機中' });
    if (now() - start > timeout) throw new PublishError('failed', 'デプロイの完了を確認できませんでした');
    await wait(interval);
  }
}
