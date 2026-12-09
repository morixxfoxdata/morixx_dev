import { render } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { blogSchema } from '../../src/schema.ts';
import { fieldsOf } from './schema-form.js';
import { createRepo, browserRequest, refreshSession } from './repo.js';
import { listArticles, slugTaken } from './drafts.js';
import { createRenderer } from './render/client.js';
import { Editor } from './ui/Editor.jsx';
import { NewArticleDialog } from './ui/Dialogs.jsx';
import './editor.css';

// Netlify は関数の 302 にリクエストのクエリを付け直すため、ログインのコールバック（?code=…&state=…）から '/' に戻ると
// 認可コードがアドレスバーに残る。画面はクエリを使わないので、最初の描画と通信の前に消す（ハッシュは残す）
if (location.search) history.replaceState(null, '', location.pathname + location.hash);

const fields = fieldsOf(blogSchema);
const repo = createRepo(browserRequest);
const renderer = createRenderer();

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

function ArticleList() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  useEffect(() => { listArticles(repo).then(setRows, (e) => setError(e.message)); }, []);
  return (
    <main class="list">
      <header class="list-header">
        <h1>記事</h1>
        <span class="spacer" />
        <a href="/api/auth/logout">ログアウト</a>
        <button type="button" class="primary" onClick={() => setCreating(true)}>新しい記事</button>
      </header>
      {error && <p class="error">{error}</p>}
      {!rows && !error && <p>読み込み中…</p>}
      {rows && (
        <table>
          <thead><tr><th>タイトル</th><th>slug</th><th>状態</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.slug}>
                <td><a href={`#/edit/${r.slug}`}>{r.draft?.title ?? r.title ?? r.slug}</a></td>
                <td><code>{r.slug}</code></td>
                <td>
                  {r.published && <span class="badge state-ready">公開済み</span>}
                  {r.onMain && !r.published && <span class="badge state-draft">非公開（draft: true）</span>}
                  {r.draft && <span class="badge state-draft">下書きあり</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && <NewArticleDialog isTaken={(slug) => slugTaken(repo, slug)} onClose={() => setCreating(false)} onCreate={(slug) => { location.hash = `#/edit/${slug}`; }} />}
    </main>
  );
}

function Login({ message }) {
  return (
    <main class="center login">
      <h1>morixx.dev エディタ</h1>
      {message && <p class="error">{message}</p>}
      <a class="button primary" href="/api/auth/login">GitHub でログイン</a>
      <p class="muted"><a href="/api/auth/oauth-app/login">OAuth App でログイン（実験 C）</a></p>
    </main>
  );
}

function App() {
  const [session, setSession] = useState({ kind: 'loading' });
  const hash = useHash();
  useEffect(() => {
    const check = () => fetch('/api/auth/session', { credentials: 'same-origin' }).then(async (r) => {
      const data = await r.json().catch(() => ({}));
      setSession(r.ok ? { user: data, kind: 'ok' } : { kind: r.status === 403 ? 'forbidden' : 'anonymous', message: data.error });
    });
    check();
    // トークンの期限（8時間）より十分前に更新しておく
    const t = setInterval(refreshSession, 30 * 60 * 1000);
    return () => clearInterval(t);
  }, []);
  const slug = useMemo(() => hash.match(/^#\/edit\/([a-z0-9-]+)$/)?.[1], [hash]);
  if (session.kind === 'loading') return <main class="center"><p>確認中…</p></main>;
  if (session.kind !== 'ok') return <Login message={session.kind === 'forbidden' ? session.message : ''} />;
  return slug ? <Editor key={slug} repo={repo} slug={slug} renderer={renderer} fields={fields} /> : <ArticleList />;
}

render(<App />, document.getElementById('app'));
