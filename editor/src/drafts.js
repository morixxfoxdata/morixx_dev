// 記事の一覧、読み込み、下書きの保存。下書きは記事ごとのブランチ draft/<slug> に1回の保存で1コミットを積む
import { ARTICLE_DIR, MAIN } from './config.js';
import { parseArticle } from './article.js';

export const draftBranch = (slug) => `draft/${slug}`;
export const articlePath = (slug) => `${ARTICLE_DIR}/${slug}.mdx`;
export const assetDir = (slug) => `src/assets/${slug}/`;
export const ogpDir = (slug) => `public/images/${slug}/`;
// この記事に属するファイル（本文、本文の画像、OGP 画像）
export const isArticleFile = (slug, path) => path === articlePath(slug) || path.startsWith(assetDir(slug)) || path.startsWith(ogpDir(slug));

const decoder = new TextDecoder('utf-8', { fatal: true });
const titleOf = (text) => {
  try { return parseArticle(text).doc?.toJS().title ?? null; } catch { return null; }
};

// 公開済みの記事（main にあるもの）と下書きブランチを合わせた一覧
export async function listArticles(repo) {
  const [mainSha, drafts] = await Promise.all([repo.getRef(MAIN), repo.draftBranches()]);
  const titleIn = async (files, slug) => {
    const entry = files.find((f) => f.path === articlePath(slug));
    return entry ? titleOf(decoder.decode(await repo.getBlob(entry.sha))) : null;
  };
  const mainFiles = await repo.listFiles((await repo.getCommit(mainSha)).tree);
  const slugs = mainFiles.filter((f) => f.path.startsWith(`${ARTICLE_DIR}/`) && f.path.endsWith('.mdx')).map((f) => f.path.slice(ARTICLE_DIR.length + 1, -4));
  const rows = new Map(await Promise.all(slugs.map(async (slug) => [slug, { slug, title: await titleIn(mainFiles, slug), published: true, draft: null }])));
  await Promise.all(drafts.map(async ({ slug, sha }) => {
    const files = await repo.listFiles((await repo.getCommit(sha)).tree);
    const row = rows.get(slug) ?? { slug, title: null, published: false };
    rows.set(slug, { ...row, draft: { sha, title: await titleIn(files, slug) } });
  }));
  return [...rows.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

// 下書きブランチがあればその先端、なければ main の先端を基準に開く
export async function openArticle(repo, slug) {
  const draftSha = await repo.getRef(draftBranch(slug));
  const baseCommit = draftSha ?? (await repo.getRef(MAIN));
  const files = (await repo.listFiles((await repo.getCommit(baseCommit)).tree)).filter((f) => isArticleFile(slug, f.path));
  const entry = files.find((f) => f.path === articlePath(slug));
  if (!entry) throw new Error(`${articlePath(slug)} がありません`);
  const baseText = decoder.decode(await repo.getBlob(entry.sha));
  return {
    slug, baseCommit, branchExists: Boolean(draftSha), baseText,
    files: Object.fromEntries(files.filter((f) => f !== entry).map((f) => [f.path, f.sha])),
  };
}

// 新規記事。ブランチはまだ作らず、初回の保存で main の先端から作る
export const newArticle = async (repo, slug) => ({ slug, baseCommit: await repo.getRef(MAIN), branchExists: false, baseText: null, files: {} });

export async function slugTaken(repo, slug) {
  const [mainSha, draft] = await Promise.all([repo.getRef(MAIN), repo.getRef(draftBranch(slug))]);
  if (draft) return true;
  const files = await repo.listFiles((await repo.getCommit(mainSha)).tree);
  return files.some((f) => f.path === articlePath(slug) || f.path === `${ARTICLE_DIR}/${slug}.md`);
}

export const isDirty = (base, text, pendingImages) => base.baseText !== text || pendingImages.length > 0;

// 1回の保存 = 1コミット。親は開いたときのコミットなので、他で更新されていれば ref の更新が早送りにならず 422 で止まる
// pendingImages: [{ path, bytes }]
export async function saveDraft(repo, base, text, pendingImages, title) {
  if (!isDirty(base, text, pendingImages)) return { kind: 'nochange' };
  const parent = await repo.getCommit(base.baseCommit);
  const files = [{ path: articlePath(base.slug), sha: await repo.createBlob(text) }];
  for (const img of pendingImages) files.push({ path: img.path, sha: await repo.createBlob(img.bytes) });
  const tree = await repo.createTree(parent.tree, files);
  const commit = await repo.createCommit(`docs: 記事「${title || base.slug}」の下書きを保存`, tree, [base.baseCommit]);
  const ok = base.branchExists ? await repo.updateRef(draftBranch(base.slug), commit, false) : await repo.createRef(draftBranch(base.slug), commit);
  if (!ok) return { kind: 'conflict' };
  return {
    kind: 'saved',
    base: { ...base, baseCommit: commit, branchExists: true, baseText: text, files: { ...base.files, ...Object.fromEntries(files.slice(1).map((f) => [f.path, f.sha])) } },
  };
}
