// 公開と削除。main の先端を親に、main のツリーへこの記事のファイルだけを重ねた1コミットを作り、
// 下書きブランチに置いて build チェックの成功を待ってから、そのブランチのプルリクエストを main にマージする
// （main は ruleset でプルリクエスト経由でしか更新できない）
import { ARTICLE_DIR, BUILD_CHECK, MAIN } from './config.js';
import { draftBranch, isArticleFile, articlePath, assetDir } from './drafts.js';

const decoder = new TextDecoder('utf-8', { fatal: true });

export class PublishError extends Error {
  constructor(kind, message, url) {
    super(message);
    this.kind = kind; // 'conflict' | 'ci' | 'failed'
    this.url = url;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 公開の段階。表示は CI待ち / ビルド中 / 公開済み / 失敗 の4つにまとめる
export const PHASE_LABEL = { committing: 'CI待ち', ci: 'CI待ち', merging: 'CI待ち', deploying: 'ビルド中', verifying: 'ビルド中', published: '公開済み', deleted: '削除済み', failed: '失敗' };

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

// 公開先の先端を親に、changes が返すツリーの変更を重ねた1コミットを作って下書きブランチに置き、build チェックの成功を待ってから、
// そのブランチのプルリクエストを sha 指定の squash でマージし、下書きブランチを消す。公開と削除で共有する。
// changes({ draftTip, targetCommit }) は createTree に渡す [{ path, sha }] を返す（sha: null はそのファイルの削除）
async function land(repo, { slug, message, target, onPhase, check, attempts, changes }) {
  const branch = draftBranch(slug);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    onPhase({ kind: 'committing' });
    const [draftTip, targetTip] = await Promise.all([repo.getRef(branch), repo.getRef(target)]);
    const targetCommit = await repo.getCommit(targetTip);
    const entries = await changes({ draftTip, targetCommit });
    const tree = entries.length ? await repo.createTree(targetCommit.tree, entries) : targetCommit.tree;
    if (tree === targetCommit.tree) return { kind: 'nochange' };
    const commit = await repo.createCommit(message, tree, [targetTip]);
    // 自分の下書きブランチなので置き換えてよい。ただし読んだ後に他で保存されていたら止める
    if ((await repo.getRef(branch)) !== draftTip) throw new PublishError('conflict', '準備中に下書きが別の場所で保存されました');
    if (!(draftTip ? await repo.updateRef(branch, commit, true) : await repo.createRef(branch, commit))) throw new PublishError('conflict', '準備中に下書きが別の場所で保存されました');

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
  throw new PublishError('failed', `公開先（${target}）が ${attempts} 回続けて先に進んだため、マージできませんでした`);
}

// 公開。公開先のツリーへこの記事のファイルだけを重ねる。target は通常 main。テストでは使い捨てのブランチを渡す
export function publish(repo, { slug, title, target = MAIN, onPhase = () => {}, check = {}, attempts = 3 }) {
  return land(repo, {
    slug, target, onPhase, check, attempts,
    message: `docs: 記事「${title}」を公開`,
    async changes({ draftTip, targetCommit }) {
      if (!draftTip) throw new PublishError('conflict', '下書きブランチがありません。先に下書きを保存してください');
      const draftCommit = await repo.getCommit(draftTip);
      const mergeBase = await repo.mergeBase(target, draftBranch(slug));
      const [draftFiles, targetFiles, baseFiles] = await Promise.all([
        repo.listFiles(draftCommit.tree),
        repo.listFiles(targetCommit.tree),
        repo.getCommit(mergeBase).then((c) => repo.listFiles(c.tree)),
      ]).then((lists) => lists.map((l) => bySha(l, slug)));
      // 下書きを作った後に公開版の同じファイルが別の内容に変わっていたら、上書きせずに止める
      const changed = Object.keys(targetFiles).filter((p) => targetFiles[p] !== baseFiles[p] && targetFiles[p] !== draftFiles[p]);
      if (changed.length) throw new PublishError('conflict', `下書きの作成後に公開版が更新されています: ${changed.join(', ')}`);
      return Object.entries(draftFiles).map(([path, sha]) => ({ path, sha }));
    },
  });
}

// 削除で消すファイル。記事の本文と src/assets/<slug>/ の画像のうち、他の記事が参照していないもの
export async function deletionPlan(repo, slug, treeSha) {
  const files = await repo.listFiles(treeSha);
  const own = files.filter((f) => f.path === articlePath(slug) || f.path.startsWith(assetDir(slug))).map((f) => f.path);
  const others = files.filter((f) => f.path.startsWith(`${ARTICLE_DIR}/`) && /\.mdx?$/.test(f.path) && f.path !== articlePath(slug));
  const texts = await Promise.all(others.map(async (f) => decoder.decode(await repo.getBlob(f.sha))));
  // 記事は画像を ../assets/<slug>/<name> で参照する
  const used = (path) => texts.some((t) => t.includes(path.slice('src/'.length)));
  return { remove: own.filter((p) => !used(p)), kept: own.filter(used) };
}

// 公開済みの記事の削除。公開と同じく build を通したコミットのプルリクエストを main にマージする。
// 下書きブランチに未公開の変更があっても、削除のコミットで置き換え、マージ後に消す。
// 途中で失敗したら、下書きブランチを削除を始める前の状態に戻す（なかったなら消す）。他で保存されていたら触らない
export async function deleteArticle(repo, { slug, title, target = MAIN, onPhase = () => {}, check = {}, attempts = 3 }) {
  const branch = draftBranch(slug);
  const before = await repo.getRef(branch);
  const ours = new Set();
  let kept = [];
  try {
    const r = await land(repo, {
      slug, target, check, attempts,
      onPhase: (p) => { if (p.kind === 'ci') ours.add(p.sha); onPhase(p); },
      message: `docs: 記事「${title || slug}」を削除`,
      async changes({ targetCommit }) {
        const plan = await deletionPlan(repo, slug, targetCommit.tree);
        kept = plan.kept;
        return plan.remove.map((path) => ({ path, sha: null }));
      },
    });
    return { ...r, kept };
  } catch (e) {
    const now = await repo.getRef(branch).catch(() => null);
    if (ours.has(now)) await (before ? repo.updateRef(branch, before, true) : repo.deleteRef(branch)).catch(() => {});
    throw e;
  }
}

// Netlify のデプロイが ready になり、記事ページが 200 で（更新なら新しいタイトルで）返るまで待つ。
// gone なら、記事ページが 404 を返すまで待って「削除済み」にする
export async function waitForDeploy(status, { sha, slug, title, gone = false, onPhase = () => {}, interval = 5000, timeout = 1_200_000, wait = sleep, now = Date.now }) {
  const start = now();
  for (;;) {
    const { deploy, page } = await status(gone ? { sha, slug } : { sha, slug, title });
    if (deploy && ['error', 'rejected'].includes(deploy.state)) throw new PublishError('failed', `Netlify のデプロイが失敗しました: ${deploy.error_message ?? deploy.state}`);
    const done = gone ? page?.status === 404 : page?.status === 200 && page.titleFound !== false;
    if (deploy?.state === 'ready' && done) {
      onPhase({ kind: gone ? 'deleted' : 'published', sha });
      return;
    }
    onPhase({ kind: deploy?.state === 'ready' ? 'verifying' : 'deploying', sha, deployState: deploy?.state ?? '待機中' });
    if (now() - start > timeout) throw new PublishError('failed', 'デプロイの完了を確認できませんでした');
    await wait(interval);
  }
}
