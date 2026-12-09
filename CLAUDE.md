# CLAUDE.md

morixx.dev 技術ブログプロジェクトの開発ガイドライン

## 実装計画

- **詳細計画**: `plans/soft-zooming-plum.md`
- **メモリ**: `.claude/skills/agent-memory/memories/project-context/morixx-dev-blog-plan.md`

## プロジェクト概要

- **サイト名**: morixx.dev
- **種類**: 技術ブログ
- **フレームワーク**: Astro
- **コンテンツ管理**: MDXファイルベース
- **デプロイ先**: Netlify

## 技術スタック

- **フレームワーク**: Astro (コンテンツ重視の静的サイト生成)
- **コンテンツフォーマット**: MDX (Markdown + JSX)
- **スタイリング**: Tailwind CSS 4 (`@tailwindcss/vite`、`src/styles/global.css`)
- **ホスティング**: Netlify

## ディレクトリ構成

```
morixx_dev/
├── src/
│   ├── blog/              # ブログ記事 (.mdx)
│   ├── components/        # 再利用可能なUIコンポーネント
│   ├── layouts/           # ページレイアウト
│   ├── pages/             # ルーティング用ページ
│   ├── styles/            # スタイル
│   └── content.config.ts  # コンテンツコレクション定義 (frontmatterスキーマ)
├── public/                # 静的アセット (画像など)
├── astro.config.mjs       # Astro設定
├── netlify.toml           # Netlify設定
└── package.json
```

## 開発コマンド

```bash
# 依存関係のインストール
npm install

# 開発サーバー起動
npm run dev

# 本番ビルド
npm run build

# ビルドプレビュー
npm run preview
```

## ブログ記事の追加方法

1. `src/blog/` に新しい `.mdx` ファイルを作成
2. frontmatterにタイトル、日付、タグなどのメタデータを記載
3. 本文をMarkdown/MDX形式で記述

### frontmatter例

スキーマの正は `src/content.config.ts`。

```yaml
---
title: "記事タイトル"              # 必須
description: "記事の説明"          # 必須
pubDate: 2026-01-21                # 必須
updatedDate: 2026-02-01            # 任意。記事ページに「更新」日として表示
author: "morixx"                   # 任意。既定値 "morixx"
image:                             # 任意。OGP画像として使用
  url: "/images/example.png"
  alt: "画像の説明"
tags: ["astro", "blog"]            # 任意。既定値 []
draft: false                       # 任意。既定値 false。trueなら本番ビルドで非表示（開発時は表示）
---
```

### MDXコンポーネントの使い方

コンポーネントは記事ごとにimportして使う。

```mdx
import LinkCard from '../components/LinkCard.astro'

<LinkCard url="https://example.com" title="リンクのタイトル" />
```

## デプロイフロー

- mainブランチへのプッシュでNetlifyが自動デプロイ
- プルリクエスト時にプレビューデプロイが作成される

## 開発方針

- シンプルで高速な読み込みを重視
- SEO対策を意識したメタタグの設定
- アクセシビリティを考慮したマークアップ
- モバイルファーストのレスポンシブデザイン
