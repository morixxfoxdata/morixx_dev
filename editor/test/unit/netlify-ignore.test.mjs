// netlify.toml の ignore を、そのままの文字列で一時リポジトリのコミットに対して実行する。終了コード 0 はビルドを省く
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ignore = readFileSync(new URL('../../netlify.toml', import.meta.url), 'utf8').match(/^\s*ignore = '([^']*)'$/m)[1];

const root = mkdtempSync(path.join(tmpdir(), 'netlify-ignore-'));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();
const write = (files) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    writeFileSync(path.join(root, p), text);
  }
};
const commit = (files) => {
  git('checkout', '-q', '--detach', base);
  write(files);
  git('add', '-A');
  git('commit', '-q', '-m', 'c');
  return git('rev-parse', 'HEAD');
};
// Netlify はベースディレクトリ（editor/）で ignore を実行する
const skips = (cached, current) => spawnSync('sh', ['-c', ignore], { cwd: path.join(root, 'editor'), env: { ...process.env, CACHED_COMMIT_REF: cached, COMMIT_REF: current } }).status === 0;

git('init', '-q');
write({ 'editor/src/a.js': '1', 'src/blog/old.mdx': 'old', 'src/components/Header.astro': 'h', 'src/pages/blog/[...slug].astro': 'p', 'public/favicon.svg': 'f', 'package.json': '{}' });
git('add', '-A');
git('commit', '-q', '-m', 'base');
const base = git('rev-parse', 'HEAD');

test.after(() => rmSync(root, { recursive: true, force: true }));

test('記事（本文、本文の画像、OGP 画像）だけの変更ではエディタのビルドを省く', () => {
  const article = commit({ 'src/blog/new.mdx': 'new', 'src/assets/new/a.png': 'png', 'public/images/new/og.png': 'og' });
  assert.equal(skips(base, article), true);
});

for (const [name, file] of [['エディタ', 'editor/src/a.js'], ['ブログのコンポーネント', 'src/components/Header.astro'], ['記事ページのテンプレート', 'src/pages/blog/[...slug].astro'], ['ブログの依存', 'package.json'], ['public の画像以外', 'public/favicon.svg']]) {
  test(`${name}の変更ではエディタをビルドする`, () => {
    assert.equal(skips(base, commit({ [file]: 'changed' })), false);
  });
}

test('前回ビルドしたコミットが無い・同じ・辿れないときはビルドする', () => {
  const article = commit({ 'src/blog/new2.mdx': 'new' });
  assert.equal(skips('', article), false);
  assert.equal(skips(article, article), false);
  assert.equal(skips('f'.repeat(40), article), false);
});
