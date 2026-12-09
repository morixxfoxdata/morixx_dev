# 記事エディタのセットアップ手順

エディタ（`edit.morixx.dev`）が GitHub と Netlify にアクセスするための登録手順。所要はおよそ15分。

秘密情報（client secret、トークン）はチャットに貼らないこと。手順4のファイルに書く。

## 1. GitHub App を登録する（本番で使う認証）

1. <https://github.com/settings/apps/new> を開く。
2. 次のとおり入力する。

   | 項目 | 値 |
   |---|---|
   | GitHub App name | `morixx-dev-editor`（GitHub 全体で一意。使われていたら末尾を変える） |
   | Homepage URL | `https://edit.morixx.dev` |
   | Callback URL（画面によっては「Redirect URI」） | `https://edit.morixx.dev/api/auth/callback` |
   | 2つ目の Callback URL / Redirect URI（追加ボタンで欄を増やす） | `http://localhost:8888/api/auth/callback`（ローカル開発用） |
   | Expire user authorization tokens | チェックを入れたまま（トークンは8時間で失効し、リフレッシュトークンで更新する） |
   | Request user authorization (OAuth) during installation | チェックしない |
   | Enable Device Flow | チェックしない |
   | Setup URL | 空欄 |
   | Webhook → Active | **チェックを外す**（使わない） |

3. **Permissions → Repository permissions** で次だけを設定する。ほかは「No access」のまま。

   | 権限 | 値 | 用途 |
   |---|---|---|
   | Contents | Read and write | 記事と画像の読み書き、ブランチの作成と削除 |
   | Checks | Read-only | 公開前に、下書きブランチで `astro build` が通ったかを読む |
   | Pull requests | Read and write | 公開で `draft/<slug>` から main へのプルリクエストを作り、マージする（main は ruleset でプルリクエスト経由でしか更新できない） |
   | Metadata | Read-only | 必須（自動で付く） |

   Account permissions はすべて「No access」のまま。

   作成後に権限を足したときは、App の設定で保存したあと、GitHub から届く権限の更新の要求を承認する（インストール先は Settings → Integrations の Applications → Installed GitHub Apps → この App の Configure）。承認するまで App は元の権限のままで、新しい権限を使う API は `Resource not accessible by integration` で拒否される。

4. **Where can this GitHub App be installed?** は「**Only on this account**」を選ぶ。
5. 「Create GitHub App」を押す。
6. 作成後の画面で次を控える。
   - **Client ID**（`Iv23...` の形）
   - 左メニュー「Credentials」→「Client secrets」タブ →「New secret」で出る **Client secret**。一度しか表示されない。（旧画面では General の「Generate a new client secret」）
   - 「Key pairs」タブの Private key は**作らなくてよい**。エディタはユーザーとして操作するので使わない。
7. 左メニューの「Install App」→ 自分のアカウントの「Install」を押す。
   - 「**Only select repositories**」を選び、`morixxfoxdata/morixx_dev` だけを選ぶ。
   - 「Install」を押す。

### 他人のアカウントを拒否する仕組み

- 「Only on this account」にしたので、他人はこの App を自分のリポジトリにインストールできない。
- ただし、他人も「この App でログイン」すること自体はできる。そこでエディタのサーバーが、ログインした人の数値の user id を許可リストと照合し、一致しなければセッションを発行しない。
- 仮にそこをすり抜けても、他人のトークンは morixx_dev に書き込めない。App のインストール先が自分のアカウントのリポジトリだけで、他人はそのリポジトリのコラボレーターでもないため。

## 2. OAuth App を登録する（実験 C の比較用。比較が終わったら削除する）

1. <https://github.com/settings/applications/new> を開く。
2. 次のとおり入力する。

   | 項目 | 値 |
   |---|---|
   | Application name | `morixx-dev-editor-oauth-test` |
   | Homepage URL | `http://localhost:8888` |
   | Authorization callback URL | `http://localhost:8888/api/auth/oauth-app/callback`（1つしか登録できない） |
   | Enable Device Flow | チェックしない |

3. 「Register application」を押し、**Client ID** と、「Generate a new client secret」で出る **Client secret** を控える。

## 3. Netlify のトークンとサイト情報

1. <https://app.netlify.com/user/applications#personal-access-tokens> の「New access token」を押す。
   - 説明は `morixx-dev-editor`、有効期限は任意（例 90日）。
   - 表示されたトークンを控える。一度しか表示されない。
2. ブログのサイト（`ornate-souffle-007322`）の「Project configuration → General → Project information」で **Project ID** を控える。
3. 「Team settings → Billing」で、プランの種類を確認する（クレジット制の Free か、それ以外か）。

## 4. 控えた値を置く

リポジトリ直下に `.env` を作り、次のとおり書く。`.env` は `.gitignore` 済みでコミットされない。

```
GITHUB_APP_CLIENT_ID=
GITHUB_APP_CLIENT_SECRET=
GITHUB_OAUTH_APP_CLIENT_ID=
GITHUB_OAUTH_APP_CLIENT_SECRET=
ALLOWED_GITHUB_USER_ID=
NETLIFY_TOKEN=
NETLIFY_SITE_ID=
SESSION_SECRET=
```

- `ALLOWED_GITHUB_USER_ID` は、ターミナルで `gh api user --jq .id` を実行して出る数字。
- `SESSION_SECRET` は、`openssl rand -hex 32` の出力。

本番では、同じ値をエディタ用の Netlify サイトの環境変数に入れる。そのサイトはエディタを作った後に作成する。

## 5. あとで要るもの

- **拒否テスト用の別の GitHub アカウント**：実験 C と完了判定で、そのアカウントでログインして拒否されることを確かめる。
- **DNS**：エディタ用の Netlify サイトを作った後、Cloudflare の morixx.dev に `edit` の CNAME を足す。CNAME の向き先はそのとき伝える。
