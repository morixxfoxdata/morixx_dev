# 記事エディタ（edit.morixx.dev）

ブラウザで MDX 記事を書き、本番と同じ描画でプレビューしながら、下書き保存と公開ができるエディタ。記事の正本は GitHub 上の `.mdx` ファイルで、エディタは GitHub API で読み書きする。

## 仕組み

- **下書き**は記事ごとのブランチ `draft/<slug>` に置く。「下書き保存」1回で1コミット（画像も同じコミット）。親は記事を開いたときのコミットなので、他で更新されていれば ref の更新が早送りにならず 422 になり、上書きせずに衝突を表示する。
- **自動保存**はコミットしない。IndexedDB に「ファイルのパス@開いたときのコミット」をキーに保存し、開き直したときに復元を提案する。
- **公開**は、main の先端を親に、main のツリーへこの記事のファイル（`src/blog/<slug>.mdx`、`src/assets/<slug>/`、`public/images/<slug>/`）を重ねた1コミットを作り、`draft/<slug>` に置いて GitHub Actions の `build` チェック（`.github/workflows/build.yml`）の成功を待つ。そのあと `draft/<slug>` から main へのプルリクエストを探すか作り、main の先端がまだ公開コミットの親であることを確かめてから、`sha` に検査したコミットを指定して squash でマージする（コミットのタイトルは `docs: 記事「<タイトル>」を公開`）。親が main の先端なので、main にできるコミットのツリーは検査したツリーと同じになる。main が先に進んでいたら作り直す（3回まで）。最後に下書きブランチを消す。
  - main はリポジトリの ruleset（`protect-main`）でプルリクエスト経由でしか更新できないため、main を直接動かさない。
  - ルール違反、GitHub App の権限不足、マージの拒否（405/409）では作り直さずに止め、原因と GitHub のメッセージを表示する。下書きブランチとプルリクエストは残るので、原因を直してからもう一度「公開」を押す。
- **削除**は2通り。どちらも slug をそのまま打ち込むまで実行できない。
  - 公開済み（main にある）記事は「記事を削除」。公開と同じ手順で、main の先端を親に `src/blog/<slug>.mdx` と `src/assets/<slug>/` の画像を消した1コミットを `draft/<slug>` に置き、`build` チェックが通ったらプルリクエストを `sha` 指定の squash でマージする（コミットのタイトルは `docs: 記事「<タイトル>」を削除`）。他の記事が `../assets/<slug>/<ファイル>` で参照している画像は残す。未公開の下書きブランチがあれば削除のコミットで置き換え、マージ後に消す。`public/images/<slug>/`（OGP 画像）は消さない。**削除済み**の表示は、マージの結果のデプロイが `ready` になり、`https://morixx.dev/blog/<slug>/` が 404 を返してから。
  - 公開していない記事は「下書きを削除」。`draft/<slug>` ブランチと、このブラウザの自動保存をすべて消す。公開済みの記事でこれを押すと、未公開の変更だけを捨てて記事は残る。
- **公開済み**の表示は、Netlify の API でマージの結果のコミット（main の先端）のデプロイが `ready` になり、`https://morixx.dev/blog/<slug>/` が 200 で新しいタイトルを返してから。
- **プレビュー**はブラウザの Web Worker で、ブログと同じ remark/rehype 設定（ブログの `node_modules` を直接使う）で MDX をコンパイルし、本番のビルドから取り出したヘッダー・フッター・CSS の中に差し込む。一致は CI（`.github/workflows/preview-parity.yml`）で、全記事と fixtures の `<article>` の HTML のバイト一致と、1280px・375px のスクリーンショットの 0px 差で確かめる。
- **frontmatter のフォーム**は `src/schema.ts` の zod 定義から作る。変更した項目だけを元のテキスト上で差し替えるので、開いて何も変えずに保存すると元のファイルとバイト単位で同じになる（同じならコミットもしない）。
- **ログイン**は GitHub App。サーバー関数がトークンを暗号化した httpOnly クッキーに入れ、GitHub API の中継とデプロイ状況の取得で、毎回ユーザーの数値 ID が `ALLOWED_GITHUB_USER_ID` と一致するかを確かめる。中継できる API は `netlify/functions/github.mjs` の許可リストにあるものだけ（main を直接更新する API は通さず、プルリクエストは `draft/<slug>` から main へのものの検索・作成と、`sha` を指定した squash のマージだけ。ブランチの作成・更新・削除は `draft/*` だけ。ツリーの作成は `base_tree` への差分だけで、ファイルの削除は1つの記事の `src/blog/<slug>.mdx` と `src/assets/<slug>/` の中のファイルだけ）。

## ファイル

| パス | 役割 |
|---|---|
| `src/article.js` | 記事テキストの解析と、差分だけを差し替える書き戻し |
| `src/schema-form.js` | zod 定義からフォーム項目を作り、入力値と YAML 値を変換する |
| `src/body-state.js` | 本文欄（CodeMirror）の状態。改行コードを保つ |
| `src/drafts.js` / `src/publish.js` / `src/repo.js` | 一覧・読み込み・下書き保存、公開と削除、Git Data API |
| `src/autosave.js` / `src/images.js` | IndexedDB の自動保存、画像の縮小と再エンコード |
| `src/render/` | プレビューの MDX コンパイル（Worker）と Astro 相当の HTML 出力 |
| `src/preview/frame.js` | プレビュー用 iframe |
| `src/ui/`, `src/main.jsx` | 画面 |
| `netlify/functions/` | ログイン（`auth`）、GitHub API の中継（`github`）、デプロイ状況（`deploy-status`）、実験 C 用の OAuth App ログイン（`oauth-app`、比較後にファイルごと削除する） |
| `scripts/build-shell.mjs` | ブログをビルドしてプレビューの外枠と CSS を取り出す |
| `test/unit/` | 往復の同一性、フォーム、サーバー関数、保存と公開の手順のテスト |
| `test/parity/` | プレビューと本番ビルドの一致検査 |
| `test/e2e/` | 実際の GitHub に対する画面操作のテスト、公開手順のテスト |
| `test/blog-dist-identical.sh` | ブログの `dist/` が基準コミットと同一かの確認 |

## 開発

```bash
npm ci --prefix ..   # ブログの依存（プレビューの変換パイプラインもこれを使う）
npm ci
npm run shell        # プレビューの外枠を作る（ブログの見た目を変えたら作り直す）
npm run dev          # http://localhost:8888 。リポジトリ直下の .env を読んで netlify dev を起動する
```

| コマンド | 内容 |
|---|---|
| `npm test` | 単体テスト |
| `npm run build && npm run parity` | プレビューと本番の一致検査 |
| `npm run e2e` | gh のトークンで origin に `draft/test-e2e-*` を作って画面を操作し、最後に消す |
| `node test/e2e/publish-target.mjs` | 使い捨てのブランチ `draft/test-base-*` を公開先にして、プルリクエストの作成と sha 指定のマージまでの公開手順を実際の GitHub Actions で確かめる（gh のトークンを使うので、GitHub App の権限は確かめない） |
| `node test/e2e/delete-target.mjs` | 使い捨てのブランチ `draft/test-base-*` に記事を公開してから削除し、削除のプルリクエストの作成と sha 指定のマージ、参照されている画像が残ることを実際の GitHub Actions で確かめる |
| `sh test/blog-dist-identical.sh` | ブログの `dist/` が `feat/editor-foundation` と同一か |

## Netlify のサイト設定（エディタ用）

1. 同じリポジトリから新しいサイトを作り、Base directory を `editor` にする（ビルドコマンド、公開ディレクトリ、関数のディレクトリは `editor/netlify.toml` にある）。`editor/netlify.toml` の `ignore` により、エディタに関わるファイル（`editor/`、ブログのコンポーネント・レイアウト・ページ・スタイル・`src/schema.ts`、`astro.config.mjs`、`package.json`、`package-lock.json`、`public/`（`public/images` を除く））が変わらない push とプルリクエストではビルドを省く。
2. 環境変数に `.env` と同じ `GITHUB_APP_CLIENT_ID`、`GITHUB_APP_CLIENT_SECRET`、`ALLOWED_GITHUB_USER_ID`、`SESSION_SECRET`、`NETLIFY_TOKEN`、`NETLIFY_SITE_ID` を入れる（実験 C をするなら `GITHUB_OAUTH_APP_CLIENT_ID`、`GITHUB_OAUTH_APP_CLIENT_SECRET` も）。
3. カスタムドメインに `edit.morixx.dev` を設定し、Cloudflare に CNAME を足す。

`build.yml` が main に入るまでは、公開は「ビルド検査が始まりません」で止まる（公開コミットのツリーは main のツリーを元にするため）。
